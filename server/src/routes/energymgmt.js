'use strict';
/**
 * Energy management (SRS 3.14): consumption by end use, solar and battery, peak demand, cost allocation to greenhouses
 * and batches, efficiency and a consumption forecast. Data: energy_use_hourly and energy_site_hourly
 * (lib/energyBalance.js). Solar and battery systems are resources (routes/resources.js).
 */
const { Router, bad, notFound } = require('../lib/http');
const { requirePerm } = require('../lib/auth');
const { coerce } = require('../lib/resource');
const { normalizeOutdoor } = require('../cps/simModel');
const balance = require('../lib/energyBalance');
const db = require('../db');
const r = new Router();

const USES = balance.END_USES;
const r1 = function (x) { return x === null || x === undefined || !isFinite(x) ? null : Math.round(x * 10) / 10; };
const r2 = function (x) { return x === null || x === undefined || !isFinite(x) ? null : Math.round(x * 100) / 100; };
const pad = function (v) { return String(v).padStart(2, '0'); };
const ds = function (v) { return v instanceof Date ? v.getFullYear() + '-' + pad(v.getMonth() + 1) + '-' + pad(v.getDate()) : String(v).slice(0, 10); };
const hs = function (v) { return v instanceof Date ? balance.fmtHour(v) : String(v).slice(0, 19); };
const addDays = function (s, k) { const d = new Date(s + 'T00:00:00'); d.setDate(d.getDate() + k); return ds(d); };
const ph = function (n) { return new Array(n).fill('?').join(','); };

function period(q, defDays) {
  const to = coerce('to', { type: 'date' }, q.to) || db.today();
  const from = coerce('from', { type: 'date' }, q.from) || addDays(to, -(defDays || 30) + 1);
  if (from > to) throw bad('from is after to', { field: 'from' });
  return { from: from, to: to, a: from + ' 00:00:00', b: to + ' 23:59:59', days: Math.round((new Date(to) - new Date(from)) / 864e5) + 1 };
}
async function siteOf(q) {
  if (q.site_id) { const s = await db.one('SELECT id, code, name, latitude, longitude FROM sites WHERE id=?', [Number(q.site_id)]); if (!s) throw notFound('Site not found'); return s; }
  return db.one('SELECT s.id, s.code, s.name, s.latitude, s.longitude FROM sites s WHERE EXISTS (SELECT 1 FROM greenhouses g WHERE g.site_id=s.id) ORDER BY (s.latitude IS NULL), s.id LIMIT 1');
}
/** Daily mean outdoor temperature from the outdoor model (the same seasonal curve the simulator follows). */
async function outdoorMean() {
  const row = await db.one("SELECT svalue FROM settings WHERE skey='sim.outdoor'");
  const p = normalizeOutdoor(row ? row.svalue : {}, false);
  return function (day) { const d = new Date(day + 'T12:00:00'); const doy = Math.floor((d - new Date(d.getFullYear(), 0, 0)) / 864e5); return p.mean - p.amplitude * Math.cos(2 * Math.PI * (doy - p.coldest_doy) / 365); };
}

