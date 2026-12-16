'use strict';
/**
 * ERP: Sales & customers, Purchasing, Finance (AR/AP, payments, expenses, P&L, batch costing), HR & payroll.
 * Integrated with MES data: goods receipts post inventory receipts (material_transactions + stock),
 * sales deliveries dispatch traced batches, batch costing reuses materials/labour/energy/water costing.
 */
const { Router, bad, notFound, conflict } = require('../lib/http');
const { requirePerm, audit } = require('../lib/auth');
const { mount, coerce } = require('../lib/resource');
const { money, erpSettings, nextDocNo, attendanceHours, computePayroll, insertRow, updateRow } = require('../lib/erp');
const chain = require('../lib/chain');
const { checkLookup } = require('../lib/lookups');
const fx = require('../lib/fx');
const db = require('../db');

const r = new Router();
const S = function (o) { return Object.assign({ type: 'string' }, o || {}); };
const I = function (o) { return Object.assign({ type: 'int' }, o || {}); };
const N = function (o) { return Object.assign({ type: 'number' }, o || {}); };
const D = function (o) { return Object.assign({ type: 'date' }, o || {}); };
const E = function (values, o) { return Object.assign({ type: 'enum', values: values }, o || {}); };
const year = function () { return new Date().getFullYear(); };
const addDays = function (date, n) { return db.formatDate(new Date(new Date(String(date).slice(0, 10) + 'T00:00:00').getTime() + n * 86400000)).slice(0, 10); };
const ymd = function (v) { return v instanceof Date ? db.formatDate(v).slice(0, 10) : String(v).slice(0, 10); };

/* ============================ Master data / simple resources ============================ */
const defs = {
  customers: {
    table: 'customers', perm: 'sales', search: ['t.code', 't.name', 't.name_zh', 't.contact'], filters: { customer_type: 't.customer_type', status: 't.status' }, order: 't.code',
    select: "SELECT t.*, (SELECT IFNULL(SUM((i.total - i.paid_amount) * i.fx_rate),0) FROM invoices i WHERE i.customer_id=t.id AND i.kind='ar' AND i.status IN ('open','partial')) AS balance, " +
      "(SELECT IFNULL(SUM(i.subtotal * i.fx_rate),0) FROM invoices i WHERE i.customer_id=t.id AND i.kind='ar' AND i.status<>'cancelled' AND i.issue_date >= DATE_SUB(CURDATE(), INTERVAL 365 DAY)) AS revenue_12m FROM customers t",
    fields: { code: S({ required: true, max: 40 }), name: S({ required: true, max: 150 }), name_zh: S({ max: 150 }), customer_type: E(['wholesale', 'retail', 'farm', 'restaurant', 'export', 'other']), contact: S(), phone: S({ max: 40 }), email: S({ max: 150 }), address: S(), country: S({ max: 80 }), credit_limit: N({ min: 0 }), payment_terms_days: I({ min: 0 }), status: E(['active', 'inactive']), currency: S({ max: 3 }) },
    beforeSave: async function (d) { if (d.currency !== undefined) d.currency = d.currency ? await fx.pick(db.query, d.currency) : null; }
  },
  expenses: {
    table: 'expenses', perm: 'finance', search: ['t.exp_no', 't.description'], filters: { category: 't.category', greenhouse_id: 't.greenhouse_id' }, order: 't.exp_date DESC, t.id DESC',
    select: 'SELECT t.*, g.code AS greenhouse_code, s.name AS supplier_name FROM expenses t LEFT JOIN greenhouses g ON g.id=t.greenhouse_id LEFT JOIN suppliers s ON s.id=t.supplier_id',
    fields: { exp_date: D({ required: true }), category: S({ required: true, max: 40 }), description: S({ required: true, max: 200 }), amount: N({ required: true, min: 0.01 }), greenhouse_id: I(), supplier_id: I(), currency: S({ max: 3 }) },
    beforeSave: async function (d, req, ex) {
      await checkLookup('expense_category', d.category, 'category', ex && ex.category);
      // Currency: as entered, else unchanged, else the supplier's, else base; rate of the expense date
      const sup = d.supplier_id ? await db.one('SELECT currency FROM suppliers WHERE id=?', [d.supplier_id]) : null;
      d.currency = await fx.pick(db.query, d.currency || (ex && ex.currency), sup && sup.currency);
      d.fx_rate = await fx.rateOn(db.query, d.currency, d.exp_date || (ex && ex.exp_date));
      if (!ex) { d.exp_no = await nextDocNo(db.query, 'expenses', 'exp_no', 'EXP-' + year() + '-'); d.user_id = req.user.id; }
    }
  },
  attendance: {
    table: 'attendance', perm: 'hr', filters: { employee_id: 't.employee_id', work_date: 't.work_date', status: 't.status' }, order: 't.work_date DESC, e.code',
    select: 'SELECT t.*, e.code AS employee_code, e.name AS employee_name, d.name AS department_name FROM attendance t STRAIGHT_JOIN employees e ON e.id=t.employee_id LEFT JOIN departments d ON d.id=e.department_id',
    fields: { employee_id: I({ required: true }), work_date: D({ required: true }), shift: E(['day', 'night', 'split']), clock_in: { type: 'time' }, clock_out: { type: 'time' }, break_min: I({ min: 0 }), hours: N({ min: 0 }), overtime_hours: N({ min: 0 }), status: E(['present', 'absent', 'leave', 'sick']), notes: S() },
    beforeSave: async function (d, req, ex) {
      const st = d.status || (ex && ex.status) || 'present';
      if (st !== 'present') { d.hours = 0; d.overtime_hours = 0; d.clock_in = null; d.clock_out = null; return; }
      const s = await erpSettings(db.query);
      const pick = function (k) { return d[k] !== undefined ? d[k] : ex && ex[k]; };
      const h = attendanceHours(pick('clock_in'), pick('clock_out'), pick('break_min') === undefined || pick('break_min') === null ? 60 : pick('break_min'), s['erp.std_hours']);
      if (h) { d.hours = h.hours; d.overtime_hours = h.overtime_hours; }
      else if (d.hours === undefined && !ex) throw bad('Enter clock-in and clock-out times or the hours worked');
      if (!ex) { const dup = await db.one('SELECT id FROM attendance WHERE employee_id=? AND work_date=?', [d.employee_id, d.work_date]); if (dup) throw conflict('A time card already exists for this employee and date'); }
    }
  },
  payments: {
    table: 'payments', perm: 'finance', readonly: true, search: ['t.pay_no', 't.reference', 'i.inv_no'], filters: { method: 't.method', kind: 'i.kind' }, order: 't.pay_date DESC, t.id DESC',
    select: 'SELECT t.*, i.inv_no, i.kind, i.currency, IFNULL(c.name, s.name) AS party_name, u.username FROM payments t STRAIGHT_JOIN invoices i ON i.id=t.invoice_id LEFT JOIN customers c ON c.id=i.customer_id LEFT JOIN suppliers s ON s.id=i.supplier_id LEFT JOIN users u ON u.id=t.user_id',
    fields: {}
  },
  invoices: {
    table: 'invoices', perm: 'finance', readonly: true, search: ['t.inv_no', 'c.name', 's.name', 'so.so_no', 'po.po_no'], filters: { kind: 't.kind', status: 't.status', customer_id: 't.customer_id', supplier_id: 't.supplier_id', unpaid: "(t.status IN ('open','partial'))" },
    sortable: { issue_date: 't.issue_date', due_date: 't.due_date', total: 't.total' }, order: 't.issue_date DESC, t.id DESC',
    select: "SELECT t.*, c.name AS customer_name, s.name AS supplier_name, IFNULL(c.name, s.name) AS party_name, so.so_no, po.po_no, ROUND(t.total - t.paid_amount, 2) AS balance, " +
      "(t.status IN ('open','partial') AND t.due_date < CURDATE()) AS overdue, GREATEST(0, DATEDIFF(CURDATE(), t.due_date)) AS days_overdue " +
      'FROM invoices t LEFT JOIN customers c ON c.id=t.customer_id LEFT JOIN suppliers s ON s.id=t.supplier_id LEFT JOIN sales_orders so ON so.id=t.sales_order_id LEFT JOIN purchase_orders po ON po.id=t.purchase_order_id',
    fields: {}
  },
  sales_orders: {
    table: 'sales_orders', perm: 'sales', readonly: true, search: ['t.so_no', 'c.name', 'c.code'], filters: { status: 't.status', customer_id: 't.customer_id' },
    sortable: { so_no: 't.so_no', order_date: 't.order_date', total: 't.total' }, order: 't.order_date DESC, t.id DESC',
    select: 'SELECT t.*, c.code AS customer_code, c.name AS customer_name, c.name_zh AS customer_name_zh, (SELECT COUNT(*) FROM sales_order_lines l WHERE l.sales_order_id=t.id) AS line_count, ' +
      "(SELECT i.inv_no FROM invoices i WHERE i.sales_order_id=t.id AND i.status<>'cancelled' LIMIT 1) AS inv_no FROM sales_orders t STRAIGHT_JOIN customers c ON c.id=t.customer_id",
    fields: {}
  },
  purchase_orders: {
    table: 'purchase_orders', perm: 'purchasing', readonly: true, search: ['t.po_no', 's.name', 's.code'], filters: { status: 't.status', supplier_id: 't.supplier_id' },
    sortable: { po_no: 't.po_no', order_date: 't.order_date', total: 't.total' }, order: 't.order_date DESC, t.id DESC',
    select: 'SELECT t.*, s.code AS supplier_code, s.name AS supplier_name, (SELECT COUNT(*) FROM purchase_order_lines l WHERE l.purchase_order_id=t.id) AS line_count, ' +
      '(SELECT ROUND(100*SUM(LEAST(l.received_qty, l.quantity))/NULLIF(SUM(l.quantity),0),0) FROM purchase_order_lines l WHERE l.purchase_order_id=t.id) AS received_pct, ' +
      "(SELECT i.inv_no FROM invoices i WHERE i.purchase_order_id=t.id AND i.status<>'cancelled' LIMIT 1) AS inv_no FROM purchase_orders t STRAIGHT_JOIN suppliers s ON s.id=t.supplier_id",
    fields: {}
  },
  goods_receipts: {
    table: 'goods_receipts', perm: 'purchasing', readonly: true, search: ['t.gr_no', 't.lot_no', 'po.po_no', 'm.name'], filters: { purchase_order_id: 't.purchase_order_id' }, order: 't.received_at DESC, t.id DESC',
    select: 'SELECT t.*, po.po_no, s.name AS supplier_name, m.code AS material_code, m.name AS material_name, m.name_zh AS material_name_zh, m.unit, u.username FROM goods_receipts t STRAIGHT_JOIN purchase_orders po ON po.id=t.purchase_order_id STRAIGHT_JOIN suppliers s ON s.id=po.supplier_id STRAIGHT_JOIN materials m ON m.id=t.material_id LEFT JOIN users u ON u.id=t.user_id',
    fields: {}
  },
  payroll_runs: {
    table: 'payroll_runs', perm: 'hr', readonly: true, filters: { status: 't.status' }, order: 't.period_end DESC, t.id DESC',
    select: 'SELECT t.*, u.username AS created_by_name FROM payroll_runs t LEFT JOIN users u ON u.id=t.created_by',
    fields: {}
  }
};
Object.keys(defs).forEach(function (k) { mount(r, '/' + k.replace(/_/g, '-'), defs[k]); });

