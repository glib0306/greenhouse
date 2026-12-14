'use strict';
const QRCode = require('qrcode');
const { Router, bad, notFound, conflict } = require('../lib/http');
const { requirePerm, audit } = require('../lib/auth');
const { coerce } = require('../lib/resource');
const { nextNo } = require('./resources');
const chain = require('../lib/chain');
const db = require('../db');

const r = new Router();
const pct = function (a, b) { return b ? Math.round(1000 * a / b) / 10 : 0; };
const monthStart = function () { return db.today().slice(0, 8) + '01'; };

// ---------------- Production ----------------
r.get('/production/stats', requirePerm('production:read'), async function (req) {
  const byStatus = await db.query('SELECT status, COUNT(*) AS n FROM production_orders GROUP BY status');
  const s = {}; byStatus.forEach(function (x) { s[x.status] = x.n; });
  const total = byStatus.reduce(function (a, x) { return a + x.n; }, 0);
  const ms = monthStart();
  const done = await db.one("SELECT COUNT(*) AS n FROM production_orders WHERE status='completed' AND actual_end >= ?", [ms]);
  const output = await db.one("SELECT IFNULL(SUM(completed_qty),0) AS q FROM production_orders WHERE unit='trays' AND (actual_end >= ? OR status IN ('in_progress','delayed'))", [ms]);
  const byCrop = await db.query("SELECT c.id, c.name_en, c.name_zh, SUM(po.quantity) AS qty FROM production_orders po JOIN crops c ON c.id=po.crop_id WHERE po.unit='trays' AND po.plan_end >= ? AND po.status<>'cancelled' GROUP BY c.id ORDER BY qty DESC", [ms]);
  const passRate = await db.one("SELECT SUM(result='passed') AS p, COUNT(*) AS n FROM quality_inspections WHERE result IN ('passed','failed') AND inspected_at >= ?", [ms]);
  const upcoming = await db.query("SELECT po.id, po.order_no, po.plan_start, c.name_en AS crop_name, c.name_zh AS crop_name_zh, g.code AS greenhouse_code FROM production_orders po JOIN crops c ON c.id=po.crop_id JOIN greenhouses g ON g.id=po.greenhouse_id WHERE po.status='planned' AND po.plan_start BETWEEN CURDATE() AND DATE_ADD(CURDATE(), INTERVAL 7 DAY) ORDER BY po.plan_start");
  const timeline = await db.query("SELECT po.id, po.order_no, po.plan_start, po.plan_end, po.status, c.name_en AS crop_name, c.name_zh AS crop_name_zh, g.code AS greenhouse_code, ROUND(LEAST(100,100*po.completed_qty/NULLIF(po.quantity,0)),1) AS progress FROM production_orders po JOIN crops c ON c.id=po.crop_id JOIN greenhouses g ON g.id=po.greenhouse_id WHERE po.status IN ('in_progress','planned','delayed') OR po.plan_end >= DATE_SUB(CURDATE(), INTERVAL 7 DAY) ORDER BY po.plan_start LIMIT 12");
  return {
    total: total, by_status: s, completed_this_month: done.n, output_trays_this_month: Number(output.q),
    completion_rate: pct(s.completed || 0, total - (s.cancelled || 0)),
    quality_pass_rate: passRate.n ? pct(Number(passRate.p), passRate.n) : null,
    by_crop: byCrop.map(function (x) { return { id: x.id, name_en: x.name_en, name_zh: x.name_zh, qty: Number(x.qty) }; }),
    upcoming: upcoming, timeline: timeline
  };
});

r.get('/operations/today', requirePerm('production:read'), async function (req) {
  const date = req.query.date ? coerce('date', { type: 'date' }, req.query.date) : db.today();
  // Tasks whose planned end has passed while still pending are reported as delayed
  await db.query("UPDATE operation_tasks SET status='delayed' WHERE status='pending' AND plan_end < NOW()");
  const tasks = await db.query("SELECT t.*, g.code AS greenhouse_code, z.code AS zone_code, e.name AS employee_name, c.name_en AS crop_name, c.name_zh AS crop_name_zh, v.name AS variety_name FROM operation_tasks t JOIN greenhouses g ON g.id=t.greenhouse_id LEFT JOIN zones z ON z.id=t.zone_id LEFT JOIN employees e ON e.id=t.employee_id LEFT JOIN production_orders po ON po.id=t.production_order_id LEFT JOIN crops c ON c.id=po.crop_id LEFT JOIN varieties v ON v.id=po.variety_id WHERE DATE(t.plan_start)=? ORDER BY t.plan_start", [date]);
  const count = function (st) { return tasks.filter(function (t) { return t.status === st; }).length; };
  const byGh = {};
  tasks.forEach(function (t) { const g = byGh[t.greenhouse_code] = byGh[t.greenhouse_code] || { greenhouse: t.greenhouse_code, planned: 0, in_progress: 0, completed: 0 }; g.planned++; if (t.status === 'in_progress') g.in_progress++; if (t.status === 'completed') g.completed++; });
  const prev = await db.one('SELECT COUNT(*) AS n FROM operation_tasks WHERE DATE(plan_start)=DATE_SUB(?, INTERVAL 1 DAY)', [date]);
  const events = await db.query("SELECT * FROM events WHERE category IN ('operation','irrigation','control') AND DATE(created_at)=? ORDER BY id DESC LIMIT 8", [date]);
  return {
    date: date, tasks: tasks, total: tasks.length, in_progress: count('in_progress'), completed: count('completed'), pending: count('pending'), delayed: count('delayed'),
    completion_rate: pct(count('completed'), tasks.filter(function (t) { return t.status !== 'cancelled'; }).length),
    change_vs_previous: prev.n ? pct(tasks.length - prev.n, prev.n) : null,
    by_greenhouse: Object.keys(byGh).sort().map(function (k) { const g = byGh[k]; g.rate = pct(g.completed, g.planned); return g; }),
    events: events
  };
});

