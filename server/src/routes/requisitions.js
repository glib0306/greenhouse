'use strict';
/**
 * Purchase requisitions (SRS 3.16): a request for materials, approved before anything is bought.
 *
 *   draft --submit--> submitted --approve--> approved --order--> ordered
 *                               \--reject--> rejected (can be edited and submitted again)
 *   draft / submitted / approved --cancel--> cancelled
 *
 * Anyone who works with stock (inventory:write) raises requisitions; purchasing:approve decides. "Order" turns the
 * approved lines into one draft purchase order per supplier (the line's supplier, else the material's usual one),
 * priced at the estimate or the material's last cost, and links each line to its order.
 * The estimate is in the base currency; for a supplier in another currency the price is converted at today's rate.
 */
const { Router, bad, notFound, conflict } = require('../lib/http');
const { requirePerm, audit } = require('../lib/auth');
const { coerce } = require('../lib/resource');
const { nextDocNo, money } = require('../lib/erp');
const fx = require('../lib/fx');
const db = require('../db');
const r = new Router();

const STATUSES = ['draft', 'submitted', 'approved', 'rejected', 'ordered', 'cancelled'];

async function reqOr404(id) {
  const x = await db.one('SELECT p.*, u.display_name AS requested_by_name, d.display_name AS decided_by_name, g.code AS greenhouse_code FROM purchase_requisitions p ' +
    'LEFT JOIN users u ON u.id=p.requested_by LEFT JOIN users d ON d.id=p.decided_by LEFT JOIN greenhouses g ON g.id=p.greenhouse_id WHERE p.id=?', [id]);
  if (!x) throw notFound('No such requisition');
  return x;
}
async function linesOf(id) {
  return db.query('SELECT l.*, m.code AS material_code, m.name AS material_name, m.name_zh AS material_name_zh, m.unit, m.unit_cost, m.current_stock, m.min_stock, ' +
    'COALESCE(l.supplier_id, m.supplier_id) AS eff_supplier_id, s.name AS supplier_name, po.po_no, po.status AS po_status ' +
    'FROM purchase_requisition_lines l JOIN materials m ON m.id=l.material_id LEFT JOIN suppliers s ON s.id=COALESCE(l.supplier_id, m.supplier_id) ' +
    'LEFT JOIN purchase_orders po ON po.id=l.purchase_order_id WHERE l.requisition_id=? ORDER BY l.id', [id]);
}
function header(b) {
  return {
    department: coerce('department', { type: 'string', max: 80 }, b.department) || null,
    greenhouse_id: b.greenhouse_id === '' || b.greenhouse_id === null || b.greenhouse_id === undefined ? null : coerce('greenhouse_id', { type: 'int' }, b.greenhouse_id),
    need_date: coerce('need_date', { type: 'date' }, b.need_date) || null,
    reason: coerce('reason', { type: 'string', max: 500 }, b.reason) || null
  };
}
async function parseLines(list) {
  if (!Array.isArray(list) || !list.length) throw bad('lines: at least one material', { field: 'lines' });
  if (list.length > 200) throw bad('lines: at most 200');
  const out = [];
  for (let i = 0; i < list.length; i++) {
    const l = list[i] || {}; const n = 'lines[' + i + '].';
    const mid = coerce(n + 'material_id', { type: 'int', required: true }, l.material_id);
    if (!(await db.one('SELECT id FROM materials WHERE id=?', [mid]))) throw bad(n + 'material_id: no such material', { field: 'lines' });
    const qty = coerce(n + 'quantity', { type: 'number', required: true, min: 0.001 }, l.quantity);
    const price = l.est_unit_price === '' || l.est_unit_price === null || l.est_unit_price === undefined ? null : coerce(n + 'est_unit_price', { type: 'number', min: 0 }, l.est_unit_price);
    const sid = l.supplier_id === '' || l.supplier_id === null || l.supplier_id === undefined ? null : coerce(n + 'supplier_id', { type: 'int' }, l.supplier_id);
    if (sid && !(await db.one('SELECT id FROM suppliers WHERE id=?', [sid]))) throw bad(n + 'supplier_id: no such supplier', { field: 'lines' });
    out.push([mid, qty, price, sid, coerce(n + 'notes', { type: 'string', max: 200 }, l.notes) || null]);
  }
  return out;
}
async function writeLines(c, id, lines) {
  await c.query('DELETE FROM purchase_requisition_lines WHERE requisition_id=?', [id]);
  for (const l of lines) await c.query('INSERT INTO purchase_requisition_lines (requisition_id, material_id, quantity, est_unit_price, supplier_id, notes) VALUES (?,?,?,?,?,?)', [id].concat(l));
}
const ownOrManager = function (req, x) {
  if (x.requested_by === req.user.id) return;
  const p = req.user.permissions || [];
  if (p.indexOf('*') >= 0 || p.indexOf('purchasing:*') >= 0 || p.indexOf('purchasing:approve') >= 0) return;
  throw conflict('Only the requester or a purchasing approver can change this requisition');
};