// ------------------------------------------------------------------ consumption by end use
r.get('/energy/consumption', requirePerm('climate:read'), async function (req) {
  const p = period(req.query, 30);
  const gw = req.query.greenhouse_id ? ' AND u.greenhouse_id=' + Number(req.query.greenhouse_id) : '';
  const rows = await db.query('SELECT u.greenhouse_id, DATE(u.hour_start) AS d, HOUR(u.hour_start) AS h, u.end_use, SUM(u.kwh) AS kwh FROM energy_use_hourly u WHERE u.hour_start BETWEEN ? AND ?' + gw + ' GROUP BY u.greenhouse_id, DATE(u.hour_start), HOUR(u.hour_start), u.end_use', [p.a, p.b]);
  const ghs = await db.query('SELECT id, code, name, area_m2 FROM greenhouses ORDER BY code');
  const st = await balance.settingsMap(db.query); const price = balance.prices(st);
  const byUse = {}; const daily = {}; const prof = {}; const byGh = {}; const profDays = {};
  USES.forEach(function (u) { byUse[u] = 0; prof[u] = new Array(24).fill(0); });
  rows.forEach(function (x) {
    const k = Number(x.kwh); const d = ds(x.d); const u = USES.indexOf(x.end_use) >= 0 ? x.end_use : 'air';
    byUse[u] += k; (daily[d] = daily[d] || {})[u] = (daily[d][u] || 0) + k; prof[u][x.h] += k; profDays[d] = 1;
    const g = byGh[x.greenhouse_id] = byGh[x.greenhouse_id] || { kwh: 0, cost: 0 }; g.kwh += k; g[u] = (g[u] || 0) + k; g.cost += k * price[x.h];
  });
  const total = USES.reduce(function (s, u) { return s + byUse[u]; }, 0); const nd = Math.max(1, Object.keys(profDays).length);
  return {
    from: p.from, to: p.to, total_kwh: r1(total), days_metered: Object.keys(profDays).length,
    by_use: USES.map(function (u) { return { end_use: u, kwh: r1(byUse[u]), pct: total ? r1(100 * byUse[u] / total) : null }; }),
    daily: Object.keys(daily).sort().map(function (d) { const o = { date: d }; USES.forEach(function (u) { o[u] = r1(daily[d][u] || 0); }); return o; }),
    profile: Array.from({ length: 24 }, function (_, h) { const o = { hour: h }; USES.forEach(function (u) { o[u] = r2(prof[u][h] / nd); }); return o; }),
    by_greenhouse: ghs.filter(function (g) { return byGh[g.id]; }).map(function (g) { const x = byGh[g.id]; const o = { greenhouse_id: g.id, code: g.code, name: g.name, area_m2: Number(g.area_m2), kwh: r1(x.kwh), kwh_m2: g.area_m2 ? r2(x.kwh / Number(g.area_m2)) : null, cost_at_tariff: r2(x.cost) }; USES.forEach(function (u) { o[u] = r1(x[u] || 0); }); return o; }),
    carbon_kg: st['carbon.kg_per_kwh'] ? r1(total * Number(st['carbon.kg_per_kwh'])) : null,
    note: 'Metered per actuator from the control engine (simulated plant). Cost at tariff is before solar and battery; see Cost Allocation for the net cost.'
  };
});