// Task status transitions write an operation event (and batch event when linked)
r.post('/operations/tasks/:id/status', requirePerm('production:write'), async function (req) {
  const status = coerce('status', { type: 'enum', values: ['pending', 'in_progress', 'completed', 'cancelled'], required: true }, (req.body || {}).status);
  const t = await db.one('SELECT t.*, g.code AS gh FROM operation_tasks t JOIN greenhouses g ON g.id=t.greenhouse_id WHERE t.id=?', [req.params.id]);
  if (!t) throw notFound();
  const sets = { status: status };
  if (status === 'in_progress' && !t.actual_start) sets.actual_start = db.now();
  if (status === 'completed') { sets.actual_end = db.now(); const st = t.actual_start || sets.actual_start || db.now(); sets.labor_hours = Math.max(0.01, Math.round((Date.now() - new Date(String(st).replace(' ', 'T')).getTime()) / 36000) / 100); }
  const keys = Object.keys(sets);
  await db.query('UPDATE operation_tasks SET ' + keys.map(function (k) { return k + '=?'; }).join(', ') + ' WHERE id=?', keys.map(function (k) { return sets[k]; }).concat([t.id]));
  const verb = { in_progress: 'started', completed: 'completed', cancelled: 'cancelled', pending: 'reset' }[status];
  await db.query("INSERT INTO events (greenhouse_id, category, severity, message_en, message_zh) VALUES (?, 'operation', ?, ?, ?)", [t.greenhouse_id, status === 'completed' ? 'success' : 'info', t.gh + ': ' + t.title + ' ' + verb, t.gh + '：' + t.title + ' ' + ({ in_progress: '已开始', completed: '已完成', cancelled: '已取消', pending: '已重置' }[status])]);
  if (t.batch_id && status === 'completed') await db.query('INSERT INTO batch_events (batch_id, stage, description, employee_id, occurred_at) VALUES (?,?,?,?,?)', [t.batch_id, t.task_type, t.title + ' completed', t.employee_id, db.now()]);
  await audit(req, 'status', 'operation_tasks', t.id, sets);
  return { ok: true };
});

// ---------------- Batches & traceability ----------------
const BATCH_SELECT = 'SELECT b.*, c.name_en AS crop_name, c.name_zh AS crop_name_zh, v.name AS variety_name, g.code AS greenhouse_code, z.code AS zone_code, s.name AS supplier_name, po.order_no, m.name AS seed_material_name FROM batches b JOIN crops c ON c.id=b.crop_id LEFT JOIN varieties v ON v.id=b.variety_id JOIN greenhouses g ON g.id=b.greenhouse_id LEFT JOIN zones z ON z.id=b.zone_id LEFT JOIN suppliers s ON s.id=b.supplier_id LEFT JOIN production_orders po ON po.id=b.production_order_id LEFT JOIN materials m ON m.id=b.seed_material_id';