r.get('/purchase-requisitions', requirePerm('inventory:read'), async function (req) {
  const where = []; const p = [];
  const st = String(req.query.status || 'open');
  if (st === 'open') where.push("p.status IN ('draft','submitted','approved','rejected')");
  else if (st !== 'all') { where.push('p.status=?'); p.push(coerce('status', { type: 'enum', values: STATUSES }, st)); }
  if (req.query.mine === '1') { where.push('p.requested_by=?'); p.push(req.user.id); }
  const pageSize = Math.min(Math.max(parseInt(req.query.pageSize, 10) || 25, 1), 200), page = Math.max(parseInt(req.query.page, 10) || 1, 1);
  const w = where.length ? ' WHERE ' + where.join(' AND ') : '';
  const total = (await db.one('SELECT COUNT(*) AS n FROM purchase_requisitions p' + w, p)).n;
  const rows = await db.query('SELECT p.*, u.display_name AS requested_by_name, d.display_name AS decided_by_name, g.code AS greenhouse_code, ' +
    '(SELECT COUNT(*) FROM purchase_requisition_lines l WHERE l.requisition_id=p.id) AS line_count, ' +
    '(SELECT IFNULL(SUM(l.quantity * COALESCE(l.est_unit_price, m.unit_cost, 0)),0) FROM purchase_requisition_lines l JOIN materials m ON m.id=l.material_id WHERE l.requisition_id=p.id) AS est_total ' +
    'FROM purchase_requisitions p LEFT JOIN users u ON u.id=p.requested_by LEFT JOIN users d ON d.id=p.decided_by LEFT JOIN greenhouses g ON g.id=p.greenhouse_id' + w +
    " ORDER BY FIELD(p.status,'submitted','approved','draft','rejected','ordered','cancelled'), p.id DESC LIMIT " + pageSize + ' OFFSET ' + ((page - 1) * pageSize), p);
  rows.forEach(function (x) { x.est_total = money(x.est_total); });
  return { rows: rows, total: Number(total), page: page, pageSize: pageSize };
});

r.get('/purchase-requisitions/:id', requirePerm('inventory:read'), async function (req) {
  const x = await reqOr404(req.params.id);
  x.lines = await linesOf(x.id);
  x.est_total = money(x.lines.reduce(function (s, l) { return s + Number(l.quantity) * Number(l.est_unit_price !== null ? l.est_unit_price : (l.unit_cost || 0)); }, 0));
  return x;
});

r.post('/purchase-requisitions', requirePerm('inventory:write'), async function (req) {
  const b = req.body || {};
  const h = header(b); const lines = await parseLines(b.lines);
  return db.transaction(async function (c) {
    const no = await nextDocNo(c.query.bind(c), 'purchase_requisitions', 'req_no', 'PR-' + db.today().slice(0, 4) + '-');
    const ins = await c.query('INSERT INTO purchase_requisitions (req_no, requested_by, department, greenhouse_id, need_date, reason, status) VALUES (?,?,?,?,?,?,?)',
      [no, req.user.id, h.department, h.greenhouse_id, h.need_date, h.reason, b.submit ? 'submitted' : 'draft']);
    await writeLines(c, ins.insertId, lines);
    await audit(req, 'create', 'purchase_requisitions', ins.insertId, { req_no: no, lines: lines.length });
    return { id: ins.insertId, req_no: no, status: b.submit ? 'submitted' : 'draft' };
  });
});

r.put('/purchase-requisitions/:id', requirePerm('inventory:write'), async function (req) {
  const x = await reqOr404(req.params.id);
  ownOrManager(req, x);
  if (['draft', 'rejected'].indexOf(x.status) < 0) throw conflict('Only a draft or rejected requisition can be changed');
  const b = req.body || {};
  const h = header(b); const lines = await parseLines(b.lines);
  await db.transaction(async function (c) {
    await c.query("UPDATE purchase_requisitions SET department=?, greenhouse_id=?, need_date=?, reason=?, status='draft', decided_by=NULL, decided_at=NULL, decision_note=NULL WHERE id=?", [h.department, h.greenhouse_id, h.need_date, h.reason, x.id]);
    await writeLines(c, x.id, lines);
  });
  await audit(req, 'update', 'purchase_requisitions', x.id, { lines: lines.length });
  return { ok: true, status: 'draft' };
});