// ------------------------------------------------------------------ solar, battery and grid
r.get('/energy/site', requirePerm('climate:read'), async function (req) {
  const site = await siteOf(req.query); if (!site) return { site: null };
  const p = period(req.query, 30);
  const pv = await db.query('SELECT * FROM solar_systems WHERE site_id=? ORDER BY code', [site.id]);
  const bat = await db.query('SELECT * FROM battery_systems WHERE site_id=? ORDER BY code', [site.id]);
  const days = await db.query('SELECT DATE(hour_start) AS d, SUM(load_kwh) AS load_kwh, SUM(pv_kwh) AS pv, SUM(charge_kwh) AS ch, SUM(discharge_kwh) AS dis, SUM(import_kwh) AS imp, SUM(export_kwh) AS exp, SUM(cost) AS cost, MAX(peak_import_kw) AS peak, MIN(soc_pct) AS soc_min FROM energy_site_hourly WHERE site_id=? AND closed=1 AND hour_start BETWEEN ? AND ? GROUP BY DATE(hour_start) ORDER BY d', [site.id, p.a, p.b]);
  const last48 = await db.query('SELECT hour_start, load_kwh, pv_kwh, charge_kwh, discharge_kwh, import_kwh, export_kwh, soc_pct, price FROM energy_site_hourly WHERE site_id=? AND closed=1 ORDER BY hour_start DESC LIMIT 48', [site.id]);
  const now = (await db.query('SELECT hour_start, soc_pct, soc_kwh FROM energy_site_hourly WHERE site_id=? AND closed=1 ORDER BY hour_start DESC LIMIT 1', [site.id]))[0] || null;
  const t = days.reduce(function (a, x) { ['load_kwh', 'pv', 'ch', 'dis', 'imp', 'exp', 'cost'].forEach(function (k) { a[k] += Number(x[k] || 0); }); return a; }, { load_kwh: 0, pv: 0, ch: 0, dis: 0, imp: 0, exp: 0, cost: 0 });
  const cap = bat.filter(function (b) { return b.status === 'active'; }).reduce(function (s, b) { return s + Number(b.capacity_kwh); }, 0);
  const kwp = pv.filter(function (s) { return s.status === 'active'; }).reduce(function (s, x) { return s + Number(x.capacity_kwp); }, 0);
  const priceAvg = t.imp ? t.cost / t.imp : null;
  return {
    site: site, from: p.from, to: p.to, solar: pv, batteries: bat, capacity_kwp: kwp, capacity_kwh: cap,
    totals: {
      load_kwh: r1(t.load_kwh), pv_kwh: r1(t.pv), import_kwh: r1(t.imp), export_kwh: r1(t.exp), charge_kwh: r1(t.ch), discharge_kwh: r1(t.dis), cost: r2(t.cost),
      self_consumption_pct: t.pv ? r1(100 * (t.pv - t.exp) / t.pv) : null,
      self_sufficiency_pct: t.load_kwh ? r1(100 * Math.max(0, 1 - t.imp / t.load_kwh)) : null,
      specific_yield_kwh_kwp_day: kwp && days.length ? r2(t.pv / kwp / days.length) : null,
      equivalent_cycles: cap ? r1(t.dis / cap) : null, battery_eff_pct: t.ch ? r1(100 * t.dis / t.ch) : null,
      avg_import_price: r2(priceAvg)
    },
    soc_now: now ? { at: hs(now.hour_start), pct: now.soc_pct === null ? null : Number(now.soc_pct), kwh: now.soc_kwh === null ? null : Number(now.soc_kwh) } : null,
    daily: days.map(function (x) { return { date: ds(x.d), load_kwh: r1(Number(x.load_kwh)), pv_kwh: r1(Number(x.pv)), import_kwh: r1(Number(x.imp)), export_kwh: r1(Number(x.exp)), charge_kwh: r1(Number(x.ch)), discharge_kwh: r1(Number(x.dis)), cost: r2(Number(x.cost)), peak_import_kw: r1(Number(x.peak)), soc_min: x.soc_min === null ? null : Number(x.soc_min) }; }),
    hourly: last48.reverse().map(function (x) { return { hour: hs(x.hour_start), load_kwh: r2(Number(x.load_kwh)), pv_kwh: r2(Number(x.pv_kwh)), import_kwh: r2(Number(x.import_kwh)), export_kwh: r2(Number(x.export_kwh)), charge_kwh: r2(Number(x.charge_kwh)), discharge_kwh: r2(Number(x.discharge_kwh)), soc_pct: x.soc_pct === null ? null : Number(x.soc_pct), price: Number(x.price) }; }),
    note: 'Without an inverter or battery feed, PV output and battery dispatch are modelled each hour (sun position, a daily cloud factor, tariff and peak limit) on top of the metered load.'
  };
});

