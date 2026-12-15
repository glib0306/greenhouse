'use strict';
/**
 * Recall management (SRS 3.17): a product recall, or a mock-recall drill, over one or more batches.
 *
 *   draft   batches chosen; the trace lists every customer order line that carries one of them
 *   open    customers are notified and stock recovered line by line; each batch gets a batch event
 *   closed  root cause and corrective action recorded; every customer line must have been notified
 *
 * The trace runs forward (batch -> sales order lines -> customers) and backward (batch -> seed lot and supplier,
 * pesticide treatments, material lots issued). Effectiveness = quantity recovered / quantity on the traced lines.
 */
const { Router, bad, notFound, conflict } = require('../lib/http');
const { requirePerm, audit } = require('../lib/auth');
const { coerce } = require('../lib/resource');
const db = require('../db');
const r = new Router();

const CLASSES = ['I', 'II', 'III'];
const CONTACT_STATUS = ['pending', 'notified', 'recovered', 'closed'];

async function nextRecallNo(q) {
  const prefix = 'RC-' + new Date().getFullYear() + '-';
  const row = (await q('SELECT recall_no AS v FROM recalls WHERE recall_no LIKE ? ORDER BY id DESC LIMIT 1', [prefix + '%']))[0];
  const n = row ? parseInt(String(row.v).slice(prefix.length), 10) + 1 : 1;
  return prefix + String(isNaN(n) ? 1 : n).padStart(4, '0');
}
/** Customer order lines carrying the batches (draft and cancelled orders excluded). */
async function forwardTrace(q, batchIds) {
  if (!batchIds.length) return [];
  return q("SELECT sol.id AS so_line_id, so.id AS sales_order_id, so.so_no, so.status AS so_status, so.customer_id, so.delivery_date, so.delivered_at, sol.batch_id, sol.description, sol.quantity, sol.unit " +
    "FROM sales_order_lines sol JOIN sales_orders so ON so.id=sol.sales_order_id WHERE sol.batch_id IN (?) AND so.status NOT IN ('draft','cancelled') ORDER BY so.customer_id, so.id, sol.id", [batchIds]);
}
/** Adds contact lines for traced order lines not yet on the recall. Returns how many were added. */
async function syncContacts(q, recallId) {
  const ids = (await q('SELECT batch_id FROM recall_batches WHERE recall_id=?', [recallId])).map(function (x) { return x.batch_id; });
  const lines = await forwardTrace(q, ids);
  const have = {}; (await q('SELECT so_line_id FROM recall_contacts WHERE recall_id=?', [recallId])).forEach(function (x) { have[x.so_line_id] = true; });
  let n = 0;
  for (const l of lines) {
    if (have[l.so_line_id]) continue;
    await q('INSERT INTO recall_contacts (recall_id, customer_id, sales_order_id, so_line_id, batch_id, description, qty_shipped, unit) VALUES (?,?,?,?,?,?,?,?)', [recallId, l.customer_id, l.sales_order_id, l.so_line_id, l.batch_id, String(l.description || '').slice(0, 200), l.quantity, l.unit]);
    n++;
  }
  return n;
}
function header(b, create) {
  const h = {};
  if (create || b.title !== undefined) h.title = coerce('title', { type: 'string', required: true, max: 200 }, b.title);
  if (create || b.reason !== undefined) h.reason = coerce('reason', { type: 'string', required: true, max: 1000 }, b.reason);
  if (create || b.recall_class !== undefined) h.recall_class = coerce('recall_class', { type: 'enum', values: CLASSES, required: true }, b.recall_class || 'II');
  if (create || b.is_drill !== undefined) h.is_drill = coerce('is_drill', { type: 'bool' }, b.is_drill);
  if (b.root_cause !== undefined) h.root_cause = coerce('root_cause', { type: 'string', max: 1000 }, b.root_cause);
  if (b.corrective_action !== undefined) h.corrective_action = coerce('corrective_action', { type: 'string', max: 1000 }, b.corrective_action);
  return h;
}
async function load(id) {
  const rc = await db.one('SELECT r.*, u.username AS created_by_name FROM recalls r LEFT JOIN users u ON u.id=r.created_by WHERE r.id=?', [id]);
  if (!rc) throw notFound('Recall not found');
  return rc;
}
async function batchEvent(c, rc, text) {
  const ids = (await c.query('SELECT batch_id FROM recall_batches WHERE recall_id=?', [rc.id])).map(function (x) { return x.batch_id; });
  for (const b of ids) await c.query('INSERT INTO batch_events (batch_id, stage, description, occurred_at) VALUES (?,?,?,NOW())', [b, 'recall', (rc.is_drill ? 'Mock recall ' : 'Recall ') + rc.recall_no + ': ' + text]);
}

