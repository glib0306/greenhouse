'use strict';
/**
 * Energy optimisation: energy-aware choice of the control targets within the crop's stage ranges.
 *
 * For a greenhouse, candidate target settings are simulated over the next day with the greenhouse model
 * (scenario.js, same rules and decisions as the live engine):
 *   heating margin   temp_min + 0 / 0.5 / 1 / 1.5 C        (heat earlier = fewer excursions, more energy)
 *   venting margin   temp_max - 0 / 1 / 2 C                (vent / shade / cool earlier)
 *   light            DLI target x 1 / 0.925 / 0.85         (bounded by energy.max_dli_cut_pct)
 *   lighting window  the configured start, or the start with the cheapest tariff over the photoperiod
 *   CO2              co2_min + 0 / +150 ppm (within co2_max)
 * Every setting stays inside the crop's range: the margins only move the switching points inwards.
 * Objective: energy cost + CO2 gas cost - value of the crop growth (crop model x produce price), subject to
 * temperature compliance >= cps.climate_good_pct (or no worse than the configured targets when those miss it).
 * The best candidate can be applied as 26-hour corrections (climate_adjustments, source 'energy:opt'), which
 * targets.js adds to the greenhouse's target like the pest corrections; with energy.auto_apply the optimiser runs
 * once a day at energy.optimise_hour for every greenhouse in automatic mode.
 */
const db = require('../db');
const scenario = require('./scenario');

const round = function (v, d) { if (v === null || v === undefined || !isFinite(v)) return null; const f = Math.pow(10, d === undefined ? 2 : d); return Math.round(v * f) / f; };
const tick = function () { return new Promise(function (r) { setImmediate(r); }); };
const SOURCE = 'energy:opt';

/** Lighting start hour with the lowest mean price over the photoperiod. */
function cheapestStart(prices, pp) {
  let best = 0, bestP = Infinity;
  for (let s = 0; s < 24; s++) { let p = 0; for (let h = 0; h < Math.round(pp); h++) p += prices[(s + h) % 24]; if (p < bestP - 1e-9) { bestP = p; best = s; } }
  return best;
}

/** The target without the optimiser's own active corrections (so a re-run starts from the crop's target). */
async function baseTarget(ctx) {
  const adj = await db.query('SELECT field, delta FROM climate_adjustments WHERE greenhouse_id=? AND source_code=? AND expires_at > NOW()', [ctx.gh.id, SOURCE]);
  const t = Object.assign({}, ctx.target);
  adj.forEach(function (a) { if (t[a.field] !== null && t[a.field] !== undefined) t[a.field] = Number(t[a.field]) - Number(a.delta); });
  if (t.lights_start !== null && t.lights_start !== undefined) t.lights_start = ((t.lights_start % 24) + 24) % 24;
  return t;
}

async function optimise(ghId, opts) {
  opts = opts || {};
  const ctx = await scenario.context(ghId, { tariff: opts.tariff });
  ctx.target = await baseTarget(ctx);
  const t = ctx.target;
  if (t.temp_min === null || t.temp_min === undefined) return { greenhouse_id: ghId, code: ctx.gh.code, skipped: 'no climate target' };
  const st = await scenario.settings();
  const maxCut = Math.max(0, Math.min(50, Number(st['energy.max_dli_cut_pct']) || 0)) / 100;
  const span = Number(t.temp_max) - Number(t.temp_min);
  const heat = [0, 0.5, 1, 1.5].filter(function (x) { return x <= span / 3; });
  const vent = [0, 1, 2].filter(function (x) { return x <= span / 3; });
  const dli = t.dli_target ? [0, 0.075, 0.15].filter(function (x) { return x <= maxCut + 1e-9; }) : [0];
  const pp = Number(t.photoperiod_h) || 16; const cheap = cheapestStart(ctx.prices, pp);
  const starts = t.dli_target && cheap !== Math.round(Number(t.lights_start)) ? [0, ((cheap - Number(t.lights_start) + 36) % 24) - 12] : [0];
  const co2 = t.co2_min !== null && t.co2_min !== undefined && ctx.present.co2_doser ? [0, 150].filter(function (x) { return t.co2_max === null || t.co2_max === undefined || Number(t.co2_min) + x <= Number(t.co2_max); }) : [0];
  const start = opts.start ? new Date(opts.start) : (function () { const d = new Date(); d.setHours(24, 0, 0, 0); return d; })();
  const cands = [];
  heat.forEach(function (h) { vent.forEach(function (v) { dli.forEach(function (c) { starts.forEach(function (s) { co2.forEach(function (k) { cands.push({ temp_min: h, temp_max: -v, dli_target: c ? -round(Number(t.dli_target) * c, 2) : 0, lights_start: s, co2_min: k }); }); }); }); }); });
  const results = [];
  for (let i = 0; i < cands.length; i++) {
    const r = scenario.run(ctx, { start: start, days: 1, dt: 60, target: cands[i] });
    results.push({ delta: cands[i], cost: r.total_cost, energy_kwh: r.energy_kwh, heating_kwh: r.heating_kwh, lighting_kwh: r.lighting_kwh, value: r.crop.value, gain_kg: r.crop.gain_kg,
      objective: round(r.total_cost - r.crop.value, 2), temp_pct: r.compliance.temp_pct, hum_pct: r.compliance.hum_pct, co2_pct: r.compliance.co2_pct, dli: r.dli.mean });
    if (i % 8 === 7) await tick(); // keep the API and the engine responsive
  }
  const baseline = results[0]; // all-zero deltas, configured lighting start
  const need = baseline.temp_pct !== null && baseline.temp_pct < ctx.goodPct ? baseline.temp_pct : ctx.goodPct;
  const feasible = results.filter(function (r) { return r.temp_pct === null || r.temp_pct >= need - 0.05; });
  const best = (feasible.length ? feasible : results).slice().sort(function (a, b) { return a.objective - b.objective || a.energy_kwh - b.energy_kwh; })[0];
  const out = { greenhouse_id: Number(ghId), code: ctx.gh.code, start: start.toISOString(), candidates: results.length, compliance_floor: need, base_target: scenario.SHIFTABLE.reduce(function (o, f) { o[f] = t[f] === undefined ? null : round(Number(t[f]), 2); return o; }, {}),
    cheapest_lights_start: cheap, baseline: baseline, best: best,
    savings: { cost: round(baseline.cost - best.cost, 2), energy_kwh: round(baseline.energy_kwh - best.energy_kwh, 1), objective: round(baseline.objective - best.objective, 2), pct: baseline.cost > 0 ? round(100 * (baseline.cost - best.cost) / baseline.cost, 1) : null },
    top: results.slice().sort(function (a, b) { return a.objective - b.objective; }).slice(0, 8), source: 'model' };
  if (opts.apply) out.applied = await apply(Number(ghId), best.delta, out);
  const ins = await db.query("INSERT INTO scenario_runs (kind, name, greenhouse_id, params, result, applied, created_by) VALUES ('optimiser', ?, ?, ?, ?, ?, ?)",
    [('Energy optimiser ' + ctx.gh.code + ' ' + start.toISOString().slice(0, 10)).slice(0, 150), ghId, JSON.stringify({ start: out.start, apply: !!opts.apply }), JSON.stringify(out), opts.apply ? 1 : 0, opts.userId || null]);
  out.id = ins.insertId;
  return out;
}

