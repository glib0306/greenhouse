'use strict';
/**
 * Business intelligence (SRS 3.19, 9.1, 9.2): the executive dashboard, greenhouse performance and labour productivity.
 * Parts that belong to other modules (harvest forecast, pest risk, finance) are read through their own routes, so a
 * user without that permission gets the dashboard without that part.
 */
const { Router } = require('../lib/http');
const { requirePerm, can } = require('../lib/auth');
const internal = require('../lib/internal');
const analytics = require('./analytics');
const engine = require('../cps/engine');
const db = require('../db');

const r = new Router();
const r1 = function (x) { return x === null || x === undefined || !isFinite(x) ? null : Math.round(Number(x) * 10) / 10; };
const r2 = function (x) { return x === null || x === undefined || !isFinite(x) ? null : Math.round(Number(x) * 100) / 100; };
const ds = function (d) { return String(d).slice(0, 10); };
function addDays(d, n) { const t = new Date(d + 'T12:00:00'); t.setDate(t.getDate() + n); return db.formatDate(t).slice(0, 10); }
function monday(d) { const t = new Date(d + 'T12:00:00'); const w = (t.getDay() + 6) % 7; t.setDate(t.getDate() - w); return db.formatDate(t).slice(0, 10); }
const pctChange = function (a, b) { return a === null || b === null || !b ? null : r1(100 * (a - b) / b); };
const OPEN_ORDER = "('completed','cancelled')";

// ------------------------------------------------------------------ executive dashboard
/**
 * The executive dashboard composes several reports (about 0.5 s alone). Under load the same answer is shared:
 * cached 15 s per permission set and site scope (lib/cache.js; any write through the API invalidates it), so 25
 * concurrent users stay within the 2 s dashboard target (server/scripts/load-test.js).
 */