/* ============================ Document helpers ============================ */
function parseLines(list, kind) {
  if (!Array.isArray(list) || !list.length) throw bad('At least one line is required', { field: 'lines' });
  if (list.length > 100) throw bad('A document can have at most 100 lines', { field: 'lines' });
  return list.map(function (l, i) {
    const n = 'lines[' + (i + 1) + '].';
    const qty = coerce(n + 'quantity', { type: 'number', required: true }, l.quantity);
    if (qty <= 0) throw bad(n + 'quantity must be positive', { field: 'lines' });
    const price = coerce(n + 'unit_price', { type: 'number', required: true, min: 0 }, l.unit_price);
    const out = { quantity: qty, unit_price: price, amount: money(qty * price) };
    if (kind === 'so') {
      out.crop_id = coerce(n + 'crop_id', { type: 'int' }, l.crop_id);
      out.batch_id = coerce(n + 'batch_id', { type: 'int' }, l.batch_id);
      out.description = coerce(n + 'description', { type: 'string', required: true, max: 200 }, l.description);
      out.unit = coerce(n + 'unit', { type: 'string', max: 20 }, l.unit) || 'kg';
    } else {
      out.material_id = coerce(n + 'material_id', { type: 'int', required: true }, l.material_id);
      out.description = coerce(n + 'description', { type: 'string', max: 200 }, l.description);
    }
    return out;
  });
}
function totals(lines, taxRate) {
  const subtotal = money(lines.reduce(function (t, l) { return t + l.amount; }, 0));
  const tax = money(subtotal * (Number(taxRate) || 0) / 100);
  return { subtotal: subtotal, tax_amount: tax, total: money(subtotal + tax) };
}
async function insertLines(c, table, fk, id, lines) {
  for (const l of lines) {
    const k = Object.keys(l);
    await c.query('INSERT INTO ' + table + ' (' + fk + ',' + k.join(',') + ') VALUES (?' + k.map(function () { return ',?'; }).join('') + ')', [id].concat(k.map(function (x) { return l[x]; })));
  }
}
async function lockDoc(c, table, id) {
  const row = (await c.query('SELECT * FROM ' + table + ' WHERE id=? FOR UPDATE', [id]))[0];
  if (!row) throw notFound();
  return row;
}
function requireStatus(doc, allowed, action) {
  if (allowed.indexOf(doc.status) < 0) throw conflict('Cannot ' + action + ' a document in status "' + doc.status + '"');
}

/* ============================ Sales ============================ */
async function soHeader(b, isCreate) {
  const s = await erpSettings(db.query);
  const customerId = coerce('customer_id', { type: 'int', required: true }, b.customer_id);
  const orderDate = coerce('order_date', { type: 'date', required: isCreate }, b.order_date) || db.today();
  const cu = await db.one('SELECT currency FROM customers WHERE id=?', [customerId]);
  const currency = await fx.pick(db.query, b.currency, cu && cu.currency);
  return {
    customer_id: customerId,
    order_date: orderDate,
    currency: currency, fx_rate: await fx.rateOn(db.query, currency, orderDate),
    delivery_date: coerce('delivery_date', { type: 'date' }, b.delivery_date),
    tax_rate: b.tax_rate === undefined || b.tax_rate === '' || b.tax_rate === null ? s['erp.tax_rate'] : coerce('tax_rate', { type: 'number', min: 0, max: 100 }, b.tax_rate),
    notes: coerce('notes', { type: 'string', max: 500 }, b.notes)
  };
}

r.get('/sales-orders/:id/lines', requirePerm('sales:read'), async function (req) {
  return { rows: await db.query('SELECT l.*, c.name_en AS crop_name, c.name_zh AS crop_name_zh, b.batch_no FROM sales_order_lines l LEFT JOIN crops c ON c.id=l.crop_id LEFT JOIN batches b ON b.id=l.batch_id WHERE l.sales_order_id=? ORDER BY l.id', [req.params.id]) };
});

r.post('/sales-orders', requirePerm('sales:write'), async function (req) {
  const b = req.body || {};
  const h = await soHeader(b, true); const lines = parseLines(b.lines, 'so');
  const cust = await db.one('SELECT id, status FROM customers WHERE id=?', [h.customer_id]);
  if (!cust) throw bad('customer_id: customer not found', { field: 'customer_id' });
  if (cust.status !== 'active') throw bad('Customer is inactive', { field: 'customer_id' });
  return db.transaction(async function (c) {
    const no = await nextDocNo(c.query.bind(c), 'sales_orders', 'so_no', 'SO-' + year() + '-');
    const ins = await insertRow(c.query.bind(c), 'sales_orders', Object.assign({ so_no: no, status: 'draft', created_by: req.user.id }, h, totals(lines, h.tax_rate)));
    await insertLines(c, 'sales_order_lines', 'sales_order_id', ins.insertId, lines);
    await audit(req, 'create', 'sales_orders', ins.insertId, { so_no: no, lines: lines.length });
    return { id: ins.insertId, so_no: no };
  });
});

