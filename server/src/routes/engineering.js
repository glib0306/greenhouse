'use strict';
/**
 * Engineering calculations (lib/formulas.js) on the site's own data:
 *   GET  /engineering/formulas            the formula catalog (name, arguments, reference section)
 *   POST /engineering/calc                {name, args[]} -> result of one catalog formula (pure computation, nothing stored)
 *   GET  /engineering/alarm-states        alarm rules in the state machine: pending (debounce running), active, acknowledged
 *   GET  /engineering/inventory-policy    EOQ, safety stock, reorder point, inventory position, ABC/XYZ per material
 *   GET  /engineering/finance-kpis        gross margin, inventory turnover, DIO, DSO, DPO, cash conversion cycle
 *   GET  /engineering/reliability         MTBF, MTTR, availability per device; Weibull fit of failure intervals per device type
 *   GET  /engineering/climate-physics/:ghId  VPD, leaf VPD, dew point, absolute humidity and indoor ET0 now
 * Every figure says what it is computed from; an undefined ratio is null, never 0.
 */
const { Router, bad, notFound } = require('../lib/http');
const { requirePerm } = require('../lib/auth');
const { coerce } = require('../lib/resource');
const internal = require('../lib/internal');
const F = require('../lib/formulas');
const engine = require('../cps/engine');
const db = require('../db');
const r = new Router();

const rd = function (v, d) { return v === null || v === undefined || !isFinite(v) ? null : F.round(Number(v), d === undefined ? 2 : d); };
const ymd = function (v) { return v ? (v instanceof Date ? db.formatDate(v) : String(v)).slice(0, 10) : null; };
const addDays = function (s, k) { const d = new Date(s + 'T00:00:00'); d.setDate(d.getDate() + k); return db.formatDate(d).slice(0, 10); };
async function settingsOf(prefix) { const o = {}; (await db.query('SELECT skey, svalue FROM settings WHERE skey LIKE ?', [prefix + '%'])).forEach(function (x) { o[x.skey] = x.svalue; }); return o; }
const numSetting = function (s, k, d, lo, hi) { const v = Number(s[k]); return s[k] !== undefined && s[k] !== null && s[k] !== '' && isFinite(v) && v >= lo && v <= hi ? v : d; };

r.get('/engineering/formulas', requirePerm('reports:read'), async function () {
  const l = F.list(); const groups = {}; l.forEach(function (x) { (groups[x.group] = groups[x.group] || []).push(x); });
  return { count: l.length, groups: groups };
});

