'use strict';
/**
 * Stock by location and lot (SRS 3.16): balances, lots and their expiry, write-offs, transfers between locations
 * (TRF-YYYY-NNNN) and stock counts (SC-YYYY-NNNN). Stock changes go through lib/stock.js; locations are the
 * stock_locations resource (routes/resources.js).
 */
const { Router, bad, notFound, conflict } = require('../lib/http');
const { requirePerm, audit } = require('../lib/auth');
const { coerce } = require('../lib/resource');
const { nextDocNo } = require('../lib/erp');
const stock = require('../lib/stock');
const db = require('../db');
const r = new Router();

const r3 = function (x) { return Math.round(Number(x || 0) * 1000) / 1000; };
const r2 = function (x) { return Math.round(Number(x || 0) * 100) / 100; };
const d10 = function (v) { return v ? String(v).slice(0, 10) : null; };
const daysLeft = function (exp, today) { return exp ? Math.round((new Date(d10(exp) + 'T00:00:00Z') - new Date(today + 'T00:00:00Z')) / 86400e3) : null; };
const q0 = function (sql, p) { return db.query(sql, p); };

async function activeLocation(c, id, field) {
  const l = (await c.query("SELECT * FROM stock_locations WHERE id=? AND status='active'", [id]))[0];
  if (!l) throw bad(field + ': no such active location', { field: field });
  return l;
}

// ------------------------------------------------------------------ overview and balances
r.get('/stock/overview', requirePerm('inventory:read'), async function () {
  await stock.reconcileAll(q0);
  const today = db.today();
  const locs = await db.query("SELECT l.*, g.code AS greenhouse_code, COUNT(DISTINCT CASE WHEN b.qty > 0 THEN b.material_id END) AS materials, " +
    "IFNULL(SUM(CASE WHEN b.qty > 0 THEN b.qty * m.unit_cost END),0) AS value, SUM(b.qty > 0 AND b.expiry_date IS NOT NULL AND b.expiry_date < ?) AS expired, " +
    "SUM(b.qty > 0 AND b.expiry_date >= ? AND b.expiry_date <= DATE_ADD(?, INTERVAL 30 DAY)) AS expiring " +
    'FROM stock_locations l LEFT JOIN greenhouses g ON g.id=l.greenhouse_id LEFT JOIN stock_balances b ON b.location_id=l.id LEFT JOIN materials m ON m.id=b.material_id GROUP BY l.id ORDER BY l.code', [today, today, today]);
  locs.forEach(function (l) { l.materials = Number(l.materials); l.value = r2(l.value); l.expired = Number(l.expired || 0); l.expiring = Number(l.expiring || 0); });
  const lots = await db.one("SELECT COUNT(*) AS n, SUM(b.expiry_date < ?) AS expired, SUM(b.expiry_date >= ? AND b.expiry_date <= DATE_ADD(?, INTERVAL 30 DAY)) AS expiring, " +
    'IFNULL(SUM(CASE WHEN b.expiry_date < ? THEN b.qty * m.unit_cost END),0) AS expired_value FROM stock_balances b JOIN materials m ON m.id=b.material_id WHERE b.qty > 0', [today, today, today, today]);
  const moves = await db.one("SELECT COUNT(*) AS n FROM stock_transfers WHERE created_at >= DATE_SUB(NOW(), INTERVAL 30 DAY)");
  const counts = await db.one("SELECT SUM(status='draft') AS open, MAX(CASE WHEN status='posted' THEN posted_at END) AS last FROM stock_counts");
  return { locations: locs, lots: Number(lots.n), expired_lots: Number(lots.expired || 0), expiring_lots: Number(lots.expiring || 0), expired_value: r2(lots.expired_value),
    transfers_30d: Number(moves.n), open_counts: Number(counts.open || 0), last_count: counts.last || null };
});