r.put('/sales-orders/:id', requirePerm('sales:write'), async function (req) {
  const b = req.body || {};
  const h = await soHeader(b, false); const lines = parseLines(b.lines, 'so');
  return db.transaction(async function (c) {
    const so = await lockDoc(c, 'sales_orders', req.params.id);
    requireStatus(so, ['draft'], 'edit');
    await updateRow(c.query.bind(c), 'sales_orders', so.id, Object.assign({}, h, totals(lines, h.tax_rate)));
    await c.query('DELETE FROM sales_order_lines WHERE sales_order_id=?', [so.id]);
    await insertLines(c, 'sales_order_lines', 'sales_order_id', so.id, lines);
    await audit(req, 'update', 'sales_orders', so.id, { lines: lines.length });
    return { id: so.id };
  });
});

r.post('/sales-orders/:id/confirm', requirePerm('sales:write'), async function (req) {
  return db.transaction(async function (c) {
    const so = await lockDoc(c, 'sales_orders', req.params.id);
    requireStatus(so, ['draft'], 'confirm');
    // Credit control: open receivables + this order must stay within the customer's credit limit (0 = no limit).
    // Credit limit and exposure are in the base currency.
    const cu = (await c.query("SELECT credit_limit, (SELECT IFNULL(SUM((total-paid_amount)*fx_rate),0) FROM invoices WHERE customer_id=? AND kind='ar' AND status IN ('open','partial')) AS open_ar, " +
      "(SELECT IFNULL(SUM(total*fx_rate),0) FROM sales_orders WHERE customer_id=? AND status IN ('confirmed','delivered') AND id<>?) AS open_so FROM customers WHERE id=?", [so.customer_id, so.customer_id, so.id, so.customer_id]))[0];
    const limit = Number(cu.credit_limit), exposure = money(Number(cu.open_ar) + Number(cu.open_so) + Number(so.total) * Number(so.fx_rate || 1));
    if (limit > 0 && exposure > limit && !(req.body && req.body.override_credit === true)) throw conflict('Credit limit exceeded: exposure ' + exposure + ' > limit ' + limit + ' ' + (await fx.base(c.query.bind(c))));
    await c.query("UPDATE sales_orders SET status='confirmed' WHERE id=?", [so.id]);
    // Supply check (ERP -> MES): lines not covered by traced batches, fresh stock or planned production are reported
    const f = await chain.fulfilment(c.query.bind(c), so.id);
    // Short lines are planned straight away (production orders scheduled back from the delivery date), unless disabled
    let planned = [];
    if (f.status === 'short') {
      const auto = (await c.query("SELECT svalue FROM settings WHERE skey='erp.auto_plan_production'"))[0];
      if (!auto || auto.svalue !== 'false') planned = (await chain.planProduction(c.query.bind(c), so.id, { user_id: req.user.id, nextNo: nextDocNo })).created;
    }
    await audit(req, 'confirm', 'sales_orders', so.id, { exposure: exposure, limit: limit, supply: f.status, planned: planned.map(function (x) { return x.order_no; }) });
    return { id: so.id, status: 'confirmed', supply: planned.length ? 'planned' : f.status, short_lines: planned.length ? 0 : f.short_lines, planned: planned };
  });
});

/** Delivery: dispatches every traced batch on the order to the customer (MES traceability forward link). */
/** Deliver a confirmed sales order inside transaction c (also used when its shipment is delivered). */
async function deliverOrder(c, req, soId) {
    const so = await lockDoc(c, 'sales_orders', soId);
    requireStatus(so, ['confirmed'], 'deliver');
    const cust = (await c.query('SELECT name FROM customers WHERE id=?', [so.customer_id]))[0];
    const now = db.now();
    await c.query("UPDATE sales_orders SET status='delivered', delivered_at=? WHERE id=?", [now, so.id]);
    const bl = await c.query('SELECT DISTINCT batch_id FROM sales_order_lines WHERE sales_order_id=? AND batch_id IS NOT NULL', [so.id]);
    for (const x of bl) {
      const dest = (cust.name + ' (' + so.so_no + ')').slice(0, 150);
      const up = await c.query('UPDATE batches SET dispatch_destination=?, dispatched_at=? WHERE id=? AND dispatched_at IS NULL', [dest, now, x.batch_id]);
      if (up.affectedRows) await c.query('INSERT INTO batch_events (batch_id, stage, description, occurred_at) VALUES (?,?,?,?)', [x.batch_id, 'dispatch', 'Dispatched to ' + dest, now]);
    }
    await audit(req, 'deliver', 'sales_orders', so.id, { batches: bl.length });
    return { id: so.id, status: 'delivered', batches_dispatched: bl.length };
}
r.post('/sales-orders/:id/deliver', requirePerm('sales:write'), async function (req) {
  return db.transaction(function (c) { return deliverOrder(c, req, req.params.id); });
});

r.post('/sales-orders/:id/invoice', requirePerm('sales:write'), async function (req) {
  return db.transaction(async function (c) {
    const so = await lockDoc(c, 'sales_orders', req.params.id);
    requireStatus(so, ['confirmed', 'delivered'], 'invoice');
    const dup = await c.query("SELECT id FROM invoices WHERE sales_order_id=? AND status<>'cancelled'", [so.id]);
    if (dup.length) throw conflict('This order is already invoiced');
    const cu = (await c.query('SELECT payment_terms_days FROM customers WHERE id=?', [so.customer_id]))[0];
    const issue = db.today();
    const no = await nextDocNo(c.query.bind(c), 'invoices', 'inv_no', 'INV-' + year() + '-');
    const cur = so.currency || await fx.base(c.query.bind(c));
    const ins = await insertRow(c.query.bind(c), 'invoices', { inv_no: no, kind: 'ar', customer_id: so.customer_id, sales_order_id: so.id, issue_date: issue, due_date: addDays(issue, Number(cu.payment_terms_days) || 0), subtotal: so.subtotal, tax_amount: so.tax_amount, total: so.total, currency: cur, fx_rate: await fx.rateOn(c.query.bind(c), cur, issue), status: 'open', created_by: req.user.id });
    await c.query("UPDATE sales_orders SET status='invoiced' WHERE id=?", [so.id]);
    await audit(req, 'invoice', 'sales_orders', so.id, { invoice: no });
    return { id: ins.insertId, inv_no: no };
  });
});

r.post('/sales-orders/:id/cancel', requirePerm('sales:write'), async function (req) {
  return db.transaction(async function (c) {
    const so = await lockDoc(c, 'sales_orders', req.params.id);
    requireStatus(so, ['draft', 'confirmed'], 'cancel');
    await c.query("UPDATE sales_orders SET status='cancelled' WHERE id=?", [so.id]);
    await audit(req, 'cancel', 'sales_orders', so.id);
    return { id: so.id, status: 'cancelled' };
  });
});

r.del('/sales-orders/:id', requirePerm('sales:delete'), async function (req) {
  return db.transaction(async function (c) {
    const so = await lockDoc(c, 'sales_orders', req.params.id);
    requireStatus(so, ['draft', 'cancelled'], 'delete');
    const inv = await c.query('SELECT id FROM invoices WHERE sales_order_id=?', [so.id]);
    if (inv.length) throw conflict('Order has invoices and cannot be deleted');
    await c.query('DELETE FROM sales_orders WHERE id=?', [so.id]);
    await audit(req, 'delete', 'sales_orders', so.id);
    return { ok: true };
  });
});

/** Harvested batches with stock left to sell (yield minus quantities already on open/closed orders). */
r.get('/sales/available-batches', requirePerm('sales:read'), async function () {
  return { rows: await db.query("SELECT b.id, b.batch_no, b.crop_id, c.name_en AS crop_name, c.name_zh AS crop_name_zh, v.name AS variety_name, b.yield_kg, b.quality_grade, b.harvest_date, " +
    "ROUND(b.yield_kg - IFNULL((SELECT SUM(l.quantity) FROM sales_order_lines l JOIN sales_orders so ON so.id=l.sales_order_id WHERE l.batch_id=b.id AND l.unit='kg' AND so.status<>'cancelled'),0),2) AS available_kg " +
    "FROM batches b JOIN crops c ON c.id=b.crop_id LEFT JOIN varieties v ON v.id=b.variety_id WHERE b.status='completed' AND b.yield_kg > 0 ORDER BY b.harvest_date DESC LIMIT 200") };
});