// ------------------------------------------------------------------ peak demand
r.get('/energy/peaks', requirePerm('climate:read'), async function (req) {
  const site = await siteOf(req.query); if (!site) return { site: null };
  const p = period(req.query, 30);
  const st = await balance.settingsMap(db.query); const limit = Number(st['energy.peak_limit_kw'] || 0); const rate = Number(st['energy.demand_charge_per_kw'] || 0);
  const hours = await db.query('SELECT hour_start, load_kwh, peak_load_kw, peak_import_kw, pv_kwh, discharge_kwh FROM energy_site_hourly WHERE site_id=? AND closed=1 AND hour_start BETWEEN ? AND ? ORDER BY hour_start', [site.id, p.a, p.b]);
  const daily = {}; const months = {};
  hours.forEach(function (x) {
    const d = ds(x.hour_start); const m = d.slice(0, 7); const pk = Number(x.peak_import_kw || 0); const pl = Number(x.peak_load_kw || 0);
    const o = daily[d] = daily[d] || { date: d, peak_import_kw: 0, peak_load_kw: 0, at: null }; if (pk > o.peak_import_kw) { o.peak_import_kw = pk; o.at = hs(x.hour_start); } o.peak_load_kw = Math.max(o.peak_load_kw, pl);
    const mo = months[m] = months[m] || { month: m, peak_import_kw: 0, at: null, hours_over: 0 }; if (pk > mo.peak_import_kw) { mo.peak_import_kw = pk; mo.at = hs(x.hour_start); } if (limit && pk > limit) mo.hours_over++;
  });
  const top = hours.slice().sort(function (a, b) { return Number(b.peak_import_kw) - Number(a.peak_import_kw); }).slice(0, 12);
  for (const x of top) {
    x.mix = await db.query('SELECT g.code, u.end_use, u.kwh FROM energy_use_hourly u JOIN greenhouses g ON g.id=u.greenhouse_id WHERE g.site_id=? AND u.hour_start=? ORDER BY u.kwh DESC', [site.id, hs(x.hour_start)]);
  }
  const heatShare = function (mix) { const t = mix.reduce(function (s, m) { return s + Number(m.kwh); }, 0); const h = mix.filter(function (m) { return m.end_use === 'heating'; }).reduce(function (s, m) { return s + Number(m.kwh); }, 0); return t ? Math.round(100 * h / t) : null; };
  return {
    site: site, from: p.from, to: p.to, limit_kw: limit || null, demand_charge_per_kw: rate || null,
    months: Object.keys(months).sort().map(function (m) { const x = months[m]; return { month: m, peak_import_kw: r1(x.peak_import_kw), at: x.at, hours_over: x.hours_over, demand_charge: rate ? r2(x.peak_import_kw * rate) : null }; }),
    daily: Object.keys(daily).sort().map(function (d) { const x = daily[d]; return { date: d, peak_import_kw: r1(x.peak_import_kw), peak_load_kw: r1(x.peak_load_kw), at: x.at }; }),
    hours_over: hours.filter(function (x) { return limit && Number(x.peak_import_kw) > limit; }).length,
    top: top.map(function (x) {
      const byGh = {}; x.mix.forEach(function (m) { byGh[m.code] = (byGh[m.code] || 0) + Number(m.kwh); });
      return { hour: hs(x.hour_start), peak_import_kw: r1(Number(x.peak_import_kw)), peak_load_kw: r1(Number(x.peak_load_kw)), avg_load_kw: r1(Number(x.load_kwh)), pv_kw: r1(Number(x.pv_kwh)), battery_kw: r1(Number(x.discharge_kwh)), heating_pct: heatShare(x.mix), greenhouses: Object.keys(byGh).sort(function (a, b) { return byGh[b] - byGh[a]; }).map(function (k) { return { code: k, kw: r1(byGh[k]) }; }) };
    }),
    advice: limit ? 'Stagger heater start-up after the night setback, move irrigation out of peak hours and keep battery reserve for the hours listed.' : 'Set a peak limit (Settings → Light, Energy & Vision) to be warned and to let the battery shave peaks.',
    note: 'Peak load is the highest site load sampled in the hour (seeded history: hourly average × a start-up factor); peak import subtracts the hour\'s average PV and battery output.'
  };
});