r.get('/dashboard/executive', requirePerm('production:read'), async function (req) {
  const perms = (req.user.permissions || []).slice().sort().join(',');
  const scope = req.scope ? Array.from(req.scope.ids).sort(function (a, b) { return a - b; }).join(',') : 'all';
  return require('../lib/cache').memo('bi:executive:' + perms + '|' + scope + '|' + db.today(), 15000, function () { return executive(req); });
});
async function executive(req) {
  const u = req.user; const today = db.today();
  const ms = today.slice(0, 8) + '01';
  // the same days of the previous month, for month-to-date comparisons
  const pm = new Date(ms + 'T12:00:00'); pm.setMonth(pm.getMonth() - 1); const pms = db.formatDate(pm).slice(0, 10);
  const dayOfMonth = Number(today.slice(8, 10)); const pmLast = new Date(pm.getFullYear(), pm.getMonth() + 1, 0).getDate();
  const pmTo = pms.slice(0, 8) + String(Math.min(dayOfMonth, pmLast)).padStart(2, '0');

  // organisation
  const farms = await db.query("SELECT f.id, f.code, f.name, f.name_zh, f.status, (SELECT COUNT(*) FROM sites s WHERE s.farm_id=f.id) AS sites, (SELECT COUNT(*) FROM greenhouses g JOIN sites s ON s.id=g.site_id WHERE s.farm_id=f.id) AS greenhouses, (SELECT IFNULL(SUM(g.area_m2),0) FROM greenhouses g JOIN sites s ON s.id=g.site_id WHERE s.farm_id=f.id) AS area_m2 FROM farms f WHERE f.status='active' ORDER BY f.id");
  const ghs = await db.query('SELECT id, code, name, name_zh, status, area_m2, site_id FROM greenhouses ORDER BY code');
  const cyc = await db.query("SELECT b.id, b.status, b.greenhouse_id, b.crop_id, c.name_en, c.name_zh, b.area_m2 FROM batches b JOIN crops c ON c.id=b.crop_id WHERE b.status NOT IN " + OPEN_ORDER);
  const byCrop = {}; cyc.forEach(function (b) { const k = b.crop_id; const x = byCrop[k] = byCrop[k] || { crop_id: k, name_en: b.name_en, name_zh: b.name_zh, cycles: 0, area_m2: 0 }; x.cycles++; x.area_m2 += Number(b.area_m2 || 0); });

  // climate now, and climate stress over the last 7 days
  const stress = await db.query('SELECT greenhouse_id, COUNT(*) AS days, SUM(IFNULL(h_hot,0)+IFNULL(h_cold,0)) AS t_h, SUM(IFNULL(h_rh95,0)) AS rh_h FROM climate_daily WHERE day >= ? AND day < ? GROUP BY greenhouse_id', [addDays(today, -7), today]);
  const env = engine.state.env || {};
  const val = function (g, m) { const e = env[g] && env[g][m]; return e && e.value !== undefined && e.value !== null ? r1(e.value) : null; };
  const climate = ghs.map(function (g) {
    const s = stress.filter(function (x) { return x.greenhouse_id === g.id; })[0];
    return { greenhouse_id: g.id, code: g.code, status: g.status, temperature: val(g.id, 'temperature'), humidity: val(g.id, 'humidity'), co2: val(g.id, 'co2'), light: val(g.id, 'light'),
      stress_h_day: s && Number(s.days) ? r1((Number(s.t_h) + Number(s.rh_h)) / Number(s.days)) : null };
  });

  // water and nutrients
  const ru = await db.query("SELECT usage_date AS d, resource, SUM(amount) AS amt FROM resource_usage WHERE usage_date >= ? AND resource IN ('water_l','nutrient_l','energy_kwh') GROUP BY usage_date, resource", [addDays(today, -13)]);
  const days14 = []; for (let i = 13; i >= 0; i--) days14.push(addDays(today, -i));
  const series = function (res, div) { return days14.map(function (d) { const x = ru.filter(function (y) { return ds(y.d) === d && y.resource === res; })[0]; return x ? r2(Number(x.amt) / div) : 0; }); };
  const mtd = async function (from, to) {
    const rows = await db.query("SELECT resource, SUM(amount) AS amt FROM resource_usage WHERE usage_date BETWEEN ? AND ? GROUP BY resource", [from, to]);
    const o = {}; rows.forEach(function (x) { o[x.resource] = Number(x.amt); }); return o;
  };
  const now = await mtd(ms, today), prev = await mtd(pms, pmTo);
  const fert = await db.one('SELECT IFNULL(SUM(cost),0) AS cost, IFNULL(SUM(stock_a_l+stock_b_l),0) AS stock_l FROM fert_runs WHERE started_at >= ?', [ms + ' 00:00:00']);
  const water = { days: days14, water_m3: series('water_l', 1000), nutrient_l: series('nutrient_l', 1),
    month: { water_m3: r1((now.water_l || 0) / 1000), nutrient_l: r1(now.nutrient_l || 0), water_change_pct: pctChange(now.water_l || 0, prev.water_l || null), nutrient_change_pct: pctChange(now.nutrient_l || 0, prev.nutrient_l || null), fertigation_cost: r2(Number(fert.cost)), stock_solution_l: r1(Number(fert.stock_l)) } };

  // production status
  const orders = await db.query('SELECT status, COUNT(*) AS n, SUM(quantity) AS qty, SUM(completed_qty) AS done FROM production_orders GROUP BY status');
  const late = await db.one("SELECT COUNT(*) AS n FROM production_orders WHERE status NOT IN " + OPEN_ORDER + " AND plan_end < ?", [today]);
  const hv = async function (from, to) { return Number((await db.one('SELECT IFNULL(SUM(quantity_kg),0) AS kg FROM harvest_records WHERE harvested_on BETWEEN ? AND ?', [from, to])).kg); };
  const kgNow = await hv(ms, today), kgPrev = await hv(pms, pmTo);
  const q = await db.one("SELECT SUM(result='passed') AS p, COUNT(*) AS n FROM quality_inspections WHERE result IN ('passed','failed') AND inspected_at >= ?", [addDays(today, -30) + ' 00:00:00']);
  const tasks = await db.one("SELECT SUM(status='completed' AND DATE(actual_end)=?) AS done_today, SUM(status NOT IN ('completed','cancelled') AND plan_start < ?) AS overdue, SUM(status NOT IN ('completed','cancelled') AND DATE(plan_start)=?) AS due_today FROM operation_tasks", [today, today + ' 00:00:00', today]);
  const production = { orders: orders.map(function (o) { return { status: o.status, n: Number(o.n), quantity: Number(o.qty || 0), completed: Number(o.done || 0) }; }), late_orders: Number(late.n),
    harvest_kg_month: r1(kgNow), harvest_kg_prev: r1(kgPrev), harvest_change_pct: pctChange(kgNow, kgPrev || null), quality_rate_30d: Number(q.n) ? r1(100 * Number(q.p) / Number(q.n)) : null,
    tasks: { done_today: Number(tasks.done_today || 0), due_today: Number(tasks.due_today || 0), overdue: Number(tasks.overdue || 0) } };

  // harvest forecast (yield model)
  let forecast = null;
  const hf = await internal.get(u, '/harvest/forecast');
  if (hf && hf.rows) {
    const horizon = addDays(today, 42); const weeks = {};
    const up = hf.rows.filter(function (x) { return x.predicted_date && x.predicted_date <= horizon; }).map(function (x) {
      const remaining = Math.max(0, Number(x.predicted_kg || 0) - Number(x.harvested_kg || 0));
      const d = x.predicted_date < today ? today : x.predicted_date; const w = monday(d); weeks[w] = (weeks[w] || 0) + remaining;
      return { batch_id: x.batch_id, batch_no: x.batch_no, crop_name: x.crop_name, crop_name_zh: x.crop_name_zh, greenhouse_code: x.greenhouse_code, predicted_date: x.predicted_date, overdue: x.predicted_date < today, remaining_kg: Math.round(remaining), days_range: x.days_range };
    }).sort(function (a, b) { return a.predicted_date < b.predicted_date ? -1 : 1; });
    const wk = []; for (let i = 0; i < 6; i++) { const w = addDays(monday(today), 7 * i); wk.push({ week: w, kg: Math.round(weeks[w] || 0) }); }
    forecast = { weeks: wk, batches: up.slice(0, 6), total_kg: Math.round(wk.reduce(function (s, x) { return s + x.kg; }, 0)), growing: hf.rows.length, model: hf.model ? { version: hf.model.version, trained_on: hf.model.trained_on } : null, accuracy: hf.accuracy ? { n: hf.accuracy.n, mae_days: hf.accuracy.mae_days, mae_kg_m2: hf.accuracy.mae_kg_m2 } : null };
  }

  // AI crop health
  let health = null;
  const risk = await internal.get(u, '/ai/pest-risk');
  if (risk && risk.greenhouses) {
    const evs = await db.query("SELECT category, severity, message_en, message_zh, created_at FROM events WHERE category='ai' AND severity IN ('warning','critical') AND created_at >= ? ORDER BY id DESC LIMIT 5", [addDays(today, -7) + ' 00:00:00']);
    const nEv = await db.one("SELECT COUNT(*) AS n FROM events WHERE category='ai' AND severity IN ('warning','critical') AND created_at >= ?", [addDays(today, -7) + ' 00:00:00']);
    health = { greenhouses: risk.greenhouses.map(function (g) { const top = (g.pests || []).slice().sort(function (a, b) { return b.risk - a.risk; })[0]; return { greenhouse_id: g.id, code: g.code, max_risk: g.max_risk, top: top ? { code: top.code, en: top.en, zh: top.zh, risk: top.risk, level: top.level } : null }; }),
      high: risk.greenhouses.reduce(function (s, g) { return s + (g.pests || []).filter(function (p) { return p.level === 'high' || p.level === 'very_high'; }).length; }, 0),
      alerts_7d: Number(nEv.n), recent: evs };
  }

  // equipment
  const dev = await db.query('SELECT status, COUNT(*) AS n FROM devices GROUP BY status');
  const wo = await db.one("SELECT SUM(status NOT IN ('completed','cancelled')) AS open, SUM(status NOT IN ('completed','cancelled') AND scheduled_date < ?) AS overdue, SUM(status='in_progress') AS in_progress FROM maintenance_orders", [today]);
  const al = await db.query("SELECT level, COUNT(*) AS n FROM alarms WHERE status IN ('active','acknowledged') GROUP BY level");
  const equipment = { devices: dev.map(function (x) { return { status: x.status, n: Number(x.n) }; }), work_orders: { open: Number(wo.open || 0), overdue: Number(wo.overdue || 0), in_progress: Number(wo.in_progress || 0) }, alarms: al.map(function (x) { return { level: x.level, n: Number(x.n) }; }) };

  // energy (metered end use and the site balance)
  let energy = null;
  if (can(u, 'climate:read')) {
    const e = await db.one('SELECT IFNULL(SUM(load_kwh),0) AS load_kwh, IFNULL(SUM(pv_kwh),0) AS pv, IFNULL(SUM(import_kwh),0) AS imp, IFNULL(SUM(cost),0) AS cost, MAX(peak_import_kw) AS peak FROM energy_site_hourly WHERE hour_start >= ?', [ms + ' 00:00:00']);
    const ep = await db.one('SELECT IFNULL(SUM(load_kwh),0) AS load_kwh, IFNULL(SUM(cost),0) AS cost FROM energy_site_hourly WHERE hour_start >= ? AND hour_start < ?', [pms + ' 00:00:00', addDays(pmTo, 1) + ' 00:00:00']);
    const t = await db.one('SELECT IFNULL(SUM(kwh),0) AS kwh FROM energy_use_hourly WHERE hour_start >= ?', [today + ' 00:00:00']);
    energy = { today_kwh: r1(Number(t.kwh)), month_kwh: r1(Number(e.load_kwh)), month_cost: r2(Number(e.cost)), solar_pct: Number(e.load_kwh) ? r1(100 * Number(e.pv) / Number(e.load_kwh)) : null, peak_kw: r1(e.peak), kwh_change_pct: pctChange(Number(e.load_kwh), Number(ep.load_kwh) || null), cost_change_pct: pctChange(Number(e.cost), Number(ep.cost) || null), daily_kwh: series('energy_kwh', 1) };
  }

  // financial performance
  let finance = null;
  const fs = await internal.get(u, '/finance/summary?from=' + ms + '&to=' + today);
  if (fs && fs.pl) finance = { from: ms, to: today, revenue: fs.pl.revenue, cost_of_sales: fs.pl.cost_of_sales ? fs.pl.cost_of_sales.total : null, gross_profit: fs.pl.gross_profit, gross_margin_pct: fs.pl.gross_margin_pct, net_profit: fs.pl.net_profit, trend: fs.trend || [], ar: fs.ar_aging || null };

  return {
    as_of: db.now(), month_from: ms,
    totals: { farms: farms.length, sites: farms.reduce(function (s, f) { return s + Number(f.sites); }, 0), greenhouses: ghs.length, area_m2: r1(ghs.reduce(function (s, g) { return s + Number(g.area_m2 || 0); }, 0)), active_cycles: cyc.length, crops_growing: Object.keys(byCrop).length, planted_m2: r1(cyc.reduce(function (s, b) { return s + Number(b.area_m2 || 0); }, 0)) },
    farms: farms.map(function (f) { return { id: f.id, code: f.code, name: f.name, name_zh: f.name_zh, sites: Number(f.sites), greenhouses: Number(f.greenhouses), area_m2: r1(Number(f.area_m2)) }; }),
    cycles_by_crop: Object.keys(byCrop).map(function (k) { const x = byCrop[k]; x.area_m2 = r1(x.area_m2); return x; }).sort(function (a, b) { return b.cycles - a.cycles; }),
    climate: climate, water: water, production: production, forecast: forecast, health: health, equipment: equipment, energy: energy, finance: finance
  };
}