/** Balances by lot and location. Filters: location_id, material_id, category_id, search, expiry ('expired' | 'expiring' (≤ days) | 'all'). */
r.get('/stock/balances', requirePerm('inventory:read'), async function (req) {
  await stock.reconcileAll(q0);
  const where = ['b.qty > 0.0005']; const p = [];
  const today = db.today();
  if (req.query.location_id) { where.push('b.location_id=?'); p.push(Number(req.query.location_id)); }
  if (req.query.material_id) { where.push('b.material_id=?'); p.push(Number(req.query.material_id)); }
  if (req.query.category_id && req.query.category_id !== 'all') { where.push('m.category_id=?'); p.push(Number(req.query.category_id)); }
  if (req.query.search) { const s = '%' + String(req.query.search).slice(0, 60) + '%'; where.push('(m.code LIKE ? OR m.name LIKE ? OR m.name_zh LIKE ? OR b.lot_no LIKE ?)'); p.push(s, s, s, s); }
  const days = Math.min(Math.max(parseInt(req.query.days, 10) || 30, 1), 365);
  if (req.query.expiry === 'expired') { where.push('b.expiry_date < ?'); p.push(today); }
  else if (req.query.expiry === 'expiring') { where.push('b.expiry_date IS NOT NULL AND b.expiry_date <= DATE_ADD(?, INTERVAL ' + days + ' DAY)'); p.push(today); }
  const rows = await db.query('SELECT b.*, m.code, m.name, m.name_zh, m.unit, m.unit_cost, m.category_id, l.code AS location_code, l.name AS location_name, l.name_zh AS location_name_zh, l.location_type ' +
    'FROM stock_balances b JOIN materials m ON m.id=b.material_id JOIN stock_locations l ON l.id=b.location_id WHERE ' + where.join(' AND ') +
    (req.query.expiry && req.query.expiry !== 'all' ? ' ORDER BY b.expiry_date, m.code' : ' ORDER BY m.code, l.code, (b.expiry_date IS NULL), b.expiry_date') + ' LIMIT 1000', p);
  rows.forEach(function (x) { x.qty = r3(x.qty); x.value = r2(x.qty * Number(x.unit_cost)); x.expiry_date = d10(x.expiry_date); x.days_left = daysLeft(x.expiry_date, today); });
  return { rows: rows };
});

/** One material: its lots by location and its recent movements with their lot parts. */
r.get('/stock/materials/:id', requirePerm('inventory:read'), async function (req) {
  const m = await db.one('SELECT m.*, l.code AS location_code, l.name AS location_name FROM materials m LEFT JOIN stock_locations l ON l.id=m.location_id WHERE m.id=?', [req.params.id]);
  if (!m) throw notFound('No such material');
  await stock.reconcile(q0, m.id);
  const today = db.today();
  const lots = await db.query('SELECT b.*, l.code AS location_code, l.name AS location_name FROM stock_balances b JOIN stock_locations l ON l.id=b.location_id WHERE b.material_id=? AND b.qty > 0.0005 ORDER BY l.code, (b.expiry_date IS NULL), b.expiry_date', [m.id]);
  lots.forEach(function (x) { x.qty = r3(x.qty); x.expiry_date = d10(x.expiry_date); x.days_left = daysLeft(x.expiry_date, today); });
  const moves = await db.query('SELECT sm.*, l.code AS location_code, mt.txn_type, mt.notes, b.batch_no, u.username FROM stock_moves sm JOIN stock_locations l ON l.id=sm.location_id LEFT JOIN material_transactions mt ON mt.id=sm.txn_id ' +
    'LEFT JOIN batches b ON b.id=mt.batch_id LEFT JOIN users u ON u.id=mt.user_id WHERE sm.material_id=? ORDER BY sm.created_at DESC, sm.id DESC LIMIT 50', [m.id]);
  moves.forEach(function (x) { x.qty = r3(x.qty); x.expiry_date = d10(x.expiry_date); });
  m.current_stock = r3((await db.one('SELECT current_stock FROM materials WHERE id=?', [m.id])).current_stock);
  return { material: m, lots: lots, moves: moves };
});