r.get('/recalls', requirePerm('quality:read'), async function (req) {
  const where = []; const p = [];
  if (req.query.status && req.query.status !== 'all') { where.push('r.status=?'); p.push(String(req.query.status)); }
  const rows = await db.query('SELECT r.*, (SELECT COUNT(*) FROM recall_batches rb WHERE rb.recall_id=r.id) AS batches, (SELECT COUNT(DISTINCT customer_id) FROM recall_contacts rc WHERE rc.recall_id=r.id) AS customers, ' +
    '(SELECT COALESCE(SUM(qty_shipped),0) FROM recall_contacts rc WHERE rc.recall_id=r.id) AS qty_shipped, (SELECT COALESCE(SUM(qty_recovered),0) FROM recall_contacts rc WHERE rc.recall_id=r.id) AS qty_recovered, ' +
    "(SELECT COUNT(*) FROM recall_contacts rc WHERE rc.recall_id=r.id AND rc.status='pending') AS pending FROM recalls r" + (where.length ? ' WHERE ' + where.join(' AND ') : '') + ' ORDER BY r.id DESC LIMIT 200', p);
  rows.forEach(function (x) { x.effectiveness_pct = Number(x.qty_shipped) > 0 ? Math.round(1000 * Number(x.qty_recovered) / Number(x.qty_shipped)) / 10 : null; });
  return { rows: rows };
});

r.get('/recalls/:id', requirePerm('quality:read'), async function (req) {
  const rc = await load(req.params.id);
  const batches = await db.query('SELECT b.id, b.batch_no, b.status, b.start_date, b.harvest_date, b.yield_kg, b.seed_lot, c.name_en AS crop, c.name_zh AS crop_zh, g.code AS greenhouse, s.name AS seed_supplier, ' +
    '(SELECT COALESCE(SUM(h.quantity_kg),0) FROM harvest_records h WHERE h.batch_id=b.id) AS harvested_kg FROM recall_batches rb JOIN batches b ON b.id=rb.batch_id JOIN crops c ON c.id=b.crop_id ' +
    'JOIN greenhouses g ON g.id=b.greenhouse_id LEFT JOIN suppliers s ON s.id=b.supplier_id WHERE rb.recall_id=? ORDER BY b.batch_no', [rc.id]);
  const ids = batches.map(function (b) { return b.id; });
  const contacts = await db.query('SELECT rc.*, cu.code AS customer_code, cu.name AS customer_name, cu.contact AS customer_contact, cu.phone AS customer_phone, so.so_no, so.status AS so_status, b.batch_no ' +
    'FROM recall_contacts rc JOIN customers cu ON cu.id=rc.customer_id LEFT JOIN sales_orders so ON so.id=rc.sales_order_id LEFT JOIN batches b ON b.id=rc.batch_id WHERE rc.recall_id=? ORDER BY cu.name, rc.id', [rc.id]);
  const treatments = ids.length ? await db.query('SELECT t.treatment_no, t.applied_at, t.product_name, t.active_ingredient, t.dose, t.dose_unit, t.phi_days, b.batch_no FROM pest_treatments t JOIN batches b ON b.id=t.batch_id WHERE t.batch_id IN (?) ORDER BY t.applied_at', [ids]) : [];
  const materials = ids.length ? await db.query("SELECT mt.created_at, m.code, m.name, mt.txn_type, mt.quantity, m.unit, mt.lot_no, b.batch_no FROM material_transactions mt JOIN materials m ON m.id=mt.material_id JOIN batches b ON b.id=mt.batch_id WHERE mt.batch_id IN (?) ORDER BY mt.created_at LIMIT 500", [ids]) : [];
  const shipped = contacts.reduce(function (s, x) { return s + Number(x.qty_shipped); }, 0), recovered = contacts.reduce(function (s, x) { return s + Number(x.qty_recovered); }, 0);
  return Object.assign(rc, { batches: batches, contacts: contacts, treatments: treatments, materials: materials,
    stats: { customers: contacts.map(function (x) { return x.customer_id; }).filter(function (v, i, a) { return a.indexOf(v) === i; }).length, lines: contacts.length,
      pending: contacts.filter(function (x) { return x.status === 'pending'; }).length, qty_shipped: shipped, qty_recovered: recovered, effectiveness_pct: shipped > 0 ? Math.round(1000 * recovered / shipped) / 10 : null } });
});