// ------------------------------------------------------------------ cost allocation
/** Net energy cost (grid import at tariff less export, plus the demand charge) allocated to greenhouses by their hourly kWh, then to batches by bed area × days. */
r.get('/energy/allocation', requirePerm('climate:read'), async function (req) {
  const p = period(req.query, 30);
  const st = await balance.settingsMap(db.query); const rate = Number(st['energy.demand_charge_per_kw'] || 0);
  const site = await db.query('SELECT site_id, hour_start, load_kwh, cost, peak_import_kw FROM energy_site_hourly WHERE closed=1 AND hour_start BETWEEN ? AND ?', [p.a, p.b]);
  const sh = {}; site.forEach(function (x) { sh[x.site_id + '|' + hs(x.hour_start)] = x; });
  // monthly peak hour of each site: its demand charge goes to the greenhouses by their load in that hour
  const peakHour = {}; site.forEach(function (x) { const k = x.site_id + '|' + ds(x.hour_start).slice(0, 7); if (!peakHour[k] || Number(x.peak_import_kw) > Number(peakHour[k].peak_import_kw)) peakHour[k] = x; });
  const use = await db.query('SELECT u.greenhouse_id, g.site_id, u.hour_start, u.end_use, u.kwh FROM energy_use_hourly u JOIN greenhouses g ON g.id=u.greenhouse_id WHERE u.hour_start BETWEEN ? AND ?', [p.a, p.b]);
  const ghs = await db.query('SELECT id, code, name, area_m2 FROM greenhouses ORDER BY code');
  const gh = {}; const hourLoad = {};
  use.forEach(function (x) {
    const h = hs(x.hour_start); const s = sh[x.site_id + '|' + h]; const k = Number(x.kwh);
    const g = gh[x.greenhouse_id] = gh[x.greenhouse_id] || { kwh: 0, energy_cost: 0, demand_cost: 0, uses: {} };
    g.kwh += k; const c = s && Number(s.load_kwh) > 0 ? k * Number(s.cost) / Number(s.load_kwh) : 0; g.energy_cost += c; g.uses[x.end_use] = (g.uses[x.end_use] || 0) + c;
    const pk = peakHour[x.site_id + '|' + ds(x.hour_start).slice(0, 7)];
    if (pk && hs(pk.hour_start) === h) { (hourLoad[h] = hourLoad[h] || {})[x.greenhouse_id] = ((hourLoad[h] || {})[x.greenhouse_id] || 0) + k; }
  });
  Object.keys(peakHour).forEach(function (k) {
    const pk = peakHour[k]; const h = hs(pk.hour_start); const loads = hourLoad[h] || {}; const tot = Object.keys(loads).reduce(function (s, g) { return s + loads[g]; }, 0);
    // pro rata to the days of the month inside the period
    const m = k.split('|')[1]; const dim = new Date(Number(m.slice(0, 4)), Number(m.slice(5, 7)), 0).getDate();
    const inside = Array.from({ length: dim }, function (_, i) { return m + '-' + pad(i + 1); }).filter(function (d) { return d >= p.from && d <= p.to; }).length;
    const charge = Number(pk.peak_import_kw) * rate * inside / dim;
    Object.keys(loads).forEach(function (g) { if (gh[g]) gh[g].demand_cost += tot ? charge * loads[g] / tot : 0; });
  });
  const rows = ghs.filter(function (g) { return gh[g.id]; }).map(function (g) {
    const x = gh[g.id]; const total = x.energy_cost + x.demand_cost;
    const o = { greenhouse_id: g.id, code: g.code, name: g.name, kwh: r1(x.kwh), energy_cost: r2(x.energy_cost), demand_cost: r2(x.demand_cost), total_cost: r2(total), cost_per_kwh: x.kwh ? r2(total / x.kwh) : null, cost_per_m2: g.area_m2 ? r2(total / Number(g.area_m2)) : null };
    USES.forEach(function (u) { o[u] = r2(x.uses[u] || 0); }); return o;
  });
  // batches: greenhouse cost by bed area x days the batch held the bed inside the period
  const plantings = await db.query("SELECT pr.batch_id, b.batch_no, b.greenhouse_id, c.name_en AS crop_name, gb.length_m * gb.width_m AS area, GREATEST(pr.planted_on, ?) AS a, LEAST(COALESCE(pr.removed_on, ?), ?) AS z FROM planting_records pr JOIN growing_beds gb ON gb.id=pr.bed_id JOIN batches b ON b.id=pr.batch_id LEFT JOIN crops c ON c.id=b.crop_id WHERE pr.planted_on <= ? AND (pr.removed_on IS NULL OR pr.removed_on >= ?)", [p.from, p.to, p.to, p.to, p.from]);
  const ghArea = {}; (await db.query('SELECT greenhouse_id, SUM(length_m * width_m) AS a FROM growing_beds GROUP BY greenhouse_id')).forEach(function (x) { ghArea[x.greenhouse_id] = Number(x.a); });
  const bat = {};
  plantings.forEach(function (x) {
    const days = Math.max(0, Math.round((new Date(ds(x.z)) - new Date(ds(x.a))) / 864e5) + 1); if (!days || !gh[x.greenhouse_id]) return;
    const share = Number(x.area || 0) * days / Math.max(1, (ghArea[x.greenhouse_id] || 0) * p.days);
    const g = gh[x.greenhouse_id]; const b = bat[x.batch_id] = bat[x.batch_id] || { batch_id: x.batch_id, batch_no: x.batch_no, crop_name: x.crop_name, greenhouse_id: x.greenhouse_id, bed_m2_days: 0, kwh: 0, cost: 0 };
    b.bed_m2_days += Number(x.area || 0) * days; b.kwh += g.kwh * share; b.cost += (g.energy_cost + g.demand_cost) * share;
  });
  const batches = Object.keys(bat).map(function (k) { const b = bat[k]; const g = ghs.filter(function (x) { return x.id === b.greenhouse_id; })[0]; return { batch_id: b.batch_id, batch_no: b.batch_no, crop_name: b.crop_name, greenhouse_code: g ? g.code : null, bed_m2_days: Math.round(b.bed_m2_days), kwh: r1(b.kwh), cost: r2(b.cost) }; }).sort(function (a, b) { return b.cost - a.cost; });
  const allocated = batches.reduce(function (s, b) { return s + b.cost; }, 0); const total = rows.reduce(function (s, g) { return s + g.total_cost; }, 0);
  return { from: p.from, to: p.to, rows: rows, total_cost: r2(total), batches: batches, batch_cost: r2(allocated), unallocated_cost: r2(total - allocated), demand_charge_per_kw: rate || null,
    note: 'Each greenhouse pays the site\'s net cost of every hour (grid import at tariff less export, after solar and battery) in proportion to its kWh in that hour, plus the monthly demand charge in proportion to its load in the peak hour. Batches carry their greenhouse\'s cost by bed area × days; empty beds stay unallocated.' };
});

