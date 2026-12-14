'use strict';
/**
 * Scenario analysis over the greenhouse model.
 *
 * A scenario runs the lumped greenhouse model (simModel.js, noise off) for 1-14 days under the greenhouse's own
 * automation rules, decided by the same code as the live engine (control.js: hysteresis, tracked targets, DLI
 * schedule, CO2 inhibit), with the engine's anti-short-cycling dwell and heater/cooling interlock. The outdoor
 * climate comes from the site's outdoor model, optionally shifted (warmer / colder, brighter / duller). Targets can be
 * shifted within the crop's range, rule groups disabled and the tariff changed. Each run reports:
 *   energy (kWh, per actuator), cost under the time-of-use tariff, CO2 gas, climate compliance against the crop's
 *   range, the DLI achieved, and the crop model's growth of the batches in the greenhouse (lib/cropModel.js), valued
 *   at the produce price. Everything is model output (source 'model'), never a measurement.
 */
const db = require('../db');
const control = require('./control');
const targets = require('./targets');
const { GreenhouseSim, POWER_KW, normalizeOutdoor } = require('./simModel');
const cropModel = require('../lib/cropModel');

const round = function (v, d) { if (v === null || v === undefined || !isFinite(v)) return null; const f = Math.pow(10, d === undefined ? 2 : d); return Math.round(v * f) / f; };
const pad = function (n) { return String(n).padStart(2, '0'); };
const dayStr = function (t) { return t.getFullYear() + '-' + pad(t.getMonth() + 1) + '-' + pad(t.getDate()); };

/** Parse a tariff [{from, to, price}] (hours 0-24) into 24 hourly prices; throws on a bad tariff. */
function hourlyPrices(tariff) {
  let t = tariff;
  if (typeof t === 'string') { try { t = JSON.parse(t); } catch (e) { throw new Error('Tariff must be JSON [{"from":0,"to":7,"price":0.35}, ...]'); } }
  if (!Array.isArray(t) || !t.length) throw new Error('Tariff must be a list of {from, to, price}');
  const p = new Array(24).fill(null);
  t.forEach(function (b) {
    const f = Number(b.from), to = Number(b.to), pr = Number(b.price);
    if (!(f >= 0 && to <= 24 && f < to && pr >= 0 && isFinite(pr))) throw new Error('Tariff band ' + JSON.stringify(b) + ': need 0 <= from < to <= 24 and price >= 0');
    for (let h = Math.floor(f); h < Math.ceil(to); h++) p[h] = pr;
  });
  if (p.some(function (x) { return x === null; })) throw new Error('Tariff must cover all 24 hours');
  return p;
}

async function settings() {
  const o = {};
  (await db.query("SELECT skey, svalue FROM settings WHERE skey LIKE 'energy.%' OR skey LIKE 'control.%' OR skey IN ('sim.outdoor','cps.climate_good_pct')")).forEach(function (x) { o[x.skey] = x.svalue; });
  return o;
}

/**
 * Everything a run needs for one greenhouse, loaded once (the optimiser runs many candidates on one context).
 * target: the live target (engine) or a fresh computation; batches: crop-model state of the batches growing there.
 */
async function context(ghId, opts) {
  opts = opts || {};
  const gh = await db.one('SELECT g.*, cp.temp_min AS p_temp_min, cp.temp_max AS p_temp_max FROM greenhouses g LEFT JOIN climate_profiles cp ON cp.id=g.climate_profile_id WHERE g.id=?', [ghId]);
  if (!gh) { const e = new Error('Greenhouse not found'); e.status = 404; throw e; }
  const st = await settings();
  const engine = require('./engine');
  let target = engine.state.targets && engine.state.targets[ghId];
  if (!target) target = (await targets.compute())[ghId];
  const rules = await db.query('SELECT * FROM automation_rules WHERE greenhouse_id=? AND enabled=1 ORDER BY priority, id', [ghId]);
  const devs = await db.query("SELECT subtype, state, status FROM devices WHERE greenhouse_id=? AND device_type='actuator'", [ghId]);
  const levels = {}; const present = {};
  devs.forEach(function (d) { present[d.subtype] = true; if (d.status === 'online') levels[d.subtype] = Math.max(levels[d.subtype] || 0, engine.levelOf(d.state)); });
  const cm = await cropModel.growing(null);
  const batches = cm.rows.filter(function (b) { return String(b.greenhouse_id) === String(ghId); });
  let goodPct = Number(st['cps.climate_good_pct']); if (!(goodPct > 0 && goodPct <= 100)) goodPct = 90;
  return { gh: gh, target: Object.assign({}, target || {}), rules: rules, levels: levels, present: present, batches: batches, ctl: control.optionsFrom(Object.keys(st).map(function (k) { return { skey: k, svalue: st[k] }; })),
    outdoor: normalizeOutdoor(st['sim.outdoor'] || {}, false), prices: hourlyPrices(opts.tariff || st['energy.tariff'] || '[{"from":0,"to":24,"price":0.7}]'),
    co2PriceKg: Number(st['energy.co2_price_kg']) || 0, co2KgH: Number(st['energy.co2_kg_h']) || 0, valueKg: Number(st['energy.produce_value_kg']) || 0,
    dwellS: Number(st['control.min_dwell_s']) >= 0 ? Math.min(3600, Number(st['control.min_dwell_s'])) : 300, goodPct: goodPct };
}

