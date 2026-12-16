'use strict';
/**
 * Production planning (seasonal plans) and resource capacity planning.
 *
 *   /planning/plans ...                 annual / seasonal plans and their lines (crop, greenhouse/zone, quantity, area, window, expected yield)
 *   /planning/plans/:id/approve|close|reopen
 *   /planning/plans/:id/check           capacity check of the plan's lines (area and labour per week) before generating orders
 *   /planning/plans/:id/generate        create production orders for the unordered quantity of the lines (production_orders.plan_line_id)
 *   /planning/capacity                  area (greenhouse / zone) and labour hours per week over the next N weeks
 *   /planning/settings                  defaults used by the capacity estimates when there is no history
 *
 * Capacity figures are estimates derived from plans, orders, batches, tasks and recorded labour hours; they are labelled
 * as such (basis / source fields) and never stored as measurements.
 */
const { Router, bad, notFound } = require('../lib/http');
const { requirePerm, audit } = require('../lib/auth');
const { coerce } = require('../lib/resource');
const erp = require('../lib/erp');
const db = require('../db');
const { nextNo } = require('./resources');
const planSchema = require('../planSchema');

const r = new Router();

const SEASONS = ['annual', 'spring', 'summer', 'autumn', 'winter', 'custom'];
const UNITS = ['trays', 'plants', 'kg', 'units'];
const OPEN_PO = ['planned', 'in_progress', 'delayed'];
const OPEN_TASK = ['pending', 'in_progress', 'delayed'];
const GROWING_ZONES = ['production', 'nursery'];

/** Capacity defaults (settings table, editable via PUT /planning/settings). Used only where no history exists. */
const PLAN_DEFAULTS = { 'plan.labour_h_per_unit_week': 0.002, 'plan.m2_per_unit': 0.2, 'plan.capacity_weeks': 12 };
async function planSettings() {
  const rows = await db.query("SELECT skey, svalue FROM settings WHERE skey LIKE 'plan.%'");
  const out = Object.assign({}, PLAN_DEFAULTS);
  rows.forEach(function (x) { const n = Number(x.svalue); if (x.svalue !== null && x.svalue !== '' && isFinite(n) && n >= 0 && PLAN_DEFAULTS[x.skey] !== undefined) out[x.skey] = n; });
  return out;
}

/* ---------------- date helpers (UTC, YYYY-MM-DD strings) ---------------- */
const DAY = 864e5;
const ds = function (v) { return v ? String(v).slice(0, 10) : null; };
const toMs = function (s) { return new Date(ds(s) + 'T00:00:00Z').getTime(); };
const fromMs = function (ms) { return new Date(ms).toISOString().slice(0, 10); };
const addDays = function (s, n) { return fromMs(toMs(s) + n * DAY); };
const monday = function (s) { const d = new Date(ds(s) + 'T00:00:00Z'); return fromMs(d.getTime() - ((d.getUTCDay() + 6) % 7) * DAY); };
/** Days of [a, b] (inclusive dates) falling inside [ws, ws+6]. */
const overlapDays = function (a, b, ws) {
  const lo = Math.max(toMs(a), toMs(ws)); const hi = Math.min(toMs(b), toMs(ws) + 6 * DAY);
  return hi < lo ? 0 : Math.round((hi - lo) / DAY) + 1;
};
const isoWeek = function (s) {
  const d = new Date(ds(s) + 'T00:00:00Z'); const day = (d.getUTCDay() + 6) % 7; d.setUTCDate(d.getUTCDate() - day + 3);
  const y = d.getUTCFullYear(); const jan4 = new Date(Date.UTC(y, 0, 4));
  return y + '-W' + String(1 + Math.round(((d.getTime() - jan4.getTime()) / DAY - 3 + ((jan4.getUTCDay() + 6) % 7)) / 7)).padStart(2, '0');
};
const round = function (x, n) { const f = Math.pow(10, n === undefined ? 1 : n); return Math.round((Number(x) || 0) * f) / f; };

/* ---------------- validation ---------------- */
const PLAN_FIELDS = {
  code: { type: 'string', max: 40 }, name: { type: 'string', max: 150, required: true },
  year: { type: 'int', min: 2000, required: true }, season: { type: 'enum', values: SEASONS },
  start_date: { type: 'date', required: true }, end_date: { type: 'date', required: true }, notes: { type: 'string', max: 2000 }
};
const LINE_FIELDS = {
  crop_id: { type: 'int', required: true }, variety_id: { type: 'int' }, greenhouse_id: { type: 'int', required: true }, zone_id: { type: 'int' },
  quantity: { type: 'number', min: 0.01, required: true }, unit: { type: 'enum', values: UNITS }, area_m2: { type: 'number', min: 0 },
  start_date: { type: 'date', required: true }, end_date: { type: 'date', required: true }, expected_yield_kg: { type: 'number', min: 0 }, notes: { type: 'string', max: 255 }
};
function pickFields(fields, body, isCreate) {
  const out = {};
  Object.keys(fields).forEach(function (k) {
    if (body[k] === undefined) { if (isCreate && fields[k].required) throw bad(k + ' is required', { field: k }); return; }
    out[k] = coerce(k, fields[k], body[k]);
  });
  return out;
}

async function getPlan(id) {
  const p = await db.one('SELECT * FROM production_plans WHERE id=?', [id]);
  if (!p) throw notFound('Plan not found');
  return p;
}

