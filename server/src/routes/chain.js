'use strict';
/**
 * Value chain API: order -> plan -> produce -> grow (CPS) -> deliver -> cash, and the integration actions between
 * ERP, MES and CPS (plan production for a sales order, issue materials per bill of materials, climate compliance).
 * Business rules live in lib/chain.js.
 */
const { Router, bad, notFound } = require('../lib/http');
const { requirePerm, audit } = require('../lib/auth');
const { mount, coerce } = require('../lib/resource');
const { nextDocNo, money } = require('../lib/erp');
const chain = require('../lib/chain');
const db = require('../db');

const r = new Router();
const ymd = function (v) { return v ? String(v).slice(0, 10) : null; };

/* ---------------- Crop bill of materials ---------------- */
mount(r, '/crop-materials', {
  table: 'crop_materials', perm: 'crops', filters: { crop_id: 't.crop_id', material_id: 't.material_id' }, order: 't.crop_id, t.unit, m.code',
  select: 'SELECT t.*, m.code AS material_code, m.name AS material_name, m.name_zh AS material_name_zh, m.unit AS material_unit, m.unit_cost, m.current_stock, c.name_en AS crop_name, c.name_zh AS crop_name_zh ' +
    'FROM crop_materials t STRAIGHT_JOIN materials m ON m.id=t.material_id STRAIGHT_JOIN crops c ON c.id=t.crop_id',
  fields: { crop_id: { type: 'int', required: true }, material_id: { type: 'int', required: true }, unit: { type: 'enum', values: ['trays', 'plants', 'kg', 'units'] }, qty_per_unit: { type: 'number', required: true, min: 0.00001 }, notes: { type: 'string', max: 255 } },
  beforeSave: async function (d, req, ex) {
    if (!ex && !d.unit) d.unit = 'trays';
    const crop = d.crop_id || (ex && ex.crop_id), mat = d.material_id || (ex && ex.material_id), unit = d.unit || (ex && ex.unit);
    const dup = await db.one('SELECT id FROM crop_materials WHERE crop_id=? AND material_id=? AND unit=? AND id<>?', [crop, mat, unit, ex ? ex.id : 0]);
    if (dup) throw bad('This material is already in the bill of materials for this unit', { field: 'material_id' });
  }
});

/* ---------------- ERP -> MES: supply check and production planning ---------------- */
r.get('/sales-orders/:id/fulfilment', requirePerm('sales:read'), async function (req) {
  const f = await chain.fulfilment(db.query, req.params.id);
  if (!f) throw notFound();
  return f;
});

r.post('/sales-orders/:id/plan-production', requirePerm('production:write'), async function (req) {
  const b = req.body || {};
  const gh = coerce('greenhouse_id', { type: 'int' }, b.greenhouse_id);
  return db.transaction(async function (c) {
    const q = c.query.bind(c);
    await q('SELECT id FROM sales_orders WHERE id=? FOR UPDATE', [req.params.id]);
    const res = await chain.planProduction(q, req.params.id, { greenhouse_id: gh, user_id: req.user.id, nextNo: nextDocNo });
    if (!res) throw notFound();
    await audit(req, 'plan_production', 'sales_orders', res.sales_order_id, { created: res.created.map(function (x) { return x.order_no; }) });
    return res;
  });
});

/* ---------------- MES -> ERP: material requirements and issue ---------------- */
r.get('/production-orders/:id/materials', requirePerm('production:read'), async function (req) {
  const po = await db.one('SELECT po.id, po.order_no, po.status, po.quantity, po.unit, po.sales_order_id, so.so_no FROM production_orders po LEFT JOIN sales_orders so ON so.id=po.sales_order_id WHERE po.id=?', [req.params.id]);
  if (!po) throw notFound();
  return Object.assign({ order: po }, await chain.orderMaterials(db.query, po.id));
});

r.post('/production-orders/:id/issue-materials', requirePerm('inventory:write'), async function (req) {
  return db.transaction(async function (c) {
    const res = await chain.issueMaterials(c.query.bind(c), req.params.id, req.user.id);
    await audit(req, 'issue_materials', 'production_orders', req.params.id, { issued: res.issued.length, short: res.short.length });
    return res;
  });
});

/* ---------------- CPS -> MES: climate compliance ---------------- */
r.get('/batches/:id/climate', requirePerm('production:read'), async function (req) {
  const c = await chain.climateComplianceCached(req.params.id);
  if (!c) throw notFound();
  return c;
});

/* ---------------- Value chain views ---------------- */
const STAGES = ['order', 'plan', 'produce', 'climate', 'deliver', 'cash'];