r.get('/batches', requirePerm('production:read'), async function (req) {
  const where = []; const p = [];
  if (req.query.status && req.query.status !== 'all') { where.push('b.status=?'); p.push(req.query.status); }
  if (req.query.from) { where.push('b.start_date >= ?'); p.push(coerce('from', { type: 'date' }, req.query.from)); }
  if (req.query.to) { where.push('b.start_date <= ?'); p.push(coerce('to', { type: 'date' }, req.query.to)); }
  if (req.query.search) { where.push('(b.batch_no LIKE ? OR c.name_en LIKE ? OR v.name LIKE ? OR b.seed_lot LIKE ?)'); const s = '%' + String(req.query.search).slice(0, 60) + '%'; p.push(s, s, s, s); }
  const w = where.length ? ' WHERE ' + where.join(' AND ') : '';
  const pageSize = Math.min(parseInt(req.query.pageSize, 10) || 10, 200), page = Math.max(parseInt(req.query.page, 10) || 1, 1);
  const total = await db.one('SELECT COUNT(*) AS n FROM batches b JOIN crops c ON c.id=b.crop_id LEFT JOIN varieties v ON v.id=b.variety_id' + w, p);
  const rows = await db.query(BATCH_SELECT + w + ' ORDER BY b.start_date DESC, b.id DESC LIMIT ' + pageSize + ' OFFSET ' + (page - 1) * pageSize, p);
  const st = await db.query('SELECT status, COUNT(*) AS n FROM batches b' + (req.query.from ? ' WHERE b.start_date BETWEEN ? AND ?' : '') + ' GROUP BY status', req.query.from ? [req.query.from, req.query.to || '2999-12-31'] : []);
  const stats = { total: 0 }; st.forEach(function (x) { stats[x.status] = x.n; stats.total += x.n; });
  const traced = await db.one('SELECT COUNT(*) AS n FROM batches WHERE seed_lot IS NOT NULL AND supplier_id IS NOT NULL AND production_order_id IS NOT NULL');
  const all = await db.one('SELECT COUNT(*) AS n FROM batches');
  stats.traceability = pct(traced.n, all.n);
  return { rows: rows, total: total.n, page: page, pageSize: pageSize, stats: stats };
});

r.post('/batches', requirePerm('production:write'), async function (req) {
  const b = req.body || {};
  const d = {
    production_order_id: coerce('production_order_id', { type: 'int' }, b.production_order_id),
    crop_id: coerce('crop_id', { type: 'int', required: true }, b.crop_id), variety_id: coerce('variety_id', { type: 'int' }, b.variety_id),
    greenhouse_id: coerce('greenhouse_id', { type: 'int', required: true }, b.greenhouse_id), zone_id: coerce('zone_id', { type: 'int' }, b.zone_id),
    seed_material_id: coerce('seed_material_id', { type: 'int' }, b.seed_material_id), seed_lot: coerce('seed_lot', { type: 'string', max: 60 }, b.seed_lot),
    supplier_id: coerce('supplier_id', { type: 'int' }, b.supplier_id), start_date: coerce('start_date', { type: 'date', required: true }, b.start_date),
    harvest_date: coerce('harvest_date', { type: 'date' }, b.harvest_date), quantity: coerce('quantity', { type: 'number', required: true, min: 0 }, b.quantity),
    unit: coerce('unit', { type: 'enum', values: ['trays', 'plants', 'kg', 'units'] }, b.unit || 'trays'), area_m2: coerce('area_m2', { type: 'number', min: 0 }, b.area_m2)
  };
  const ym = d.start_date.replace(/-/g, '').slice(0, 6);
  d.batch_no = await nextNo('batches', 'batch_no', 'BN-' + ym + '-');
  const cols = Object.keys(d);
  const ins = await db.query('INSERT INTO batches (' + cols.join(',') + ') VALUES (' + cols.map(function () { return '?'; }).join(',') + ')', cols.map(function (k) { return d[k]; }));
  await db.query('INSERT INTO batch_events (batch_id, stage, description, occurred_at) VALUES (?,?,?,?)', [ins.insertId, 'seeds', 'Batch registered' + (d.seed_lot ? ', seed lot ' + d.seed_lot : ''), d.start_date + ' 08:00:00']);
  await audit(req, 'create', 'batches', ins.insertId, d); require('../cps/engine').requestTargets(); require('../lib/chain').clearGrowingCache(); // the greenhouse's climate target follows the new batch
  return { id: ins.insertId, batch_no: d.batch_no };
});

r.post('/batches/:id/events', requirePerm('production:write'), async function (req) {
  const b = req.body || {};
  const stage = coerce('stage', { type: 'enum', required: true, values: ['seeds', 'inspection', 'cleaning', 'soaking', 'germination', 'media_prep', 'tray_filling', 'sowing', 'planting', 'nursery', 'growing', 'irrigation', 'fertilization', 'quality', 'hardening', 'harvest', 'dispatch', 'transplanting'] }, b.stage);
  const batch = await db.one('SELECT id, status FROM batches WHERE id=?', [req.params.id]);
  if (!batch) throw notFound();
  await db.query('INSERT INTO batch_events (batch_id, stage, description, employee_id, device_id, occurred_at) VALUES (?,?,?,?,?,?)', [batch.id, stage, coerce('description', { type: 'string' }, b.description), coerce('employee_id', { type: 'int' }, b.employee_id), coerce('device_id', { type: 'int' }, b.device_id), b.occurred_at ? coerce('occurred_at', { type: 'datetime' }, b.occurred_at) : db.now()]);
  return { ok: true };
});