async function validatePlan(d, ex) {
  const s = d.start_date || (ex && ds(ex.start_date)); const e = d.end_date || (ex && ds(ex.end_date));
  if (s && e && s > e) throw bad('end_date must be on or after start_date', { field: 'end_date' });
  if (s && e && toMs(e) - toMs(s) > 731 * DAY) throw bad('A plan can cover at most two years', { field: 'end_date' });
  const y = d.year || (ex && ex.year);
  if (y && y > 2100) throw bad('year must be <= 2100', { field: 'year' });
  if (d.code !== undefined) {
    if (!d.code) throw bad('code is required', { field: 'code' });
    const dup = await db.one('SELECT id FROM production_plans WHERE code=? AND id<>?', [d.code, ex ? ex.id : 0]);
    if (dup) throw bad('Plan code ' + d.code + ' already exists', { field: 'code' });
  }
  if (ex) {
    const lines = await db.one('SELECT MIN(start_date) AS a, MAX(end_date) AS b FROM production_plan_lines WHERE plan_id=?', [ex.id]);
    if (lines && lines.a && ((s && ds(lines.a) < s) || (e && ds(lines.b) > e))) throw bad('Plan dates must cover all line windows (' + ds(lines.a) + ' → ' + ds(lines.b) + ')', { field: 'start_date' });
  }
}

/** Validates a line against its plan and master data; returns the merged row. */
async function validateLine(d, plan, ex) {
  const m = Object.assign({}, ex || {}, d);
  m.start_date = ds(m.start_date); m.end_date = ds(m.end_date);
  if (m.start_date > m.end_date) throw bad('end_date must be on or after start_date', { field: 'end_date' });
  if (m.start_date < ds(plan.start_date) || m.end_date > ds(plan.end_date)) throw bad('Line window must lie within the plan period ' + ds(plan.start_date) + ' → ' + ds(plan.end_date), { field: 'start_date' });
  const crop = await db.one('SELECT id FROM crops WHERE id=?', [m.crop_id]);
  if (!crop) throw bad('Unknown crop', { field: 'crop_id' });
  if (m.variety_id) {
    const v = await db.one('SELECT crop_id FROM varieties WHERE id=?', [m.variety_id]);
    if (!v) throw bad('Unknown variety', { field: 'variety_id' });
    if (Number(v.crop_id) !== Number(m.crop_id)) throw bad('The variety does not belong to the selected crop', { field: 'variety_id' });
  }
  const gh = await db.one('SELECT id, area_m2 FROM greenhouses WHERE id=?', [m.greenhouse_id]);
  if (!gh) throw bad('Unknown greenhouse', { field: 'greenhouse_id' });
  let cap = null;
  if (m.zone_id) {
    const z = await db.one('SELECT greenhouse_id, area_m2 FROM zones WHERE id=?', [m.zone_id]);
    if (!z) throw bad('Unknown zone', { field: 'zone_id' });
    if (Number(z.greenhouse_id) !== Number(m.greenhouse_id)) throw bad('The zone does not belong to the selected greenhouse', { field: 'zone_id' });
    cap = Number(z.area_m2) || null;
  } else {
    const z = await db.one('SELECT SUM(area_m2) AS a FROM zones WHERE greenhouse_id=? AND zone_type IN (?)', [m.greenhouse_id, GROWING_ZONES]);
    cap = (z && Number(z.a)) || Number(gh.area_m2) || null;
  }
  if (m.area_m2 && cap && Number(m.area_m2) > cap) throw bad('Planned area ' + m.area_m2 + ' m² exceeds the ' + (m.zone_id ? 'zone' : 'greenhouse growing') + ' area of ' + cap + ' m²', { field: 'area_m2' });
  if (ex) {
    const o = await db.one("SELECT COALESCE(SUM(quantity),0) AS q FROM production_orders WHERE plan_line_id=? AND status<>'cancelled'", [ex.id]);
    if (Number(m.quantity) < Number(o.q)) throw bad('Quantity cannot be lower than the quantity already ordered (' + Number(o.q) + ')', { field: 'quantity' });
  }
  return m;
}

/* ---------------- progress ---------------- */
async function lineRows(where, params) {
  return db.query('SELECT l.*, p.code AS plan_code, p.status AS plan_status, c.code AS crop_code, c.name_en AS crop_name, c.name_zh AS crop_name_zh, v.name AS variety_name, g.code AS greenhouse_code, z.code AS zone_code, ' +
    "(SELECT COALESCE(SUM(o.quantity),0) FROM production_orders o WHERE o.plan_line_id=l.id AND o.status<>'cancelled') AS ordered_qty, " +
    "(SELECT COALESCE(SUM(o.completed_qty),0) FROM production_orders o WHERE o.plan_line_id=l.id AND o.status<>'cancelled') AS completed_qty, " +
    "(SELECT COUNT(*) FROM production_orders o WHERE o.plan_line_id=l.id AND o.status<>'cancelled') AS order_count, " +
    "(SELECT SUM(b.yield_kg) FROM batches b JOIN production_orders o ON o.id=b.production_order_id WHERE o.plan_line_id=l.id) AS harvested_kg " +
    'FROM production_plan_lines l JOIN production_plans p ON p.id=l.plan_id JOIN crops c ON c.id=l.crop_id LEFT JOIN varieties v ON v.id=l.variety_id JOIN greenhouses g ON g.id=l.greenhouse_id LEFT JOIN zones z ON z.id=l.zone_id ' +
    where + ' ORDER BY l.plan_id, l.line_no, l.id', params);
}
function lineProgress(l) {
  const q = Number(l.quantity) || 0;
  l.start_date = ds(l.start_date); l.end_date = ds(l.end_date);
  l.ordered_qty = Number(l.ordered_qty) || 0; l.completed_qty = Number(l.completed_qty) || 0;
  l.harvested_kg = l.harvested_kg === null || l.harvested_kg === undefined ? null : Number(l.harvested_kg);
  l.remaining_qty = Math.max(0, round(q - l.ordered_qty, 2));
  l.ordered_pct = q ? round(Math.min(100, 100 * l.ordered_qty / q)) : 0;
  l.completed_pct = q ? round(Math.min(100, 100 * l.completed_qty / q)) : 0;
  l.yield_pct = l.expected_yield_kg && l.harvested_kg !== null ? round(100 * l.harvested_kg / Number(l.expected_yield_kg)) : null;
  return l;
}
/** Plan progress: line percentages weighted by planned area (equal weights where no area is given). */
function planProgress(lines) {
  let w = 0, o = 0, c = 0, exp = 0, harv = 0, hasHarv = false, area = 0;
  lines.forEach(function (l) {
    const k = Number(l.area_m2) || 1; w += k; o += k * l.ordered_pct; c += k * l.completed_pct;
    area += Number(l.area_m2) || 0; exp += Number(l.expected_yield_kg) || 0;
    if (l.harvested_kg !== null) { hasHarv = true; harv += l.harvested_kg; }
  });
  return { lines: lines.length, area_m2: round(area), ordered_pct: w ? round(o / w) : 0, completed_pct: w ? round(c / w) : 0,
    expected_yield_kg: round(exp), harvested_kg: hasHarv ? round(harv) : null, yield_pct: exp && hasHarv ? round(100 * harv / exp) : null };
}