/** Stage states: done | active | todo | warn | blocked | skip. */
function stagesOf(so, supply, pos, batches, inv) {
  const s = {};
  const cancelled = so.status === 'cancelled';
  s.order = cancelled ? 'blocked' : so.status === 'draft' ? 'active' : 'done';
  // A draft commits nothing yet: its supply check is a preview, so the stage stays to-do (warn if it would be short).
  s.plan = cancelled ? 'skip' : so.status === 'draft' ? (supply === 'short' || supply === 'late' ? 'warn' : 'todo') : !supply ? 'done' : supply === 'short' ? 'blocked' : supply === 'late' ? 'warn' : 'done';
  if (cancelled) s.produce = 'skip';
  else if (!pos.length && supply === 'short') s.produce = 'todo';
  else if (!pos.length && !batches.length) s.produce = 'skip';
  else if (pos.length && pos.every(function (p) { return p.status === 'completed'; })) s.produce = 'done';
  else if (pos.some(function (p) { return p.status === 'delayed'; })) s.produce = 'warn';
  else if (pos.some(function (p) { return p.status === 'in_progress'; })) s.produce = 'active';
  else if (pos.length) s.produce = 'todo';
  else s.produce = 'done';
  const cl = batches.map(function (b) { return b.climate_status; });
  if (cancelled || !batches.length) s.climate = 'skip';
  else if (cl.indexOf('at_risk') >= 0) s.climate = 'blocked';
  else if (cl.indexOf('watch') >= 0) s.climate = 'warn';
  else if (batches.some(function (b) { return b.status !== 'completed'; })) s.climate = 'active';
  else s.climate = cl.every(function (x) { return x === 'good'; }) ? 'done' : 'skip';
  s.deliver = cancelled ? 'skip' : so.delivered_at ? 'done' : 'todo';
  if (cancelled) s.cash = 'skip';
  else if (!inv) s.cash = 'todo';
  else if (inv.status === 'paid') s.cash = 'done';
  else if (ymd(inv.due_date) < db.today()) s.cash = 'blocked';
  else s.cash = 'active';
  return s;
}

/** Batches behind each order: batches sold on its lines and batches of production orders planned for it. */
async function batchesFor(soIds) {
  if (!soIds.length) return {};
  const rows = await db.query('SELECT x.so_id, b.id, b.batch_no, b.status, b.climate_status, b.climate_score, b.yield_kg, b.harvest_date FROM (' +
    'SELECT l.sales_order_id AS so_id, l.batch_id AS bid FROM sales_order_lines l WHERE l.batch_id IS NOT NULL AND l.sales_order_id IN (?) ' +
    'UNION SELECT po.sales_order_id, b2.id FROM production_orders po JOIN batches b2 ON b2.production_order_id=po.id WHERE po.sales_order_id IN (?)) x JOIN batches b ON b.id=x.bid ORDER BY b.start_date', [soIds, soIds]);
  const m = {};
  rows.forEach(function (x) { (m[x.so_id] = m[x.so_id] || []).push(x); });
  return m;
}

r.get('/chain/orders', requirePerm('sales:read'), async function (req) {
  const where = []; const p = [];
  const st = req.query.status;
  if (st === 'open') where.push("so.status IN ('draft','confirmed')");
  else if (st && st !== 'all') { where.push('so.status=?'); p.push(st); }
  if (req.query.search) { const s = '%' + String(req.query.search).slice(0, 60) + '%'; where.push('(so.so_no LIKE ? OR c.name LIKE ? OR c.name_zh LIKE ?)'); p.push(s, s, s); }
  const limit = Math.min(parseInt(req.query.limit, 10) || 40, 200);
  const rows = await db.query('SELECT so.id, so.so_no, so.order_date, so.delivery_date, so.status, so.total, so.currency, so.delivered_at, c.name AS customer_name, c.name_zh AS customer_name_zh, ' +
    'i.inv_no, i.status AS inv_status, i.due_date AS inv_due, i.paid_amount, i.total AS inv_total FROM sales_orders so JOIN customers c ON c.id=so.customer_id ' +
    "LEFT JOIN invoices i ON i.sales_order_id=so.id AND i.status<>'cancelled'" + (where.length ? ' WHERE ' + where.join(' AND ') : '') + ' ORDER BY so.order_date DESC, so.id DESC LIMIT ' + limit, p);
  const ids = rows.map(function (x) { return x.id; });
  const pos = ids.length ? await db.query("SELECT id, order_no, status, sales_order_id FROM production_orders WHERE status<>'cancelled' AND sales_order_id IN (?)", [ids]) : [];
  const bm = await batchesFor(ids);
  for (const so of rows) {
    const mine = pos.filter(function (x) { return x.sales_order_id === so.id; });
    let supply = null;
    if (so.status === 'draft' || so.status === 'confirmed') supply = (await chain.fulfilment(db.query, so.id)).status;
    const inv = so.inv_no ? { status: so.inv_status, due_date: so.inv_due } : null;
    so.supply = supply; so.production_orders = mine.map(function (x) { return x.order_no; }); so.batches = (bm[so.id] || []).map(function (b) { return b.batch_no; });
    so.stages = stagesOf(so, supply, mine, bm[so.id] || [], inv);
  }
  return { rows: rows, stages: STAGES };
});