r.post('/batches/:id/status', requirePerm('production:write'), async function (req) {
  const b = req.body || {};
  const status = coerce('status', { type: 'enum', values: ['in_progress', 'on_hold', 'completed'], required: true }, b.status);
  const batch = await db.one('SELECT * FROM batches WHERE id=?', [req.params.id]);
  if (!batch) throw notFound();
  const sets = { status: status };
  let climate = null;
  // Dispatch of an already completed batch re-posts status 'completed': it must not re-run the harvest gates or move
  // the harvest date, so the completion block only runs on the transition into 'completed'.
  const completing = status === 'completed' && batch.status !== 'completed';
  if (completing) {
    sets.harvest_date = b.harvest_date ? coerce('harvest_date', { type: 'date' }, b.harvest_date) : db.today();
    if (b.yield_kg !== undefined) sets.yield_kg = coerce('yield_kg', { type: 'number', min: 0 }, b.yield_kg);
    if (b.quality_grade) sets.quality_grade = coerce('quality_grade', { type: 'enum', values: ['A', 'B', 'C', 'Rejected'] }, b.quality_grade);
    const failed = await db.one("SELECT COUNT(*) AS n FROM quality_inspections WHERE batch_id=? AND result='failed'", [batch.id]);
    const openNcr = await db.one("SELECT COUNT(*) AS n FROM ncrs WHERE batch_id=? AND status='open'", [batch.id]);
    if (openNcr.n) throw conflict('Batch has open nonconformance reports - close them before completing');
    if (failed.n && !b.override_quality) throw conflict('Batch has failed inspections; set override_quality with a reason to approve');
    // CPS quality gate: a batch that grew outside its climate range needs a passed final inspection (or an override)
    climate = await chain.climateCompliance(db.query, batch.id, sets.harvest_date);
    if (climate && climate.status === 'at_risk' && !b.override_quality) {
      const fin = await db.one("SELECT COUNT(*) AS n FROM quality_inspections WHERE batch_id=? AND inspection_type='final' AND result='passed'", [batch.id]);
      if (!fin.n) throw conflict('Climate compliance was ' + climate.score + '% of growing hours (below ' + climate.thresholds.watch + '%): record a passed final inspection or set override_quality to harvest');
    }
    // Pest treatments: no harvest inside a pre-harvest interval (unless overridden with a reason); the harvest records
    // (Harvest page) stay the source of the yield - see routes/harvest.js
    {
      const hv = require('./harvest');
      sets._phi = await hv.requirePhi(batch.id, sets.harvest_date, b.phi_override_reason);
      await hv.completeYield(batch.id, sets, req.user.id, sets._phi && sets._phi.overridden);
    }
  }
  const phi = sets._phi; delete sets._phi;
  if (b.dispatch_destination) { sets.dispatch_destination = coerce('dispatch_destination', { type: 'string' }, b.dispatch_destination); sets.dispatched_at = db.now(); }
  const keys = Object.keys(sets);
  await db.query('UPDATE batches SET ' + keys.map(function (k) { return k + '=?'; }).join(', ') + ' WHERE id=?', keys.map(function (k) { return sets[k]; }).concat([batch.id]));
  if (completing) await db.query('INSERT INTO batch_events (batch_id, stage, description, occurred_at) VALUES (?,?,?,?)', [batch.id, 'harvest', 'Harvested' + (sets.yield_kg ? ' ' + sets.yield_kg + ' kg' : ''), db.now()]);
  if (climate && climate.score !== null) {
    await chain.storeClimate(db.query, batch.id, climate);
    await db.query('INSERT INTO batch_events (batch_id, stage, description, occurred_at) VALUES (?,?,?,?)', [batch.id, 'climate', 'CPS climate compliance ' + climate.score + '% (' + climate.status + '), ' + climate.alarms.total + ' alarms', db.now()]);
  }
  if (sets.dispatched_at) await db.query('INSERT INTO batch_events (batch_id, stage, description, occurred_at) VALUES (?,?,?,?)', [batch.id, 'dispatch', 'Dispatched to ' + sets.dispatch_destination, db.now()]);
  // Local AI: compare the stored yield predictions with the actual harvest (drift check for self-learning)
  if (completing) { await require('../lib/ai').resolveBatch(batch.id); await require('../lib/harvestModel').resolve(batch.id); }
  if (phi && phi.overridden) await audit(req, 'phi_override', 'batches', batch.id, { date: sets.harvest_date, treatments: phi.phi.map(function (t) { return t.treatment_no; }), reason: phi.overridden });
  await audit(req, 'status', 'batches', batch.id, sets); require('../cps/engine').requestTargets(); require('../lib/chain').clearGrowingCache(); 
  return { ok: true };
});