/* ---------------- plans ---------------- */
r.get('/planning/plans', requirePerm('production:read'), async function (req) {
  const where = []; const p = [];
  if (req.query.year && req.query.year !== 'all') { where.push('p.year=?'); p.push(Number(req.query.year)); }
  if (req.query.status && req.query.status !== 'all') { where.push('p.status=?'); p.push(String(req.query.status)); }
  const plans = await db.query('SELECT p.*, u.username AS approved_by_name FROM production_plans p LEFT JOIN users u ON u.id=p.approved_by' + (where.length ? ' WHERE ' + where.join(' AND ') : '') + ' ORDER BY p.year DESC, p.start_date DESC, p.id DESC LIMIT 200', p);
  const ids = plans.map(function (x) { return x.id; });
  const lines = ids.length ? (await lineRows('WHERE l.plan_id IN (?)', [ids])).map(lineProgress) : [];
  const years = await db.query('SELECT DISTINCT year FROM production_plans ORDER BY year DESC');
  return { rows: plans.map(function (x) {
    x.start_date = ds(x.start_date); x.end_date = ds(x.end_date);
    x.progress = planProgress(lines.filter(function (l) { return l.plan_id === x.id; }));
    return x;
  }), years: years.map(function (y) { return y.year; }) };
});

r.get('/planning/plans/:id', requirePerm('production:read'), async function (req) {
  const plan = await getPlan(req.params.id);
  plan.start_date = ds(plan.start_date); plan.end_date = ds(plan.end_date);
  const lines = (await lineRows('WHERE l.plan_id=?', [plan.id])).map(lineProgress);
  const orders = await db.query('SELECT o.id, o.order_no, o.plan_line_id, o.quantity, o.unit, o.completed_qty, o.plan_start, o.plan_end, o.status, g.code AS greenhouse_code, ' +
    'ROUND(LEAST(100, 100 * o.completed_qty / NULLIF(o.quantity, 0)), 1) AS progress, (SELECT SUM(b.yield_kg) FROM batches b WHERE b.production_order_id=o.id) AS harvested_kg ' +
    'FROM production_orders o JOIN production_plan_lines l ON l.id=o.plan_line_id JOIN greenhouses g ON g.id=o.greenhouse_id WHERE l.plan_id=? ORDER BY o.plan_start, o.id', [plan.id]);
  orders.forEach(function (o) { o.plan_start = ds(o.plan_start); o.plan_end = ds(o.plan_end); });
  const users = await db.query('SELECT id, username FROM users WHERE id IN (?)', [[plan.created_by || 0, plan.approved_by || 0]]);
  const uname = function (id) { const u = users.filter(function (x) { return x.id === id; })[0]; return u ? u.username : null; };
  plan.created_by_name = uname(plan.created_by); plan.approved_by_name = uname(plan.approved_by);
  return { plan: plan, lines: lines, orders: orders, progress: planProgress(lines) };
});

r.post('/planning/plans', requirePerm('production:write'), async function (req) {
  const d = pickFields(PLAN_FIELDS, req.body || {}, true);
  if (!d.season) d.season = 'annual';
  await validatePlan(d, null);
  if (!d.code) d.code = await nextNo('production_plans', 'code', 'PP-' + d.year + '-');
  d.status = 'draft'; d.created_by = req.user.id;
  const ins = await erp.insertRow(db.query, 'production_plans', d);
  await audit(req, 'create', 'production_plans', ins.insertId, d);
  return { id: ins.insertId, code: d.code };
});

r.put('/planning/plans/:id', requirePerm('production:write'), async function (req) {
  const plan = await getPlan(req.params.id);
  if (plan.status === 'closed') throw bad('A closed plan cannot be changed; reopen it first');
  const d = pickFields(PLAN_FIELDS, req.body || {}, false);
  if (!Object.keys(d).length) throw bad('No valid fields to update');
  await validatePlan(d, plan);
  await erp.updateRow(db.query, 'production_plans', plan.id, d);
  await audit(req, 'update', 'production_plans', plan.id, d);
  return { id: plan.id };
});

r.del('/planning/plans/:id', requirePerm('production:delete'), async function (req) {
  const plan = await getPlan(req.params.id);
  if (plan.status !== 'draft') throw bad('Only draft plans can be deleted');
  const o = await db.one('SELECT COUNT(*) AS n FROM production_orders o JOIN production_plan_lines l ON l.id=o.plan_line_id WHERE l.plan_id=?', [plan.id]);
  if (Number(o.n)) throw bad('The plan has production orders and cannot be deleted');
  await db.query('DELETE FROM production_plans WHERE id=?', [plan.id]);
  await audit(req, 'delete', 'production_plans', plan.id, { code: plan.code });
  return { ok: true };
});