/**
 * What the order form needs while an order is being written: the customer's credit position, and for each active crop
 * the free harvested stock, what is growing for stock and ready by the delivery date, and the last prices (this
 * customer's first, else anyone's). ?customer_id=&due=YYYY-MM-DD&exclude=<sales order id being edited>
 */
r.get('/sales/order-context', requirePerm('sales:read'), async function (req) {
  const cid = Number(req.query.customer_id) || 0; const exclude = Number(req.query.exclude) || 0;
  const due = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.due || '')) ? String(req.query.due) : null;
  let customer = null;
  if (cid) {
    const c = await db.one("SELECT id, code, name, name_zh, credit_limit, payment_terms_days, status, " +
      "(SELECT IFNULL(SUM((total-paid_amount)*fx_rate),0) FROM invoices WHERE customer_id=customers.id AND kind='ar' AND status IN ('open','partial')) AS open_ar, " +
      "(SELECT IFNULL(SUM((total-paid_amount)*fx_rate),0) FROM invoices WHERE customer_id=customers.id AND kind='ar' AND status IN ('open','partial') AND due_date < CURDATE()) AS overdue_ar, " +
      "(SELECT IFNULL(SUM(total*fx_rate),0) FROM sales_orders WHERE customer_id=customers.id AND status IN ('confirmed','delivered') AND id<>?) AS open_so FROM customers WHERE id=?", [exclude, cid]);
    if (c) {
      const limit = Number(c.credit_limit), exposure = money(Number(c.open_ar) + Number(c.open_so));
      customer = Object.assign(c, { credit_limit: limit, open_ar: Number(c.open_ar), overdue_ar: Number(c.overdue_ar), open_so: Number(c.open_so), exposure: exposure, headroom: limit > 0 ? money(limit - exposure) : null });
    }
  }
  const crops = await db.query("SELECT id FROM crops WHERE status='active' ORDER BY id");
  const prices = await db.query("SELECT l.crop_id, l.unit, l.unit_price, so.customer_id FROM sales_order_lines l JOIN sales_orders so ON so.id=l.sales_order_id " +
    "WHERE l.crop_id IS NOT NULL AND so.status<>'cancelled' AND l.unit_price > 0 ORDER BY so.order_date DESC, l.id DESC LIMIT 2000");
  const out = {};
  for (const cr of crops) {
    const sp = await chain.freeSupplyKg(db.query, cr.id, exclude, due);
    const mine = prices.filter(function (p) { return p.crop_id === cr.id; });
    const own = mine.filter(function (p) { return p.customer_id === cid; })[0]; const any = mine[0];
    const ready = sp.batches.map(function (b) { return b.ready; }).filter(Boolean).sort();
    out[cr.id] = { stock_kg: sp.stock, growing_kg: money(sp.growing), next_ready: ready[0] || null,
      last_price: own ? Number(own.unit_price) : any ? Number(any.unit_price) : null, last_unit: own ? own.unit : any ? any.unit : null, price_source: own ? 'customer' : any ? 'any' : null };
  }
  return { customer: customer, crops: out };
});

r.get('/sales/stats', requirePerm('sales:read'), async function () {
  const m = db.today().slice(0, 7) + '-01';
  const t = await db.one("SELECT IFNULL(SUM(CASE WHEN order_date >= ? AND status<>'cancelled' THEN total*fx_rate END),0) AS month_orders, SUM(status IN ('draft','confirmed')) AS open_orders, SUM(status='confirmed') AS to_deliver, SUM(status='delivered') AS to_invoice FROM sales_orders", [m]);
  const ar = await db.one("SELECT IFNULL(SUM((total-paid_amount)*fx_rate),0) AS open_ar, IFNULL(SUM(CASE WHEN due_date < CURDATE() THEN (total-paid_amount)*fx_rate END),0) AS overdue FROM invoices WHERE kind='ar' AND status IN ('open','partial')");
  const rev = await db.one("SELECT IFNULL(SUM(subtotal*fx_rate),0) AS v FROM invoices WHERE kind='ar' AND status<>'cancelled' AND issue_date >= ?", [m]);
  const customers = await db.one("SELECT COUNT(*) AS n FROM customers WHERE status='active'");
  const top = await db.query("SELECT c.name, c.name_zh, SUM(i.subtotal*i.fx_rate) AS revenue FROM invoices i JOIN customers c ON c.id=i.customer_id WHERE i.kind='ar' AND i.status<>'cancelled' AND i.issue_date >= DATE_SUB(CURDATE(), INTERVAL 365 DAY) GROUP BY c.id ORDER BY revenue DESC LIMIT 6");
  const byCrop = await db.query("SELECT IFNULL(c.name_en,'Other') AS name, c.name_zh, SUM(l.amount*so.fx_rate) AS revenue, SUM(CASE WHEN l.unit='kg' THEN l.quantity END) AS kg FROM sales_order_lines l JOIN sales_orders so ON so.id=l.sales_order_id LEFT JOIN crops c ON c.id=l.crop_id WHERE so.status IN ('confirmed','delivered','invoiced') AND so.order_date >= DATE_SUB(CURDATE(), INTERVAL 365 DAY) GROUP BY c.id ORDER BY revenue DESC");
  return { month_orders: Number(t.month_orders), open_orders: Number(t.open_orders || 0), to_deliver: Number(t.to_deliver || 0), to_invoice: Number(t.to_invoice || 0), open_ar: money(ar.open_ar), overdue_ar: money(ar.overdue), month_revenue: money(rev.v), customers: customers.n, top_customers: top, by_crop: byCrop };
});

/* ============================ Purchasing ============================ */
async function poHeader(b, isCreate) {
  const s = await erpSettings(db.query);
  const supplierId = coerce('supplier_id', { type: 'int', required: true }, b.supplier_id);
  const orderDate = coerce('order_date', { type: 'date', required: isCreate }, b.order_date) || db.today();
  const su = await db.one('SELECT currency FROM suppliers WHERE id=?', [supplierId]);
  const currency = await fx.pick(db.query, b.currency, su && su.currency);
  return {
    supplier_id: supplierId,
    order_date: orderDate,
    currency: currency, fx_rate: await fx.rateOn(db.query, currency, orderDate),
    expected_date: coerce('expected_date', { type: 'date' }, b.expected_date),
    tax_rate: b.tax_rate === undefined || b.tax_rate === '' || b.tax_rate === null ? s['erp.tax_rate'] : coerce('tax_rate', { type: 'number', min: 0, max: 100 }, b.tax_rate),
    notes: coerce('notes', { type: 'string', max: 500 }, b.notes)
  };
}

r.get('/purchase-orders/:id/lines', requirePerm('purchasing:read'), async function (req) {
  return { rows: await db.query('SELECT l.*, m.code AS material_code, m.name AS material_name, m.name_zh AS material_name_zh, m.unit, ROUND(GREATEST(0, l.quantity - l.received_qty),3) AS open_qty FROM purchase_order_lines l JOIN materials m ON m.id=l.material_id WHERE l.purchase_order_id=? ORDER BY l.id', [req.params.id]) };
});