/** Full backward (inputs) and forward (outputs) trace for a batch. */
async function trace(batchId) {
  const b = await db.one(BATCH_SELECT + ' WHERE b.id=?', [batchId]);
  if (!b) throw notFound();
  const end = b.harvest_date || db.today();
  const [events, materials, tasks, inspections, irrigation, env, devices] = await Promise.all([
    db.query('SELECT be.*, e.name AS employee_name, d.code AS device_code FROM batch_events be LEFT JOIN employees e ON e.id=be.employee_id LEFT JOIN devices d ON d.id=be.device_id WHERE be.batch_id=? ORDER BY be.occurred_at, be.id', [batchId]),
    db.query('SELECT mt.*, m.code, m.name, m.unit FROM material_transactions mt JOIN materials m ON m.id=mt.material_id WHERE mt.batch_id=? OR (mt.production_order_id=? AND mt.production_order_id IS NOT NULL) ORDER BY mt.created_at', [batchId, b.production_order_id]),
    db.query('SELECT t.task_no, t.task_type, t.title, t.status, t.actual_start, t.actual_end, t.labor_hours, e.name AS employee_name FROM operation_tasks t LEFT JOIN employees e ON e.id=t.employee_id WHERE t.batch_id=? OR (t.production_order_id=? AND t.production_order_id IS NOT NULL) ORDER BY t.plan_start', [batchId, b.production_order_id]),
    db.query('SELECT qi.*, e.name AS inspector_name FROM quality_inspections qi LEFT JOIN employees e ON e.id=qi.inspector_id WHERE qi.batch_id=? ORDER BY qi.inspected_at', [batchId]),
    db.query("SELECT run_date, trigger_type, status, water_l, nutrient_a_l, nutrient_b_l, source FROM irrigation_runs WHERE greenhouse_id=? AND (zone_id=? OR ? IS NULL) AND run_date BETWEEN ? AND ? ORDER BY run_date", [b.greenhouse_id, b.zone_id, b.zone_id, b.start_date, end]),
    db.query("SELECT metric, ROUND(AVG(value),2) AS avg, ROUND(MIN(value),2) AS min, ROUND(MAX(value),2) AS max, MAX(unit) AS unit, COUNT(*) AS samples, GROUP_CONCAT(DISTINCT source) AS sources FROM sensor_readings WHERE greenhouse_id=? AND recorded_at BETWEEN ? AND ? AND quality='good' AND metric IN ('temperature','humidity','co2','light','soil_moisture') GROUP BY metric", [b.greenhouse_id, b.start_date + ' 00:00:00', end + ' 23:59:59']),
    db.query('SELECT code, name, subtype, protocol FROM devices WHERE greenhouse_id=? AND (zone_id=? OR zone_id IS NULL) ORDER BY device_type, code', [b.greenhouse_id, b.zone_id])
  ]);
  const climate = await chain.climateCompliance(db.query, b.id);
  const sales = await db.query("SELECT so.id, so.so_no, so.status, c.name AS customer_name, l.quantity, l.unit, l.amount FROM sales_order_lines l JOIN sales_orders so ON so.id=l.sales_order_id JOIN customers c ON c.id=so.customer_id WHERE l.batch_id=? AND so.status<>'cancelled' ORDER BY so.order_date", [b.id]);
  return { batch: b, climate: climate, sales: sales, events: events, materials: materials, tasks: tasks, inspections: inspections, irrigation: irrigation, environment: env, equipment: devices, forward: { harvest_date: b.harvest_date, yield_kg: b.yield_kg, dispatch_destination: b.dispatch_destination, dispatched_at: b.dispatched_at } };
}
r.get('/batches/:id/trace', requirePerm('production:read'), async function (req) { return trace(req.params.id); });

/** Backward search: which batches used a given seed lot / material lot / supplier. */
r.get('/trace/search', requirePerm('production:read'), async function (req) {
  const q = String(req.query.q || '').trim();
  if (!q) throw bad('q is required');
  const s = '%' + q.slice(0, 60) + '%';
  return { rows: await db.query(BATCH_SELECT + ' WHERE b.batch_no LIKE ? OR b.seed_lot LIKE ? OR s.name LIKE ? OR po.order_no LIKE ? OR b.id IN (SELECT batch_id FROM material_transactions WHERE lot_no LIKE ? AND batch_id IS NOT NULL) ORDER BY b.start_date DESC LIMIT 50', [s, s, s, s, s]) };
});

