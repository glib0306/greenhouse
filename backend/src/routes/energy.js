'use strict';
/**
 * Biological and energy models API:
 *   /light-plan          PAR / DLI of each greenhouse against its stage target (live, from the engine)
 *   /energy/*            tariff, today's energy and the energy optimiser (energy-aware targets within the stage ranges)
 *   /scenarios/*         scenario analysis over the greenhouse model
 *   /crop-model/*        mechanistic crop model (LUE) of the growing batches, and its calibration to harvests
 *   /system/cache        statistics of the value-chain / AI cache
 * Everything here except /light-plan is model output and labelled source 'model'.
 */
const { Router, bad, notFound } = require('../lib/http');
const { requirePerm, audit } = require('../lib/auth');
const db = require('../db');
const engine = require('../cps/engine');
const scenario = require('../cps/scenario');
const energy = require('../cps/energy');
const cropModel = require('../lib/cropModel');
const cache = require('../lib/cache');

const r = new Router();
const parse = function (s) { try { return JSON.parse(s); } catch (e) { return null; } };

r.get('/light-plan', requirePerm('climate:read'), async function () {
  const t = engine.state.targets || {}; const d = engine.state.derived || {};
  return { rows: Object.keys(engine.state.greenhouses).map(function (id) {
    const g = engine.state.greenhouses[id]; const x = d[id] || {}; const tg = t[id] || {}; const e = engine.state.env[id] || {};
    return { greenhouse_id: Number(id), code: g.code, par: x.par ? x.par.value : null, lux: e.light ? e.light.value : null, dli_today: x.dli === undefined ? null : x.dli, plan: x.dli_lag ? x.dli_lag.plan : null,
      dli_target: tg.dli_target === undefined ? null : tg.dli_target, photoperiod_h: tg.photoperiod_h === undefined ? null : tg.photoperiod_h, lights_start: tg.lights_start === undefined ? null : tg.lights_start,
      co2: e.co2 ? e.co2.value : null, co2_min: tg.co2_min === undefined ? null : tg.co2_min, co2_max: tg.co2_max === undefined ? null : tg.co2_max, light_max: tg.light_max === undefined ? null : tg.light_max,
      inhibit: Object.keys(engine.state.inhibit || {}).filter(function (k) { return k.split(':')[0] === String(id); }).map(function (k) { return { subtype: k.split(':')[1], reason: engine.state.inhibit[k] }; }) };
  }), lux_to_ppfd: engine.state.ctl.lux_to_ppfd };
});

/* ---------------- Energy ---------------- */
r.get('/energy/overview', requirePerm('climate:read'), async function () {
  const st = await scenario.settings();
  let prices = null; try { prices = scenario.hourlyPrices(st['energy.tariff']); } catch (e) { prices = null; }
  const usage = await db.query("SELECT u.greenhouse_id, g.code, u.usage_date, u.resource, u.amount, u.source FROM resource_usage u JOIN greenhouses g ON g.id=u.greenhouse_id WHERE u.resource IN ('energy_kwh','heating_kwh') AND u.usage_date >= DATE_SUB(CURDATE(), INTERVAL 13 DAY) ORDER BY u.usage_date");
  const adj = await db.query('SELECT a.greenhouse_id, g.code, a.field, a.delta, a.reason, a.expires_at FROM climate_adjustments a JOIN greenhouses g ON g.id=a.greenhouse_id WHERE a.source_code=? AND a.expires_at > NOW() ORDER BY g.code, a.field', [energy.SOURCE]);
  const runs = await db.query("SELECT s.id, s.greenhouse_id, g.code, s.name, s.applied, s.result, s.created_at FROM scenario_runs s LEFT JOIN greenhouses g ON g.id=s.greenhouse_id WHERE s.kind='optimiser' ORDER BY s.id DESC LIMIT 10");
  return { tariff: parse(st['energy.tariff']), prices: prices, settings: Object.keys(st).filter(function (k) { return /^energy\./.test(k); }).reduce(function (o, k) { o[k] = st[k]; return o; }, {}),
    usage: usage, corrections: adj,
    runs: runs.map(function (x) { const res = parse(x.result) || {}; return { id: x.id, greenhouse_id: x.greenhouse_id, code: x.code, name: x.name, applied: !!x.applied, created_at: x.created_at, savings: res.savings || null, best: res.best || null, baseline: res.baseline || null }; }) };
});