/** Draft purchase order from a request body, inside transaction c (also used by requisitions). extra: more header columns. */
async function createPurchaseOrder(c, req, b, extra) {
  const h = await poHeader(b, true); const lines = parseLines(b.lines, 'po');
  const sup = await db.one('SELECT id FROM suppliers WHERE id=?', [h.supplier_id]);
  if (!sup) throw bad('supplier_id: supplier not found', { field: 'supplier_id' });
  const no = await nextDocNo(c.query.bind(c), 'purchase_orders', 'po_no', 'PUR-' + year() + '-');
  const ins = await insertRow(c.query.bind(c), 'purchase_orders', Object.assign({ po_no: no, status: 'draft', created_by: req.user.id }, h, totals(lines, h.tax_rate), extra || {}));
  await insertLines(c, 'purchase_order_lines', 'purchase_order_id', ins.insertId, lines);
  await audit(req, 'create', 'purchase_orders', ins.insertId, { po_no: no, lines: lines.length });
  return { id: ins.insertId, po_no: no, currency: h.currency, fx_rate: h.fx_rate };
}
r.post('/purchase-orders', requirePerm('purchasing:write'), async function (req) {
  const b = req.body || {};
  return db.transaction(function (c) { return createPurchaseOrder(c, req, b); });
});

r.put('/purchase-orders/:id', requirePerm('purchasing:write'), async function (req) {
  const b = req.body || {};
  const h = await poHeader(b, false); const lines = parseLines(b.lines, 'po');
  return db.transaction(async function (c) {
    const po = await lockDoc(c, 'purchase_orders', req.params.id);
    requireStatus(po, ['draft'], 'edit');
    await updateRow(c.query.bind(c), 'purchase_orders', po.id, Object.assign({}, h, totals(lines, h.tax_rate)));
    await c.query('DELETE FROM purchase_order_lines WHERE purchase_order_id=?', [po.id]);
    await insertLines(c, 'purchase_order_lines', 'purchase_order_id', po.id, lines);
    await audit(req, 'update', 'purchase_orders', po.id, { lines: lines.length });
    return { id: po.id };
  });
});

r.post('/purchase-orders/:id/send', requirePerm('purchasing:write'), async function (req) {
  return db.transaction(async function (c) {
    const po = await lockDoc(c, 'purchase_orders', req.params.id);
    requireStatus(po, ['draft'], 'send');
    await c.query("UPDATE purchase_orders SET status='ordered' WHERE id=?", [po.id]);
    await audit(req, 'send', 'purchase_orders', po.id);
    return { id: po.id, status: 'ordered' };
  });
});

/**
 * Goods receipt: body { lines: [{ line_id, quantity, lot_no }] }. Each received line posts an inventory receipt
 * (material_transactions, stock + unit cost update) so stock, cost and supplier traceability stay in one ledger.
 */
r.post('/purchase-orders/:id/receive', requirePerm('purchasing:write'), requirePerm('inventory:write'), async function (req) {
  const b = req.body || {};
  if (!Array.isArray(b.lines) || !b.lines.length) throw bad('Enter at least one received quantity', { field: 'lines' });
  return db.transaction(async function (c) {
    const po = await lockDoc(c, 'purchase_orders', req.params.id);
    requireStatus(po, ['ordered', 'partial'], 'receive');
    const lines = await c.query('SELECT * FROM purchase_order_lines WHERE purchase_order_id=? FOR UPDATE', [po.id]);
    const byId = {}; lines.forEach(function (l) { byId[l.id] = l; });
    let posted = 0;
    for (let i = 0; i < b.lines.length; i++) {
      const x = b.lines[i];
      const qty = coerce('lines[' + (i + 1) + '].quantity', { type: 'number' }, x.quantity);
      if (!qty) continue;
      if (qty < 0) throw bad('Received quantity must be positive', { field: 'lines' });
      const l = byId[x.line_id]; if (!l) throw bad('Unknown order line ' + x.line_id, { field: 'lines' });
      const open = Number(l.quantity) - Number(l.received_qty);
      if (qty > open * 1.1 + 1e-9) throw conflict('Line ' + l.id + ': receiving ' + qty + ' exceeds the open quantity ' + money(open) + ' (+10% tolerance)');
      const lot = coerce('lot_no', { type: 'string', max: 60 }, x.lot_no);
      // Stock is valued in the base currency: the order price at the order's rate
      const baseCost = Math.round(Number(l.unit_price) * Number(po.fx_rate || 1) * 10000) / 10000;
      const locId = x.location_id === undefined || x.location_id === '' || x.location_id === null ? null : coerce('lines[' + (i + 1) + '].location_id', { type: 'int' }, x.location_id);
      if (locId && !(await c.query("SELECT id FROM stock_locations WHERE id=? AND status='active'", [locId]))[0]) throw bad('No such active location for line ' + (i + 1), { field: 'lines' });
      const mt = await require('../lib/stock').post(c.query.bind(c), { material_id: l.material_id, txn_type: 'receipt', quantity: qty, unit_cost: baseCost, lot_no: lot, location_id: locId,
        expiry_date: coerce('lines[' + (i + 1) + '].expiry_date', { type: 'date' }, x.expiry_date) || null, supplier_id: po.supplier_id, notes: 'Goods receipt ' + po.po_no, user_id: req.user.id });
      mt.insertId = mt.id;
      await require('../lib/stock').receiptCost(c.query.bind(c), l.material_id, qty, baseCost); // weighted average (inventory.costing)
      await c.query('UPDATE materials SET supplier_id=IFNULL(supplier_id, ?) WHERE id=?', [po.supplier_id, l.material_id]);
      await c.query('UPDATE purchase_order_lines SET received_qty=received_qty+? WHERE id=?', [qty, l.id]);
      const gr = await nextDocNo(c.query.bind(c), 'goods_receipts', 'gr_no', 'GR-' + year() + '-');
      await insertRow(c.query.bind(c), 'goods_receipts', { gr_no: gr, purchase_order_id: po.id, po_line_id: l.id, material_id: l.material_id, quantity: qty, unit_cost: baseCost, lot_no: lot, material_txn_id: mt.insertId, user_id: req.user.id });
      l.received_qty = Number(l.received_qty) + qty; posted++;
    }
    if (!posted) throw bad('Enter at least one received quantity', { field: 'lines' });
    const complete = lines.every(function (l) { return Number(l.received_qty) >= Number(l.quantity) - 1e-9; });
    const status = complete ? 'received' : 'partial';
    await c.query('UPDATE purchase_orders SET status=? WHERE id=?', [status, po.id]);
    await audit(req, 'receive', 'purchase_orders', po.id, { lines: posted, status: status });
    return { id: po.id, status: status, lines_posted: posted };
  });
});

/** Supplier bill (AP invoice) for the received value. */
r.post('/purchase-orders/:id/bill', requirePerm('purchasing:write'), async function (req) {
  const b = req.body || {};
  return db.transaction(async function (c) {
    const po = await lockDoc(c, 'purchase_orders', req.params.id);
    requireStatus(po, ['partial', 'received'], 'bill');
    const dup = await c.query("SELECT id FROM invoices WHERE purchase_order_id=? AND status<>'cancelled'", [po.id]);
    if (dup.length) throw conflict('This purchase order is already billed');
    const rec = (await c.query('SELECT IFNULL(SUM(LEAST(received_qty, quantity * 1.1) * unit_price),0) AS v FROM purchase_order_lines WHERE purchase_order_id=?', [po.id]))[0];
    const sub = money(rec.v), tax = money(sub * Number(po.tax_rate) / 100);
    const s = await erpSettings(c.query.bind(c));
    const issue = coerce('issue_date', { type: 'date' }, b.issue_date) || db.today();
    const due = coerce('due_date', { type: 'date' }, b.due_date) || addDays(issue, s['erp.terms_days']);
    const no = await nextDocNo(c.query.bind(c), 'invoices', 'inv_no', 'BILL-' + year() + '-');
    const cur = po.currency || await fx.base(c.query.bind(c));
    const ins = await insertRow(c.query.bind(c), 'invoices', { inv_no: no, kind: 'ap', supplier_id: po.supplier_id, purchase_order_id: po.id, issue_date: issue, due_date: due, subtotal: sub, tax_amount: tax, total: money(sub + tax), currency: cur, fx_rate: await fx.rateOn(c.query.bind(c), cur, issue), status: 'open', notes: coerce('notes', { type: 'string', max: 500 }, b.notes), created_by: req.user.id });
    if (po.status === 'received') await c.query("UPDATE purchase_orders SET status='closed' WHERE id=?", [po.id]);
    await audit(req, 'bill', 'purchase_orders', po.id, { invoice: no, total: money(sub + tax) });
    return { id: ins.insertId, inv_no: no };
  });
});