r.post('/planning/plans/:id/approve', requirePerm('production:write'), async function (req) {
  const plan = await getPlan(req.params.id);
  if (plan.status !== 'draft') throw bad('Only a draft plan can be approved (status is ' + plan.status + ')');
  const n = await db.one('SELECT COUNT(*) AS n FROM production_plan_lines WHERE plan_id=?', [plan.id]);
  if (!Number(n.n)) throw bad('Add at least one plan line before approving');
  await db.query("UPDATE production_plans SET status='approved', approved_by=?, approved_at=NOW() WHERE id=?", [req.user.id, plan.id]);
  await audit(req, 'approve', 'production_plans', plan.id, { code: plan.code });
  return { ok: true, status: 'approved' };
});

r.post('/planning/plans/:id/close', requirePerm('production:write'), async function (req) {
  const plan = await getPlan(req.params.id);
  if (plan.status === 'closed') throw bad('The plan is already closed');
  if (plan.status === 'draft') throw bad('A draft plan cannot be closed; delete it or approve it first');
  await db.query("UPDATE production_plans SET status='closed', closed_at=NOW() WHERE id=?", [plan.id]);
  await audit(req, 'close', 'production_plans', plan.id, { code: plan.code });
  return { ok: true, status: 'closed' };
});

/** Back to draft (approved plan without orders) or from closed back to active/approved. */
r.post('/planning/plans/:id/reopen', requirePerm('production:write'), async function (req) {
  const plan = await getPlan(req.params.id);
  const o = await db.one("SELECT COUNT(*) AS n FROM production_orders o JOIN production_plan_lines l ON l.id=o.plan_line_id WHERE l.plan_id=? AND o.status<>'cancelled'", [plan.id]);
  let to;
  if (plan.status === 'closed') to = Number(o.n) ? 'active' : 'approved';
  else if (plan.status === 'approved' && !Number(o.n)) to = 'draft';
  else throw bad(plan.status === 'draft' ? 'The plan is already a draft' : 'A plan with production orders cannot return to draft');
  await db.query('UPDATE production_plans SET status=?, closed_at=NULL' + (to === 'draft' ? ', approved_by=NULL, approved_at=NULL' : '') + ' WHERE id=?', [to, plan.id]);
  await audit(req, 'reopen', 'production_plans', plan.id, { code: plan.code, status: to });
  return { ok: true, status: to };
});

/* ---------------- lines ---------------- */
r.post('/planning/plans/:id/lines', requirePerm('production:write'), async function (req) {
  const plan = await getPlan(req.params.id);
  if (plan.status === 'closed') throw bad('A closed plan cannot be changed');
  const d = pickFields(LINE_FIELDS, req.body || {}, true);
  if (!d.unit) d.unit = 'trays';
  const m = await validateLine(d, plan, null);
  const mx = await db.one('SELECT COALESCE(MAX(line_no),0) AS n FROM production_plan_lines WHERE plan_id=?', [plan.id]);
  d.plan_id = plan.id; d.line_no = Number(mx.n) + 1; d.start_date = m.start_date; d.end_date = m.end_date;
  const ins = await erp.insertRow(db.query, 'production_plan_lines', d);
  await audit(req, 'create', 'production_plan_lines', ins.insertId, d);
  return { id: ins.insertId };
});

r.put('/planning/lines/:id', requirePerm('production:write'), async function (req) {
  const ex = await db.one('SELECT * FROM production_plan_lines WHERE id=?', [req.params.id]);
  if (!ex) throw notFound('Plan line not found');
  const plan = await getPlan(ex.plan_id);
  if (plan.status === 'closed') throw bad('A closed plan cannot be changed');
  const d = pickFields(LINE_FIELDS, req.body || {}, false);
  if (!Object.keys(d).length) throw bad('No valid fields to update');
  ['crop_id', 'greenhouse_id', 'quantity', 'start_date', 'end_date'].forEach(function (k) { if (d[k] === null) throw bad(k + ' is required', { field: k }); });
  const ord = await db.one("SELECT COUNT(*) AS n FROM production_orders WHERE plan_line_id=? AND status<>'cancelled'", [ex.id]);
  if (Number(ord.n) && ['crop_id', 'variety_id', 'greenhouse_id', 'zone_id', 'unit'].some(function (k) { return d[k] !== undefined && String(d[k]) !== String(ex[k]); })) throw bad('Crop, variety, greenhouse, zone and unit cannot change once orders exist for the line');
  await validateLine(d, plan, ex);
  await erp.updateRow(db.query, 'production_plan_lines', ex.id, d);
  await audit(req, 'update', 'production_plan_lines', ex.id, d);
  return { id: ex.id };
});

r.del('/planning/lines/:id', requirePerm('production:write'), async function (req) {
  const ex = await db.one('SELECT * FROM production_plan_lines WHERE id=?', [req.params.id]);
  if (!ex) throw notFound('Plan line not found');
  const plan = await getPlan(ex.plan_id);
  if (plan.status === 'closed') throw bad('A closed plan cannot be changed');
  const ord = await db.one('SELECT COUNT(*) AS n FROM production_orders WHERE plan_line_id=?', [ex.id]);
  if (Number(ord.n)) throw bad('The line has production orders and cannot be deleted');
  await db.query('DELETE FROM production_plan_lines WHERE id=?', [ex.id]);
  await audit(req, 'delete', 'production_plan_lines', ex.id, { plan_id: ex.plan_id });
  return { ok: true };
});

/* ---------------- capacity ---------------- */

/**
 * Labour rate per crop and unit, in hours per unit per week, from recorded labour hours (operation_tasks.labor_hours)
 * of orders/batches: sum(hours) / sum(quantity x weeks spanned by the recorded tasks). Falls back to the default setting.
 */
