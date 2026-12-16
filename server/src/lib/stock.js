'use strict';
/**
 * Stock by location and lot (tables: stockSchema.js). Every change of a material's stock goes through post():
 * one material_transactions row (the business event, as before), the lot and location parts in stock_moves, the
 * balances per location and lot, and materials.current_stock. Taking stock without naming a lot uses the lot that
 * expires first (first-expiry-first-out), then the oldest receipt.
 *
 * Stock written elsewhere (seed data, imports, restores, older code) is put right by reconcile(): the difference
 * between current_stock and the lots is added to the material's home location or taken first-expiry-first-out.
 * All functions take the query function of the caller's connection, so they run inside its transaction.
 */
const { conflict, bad } = require('./http');

const EPS = 0.0005;
const r3 = function (x) { return Math.round(Number(x || 0) * 1000) / 1000; };
const d10 = function (v) { return v ? String(v).slice(0, 10) : null; };
const FEFO = 'ORDER BY (b.expiry_date IS NULL), b.expiry_date, (b.received_at IS NULL), b.received_at, b.id';

async function homeLocation(q, materialId) {
  const m = (await q('SELECT location_id FROM materials WHERE id=?', [materialId]))[0];
  if (m && m.location_id) return m.location_id;
  const l = (await q("SELECT id FROM stock_locations ORDER BY (status='active') DESC, (code='MAIN') DESC, id LIMIT 1"))[0];
  if (l) return l.id;
  return (await q("INSERT INTO stock_locations (code, name, name_zh, location_type) VALUES ('MAIN', 'Main store', '主仓库', 'warehouse')")).insertId;
}

/** materials.expiry_date = the earliest expiry among the lots in stock. */
async function refreshExpiry(q, materialId) {
  await q('DELETE FROM stock_balances WHERE material_id=? AND ABS(qty) < ?', [materialId, EPS]);
  await q('UPDATE materials SET expiry_date=(SELECT MIN(expiry_date) FROM stock_balances WHERE material_id=? AND qty > ?) WHERE id=?', [materialId, EPS, materialId]);
}

async function addTo(q, materialId, locationId, lot, expiry, qty) {
  await q('INSERT INTO stock_balances (material_id, location_id, lot_no, expiry_date, qty, received_at) VALUES (?,?,?,?,?,NOW()) ' +
    'ON DUPLICATE KEY UPDATE qty=qty+VALUES(qty), expiry_date=IFNULL(VALUES(expiry_date), expiry_date), received_at=IF(VALUES(qty) > 0, VALUES(received_at), received_at)',
  [materialId, locationId, lot || '', expiry || null, r3(qty)]);
}

/** Take qty from the lots (optionally of one location and/or lot). Returns the parts taken and what could not be taken. */
async function takeFrom(q, materialId, qty, where) {
  const w = ['b.material_id=?', 'b.qty > ?']; const p = [materialId, EPS];
  if (where.location_id) { w.push('b.location_id=?'); p.push(where.location_id); }
  if (where.lot_no !== undefined && where.lot_no !== null) { w.push('b.lot_no=?'); p.push(where.lot_no); }
  const rows = await q('SELECT b.* FROM stock_balances b WHERE ' + w.join(' AND ') + ' ' + FEFO + ' FOR UPDATE', p);
  const parts = []; let left = r3(qty);
  for (const b of rows) {
    if (left <= EPS) break;
    const t = r3(Math.min(Number(b.qty), left));
    await q('UPDATE stock_balances SET qty=qty-? WHERE id=?', [t, b.id]);
    parts.push({ location_id: b.location_id, lot_no: b.lot_no, expiry_date: d10(b.expiry_date), qty: -t });
    left = r3(left - t);
  }
  return { parts: parts, short: left > EPS ? left : 0 };
}

/** Make the lots of one material add up to its current_stock. */
async function reconcile(q, materialId) {
  const m = (await q('SELECT id, current_stock, expiry_date FROM materials WHERE id=? FOR UPDATE', [materialId]))[0];
  if (!m) return false;
  const s = (await q('SELECT IFNULL(SUM(qty),0) AS s, COUNT(*) AS n FROM stock_balances WHERE material_id=?', [materialId]))[0];
  const diff = r3(Number(m.current_stock) - Number(s.s));
  if (Math.abs(diff) < EPS) return false;
  const home = await homeLocation(q, materialId);
  if (diff > 0) {
    // First placement keeps the material's expiry date on the unnamed lot
    await addTo(q, materialId, home, '', Number(s.n) ? null : d10(m.expiry_date), diff);
  } else {
    const t = await takeFrom(q, materialId, -diff, {});
    if (t.short) await addTo(q, materialId, home, '', null, -t.short);
  }
  if (Number(s.n)) await refreshExpiry(q, materialId);
  else await q('DELETE FROM stock_balances WHERE material_id=? AND ABS(qty) < ?', [materialId, EPS]);
  return true;
}

