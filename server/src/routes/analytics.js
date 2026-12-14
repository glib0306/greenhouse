'use strict';
const path = require('path');
const { execFile } = require('child_process');
const { Router, bad } = require('../lib/http');
const { requirePerm } = require('../lib/auth');
const { coerce } = require('../lib/resource');
const config = require('../config');
const engine = require('../cps/engine');
const db = require('../db');

const r = new Router();
const round = function (x, n) { const p = Math.pow(10, n || 1); return Math.round(Number(x) * p) / p; };

function period(q) {
  const days = Math.min(Math.max(parseInt(q.days, 10) || 30, 1), 366);
  const to = q.to ? coerce('to', { type: 'date' }, q.to) : db.today();
  const from = q.from ? coerce('from', { type: 'date' }, q.from) : db.formatDate(new Date(new Date(to + 'T00:00:00').getTime() - (days - 1) * 86400000)).slice(0, 10);
  const span = Math.round((new Date(to) - new Date(from)) / 86400000) + 1;
  const prevTo = db.formatDate(new Date(new Date(from + 'T00:00:00').getTime() - 86400000)).slice(0, 10);
  const prevFrom = db.formatDate(new Date(new Date(from + 'T00:00:00').getTime() - span * 86400000)).slice(0, 10);
  return { from: from, to: to, prevFrom: prevFrom, prevTo: prevTo, days: span };
}

async function settingsMap() {
  const rows = await db.query("SELECT skey, svalue FROM settings WHERE skey LIKE 'cost.%' OR skey LIKE 'budget.%' OR skey LIKE 'carbon.%'");
  const m = {}; rows.forEach(function (x) { m[x.skey] = Number(x.svalue); }); return m;
}

async function kpis(from, to) {
  const prod = await db.one("SELECT IFNULL(SUM(yield_kg),0) AS kg, IFNULL(SUM(area_m2),0) AS area, COUNT(*) AS n, IFNULL(SUM(CASE WHEN unit='trays' THEN quantity END),0) AS trays FROM batches WHERE status='completed' AND harvest_date BETWEEN ? AND ?", [from, to]);
  const q = await db.one("SELECT SUM(result='passed') AS p, SUM(result IN ('passed','failed')) AS n FROM quality_inspections WHERE DATE(inspected_at) BETWEEN ? AND ?", [from, to]);
  const res = await db.query('SELECT resource, SUM(amount) AS amt, GROUP_CONCAT(DISTINCT source) AS sources FROM resource_usage WHERE usage_date BETWEEN ? AND ? GROUP BY resource', [from, to]);
  const rm = {}; res.forEach(function (x) { rm[x.resource] = { amount: Number(x.amt), sources: x.sources }; });
  return { production_kg: Number(prod.kg), batches: prod.n, trays: Number(prod.trays), yield_per_m2: Number(prod.area) ? round(Number(prod.kg) / Number(prod.area), 2) : null, quality_rate: Number(q.n) ? round(100 * Number(q.p) / Number(q.n), 1) : null, resources: rm };
}