r.post('/purchase-orders/:id/cancel', requirePerm('purchasing:write'), async function (req) {
  return db.transaction(async function (c) {
    const po = await lockDoc(c, 'purchase_orders', req.params.id);
    requireStatus(po, ['draft', 'ordered'], 'cancel');
    await c.query("UPDATE purchase_orders SET status='cancelled' WHERE id=?", [po.id]);
    await audit(req, 'cancel', 'purchase_orders', po.id);
    return { id: po.id, status: 'cancelled' };
  });
});

r.del('/purchase-orders/:id', requirePerm('purchasing:delete'), async function (req) {
  return db.transaction(async function (c) {
    const po = await lockDoc(c, 'purchase_orders', req.params.id);
    requireStatus(po, ['draft', 'cancelled'], 'delete');
    await c.query('DELETE FROM purchase_orders WHERE id=?', [po.id]);
    await audit(req, 'delete', 'purchase_orders', po.id);
    return { ok: true };
  });
});

/** Purchase suggestions (logic in lib/chain.js purchaseSuggestions). */
r.get('/purchasing/suggestions', requirePerm('purchasing:read'), async function () {
  return { rows: await chain.purchaseSuggestions(db.query) };
});
/** Reorder alarms now (lib/stockAlerts, also every 15 min): raises or clears stock:<material> alarms. */
r.post('/purchasing/stock-alerts/check', requirePerm('purchasing:write'), async function () {
  return require('../lib/stockAlerts').check();
});
/** Draft purchase orders for production shortfalls now (also runs hourly when erp.auto_purchase_drafts is on). */
r.post('/purchasing/auto-drafts', requirePerm('purchasing:write'), async function (req) {
  const res = await db.transaction(function (c) { return chain.autoPurchaseDrafts(c.query.bind(c), { user_id: req.user.id }); });
  await audit(req, 'auto_draft', 'purchase_orders', null, { created: res.created.map(function (x) { return x.po_no; }) });
  return res;
});

r.get('/purchasing/stats', requirePerm('purchasing:read'), async function () {
  const m = db.today().slice(0, 7) + '-01';
  const t = await db.one("SELECT IFNULL(SUM(CASE WHEN order_date >= ? AND status<>'cancelled' THEN total*fx_rate END),0) AS month_spend, SUM(status IN ('draft','ordered','partial')) AS open_orders, SUM(status IN ('ordered','partial')) AS to_receive, SUM(status='ordered' AND expected_date < CURDATE()) AS late FROM purchase_orders", [m]);
  const ap = await db.one("SELECT IFNULL(SUM((total-paid_amount)*fx_rate),0) AS open_ap, IFNULL(SUM(CASE WHEN due_date < CURDATE() THEN (total-paid_amount)*fx_rate END),0) AS overdue FROM invoices WHERE kind='ap' AND status IN ('open','partial')");
  const low = await db.one("SELECT COUNT(*) AS n FROM materials WHERE status='active' AND current_stock < min_stock");
  const bySup = await db.query("SELECT s.name, SUM(po.total*po.fx_rate) AS spend FROM purchase_orders po JOIN suppliers s ON s.id=po.supplier_id WHERE po.status<>'cancelled' AND po.order_date >= DATE_SUB(CURDATE(), INTERVAL 365 DAY) GROUP BY s.id ORDER BY spend DESC LIMIT 6");
  const unbilled = await db.one("SELECT COUNT(*) AS n FROM purchase_orders po WHERE po.status IN ('partial','received') AND NOT EXISTS (SELECT 1 FROM invoices i WHERE i.purchase_order_id=po.id AND i.status<>'cancelled')");
  return { month_spend: money(t.month_spend), open_orders: Number(t.open_orders || 0), to_receive: Number(t.to_receive || 0), late: Number(t.late || 0), open_ap: money(ap.open_ap), overdue_ap: money(ap.overdue), low_stock: low.n, to_bill: unbilled.n, by_supplier: bySup };
});

/* ============================ Finance ============================ */
r.post('/invoices', requirePerm('finance:write'), async function (req) {
  const b = req.body || {};
  const kind = coerce('kind', { type: 'enum', required: true, values: ['ar', 'ap'] }, b.kind);
  const party = kind === 'ar' ? { customer_id: coerce('customer_id', { type: 'int', required: true }, b.customer_id) } : { supplier_id: coerce('supplier_id', { type: 'int', required: true }, b.supplier_id) };
  const s = await erpSettings(db.query);
  const issue = coerce('issue_date', { type: 'date', required: true }, b.issue_date);
  const due = coerce('due_date', { type: 'date' }, b.due_date) || addDays(issue, s['erp.terms_days']);
  if (due < issue) throw bad('due_date must be on or after issue_date', { field: 'due_date' });
  const sub = coerce('subtotal', { type: 'number', required: true, min: 0.01 }, b.subtotal);
  const tax = b.tax_amount === undefined || b.tax_amount === '' || b.tax_amount === null ? money(sub * s['erp.tax_rate'] / 100) : coerce('tax_amount', { type: 'number', min: 0 }, b.tax_amount);
  const party0 = kind === 'ar' ? await db.one('SELECT currency FROM customers WHERE id=?', [party.customer_id]) : await db.one('SELECT currency FROM suppliers WHERE id=?', [party.supplier_id]);
  if (!party0) throw bad((kind === 'ar' ? 'customer_id: customer' : 'supplier_id: supplier') + ' not found', { field: kind === 'ar' ? 'customer_id' : 'supplier_id' });
  const currency = await fx.pick(db.query, b.currency, party0.currency);
  const rate = await fx.rateOn(db.query, currency, issue);
  const no = await nextDocNo(db.query, 'invoices', 'inv_no', (kind === 'ar' ? 'INV-' : 'BILL-') + year() + '-');
  const ins = await insertRow(db.query, 'invoices', Object.assign({ inv_no: no, kind: kind, issue_date: issue, due_date: due, subtotal: money(sub), tax_amount: money(tax), total: money(sub + tax), currency: currency, fx_rate: rate, status: 'open', notes: coerce('notes', { type: 'string', max: 500 }, b.notes), created_by: req.user.id }, party));
  await audit(req, 'create', 'invoices', ins.insertId, { inv_no: no, kind: kind });
  return { id: ins.insertId, inv_no: no };
});

r.post('/invoices/:id/cancel', requirePerm('finance:write'), async function (req) {
  return db.transaction(async function (c) {
    const inv = await lockDoc(c, 'invoices', req.params.id);
    requireStatus(inv, ['open'], 'cancel');
    if (Number(inv.paid_amount) > 0) throw conflict('Invoice has payments');
    await c.query("UPDATE invoices SET status='cancelled' WHERE id=?", [inv.id]);
    // The source order can be invoiced again
    if (inv.sales_order_id) await c.query("UPDATE sales_orders SET status=IF(delivered_at IS NULL,'confirmed','delivered') WHERE id=? AND status='invoiced'", [inv.sales_order_id]);
    if (inv.purchase_order_id) await c.query("UPDATE purchase_orders SET status='received' WHERE id=? AND status='closed'", [inv.purchase_order_id]);
    await audit(req, 'cancel', 'invoices', inv.id);
    return { id: inv.id, status: 'cancelled' };
  });
});