async function reconcileAll(q) {
  const rows = await q('SELECT m.id FROM materials m LEFT JOIN (SELECT material_id, SUM(qty) AS s FROM stock_balances GROUP BY material_id) b ON b.material_id=m.id WHERE ABS(m.current_stock - IFNULL(b.s,0)) >= ?', [EPS]);
  for (const r of rows) await reconcile(q, r.id);
  return rows.length;
}

/**
 * Post a stock transaction. t: { material_id, txn_type, quantity (signed), unit_cost?, location_id?, lot_no?,
 * expiry_date?, from_lot? (take only from lot_no), production_order_id?, batch_id?, supplier_id?, notes?, user_id?,
 * allow_short? (take what the lots hold and put the rest on the home location as negative) }.
 * Receipts go to location_id (or the home location) under lot_no with expiry_date. Returns { id, parts }.
 */
async function post(q, t) {
  const qty = r3(t.quantity);
  if (Math.abs(qty) < EPS) throw bad('quantity cannot be zero');
  await reconcile(q, t.material_id);
  const m = (await q('SELECT id, current_stock, unit_cost FROM materials WHERE id=? FOR UPDATE', [t.material_id]))[0];
  if (!m) throw bad('Material not found', { field: 'material_id' });
  let parts;
  if (qty > 0) {
    const loc = t.location_id || await homeLocation(q, t.material_id);
    const lot = t.lot_no ? String(t.lot_no).slice(0, 60) : '';
    let exp = t.expiry_date || null;
    if (!exp && lot) { const ex = (await q('SELECT expiry_date FROM stock_balances WHERE material_id=? AND lot_no=? AND expiry_date IS NOT NULL LIMIT 1', [t.material_id, lot]))[0]; exp = ex ? d10(ex.expiry_date) : null; }
    await addTo(q, t.material_id, loc, lot, exp, qty);
    parts = [{ location_id: loc, lot_no: lot, expiry_date: exp, qty: qty }];
  } else {
    const restrict = { location_id: t.location_id || null, lot_no: t.from_lot ? (t.lot_no || '') : null };
    const got = await takeFrom(q, t.material_id, -qty, restrict);
    parts = got.parts;
    if (got.short) {
      if (restrict.location_id || restrict.lot_no !== null) {
        throw conflict('Not enough in stock' + (t.from_lot ? ' in lot ' + (t.lot_no || '(none)') : '') + (restrict.location_id ? ' at this location' : '') + ': ' + r3(-qty - got.short) + ' available, ' + r3(-qty) + ' needed');
      }
      if (!t.allow_short) throw conflict('Not enough in stock: ' + r3(-qty - got.short) + ' available, ' + r3(-qty) + ' needed');
      const home = await homeLocation(q, t.material_id);
      await addTo(q, t.material_id, home, '', null, -got.short);
      parts.push({ location_id: home, lot_no: '', expiry_date: null, qty: -got.short });
    }
  }
  const lots = parts.map(function (p) { return p.lot_no; }).filter(function (x, i, a) { return x && a.indexOf(x) === i; });
  const locs = parts.map(function (p) { return p.location_id; }).filter(function (x, i, a) { return a.indexOf(x) === i; });
  const ins = await q('INSERT INTO material_transactions (material_id, txn_type, quantity, unit_cost, lot_no, location_id, expiry_date, production_order_id, batch_id, supplier_id, notes, user_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
    [t.material_id, t.txn_type, qty, t.unit_cost === undefined || t.unit_cost === null ? Number(m.unit_cost) : t.unit_cost, (t.lot_no && qty > 0 ? String(t.lot_no) : lots.join('+')).slice(0, 60) || null,
      locs.length === 1 ? locs[0] : null, parts.length === 1 ? parts[0].expiry_date : null, t.production_order_id || null, t.batch_id || null, t.supplier_id || null, t.notes ? String(t.notes).slice(0, 255) : null, t.user_id || null]);
  await writeMoves(q, ins.insertId, t.material_id, parts);
  await q('UPDATE materials SET current_stock=current_stock+? WHERE id=?', [qty, t.material_id]);
  await refreshExpiry(q, t.material_id);
  return { id: ins.insertId, parts: parts };
}

async function writeMoves(q, txnId, materialId, parts) {
  if (!parts.length) return;
  await q('INSERT INTO stock_moves (txn_id, material_id, location_id, lot_no, expiry_date, qty) VALUES ' + parts.map(function () { return '(?,?,?,?,?,?)'; }).join(','),
    [].concat.apply([], parts.map(function (p) { return [txnId, materialId, p.location_id, p.lot_no || '', p.expiry_date || null, p.qty]; })));
}