// ------------------------------------------------------------------ efficiency
r.get('/energy/efficiency', requirePerm('climate:read'), async function (req) {
  const p = period(req.query, 90);
  const st = await balance.settingsMap(db.query); const base = Number(st['energy.hdd_base_c'] || 18);
  const tmean = await outdoorMean();
  const ghs = await db.query('SELECT id, code, name, area_m2 FROM greenhouses ORDER BY code');
  const daily = await db.query('SELECT u.greenhouse_id, DATE(u.hour_start) AS d, SUM(u.kwh) AS kwh, SUM(CASE WHEN u.end_use=\'heating\' THEN u.kwh ELSE 0 END) AS heat, SUM(CASE WHEN u.end_use=\'lighting\' THEN u.kwh ELSE 0 END) AS light FROM energy_use_hourly u WHERE u.hour_start BETWEEN ? AND ? GROUP BY u.greenhouse_id, DATE(u.hour_start)', [p.a, p.b]);
  const yields = await db.query('SELECT b.greenhouse_id, SUM(h.quantity_kg) AS kg FROM harvest_records h JOIN batches b ON b.id=h.batch_id WHERE h.harvested_on BETWEEN ? AND ? GROUP BY b.greenhouse_id', [p.from, p.to]);
  const months = {};
  const rows = ghs.map(function (g) {
    const dd = daily.filter(function (x) { return x.greenhouse_id === g.id; });
    if (!dd.length) return null;
    let kwh = 0, heat = 0, light = 0, hdd = 0;
    // heating vs degree-days: least squares heat = a + b x HDD over the days
    let sx = 0, sy = 0, sxx = 0, sxy = 0, n = 0;
    dd.forEach(function (x) {
      const d = ds(x.d); const k = Number(x.kwh), h = Number(x.heat); const dd1 = Math.max(0, base - tmean(d));
      kwh += k; heat += h; light += Number(x.light); hdd += dd1; sx += dd1; sy += h; sxx += dd1 * dd1; sxy += dd1 * h; n++;
      const m = months[d.slice(0, 7)] = months[d.slice(0, 7)] || {}; m[g.code] = (m[g.code] || 0) + k; m['#' + g.code] = (m['#' + g.code] || 0) + 1;
    });
    const slope = n > 2 && (n * sxx - sx * sx) > 1e-9 ? (n * sxy - sx * sy) / (n * sxx - sx * sx) : null;
    const y = yields.filter(function (x) { return x.greenhouse_id === g.id; })[0]; const kg = y ? Number(y.kg) : 0; const area = Number(g.area_m2 || 0);
    return { greenhouse_id: g.id, code: g.code, name: g.name, days: n, kwh: r1(kwh), kwh_m2: area ? r2(kwh / area) : null, kwh_m2_day: area ? r2(kwh / area / n) : null, yield_kg: r1(kg), kwh_per_kg: kg ? r2(kwh / kg) : null,
      heating_pct: kwh ? r1(100 * heat / kwh) : null, lighting_pct: kwh ? r1(100 * light / kwh) : null, hdd: r1(hdd), heat_kwh_per_hdd: hdd ? r1(heat / hdd) : null, heat_kwh_per_hdd_m2: hdd && area ? Math.round(1e4 * heat / hdd / area) / 1e4 : null, heat_slope: r1(slope) };
  }).filter(Boolean);
  const best = function (k) { const v = rows.filter(function (x) { return x[k] !== null; }); return v.length ? v.reduce(function (a, x) { return x[k] < a[k] ? x : a; }).code : null; };
  return { from: p.from, to: p.to, hdd_base_c: base, rows: rows, best: { kwh_m2_day: best('kwh_m2_day'), kwh_per_kg: best('kwh_per_kg'), heat_kwh_per_hdd_m2: best('heat_kwh_per_hdd_m2') },
    monthly: Object.keys(months).sort().map(function (m) { const o = { month: m }; ghs.forEach(function (g) { const area = Number(g.area_m2 || 0); o[g.code] = months[m][g.code] !== undefined && area ? Math.round(1000 * months[m][g.code] / area / months[m]['#' + g.code]) / 1000 : null; }); return o; }),
    note: 'Degree-days from the outdoor model (base ' + base + ' °C). Heating per degree-day per m² compares greenhouses of different size and weather; kWh per kg depends on what was harvested in the period.' };
});