// ------------------------------------------------------------------ greenhouse performance
r.get('/analytics/greenhouses', requirePerm('analytics:read'), async function (req) {
  const p = analytics.period(req.query);
  const ghs = await db.query('SELECT id, code, name, name_zh, area_m2 FROM greenhouses ORDER BY code');
  const map = function (rows) { const o = {}; rows.forEach(function (x) { o[x.gid] = x; }); return o; };
  const hv = map(await db.query("SELECT b.greenhouse_id AS gid, SUM(h.quantity_kg) AS kg, SUM(CASE WHEN h.grade='A' THEN h.quantity_kg ELSE 0 END) AS a_kg, SUM(IFNULL(h.labour_hours,0)) AS h_hours FROM harvest_records h JOIN batches b ON b.id=h.batch_id WHERE h.harvested_on BETWEEN ? AND ? GROUP BY b.greenhouse_id", [p.from, p.to]));
  const hvPrev = map(await db.query('SELECT b.greenhouse_id AS gid, SUM(h.quantity_kg) AS kg FROM harvest_records h JOIN batches b ON b.id=h.batch_id WHERE h.harvested_on BETWEEN ? AND ? GROUP BY b.greenhouse_id', [p.prevFrom, p.prevTo]));
  const ru = await db.query('SELECT greenhouse_id AS gid, resource, SUM(amount) AS amt, GROUP_CONCAT(DISTINCT source) AS src FROM resource_usage WHERE usage_date BETWEEN ? AND ? GROUP BY greenhouse_id, resource', [p.from, p.to]);
  const cl = map(await db.query('SELECT greenhouse_id AS gid, COUNT(*) AS days, AVG(t_mean) AS t_mean, AVG(rh_mean) AS rh_mean, AVG(dli) AS dli, SUM(IFNULL(h_hot,0)+IFNULL(h_cold,0)) AS t_h, SUM(IFNULL(h_rh95,0)) AS rh_h FROM climate_daily WHERE day BETWEEN ? AND ? GROUP BY greenhouse_id', [p.from, p.to]));
  const al = map(await db.query('SELECT greenhouse_id AS gid, COUNT(*) AS n FROM alarms WHERE raised_at BETWEEN ? AND ? GROUP BY greenhouse_id', [p.from + ' 00:00:00', p.to + ' 23:59:59']));
  const sc = map(await db.query('SELECT greenhouse_id AS gid, COUNT(*) AS n, AVG(severity) AS sev FROM scouting_records WHERE observed_on BETWEEN ? AND ? AND pest_code IS NOT NULL AND severity > 0 GROUP BY greenhouse_id', [p.from, p.to]));
  const lab = map(await db.query("SELECT greenhouse_id AS gid, SUM(labor_hours) AS h, COUNT(*) AS n FROM operation_tasks WHERE status='completed' AND IFNULL(actual_end, plan_end) BETWEEN ? AND ? GROUP BY greenhouse_id", [p.from + ' 00:00:00', p.to + ' 23:59:59']));
  const act = map(await db.query("SELECT greenhouse_id AS gid, COUNT(*) AS n, SUM(IFNULL(area_m2,0)) AS area FROM batches WHERE status NOT IN " + OPEN_ORDER + " GROUP BY greenhouse_id"));
  const fin = await internal.get(req.user, '/finance/greenhouse-profit?from=' + p.from + '&to=' + p.to);
  const finMap = {}; if (fin && fin.rows) fin.rows.forEach(function (x) { finMap[x.id] = x; });
  const rows = ghs.map(function (g) {
    const a = Number(g.area_m2 || 0); const res = {}; ru.filter(function (x) { return x.gid === g.id; }).forEach(function (x) { res[x.resource] = Number(x.amt); });
    const h = hv[g.id] || {}; const kg = Number(h.kg || 0); const c = cl[g.id]; const l = lab[g.id]; const hours = Number(l ? l.h : 0) + Number(h.h_hours || 0); const f = finMap[g.id];
    const prevKg = hvPrev[g.id] ? Number(hvPrev[g.id].kg) : 0;
    return { greenhouse_id: g.id, code: g.code, name: g.name, name_zh: g.name_zh, area_m2: a, active_batches: act[g.id] ? Number(act[g.id].n) : 0, planted_pct: act[g.id] && a ? r1(Math.min(100, 100 * Number(act[g.id].area) / a)) : 0,
      harvest_kg: r1(kg), harvest_change_pct: pctChange(kg, prevKg || null), kg_m2: a ? r2(kg / a) : null, grade_a_pct: kg ? r1(100 * Number(h.a_kg) / kg) : null,
      water_l_m2: a && res.water_l !== undefined ? r1(res.water_l / a) : null, water_l_kg: kg && res.water_l !== undefined ? r1(res.water_l / kg) : null, nutrient_l_m2: a && res.nutrient_l !== undefined ? r2(res.nutrient_l / a) : null,
      kwh_m2: a && res.energy_kwh !== undefined ? r2(res.energy_kwh / a) : null, kwh_kg: kg && res.energy_kwh !== undefined ? r2(res.energy_kwh / kg) : null,
      t_mean: c ? r1(c.t_mean) : null, dli: c ? r1(c.dli) : null, stress_h_day: c && Number(c.days) ? r1((Number(c.t_h) + Number(c.rh_h)) / Number(c.days)) : null,
      alarms: al[g.id] ? Number(al[g.id].n) : 0, pest_findings: sc[g.id] ? Number(sc[g.id].n) : 0, pest_severity: sc[g.id] ? r1(sc[g.id].sev) : null,
      labour_h: r1(hours), kg_per_labour_h: hours ? r1(kg / hours) : null,
      revenue: f ? f.revenue : null, profit: f ? f.profit : null, margin_pct: f ? f.margin_pct : null, cost_per_kg: f ? f.cost_per_kg : null, profit_per_m2: f ? f.profit_per_m2 : null };
  });
  // best value of each measure (higher or lower is better)
  const best = {}; [['kg_m2', 1], ['grade_a_pct', 1], ['water_l_kg', -1], ['kwh_kg', -1], ['stress_h_day', -1], ['kg_per_labour_h', 1], ['profit_per_m2', 1], ['cost_per_kg', -1]].forEach(function (m) {
    const v = rows.filter(function (x) { return x[m[0]] !== null && (m[0] !== 'kg_m2' || x.kg_m2 > 0); }); if (v.length > 1 && v.some(function (x) { return x[m[0]] !== v[0][m[0]]; })) best[m[0]] = v.reduce(function (a, x) { return m[1] * x[m[0]] > m[1] * a[m[0]] ? x : a; }).code;
  });
  // a simple score: each measure ranked across greenhouses, averaged (1 = best everywhere)
  const measures = Object.keys(best);
  rows.forEach(function (x) {
    const ranks = measures.map(function (k) { const dir = ['water_l_kg', 'kwh_kg', 'stress_h_day', 'cost_per_kg'].indexOf(k) >= 0 ? -1 : 1; const v = rows.filter(function (y) { return y[k] !== null; }); if (x[k] === null || v.length < 2) return null; const better = v.filter(function (y) { return dir * y[k] > dir * x[k]; }).length; return 1 - better / (v.length - 1); }).filter(function (z) { return z !== null; });
    x.score = ranks.length ? Math.round(100 * ranks.reduce(function (s, z) { return s + z; }, 0) / ranks.length) : null;
  });
  return { period: p, rows: rows, best: best, finance: !!fin,
    note: 'Harvest from harvest records; water, nutrient and energy from the metered resource use; climate stress = hours too hot, too cold or at 95 % RH and above per day; labour = completed task hours plus harvest hours. Score = average rank over the measures shown (100 = best in every one).' };
});