r.post('/recalls', requirePerm('quality:write'), async function (req) {
  const b = req.body || {};
  const h = header(b, true);
  if (!Array.isArray(b.batch_ids) || !b.batch_ids.length) throw bad('Choose at least one batch', { field: 'batch_ids' });
  const ids = b.batch_ids.map(function (x) { return coerce('batch_ids', { type: 'int', required: true }, x); }).filter(function (v, i, a) { return a.indexOf(v) === i; });
  if (ids.length > 200) throw bad('At most 200 batches per recall', { field: 'batch_ids' });
  const found = await db.query('SELECT id FROM batches WHERE id IN (?)', [ids]);
  if (found.length !== ids.length) throw bad('Batch not found', { field: 'batch_ids' });
  return db.transaction(async function (c) {
    const q = c.query.bind(c);
    const no = await nextRecallNo(q);
    const ins = await q('INSERT INTO recalls (recall_no, title, reason, recall_class, is_drill, status, created_by) VALUES (?,?,?,?,?,\'draft\',?)', [no, h.title, h.reason, h.recall_class, h.is_drill ? 1 : 0, req.user.id]);
    for (const id of ids) await q('INSERT INTO recall_batches (recall_id, batch_id) VALUES (?,?)', [ins.insertId, id]);
    const n = await syncContacts(q, ins.insertId);
    await audit(req, 'create', 'recalls', ins.insertId, { recall_no: no, batches: ids.length, contacts: n });
    return { id: ins.insertId, recall_no: no, contacts: n };
  });
});

r.put('/recalls/:id', requirePerm('quality:write'), async function (req) {
  const rc = await load(req.params.id);
  if (rc.status === 'closed') throw conflict('A closed recall cannot be edited');
  const h = header(req.body || {}, false);
  if (rc.status !== 'draft') delete h.is_drill; // a drill stays a drill once opened
  const cols = Object.keys(h);
  if (!cols.length) throw bad('No valid fields to update');
  await db.query('UPDATE recalls SET ' + cols.map(function (k) { return db.escapeId(k) + '=?'; }).join(', ') + ' WHERE id=?', cols.map(function (k) { return h[k]; }).concat([rc.id]));
  await audit(req, 'update', 'recalls', rc.id, h);
  return { id: rc.id };
});

/** Re-runs the forward trace: order lines created since the recall started are added (open recalls too). */
r.post('/recalls/:id/refresh', requirePerm('quality:write'), async function (req) {
  const rc = await load(req.params.id);
  if (rc.status === 'closed') throw conflict('Recall is closed');
  const n = await db.transaction(function (c) { return syncContacts(c.query.bind(c), rc.id); });
  await audit(req, 'refresh', 'recalls', rc.id, { added: n });
  return { added: n };
});