/** Write off stock of one lot at one location (expired, damaged, lost): an adjustment with the reason. */
r.post('/stock/write-off', requirePerm('inventory:write'), async function (req) {
  const b = req.body || {};
  const materialId = coerce('material_id', { type: 'int', required: true }, b.material_id);
  const locationId = coerce('location_id', { type: 'int', required: true }, b.location_id);
  const lot = coerce('lot_no', { type: 'string', max: 60 }, b.lot_no) || '';
  const reason = coerce('reason', { type: 'string', required: true, max: 200 }, b.reason);
  return db.transaction(async function (c) {
    const q = c.query.bind(c);
    await stock.reconcile(q, materialId);
    const bal = (await q('SELECT * FROM stock_balances WHERE material_id=? AND location_id=? AND lot_no=? FOR UPDATE', [materialId, locationId, lot]))[0];
    if (!bal || Number(bal.qty) <= 0) throw conflict('Nothing in stock for this lot at this location');
    const qty = b.quantity === undefined || b.quantity === '' || b.quantity === null ? r3(bal.qty) : coerce('quantity', { type: 'number', min: 0.001 }, b.quantity);
    if (qty > Number(bal.qty) + 0.0005) throw conflict('Only ' + r3(bal.qty) + ' in this lot at this location');
    const t = await stock.post(q, { material_id: materialId, txn_type: 'adjustment', quantity: -qty, location_id: locationId, lot_no: lot, from_lot: true, notes: 'Write-off' + (lot ? ' lot ' + lot : '') + ': ' + reason, user_id: req.user.id });
    await audit(req, 'write_off', 'materials', materialId, { location_id: locationId, lot_no: lot, quantity: qty, reason: reason });
    return { id: t.id, quantity: qty };
  });
});

// ------------------------------------------------------------------ transfers
const TR_SELECT = 'SELECT t.*, f.code AS from_code, f.name AS from_name, o.code AS to_code, o.name AS to_name, u.display_name AS created_by_name, ' +
  '(SELECT COUNT(*) FROM stock_transfer_lines x WHERE x.transfer_id=t.id) AS line_count FROM stock_transfers t JOIN stock_locations f ON f.id=t.from_location_id JOIN stock_locations o ON o.id=t.to_location_id LEFT JOIN users u ON u.id=t.created_by';

r.get('/stock/transfers', requirePerm('inventory:read'), async function (req) {
  const where = []; const p = [];
  if (req.query.location_id) { where.push('(t.from_location_id=? OR t.to_location_id=?)'); p.push(Number(req.query.location_id), Number(req.query.location_id)); }
  const w = where.length ? ' WHERE ' + where.join(' AND ') : '';
  const pageSize = Math.min(Math.max(parseInt(req.query.pageSize, 10) || 25, 1), 200), page = Math.max(parseInt(req.query.page, 10) || 1, 1);
  const total = (await db.one('SELECT COUNT(*) AS n FROM stock_transfers t' + w, p)).n;
  const rows = await db.query(TR_SELECT + w + ' ORDER BY t.created_at DESC, t.id DESC LIMIT ' + pageSize + ' OFFSET ' + ((page - 1) * pageSize), p);
  return { rows: rows, total: Number(total), page: page, pageSize: pageSize };
});
r.get('/stock/transfers/:id', requirePerm('inventory:read'), async function (req) {
  const t = await db.one(TR_SELECT + ' WHERE t.id=?', [req.params.id]);
  if (!t) throw notFound('No such transfer');
  t.lines = await db.query('SELECT x.*, m.code, m.name, m.name_zh, m.unit FROM stock_transfer_lines x JOIN materials m ON m.id=x.material_id WHERE x.transfer_id=? ORDER BY x.id', [t.id]);
  t.lines.forEach(function (x) { x.quantity = r3(x.quantity); x.expiry_date = d10(x.expiry_date); });
  return t;
});