r.get('/chain/orders/:id', requirePerm('sales:read'), async function (req) {
  const f = await chain.fulfilment(db.query, req.params.id);
  if (!f) throw notFound();
  const so = f.sales_order;
  const open = so.status === 'draft' || so.status === 'confirmed';
  // MES: production orders planned for this order, with their material status and batches
  for (const po of f.production_orders) {
    const m = await chain.orderMaterials(db.query, po.id);
    po.materials = { status: m.status, planned_cost: m.planned_cost, short: m.rows.filter(function (x) { return x.short > 0; }).map(function (x) { return x.code + ' ' + x.short + ' ' + x.unit; }) };
  }
  const batchRows = (await batchesFor([so.id]))[so.id] || [];
  // Order amounts are in the order's currency; costs are in the base currency: compare in the base currency
  const rate = Number(so.fx_rate || 1);
  const ids = batchRows.map(function (b) { return b.id; });
  const costs = ids.length ? await require('./analytics').batchCosts(null, null, ids) : [];
  const lines = await db.query('SELECT batch_id, SUM(quantity) AS qty, SUM(amount) AS amount FROM sales_order_lines WHERE sales_order_id=? AND batch_id IS NOT NULL GROUP BY batch_id', [so.id]);
  const batches = [];
  for (const b0 of batchRows) {
    const b = await db.one('SELECT b.id, b.batch_no, b.status, b.start_date, b.harvest_date, b.quantity, b.unit, b.yield_kg, b.quality_grade, b.climate_score, b.climate_status, b.climate_alarms, b.dispatch_destination, b.dispatched_at, b.production_order_id, ' +
      'g.code AS greenhouse_code, z.code AS zone_code, c.name_en AS crop_name, c.name_zh AS crop_name_zh, po.order_no FROM batches b JOIN greenhouses g ON g.id=b.greenhouse_id LEFT JOIN zones z ON z.id=b.zone_id JOIN crops c ON c.id=b.crop_id LEFT JOIN production_orders po ON po.id=b.production_order_id WHERE b.id=?', [b0.id]);
    b.climate = b.status === 'completed' && b.climate_score !== null ? { score: Number(b.climate_score), status: b.climate_status, alarms: { total: b.climate_alarms || 0 }, stored: true } : await chain.climateCompliance(db.query, b.id);
    const q = await db.one("SELECT SUM(result='passed') AS passed, SUM(result='failed') AS failed, (SELECT COUNT(*) FROM ncrs WHERE batch_id=? AND status='open') AS open_ncr FROM quality_inspections WHERE batch_id=?", [b.id, b.id]);
    b.quality = { passed: Number(q.passed || 0), failed: Number(q.failed || 0), open_ncr: Number(q.open_ncr || 0) };
    const cost = costs.filter(function (x) { return x.id === b.id; })[0] || null;
    b.cost = cost ? { materials: cost.materials, labor: cost.labor, energy: money(cost.electricity + cost.heating), water: cost.water, total: cost.total, per_kg: cost.per_kg } : null;
    // Cost attributed to this order: the share of the harvest sold on it, or the whole batch when it was produced for it
    const sold = lines.filter(function (x) { return x.batch_id === b.id; })[0];
    const share = b.production_order_id && f.production_orders.some(function (p) { return p.id === b.production_order_id; }) ? 1 : sold && b.yield_kg ? Math.min(1, Number(sold.qty) / Number(b.yield_kg)) : 0;
    b.sold = sold ? { quantity: Number(sold.qty), amount: money(Number(sold.amount) * rate) } : null;
    b.attributed_cost = cost ? money(cost.total * share) : null;
    b.cost_share = Math.round(share * 1000) / 10;
    batches.push(b);
  }
  const inv = await db.one("SELECT id, inv_no, issue_date, due_date, total, paid_amount, status, currency FROM invoices WHERE sales_order_id=? AND status<>'cancelled' LIMIT 1", [so.id]);
  if (inv) inv.payments = await db.query('SELECT pay_no, pay_date, amount, method FROM payments WHERE invoice_id=? ORDER BY pay_date', [inv.id]);
  const attributed = batches.filter(function (b) { return b.attributed_cost !== null; });
  const cost = attributed.length ? money(attributed.reduce(function (t, b) { return t + b.attributed_cost; }, 0)) : null;
  // Margin over the revenue whose cost is traced: lines selling an attributed batch, or lines of a crop produced for this order
  const madeFor = f.production_orders.filter(function (p) { return batches.some(function (b) { return b.production_order_id === p.id; }); }).map(function (p) { return p.crop_id; });
  const revenue = money(f.lines.filter(function (l) { return l.batch_id ? batches.some(function (b) { return b.id === l.batch_id; }) : madeFor.indexOf(l.crop_id) >= 0; }).reduce(function (t, l) { return t + l.amount; }, 0) * rate);
  const growing = batches.some(function (b) { return b.status !== 'completed'; });
  return {
    sales_order: so, supply: { status: f.status, lines: f.lines, short_lines: f.short_lines, late_orders: f.late_orders, can_plan: open && f.short_lines > 0 },
    production_orders: f.production_orders, batches: batches, invoice: inv || null,
    economics: { order_value: money(so.subtotal * rate), currency: so.currency || null, fx_rate: rate, revenue: revenue, cost: cost, cost_to_date: growing, margin: cost === null || !revenue ? null : money(revenue - cost), margin_pct: cost === null || !revenue ? null : Math.round(1000 * (revenue - cost) / revenue) / 10 },
    stages: stagesOf(so, open ? f.status : null, f.production_orders, batches, inv), stage_keys: STAGES, thresholds: await chain.climateThresholds(db.query)
  };
});