r.post('/energy/optimise', requirePerm('climate:write'), async function (req) {
  const b = req.body || {};
  const ids = b.greenhouse_id ? [Number(b.greenhouse_id)] : (await db.query("SELECT g.id FROM greenhouses g JOIN climate_targets ct ON ct.greenhouse_id=g.id WHERE ct.crops > 0 ORDER BY g.code")).map(function (x) { return x.id; });
  if (!ids.length) throw bad('No greenhouse with a growing crop to optimise');
  if (b.tariff) { try { scenario.hourlyPrices(b.tariff); } catch (e) { throw bad(e.message); } }
  const out = [];
  for (const id of ids.slice(0, 20)) out.push(await energy.optimise(id, { apply: !!b.apply, userId: req.user.id, tariff: b.tariff }));
  await audit(req, b.apply ? 'apply' : 'run', 'energy_optimiser', null, { greenhouses: ids.length });
  return { rows: out };
});

r.del('/energy/corrections/:gid', requirePerm('climate:write'), async function (req) {
  const x = await db.query('DELETE FROM climate_adjustments WHERE greenhouse_id=? AND source_code=?', [req.params.gid, energy.SOURCE]);
  engine.requestTargets();
  await audit(req, 'delete', 'climate_adjustments', Number(req.params.gid), { source: energy.SOURCE });
  return { removed: x.affectedRows };
});

/* ---------------- Scenarios ---------------- */
function scenarioInput(b) {
  const days = Number(b.days || 1); if (!(days >= 1 && days <= 14)) throw bad('days must be 1-14');
  const o = b.outdoor || {};
  const outdoor = { temp_delta: Number(o.temp_delta) || 0, lux_factor: o.lux_factor === undefined || o.lux_factor === '' || o.lux_factor === null ? 1 : Number(o.lux_factor), humidity: o.humidity === undefined || o.humidity === '' ? null : Number(o.humidity) };
  if (!(Math.abs(outdoor.temp_delta) <= 30) || !(outdoor.lux_factor >= 0 && outdoor.lux_factor <= 3) || (outdoor.humidity !== null && !(outdoor.humidity >= 5 && outdoor.humidity <= 100))) throw bad('Outdoor change: temperature ±30 °C, light factor 0-3, humidity 5-100 %');
  const target = {};
  Object.keys(b.target || {}).forEach(function (k) { if (scenario.SHIFTABLE.indexOf(k) < 0) throw bad('Target field not shiftable: ' + k); const v = Number(b.target[k]); if (!isFinite(v) || Math.abs(v) > 600) throw bad('Target shift ' + k + ' out of range'); if (v) target[k] = v; });
  const disable = (b.disable || []).map(String).filter(function (x) { return /^[a-z_]{2,30}$/.test(x); });
  let start = b.start ? new Date(b.start) : null; if (start && isNaN(start.getTime())) throw bad('Invalid start'); if (!start) { start = new Date(); start.setHours(24, 0, 0, 0); }
  return { start: start, days: Math.round(days), outdoor: outdoor, target: target, disable: disable, tariff: b.tariff || null };
}