/** Bounds on the arguments of the iterative methods, so one request cannot keep the API busy. */
function guard(name, args) {
  const o = args[0] && typeof args[0] === 'object' && !Array.isArray(args[0]) ? args[0] : null;
  const big = function (v, n, what) { if (Array.isArray(v) && v.length > n) throw bad(what + ' is limited to ' + n + ' values'); };
  args.forEach(function (a) { big(a, 20000, 'An array argument'); });
  if (name === 'anomaly.des' && o) { if (Number(o.horizon) * Number(o.arrival_rate || 0) * Math.max(1, Number(o.replications || 5)) > 2e6) throw bad('DES is limited to about 2 million events (horizon x arrival_rate x replications)'); if ((o.stations || []).length > 50) throw bad('DES is limited to 50 stations'); }
  if (name === 'scheduling.jobShop' && o) { if (Number(o.restarts || 50) > 500) throw bad('jobShop restarts are limited to 500'); if ((o.jobs || []).length > 300) throw bad('jobShop is limited to 300 jobs');
    const nOps = (o.jobs || []).reduce(function (s, j) { return s + ((j && j.ops) || []).length; }, 0); if (nOps * Number(o.sa_iters || 0) > 4e6) throw bad('jobShop is limited to operations x sa_iters <= 4 million'); }
  const n = function (v) { return Array.isArray(v) ? v.length : 0; };
  if ((name === 'supply.lp' || name === 'supply.milp') && o) { if (n(o.c) > 400 || n(o.A_ub) + n(o.A_eq) > 400) throw bad('LP/MILP is limited to 400 variables and 400 constraints'); if (Number(o.max_nodes || 0) > 50000) throw bad('MILP is limited to 50000 nodes'); }
  if (name === 'supply.aggregatePlanMulti' && o && n(o.items) * n((o.items || [])[0] && o.items[0].demand) > 120) throw bad('aggregatePlanMulti is limited to items x periods <= 120');
  if (name === 'supply.facilityLocation' && o && (n(o.fixed) > 12 || n(o.demand) > 40)) throw bad('facilityLocation is limited to 12 sites and 40 customers');
  if (name === 'supply.vrp' && o && Number(o.max_exact || 10) > 12) throw bad('vrp exact mode is limited to 12 customers');
  if (name === 'supply.binPacking' && (n(args[0]) > 500 || Number(args[2] || 0) > 1e6)) throw bad('binPacking is limited to 500 items and 1 million nodes');
  if (name === 'forecast.sarima' && args[1] && Number(args[1].iters || 0) > 20000) throw bad('sarima is limited to 20000 iterations');
  if (name === 'dynamics.identify' && o && Number(o.iters || 0) > 20000) throw bad('identify is limited to 20000 iterations');
  if (name === 'evaluation.gbt' && args[2] && Number(args[2].rounds || 200) > 2000) throw bad('gbt is limited to 2000 rounds');
  if (name === 'inventory.multiEchelonSim' && o && ((o.demand && Number(o.demand.periods || 0) > 20000) || n(o.stages) > 20)) throw bad('multiEchelonSim is limited to 20000 periods and 20 stages');
  if (name === 'estimation.particleFilterLinear' && o && n(o.particles) > 20000) throw bad('particleFilter is limited to 20000 particles');
  if (name === 'anomaly.isolationForest' && args[1] && Number(args[1].trees || 100) > 500) throw bad('isolationForest is limited to 500 trees');
  if ((name === 'signal.dft') && Array.isArray(args[0]) && args[0].length > 4096) throw bad('dft is limited to 4096 samples (use signal.fft)');
  if (name === 'control.mpcLinear' && o && Number(o.H || 10) * Number(o.iters || 60) > 20000) throw bad('MPC is limited to H x iters <= 20000');
}

r.post('/engineering/calc', requirePerm('reports:read'), async function (req) {
  const b = req.body || {}; const name = String(b.name || '');
  if (!F.list().some(function (x) { return x.name === name; })) throw bad('Unknown formula "' + name + '" - see GET /engineering/formulas', { field: 'name' });
  const args = b.args === undefined ? [] : Array.isArray(b.args) ? b.args : [b.args];
  guard(name, args);
  try { return { name: name, result: F.call(name, args) }; } catch (e) { throw bad(name + ': ' + e.message); }
});

r.get('/engineering/alarm-states', requirePerm('alarms:read'), async function () {
  const c = engine.state.ctl || {};
  return { on_delay_s: c.alarm_on_delay_s || 0, off_delay_s: c.alarm_off_delay_s || 0, rows: engine.alarmStates().map(function (x) { return { key: x.key, state: x.state, since: x.since ? new Date(x.since).toISOString() : null, clearing_since: x.clearSince ? new Date(x.clearSince).toISOString() : null }; }) };
});

/**
 * Inventory policy per active material from the last `days` of consumption (issue / consumption transactions):
 * daily mean mu and standard deviation sigma; lead time = mean days from purchase-order date to goods receipt for the
 * material (else inventory.default_lead_days); S = inventory.order_cost per order; H = inventory.holding_rate x unit cost
 * per year; z from inventory.service_level. EOQ = sqrt(2DS/H), SS = z sigma sqrt(L), ROP = mu L + SS,
 * IP = on hand + on order. ABC by annual usage value, XYZ by the coefficient of variation of weekly consumption.
 */