r.post('/invoices/:id/payments', requirePerm('finance:write'), async function (req) {
  const b = req.body || {};
  const amount = coerce('amount', { type: 'number', required: true, min: 0.01 }, b.amount);
  const payDate = coerce('pay_date', { type: 'date' }, b.pay_date) || db.today();
  const method = coerce('method', { type: 'enum', values: ['bank', 'cash', 'cheque', 'card', 'wechat', 'alipay', 'other'] }, b.method) || 'bank';
  return db.transaction(async function (c) {
    const inv = await lockDoc(c, 'invoices', req.params.id);
    requireStatus(inv, ['open', 'partial'], 'pay');
    const balance = money(Number(inv.total) - Number(inv.paid_amount));
    if (amount > balance + 0.001) throw conflict('Payment ' + amount + ' exceeds the open balance ' + balance);
    // Rate of the payment day (or the bank's actual rate, when given); the difference to the invoice rate is an exchange gain or loss
    const q = c.query.bind(c);
    const given = b.fx_rate === undefined || b.fx_rate === null || b.fx_rate === '' ? null : coerce('fx_rate', { type: 'number', min: 0.00000001 }, b.fx_rate);
    const cur = inv.currency || await fx.base(q);
    const rate = cur === await fx.base(q) ? 1 : (given || await fx.rateOn(q, cur, payDate));
    const no = await nextDocNo(q, 'payments', 'pay_no', (inv.kind === 'ar' ? 'RCV-' : 'PAY-') + year() + '-');
    const ins = await insertRow(q, 'payments', { pay_no: no, invoice_id: inv.id, pay_date: payDate, amount: money(amount), fx_rate: rate, method: method, reference: coerce('reference', { type: 'string', max: 80 }, b.reference), notes: coerce('notes', { type: 'string' }, b.notes), user_id: req.user.id });
    const paid = money(Number(inv.paid_amount) + amount);
    const status = paid >= Number(inv.total) - 0.001 ? 'paid' : 'partial';
    await c.query('UPDATE invoices SET paid_amount=?, status=? WHERE id=?', [paid, status, inv.id]);
    await audit(req, 'payment', 'invoices', inv.id, { pay_no: no, amount: amount });
    return { id: ins.insertId, pay_no: no, status: status, currency: cur, fx_rate: rate, base_amount: fx.toBase(amount, rate), fx_difference: money((inv.kind === 'ar' ? 1 : -1) * amount * (rate - Number(inv.fx_rate || 1))) };
  });
});

async function batchCostsWithRevenue(from, to) {
  const costs = await require('./analytics').batchCosts(from, to);
  const rev = await db.query("SELECT b.batch_no, SUM(l.amount*so.fx_rate) AS revenue, SUM(CASE WHEN l.unit='kg' THEN l.quantity END) AS sold_kg FROM sales_order_lines l JOIN sales_orders so ON so.id=l.sales_order_id JOIN batches b ON b.id=l.batch_id WHERE so.status IN ('confirmed','delivered','invoiced') GROUP BY b.id");
  const R = {}; rev.forEach(function (x) { R[x.batch_no] = x; });
  return costs.map(function (c) {
    const x = R[c.batch_no]; const revenue = x ? money(x.revenue) : 0;
    return Object.assign({}, c, { revenue: revenue, sold_kg: x && x.sold_kg !== null ? Number(x.sold_kg) : null, margin: x ? money(revenue - c.total) : null, margin_pct: x && revenue ? Math.round(1000 * (revenue - c.total) / revenue) / 10 : null });
  });
}

function periodOf(q) {
  const to = q.to ? coerce('to', { type: 'date' }, q.to) : db.today();
  const from = q.from ? coerce('from', { type: 'date' }, q.from) : to.slice(0, 8) + '01';
  if (from > to) throw bad('from must be on or before to');
  return { from: from, to: to };
}

/** Management P&L for a period (accrual): revenue from AR invoices; costs consumed (materials issued, utilities metered), payroll, expenses. */
async function profitAndLoss(from, to) {
  const s = await db.query("SELECT skey, svalue FROM settings WHERE skey LIKE 'cost.%'"); const cs = {}; s.forEach(function (x) { cs[x.skey] = Number(x.svalue) || 0; });
  const rev = await db.one("SELECT IFNULL(SUM(subtotal*fx_rate),0) AS v FROM invoices WHERE kind='ar' AND status<>'cancelled' AND issue_date BETWEEN ? AND ?", [from, to]);
  // Realised exchange differences: payments at a rate other than their invoice's (gain positive)
  const fxd = await db.one("SELECT IFNULL(SUM(IF(i.kind='ar',1,-1) * p.amount * (p.fx_rate - i.fx_rate)),0) AS v FROM payments p JOIN invoices i ON i.id=p.invoice_id WHERE p.pay_date BETWEEN ? AND ?", [from, to]);
  const mat = await db.one("SELECT IFNULL(-SUM(mt.quantity * IFNULL(mt.unit_cost, m.unit_cost)),0) AS v FROM material_transactions mt JOIN materials m ON m.id=mt.material_id WHERE mt.txn_type IN ('issue','consumption') AND mt.created_at >= ? AND mt.created_at < DATE_ADD(?, INTERVAL 1 DAY)", [from, to]);
  const ru = await db.query('SELECT resource, SUM(amount) AS amt FROM resource_usage WHERE usage_date BETWEEN ? AND ? GROUP BY resource', [from, to]);
  const u = {}; ru.forEach(function (x) { u[x.resource] = Number(x.amt) || 0; });
  const electricity = money(((u.energy_kwh || 0) - (u.heating_kwh || 0)) * (cs['cost.electricity_per_kwh'] || 0));
  const heating = money((u.heating_kwh || 0) * (cs['cost.heating_per_kwh'] || cs['cost.electricity_per_kwh'] || 0));
  const water = money((u.water_l || 0) / 1000 * (cs['cost.water_per_m3'] || 0));
  const pay = await db.one("SELECT IFNULL(SUM(gross),0) AS v FROM payroll_runs WHERE status IN ('approved','paid') AND period_end BETWEEN ? AND ?", [from, to]);
  const exp = await db.query('SELECT category, SUM(amount*fx_rate) AS v FROM expenses WHERE exp_date BETWEEN ? AND ? GROUP BY category ORDER BY v DESC', [from, to]);
  const expTotal = money(exp.reduce(function (t, x) { return t + Number(x.v); }, 0));
  const revenue = money(rev.v), materials = money(mat.v), utilities = money(electricity + heating + water);
  const gross = money(revenue - materials - utilities), payroll = money(pay.v);
  return { from: from, to: to, revenue: revenue, cost_of_sales: { materials: materials, electricity: electricity, heating: heating, water: water, total: money(materials + utilities) }, gross_profit: gross, gross_margin_pct: revenue ? Math.round(1000 * gross / revenue) / 10 : null, payroll: payroll, expenses: exp.map(function (x) { return { category: x.category, amount: money(x.v) }; }), expenses_total: expTotal, fx_difference: money(fxd.v), net_profit: money(gross - payroll - expTotal + Number(fxd.v)) };
}

async function aging(kind) {
  const rows = await db.query("SELECT IFNULL(SUM(CASE WHEN DATEDIFF(CURDATE(), due_date) <= 0 THEN (total-paid_amount)*fx_rate END),0) AS cur, IFNULL(SUM(CASE WHEN DATEDIFF(CURDATE(), due_date) BETWEEN 1 AND 30 THEN (total-paid_amount)*fx_rate END),0) AS d30, " +
    "IFNULL(SUM(CASE WHEN DATEDIFF(CURDATE(), due_date) BETWEEN 31 AND 60 THEN (total-paid_amount)*fx_rate END),0) AS d60, IFNULL(SUM(CASE WHEN DATEDIFF(CURDATE(), due_date) > 60 THEN (total-paid_amount)*fx_rate END),0) AS d90 FROM invoices WHERE kind=? AND status IN ('open','partial')", [kind]);
  const a = rows[0];
  return { current: money(a.cur), d1_30: money(a.d30), d31_60: money(a.d60), d60_plus: money(a.d90), total: money(Number(a.cur) + Number(a.d30) + Number(a.d60) + Number(a.d90)) };
}