/** Cost per batch: materials + labor + prorated energy/water/heating (by area share of greenhouse). ids: cost these batches instead of a period. */
async function batchCosts(from, to, ids) {
  const s = await settingsMap();
  const batches = await db.query("SELECT b.id, b.batch_no, b.greenhouse_id, b.start_date, IFNULL(b.harvest_date, CURDATE()) AS end_date, b.quantity, b.unit, b.yield_kg, b.area_m2, b.production_order_id, g.area_m2 AS gh_area, c.name_en AS crop_name FROM batches b JOIN greenhouses g ON g.id=b.greenhouse_id JOIN crops c ON c.id=b.crop_id WHERE " + (ids ? "b.id IN (?)" : "b.start_date <= ? AND IFNULL(b.harvest_date, CURDATE()) >= ?") + " ORDER BY b.start_date", ids ? [ids] : [to, from]);
  const out = [];
  for (const b of batches) {
    const mat = await db.one('SELECT IFNULL(-SUM(mt.quantity * IFNULL(mt.unit_cost, m.unit_cost)),0) AS c FROM material_transactions mt JOIN materials m ON m.id=mt.material_id WHERE mt.quantity < 0 AND (mt.batch_id=? OR (mt.production_order_id=? AND mt.batch_id IS NULL))', [b.id, b.production_order_id]);
    const lab = await db.one('SELECT IFNULL(SUM(t.labor_hours * IFNULL(e.hourly_rate,0)),0) AS c, IFNULL(SUM(t.labor_hours),0) AS h FROM operation_tasks t LEFT JOIN employees e ON e.id=t.employee_id WHERE t.status=\'completed\' AND (t.batch_id=? OR (t.production_order_id=? AND t.batch_id IS NULL))', [b.id, b.production_order_id]);
    const share = b.area_m2 && b.gh_area ? Math.min(1, Number(b.area_m2) / Number(b.gh_area)) : 0;
    const ru = await db.query('SELECT resource, SUM(amount) AS amt FROM resource_usage WHERE greenhouse_id=? AND usage_date BETWEEN ? AND ? GROUP BY resource', [b.greenhouse_id, b.start_date, b.end_date]);
    const u = {}; ru.forEach(function (x) { u[x.resource] = Number(x.amt) * share; });
    const elec = ((u.energy_kwh || 0) - (u.heating_kwh || 0)) * (s['cost.electricity_per_kwh'] || 0);
    const heat = (u.heating_kwh || 0) * (s['cost.heating_per_kwh'] || s['cost.electricity_per_kwh'] || 0);
    const water = (u.water_l || 0) / 1000 * (s['cost.water_per_m3'] || 0);
    const total = Number(mat.c) + Number(lab.c) + elec + heat + water;
    out.push({ id: b.id, batch_no: b.batch_no, crop: b.crop_name, quantity: Number(b.quantity), unit: b.unit, yield_kg: b.yield_kg === null ? null : Number(b.yield_kg), area_m2: b.area_m2 === null ? null : Number(b.area_m2), materials: round(mat.c, 2), labor: round(lab.c, 2), labor_hours: round(lab.h, 2), electricity: round(elec, 2), heating: round(heat, 2), water: round(water, 2), total: round(total, 2), per_unit: b.quantity ? round(total / Number(b.quantity), 3) : null, per_kg: b.yield_kg ? round(total / Number(b.yield_kg), 3) : null, per_hectare: b.area_m2 ? round(total / (Number(b.area_m2) / 10000), 0) : null, energy_prorated: share > 0 });
  }
  return out;
}