r.get('/engineering/inventory-policy', requirePerm('inventory:read'), async function (req) {
  const days = req.query.days ? coerce('days', { type: 'int', min: 14, max: 730 }, req.query.days) : 90;
  const s = await settingsOf('inventory.');
  const sl = numSetting(s, 'inventory.service_level', 0.95, 0.5, 0.9999), S = numSetting(s, 'inventory.order_cost', 50, 0, 1e6), hr = numSetting(s, 'inventory.holding_rate', 0.25, 0, 5), L0 = numSetting(s, 'inventory.default_lead_days', 7, 0, 365);
  const z = F.normInv(sl); const to = db.today(); const from = addDays(to, -days + 1);
  const mats = await db.query("SELECT m.id, m.code, m.name, m.name_zh, m.unit, m.current_stock, m.min_stock, m.unit_cost, " +
    "IFNULL((SELECT SUM(GREATEST(0, l.quantity - l.received_qty)) FROM purchase_order_lines l JOIN purchase_orders po ON po.id=l.purchase_order_id WHERE l.material_id=m.id AND po.status IN ('ordered','partial')),0) AS on_order " +
    "FROM materials m WHERE m.status='active' ORDER BY m.code");
  const use = await db.query("SELECT material_id, DATE(created_at) AS d, -SUM(quantity) AS q FROM material_transactions WHERE txn_type IN ('issue','consumption') AND quantity < 0 AND created_at >= ? GROUP BY material_id, DATE(created_at)", [from + ' 00:00:00']);
  const lt = await db.query('SELECT gr.material_id, AVG(DATEDIFF(gr.received_at, po.order_date)) AS lt, COUNT(*) AS n FROM goods_receipts gr JOIN purchase_orders po ON po.id=gr.purchase_order_id WHERE gr.received_at >= ? GROUP BY gr.material_id', [addDays(to, -365) + ' 00:00:00']);
  const ltBy = {}; lt.forEach(function (x) { if (Number(x.lt) >= 0) ltBy[x.material_id] = { days: Number(x.lt), n: Number(x.n) }; });
  const byMat = {}; use.forEach(function (x) { (byMat[x.material_id] = byMat[x.material_id] || {})[ymd(x.d)] = Number(x.q); });
  const rows = mats.map(function (m) {
    const daily = []; for (let i = 0; i < days; i++) { const d = addDays(from, i); daily.push((byMat[m.id] && byMat[m.id][d]) || 0); }
    const weekly = []; for (let i = daily.length; i - 7 >= 0; i -= 7) weekly.unshift(daily.slice(i - 7, i).reduce(function (a, b) { return a + b; }, 0)); // whole weeks back from today
    const mu = daily.reduce(function (a, b) { return a + b; }, 0) / days; const sigma = F.quality.stdev(daily) || 0;
    const L = ltBy[m.id] ? ltBy[m.id].days : L0; const D = mu * 365; const H = hr * Number(m.unit_cost);
    const eoq = F.inventory.eoq(D, S, H); const ss = mu > 0 ? F.inventory.safetyStock({ z: z, sigma: sigma, L: L }) : 0; const rop = F.inventory.reorderPoint(mu, L, ss);
    const ip = F.inventory.inventoryPosition(Number(m.current_stock), Number(m.on_order), 0);
    const wm = F.quality.mean(weekly); const cv = wm ? (F.quality.stdev(weekly) || 0) / wm : null;
    return { id: m.id, code: m.code, name: m.name, name_zh: m.name_zh, unit: m.unit, unit_cost: Number(m.unit_cost), on_hand: Number(m.current_stock), on_order: Number(m.on_order), min_stock: Number(m.min_stock),
      daily_mean: rd(mu, 3), daily_sd: rd(sigma, 3), annual_demand: rd(D, 1), lead_time_days: rd(L, 1), lead_time_source: ltBy[m.id] ? 'receipts (' + ltBy[m.id].n + ')' : 'default',
      eoq: rd(eoq, 1), safety_stock: rd(ss, 1), reorder_point: rd(rop, 1), inventory_position: rd(ip, 3),
      order_now: mu > 0 && ip <= rop, suggested_qty: mu > 0 && ip <= rop ? rd(Math.max(eoq || 0, rop - ip), 1) : 0,
      annual_value: rd(D * Number(m.unit_cost), 2), cv: rd(cv, 3), xyz: cv === null ? null : cv <= 0.5 ? 'X' : cv <= 1 ? 'Y' : 'Z' };
  });
  const abc = F.inventory.abc(rows.filter(function (x) { return x.annual_value > 0; }).map(function (x) { return { id: x.id, value: x.annual_value }; }));
  const cls = {}; abc.forEach(function (a) { cls[a.id] = a.class; }); rows.forEach(function (x) { x.abc = cls[x.id] || null; });
  return { from: from, to: to, days: days, service_level: sl, z: rd(z, 4), order_cost: S, holding_rate: hr,
    note: 'Demand from issue/consumption transactions; EOQ = sqrt(2DS/H), SS = z·σ·√L, ROP = μL + SS, IP = on hand + on order. Settings: inventory.service_level, inventory.order_cost, inventory.holding_rate, inventory.default_lead_days.',
    rows: rows };
});