/** Reverse a posted transaction lot by lot (a cancelled consumption goes back into the lots it came from). */
async function reverse(q, txnId, t) {
  const orig = (await q('SELECT * FROM material_transactions WHERE id=?', [txnId]))[0];
  if (!orig) throw bad('No such stock transaction');
  const moves = await q('SELECT * FROM stock_moves WHERE txn_id=? ORDER BY id', [txnId]);
  if (!moves.length) return post(q, { material_id: orig.material_id, txn_type: 'adjustment', quantity: -Number(orig.quantity), unit_cost: orig.unit_cost, batch_id: orig.batch_id, notes: t.notes, user_id: t.user_id, allow_short: true });
  await reconcile(q, orig.material_id);
  const parts = [];
  for (const mv of moves) {
    const qty = -Number(mv.qty);
    if (qty > 0) await addTo(q, orig.material_id, mv.location_id, mv.lot_no, d10(mv.expiry_date), qty);
    else {
      const got = await takeFrom(q, orig.material_id, -qty, { location_id: mv.location_id, lot_no: mv.lot_no });
      if (got.short) throw conflict('Cannot reverse: lot ' + (mv.lot_no || '(none)') + ' no longer holds ' + r3(-qty));
    }
    parts.push({ location_id: mv.location_id, lot_no: mv.lot_no, expiry_date: d10(mv.expiry_date), qty: qty });
  }
  const total = r3(-Number(orig.quantity));
  const ins = await q("INSERT INTO material_transactions (material_id, txn_type, quantity, unit_cost, lot_no, location_id, batch_id, notes, user_id) VALUES (?, 'adjustment', ?, ?, ?, ?, ?, ?, ?)",
    [orig.material_id, total, orig.unit_cost, orig.lot_no, orig.location_id, orig.batch_id, t.notes ? String(t.notes).slice(0, 255) : null, t.user_id || null]);
  await writeMoves(q, ins.insertId, orig.material_id, parts);
  await q('UPDATE materials SET current_stock=current_stock+? WHERE id=?', [total, orig.material_id]);
  await refreshExpiry(q, orig.material_id);
  return { id: ins.insertId, parts: parts };
}

/**
 * Move stock between locations: { material_id, from_location_id, to_location_id, quantity, lot_no? (only that lot),
 * notes, user_id }. Lots keep their number and expiry. One 'transfer' transaction (quantity 0: the total does not change).
 */
async function transfer(q, t) {
  const qty = r3(t.quantity);
  if (qty <= 0) throw bad('quantity must be positive');
  if (Number(t.from_location_id) === Number(t.to_location_id)) throw bad('Choose two different locations');
  await reconcile(q, t.material_id);
  const got = await takeFrom(q, t.material_id, qty, { location_id: t.from_location_id, lot_no: t.lot_no === undefined || t.lot_no === null ? null : t.lot_no });
  if (got.short) {
    const m = (await q('SELECT code FROM materials WHERE id=?', [t.material_id]))[0];
    throw conflict((m ? m.code : 'Material') + ': ' + r3(qty - got.short) + ' at the source location' + (t.lot_no ? ' in lot ' + t.lot_no : '') + ', ' + qty + ' to move');
  }
  const parts = got.parts.slice();
  for (const p of got.parts) {
    await addTo(q, t.material_id, t.to_location_id, p.lot_no, p.expiry_date, -p.qty);
    parts.push({ location_id: t.to_location_id, lot_no: p.lot_no, expiry_date: p.expiry_date, qty: -p.qty });
  }
  const lots = got.parts.map(function (p) { return p.lot_no; }).filter(function (x, i, a) { return x && a.indexOf(x) === i; });
  const ins = await q("INSERT INTO material_transactions (material_id, txn_type, quantity, lot_no, location_id, notes, user_id) VALUES (?, 'transfer', 0, ?, ?, ?, ?)",
    [t.material_id, lots.join('+').slice(0, 60) || null, t.from_location_id, t.notes ? String(t.notes).slice(0, 255) : null, t.user_id || null]);
  await writeMoves(q, ins.insertId, t.material_id, parts);
  await refreshExpiry(q, t.material_id);
  return { id: ins.insertId, parts: got.parts.map(function (p) { return { location_id: p.location_id, lot_no: p.lot_no, expiry_date: p.expiry_date, qty: -p.qty }; }) };
}

/**
 * Unit cost of a material after a receipt (SRS 3.10 inventory valuation). Setting inventory.costing:
 *   'average' (default) - moving weighted average: (stock before x cost before + received x price) / stock after;
 *                         stock at or below zero before the receipt takes the receipt price
 *   'last'              - the latest receipt price (the behaviour before this setting existed)
 * Call inside the receipt's transaction, after post() has added the quantity. Returns the new unit cost.
 */
async function receiptCost(q, materialId, qty, price) {
  const m = (await q('SELECT current_stock, unit_cost FROM materials WHERE id=? FOR UPDATE', [materialId]))[0];
  if (!m) return price;
  const mode = ((await q("SELECT svalue FROM settings WHERE skey='inventory.costing'"))[0] || {}).svalue || 'average';
  const after = Number(m.current_stock); const before = after - Number(qty);
  let cost = Number(price);
  if (mode === 'average' && before > EPS && after > EPS) cost = (before * Number(m.unit_cost || 0) + Number(qty) * Number(price)) / after;
  cost = Math.round(cost * 10000) / 10000;
  await q('UPDATE materials SET unit_cost=? WHERE id=?', [cost, materialId]);
  return cost;
}

module.exports = { receiptCost: receiptCost, post: post, reverse: reverse, transfer: transfer, reconcile: reconcile, reconcileAll: reconcileAll, refreshExpiry: refreshExpiry, homeLocation: homeLocation, EPS: EPS };