/** { from_location_id, to_location_id, lines: [{ material_id, quantity, lot_no? }], notes }: moved at once, lots keep number and expiry. */
r.post('/stock/transfers', requirePerm('inventory:write'), async function (req) {
  const b = req.body || {};
  const from = coerce('from_location_id', { type: 'int', required: true }, b.from_location_id);
  const to = coerce('to_location_id', { type: 'int', required: true }, b.to_location_id);
  if (from === to) throw bad('to_location_id: choose a different location', { field: 'to_location_id' });
  if (!Array.isArray(b.lines) || !b.lines.length) throw bad('lines: at least one material', { field: 'lines' });
  const notes = coerce('notes', { type: 'string', max: 255 }, b.notes) || null;
  return db.transaction(async function (c) {
    const q = c.query.bind(c);
    const fl = await activeLocation(c, from, 'from_location_id'); const tl = await activeLocation(c, to, 'to_location_id');
    const no = await nextDocNo(q, 'stock_transfers', 'transfer_no', 'TRF-' + db.today().slice(0, 4) + '-');
    const ins = await q('INSERT INTO stock_transfers (transfer_no, from_location_id, to_location_id, notes, created_by) VALUES (?,?,?,?,?)', [no, from, to, notes, req.user.id]);
    let n = 0;
    for (let i = 0; i < b.lines.length; i++) {
      const x = b.lines[i] || {};
      const mid = coerce('lines[' + (i + 1) + '].material_id', { type: 'int', required: true }, x.material_id);
      const qty = coerce('lines[' + (i + 1) + '].quantity', { type: 'number', required: true, min: 0.001 }, x.quantity);
      const lot = x.lot_no === undefined || x.lot_no === null ? null : coerce('lines[' + (i + 1) + '].lot_no', { type: 'string', max: 60 }, x.lot_no) || '';
      const t = await stock.transfer(q, { material_id: mid, from_location_id: from, to_location_id: to, quantity: qty, lot_no: lot, notes: no + ': ' + fl.code + ' → ' + tl.code, user_id: req.user.id });
      for (const p of t.parts) await q('INSERT INTO stock_transfer_lines (transfer_id, material_id, lot_no, expiry_date, quantity, txn_id) VALUES (?,?,?,?,?,?)', [ins.insertId, mid, p.lot_no || '', p.expiry_date, p.qty, t.id]);
      n++;
    }
    await audit(req, 'create', 'stock_transfers', ins.insertId, { transfer_no: no, from: fl.code, to: tl.code, lines: n });
    return { id: ins.insertId, transfer_no: no };
  });
});

// ------------------------------------------------------------------ stock counts
const SC_SELECT = 'SELECT s.*, l.code AS location_code, l.name AS location_name, l.name_zh AS location_name_zh, c.name AS category_name, u.display_name AS created_by_name, p.display_name AS posted_by_name, ' +
  '(SELECT COUNT(*) FROM stock_count_lines x WHERE x.count_id=s.id) AS line_count, (SELECT COUNT(*) FROM stock_count_lines x WHERE x.count_id=s.id AND x.counted_qty IS NOT NULL) AS counted_lines ' +
  'FROM stock_counts s JOIN stock_locations l ON l.id=s.location_id LEFT JOIN material_categories c ON c.id=s.category_id LEFT JOIN users u ON u.id=s.created_by LEFT JOIN users p ON p.id=s.posted_by';

r.get('/stock/counts', requirePerm('inventory:read'), async function (req) {
  const where = []; const p = [];
  if (req.query.status && req.query.status !== 'all') { where.push('s.status=?'); p.push(String(req.query.status)); }
  const w = where.length ? ' WHERE ' + where.join(' AND ') : '';
  const rows = await db.query(SC_SELECT + w + ' ORDER BY s.count_date DESC, s.id DESC LIMIT 200', p);
  return { rows: rows };
});

async function countOr404(id) {
  const s = await db.one(SC_SELECT + ' WHERE s.id=?', [id]);
  if (!s) throw notFound('No such stock count');
  return s;
}
r.get('/stock/counts/:id', requirePerm('inventory:read'), async function (req) {
  const s = await countOr404(req.params.id);
  s.lines = await db.query('SELECT x.*, m.code, m.name, m.name_zh, m.unit, IFNULL(x.unit_cost, m.unit_cost) AS cost FROM stock_count_lines x JOIN materials m ON m.id=x.material_id WHERE x.count_id=? ORDER BY m.code, x.lot_no', [s.id]);
  let diffValue = 0;
  s.lines.forEach(function (x) {
    x.system_qty = r3(x.system_qty); x.counted_qty = x.counted_qty === null ? null : r3(x.counted_qty); x.expiry_date = d10(x.expiry_date);
    x.diff = x.diff_qty !== null ? r3(x.diff_qty) : x.counted_qty === null ? null : r3(x.counted_qty - x.system_qty);
    if (x.diff !== null) diffValue += x.diff * Number(x.cost);
  });
  s.diff_value = r2(diffValue);
  return s;
});