/** Inventory value at the end of day D: today's stock value minus the transactions after D. */
async function inventoryValueAt(D) {
  const now = await db.one('SELECT IFNULL(SUM(current_stock * unit_cost),0) AS v FROM materials');
  const after = await db.one('SELECT IFNULL(SUM(mt.quantity * IFNULL(mt.unit_cost, m.unit_cost)),0) AS v FROM material_transactions mt JOIN materials m ON m.id=mt.material_id WHERE mt.created_at > ?', [D + ' 23:59:59']);
  return Math.max(0, Number(now.v) - Number(after.v));
}
/** Open balance of AR or AP invoices at the end of day D (base currency). */
async function balanceAt(kind, D) {
  const i = await db.one("SELECT IFNULL(SUM(total*fx_rate),0) AS v FROM invoices WHERE kind=? AND status<>'cancelled' AND issue_date <= ?", [kind, D]);
  const p = await db.one("SELECT IFNULL(SUM(p.amount*i.fx_rate),0) AS v FROM payments p JOIN invoices i ON i.id=p.invoice_id WHERE i.kind=? AND i.status<>'cancelled' AND p.pay_date <= ?", [kind, D]);
  return Math.max(0, Number(i.v) - Number(p.v));
}

r.get('/engineering/finance-kpis', requirePerm('finance:read'), async function (req) {
  const to = req.query.to ? coerce('to', { type: 'date' }, req.query.to) : db.today();
  const from = req.query.from ? coerce('from', { type: 'date' }, req.query.from) : addDays(to, -89);
  if (from > to) throw bad('from must not be after to');
  const T = Math.round((new Date(to + 'T00:00:00') - new Date(from + 'T00:00:00')) / 864e5) + 1;
  const fs = await internal.get(req.user, '/finance/summary?from=' + from + '&to=' + to);
  const R = fs && fs.pl ? Number(fs.pl.revenue) : null; const cogs = fs && fs.pl && fs.pl.cost_of_sales ? Number(fs.pl.cost_of_sales.total) : null;
  const before = addDays(from, -1);
  const inv = [await inventoryValueAt(before), await inventoryValueAt(to)]; const ar = [await balanceAt('ar', before), await balanceAt('ar', to)]; const ap = [await balanceAt('ap', before), await balanceAt('ap', to)];
  const avg = function (x) { return (x[0] + x[1]) / 2; };
  // Credit sales and purchases on the same basis as the AR/AP balances (invoice totals including tax), so the ratio is not
  // inflated by the tax rate; revenue on the P&L is net of tax.
  const credit = function (kind) { return db.one("SELECT IFNULL(SUM(total*fx_rate),0) AS v FROM invoices WHERE kind=? AND status<>'cancelled' AND issue_date BETWEEN ? AND ?", [kind, from, to]); };
  const sales = Number((await credit('ar')).v), purch = Number((await credit('ap')).v);
  const dio = cogs === null ? null : F.finance.dio(avg(inv), cogs, T), dso = F.finance.dso(avg(ar), sales, T), dpo = F.finance.dpo(avg(ap), purch, T);
  return { from: from, to: to, days: T,
    revenue: rd(R), cost_of_sales: rd(cogs), gross_profit: R === null || cogs === null ? null : rd(R - cogs), gross_margin_pct: R === null || cogs === null ? null : rd(F.finance.grossMarginPct(R, cogs), 1),
    avg_inventory: rd(avg(inv)), avg_receivables: rd(avg(ar)), avg_payables: rd(avg(ap)), credit_sales: rd(sales), credit_purchases: rd(purch),
    inventory_turnover: cogs === null ? null : rd(F.finance.inventoryTurnover(cogs, avg(inv))), dio: rd(dio, 1), dso: rd(dso, 1), dpo: rd(dpo, 1), ccc: rd(F.finance.ccc(dio, dso, dpo), 1),
    note: 'Revenue and cost of sales from the P&L (/finance/summary). Averages are the mean of the opening and closing balances; DIO = avg inventory / COGS × T, DSO = avg receivables / credit sales × T, DPO = avg payables / credit purchases × T (both invoice totals incl. tax, like the balances), CCC = DIO + DSO − DPO. An undefined ratio is shown empty.' };
});