async function labourRates() {
  const rows = await db.query('SELECT o.id, o.crop_id, o.unit, o.quantity, c.name_en AS crop_name, c.name_zh AS crop_name_zh, SUM(t.labor_hours) AS hours, COUNT(*) AS tasks, MIN(t.plan_start) AS t0, MAX(COALESCE(t.actual_end, t.plan_end)) AS t1 ' +
    'FROM operation_tasks t JOIN production_orders o ON o.id = COALESCE(t.production_order_id, (SELECT b.production_order_id FROM batches b WHERE b.id=t.batch_id)) JOIN crops c ON c.id=o.crop_id ' +
    'WHERE t.labor_hours IS NOT NULL AND t.labor_hours > 0 AND o.quantity > 0 GROUP BY o.id, o.crop_id, o.unit, o.quantity, c.name_en, c.name_zh');
  const by = {};
  rows.forEach(function (x) {
    const weeks = Math.max(1, (new Date(String(x.t1).replace(' ', 'T') + 'Z').getTime() - new Date(String(x.t0).replace(' ', 'T') + 'Z').getTime()) / (7 * DAY));
    const k = x.crop_id + '|' + x.unit;
    const a = by[k] = by[k] || { crop_id: x.crop_id, crop_name: x.crop_name, crop_name_zh: x.crop_name_zh, unit: x.unit, hours: 0, unit_weeks: 0, orders: 0, tasks: 0 };
    a.hours += Number(x.hours); a.unit_weeks += Number(x.quantity) * weeks; a.orders++; a.tasks += Number(x.tasks);
  });
  return Object.keys(by).map(function (k) { const a = by[k]; a.h_per_unit_week = a.unit_weeks ? a.hours / a.unit_weeks : null; a.hours = round(a.hours, 1); a.unit_weeks = round(a.unit_weeks, 0); a.basis = 'history'; return a; });
}
/** Area per unit (m² per unit) per crop and unit from batches that recorded an area. */
async function areaRates() {
  const rows = await db.query('SELECT crop_id, unit, SUM(area_m2) AS a, SUM(quantity) AS q, COUNT(*) AS n FROM batches WHERE area_m2 > 0 AND quantity > 0 GROUP BY crop_id, unit');
  const by = {}; rows.forEach(function (x) { by[x.crop_id + '|' + x.unit] = { m2_per_unit: Number(x.a) / Number(x.q), batches: Number(x.n) }; });
  return by;
}

/**
 * Weekly capacity over [from, from + weeks*7).
 * opts: { from, weeks, greenhouseId, includeDraft, includePlanId } — includePlanId counts that plan's unordered lines whatever its status.
 * Returns weeks, greenhouse/zone area rows, labour rows and the over-allocation list. Every figure is an estimate.
 */