const SHIFTABLE = ['temp_min', 'temp_max', 'hum_min', 'hum_max', 'dli_target', 'co2_min', 'co2_max', 'lights_start', 'photoperiod_h'];

/**
 * Run one scenario on a context. sc: { start (Date|ISO), days, dt, outdoor: {temp_delta, lux_factor, humidity},
 * target: {field: delta}, disable: [subtype], tariff (prices array) }. Synchronous; ~1 ms per simulated hour.
 */
function run(ctx, sc) {
  sc = sc || {};
  const days = Math.max(1, Math.min(14, Math.round(Number(sc.days) || 1)));
  const dt = Math.max(15, Math.min(300, Number(sc.dt) || 60));
  let start = sc.start ? new Date(sc.start) : null;
  if (!start || isNaN(start.getTime())) { start = new Date(); start.setHours(24, 0, 0, 0); }
  const prices = sc.prices || ctx.prices;
  const od = sc.outdoor || {};
  const base = ctx.target; const t = Object.assign({}, base);
  const tdelta = sc.target || {};
  SHIFTABLE.forEach(function (f) { const d = Number(tdelta[f]); if (d && t[f] !== null && t[f] !== undefined) t[f] = Number(t[f]) + d; });
  if (t.lights_start !== null && t.lights_start !== undefined) t.lights_start = ((t.lights_start % 24) + 24) % 24;
  const disabled = sc.disable || [];
  const rules = ctx.rules.filter(function (r) { return disabled.indexOf(r.target_subtype) < 0; });

  const sim = new GreenhouseSim(ctx.gh, Object.assign({}, ctx.outdoor, od.humidity !== undefined && od.humidity !== null && od.humidity !== '' ? { humidity: Number(od.humidity) } : {}));
  sim.noise = 0;
  const outside = sim.outside.bind(sim); const tD = Number(od.temp_delta) || 0; const lF = od.lux_factor === undefined || od.lux_factor === null || od.lux_factor === '' ? 1 : Math.max(0, Number(od.lux_factor));
  sim.outside = function (now) { const o = outside(now); o.temp += tD; o.light *= lF; return o; };
  // Start inside the target band (2 h warm-up under a simple thermostat, as the engine does on start)
  const lo = base.temp_min !== null && base.temp_min !== undefined ? Number(base.temp_min) : 18, hi = base.temp_max !== null && base.temp_max !== undefined ? Number(base.temp_max) : 26;
  sim.s.temperature = (lo + hi) / 2; sim.s.humidity = Math.min((base.hum_max || 85) - 5, 75); sim.s.co2 = 450;
  for (let i = 0; i < 120; i++) { const T = sim.s.temperature; sim.step(60, { heater: T < lo + 1 ? 1 : 0, ventilation_fan: T > hi - 1 ? 1 : 0, circulation_fan: 1 }, new Date(start.getTime() - (120 - i) * 60000)); }
  sim.energyKwh = 0; sim.heatingKwh = 0;

  const levels = Object.assign({}, ctx.levels);
  ['heater', 'cooling_pad', 'grow_light', 'co2_doser', 'ventilation_fan', 'roof_vent', 'dehumidifier', 'irrigation_pump', 'fertigation_pump', 'valve'].forEach(function (k) { levels[k] = 0; });
  if (ctx.present.circulation_fan && levels.circulation_fan === undefined) levels.circulation_fan = 1;
  const lastSwitch = {};
  const steps = Math.round(days * 86400 / dt);
  const byAct = {}; let kwh = 0, cost = 0, co2Kg = 0;
  let inT = 0, inH = 0, nT = 0, nH = 0, co2Ok = 0, co2N = 0, switches = 0;
  const daily = {}; const hourly = [];
  let dli = 0, curDay = dayStr(start);
  let hAcc = null;
  for (let i = 0; i < steps; i++) {
    const now = new Date(start.getTime() + i * dt * 1000);
    const dStr = dayStr(now);
    if (dStr !== curDay) { curDay = dStr; dli = 0; }
    const s = sim.s;
    const env = { temperature: { value: s.temperature }, humidity: { value: s.humidity }, co2: { value: s.co2 }, light: { value: s.light }, soil_moisture: { value: s.soil_moisture } };
    dli += s.light * ctx.ctl.lux_to_ppfd * dt / 1e6;
    const envD = control.withDerived(env, t, dli, now, ctx.ctl);
    const dec = control.decide(rules, envD, t, levels, ctx.ctl);
    Object.keys(dec).forEach(function (st) {
      const g = dec[st]; if (!g.active && !g.allReleased) return;
      if (lastSwitch[st] !== undefined && (i - lastSwitch[st]) * dt < ctx.dwellS) return;
      const c = control.commandOf(g);
      if ((levels[st] || 0) === c.level) return;
      if (c.level > 0 && st === 'heater' && (levels.cooling_pad || 0) > 0) return;      // interlock
      if (c.level > 0 && st === 'cooling_pad' && (levels.heater || 0) > 0) return;
      levels[st] = c.level; lastSwitch[st] = i; switches++;
    });
    sim.step(dt, levels, now);
    // energy & cost
    const price = prices[now.getHours()];
    let kw = 2; Object.keys(POWER_KW).forEach(function (k) { const v = (levels[k] || 0) * POWER_KW[k]; if (v) { byAct[k] = (byAct[k] || 0) + v * dt / 3600; kw += v; } });
    byAct.base = (byAct.base || 0) + 2 * dt / 3600;
    kwh += kw * dt / 3600; cost += kw * dt / 3600 * price;
    co2Kg += (levels.co2_doser || 0) * ctx.co2KgH * dt / 3600;
    // compliance against the crop's (unshifted) range
    if (base.temp_min !== null && base.temp_min !== undefined) { nT++; if (s.temperature >= Number(base.temp_min) && s.temperature <= Number(base.temp_max)) inT++; }
    if (base.hum_max !== null && base.hum_max !== undefined) { nH++; if (s.humidity <= Number(base.hum_max) && (base.hum_min === null || base.hum_min === undefined || s.humidity >= Number(base.hum_min))) inH++; }
    if (base.co2_min !== null && base.co2_min !== undefined && s.light > ctx.ctl.co2_min_lux) { co2N++; if (s.co2 >= Number(base.co2_min) - 50) co2Ok++; }
    const d = daily[dStr] = daily[dStr] || { day: dStr, t: 0, co2: 0, n: 0, dli: 0, kwh: 0, cost: 0 };
    d.t += s.temperature; d.co2 += s.co2; d.n++; d.dli = dli; d.kwh += kw * dt / 3600; d.cost += kw * dt / 3600 * price;
    // hourly series
    const hk = dStr + ' ' + pad(now.getHours());
    if (!hAcc || hAcc.k !== hk) { if (hAcc) hourly.push(hAcc.out()); hAcc = { k: hk, n: 0, t: 0, rh: 0, co2: 0, lux: 0, kwh: 0, cost: 0, lv: {}, price: price,
      out: function () { const self = this; const lv = {}; Object.keys(self.lv).forEach(function (k) { lv[k] = round(self.lv[k] / self.n, 2); }); return { hour: self.k + ':00', t: round(self.t / self.n, 2), rh: round(self.rh / self.n, 1), co2: round(self.co2 / self.n, 0), lux: round(self.lux / self.n, 0), dli: round(self.dli, 2), kwh: round(self.kwh, 2), cost: round(self.cost, 2), price: self.price, levels: lv }; } }; }
    hAcc.n++; hAcc.t += s.temperature; hAcc.rh += s.humidity; hAcc.co2 += s.co2; hAcc.lux += s.light; hAcc.kwh += kw * dt / 3600; hAcc.cost += kw * dt / 3600 * price; hAcc.dli = dli;
    ['heater', 'ventilation_fan', 'roof_vent', 'cooling_pad', 'shade_curtain', 'grow_light', 'co2_doser', 'dehumidifier'].forEach(function (k) { hAcc.lv[k] = (hAcc.lv[k] || 0) + (levels[k] || 0); });
  }
  if (hAcc) hourly.push(hAcc.out());
  // Crop growth of the batches in the greenhouse, day by day
  const dayList = Object.keys(daily).sort().map(function (k) { const d = daily[k]; return { day: k, t_mean: round(d.t / d.n, 2), co2_mean: round(d.co2 / d.n, 0), dli: round(d.dli, 2), full: d.n * dt >= 86400 - dt, kwh: round(d.kwh, 1), cost: round(d.cost, 2) }; });
  let kgTotal = 0; const crops = [];
  ctx.batches.forEach(function (b) {
    let state = { dm: b.state.dm, lai: b.state.lai }; let kg = 0;
    dayList.forEach(function (d) { const frac = d.full ? 1 : 0.5; const g = cropModel.dailyGain(b.params, state, { day: d.day, dli: d.dli, t: d.t_mean, co2: d.co2_mean, lo: base.temp_min, hi: base.temp_max }); state = g.state; kg += g.kg_m2 * frac; });
    const area = b.area_m2 || 0; kgTotal += kg * area;
    crops.push({ batch_no: b.batch_no, crop: b.crop_name, area_m2: area, gain_kg_m2: round(kg, 4), gain_kg: round(kg * area, 2) });
  });
  const value = kgTotal * ctx.valueKg; const co2Cost = co2Kg * ctx.co2PriceKg;
  const dliTarget = t.dli_target !== null && t.dli_target !== undefined ? Number(t.dli_target) : null;
  const fullDays = dayList.filter(function (d) { return d.full; });
  return {
    days: days, start: start.toISOString(), dt: dt, applied_target: SHIFTABLE.reduce(function (o, f) { o[f] = t[f] === undefined ? null : round(t[f], 2); return o; }, {}),
    energy_kwh: round(kwh, 1), by_actuator: Object.keys(byAct).reduce(function (o, k) { o[k] = round(byAct[k], 1); return o; }, {}), heating_kwh: round(byAct.heater || 0, 1), lighting_kwh: round(byAct.grow_light || 0, 1),
    energy_cost: round(cost, 2), co2_kg: round(co2Kg, 2), co2_cost: round(co2Cost, 2), total_cost: round(cost + co2Cost, 2),
    compliance: { temp_pct: nT ? round(100 * inT / nT, 1) : null, hum_pct: nH ? round(100 * inH / nH, 1) : null, co2_pct: co2N ? round(100 * co2Ok / co2N, 1) : null },
    dli: { target: dliTarget === null ? null : round(dliTarget, 2), mean: fullDays.length ? round(fullDays.reduce(function (a, d) { return a + d.dli; }, 0) / fullDays.length, 2) : null },
    switches: switches, crop: { gain_kg: round(kgTotal, 2), value: round(value, 2), batches: crops }, net: round(value - cost - co2Cost, 2),
    daily: dayList, hourly: hourly, source: 'model'
  };
}