r.post('/purchase-requisitions/:id/submit', requirePerm('inventory:write'), async function (req) {
  const x = await reqOr404(req.params.id);
  ownOrManager(req, x);
  if (['draft', 'rejected'].indexOf(x.status) < 0) throw conflict('Requisition is ' + x.status);
  await db.query("UPDATE purchase_requisitions SET status='submitted' WHERE id=?", [x.id]);
  await audit(req, 'submit', 'purchase_requisitions', x.id, { req_no: x.req_no });
  return { ok: true, status: 'submitted' };
});

['approve', 'reject'].forEach(function (action) {
  r.post('/purchase-requisitions/:id/' + action, requirePerm('purchasing:approve'), async function (req) {
    const x = await reqOr404(req.params.id);
    if (x.status !== 'submitted') throw conflict('Only a submitted requisition can be ' + (action === 'approve' ? 'approved' : 'rejected') + ' (it is ' + x.status + ')');
    const note = coerce('note', { type: 'string', max: 300 }, (req.body || {}).note) || null;
    if (action === 'reject' && !note) throw bad('note: give the reason for rejecting', { field: 'note' });
    if (x.requested_by === req.user.id && action === 'approve') {
      const p = req.user.permissions || [];
      if (p.indexOf('*') < 0) throw conflict('A requisition cannot be approved by the person who raised it');
    }
    const status = action === 'approve' ? 'approved' : 'rejected';
    await db.query('UPDATE purchase_requisitions SET status=?, decided_by=?, decided_at=?, decision_note=? WHERE id=?', [status, req.user.id, db.now(), note, x.id]);
    await audit(req, action, 'purchase_requisitions', x.id, { req_no: x.req_no, note: note });
    return { ok: true, status: status };
  });
});

r.post('/purchase-requisitions/:id/cancel', requirePerm('inventory:write'), async function (req) {
  const x = await reqOr404(req.params.id);
  ownOrManager(req, x);
  if (['draft', 'submitted', 'approved', 'rejected'].indexOf(x.status) < 0) throw conflict('Requisition is ' + x.status);
  await db.query("UPDATE purchase_requisitions SET status='cancelled' WHERE id=?", [x.id]);
  await audit(req, 'cancel', 'purchase_requisitions', x.id, { req_no: x.req_no });
  return { ok: true, status: 'cancelled' };
});

/** Approved lines -> one draft purchase order per supplier. */
r.post('/purchase-requisitions/:id/order', requirePerm('purchasing:write'), async function (req) {
  const x = await reqOr404(req.params.id);
  if (x.status !== 'approved') throw conflict('Only an approved requisition can be ordered (it is ' + x.status + ')');
  const lines = (await linesOf(x.id)).filter(function (l) { return !l.purchase_order_id; });
  const noSup = lines.filter(function (l) { return !l.eff_supplier_id; });
  if (noSup.length) throw conflict('No supplier for ' + noSup.map(function (l) { return l.material_code; }).join(', ') + ': choose one on the line (edit needs the requisition reopened) or set the material\'s usual supplier', { materials: noSup.map(function (l) { return l.material_id; }) });
  const by = {}; lines.forEach(function (l) { (by[l.eff_supplier_id] = by[l.eff_supplier_id] || []).push(l); });
  const erp = require('./erp');
  const q = function (s, p) { return db.query(s, p); };
  const orders = await db.transaction(async function (c) {
    const out = [];
    for (const sid of Object.keys(by)) {
      const su = await db.one('SELECT currency FROM suppliers WHERE id=?', [sid]);
      const cur = await fx.pick(q, null, su && su.currency);
      const rate = await fx.rateOn(q, cur, db.today());
      const body = { supplier_id: Number(sid), order_date: db.today(), expected_date: x.need_date ? String(x.need_date).slice(0, 10) : null,
        notes: ('From requisition ' + x.req_no + (x.reason ? ': ' + x.reason : '')).slice(0, 500),
        lines: by[sid].map(function (l) {
          const basePrice = l.est_unit_price !== null ? Number(l.est_unit_price) : Number(l.unit_cost || 0);
          return { material_id: l.material_id, quantity: Number(l.quantity), unit_price: Math.round(basePrice / rate * 10000) / 10000, description: l.notes || '' };
        }) };
      const po = await erp.createPurchaseOrder(c, req, body, { requisition_id: x.id });
      await c.query('UPDATE purchase_requisition_lines SET purchase_order_id=? WHERE id IN (?)', [po.id, by[sid].map(function (l) { return l.id; })]);
      out.push({ id: po.id, po_no: po.po_no, supplier_id: Number(sid), lines: by[sid].length, currency: po.currency });
    }
    await c.query("UPDATE purchase_requisitions SET status='ordered' WHERE id=?", [x.id]);
    return out;
  });
  await audit(req, 'order', 'purchase_requisitions', x.id, { req_no: x.req_no, orders: orders.map(function (o) { return o.po_no; }) });
  return { ok: true, status: 'ordered', orders: orders };
});

module.exports = { router: r };