// ------------------------------------------------------------------ labour productivity
r.get('/analytics/labor', requirePerm('analytics:read'), async function (req) {
  const p = analytics.period(req.query); const FT = [p.from + ' 00:00:00', p.to + ' 23:59:59'];
  const emps = await db.query("SELECT e.id, e.code, e.name, e.job_title, e.hourly_rate, d.name AS department, d.name_zh AS department_zh FROM employees e LEFT JOIN departments d ON d.id=e.department_id WHERE e.status='active' ORDER BY e.code");
  const map = function (rows) { const o = {}; rows.forEach(function (x) { o[x.eid] = x; }); return o; };
  const att = map(await db.query("SELECT employee_id AS eid, SUM(IFNULL(hours,0)) AS h, SUM(IFNULL(overtime_hours,0)) AS ot, SUM(status='present') AS days FROM attendance WHERE work_date BETWEEN ? AND ? GROUP BY employee_id", [p.from, p.to]));
  const tk = map(await db.query("SELECT employee_id AS eid, COUNT(*) AS n, SUM(IFNULL(labor_hours,0)) AS h, SUM(actual_end IS NOT NULL AND plan_end IS NOT NULL AND actual_end <= plan_end) AS on_time FROM operation_tasks WHERE status='completed' AND IFNULL(actual_end, plan_end) BETWEEN ? AND ? GROUP BY employee_id", FT));
  // a harvest record holds the crew's person-hours: the recording employee worked their share of them; kg per hour is the crew's rate
  const hv = map(await db.query('SELECT employee_id AS eid, SUM(quantity_kg) AS kg, SUM(IFNULL(labour_hours,0) / GREATEST(IFNULL(crew_size,1),1)) AS h, SUM(IFNULL(labour_hours,0)) AS crew_h, COUNT(*) AS n FROM harvest_records WHERE harvested_on BETWEEN ? AND ? AND employee_id IS NOT NULL GROUP BY employee_id', [p.from, p.to]));
  const rows = emps.map(function (e) {
    const a = att[e.id] || {}; const t = tk[e.id] || {}; const h = hv[e.id] || {};
    const attH = Number(a.h || 0), taskH = Number(t.h || 0), harvH = Number(h.h || 0), kg = Number(h.kg || 0); const work = taskH + harvH;
    return { employee_id: e.id, code: e.code, name: e.name, job_title: e.job_title, department: e.department, department_zh: e.department_zh,
      days: Number(a.days || 0), attendance_h: r1(attH), overtime_h: r1(Number(a.ot || 0)), tasks: Number(t.n || 0), task_h: r1(taskH), on_time_pct: Number(t.n) ? r1(100 * Number(t.on_time) / Number(t.n)) : null,
      harvest_kg: r1(kg), harvest_h: r1(harvH), kg_per_h: Number(h.crew_h) ? r1(kg / Number(h.crew_h)) : null, utilisation_pct: attH ? r1(Math.min(100, 100 * work / attH)) : null, cost: r2(attH * Number(e.hourly_rate || 0)) };
  }).filter(function (x) { return x.attendance_h || x.task_h || x.harvest_kg; });
  const byType = (await db.query("SELECT task_type, COUNT(*) AS n, SUM(IFNULL(labor_hours,0)) AS h, AVG(TIMESTAMPDIFF(MINUTE, plan_end, actual_end)) AS late_min FROM operation_tasks WHERE status='completed' AND IFNULL(actual_end, plan_end) BETWEEN ? AND ? GROUP BY task_type ORDER BY h DESC", FT)).map(function (x) { return { task_type: x.task_type, tasks: Number(x.n), hours: r1(x.h), h_per_task: Number(x.n) ? r2(Number(x.h) / Number(x.n)) : null, avg_late_min: x.late_min === null ? null : Math.round(Number(x.late_min)) }; });
  // weekly hours and harvest kg per labour hour
  const wk = {};
  (await db.query('SELECT work_date AS d, SUM(IFNULL(hours,0)) AS h FROM attendance WHERE work_date BETWEEN ? AND ? GROUP BY work_date', [p.from, p.to])).forEach(function (x) { const w = monday(ds(x.d)); (wk[w] = wk[w] || { att: 0, task: 0, kg: 0, hh: 0 }).att += Number(x.h); });
  (await db.query("SELECT DATE(IFNULL(actual_end, plan_end)) AS d, SUM(IFNULL(labor_hours,0)) AS h FROM operation_tasks WHERE status='completed' AND IFNULL(actual_end, plan_end) BETWEEN ? AND ? GROUP BY DATE(IFNULL(actual_end, plan_end))", FT)).forEach(function (x) { const w = monday(ds(x.d)); (wk[w] = wk[w] || { att: 0, task: 0, kg: 0, hh: 0 }).task += Number(x.h); });
  (await db.query('SELECT harvested_on AS d, SUM(quantity_kg) AS kg, SUM(IFNULL(labour_hours,0)) AS h FROM harvest_records WHERE harvested_on BETWEEN ? AND ? GROUP BY harvested_on', [p.from, p.to])).forEach(function (x) { const w = monday(ds(x.d)); const o = wk[w] = wk[w] || { att: 0, task: 0, kg: 0, hh: 0 }; o.kg += Number(x.kg); o.hh += Number(x.h); });
  const weeks = Object.keys(wk).sort().map(function (w) { const o = wk[w]; return { week: w, attendance_h: r1(o.att), task_h: r1(o.task), harvest_h: r1(o.hh), harvest_kg: r1(o.kg), kg_per_h: o.hh ? r1(o.kg / o.hh) : null }; });
  const tot = rows.reduce(function (s, x) { s.att += x.attendance_h; s.task += x.task_h; s.hh += x.harvest_h; s.kg += x.harvest_kg; s.cost += x.cost; s.ot += x.overtime_h; return s; }, { att: 0, task: 0, hh: 0, kg: 0, cost: 0, ot: 0 });
  const all = await db.one('SELECT IFNULL(SUM(quantity_kg),0) AS kg, IFNULL(SUM(labour_hours),0) AS h FROM harvest_records WHERE harvested_on BETWEEN ? AND ?', [p.from, p.to]); const allKg = Number(all.kg), crewH = Number(all.h);
  return { period: p, rows: rows, by_type: byType, weeks: weeks,
    kpis: { employees: rows.length, attendance_h: r1(tot.att), overtime_pct: tot.att ? r1(100 * tot.ot / tot.att) : null, task_h: r1(tot.task), harvest_h: r1(crewH), utilisation_pct: tot.att ? r1(Math.min(100, 100 * (tot.task + crewH) / tot.att)) : null,
      harvest_kg: r1(allKg), kg_per_attendance_h: tot.att ? r2(allKg / tot.att) : null, labour_cost: r2(tot.cost), labour_cost_per_kg: allKg ? r2(tot.cost / allKg) : null },
    note: 'Attendance hours from the time clock; task hours from completed crop-work and operation tasks; harvest kg from harvest records credited to the recording employee, with their share of the crew hours (kg/h is the crew rate per person-hour). Utilisation = booked work hours (tasks and harvest crew hours) / attendance hours. Labour cost = attendance hours × hourly rate (overtime premiums are in payroll).' };
});

module.exports = { router: r };