r.post('/recalls/:id/open', requirePerm('quality:write'), async function (req) {
  const rc = await load(req.params.id);
  if (rc.status !== 'draft') throw conflict('Only a draft recall can be opened');
  await db.transaction(async function (c) {
    await syncContacts(c.query.bind(c), rc.id);
    await c.query("UPDATE recalls SET status='open', opened_at=NOW() WHERE id=?", [rc.id]);
    await batchEvent(c, rc, 'opened (' + rc.title + ')');
  });
  await audit(req, 'open', 'recalls', rc.id);
  return { ok: true };
});

r.put('/recalls/:id/contacts/:cid', requirePerm('quality:write'), async function (req) {
  const rc = await load(req.params.id);
  if (rc.status !== 'open') throw conflict(rc.status === 'draft' ? 'Open the recall before recording customer contact' : 'Recall is closed');
  const ct = await db.one('SELECT * FROM recall_contacts WHERE id=? AND recall_id=?', [req.params.cid, rc.id]);
  if (!ct) throw notFound('Customer line not found');
  const b = req.body || {}; const d = {};
  if (b.status !== undefined) d.status = coerce('status', { type: 'enum', values: CONTACT_STATUS, required: true }, b.status);
  if (b.qty_recovered !== undefined) {
    d.qty_recovered = coerce('qty_recovered', { type: 'number', min: 0, required: true }, b.qty_recovered);
    if (d.qty_recovered > Number(ct.qty_shipped) + 1e-9) throw bad('Recovered quantity cannot exceed the quantity on the order line (' + Number(ct.qty_shipped) + ')', { field: 'qty_recovered' });
  }
  if (b.notes !== undefined) d.notes = coerce('notes', { type: 'string', max: 500 }, b.notes);
  const st = d.status || ct.status;
  if (st !== 'pending' && !ct.notified_at) d.notified_at = db.now();
  if (st === 'pending') d.notified_at = null;
  const cols = Object.keys(d);
  if (!cols.length) throw bad('No valid fields to update');
  await db.query('UPDATE recall_contacts SET ' + cols.map(function (k) { return db.escapeId(k) + '=?'; }).join(', ') + ' WHERE id=?', cols.map(function (k) { return d[k]; }).concat([ct.id]));
  await audit(req, 'update', 'recall_contacts', ct.id, d);
  return { id: ct.id };
});

r.post('/recalls/:id/close', requirePerm('quality:write'), async function (req) {
  const rc = await load(req.params.id);
  if (rc.status !== 'open') throw conflict('Only an open recall can be closed');
  const b = req.body || {};
  const rcause = coerce('root_cause', { type: 'string', required: true, max: 1000 }, b.root_cause !== undefined ? b.root_cause : rc.root_cause);
  const action = coerce('corrective_action', { type: 'string', required: true, max: 1000 }, b.corrective_action !== undefined ? b.corrective_action : rc.corrective_action);
  const pending = await db.one("SELECT COUNT(*) AS n FROM recall_contacts WHERE recall_id=? AND status='pending'", [rc.id]);
  if (Number(pending.n)) throw conflict(pending.n + ' customer line(s) not yet notified - notify every customer before closing');
  await db.transaction(async function (c) {
    await c.query("UPDATE recalls SET status='closed', closed_at=NOW(), root_cause=?, corrective_action=? WHERE id=?", [rcause, action, rc.id]);
    await batchEvent(c, rc, 'closed');
  });
  await audit(req, 'close', 'recalls', rc.id);
  return { ok: true };
});

r.del('/recalls/:id', requirePerm('quality:write'), async function (req) {
  const rc = await load(req.params.id);
  if (rc.status !== 'draft') throw conflict('Only a draft recall can be deleted; an opened recall stays on record');
  await db.query('DELETE FROM recalls WHERE id=?', [rc.id]);
  await audit(req, 'delete', 'recalls', rc.id, { recall_no: rc.recall_no });
  return { ok: true };
});

module.exports = { router: r };