r.get('/scenarios', requirePerm('climate:read'), async function () {
  const rows = await db.query("SELECT s.id, s.kind, s.name, s.greenhouse_id, g.code, s.params, s.result, s.created_at FROM scenario_runs s LEFT JOIN greenhouses g ON g.id=s.greenhouse_id WHERE s.kind='scenario' ORDER BY s.id DESC LIMIT 50");
  return { rows: rows.map(function (x) { const res = parse(x.result) || {}; return { id: x.id, name: x.name, greenhouse_id: x.greenhouse_id, code: x.code, params: parse(x.params), created_at: x.created_at, summary: res.summary || null }; }) };
});
r.get('/scenarios/:id', requirePerm('climate:read'), async function (req) {
  const x = await db.one('SELECT s.*, g.code FROM scenario_runs s LEFT JOIN greenhouses g ON g.id=s.greenhouse_id WHERE s.id=?', [req.params.id]);
  if (!x) throw notFound();
  return { id: x.id, kind: x.kind, name: x.name, greenhouse_id: x.greenhouse_id, code: x.code, params: parse(x.params), result: parse(x.result), created_at: x.created_at };
});
function summary(a) { return { energy_kwh: a.energy_kwh, total_cost: a.total_cost, temp_pct: a.compliance.temp_pct, hum_pct: a.compliance.hum_pct, dli: a.dli.mean, gain_kg: a.crop.gain_kg, net: a.net }; }
r.post('/scenarios/run', requirePerm('climate:write'), async function (req) {
  const b = req.body || {};
  if (!b.greenhouse_id) throw bad('greenhouse_id is required');
  const inp = scenarioInput(b);
  let ctx; try { ctx = await scenario.context(Number(b.greenhouse_id), { tariff: inp.tariff }); } catch (e) { if (e.status === 404) throw notFound(e.message); throw bad(e.message); }
  const base = scenario.run(ctx, { start: inp.start, days: inp.days });
  const alt = scenario.run(ctx, { start: inp.start, days: inp.days, outdoor: inp.outdoor, target: inp.target, disable: inp.disable });
  const delta = {}; const sb = summary(base), sa = summary(alt);
  Object.keys(sb).forEach(function (k) { delta[k] = sa[k] === null || sb[k] === null ? null : Math.round((sa[k] - sb[k]) * 100) / 100; });
  const result = { baseline: base, scenario: alt, summary: { baseline: sb, scenario: sa, delta: delta }, source: 'model' };
  const name = String(b.name || ('Scenario ' + ctx.gh.code)).slice(0, 150);
  const ins = await db.query("INSERT INTO scenario_runs (kind, name, greenhouse_id, params, result, created_by) VALUES ('scenario', ?, ?, ?, ?, ?)", [name, ctx.gh.id, JSON.stringify(Object.assign({}, inp, { start: inp.start.toISOString() })), JSON.stringify(result), req.user.id]);
  await audit(req, 'run', 'scenario_runs', ins.insertId, { greenhouse: ctx.gh.code, days: inp.days });
  return Object.assign({ id: ins.insertId, name: name }, result);
});
r.del('/scenarios/:id', requirePerm('climate:write'), async function (req) {
  const x = await db.query('DELETE FROM scenario_runs WHERE id=?', [req.params.id]);
  if (!x.affectedRows) throw notFound();
  await audit(req, 'delete', 'scenario_runs', Number(req.params.id));
  return { ok: true };
});

/* ---------------- Crop model ---------------- */
r.get('/crop-model', requirePerm('ai:read'), async function (req) {
  const bid = req.query.batch_id ? Number(req.query.batch_id) : null;
  const res = await cache.memo('crop.model:' + (bid || ''), 600000, function () { return cropModel.growing(bid); });
  return { model: res.model, rows: res.rows.map(function (x) { const o = Object.assign({}, x); delete o.params; delete o.state; return o; }), source: 'model' };
});
r.post('/crop-model/calibrate', requirePerm('ai:write'), async function (req) {
  const res = await cropModel.calibrate({ trigger: 'manual', userId: req.user.id, reason: 'manual calibration' });
  await audit(req, 'train', 'ml_models', res.id, { kind: 'cropmodel', version: res.version });
  return res;
});

/* ---------------- Cache ---------------- */
r.get('/system/cache', requirePerm('settings:read'), async function () { return cache.info(); });

module.exports = { router: r };