/**
 * Reliability per device from maintenance history: failures = corrective (CM) work orders; uptime = days in service in
 * the window minus repair downtime; MTBF = uptime / failures, MTTR = downtime / completed repairs, A = MTBF / (MTBF + MTTR).
 * Per device type: Weibull MLE on the intervals between failures (the open interval since the last failure is censored).
 */
r.get('/engineering/reliability', requirePerm('maintenance:read'), async function (req) {
  const days = req.query.days ? coerce('days', { type: 'int', min: 30, max: 3650 }, req.query.days) : 365;
  const to = db.today(); const from = addDays(to, -days + 1);
  const devs = await db.query("SELECT d.id, d.code, d.name, d.subtype, d.install_date, d.retired_on, d.replacement_cost FROM devices d WHERE d.retired_on IS NULL OR d.retired_on >= ? ORDER BY d.code", [from]);
  const wo = await db.query("SELECT device_id, created_at, completed_at, status, downtime_hours, cost FROM maintenance_orders WHERE mtype='CM' AND status<>'cancelled' AND created_at >= ? ORDER BY created_at", [from + ' 00:00:00']);
  const byDev = {}; wo.forEach(function (o) { (byDev[o.device_id] = byDev[o.device_id] || []).push(o); });
  const endMs = new Date(to + 'T23:59:59').getTime();
  const rows = devs.map(function (d) {
    const start = Math.max(new Date(from + 'T00:00:00').getTime(), d.install_date ? new Date(ymd(d.install_date) + 'T00:00:00').getTime() : 0);
    const exposureH = Math.max(0, (endMs - start) / 36e5); const o = byDev[d.id] || [];
    const down = o.reduce(function (s, x) { return s + Number(x.downtime_hours || 0); }, 0); const repairs = o.filter(function (x) { return x.status === 'completed'; }).length;
    const mtbf = F.reliability.mtbf(exposureH - down, o.length), mttr = F.reliability.mttr(down, repairs);
    return { id: d.id, code: d.code, name: d.name, subtype: d.subtype, exposure_h: rd(exposureH, 0), failures: o.length, downtime_h: rd(down, 1), mtbf_h: rd(mtbf, 1), mttr_h: rd(mttr, 2), availability_pct: mtbf === null || mttr === null ? null : rd(100 * F.reliability.availability(mtbf, mttr), 2),
      repair_cost: rd(o.reduce(function (s, x) { return s + Number(x.cost || 0); }, 0)) };
  });
  // Each interval is measured from the true renewal point: the last failure before the window, else the install date. Clipping
  // it to the window start would shorten the first interval and bias beta towards "infant mortality".
  const lastBefore = {}; (await db.query("SELECT device_id, MAX(created_at) AS at FROM maintenance_orders WHERE mtype='CM' AND status<>'cancelled' AND created_at < ? GROUP BY device_id", [from + ' 00:00:00']))
    .forEach(function (x) { lastBefore[x.device_id] = new Date(String(x.at).replace(' ', 'T')).getTime(); });
  const types = {}; devs.forEach(function (d) {
    const o = byDev[d.id] || []; const t = (types[d.subtype] = types[d.subtype] || { data: [], ages: [], devices: 0, cost: 0, n: 0 }); t.devices++;
    let prev = lastBefore[d.id] || (d.install_date ? new Date(ymd(d.install_date) + 'T00:00:00').getTime() : new Date(from + 'T00:00:00').getTime());
    o.forEach(function (x) { const at = new Date(String(x.created_at).replace(' ', 'T')).getTime(); if (at > prev) t.data.push({ t: (at - prev) / 864e5, failed: true }); prev = Math.max(prev, at); t.cost += Number(x.cost || 0); t.n++; });
    if (endMs > prev) t.data.push({ t: (endMs - prev) / 864e5, failed: false });
    t.ages.push(Math.max(0, (endMs - prev) / 864e5)); // age since the last renewal, for the conditional 30-day risk
  });
  const weibull = Object.keys(types).map(function (k) {
    const t = types[k]; const fit = F.reliability.weibullFit(t.data);
    // Mean over the type's devices of P(fail in the next 30 d | survived to its current age).
    const p30 = fit ? t.ages.reduce(function (s, a) { return s + F.reliability.conditionalFailure(a, 30, fit.beta, fit.eta); }, 0) / t.ages.length : null; const avgCost = t.n ? t.cost / t.n : null;
    return { subtype: k, devices: t.devices, failures: t.n, censored: t.data.filter(function (x) { return !x.failed; }).length, beta: fit ? rd(fit.beta, 3) : null, eta_days: fit ? rd(fit.eta, 1) : null, trend: fit ? fit.trend : 'fewer than 2 failures - no fit',
      p_fail_30d: rd(p30, 4), expected_cost_30d: p30 === null || avgCost === null ? null : rd(F.reliability.expectedFailureCost(p30, avgCost)) };
  }).sort(function (a, b) { return b.failures - a.failures; });
  return { from: from, to: to, rows: rows, weibull: weibull };
});