r.get('/batches/:id/qr', requirePerm('production:read'), async function (req, res) {
  const b = await db.one('SELECT b.batch_no, c.name_en, v.name AS variety, g.code AS gh, b.start_date, b.seed_lot FROM batches b JOIN crops c ON c.id=b.crop_id LEFT JOIN varieties v ON v.id=b.variety_id JOIN greenhouses g ON g.id=b.greenhouse_id WHERE b.id=?', [req.params.id]);
  if (!b) throw notFound();
  const payload = 'GHN-BATCH:' + b.batch_no + '|' + b.name_en + (b.variety ? '/' + b.variety : '') + '|' + b.gh + '|' + b.start_date + (b.seed_lot ? '|LOT:' + b.seed_lot : '');
  const svg = await QRCode.toString(payload, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' });
  res.writeHead(200, { 'Content-Type': 'image/svg+xml', 'Content-Disposition': (req.query.download ? 'attachment' : 'inline') + '; filename="' + b.batch_no + '.svg"' });
  res.end(svg);
});

// ---------------- Inventory ----------------
r.get('/inventory/stats', requirePerm('inventory:read'), async function () {
  const ms = monthStart();
  const totals = await db.one("SELECT COUNT(*) AS items, IFNULL(SUM(current_stock),0) AS stock, SUM(current_stock < min_stock) AS low, SUM(expiry_date IS NOT NULL AND expiry_date <= DATE_ADD(CURDATE(), INTERVAL 30 DAY) AND current_stock >= min_stock) AS expiring FROM materials WHERE status='active'");
  const flow = await db.one("SELECT IFNULL(SUM(CASE WHEN quantity>0 THEN quantity END),0) AS qin, IFNULL(-SUM(CASE WHEN quantity<0 THEN quantity END),0) AS qout FROM material_transactions WHERE created_at >= ?", [ms]);
  const byCat = await db.query("SELECT c.id, c.name, c.name_zh, COUNT(m.id) AS n FROM material_categories c LEFT JOIN materials m ON m.category_id=c.id AND m.status='active' GROUP BY c.id ORDER BY c.id");
  const alerts = await db.query("SELECT m.id, m.code, m.name, m.name_zh, m.unit, m.current_stock, m.min_stock, m.expiry_date, DATEDIFF(m.expiry_date, CURDATE()) AS days_left, CASE WHEN m.current_stock < m.min_stock THEN 'low_stock' ELSE 'expiring' END AS alert FROM materials m WHERE m.status='active' AND (m.current_stock < m.min_stock OR (m.expiry_date IS NOT NULL AND m.expiry_date <= DATE_ADD(CURDATE(), INTERVAL 30 DAY))) ORDER BY alert DESC, m.current_stock / NULLIF(m.min_stock,0)");
  const value = await db.one("SELECT IFNULL(SUM(current_stock*unit_cost),0) AS v FROM materials WHERE status='active'");
  return { items: totals.items, total_stock: Number(totals.stock), low_stock: Number(totals.low || 0), expiring: Number(totals.expiring || 0), in_this_month: Number(flow.qin), out_this_month: Number(flow.qout), stock_value: Number(value.v), by_category: byCat, alerts: alerts };
});

r.get('/inventory/transactions', requirePerm('inventory:read'), async function (req) {
  const where = []; const p = [];
  if (req.query.txn_type && req.query.txn_type !== 'all') { where.push('mt.txn_type=?'); p.push(req.query.txn_type); }
  if (req.query.material_id) { where.push('mt.material_id=?'); p.push(req.query.material_id); }
  const w = where.length ? ' WHERE ' + where.join(' AND ') : '';
  const limit = Math.min(parseInt(req.query.limit, 10) || 50, 500);
  return { rows: await db.query('SELECT mt.*, m.code, m.name, m.name_zh, m.unit, u.username, po.order_no, b.batch_no, s.name AS supplier_name FROM material_transactions mt JOIN materials m ON m.id=mt.material_id LEFT JOIN users u ON u.id=mt.user_id LEFT JOIN production_orders po ON po.id=mt.production_order_id LEFT JOIN batches b ON b.id=mt.batch_id LEFT JOIN suppliers s ON s.id=mt.supplier_id' + w + ' ORDER BY mt.created_at DESC, mt.id DESC LIMIT ' + limit, p) };
});

/** Receipt (+), issue/consumption (-), adjustment (+/-). Stock never goes negative. */
r.post('/inventory/transactions', requirePerm('inventory:write'), async function (req) {
  const b = req.body || {};
  const type = coerce('txn_type', { type: 'enum', required: true, values: ['receipt', 'issue', 'consumption', 'adjustment'] }, b.txn_type);
  let qty = coerce('quantity', { type: 'number', required: true }, b.quantity);
  if (type !== 'adjustment') { if (qty <= 0) throw bad('quantity must be positive'); if (type !== 'receipt') qty = -qty; }
  if (qty === 0) throw bad('quantity cannot be zero');
  const materialId = coerce('material_id', { type: 'int', required: true }, b.material_id);
  const poId = coerce('production_order_id', { type: 'int' }, b.production_order_id), batchId = coerce('batch_id', { type: 'int' }, b.batch_id);
  if ((type === 'issue' || type === 'consumption') && !poId && !batchId) throw bad('Issues and consumption must reference a production order or batch (traceability)');
  return db.transaction(async function (c) {
    const m = (await c.query('SELECT id, current_stock, unit_cost FROM materials WHERE id=? FOR UPDATE', [materialId]))[0];
    if (!m) throw notFound('Material not found');
    if (Number(m.current_stock) + qty < 0) throw conflict('Insufficient stock (available ' + Number(m.current_stock) + ')');
    const unitCost = b.unit_cost !== undefined && b.unit_cost !== '' ? coerce('unit_cost', { type: 'number', min: 0 }, b.unit_cost) : Number(m.unit_cost);
    const ins = await c.query('INSERT INTO material_transactions (material_id, txn_type, quantity, unit_cost, lot_no, production_order_id, batch_id, supplier_id, notes, user_id) VALUES (?,?,?,?,?,?,?,?,?,?)',
      [materialId, type, qty, unitCost, coerce('lot_no', { type: 'string', max: 60 }, b.lot_no), poId, batchId, coerce('supplier_id', { type: 'int' }, b.supplier_id), coerce('notes', { type: 'string' }, b.notes), req.user.id]);
    await c.query('UPDATE materials SET current_stock=current_stock+?' + (type === 'receipt' && b.unit_cost ? ', unit_cost=?' : '') + ' WHERE id=?', type === 'receipt' && b.unit_cost ? [qty, unitCost, materialId] : [qty, materialId]);
    await audit(req, type, 'materials', materialId, { quantity: qty, txn: ins.insertId });
    return { id: ins.insertId };
  });
});

// ---------------- Quality ----------------
r.get('/quality/stats', requirePerm('quality:read'), async function () {
  const ms = monthStart();
  const t = await db.one("SELECT COUNT(DISTINCT batch_id) AS batches, SUM(result='passed') AS passed, SUM(result='failed') AS failed, COUNT(*) AS n FROM quality_inspections WHERE inspected_at >= ? AND batch_id IS NOT NULL", [ms]);
  const ncr = await db.one("SELECT SUM(status='open') AS open FROM ncrs");
  const capa = await db.one("SELECT SUM(status='open') AS active, SUM(status='completed') AS completed, SUM(status='open' AND due_date < CURDATE()) AS overdue FROM capas");
  const byParam = await db.query('SELECT qr.parameter, ROUND(100*SUM(qr.passed)/COUNT(*),1) AS pass_rate, COUNT(*) AS n FROM quality_results qr JOIN quality_inspections qi ON qi.id=qr.inspection_id WHERE qi.inspected_at >= ? GROUP BY qr.parameter ORDER BY qr.parameter', [ms]);
  const trend = await db.query("SELECT b.batch_no, ROUND(100*SUM(qr.passed)/COUNT(*),1) AS score FROM quality_inspections qi JOIN batches b ON b.id=qi.batch_id JOIN quality_results qr ON qr.inspection_id=qi.id GROUP BY qi.batch_id ORDER BY MAX(qi.inspected_at) DESC LIMIT 7");
  const latest = await db.one('SELECT qi.*, b.batch_no, c.name_en AS crop_name, c.name_zh AS crop_name_zh, v.name AS variety_name, (SELECT COUNT(*) FROM quality_results WHERE inspection_id=qi.id) AS parameters FROM quality_inspections qi LEFT JOIN batches b ON b.id=qi.batch_id LEFT JOIN crops c ON c.id=b.crop_id LEFT JOIN varieties v ON v.id=b.variety_id ORDER BY qi.inspected_at DESC LIMIT 1');
  return { quality_rate: t.n ? pct(Number(t.passed), Number(t.passed) + Number(t.failed)) : null, inspected_batches: t.batches, passed: Number(t.passed || 0), failed: Number(t.failed || 0), open_ncr: Number(ncr.open || 0), capa_active: Number(capa.active || 0), capa_completed: Number(capa.completed || 0), capa_overdue: Number(capa.overdue || 0), by_parameter: byParam, trend: trend.reverse(), latest: latest };
});

r.get('/quality/inspections', requirePerm('quality:read'), async function (req) {
  const where = []; const p = [];
  if (req.query.result && req.query.result !== 'all') { where.push('qi.result=?'); p.push(req.query.result); }
  if (req.query.batch_id) { where.push('qi.batch_id=?'); p.push(req.query.batch_id); }
  const rows = await db.query('SELECT qi.*, b.batch_no, m.name AS material_name, e.name AS inspector_name FROM quality_inspections qi LEFT JOIN batches b ON b.id=qi.batch_id LEFT JOIN materials m ON m.id=qi.material_id LEFT JOIN employees e ON e.id=qi.inspector_id' + (where.length ? ' WHERE ' + where.join(' AND ') : '') + ' ORDER BY qi.inspected_at DESC LIMIT 200', p);
  return { rows: rows };
});
r.get('/quality/inspections/:id', requirePerm('quality:read'), async function (req) {
  const qi = await db.one('SELECT qi.*, b.batch_no FROM quality_inspections qi LEFT JOIN batches b ON b.id=qi.batch_id WHERE qi.id=?', [req.params.id]);
  if (!qi) throw notFound();
  qi.results = await db.query('SELECT * FROM quality_results WHERE inspection_id=?', [qi.id]);
  return qi;
});

/** Record an inspection; each result is judged against the crop's configured standard. Failure opens an NCR. */
r.post('/quality/inspections', requirePerm('quality:write'), async function (req) {
  const b = req.body || {};
  const type = coerce('inspection_type', { type: 'enum', required: true, values: ['incoming', 'germination', 'production', 'growth', 'final'] }, b.inspection_type);
  const batchId = coerce('batch_id', { type: 'int' }, b.batch_id), materialId = coerce('material_id', { type: 'int' }, b.material_id);
  if (!batchId && !materialId) throw bad('batch_id or material_id is required');
  if (!Array.isArray(b.results) || !b.results.length) throw bad('At least one parameter result is required');
  let cropId = null;
  if (batchId) { const bt = await db.one('SELECT crop_id FROM batches WHERE id=?', [batchId]); if (!bt) throw notFound('Batch not found'); cropId = bt.crop_id; }
  const standards = await db.query('SELECT * FROM quality_standards WHERE crop_id=? OR crop_id IS NULL', [cropId]);
  const results = b.results.map(function (x, i) {
    const param = coerce('results[' + i + '].parameter', { type: 'string', required: true, max: 60 }, x.parameter);
    const value = coerce('results[' + i + '].value', { type: 'number', required: true }, x.value);
    const std = standards.filter(function (s) { return s.parameter === param && s.crop_id === cropId; })[0] || standards.filter(function (s) { return s.parameter === param; })[0];
    const min = x.spec_min !== undefined && x.spec_min !== '' ? Number(x.spec_min) : (std ? std.spec_min : null);
    const max = x.spec_max !== undefined && x.spec_max !== '' ? Number(x.spec_max) : (std ? std.spec_max : null);
    if (min === null && max === null) throw bad('No specification for parameter "' + param + '" - configure a quality standard or provide spec_min/spec_max');
    const passed = (min === null || value >= Number(min)) && (max === null || value <= Number(max));
    return { parameter: param, value: value, unit: x.unit || (std && std.unit) || null, spec_min: min, spec_max: max, passed: passed ? 1 : 0 };
  });
  const result = results.every(function (x) { return x.passed; }) ? 'passed' : 'failed';
  return db.transaction(async function (c) {
    const no = await nextNo('quality_inspections', 'inspection_no', 'QI-' + db.today().slice(0, 4) + '-');
    const ins = await c.query('INSERT INTO quality_inspections (inspection_no, inspection_type, batch_id, material_id, inspector_id, inspected_at, result, notes) VALUES (?,?,?,?,?,?,?,?)', [no, type, batchId, materialId, coerce('inspector_id', { type: 'int' }, b.inspector_id), b.inspected_at ? coerce('inspected_at', { type: 'datetime' }, b.inspected_at) : db.now(), result, coerce('notes', { type: 'string' }, b.notes)]);
    for (const x of results) await c.query('INSERT INTO quality_results (inspection_id, parameter, value, unit, spec_min, spec_max, passed) VALUES (?,?,?,?,?,?,?)', [ins.insertId, x.parameter, x.value, x.unit, x.spec_min, x.spec_max, x.passed]);
    let ncrId = null;
    if (result === 'failed') {
      const ncrNo = await nextNo('ncrs', 'ncr_no', 'NCR-');
      const failedParams = results.filter(function (x) { return !x.passed; }).map(function (x) { return x.parameter + '=' + x.value; }).join(', ');
      const n = await c.query("INSERT INTO ncrs (ncr_no, batch_id, inspection_id, description, severity, status) VALUES (?,?,?,?,?, 'open')", [ncrNo, batchId, ins.insertId, 'Inspection ' + no + ' failed: ' + failedParams, 'major']);
      ncrId = n.insertId;
    }
    if (batchId) await c.query('INSERT INTO batch_events (batch_id, stage, description, employee_id, occurred_at) VALUES (?,?,?,?,?)', [batchId, 'quality', 'Inspection ' + no + ' ' + result, coerce('inspector_id', { type: 'int' }, b.inspector_id), db.now()]);
    await audit(req, 'create', 'quality_inspections', ins.insertId, { result: result });
    return { id: ins.insertId, inspection_no: no, result: result, ncr_id: ncrId };
  });
});

module.exports = { router: r, trace: trace };