r.get('/finance/summary', requirePerm('finance:read'), async function (req) {
  const p = periodOf(req.query);
  const pl = await profitAndLoss(p.from, p.to);
  // Six-month trend of revenue, costs and net (same definitions as the P&L)
  const trend = [];
  const base = new Date(p.to + 'T00:00:00');
  for (let i = 5; i >= 0; i--) {
    const d0 = new Date(base.getFullYear(), base.getMonth() - i, 1), d1 = new Date(base.getFullYear(), base.getMonth() - i + 1, 0);
    const f = ymd(d0), t = ymd(d1) > p.to ? p.to : ymd(d1);
    const m = await profitAndLoss(f, t);
    trend.push({ month: f.slice(0, 7), revenue: m.revenue, costs: money(m.cost_of_sales.total + m.payroll + m.expenses_total), net: m.net_profit });
  }
  const cash = await db.one("SELECT IFNULL(SUM(CASE WHEN i.kind='ar' THEN p.amount*p.fx_rate END),0) AS cin, IFNULL(SUM(CASE WHEN i.kind='ap' THEN p.amount*p.fx_rate END),0) AS cout FROM payments p JOIN invoices i ON i.id=p.invoice_id WHERE p.pay_date BETWEEN ? AND ?", [p.from, p.to]);
  const due = await db.query("SELECT t.id, t.inv_no, t.kind, IFNULL(c.name, s.name) AS party_name, t.due_date, ROUND(t.total-t.paid_amount,2) AS balance, t.currency, DATEDIFF(t.due_date, CURDATE()) AS days FROM invoices t LEFT JOIN customers c ON c.id=t.customer_id LEFT JOIN suppliers s ON s.id=t.supplier_id WHERE t.status IN ('open','partial') AND t.due_date <= DATE_ADD(CURDATE(), INTERVAL 14 DAY) ORDER BY t.due_date LIMIT 12");
  return { period: p, pl: pl, trend: trend, ar_aging: await aging('ar'), ap_aging: await aging('ap'), cash_in: money(cash.cin), cash_out: money(cash.cout), due_soon: due };
});

r.get('/finance/batch-costs', requirePerm('finance:read'), async function (req) {
  const to = req.query.to ? coerce('to', { type: 'date' }, req.query.to) : db.today();
  const from = req.query.from ? coerce('from', { type: 'date' }, req.query.from) : addDays(to, -180);
  return { from: from, to: to, rows: await batchCostsWithRevenue(from, to) };
});

/* ============================ HR & payroll ============================ */
r.get('/hr/summary', requirePerm('hr:read'), async function (req) {
  const p = periodOf(req.query);
  const rows = await db.query("SELECT e.id, e.code, e.name, e.job_title, e.hourly_rate, d.name AS department_name, d.name_zh AS department_name_zh, " +
    "IFNULL(SUM(a.status='present'),0) AS days_present, IFNULL(SUM(a.status='absent'),0) AS days_absent, IFNULL(SUM(a.status IN ('leave','sick')),0) AS days_leave, IFNULL(SUM(a.hours),0) AS hours, IFNULL(SUM(a.overtime_hours),0) AS overtime_hours, " +
    "(SELECT IFNULL(SUM(t.labor_hours),0) FROM operation_tasks t WHERE t.employee_id=e.id AND t.status='completed' AND DATE(IFNULL(t.actual_end, t.plan_end)) BETWEEN ? AND ?) AS task_hours " +
    "FROM employees e LEFT JOIN departments d ON d.id=e.department_id LEFT JOIN attendance a ON a.employee_id=e.id AND a.work_date BETWEEN ? AND ? WHERE e.status='active' GROUP BY e.id ORDER BY e.code", [p.from, p.to, p.from, p.to]);
  rows.forEach(function (x) { x.utilisation = Number(x.hours) + Number(x.overtime_hours) > 0 ? Math.round(1000 * Number(x.task_hours) / (Number(x.hours) + Number(x.overtime_hours))) / 10 : null; });
  const today = await db.one("SELECT SUM(status='present') AS present, SUM(status IN ('leave','sick')) AS leave_n, SUM(status='absent') AS absent FROM attendance WHERE work_date=CURDATE()");
  const emp = await db.one("SELECT COUNT(*) AS n FROM employees WHERE status='active'");
  const last = await db.one('SELECT run_no, period_start, period_end, status, gross, net FROM payroll_runs ORDER BY period_end DESC, id DESC LIMIT 1');
  const daily = await db.query("SELECT work_date AS d, SUM(hours) AS hours, SUM(overtime_hours) AS ot, SUM(status='present') AS present FROM attendance WHERE work_date BETWEEN ? AND ? GROUP BY work_date ORDER BY work_date", [p.from, p.to]);
  return { period: p, employees: emp.n, today: { present: Number(today.present || 0), leave: Number(today.leave_n || 0), absent: Number(today.absent || 0) }, last_payroll: last, rows: rows, daily: daily };
});

r.post('/payroll-runs/preview', requirePerm('hr:read'), async function (req) {
  const b = req.body || {};
  const start = coerce('period_start', { type: 'date', required: true }, b.period_start), end = coerce('period_end', { type: 'date', required: true }, b.period_end);
  if (start > end) throw bad('period_end must be on or after period_start', { field: 'period_end' });
  return computePayroll(db.query, start, end);
});

r.post('/payroll-runs', requirePerm('hr:write'), async function (req) {
  const b = req.body || {};
  const start = coerce('period_start', { type: 'date', required: true }, b.period_start), end = coerce('period_end', { type: 'date', required: true }, b.period_end);
  if (start > end) throw bad('period_end must be on or after period_start', { field: 'period_end' });
  return db.transaction(async function (c) {
    const q = c.query.bind(c);
    const overlap = await q("SELECT run_no FROM payroll_runs WHERE status<>'cancelled' AND period_start <= ? AND period_end >= ? LIMIT 1", [end, start]);
    if (overlap.length) throw conflict('Period overlaps payroll run ' + overlap[0].run_no);
    const pr = await computePayroll(q, start, end);
    if (!pr.lines.length) throw bad('No hours recorded for this period');
    const no = await nextDocNo(q, 'payroll_runs', 'run_no', 'PR-' + start.slice(0, 7).replace('-', '') + '-');
    const ins = await insertRow(q, 'payroll_runs', { run_no: no, period_start: start, period_end: end, status: 'draft', employees: pr.totals.employees, gross: pr.totals.gross, deductions: pr.totals.deductions, net: pr.totals.net, created_by: req.user.id });
    for (const l of pr.lines) await insertRow(q, 'payroll_lines', { payroll_run_id: ins.insertId, employee_id: l.employee_id, days_worked: l.days_worked, regular_hours: l.regular_hours, overtime_hours: l.overtime_hours, task_hours: l.task_hours, hourly_rate: l.hourly_rate, regular_pay: l.regular_pay, overtime_pay: l.overtime_pay, gross: l.gross, deductions: l.deductions, net: l.net });
    await audit(req, 'create', 'payroll_runs', ins.insertId, { run_no: no, gross: pr.totals.gross });
    return { id: ins.insertId, run_no: no };
  });
});

r.get('/payroll-runs/:id/lines', requirePerm('hr:read'), async function (req) {
  return { rows: await db.query('SELECT l.*, e.code, e.name, e.job_title FROM payroll_lines l JOIN employees e ON e.id=l.employee_id WHERE l.payroll_run_id=? ORDER BY e.code', [req.params.id]) };
});

['approve', 'pay', 'cancel'].forEach(function (action) {
  const from = { approve: ['draft'], pay: ['approved'], cancel: ['draft', 'approved'] }[action];
  const to = { approve: 'approved', pay: 'paid', cancel: 'cancelled' }[action];
  r.post('/payroll-runs/:id/' + action, requirePerm('hr:write'), async function (req) {
    return db.transaction(async function (c) {
      const run = await lockDoc(c, 'payroll_runs', req.params.id);
      requireStatus(run, from, action);
      const extra = action === 'approve' ? ', approved_at=NOW()' : action === 'pay' ? ', paid_at=NOW()' : '';
      await c.query('UPDATE payroll_runs SET status=?' + extra + ' WHERE id=?', [to, run.id]);
      await audit(req, action, 'payroll_runs', run.id);
      return { id: run.id, status: to };
    });
  });
});

r.del('/payroll-runs/:id', requirePerm('hr:delete'), async function (req) {
  return db.transaction(async function (c) {
    const run = await lockDoc(c, 'payroll_runs', req.params.id);
    requireStatus(run, ['draft', 'cancelled'], 'delete');
    await c.query('DELETE FROM payroll_runs WHERE id=?', [run.id]);
    await audit(req, 'delete', 'payroll_runs', run.id);
    return { ok: true };
  });
});

module.exports = { router: r, defs: defs, profitAndLoss: profitAndLoss, createPurchaseOrder: createPurchaseOrder, deliverOrder: deliverOrder };