/** Start a count: the lots at the location (optionally of one category) with their system quantity now. */
r.post('/stock/counts', requirePerm('inventory:write'), async function (req) {
  const b = req.body || {};
  const locId = coerce('location_id', { type: 'int', required: true }, b.location_id);
  const catId = b.category_id === undefined || b.category_id === '' || b.category_id === null ? null : coerce('category_id', { type: 'int' }, b.category_id);
  const date = coerce('count_date', { type: 'date' }, b.count_date) || db.today();
  await stock.reconcileAll(q0);
  return db.transaction(async function (c) {
    const q = c.query.bind(c);
    const loc = await activeLocation(c, locId, 'location_id');
    const open = (await q("SELECT count_no FROM stock_counts WHERE location_id=? AND status='draft' LIMIT 1", [locId]))[0];
    if (open) throw conflict(open.count_no + ' is still open for ' + loc.code + ': post or cancel it first');
    const no = await nextDocNo(q, 'stock_counts', 'count_no', 'SC-' + date.slice(0, 4) + '-');
    const ins = await q('INSERT INTO stock_counts (count_no, location_id, category_id, count_date, notes, created_by) VALUES (?,?,?,?,?,?)', [no, locId, catId, date, coerce('notes', { type: 'string', max: 255 }, b.notes) || null, req.user.id]);
    const bal = await q('SELECT b.material_id, b.lot_no, b.expiry_date, b.qty, m.unit_cost FROM stock_balances b JOIN materials m ON m.id=b.material_id WHERE b.location_id=? AND b.qty > 0.0005' + (catId ? ' AND m.category_id=?' : '') + ' ORDER BY m.code', catId ? [locId, catId] : [locId]);
    for (const x of bal) await q('INSERT INTO stock_count_lines (count_id, material_id, lot_no, expiry_date, system_qty, unit_cost) VALUES (?,?,?,?,?,?)', [ins.insertId, x.material_id, x.lot_no, x.expiry_date, x.qty, x.unit_cost]);
    await audit(req, 'create', 'stock_counts', ins.insertId, { count_no: no, location: loc.code, lines: bal.length });
    return { id: ins.insertId, count_no: no, lines: bal.length };
  });
});

/** Enter counted quantities: { lines: [{ id, counted_qty, note }], add: [{ material_id, lot_no, expiry_date, counted_qty, note }] (found, not in the system) }. */
r.put('/stock/counts/:id/lines', requirePerm('inventory:write'), async function (req) {
  const s = await countOr404(req.params.id);
  if (s.status !== 'draft') throw conflict('The count is ' + s.status);
  const b = req.body || {};
  await db.transaction(async function (c) {
    for (const [i, x] of (Array.isArray(b.lines) ? b.lines : []).entries()) {
      const id = coerce('lines[' + (i + 1) + '].id', { type: 'int', required: true }, x.id);
      const v = x.counted_qty === '' || x.counted_qty === null || x.counted_qty === undefined ? null : coerce('lines[' + (i + 1) + '].counted_qty', { type: 'number', min: 0 }, x.counted_qty);
      const u = await c.query('UPDATE stock_count_lines SET counted_qty=?, note=? WHERE id=? AND count_id=?', [v, coerce('note', { type: 'string', max: 200 }, x.note) || null, id, s.id]);
      if (!u.affectedRows) throw bad('lines[' + (i + 1) + '].id: not a line of this count', { field: 'lines' });
    }
    for (const [i, x] of (Array.isArray(b.add) ? b.add : []).entries()) {
      const mid = coerce('add[' + (i + 1) + '].material_id', { type: 'int', required: true }, x.material_id);
      const m = (await c.query('SELECT unit_cost FROM materials WHERE id=?', [mid]))[0];
      if (!m) throw bad('add[' + (i + 1) + '].material_id: no such material', { field: 'add' });
      const lot = coerce('lot_no', { type: 'string', max: 60 }, x.lot_no) || '';
      if ((await c.query('SELECT id FROM stock_count_lines WHERE count_id=? AND material_id=? AND lot_no=?', [s.id, mid, lot]))[0]) throw conflict('That material and lot are already on the count');
      await c.query('INSERT INTO stock_count_lines (count_id, material_id, lot_no, expiry_date, system_qty, counted_qty, unit_cost, note) VALUES (?,?,?,?,0,?,?,?)',
        [s.id, mid, lot, coerce('expiry_date', { type: 'date' }, x.expiry_date) || null, coerce('add[' + (i + 1) + '].counted_qty', { type: 'number', required: true, min: 0 }, x.counted_qty), m.unit_cost, coerce('note', { type: 'string', max: 200 }, x.note) || null]);
    }
  });
  return { ok: true };
});