async function capacity(opts) {
  const weeks = Math.min(Math.max(parseInt(opts.weeks, 10) || 12, 1), 52);
  const from = monday(opts.from || db.today());
  const to = addDays(from, weeks * 7 - 1);
  const W = []; for (let i = 0; i < weeks; i++) W.push(addDays(from, 7 * i));
  const st = await planSettings();
  const erpS = await erp.erpSettings(db.query);
  const ghWhere = opts.greenhouseId ? ' WHERE g.id=' + Number(opts.greenhouseId) : '';

  const ghs = await db.query('SELECT g.id, g.code, g.name, g.name_zh, g.area_m2 FROM greenhouses g' + ghWhere + ' ORDER BY g.code');
  const zones = await db.query('SELECT id, greenhouse_id, code, name, zone_type, area_m2 FROM zones WHERE zone_type IN (?) ORDER BY greenhouse_id, code', [GROWING_ZONES]);
  const crops = await db.query('SELECT id, cycle_days_max, cycle_days_min FROM crops');
  const cropCycle = {}; crops.forEach(function (c) { cropCycle[c.id] = c.cycle_days_max || c.cycle_days_min || null; });
  const aRates = await areaRates();
  const lRates = await labourRates();
  const lRate = {}; lRates.forEach(function (x) { lRate[x.crop_id + '|' + x.unit] = x.h_per_unit_week; });
  const rateOf = function (cropId, unit) { const v = lRate[cropId + '|' + unit]; return v === undefined || v === null ? { v: st['plan.labour_h_per_unit_week'], basis: 'default' } : { v: v, basis: 'history' }; };

  // Occupants: { kind, ref, gh, zone, area, a, b, cropId, unit, qty, plan_id, line_id, order_id, area_basis }
  const occ = [];
  const batches = await db.query("SELECT b.id, b.batch_no, b.greenhouse_id, b.zone_id, b.crop_id, b.unit, b.quantity, b.area_m2, b.start_date, b.harvest_date, b.production_order_id, o.plan_end, o.plan_line_id, l.plan_id " +
    "FROM batches b LEFT JOIN production_orders o ON o.id=b.production_order_id LEFT JOIN production_plan_lines l ON l.id=o.plan_line_id WHERE b.status IN ('in_progress','on_hold') AND b.start_date <= ?", [to]);
  const ordersWithBatch = {};
  batches.forEach(function (b) {
    if (b.production_order_id) ordersWithBatch[b.production_order_id] = true;
    let end = ds(b.harvest_date) || ds(b.plan_end);
    if (!end && cropCycle[b.crop_id]) end = addDays(b.start_date, cropCycle[b.crop_id]);
    if (!end) end = to;
    if (end < ds(b.start_date)) end = ds(b.start_date);
    let area = Number(b.area_m2) || null; let basis = 'batch';
    if (!area) { const ar = aRates[b.crop_id + '|' + b.unit]; area = (ar ? ar.m2_per_unit : st['plan.m2_per_unit']) * Number(b.quantity); basis = ar ? 'history' : 'default'; }
    occ.push({ kind: 'batch', ref: b.batch_no, gh: b.greenhouse_id, zone: b.zone_id, area: area, area_basis: basis, a: ds(b.start_date), b: end, cropId: b.crop_id, unit: b.unit, qty: Number(b.quantity), order_id: b.production_order_id, plan_id: b.plan_id || null, line_id: b.plan_line_id || null });
  });
  const orders = await db.query('SELECT o.id, o.order_no, o.greenhouse_id, o.zone_id, o.crop_id, o.unit, o.quantity, o.completed_qty, o.plan_start, o.plan_end, o.status, o.plan_line_id, l.plan_id, l.area_m2 AS line_area, l.quantity AS line_qty ' +
    'FROM production_orders o LEFT JOIN production_plan_lines l ON l.id=o.plan_line_id WHERE o.status IN (?) AND o.plan_start <= ? AND o.plan_end >= ?', [OPEN_PO, to, from]);
  orders.forEach(function (o) {
    let area = null; let basis = null;
    if (o.line_area && Number(o.line_qty)) { area = Number(o.line_area) * Number(o.quantity) / Number(o.line_qty); basis = 'plan line'; }
    else { const ar = aRates[o.crop_id + '|' + o.unit]; area = (ar ? ar.m2_per_unit : st['plan.m2_per_unit']) * Number(o.quantity); basis = ar ? 'history' : 'default'; }
    // An order already growing as batches occupies area through its batches; it still needs labour.
    occ.push({ kind: 'order', ref: o.order_no, gh: o.greenhouse_id, zone: o.zone_id, area: ordersWithBatch[o.id] ? 0 : area, area_basis: ordersWithBatch[o.id] ? 'in batches' : basis, a: ds(o.plan_start), b: ds(o.plan_end), cropId: o.crop_id, unit: o.unit, qty: Number(o.quantity), order_id: o.id, plan_id: o.plan_id || null, line_id: o.plan_line_id || null });
  });
  const statuses = opts.includeDraft ? ['draft', 'approved', 'active'] : ['approved', 'active'];
  const lines = (await lineRows('WHERE (p.status IN (?) OR p.id=?) AND l.start_date <= ? AND l.end_date >= ?', [statuses, opts.includePlanId || 0, to, from])).map(lineProgress);
  lines.forEach(function (l) {
    if (l.remaining_qty <= 0) return;
    const frac = l.remaining_qty / Number(l.quantity);
    let area; let basis;
    if (l.area_m2) { area = Number(l.area_m2) * frac; basis = 'plan line'; }
    else { const ar = aRates[l.crop_id + '|' + l.unit]; area = (ar ? ar.m2_per_unit : st['plan.m2_per_unit']) * l.remaining_qty; basis = ar ? 'history' : 'default'; }
    occ.push({ kind: 'plan', ref: l.plan_code + ' #' + l.line_no, gh: l.greenhouse_id, zone: l.zone_id, area: area, area_basis: basis, a: l.start_date, b: l.end_date, cropId: l.crop_id, unit: l.unit, qty: l.remaining_qty, plan_id: l.plan_id, line_id: l.id, plan_status: l.plan_status });
  });

  // ---- area per greenhouse and zone ----
  const ghIds = {}; ghs.forEach(function (g) { ghIds[g.id] = true; });
  const area = ghs.map(function (g) {
    const zs = zones.filter(function (z) { return z.greenhouse_id === g.id; });
    const zcap = zs.reduce(function (s, z) { return s + (Number(z.area_m2) || 0); }, 0);
    const cap = zcap || Number(g.area_m2) || 0;
    const mine = occ.filter(function (o) { return o.gh === g.id; });
    const sum = function (list, ws, kind) { return list.reduce(function (s, o) { return s + (kind && o.kind !== kind ? 0 : o.area * overlapDays(o.a, o.b, ws) / 7); }, 0); };
    const weekRow = function (list, c) {
      return W.map(function (ws) {
        const b = sum(list, ws, 'batch'), o = sum(list, ws, 'order'), p = sum(list, ws, 'plan'); const t = b + o + p;
        return { week: ws, batches: round(b), orders: round(o), plans: round(p), total: round(t), capacity: round(c), pct: c ? round(100 * t / c) : null, over: c > 0 && t > c + 0.5 };
      });
    };
    return {
      greenhouse_id: g.id, code: g.code, name: g.name, name_zh: g.name_zh, capacity_m2: round(cap), capacity_basis: zcap ? 'growing zones' : 'greenhouse area',
      weeks: weekRow(mine, cap),
      unzoned_m2_max: round(Math.max.apply(null, [0].concat(W.map(function (ws) { return sum(mine.filter(function (o) { return !o.zone; }), ws); })))),
      zones: zs.map(function (z) { return { zone_id: z.id, code: z.code, name: z.name, zone_type: z.zone_type, capacity_m2: round(Number(z.area_m2) || 0), weeks: weekRow(mine.filter(function (o) { return o.zone === z.id; }), Number(z.area_m2) || 0) }; }),
      occupants: mine.filter(function (o) { return W.some(function (ws) { return overlapDays(o.a, o.b, ws) > 0; }) && o.area > 0; }).map(function (o) { return { kind: o.kind, ref: o.ref, zone_id: o.zone, area_m2: round(o.area), area_basis: o.area_basis, start: o.a, end: o.b, plan_id: o.plan_id, line_id: o.line_id }; })
    };
  });

  // ---- labour ----
  const emp = await db.one("SELECT COUNT(*) AS n FROM employees WHERE status='active'");
  const stdHours = Number(erpS['erp.std_hours']) || 8;
  const available = Number(emp.n) * stdHours * 5;
  const tasks = await db.query('SELECT t.id, t.task_no, t.production_order_id, t.batch_id, t.greenhouse_id, t.plan_start, t.plan_end, t.labor_hours, b.production_order_id AS b_po FROM operation_tasks t LEFT JOIN batches b ON b.id=t.batch_id ' +
    'WHERE t.status IN (?) AND t.plan_start <= ? AND t.plan_end >= ?' + (opts.greenhouseId ? ' AND t.greenhouse_id=' + Number(opts.greenhouseId) : ''), [OPEN_TASK, to + ' 23:59:59', from + ' 00:00:00']);
  const taskWeeks = {};
  const taskHours = W.map(function () { return 0; });
  tasks.forEach(function (t) {
    const s = ds(t.plan_start); const e = ds(t.plan_end) < s ? s : ds(t.plan_end);
    const durH = Math.max(0, (new Date(String(t.plan_end).replace(' ', 'T') + 'Z').getTime() - new Date(String(t.plan_start).replace(' ', 'T') + 'Z').getTime()) / 36e5);
    const days = Math.round((toMs(e) - toMs(s)) / DAY) + 1;
    const total = t.labor_hours !== null && t.labor_hours !== undefined ? Number(t.labor_hours) : Math.min(durH, days * stdHours);
    const po = t.production_order_id || t.b_po;
    W.forEach(function (ws, i) {
      const od = overlapDays(s, e, ws); if (!od) return;
      taskHours[i] += total * od / days;
      if (po) taskWeeks[po + '|' + i] = true;
    });
  });
  const estHours = W.map(function () { return 0; }); const planHours = W.map(function () { return 0; });
  let defaultUsed = false;
  occ.forEach(function (o) {
    if (o.kind === 'batch') return; // labour is estimated per order (its batches are the same crop)
    if (opts.greenhouseId && Number(opts.greenhouseId) !== o.gh) return;
    const rt = rateOf(o.cropId, o.unit);
    W.forEach(function (ws, i) {
      const od = overlapDays(o.a, o.b, ws); if (!od) return;
      if (o.kind === 'order' && taskWeeks[o.order_id + '|' + i]) return; // scheduled tasks already cover this order-week
      const h = o.qty * rt.v * od / 7;
      if (h > 0 && rt.basis === 'default') defaultUsed = true;
      if (o.kind === 'plan') planHours[i] += h; else estHours[i] += h;
    });
  });
  const labour = W.map(function (ws, i) {
    const t = taskHours[i] + estHours[i] + planHours[i];
    return { week: ws, iso_week: isoWeek(ws), tasks_h: round(taskHours[i]), orders_est_h: round(estHours[i]), plans_est_h: round(planHours[i]), demand_h: round(t), available_h: round(available), pct: available ? round(100 * t / available) : null, over: t > available + 0.05 };
  });

  const over = [];
  area.forEach(function (g) {
    g.weeks.forEach(function (w) { if (w.over) over.push({ type: 'area', greenhouse_id: g.greenhouse_id, code: g.code, zone_id: null, week: w.week, demand: w.total, capacity: w.capacity }); });
    g.zones.forEach(function (z) { z.weeks.forEach(function (w) { if (w.over) over.push({ type: 'zone', greenhouse_id: g.greenhouse_id, code: g.code + '/' + z.code, zone_id: z.zone_id, week: w.week, demand: w.total, capacity: w.capacity }); }); });
  });
  labour.forEach(function (w) { if (w.over) over.push({ type: 'labour', week: w.week, demand: w.demand_h, capacity: w.available_h }); });

  return {
    from: from, to: to, weeks: W.map(function (ws) { return { week: ws, iso_week: isoWeek(ws) }; }), source: 'estimate',
    area: area, labour: labour, over_allocations: over, occupants_index: occ,
    labour_basis: {
      active_employees: Number(emp.n), std_hours: stdHours, days_per_week: 5, available_h_per_week: round(available),
      rates: lRates.map(function (x) { return Object.assign({}, x, { h_per_unit_week: x.h_per_unit_week === null ? null : round(x.h_per_unit_week, 5) }); }),
      default_h_per_unit_week: st['plan.labour_h_per_unit_week'], default_used: defaultUsed
    },
    area_basis: { default_m2_per_unit: st['plan.m2_per_unit'], growing_zone_types: GROWING_ZONES },
    include_draft: !!opts.includeDraft
  };
}