r.get('/analytics/overview', requirePerm('analytics:read'), async function (req) {
  const p = period(req.query);
  const cur = await kpis(p.from, p.to), prev = await kpis(p.prevFrom, p.prevTo);
  const costs = await batchCosts(p.from, p.to);
  const harvested = costs.filter(function (c) { return c.yield_kg; });
  const costKg = harvested.length ? round(harvested.reduce(function (a, c) { return a + c.total; }, 0) / harvested.reduce(function (a, c) { return a + c.yield_kg; }, 0), 2) : null;
  const trend = await db.query("SELECT harvest_date AS d, SUM(yield_kg) AS kg, SUM(yield_kg)/NULLIF(SUM(area_m2),0) AS ypa FROM batches WHERE status='completed' AND harvest_date BETWEEN ? AND ? GROUP BY harvest_date ORDER BY harvest_date", [p.from, p.to]);
  const share = await db.query("SELECT c.name_en, c.name_zh, SUM(b.yield_kg) AS kg FROM batches b JOIN crops c ON c.id=b.crop_id WHERE b.status='completed' AND b.harvest_date BETWEEN ? AND ? GROUP BY c.id ORDER BY kg DESC", [p.from, p.to]);
  // Environment vs yield: per harvested batch, mean measured temperature over its growing period
  const corr = await db.query("SELECT b.batch_no, b.yield_kg/NULLIF(b.area_m2,0) AS ypa, (SELECT AVG(sr.value) FROM sensor_readings sr WHERE sr.greenhouse_id=b.greenhouse_id AND sr.metric='temperature' AND sr.quality='good' AND sr.recorded_at BETWEEN b.start_date AND b.harvest_date) AS temp, (SELECT GROUP_CONCAT(DISTINCT sr.source) FROM sensor_readings sr WHERE sr.greenhouse_id=b.greenhouse_id AND sr.metric='temperature' AND sr.recorded_at BETWEEN b.start_date AND b.harvest_date) AS source FROM batches b WHERE b.status='completed' AND b.yield_kg IS NOT NULL AND b.area_m2 > 0 AND b.harvest_date BETWEEN DATE_SUB(?, INTERVAL 180 DAY) AND ?", [p.to, p.to]);
  const s = await settingsMap();
  const budget = function (k, used) { const b = s['budget.' + k]; return b ? { used: round(used, 1), budget: b * p.days, rate: round(100 * used / (b * p.days), 1) } : { used: round(used, 1), budget: null, rate: null }; };
  const R = function (o, k) { return o.resources[k] ? o.resources[k].amount : 0; };
  const insights = [];
  const delta = function (a, b) { return b ? round(100 * (a - b) / b, 1) : null; };
  const dy = delta(cur.yield_per_m2 || 0, prev.yield_per_m2 || 0); if (dy !== null && cur.yield_per_m2) insights.push({ key: 'yield', change: dy });
  if (cur.quality_rate !== null) insights.push({ key: 'quality', value: cur.quality_rate, target: s['budget.quality_target'] || 98 });
  const dw = delta(R(cur, 'water_l'), R(prev, 'water_l')); if (dw !== null) insights.push({ key: 'water', change: dw });
  const de = delta(R(cur, 'energy_kwh') / Math.max(cur.production_kg, 1), R(prev, 'energy_kwh') / Math.max(prev.production_kg, 1)); if (de !== null && cur.production_kg && prev.production_kg) insights.push({ key: 'energy_per_kg', change: de });
  return {
    period: p, kpi: { production_kg: cur.production_kg, yield_per_m2: cur.yield_per_m2, quality_rate: cur.quality_rate, water_l: R(cur, 'water_l'), energy_kwh: R(cur, 'energy_kwh'), cost_per_kg: costKg, sources: { water: cur.resources.water_l ? cur.resources.water_l.sources : null, energy: cur.resources.energy_kwh ? cur.resources.energy_kwh.sources : null } },
    previous: { production_kg: prev.production_kg, yield_per_m2: prev.yield_per_m2 },
    trend: trend.map(function (x) { return { d: x.d, kg: Number(x.kg), ypa: x.ypa === null ? null : round(x.ypa, 2) }; }),
    crop_share: share.map(function (x) { return { name_en: x.name_en, name_zh: x.name_zh, kg: Number(x.kg) }; }),
    correlation: corr.filter(function (x) { return x.temp !== null && x.ypa !== null; }).map(function (x) { return { batch_no: x.batch_no, temp: round(x.temp, 1), ypa: round(x.ypa, 2), source: x.source }; }),
    utilization: { water: budget('water_l_per_day', R(cur, 'water_l')), energy: budget('energy_kwh_per_day', R(cur, 'energy_kwh')), nutrient: budget('nutrient_l_per_day', R(cur, 'nutrient_l')) },
    carbon_kg: round(R(cur, 'energy_kwh') * (s['carbon.kg_per_kwh'] || 0), 1), carbon_factor: s['carbon.kg_per_kwh'] || null,
    insights: insights
  };
});

r.get('/analytics/costs', requirePerm('analytics:read'), async function (req) { const p = period(req.query); return { period: p, rows: await batchCosts(p.from, p.to) }; });

r.get('/analytics/environment', requirePerm('analytics:read'), async function (req) {
  const p = period(req.query);
  const rows = await db.query("SELECT g.code, sr.metric, ROUND(AVG(sr.value),2) AS avg, ROUND(MIN(sr.value),2) AS min, ROUND(MAX(sr.value),2) AS max, COUNT(*) AS samples, GROUP_CONCAT(DISTINCT sr.source) AS sources FROM sensor_readings sr JOIN greenhouses g ON g.id=sr.greenhouse_id WHERE sr.quality='good' AND sr.recorded_at BETWEEN ? AND ? AND sr.metric IN ('temperature','humidity','co2','light','soil_moisture') GROUP BY g.code, sr.metric ORDER BY g.code, sr.metric", [p.from + ' 00:00:00', p.to + ' 23:59:59']);
  return { period: p, rows: rows };
});