function summary(a) { return { energy_kwh: a.energy_kwh, total_cost: a.total_cost, temp_pct: a.compliance.temp_pct, hum_pct: a.compliance.hum_pct, dli: a.dli.mean, gain_kg: a.crop.gain_kg, net: a.net }; }
/** Scenario against the baseline over the same days: both runs, their summaries and the difference. */
function compare(ctx, inp) {
  const base = run(ctx, { start: inp.start, days: inp.days });
  const alt = run(ctx, { start: inp.start, days: inp.days, outdoor: inp.outdoor, target: inp.target, disable: inp.disable });
  const delta = {}; const sb = summary(base), sa = summary(alt);
  Object.keys(sb).forEach(function (k) { delta[k] = sa[k] === null || sb[k] === null ? null : Math.round((sa[k] - sb[k]) * 100) / 100; });
  return { baseline: base, scenario: alt, summary: { baseline: sb, scenario: sa, delta: delta }, source: 'model' };
}
/** Store a compared scenario (scenario_runs kind 'scenario'). */
function save(ctx, name, inp, result, userId) {
  const start = inp.start instanceof Date ? inp.start.toISOString() : inp.start;
  return db.query("INSERT INTO scenario_runs (kind, name, greenhouse_id, params, result, created_by) VALUES ('scenario', ?, ?, ?, ?, ?)", [String(name).slice(0, 150), ctx.gh.id, JSON.stringify(Object.assign({}, inp, { start: start })), JSON.stringify(result), userId || null]);
}

module.exports = { context: context, run: run, compare: compare, save: save, summary: summary, hourlyPrices: hourlyPrices, SHIFTABLE: SHIFTABLE, settings: settings };