r.get('/planning/capacity', requirePerm('production:read'), async function (req) {
  const st = await planSettings();
  const c = await capacity({ from: /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.from || '')) ? req.query.from : null, weeks: req.query.weeks || st['plan.capacity_weeks'], greenhouseId: req.query.greenhouse_id ? Number(req.query.greenhouse_id) : null, includeDraft: req.query.include_draft === '1' || req.query.include_draft === 'true' });
  delete c.occupants_index;
  return c;
});

/**
 * Capacity check of a plan's lines (all lines with unordered quantity, or line_ids): over-allocated weeks in the greenhouses /
 * zones of those lines, and labour weeks over capacity, during the lines' windows.
 */
async function checkPlan(plan, lineIds) {
  let lines = (await lineRows('WHERE l.plan_id=?', [plan.id])).map(lineProgress).filter(function (l) { return l.remaining_qty > 0; });
  if (lineIds && lineIds.length) lines = lines.filter(function (l) { return lineIds.indexOf(l.id) >= 0; });
  if (!lines.length) return { ok: true, warnings: [], lines: [] };
  const a = lines.reduce(function (m, l) { return l.start_date < m ? l.start_date : m; }, lines[0].start_date);
  const b = lines.reduce(function (m, l) { return l.end_date > m ? l.end_date : m; }, lines[0].end_date);
  const from = monday(a < db.today() ? db.today() : a);
  if (b < from) return { ok: true, warnings: [], lines: lines.map(function (l) { return l.id; }), note: 'All line windows are in the past' };
  const weeks = Math.min(52, Math.ceil((toMs(b) - toMs(from)) / DAY / 7) + 1);
  const c = await capacity({ from: from, weeks: weeks, includePlanId: plan.id, includeDraft: false });
  const warnings = [];
  const touches = function (gh, zone, ws) { return lines.some(function (l) { return l.greenhouse_id === gh && (!zone || l.zone_id === zone) && overlapDays(l.start_date, l.end_date, ws) > 0; }); };
  c.over_allocations.forEach(function (o) {
    if (o.type === 'labour') { if (lines.some(function (l) { return overlapDays(l.start_date, l.end_date, o.week) > 0; })) warnings.push(Object.assign({ message: 'Labour demand ' + o.demand + ' h exceeds available ' + o.capacity + ' h in week ' + isoWeek(o.week) + ' (estimate)' }, o)); return; }
    if (touches(o.greenhouse_id, o.zone_id, o.week)) warnings.push(Object.assign({ message: (o.type === 'zone' ? 'Zone ' : 'Greenhouse ') + o.code + ' area ' + o.demand + ' m² exceeds capacity ' + o.capacity + ' m² in week ' + isoWeek(o.week) + ' (estimate)' }, o));
  });
  // Crop rotation in soil (lib/rotation.js): a line on a zone after a crop of the same family, inside the family's gap
  const rot = require('../lib/rotation');
  for (const l of lines) {
    if (!l.zone_id) continue;
    (await rot.check(db.query, { crop_id: l.crop_id, start_date: l.start_date, zone_id: l.zone_id })).forEach(function (w) { warnings.push(Object.assign({ line_id: l.id, greenhouse_id: l.greenhouse_id, zone_id: l.zone_id }, w)); });
  }
  return { ok: warnings.length === 0, warnings: warnings, lines: lines.map(function (l) { return l.id; }), from: c.from, to: c.to, labour_basis: c.labour_basis };
}
const parseIds = function (v) { return Array.isArray(v) ? v.map(Number).filter(function (x) { return Number.isInteger(x) && x > 0; }) : null; };