/** 7-day production forecast computed locally by analytics/forecast.py (Python 3.7, stdlib only). */
r.get('/analytics/forecast', requirePerm('analytics:read'), async function () {
  const hist = await db.query("SELECT harvest_date AS d, SUM(yield_kg) AS kg, SUM(yield_kg)/NULLIF(SUM(area_m2),0) AS ypa FROM batches WHERE status='completed' AND harvest_date >= DATE_SUB(CURDATE(), INTERVAL 90 DAY) GROUP BY harvest_date ORDER BY harvest_date");
  const q = await db.query("SELECT DATE(inspected_at) AS d, 100*SUM(result='passed')/COUNT(*) AS rate FROM quality_inspections WHERE result IN ('passed','failed') AND inspected_at >= DATE_SUB(CURDATE(), INTERVAL 90 DAY) GROUP BY d ORDER BY d");
  const input = JSON.stringify({ horizon: 7, series: { production_kg: hist.map(function (x) { return [x.d, Number(x.kg)]; }), yield_per_m2: hist.filter(function (x) { return x.ypa !== null; }).map(function (x) { return [x.d, Number(x.ypa)]; }), quality_rate: q.map(function (x) { return [x.d, Number(x.rate)]; }) } });
  return new Promise(function (resolve) {
    const child = execFile(config.pythonBin, [path.join(config.SERVER_DIR, 'analytics', 'forecast.py')], { timeout: 20000, maxBuffer: 1024 * 1024 }, function (err, stdout, stderr) {
      if (err) return resolve({ available: false, error: 'Python analytics unavailable: ' + (stderr || err.message).slice(0, 300) });
      try { resolve(Object.assign({ available: true, source_points: hist.length }, JSON.parse(stdout))); } catch (e) { resolve({ available: false, error: 'Invalid analytics output' }); }
    });
    child.stdin.end(input);
  });
});

// ---------------- Dashboard ----------------
r.get('/dashboard', requirePerm('production:read'), async function () {
  const gh = await db.query('SELECT id, code, name, status, control_mode, area_m2 FROM greenhouses ORDER BY code');
  const ms = db.today().slice(0, 8) + '01';
  const prod = await db.one("SELECT IFNULL(SUM(completed_qty),0) AS q FROM production_orders WHERE unit='trays' AND (actual_end >= ? OR status IN ('in_progress','delayed'))", [ms]);
  const ru = await db.query("SELECT resource, usage_date, SUM(amount) AS amt, GROUP_CONCAT(DISTINCT source) AS src FROM resource_usage WHERE usage_date IN (CURDATE(), DATE_SUB(CURDATE(), INTERVAL 1 DAY)) GROUP BY resource, usage_date");
  const today = db.today();
  const res = {}; ru.forEach(function (x) { const k = x.resource; res[k] = res[k] || { today: 0, yesterday: 0, source: x.src }; if (String(x.usage_date) === today) res[k].today = Number(x.amt); else res[k].yesterday = Number(x.amt); });
  const q = await db.one("SELECT SUM(result='passed') AS p, COUNT(*) AS n FROM quality_inspections WHERE result IN ('passed','failed') AND inspected_at >= DATE_SUB(NOW(), INTERVAL 30 DAY)");
  const alarms = await db.one("SELECT COUNT(*) AS n, SUM(level='critical') AS critical FROM alarms WHERE status IN ('active','acknowledged')");
  const order = await db.one("SELECT po.id, po.order_no, po.quantity, po.completed_qty, po.unit, c.name_en AS crop_name, c.name_zh AS crop_name_zh, v.name AS variety_name, (SELECT batch_no FROM batches WHERE production_order_id=po.id ORDER BY id DESC LIMIT 1) AS batch_no FROM production_orders po JOIN crops c ON c.id=po.crop_id LEFT JOIN varieties v ON v.id=po.variety_id WHERE po.status IN ('in_progress','delayed') ORDER BY po.plan_start LIMIT 1");
  const irr = await db.query("SELECT p.greenhouse_id, COUNT(*) AS planned, SUM(r2.status='completed') AS done, SUM(p.nutrient_a_l+p.nutrient_b_l>0) AS fert_planned, SUM(r2.status='completed' AND p.nutrient_a_l+p.nutrient_b_l>0) AS fert_done FROM irrigation_plans p LEFT JOIN irrigation_runs r2 ON r2.plan_id=p.id AND r2.run_date=CURDATE() WHERE p.enabled=1 GROUP BY p.greenhouse_id");
  const events = await db.query("(SELECT 'alarm' AS kind, a.level AS severity, a.message_en, a.message_zh, a.raised_at AS at FROM alarms a WHERE a.status IN ('active','acknowledged') ORDER BY a.raised_at DESC LIMIT 4) UNION ALL (SELECT 'event', e.severity, e.message_en, e.message_zh, e.created_at FROM events e ORDER BY e.id DESC LIMIT 4) ORDER BY at DESC LIMIT 6");
  return {
    greenhouses: gh, production_trays_month: Number(prod.q), quality_rate_30d: Number(q.n) ? round(100 * Number(q.p) / Number(q.n), 1) : null,
    resources: res, alarms: { open: alarms.n, critical: Number(alarms.critical || 0) }, current_order: order, irrigation: irr, events: events,
    env: engine.state.env, at: engine.state.lastTick
  };
});

module.exports = { router: r, batchCosts: batchCosts, period: period, kpis: kpis };