/**
 * Post a count: every line must be counted. The difference to the system quantity frozen at the start is booked as
 * an adjustment of that lot at the location (movements since then are kept).
 */
r.post('/stock/counts/:id/post', requirePerm('inventory:write'), async function (req) {
  return db.transaction(async function (c) {
    const q = c.query.bind(c);
    const s = (await q('SELECT * FROM stock_counts WHERE id=? FOR UPDATE', [req.params.id]))[0];
    if (!s) throw notFound('No such stock count');
    if (s.status !== 'draft') throw conflict('The count is ' + s.status);
    const lines = await q('SELECT x.*, m.code FROM stock_count_lines x JOIN materials m ON m.id=x.material_id WHERE x.count_id=? ORDER BY x.id', [s.id]);
    const missing = lines.filter(function (x) { return x.counted_qty === null; });
    if (missing.length) throw conflict(missing.length + ' line(s) not counted yet (' + missing.slice(0, 5).map(function (x) { return x.code + (x.lot_no ? ' ' + x.lot_no : ''); }).join(', ') + ')');
    let adj = 0; let value = 0;
    for (const x of lines) {
      const diff = r3(Number(x.counted_qty) - Number(x.system_qty));
      let txn = null;
      if (Math.abs(diff) >= 0.0005) {
        if (diff > 0) txn = await stock.post(q, { material_id: x.material_id, txn_type: 'adjustment', quantity: diff, location_id: s.location_id, lot_no: x.lot_no || null, expiry_date: d10(x.expiry_date), notes: 'Stock count ' + s.count_no + (x.note ? ': ' + x.note : ''), user_id: req.user.id });
        else txn = await stock.post(q, { material_id: x.material_id, txn_type: 'adjustment', quantity: diff, location_id: s.location_id, lot_no: x.lot_no || '', from_lot: true, notes: 'Stock count ' + s.count_no + (x.note ? ': ' + x.note : ''), user_id: req.user.id });
        adj++; value += diff * Number(x.unit_cost || 0);
      }
      await q('UPDATE stock_count_lines SET diff_qty=?, txn_id=? WHERE id=?', [diff, txn ? txn.id : null, x.id]);
    }
    await q("UPDATE stock_counts SET status='posted', posted_by=?, posted_at=? WHERE id=?", [req.user.id, db.now(), s.id]);
    await audit(req, 'post', 'stock_counts', s.id, { count_no: s.count_no, adjustments: adj, value: r2(value) });
    return { ok: true, status: 'posted', adjustments: adj, diff_value: r2(value) };
  });
});

r.post('/stock/counts/:id/cancel', requirePerm('inventory:write'), async function (req) {
  const s = await countOr404(req.params.id);
  if (s.status !== 'draft') throw conflict('The count is ' + s.status);
  await db.query("UPDATE stock_counts SET status='cancelled' WHERE id=?", [s.id]);
  await audit(req, 'cancel', 'stock_counts', s.id, { count_no: s.count_no });
  return { ok: true, status: 'cancelled' };
});

module.exports = { router: r };