r.post('/planning/plans/:id/check', requirePerm('production:read'), async function (req) {
  const plan = await getPlan(req.params.id);
  return checkPlan(plan, parseIds((req.body || {}).line_ids));
});

/** Generate production orders for the unordered quantity of the plan's lines (approved/active plans only). */
r.post('/planning/plans/:id/generate', requirePerm('production:write'), async function (req) {
  const plan = await getPlan(req.params.id);
  if (plan.status !== 'approved' && plan.status !== 'active') throw bad('Approve the plan before generating production orders (status is ' + plan.status + ')');
  const body = req.body || {};
  const ids = parseIds(body.line_ids);
  const chk = await checkPlan(plan, ids);
  if (!chk.lines.length) throw bad('No plan line has unordered quantity');
  if (!chk.ok && !(body.force === true || body.force === 1 || body.force === '1')) return { generated: 0, needs_confirm: true, warnings: chk.warnings };
  let lines = (await lineRows('WHERE l.plan_id=?', [plan.id])).map(lineProgress).filter(function (l) { return l.remaining_qty > 0 && chk.lines.indexOf(l.id) >= 0; });
  const created = await db.transaction(async function (c) {
    const out = [];
    const prefix = 'PO-' + new Date().getFullYear() + '-';
    let last = await c.query('SELECT order_no AS v FROM production_orders WHERE order_no LIKE ? ORDER BY id DESC LIMIT 1', [prefix + '%']);
    let n = last.length ? parseInt(String(last[0].v).slice(prefix.length), 10) || 0 : 0;
    for (const l of lines) {
      n++;
      const row = { order_no: prefix + String(n).padStart(4, '0'), crop_id: l.crop_id, variety_id: l.variety_id || null, greenhouse_id: l.greenhouse_id, zone_id: l.zone_id || null,
        quantity: l.remaining_qty, unit: l.unit, plan_start: l.start_date, plan_end: l.end_date, status: 'planned', priority: 'normal',
        notes: 'Generated from plan ' + plan.code + ' line ' + l.line_no, plan_line_id: l.id, created_by: req.user.id };
      const ins = await erp.insertRow(c.query.bind(c), 'production_orders', row);
      out.push({ id: ins.insertId, order_no: row.order_no, plan_line_id: l.id, quantity: row.quantity, unit: row.unit });
    }
    if (plan.status === 'approved') await c.query("UPDATE production_plans SET status='active' WHERE id=?", [plan.id]);
    return out;
  });
  await audit(req, 'generate_orders', 'production_plans', plan.id, { code: plan.code, orders: created.map(function (o) { return o.order_no; }), warnings: chk.warnings.length });
  return { generated: created.length, orders: created, warnings: chk.warnings, status: plan.status === 'approved' ? 'active' : plan.status };
});

/* ---------------- settings ---------------- */
r.get('/planning/settings', requirePerm('production:read'), async function () { return { settings: await planSettings(), defaults: PLAN_DEFAULTS }; });
r.put('/planning/settings', requirePerm('production:write'), async function (req) {
  const b = req.body || {}; const saved = {};
  for (const k of Object.keys(PLAN_DEFAULTS)) {
    if (b[k] === undefined) continue;
    const v = coerce(k, { type: 'number', min: 0, max: k === 'plan.capacity_weeks' ? 52 : 1000 }, b[k]);
    if (v === null) continue;
    saved[k] = v;
  }
  if (!Object.keys(saved).length) throw bad('No valid settings');
  await require('../lib/settingsHistory').save(req, saved, { action: 'save', note: 'Planning settings' }); // versioned, can be rolled back in Settings
  await audit(req, 'update', 'settings', 'plan', saved);
  return { settings: await planSettings() };
});

/** Demo plan for the seed script (idempotent, labelled demo data). */
const seedDemo = planSchema.seedDemo;

module.exports = { router: r, capacity: capacity, checkPlan: checkPlan, seedDemo: seedDemo };