// ------------------------------------------------------------------ forecast
/** Daily site consumption: least squares on heating degree-days (outdoor model) fitted on past days, then the next days. */
r.get('/energy/forecast', requirePerm('climate:read'), async function (req) {
  const site = await siteOf(req.query); if (!site) return { site: null };
  const days = coerce('days', { type: 'int', min: 1 }, req.query.days) || 7; if (days > 31) throw bad('At most 31 days', { field: 'days' });
  const st = await balance.settingsMap(db.query); const base = Number(st['energy.hdd_base_c'] || 18); const tmean = await outdoorMean();
  const today = db.today();
  const hist = (await db.query('SELECT DATE(hour_start) AS d, COUNT(*) AS n, SUM(load_kwh) AS kwh, SUM(pv_kwh) AS pv, SUM(cost) AS cost, SUM(import_kwh) AS imp FROM energy_site_hourly WHERE site_id=? AND closed=1 AND hour_start >= ? AND hour_start < ? GROUP BY DATE(hour_start) HAVING n >= 23 ORDER BY d', [site.id, addDays(today, -90) + ' 00:00:00', today + ' 00:00:00'])).map(function (x) { const d = ds(x.d); return { date: d, kwh: Number(x.kwh), pv: Number(x.pv), cost: Number(x.cost), imp: Number(x.imp), hdd: Math.max(0, base - tmean(d)), dow: new Date(d + 'T12:00:00').getDay() }; });
  if (hist.length < 14) return { site: site, enough: false, history: hist.length, note: 'Needs at least 14 complete days of metered history.' };
  const fit = function (set) {
    const n = set.length; const sx = set.reduce(function (s, x) { return s + x.hdd; }, 0), sy = set.reduce(function (s, x) { return s + x.kwh; }, 0);
    const sxx = set.reduce(function (s, x) { return s + x.hdd * x.hdd; }, 0), sxy = set.reduce(function (s, x) { return s + x.hdd * x.kwh; }, 0);
    const den = n * sxx - sx * sx; const b = Math.abs(den) > 1e-9 ? (n * sxy - sx * sy) / den : 0; const a = (sy - b * sx) / n;
    return { a: a, b: b };
  };
  const m = fit(hist); const mean = hist.reduce(function (s, x) { return s + x.kwh; }, 0) / hist.length;
  const ssr = hist.reduce(function (s, x) { const e = x.kwh - (m.a + m.b * x.hdd); return s + e * e; }, 0); const sst = hist.reduce(function (s, x) { return s + (x.kwh - mean) * (x.kwh - mean); }, 0);
  // backtest: fit without the last 14 days, predict them
  const train = hist.slice(0, -14), test = hist.slice(-14); const mb = train.length >= 7 ? fit(train) : m;
  const mape = test.reduce(function (s, x) { return s + Math.abs(x.kwh - (mb.a + mb.b * x.hdd)) / Math.max(x.kwh, 1); }, 0) / test.length * 100;
  // band width from the model's error over the last 30 days (older days drift with season and crop changes)
  const recent = hist.slice(-30); const sd = Math.sqrt(recent.reduce(function (s, x) { const e = x.kwh - (m.a + m.b * x.hdd); return s + e * e; }, 0) / Math.max(1, recent.length - 1));
  const pvRatio = (function () { const last = hist.slice(-30); const pv = last.reduce(function (s, x) { return s + x.pv; }, 0); return { avg: pv / last.length }; })();
  const costPerKwh = (function () { const last = hist.slice(-30); const c = last.reduce(function (s, x) { return s + x.cost; }, 0), k = last.reduce(function (s, x) { return s + x.kwh; }, 0); return k ? c / k : null; })();
  const out = [];
  for (let i = 0; i < days; i++) { const d = addDays(today, i); const hdd = Math.max(0, base - tmean(d)); const kwh = m.a + m.b * hdd; out.push({ date: d, outdoor_c: r1(tmean(d)), hdd: r1(hdd), kwh: r1(kwh), low: r1(kwh - 1.96 * sd), high: r1(kwh + 1.96 * sd), pv_kwh: r1(pvRatio.avg), net_cost: costPerKwh === null ? null : r2(kwh * costPerKwh) }); }
  return { site: site, enough: true, model: { intercept_kwh: r1(m.a), kwh_per_hdd: r1(m.b), r2: sst ? r2(1 - ssr / sst) : null, mape_14d_pct: r1(mape), days_fitted: hist.length, sd_kwh: r1(sd) },
    history: hist.slice(-30).map(function (x) { return { date: x.date, kwh: r1(x.kwh), fitted: r1(m.a + m.b * x.hdd), hdd: r1(x.hdd) }; }), forecast: out,
    note: 'Forecast = base load + kWh per heating degree-day × degree-days from the outdoor model (seasonal normal, not a weather forecast). The band is ±1.96 × the model error over the last 30 days; PV is the 30-day average; cost uses the last 30 days\' net cost per kWh.' };
});

module.exports = { router: r };