/** Climate physics now for one greenhouse (from the engine's measured means), with an indoor ET0 estimate. */
r.get('/engineering/climate-physics/:ghId', requirePerm('climate:read'), async function (req) {
  const gid = Number(req.params.ghId); const gh = engine.state.greenhouses[gid]; if (!gh) throw notFound();
  const e = engine.state.env[gid] || {}; const T = e.temperature ? e.temperature.value : null, RH = e.humidity ? Math.min(100, Math.max(0, e.humidity.value)) : null; // sensor noise just above 100 % = saturated
  const out = { greenhouse_id: gid, code: gh.code, temperature: T, humidity: RH, leaf_temperature: e.leaf_temperature ? e.leaf_temperature.value : null };
  if (T === null || RH === null) return Object.assign(out, { note: 'No valid temperature and humidity - nothing derived' });
  out.svp_kpa = rd(F.climate.svp(T), 3); out.vpd_kpa = rd(F.climate.vpd(T, RH), 3); out.dew_point_c = rd(F.climate.dewPoint(T, RH), 2);
  out.absolute_humidity_g_m3 = rd(F.climate.absoluteHumidity(T, RH) * 1000, 2);
  if (out.leaf_temperature !== null) out.leaf_vpd_kpa = rd(F.climate.leafVpd(out.leaf_temperature, T, RH), 3);
  out.dew_margin_c = rd((out.leaf_temperature !== null ? out.leaf_temperature : T) - out.dew_point_c, 2); out.condensation_risk = out.dew_margin_c !== null && out.dew_margin_c <= 1;
  // Indoor ET0 (FAO-56 form; calibrate locally): net radiation from the measured radiation sensor (W/m2), else from PAR;
  // 1 W/m2 for a day = 0.0864 MJ/m2/d; Rn ~ 0.77 x 0.7 of the incoming short-wave inside (glass transmission and albedo); u2 = air speed or 0.3 m/s.
  const rad = e.solar_radiation ? e.solar_radiation.value : e.par ? e.par.value / 2.02 : e.light ? e.light.value / 120 : null;
  if (rad !== null) {
    const Rn = rad * 0.0864 * 0.77 * 0.7; const u2 = e.air_speed ? e.air_speed.value : 0.3;
    const et = F.water.et0({ T: T, rh: RH, u2: u2, Rn: Rn, G: 0 });
    out.et0_mm_d = rd(et.et0, 2); out.et0_inputs = { rn_mj_m2_d: rd(Rn, 2), u2_m_s: u2, radiation_w_m2: rd(rad, 1), basis: 'current rate as if held for a day' };
  }
  return out;
});

module.exports = { router: r };