/** Write the chosen deltas as 26-hour corrections (zero deltas remove the field's correction). */
async function apply(ghId, delta, res) {
  const why = 'Energy optimiser: ' + (res.savings.cost > 0 ? 'saves ' + res.savings.cost + ' per day' : 'no cheaper setting') + ' at ' + (res.best.temp_pct === null ? '-' : res.best.temp_pct + ' %') + ' temperature compliance';
  const done = [];
  for (const f of Object.keys(delta)) {
    const d = round(Number(delta[f]), 2);
    if (!d) { await db.query('DELETE FROM climate_adjustments WHERE greenhouse_id=? AND field=? AND source_code=?', [ghId, f, SOURCE]); continue; }
    await db.query('INSERT INTO climate_adjustments (greenhouse_id, field, delta, source_code, reason, expires_at) VALUES (?,?,?,?,?, DATE_ADD(NOW(), INTERVAL 26 HOUR)) ON DUPLICATE KEY UPDATE delta=VALUES(delta), reason=VALUES(reason), expires_at=VALUES(expires_at)',
      [ghId, f, d, SOURCE, (why + ' (' + f + ' ' + (d > 0 ? '+' : '') + d + ')').slice(0, 255)]);
    done.push({ field: f, delta: d });
  }
  await db.query("INSERT INTO events (greenhouse_id, category, severity, message_en, message_zh) VALUES (?, 'energy', 'info', ?, ?)",
    [ghId, (res.code + ': ' + why + (done.length ? ' — ' + done.map(function (x) { return x.field + ' ' + (x.delta > 0 ? '+' : '') + x.delta; }).join(', ') : '')).slice(0, 255), (res.code + '：能耗优化 ' + (done.length ? done.map(function (x) { return x.field + ' ' + (x.delta > 0 ? '+' : '') + x.delta; }).join('，') : '保持当前目标')).slice(0, 255)]);
  require('./engine').requestTargets();
  return done;
}

/** Daily automatic run (energy.auto_apply) for greenhouses in automatic mode with something growing. */
let timer = null; let lastDay = null;
async function daily() {
  const st = await scenario.settings();
  if (st['energy.auto_apply'] !== 'true') return null;
  const hour = Number(st['energy.optimise_hour']); const now = new Date();
  if (!(now.getHours() === (isFinite(hour) ? hour : 22)) || lastDay === db.today()) return null;
  lastDay = db.today();
  const ghs = await db.query("SELECT g.id FROM greenhouses g JOIN climate_targets ct ON ct.greenhouse_id=g.id WHERE g.control_mode='auto' AND ct.crops > 0");
  const out = [];
  for (const g of ghs) { try { out.push(await optimise(g.id, { apply: true })); } catch (e) { console.error('[energy] optimiser ' + g.id + ':', e.message); } }
  return out;
}
function start() {
  if (timer) return;
  timer = setInterval(function () { daily().catch(function (e) { console.error('[energy]', e.message); }); }, 10 * 60000);
  if (timer.unref) timer.unref();
}

module.exports = { optimise: optimise, apply: apply, cheapestStart: cheapestStart, daily: daily, start: start, SOURCE: SOURCE };