/** Where the chain is stuck right now, with the documents to act on. */
r.get('/chain/health', requirePerm('sales:read'), async function () {
  const open = await db.query("SELECT so.id, so.so_no, so.delivery_date, c.name AS customer_name FROM sales_orders so JOIN customers c ON c.id=so.customer_id WHERE so.status IN ('draft','confirmed') ORDER BY so.delivery_date");
  const short = [], late = [];
  for (const so of open) {
    const f = await chain.fulfilment(db.query, so.id);
    if (f.status === 'short') short.push({ id: so.id, so_no: so.so_no, customer: so.customer_name, delivery_date: so.delivery_date, lines: f.short_lines });
    else if (f.status === 'late') late.push({ id: so.id, so_no: so.so_no, customer: so.customer_name, delivery_date: so.delivery_date, orders: f.late_orders });
  }
  const demand = await chain.openDemand(db.query);
  const mids = Object.keys(demand).map(Number);
  const mats = mids.length ? await db.query('SELECT id, code, name, name_zh, unit, current_stock FROM materials WHERE id IN (?)', [mids]) : [];
  const materials = mats.filter(function (m) { return demand[m.id].remaining > Number(m.current_stock); }).map(function (m) {
    return { id: m.id, code: m.code, name: m.name, name_zh: m.name_zh, unit: m.unit, required: demand[m.id].remaining, stock: Number(m.current_stock), short: Math.round((demand[m.id].remaining - Number(m.current_stock)) * 1000) / 1000, orders: demand[m.id].orders };
  });
  const growing = await db.query("SELECT b.id, b.batch_no, g.code AS greenhouse_code, c.name_en AS crop_name, c.name_zh AS crop_name_zh FROM batches b JOIN greenhouses g ON g.id=b.greenhouse_id JOIN crops c ON c.id=b.crop_id WHERE b.status IN ('in_progress','on_hold') ORDER BY b.start_date");
  const climate = [];
  for (const b of growing) {
    const c = await chain.climateComplianceCached(b.id);
    if (c && (c.status === 'at_risk' || c.status === 'watch')) climate.push(Object.assign(b, { score: c.score, status: c.status, alarms: c.alarms.total }));
  }
  const unbilled = await db.query("SELECT so.id, so.so_no, c.name AS customer_name, so.delivered_at, so.total, so.currency FROM sales_orders so JOIN customers c ON c.id=so.customer_id WHERE so.status='delivered' AND NOT EXISTS (SELECT 1 FROM invoices i WHERE i.sales_order_id=so.id AND i.status<>'cancelled') ORDER BY so.delivered_at");
  const overdue = await db.query("SELECT i.id, i.inv_no, i.sales_order_id, so.so_no, c.name AS customer_name, i.due_date, ROUND(i.total-i.paid_amount,2) AS balance, i.currency FROM invoices i JOIN customers c ON c.id=i.customer_id LEFT JOIN sales_orders so ON so.id=i.sales_order_id WHERE i.kind='ar' AND i.status IN ('open','partial') AND i.due_date < CURDATE() ORDER BY i.due_date");
  return { short_orders: short, late_orders: late, material_shortages: materials, climate_risks: climate, unbilled: unbilled, overdue: overdue, thresholds: await chain.climateThresholds(db.query) };
});

module.exports = { router: r };
