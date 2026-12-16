'use strict';
/**
 * Local AI for the greenhouse: everything is computed from the greenhouse database, inside the API, offline.
 *
 *  1. Climate roll-up   sensor_readings -> climate_daily (hourly means -> daily statistics and disease-weather hours).
 *  2. Yield model       kg/m2 of a batch from crop, variety, season, climate, growing degree-days and pest pressure.
 *                       Candidates (crop-mean baseline, ridge, gradient-boosted trees) are compared on the most recent
 *                       harvests (time split, never shuffled); the best is refitted on all data.
 *  3. Pest & disease    a rule index per pest (published disease-weather relations, degree-days for insects) and,
 *                       once the scouting log holds enough observations, a logistic model learned from it.
 *  4. Crop growth       thermal time (degree-days) since sowing against the degree-days that completed batches of the
 *                       same crop actually needed (self-calibrating), mapped onto the crop's growth stages.
 *  5. Self-learning     a periodic job retrains when new harvests or scouting records arrive or live accuracy drifts;
 *                       a new version replaces the active one only if it is better on fresh data (champion/challenger).
 *                       Every version is kept in ml_models for audit and rollback ("re-study" = manual retraining).
 */
const db = require('../db');
const ml = require('./ml');
const pool = require('./mlPool'); // model fitting in worker threads (the API thread keeps answering)
const { bad } = require('./http');

const DAY = 86400000;
const ymd = function (v) { return v ? (v instanceof Date ? db.formatDate(v) : String(v)).slice(0, 10) : null; };
const addDays = function (d, n) { const t = new Date(ymd(d) + 'T00:00:00'); t.setDate(t.getDate() + n); return db.formatDate(t).slice(0, 10); };
const daysBetween = function (a, b) { return Math.round((new Date(ymd(b) + 'T00:00:00') - new Date(ymd(a) + 'T00:00:00')) / DAY); };
const round = function (v, d) { if (v === null || v === undefined || !isFinite(v)) return null; const f = Math.pow(10, d === undefined ? 2 : d); return Math.round(v * f) / f; };
const num = function (v) { return v === null || v === undefined || v === '' ? null : Number(v); };

/* ======================= 1. Climate roll-up ======================= */
/**
 * Daily statistics from hourly means. hours: [{t, rh, light, soil}] (missing values allowed).
 * Disease-weather hours follow common greenhouse IPM thresholds:
 *   grey mould (Botrytis)  RH >= 90 % at 15-25 C      downy mildew  RH >= 95 % at 10-22 C
 *   powdery mildew         20-28 C at RH 50-80 %      hot & dry (spider mites, thrips)  >= 28 C at RH <= 55 %
 */
function dayStats(hours) {
  const T = hours.filter(function (h) { return h.t !== null && h.t !== undefined; });
  const H = hours.filter(function (h) { return h.rh !== null && h.rh !== undefined; });
  const both = hours.filter(function (h) { return h.t !== null && h.t !== undefined && h.rh !== null && h.rh !== undefined; });
  const Lx = hours.filter(function (h) { return h.light !== null && h.light !== undefined; });
  const S = hours.filter(function (h) { return h.soil !== null && h.soil !== undefined; });
  const C = hours.filter(function (h) { return h.co2 !== null && h.co2 !== undefined; });
  const cnt = function (arr, f) { return arr.filter(f).length; };
  const ts = T.map(function (h) { return h.t; });
  return {
    hours: Math.max(T.length, H.length),
    t_mean: T.length ? round(ml.mean(ts), 2) : null, t_min: T.length ? round(Math.min.apply(null, ts), 2) : null, t_max: T.length ? round(Math.max.apply(null, ts), 2) : null,
    rh_mean: H.length ? round(ml.mean(H.map(function (h) { return h.rh; })), 2) : null, rh_max: H.length ? round(Math.max.apply(null, H.map(function (h) { return h.rh; })), 2) : null,
    light_mean: Lx.length ? round(ml.mean(Lx.map(function (h) { return h.light; })), 1) : null,
    // lux -> PPFD (umol/m2/s) ~ x 0.0185 for daylight; DLI = sum over the day of PPFD x 3600 s / 1e6
    dli: Lx.length ? round(Lx.reduce(function (a, h) { return a + h.light * 0.0185 * 3600 / 1e6; }, 0), 2) : null,
    soil_mean: S.length ? round(ml.mean(S.map(function (h) { return h.soil; })), 2) : null,
    co2_mean: C.length ? round(ml.mean(C.map(function (h) { return h.co2; })), 1) : null,
    gdd4: T.length ? round(ts.reduce(function (a, t) { return a + Math.max(0, t - 4); }, 0) / 24, 2) : null,
    gdd10: T.length ? round(ts.reduce(function (a, t) { return a + Math.max(0, t - 10); }, 0) / 24, 2) : null,
    h_rh90: H.length ? cnt(H, function (h) { return h.rh >= 90; }) : null,
    h_rh95: H.length ? cnt(H, function (h) { return h.rh >= 95; }) : null,
    h_botrytis: both.length ? cnt(both, function (h) { return h.rh >= 90 && h.t >= 15 && h.t <= 25; }) : null,
    h_downy: both.length ? cnt(both, function (h) { return h.rh >= 95 && h.t >= 10 && h.t <= 22; }) : null,
    h_powdery: both.length ? cnt(both, function (h) { return h.t >= 20 && h.t <= 28 && h.rh >= 50 && h.rh <= 80; }) : null,
    h_hot_dry: both.length ? cnt(both, function (h) { return h.t >= 28 && h.rh <= 55; }) : null,
    h_hot: T.length ? cnt(T, function (h) { return h.t >= 32; }) : null,
    h_cold: T.length ? cnt(T, function (h) { return h.t < 12; }) : null
  };
}
const CD_COLS = ['hours', 't_mean', 't_min', 't_max', 'rh_mean', 'rh_max', 'light_mean', 'dli', 'soil_mean', 'gdd4', 'gdd10', 'h_rh90', 'h_rh95', 'h_botrytis', 'h_downy', 'h_powdery', 'h_hot_dry', 'h_hot', 'h_cold', 'co2_mean'];

/** Recompute climate_daily for [from, to] from stored sensor readings (good quality only). */
async function rollupClimate(from, to, query) {
  query = query || db.query;
  const rows = await query("SELECT greenhouse_id AS g, DATE(recorded_at) AS d, HOUR(recorded_at) AS h, metric, AVG(value) AS v, GROUP_CONCAT(DISTINCT source) AS src FROM sensor_readings " +
    "WHERE recorded_at >= ? AND recorded_at < ? AND quality='good' AND greenhouse_id IS NOT NULL AND metric IN ('temperature','humidity','light','soil_moisture','co2') GROUP BY greenhouse_id, d, h, metric", [from + ' 00:00:00', addDays(to, 1) + ' 00:00:00']);
  const days = {};
  rows.forEach(function (r) {
    const key = r.g + '|' + ymd(r.d); const o = days[key] = days[key] || { g: r.g, d: ymd(r.d), hours: {}, src: {} };
    const h = o.hours[r.h] = o.hours[r.h] || {};
    h[{ temperature: 't', humidity: 'rh', light: 'light', soil_moisture: 'soil', co2: 'co2' }[r.metric]] = Number(r.v);
    String(r.src || '').split(',').forEach(function (s) { if (s) o.src[s] = 1; });
  });
  const keys = Object.keys(days);
  for (let i = 0; i < keys.length; i += 200) {
    const part = keys.slice(i, i + 200).map(function (k) {
      const o = days[k]; const st = dayStats(Object.keys(o.hours).map(function (h) { return o.hours[h]; }));
      const srcs = Object.keys(o.src); const source = srcs.length === 1 ? srcs[0] : srcs.length ? 'mixed' : 'measured';
      return [o.g, o.d].concat(CD_COLS.map(function (c) { return st[c]; }), [source, db.now()]);
    });
    const cols = ['greenhouse_id', 'day'].concat(CD_COLS, ['source', 'updated_at']);
    await query('INSERT INTO climate_daily (' + cols.join(',') + ') VALUES ' + part.map(function () { return '(' + cols.map(function () { return '?'; }).join(',') + ')'; }).join(',') +
      ' ON DUPLICATE KEY UPDATE ' + cols.slice(2).map(function (c) { return c + '=VALUES(' + c + ')'; }).join(','), [].concat.apply([], part));
  }
  return keys.length;
}

async function climateRows(ghIds, from, to) {
  if (!ghIds.length) return {};
  const rows = await db.query('SELECT * FROM climate_daily WHERE greenhouse_id IN (?) AND day BETWEEN ? AND ? ORDER BY day', [ghIds, from, to]);
  const by = {}; rows.forEach(function (r) { r.day = ymd(r.day); (by[r.greenhouse_id] = by[r.greenhouse_id] || []).push(r); });
  return by;
}

/* ======================= crop helpers ======================= */
/** Base temperature for degree-days: cool-season crops (minimum below 16 C) develop from 4 C, warm-season from 10 C. */
function cropBase(c) { return num(c.temp_min) !== null && num(c.temp_min) < 16 ? 4 : 10; }
function cropOpt(c) { const a = num(c.temp_min), b = num(c.temp_max); return a !== null && b !== null ? (a + b) / 2 : 22; }
function gddOf(row, base) { const v = base === 4 ? row.gdd4 : row.gdd10; return v === null || v === undefined ? null : Number(v); }

/* ======================= 2. Yield model ======================= */
const Y_NUM = ['season_sin', 'season_cos', 'cycle_days', 'log_area', 't_mean', 't_min', 't_max', 'rh_mean', 'dli', 'gdd_per_day', 'rh90_per_day', 'hot_per_day', 'cold_per_day', 'climate_score', 'pest_pressure', 'climate_coverage'];
const Y_LABEL = {
  season_sin: ['Season', '季节'], season_cos: ['Season', '季节'], cycle_days: ['Cycle length', '生长周期'], log_area: ['Batch area', '批次面积'], t_mean: ['Mean temperature', '平均温度'],
  t_min: ['Night temperature', '夜间温度'], t_max: ['Day maximum temperature', '日最高温'], rh_mean: ['Mean humidity', '平均湿度'], dli: ['Daily light integral', '日累计光照'],
  gdd_per_day: ['Degree-days per day', '日积温'], rh90_per_day: ['High-humidity hours', '高湿时数'], hot_per_day: ['Heat-stress hours', '高温时数'], cold_per_day: ['Cold hours', '低温时数'],
  climate_score: ['Climate compliance', '环境达标率'], pest_pressure: ['Pest pressure (scouting)', '病虫害压力（巡查）'], climate_coverage: ['Climate data coverage', '环境数据覆盖'], crop: ['Crop', '作物'], variety: ['Variety', '品种']
};

/** Feature dictionary of one batch. asOf limits the climate to what is known on that day (live predictions). */
function yieldFeatures(b, climate, scouting, asOf) {
  const start = ymd(b.start_date); const end = ymd(b.harvest_date) || addDays(start, Math.round(((num(b.cycle_days_min) || 30) + (num(b.cycle_days_max) || 40)) / 2));
  const last = asOf && asOf < end ? asOf : end;
  const rows = (climate || []).filter(function (r) { return r.day >= start && r.day <= last && r.t_mean !== null; });
  const base = cropBase(b);
  const avg = function (k) { const v = rows.map(function (r) { return num(r[k]); }).filter(function (x) { return x !== null; }); return v.length ? ml.mean(v) : null; };
  const doy = (new Date(start + 'T00:00:00') - new Date(start.slice(0, 4) + '-01-01T00:00:00')) / DAY;
  const span = Math.max(1, daysBetween(start, last) + 1);
  const sc = (scouting || []).filter(function (s) { return s.day >= start && s.day <= last; });
  const f = {
    season_sin: Math.sin(2 * Math.PI * doy / 365), season_cos: Math.cos(2 * Math.PI * doy / 365), cycle_days: Math.max(1, daysBetween(start, end)), log_area: Math.log(Math.max(1, num(b.area_m2) || 1)),
    t_mean: avg('t_mean'), t_min: avg('t_min'), t_max: avg('t_max'), rh_mean: avg('rh_mean'), dli: avg('dli'),
    gdd_per_day: rows.length ? ml.mean(rows.map(function (r) { return gddOf(r, base) || 0; })) : null,
    rh90_per_day: avg('h_rh90'), hot_per_day: avg('h_hot'), cold_per_day: avg('h_cold'),
    climate_score: num(b.climate_score), pest_pressure: sc.length ? ml.mean(sc.map(function (s) { return s.sev; })) : 0,
    climate_coverage: Math.min(1, rows.length / span)
  };
  f['crop=' + b.crop_code] = 1;
  if (b.variety_code) f['variety=' + b.variety_code] = 1;
  return f;
}
function toVec(f, names, impute) { return names.map(function (n) { const v = f[n]; if (v !== null && v !== undefined && isFinite(v)) return v; return n.indexOf('=') > 0 ? 0 : (impute[n] || 0); }); }

async function scoutingPressure(ghIds, from, to) {
  if (!ghIds.length) return {};
  const rows = await db.query('SELECT greenhouse_id AS g, round_no, observed_on AS d, MAX(severity) AS sev FROM scouting_records WHERE greenhouse_id IN (?) AND observed_on BETWEEN ? AND ? GROUP BY greenhouse_id, round_no, observed_on', [ghIds, from, to]);
  const by = {}; rows.forEach(function (r) { (by[r.g] = by[r.g] || []).push({ day: ymd(r.d), sev: Number(r.sev) }); });
  return by;
}

const BATCH_SQL = 'SELECT b.id, b.batch_no, b.greenhouse_id, b.zone_id, b.start_date, b.harvest_date, b.area_m2, b.quantity, b.unit, b.yield_kg, b.status, b.climate_score, ' +
  'c.id AS crop_id, c.code AS crop_code, c.name_en AS crop_name, c.name_zh AS crop_name_zh, c.category, c.plant_form, c.growing_system, c.temp_min, c.temp_max, c.cycle_days_min, c.cycle_days_max, ' +
  'v.code AS variety_code, v.name AS variety_name, g.code AS greenhouse_code, z.code AS zone_code FROM batches b JOIN crops c ON c.id=b.crop_id LEFT JOIN varieties v ON v.id=b.variety_id ' +
  'JOIN greenhouses g ON g.id=b.greenhouse_id LEFT JOIN zones z ON z.id=b.zone_id ';

async function loadContext(batches) {
  if (!batches.length) return { climate: {}, scouting: {} };
  const ghs = Array.from(new Set(batches.map(function (b) { return b.greenhouse_id; })));
  const from = batches.reduce(function (a, b) { return ymd(b.start_date) < a ? ymd(b.start_date) : a; }, '9999-12-31');
  const to = batches.reduce(function (a, b) { const e = ymd(b.harvest_date) || db.today(); return e > a ? e : a; }, '0000-01-01');
  return { climate: await climateRows(ghs, from, to), scouting: await scoutingPressure(ghs, from, to) };
}

function modelPredict(m, x) { return ml.predict(m.model, x); }
function parseModel(row) {
  if (!row) return null;
  const j = function (v) { return v === null || v === undefined || v === '' ? null : typeof v === 'string' ? JSON.parse(v) : v; };
  return Object.assign({}, row, { metrics: j(row.metrics), model: j(row.model) });
}
async function activeModel(kind) { return parseModel(await db.one("SELECT * FROM ml_models WHERE kind=? AND status='active' ORDER BY id DESC LIMIT 1", [kind])); }
async function settingsAi() {
  const rows = await db.query("SELECT skey, svalue FROM settings WHERE skey LIKE 'ai.%'");
  const s = { auto_retrain: true, min_new_batches: 3, min_new_scouting: 40, promote_margin: 0.02, drift_factor: 1.5 };
  rows.forEach(function (r) { const k = r.skey.slice(3); if (k === 'auto_retrain') s[k] = r.svalue !== 'false'; else if (s[k] !== undefined) s[k] = Number(r.svalue); });
  return s;
}
async function isDemo() { const r = await db.one("SELECT svalue FROM settings WHERE skey='system.demo_data'"); return !!r && r.svalue === 'true'; }
async function nextVersion(kind) { const r = await db.one('SELECT MAX(version) AS v FROM ml_models WHERE kind=?', [kind]); return (r && r.v ? Number(r.v) : 0) + 1; }
async function logEvent(severity, en, zh) { await db.query("INSERT INTO events (category, severity, message_en, message_zh) VALUES ('ai', ?, ?, ?)", [severity, en.slice(0, 255), zh.slice(0, 255)]); }

/** Train a yield model version. trigger: manual | auto | seed. Returns the stored version and the promotion decision. */
async function trainYield(opts) {
  opts = opts || {};
  const rows = await db.query(BATCH_SQL + "WHERE b.status='completed' AND b.yield_kg > 0 AND b.area_m2 > 0 AND b.harvest_date IS NOT NULL ORDER BY b.harvest_date, b.id");
  if (rows.length < 20) throw bad('Not enough harvest history to train a yield model (' + rows.length + ' completed batches with yield and area; at least 20 are needed)');
  const ctx = await loadContext(rows);
  const feats = rows.map(function (b) { return yieldFeatures(b, ctx.climate[b.greenhouse_id], ctx.scouting[b.greenhouse_id], null); });
  const y = rows.map(function (b) { return Number(b.yield_kg) / Number(b.area_m2); });
  const nTest = Math.max(5, Math.round(rows.length * 0.2)); const nTrain = rows.length - nTest;
  // Categorical levels seen at least 3 times in training; rarer ones fall back to the crop effect.
  const levels = {}; feats.slice(0, nTrain).forEach(function (f) { Object.keys(f).forEach(function (k) { if (k.indexOf('=') > 0) levels[k] = (levels[k] || 0) + 1; }); });
  const cats = Object.keys(levels).filter(function (k) { return levels[k] >= 3; }).sort();
  const names = Y_NUM.concat(cats);
  const impute = {}; Y_NUM.forEach(function (n) { const v = feats.slice(0, nTrain).map(function (f) { return f[n]; }).filter(function (x) { return x !== null && x !== undefined && isFinite(x); }); impute[n] = v.length ? ml.mean(v) : 0; });
  const X = feats.map(function (f) { return toVec(f, names, impute); });
  const Xtr = X.slice(0, nTrain), ytr = y.slice(0, nTrain), Xte = X.slice(nTrain), yte = y.slice(nTrain);
  const cropCols = names.map(function (n, i) { return n.indexOf('crop=') === 0 ? i : -1; }).filter(function (i) { return i >= 0; });

  // Ridge alpha from an inner time split of the training part
  const nVal = Math.max(4, Math.round(nTrain * 0.2)); let alpha = 3, bestVal = Infinity;
  const ALPHAS = [0.1, 0.3, 1, 3, 10, 30];
  const ridges = await Promise.all(ALPHAS.map(function (a) { return pool.run('ridgeFit', Xtr.slice(0, nTrain - nVal), ytr.slice(0, nTrain - nVal), a); }));
  ALPHAS.forEach(function (a, k) { const m = ridges[k]; const e = ml.regMetrics(ytr.slice(nTrain - nVal), Xtr.slice(nTrain - nVal).map(function (x) { return ml.predict(m, x); })).mae; if (e < bestVal) { bestVal = e; alpha = a; } });
  const fit = {
    baseline: function (X1, y1) { return pool.run('baselineFit', X1, y1, cropCols); },
    ridge: function (X1, y1) { return pool.run('ridgeFit', X1, y1, alpha); },
    gbt: function (X1, y1) { return pool.run('gbtFit', X1, y1, { rounds: 220, lr: 0.05, depth: 3, minLeaf: Math.max(3, Math.round(X1.length / 40)), subsample: 0.8 }); }
  };
  const algs = Object.keys(fit);
  const fitted = await Promise.all(algs.map(function (alg) { return fit[alg](Xtr, ytr); }));
  const cands = algs.map(function (alg, k) {
    const m = fitted[k]; const p = Xte.map(function (x) { return ml.predict(m, x); });
    return { algorithm: alg, metrics: ml.regMetrics(yte, p), pred: p };
  });
  const order = { baseline: 2, ridge: 1, gbt: 0 };
  cands.sort(function (a, b) { return a.metrics.mae - b.metrics.mae || order[b.algorithm] - order[a.algorithm]; });
  const best = cands[0];
  const res = yte.map(function (v, i) { return v - best.pred[i]; });
  const finalModel = await fit[best.algorithm](X, y);

  // Importance: drop in accuracy is expensive; use the model's own measure, grouped by feature family.
  const raw = {};
  if (finalModel.type === 'ridge') names.forEach(function (n, i) { raw[n] = Math.abs(finalModel.w[i]); });
  else if (finalModel.type === 'gbt') Object.keys(finalModel.gain).forEach(function (i) { raw[names[i]] = finalModel.gain[i]; });
  const grouped = {}; Object.keys(raw).forEach(function (n) { const g = n.indexOf('crop=') === 0 ? 'crop' : n.indexOf('variety=') === 0 ? 'variety' : n.indexOf('season_') === 0 ? 'season_sin' : n; grouped[g] = (grouped[g] || 0) + raw[n]; });
  const tot = Object.keys(grouped).reduce(function (a, k) { return a + grouped[k]; }, 0) || 1;
  const importance = Object.keys(grouped).map(function (k) { return { feature: k, label: Y_LABEL[k] || [k, k], weight: round(grouped[k] / tot, 4) }; }).sort(function (a, b) { return b.weight - a.weight; }).slice(0, 10);

  // Champion / challenger on fresh data: rows harvested after the active model's data, if enough; else the whole test window.
  const active = await activeModel('yield'); const s = await settingsAi();
  let decision = { promoted: true, rule: 'no active model' };
  if (active && active.model) {
    const fresh = []; for (let i = nTrain; i < rows.length; i++) if (!active.data_to || ymd(rows[i].harvest_date) > ymd(active.data_to)) fresh.push(i);
    const idx = fresh.length >= 5 ? fresh : rows.slice(nTrain).map(function (_, k) { return nTrain + k; });
    const yy = idx.map(function (i) { return y[i]; });
    const pa = idx.map(function (i) { return ml.predict(active.model.model, toVec(feats[i], active.model.names, active.model.impute)); });
    const pc = idx.map(function (i) { return best.pred[i - nTrain]; });
    const ma = ml.regMetrics(yy, pa).mae, mc = ml.regMetrics(yy, pc).mae;
    const promoted = !!opts.forcePromote || mc < ma * (1 - s.promote_margin);
    decision = { promoted: promoted, rule: fresh.length >= 5 ? 'fresh harvests since v' + active.version : 'latest ' + idx.length + ' harvests', rows: idx.length, active_version: active.version, active_mae: round(ma, 4), candidate_mae: round(mc, 4), margin: s.promote_margin };
  }
  const version = await nextVersion('yield'); const demo = await isDemo();
  const metrics = {
    target: 'kg/m2', test: best.metrics, candidates: cands.map(function (c) { return { algorithm: c.algorithm, mae: c.metrics.mae, rmse: c.metrics.rmse, r2: c.metrics.r2, mape: c.metrics.mape }; }),
    baseline_mae: cands.filter(function (c) { return c.algorithm === 'baseline'; })[0].metrics.mae, ridge_alpha: alpha, importance: importance, decision: decision,
    interval: { q10: round(ml.quantile(res, 0.1), 4), q90: round(ml.quantile(res, 0.9), 4) },
    holdout: rows.slice(nTrain).map(function (b, i) { return { batch_no: b.batch_no, crop: b.crop_code, date: ymd(b.harvest_date), actual: round(yte[i], 3), predicted: round(best.pred[i], 3) }; }),
    split: { train_to: ymd(rows[nTrain - 1].harvest_date), test_from: ymd(rows[nTrain].harvest_date) }
  };
  const status = decision.promoted ? 'active' : 'rejected';
  const ins = await db.query('INSERT INTO ml_models (kind, version, algorithm, status, trigger_type, reason, n_train, n_test, metrics, model, data_from, data_to, demo_data, trained_by, trained_at, activated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    ['yield', version, best.algorithm, status, opts.trigger || 'manual', (opts.reason || '').slice(0, 255) || null, nTrain, nTest, JSON.stringify(metrics), JSON.stringify({ model: finalModel, names: names, impute: impute }), ymd(rows[0].harvest_date), ymd(rows[rows.length - 1].harvest_date), demo ? 1 : 0, opts.userId || null, db.now(), decision.promoted ? db.now() : null]);
  if (decision.promoted) await db.query("UPDATE ml_models SET status='retired' WHERE kind='yield' AND status='active' AND id<>?", [ins.insertId]);
  await logEvent(decision.promoted ? 'success' : 'info',
    'Yield model v' + version + ' (' + best.algorithm + ') ' + (decision.promoted ? 'activated' : 'kept as candidate') + ': MAE ' + best.metrics.mae + ' kg/m2 on ' + nTest + ' recent harvests',
    '产量模型 v' + version + '（' + best.algorithm + '）' + (decision.promoted ? '已启用' : '未替换现用模型') + '：最近 ' + nTest + ' 批平均误差 ' + best.metrics.mae + ' kg/m²');
  if (decision.promoted) await predictYield();
  return { id: ins.insertId, version: version, algorithm: best.algorithm, status: status, metrics: metrics };
}

/** Explain one prediction: change of the prediction when a feature is replaced by its training mean. */
function drivers(m, f, x) {
  const p0 = ml.predict(m.model, x); const out = [];
  m.names.forEach(function (n, i) {
    if (n.indexOf('=') > 0 || n === 'climate_coverage' || n === 'season_cos') return;
    const x2 = x.slice(); x2[i] = m.impute[n] || 0;
    if (n === 'season_sin') { const j = m.names.indexOf('season_cos'); if (j >= 0) x2[j] = m.impute.season_cos || 0; }
    const d = p0 - ml.predict(m.model, x2);
    if (Math.abs(d) > 1e-4) out.push({ feature: n, label: Y_LABEL[n] || [n, n], effect: round(d, 3), value: round(f[n], 2) });
  });
  return out.sort(function (a, b) { return Math.abs(b.effect) - Math.abs(a.effect); }).slice(0, 4);
}

/** Predict kg/m2 for growing batches with the active model and store the predictions (compared at harvest). */
async function predictYield() {
  const m = await activeModel('yield'); if (!m) return { model: null, rows: [] };
  const rows = await db.query(BATCH_SQL + "WHERE b.status IN ('in_progress','on_hold') AND b.start_date <= ? ORDER BY b.start_date", [db.today()]);
  const ctx = await loadContext(rows); const today = db.today(); const out = [];
  for (const b of rows) {
    const f = yieldFeatures(b, ctx.climate[b.greenhouse_id], ctx.scouting[b.greenhouse_id], today);
    const x = toVec(f, m.model.names, m.model.impute);
    const p = Math.max(0, ml.predict(m.model.model, x));
    const low = Math.max(0, p + (m.metrics.interval.q10 || 0)), high = Math.max(0, p + (m.metrics.interval.q90 || 0));
    const area = num(b.area_m2);
    await db.query('INSERT INTO ml_predictions (model_id, kind, batch_id, predicted, low, high) VALUES (?,?,?,?,?,?) ON DUPLICATE KEY UPDATE predicted=VALUES(predicted), low=VALUES(low), high=VALUES(high), created_at=NOW()', [m.id, 'yield', b.id, p, low, high]);
    out.push({ batch_id: b.id, batch_no: b.batch_no, crop_code: b.crop_code, crop_name: b.crop_name, crop_name_zh: b.crop_name_zh, variety_name: b.variety_name, greenhouse_code: b.greenhouse_code, zone_code: b.zone_code,
      start_date: ymd(b.start_date), harvest_date: ymd(b.harvest_date), area_m2: area, status: b.status, climate_coverage: round(f.climate_coverage, 2),
      kg_per_m2: round(p, 3), low: round(low, 3), high: round(high, 3), total_kg: area ? Math.round(p * area) : null, total_low: area ? Math.round(low * area) : null, total_high: area ? Math.round(high * area) : null,
      drivers: drivers(m.model, f, x) });
  }
  return { model: m, rows: out };
}

/** At harvest: compare the stored predictions with the actual yield (feeds drift detection). */
async function resolveBatch(batchId) {
  const b = await db.one('SELECT yield_kg, area_m2 FROM batches WHERE id=?', [batchId]);
  if (!b || !(Number(b.yield_kg) > 0) || !(Number(b.area_m2) > 0)) return;
  const a = Number(b.yield_kg) / Number(b.area_m2);
  await db.query("UPDATE ml_predictions SET actual=?, abs_err=ABS(predicted-?), resolved_at=NOW() WHERE batch_id=? AND kind='yield' AND resolved_at IS NULL", [a, a, batchId]);
}

async function yieldLive(m) {
  if (!m) return null;
  const r = await db.query("SELECT p.predicted, p.actual, p.abs_err, p.resolved_at, b.batch_no FROM ml_predictions p JOIN batches b ON b.id=p.batch_id WHERE p.model_id=? AND p.resolved_at IS NOT NULL ORDER BY p.resolved_at DESC LIMIT 20", [m.id]);
  const mae = r.length ? ml.mean(r.map(function (x) { return Number(x.abs_err); })) : null;
  return { n: r.length, mae: round(mae, 4), rows: r.map(function (x) { return { batch_no: x.batch_no, predicted: round(Number(x.predicted), 3), actual: round(Number(x.actual), 3), at: x.resolved_at }; }) };
}

/* ======================= 3. Pest & disease risk ======================= */
const PEST_FEATS = require('../catalogs').PEST_FEATS;
const P_LABEL = {
  h_botrytis_7d: ['Grey-mould weather hours (7 d)', '灰霉适宜时数（7天）'], h_downy_7d: ['Downy-mildew weather hours (7 d)', '霜霉适宜时数（7天）'], h_powdery_7d: ['Powdery-mildew weather hours (7 d)', '白粉适宜时数（7天）'],
  h_hot_dry_7d: ['Hot & dry hours (7 d)', '高温干燥时数（7天）'], h_rh95_7d: ['Hours RH >= 95 % (7 d)', '湿度≥95%时数（7天）'], t_mean_7d: ['Mean temperature (7 d)', '平均温度（7天）'],
  rh_mean_7d: ['Mean humidity (7 d)', '平均湿度（7天）'], gdd10_7d: ['Degree-days > 10 C (7 d)', '≥10℃积温（7天）'], h_cold_7d: ['Cold hours (7 d)', '低温时数（7天）'],
  soil_mean_7d: ['Substrate moisture (7 d)', '基质湿度（7天）'], prev: ['Found in recent scouting', '近期巡查已发现'], host: ['Host crop growing', '有寄主作物']
};
/**
 * Pest catalogue: table pests, edited in Settings (defaults in catalogs.js). rule: logit weights of the rule index
 * (_ = intercept); hosts: crop category codes. Cached; routes call invalidatePests() after a change.
 */
let pestCache = null;
function pestFromRow(r) {
  let rule = { _: -3 }; try { rule = JSON.parse(r.rule); } catch (e) { /* kept as intercept only */ }
  return { id: r.id, code: r.code, en: r.name_en, zh: r.name_zh || r.name_en, kind: r.kind, hosts: String(r.hosts || '').split(',').map(function (x) { return x.trim(); }).filter(Boolean),
    rule: rule, advice: [r.advice_en || '', r.advice_zh || r.advice_en || ''], active: !!Number(r.is_active), sort_order: Number(r.sort_order) };
}
/** Active pests (all: also the deactivated ones). */
async function loadPests(all) {
  if (!pestCache) pestCache = (await db.query('SELECT * FROM pests ORDER BY sort_order, code')).map(pestFromRow);
  return all ? pestCache : pestCache.filter(function (p) { return p.active; });
}
function invalidatePests() { pestCache = null; }

/** Weather and history features for one greenhouse on day d (window d-6 .. d). */
function pestFeatures(rows, d, prevSev, host) {
  const w = rows.filter(function (r) { return r.day > addDays(d, -7) && r.day <= d; });
  const sum = function (k) { return w.reduce(function (a, r) { return a + (num(r[k]) || 0); }, 0); };
  const avg = function (k) { const v = w.map(function (r) { return num(r[k]); }).filter(function (x) { return x !== null; }); return v.length ? ml.mean(v) : null; };
  return { h_botrytis_7d: sum('h_botrytis'), h_downy_7d: sum('h_downy'), h_powdery_7d: sum('h_powdery'), h_hot_dry_7d: sum('h_hot_dry'), h_rh95_7d: sum('h_rh95'), t_mean_7d: avg('t_mean'), rh_mean_7d: avg('rh_mean'),
    gdd10_7d: sum('gdd10'), h_cold_7d: sum('h_cold'), soil_mean_7d: avg('soil_mean'), prev: (prevSev || 0) / 4, host: host ? 1 : 0, days: w.length };
}
function ruleProb(p, f) { let v = p.rule._; Object.keys(p.rule).forEach(function (k) { if (k !== '_') v += p.rule[k] * (f[k] || 0); }); return ml.sigmoid(v); }
function ruleDrivers(p, f) { return Object.keys(p.rule).filter(function (k) { return k !== '_' && f[k]; }).map(function (k) { return { feature: k, label: P_LABEL[k], effect: round(p.rule[k] * f[k], 3), value: round(k === 'prev' ? f[k] * 4 : f[k], 1) }; }).sort(function (a, b) { return b.effect - a.effect; }).slice(0, 4); }
function level(risk) { return risk >= 65 ? 'very_high' : risk >= 40 ? 'high' : risk >= 20 ? 'moderate' : 'low'; }

/** Host crops present in a greenhouse on a day (category list of growing batches). */
async function hostMap(from, to) {
  const rows = await db.query("SELECT b.greenhouse_id AS g, b.start_date AS s, IFNULL(b.harvest_date, CURDATE()) AS e, b.status, c.category FROM batches b JOIN crops c ON c.id=b.crop_id WHERE b.start_date <= ? AND IFNULL(b.harvest_date, CURDATE()) >= ?", [to, from]);
  return function (g, d, hosts) { return rows.some(function (r) { return r.g === g && ymd(r.s) <= d && ymd(r.e) >= d && hosts.indexOf(r.category) >= 0; }); };
}
async function scoutHistory(from, to) {
  const rows = await db.query('SELECT greenhouse_id AS g, pest_code AS p, observed_on AS d, MAX(severity) AS sev FROM scouting_records WHERE observed_on BETWEEN ? AND ? GROUP BY greenhouse_id, pest_code, observed_on', [from, to]);
  rows.forEach(function (r) { r.d = ymd(r.d); r.sev = Number(r.sev); });
  return function (g, pest, d) { let m = 0; rows.forEach(function (r) { if (r.g === g && r.p === pest && r.d < d && r.d >= addDays(d, -21) && r.sev > m) m = r.sev; }); return m; };
}

async function pestModels(pests) { const out = {}; for (const p of pests) out[p.code] = await activeModel('pest:' + p.code); return out; }
function pestProb(p, model, f) {
  if (model && model.model) { const x = PEST_FEATS.map(function (k) { return f[k] === null || f[k] === undefined ? (model.model.impute[k] || 0) : f[k]; }); return { p: ml.predict(model.model.model, x), x: x }; }
  return { p: ruleProb(p, f), x: null };
}
function learnedDrivers(model, x, f) {
  const p0 = ml.predict(model.model.model, x); const out = [];
  PEST_FEATS.forEach(function (k, i) { const x2 = x.slice(); x2[i] = model.model.impute[k] || 0; const d = p0 - ml.predict(model.model.model, x2); if (Math.abs(d) > 0.005) out.push({ feature: k, label: P_LABEL[k], effect: round(d * 100, 1), value: round(k === 'prev' ? f[k] * 4 : f[k], 1) }); });
  return out.sort(function (a, b) { return b.effect - a.effect; }).slice(0, 4);
}

/** Current risk per greenhouse and pest, with a 14-day history and the recent scouting. */
async function pestRisk(ghId) {
  const today = db.today(); const from = addDays(today, -21);
  const ghs = await db.query('SELECT id, code, name, name_zh FROM greenhouses' + (ghId ? ' WHERE id=?' : '') + ' ORDER BY code', ghId ? [ghId] : []);
  const climate = await climateRows(ghs.map(function (g) { return g.id; }), addDays(from, -7), today);
  const PESTS = await loadPests(); const host = await hostMap(from, today); const prev = await scoutHistory(addDays(from, -21), today); const models = await pestModels(PESTS);
  const out = ghs.map(function (g) {
    const rows = climate[g.id] || [];
    const pests = PESTS.map(function (p) {
      const series = [];
      for (let k = 13; k >= 0; k--) { const d = addDays(today, -k); const f = pestFeatures(rows, d, prev(g.id, p.code, d), host(g.id, d, p.hosts)); series.push({ day: d, risk: Math.round(100 * pestProb(p, models[p.code], f).p) }); }
      const f = pestFeatures(rows, today, prev(g.id, p.code, addDays(today, 1)), host(g.id, today, p.hosts));
      const pr = pestProb(p, models[p.code], f); const risk = Math.round(100 * pr.p);
      return { code: p.code, en: p.en, zh: p.zh, kind: p.kind, risk: risk, level: level(risk), source: models[p.code] ? 'learned' : 'rule', model_version: models[p.code] ? models[p.code].version : null,
        climate_days: f.days, host: !!f.host, last_found: f.prev ? f.prev * 4 : 0, drivers: models[p.code] ? learnedDrivers(models[p.code], pr.x, f) : ruleDrivers(p, f), advice: p.advice, series: series };
    }).sort(function (a, b) { return b.risk - a.risk; });
    return { id: g.id, code: g.code, name: g.name, name_zh: g.name_zh, max_risk: pests[0] ? pests[0].risk : 0, pests: pests };
  });
  return { as_of: today, greenhouses: out, catalog: PESTS.map(function (p) { return { code: p.code, en: p.en, zh: p.zh, kind: p.kind }; }) };
}

/** Train one logistic model per pest from the scouting log (label: found, severity >= 1). */
async function trainPests(opts) {
  opts = opts || {}; const s = await settingsAi(); const results = [];
  const all = await db.query('SELECT greenhouse_id AS g, pest_code AS p, observed_on AS d, MAX(severity) AS sev FROM scouting_records GROUP BY greenhouse_id, pest_code, observed_on ORDER BY observed_on');
  all.forEach(function (r) { r.d = ymd(r.d); r.sev = Number(r.sev); });
  if (!all.length) throw bad('The scouting log is empty: record scouting rounds first');
  const from = all[0].d, to = all[all.length - 1].d;
  const ghs = Array.from(new Set(all.map(function (r) { return r.g; })));
  const climate = await climateRows(ghs, addDays(from, -7), to); const host = await hostMap(from, to); const prev = await scoutHistory(addDays(from, -21), to);
  const demo = await isDemo(); const PESTS = await loadPests(true);
  for (const p of (opts.pests || PESTS.filter(function (x) { return x.active; }).map(function (x) { return x.code; }))) {
    const pest = PESTS.filter(function (x) { return x.code === p; })[0]; if (!pest) continue;
    const obs = all.filter(function (r) { return r.p === p; });
    const F = obs.map(function (r) { return pestFeatures(climate[r.g] || [], r.d, prev(r.g, p, r.d), host(r.g, r.d, pest.hosts)); });
    const keep = F.map(function (f, i) { return f.days >= 4 ? i : -1; }).filter(function (i) { return i >= 0; });
    const y = keep.map(function (i) { return obs[i].sev >= 1 ? 1 : 0; }); const pos = y.filter(Boolean).length;
    if (keep.length < 60 || pos < 8 || keep.length - pos < 8) { results.push({ pest: p, status: 'skipped', reason: 'needs >= 60 scouting observations with >= 8 found and >= 8 not found (has ' + keep.length + ', ' + pos + ' found)' }); continue; }
    const Fk = keep.map(function (i) { return F[i]; });
    const nTest = Math.max(15, Math.round(keep.length * 0.25)); const nTrain = keep.length - nTest;
    const impute = {}; PEST_FEATS.forEach(function (k) { const v = Fk.slice(0, nTrain).map(function (f) { return f[k]; }).filter(function (x) { return x !== null && x !== undefined; }); impute[k] = v.length ? ml.mean(v) : 0; });
    const X = Fk.map(function (f) { return PEST_FEATS.map(function (k) { return f[k] === null || f[k] === undefined ? impute[k] : f[k]; }); });
    const cand = await pool.run('logisticFit', X.slice(0, nTrain), y.slice(0, nTrain), 2);
    const yt = y.slice(nTrain); const pc = X.slice(nTrain).map(function (x) { return ml.predict(cand, x); }); const pr = Fk.slice(nTrain).map(function (f) { return ruleProb(pest, f); });
    const mc = ml.clsMetrics(yt, pc), mr = ml.clsMetrics(yt, pr);
    const active = await activeModel('pest:' + p);
    let ref = { name: 'rule index', brier: mr.brier };
    if (active && active.model) { const pa = X.slice(nTrain).map(function (x, i) { return ml.predict(active.model.model, PEST_FEATS.map(function (k) { const v = Fk[nTrain + i][k]; return v === null || v === undefined ? (active.model.impute[k] || 0) : v; })); }); ref = { name: 'v' + active.version, brier: ml.clsMetrics(yt, pa).brier }; }
    // Must be better calibrated (Brier) than the reference AND rank risk usefully (AUC >= 0.6).
    const promoted = !!opts.forcePromote || (mc.brier < ref.brier * (1 - s.promote_margin) && mc.auc !== null && mc.auc >= 0.6);
    const finalModel = await pool.run('logisticFit', X, y, 2);
    const coef = PEST_FEATS.map(function (k, i) { return { feature: k, label: P_LABEL[k], weight: round(finalModel.w[i + 1], 3) }; }).sort(function (a, b) { return Math.abs(b.weight) - Math.abs(a.weight); });
    const version = await nextVersion('pest:' + p);
    const metrics = { target: 'found at scouting (severity >= 1)', test: mc, rule: mr, compared_with: ref, decision: { promoted: promoted, margin: s.promote_margin }, coefficients: coef, split: { train_to: obs[keep[nTrain - 1]].d, test_from: obs[keep[nTrain]].d } };
    const ins = await db.query('INSERT INTO ml_models (kind, version, algorithm, status, trigger_type, reason, n_train, n_test, metrics, model, data_from, data_to, demo_data, trained_by, trained_at, activated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      ['pest:' + p, version, 'logistic', promoted ? 'active' : 'rejected', opts.trigger || 'manual', (opts.reason || '').slice(0, 255) || null, nTrain, nTest, JSON.stringify(metrics), JSON.stringify({ model: finalModel, impute: impute, names: PEST_FEATS }), from, to, demo ? 1 : 0, opts.userId || null, db.now(), promoted ? db.now() : null]);
    if (promoted) await db.query("UPDATE ml_models SET status='retired' WHERE kind=? AND status='active' AND id<>?", ['pest:' + p, ins.insertId]);
    results.push({ pest: p, status: promoted ? 'active' : 'rejected', version: version, auc: mc.auc, brier: mc.brier, compared_with: ref });
  }
  const act = results.filter(function (r) { return r.status === 'active'; }).length, tr = results.filter(function (r) { return r.version; }).length;
  if (tr) await logEvent('info', 'Pest models retrained: ' + tr + ' trained, ' + act + ' activated', '病虫害模型已重新训练：训练 ' + tr + ' 个，启用 ' + act + ' 个');
  return results;
}

/* ======================= 4. Crop growth ======================= */
/** Degree-days completed batches of each crop needed from sowing to harvest (median), from measured climate only. */
async function learnedTargets() {
  const rows = await db.query(BATCH_SQL + "WHERE b.status='completed' AND b.harvest_date IS NOT NULL AND b.harvest_date >= DATE_SUB(CURDATE(), INTERVAL 800 DAY)");
  const ctx = await loadContext(rows); const by = {};
  rows.forEach(function (b) {
    const base = cropBase(b); const span = daysBetween(b.start_date, b.harvest_date) + 1;
    const r = (ctx.climate[b.greenhouse_id] || []).filter(function (x) { return x.day >= ymd(b.start_date) && x.day <= ymd(b.harvest_date) && gddOf(x, base) !== null; });
    if (span < 3 || r.length < span * 0.6) return;
    const g = r.reduce(function (a, x) { return a + gddOf(x, base); }, 0) * span / r.length;
    (by[b.crop_id] = by[b.crop_id] || []).push(g);
  });
  const out = {}; Object.keys(by).forEach(function (k) { out[k] = { gdd: ml.quantile(by[k], 0.5), n: by[k].length }; });
  return out;
}

async function growth(batchId) {
  const rows = await db.query(BATCH_SQL + "WHERE b.status IN ('in_progress','on_hold') AND b.start_date <= ?" + (batchId ? ' AND b.id=?' : '') + ' ORDER BY b.start_date', batchId ? [db.today(), batchId] : [db.today()]);
  if (!rows.length) return [];
  const ctx = await loadContext(rows); const targets = await learnedTargets(); const today = db.today();
  const cropIds = Array.from(new Set(rows.map(function (b) { return b.crop_id; })));
  const stages = await db.query('SELECT crop_id, seq, name, name_zh, day_start, day_end FROM growth_stages WHERE crop_id IN (?) ORDER BY crop_id, seq', [cropIds]);
  const photos = {}; (await db.query('SELECT crop_id, updated_at, credit FROM crop_photos WHERE crop_id IN (?)', [cropIds])).forEach(function (p) { photos[p.crop_id] = p; });
  rows.forEach(function (b) { const p = photos[b.crop_id]; if (p) { b.photo_at = p.updated_at; b.photo_credit = p.credit; } });
  return rows.map(function (b) {
    const base = cropBase(b), opt = cropOpt(b), ref = Math.max(1, opt - base);
    const start = ymd(b.start_date); const cl = (ctx.climate[b.greenhouse_id] || []).filter(function (x) { return x.day >= start && x.day <= today; });
    const known = cl.filter(function (x) { return gddOf(x, base) !== null; });
    const fill = known.length ? ml.mean(known.slice(-14).map(function (x) { return gddOf(x, base); })) : ref;
    const days = Math.max(0, daysBetween(start, today)); const series = []; let cum = 0; const byDay = {}; cl.forEach(function (x) { byDay[x.day] = x; });
    for (let k = 0; k <= days; k++) { const d = addDays(start, k); const x = byDay[d]; const g = x && gddOf(x, base) !== null ? gddOf(x, base) : fill; cum += g; series.push({ day: d, gdd: round(cum, 1), measured: !!x }); }
    const planned = ymd(b.harvest_date); const plannedDays = planned ? Math.max(1, daysBetween(start, planned)) : Math.round(((num(b.cycle_days_min) || 30) + (num(b.cycle_days_max) || 40)) / 2);
    const t = targets[b.crop_id]; const target = t && t.n >= 3 ? t.gdd : plannedDays * ref;
    const rate = known.length ? ml.mean(known.slice(-7).map(function (x) { return gddOf(x, base); })) : ref;
    const remaining = Math.max(0, target - cum); const readyIn = rate > 0.1 ? Math.ceil(remaining / rate) : null;
    const eq = cum / ref; const st = stages.filter(function (s) { return s.crop_id === b.crop_id; });
    const stage = st.filter(function (s) { return eq >= s.day_start && eq < s.day_end; })[0] || (st.length && eq >= st[st.length - 1].day_end ? st[st.length - 1] : st[0]) || null;
    const predicted = readyIn === null ? null : addDays(today, readyIn);
    return { batch_id: b.id, batch_no: b.batch_no, crop_id: b.crop_id, crop_code: b.crop_code, crop_name: b.crop_name, crop_name_zh: b.crop_name_zh, category: b.category, variety_name: b.variety_name,
      plant_form: b.plant_form || 'generic', growing_system: b.growing_system || 'soil_bed', photo_at: b.photo_at || null, photo_credit: b.photo_credit || null,
      greenhouse_id: b.greenhouse_id, greenhouse_code: b.greenhouse_code, zone_code: b.zone_code, start_date: start, planned_harvest: planned, days: days, base_temp: base, opt_temp: round(opt, 1),
      gdd: round(cum, 1), target_gdd: round(target, 1), target_source: t && t.n >= 3 ? 'learned' : 'planned', target_n: t ? t.n : 0, progress: round(Math.min(1.25, cum / Math.max(1, target)), 3),
      physiological_days: round(eq, 1), rate_7d: round(rate, 2), predicted_ready: predicted, delta_days: predicted && planned ? daysBetween(planned, predicted) : null,
      measured_days: known.length, stage: stage ? { seq: stage.seq, name: stage.name, name_zh: stage.name_zh } : null,
      stages: st.map(function (s) { return { seq: s.seq, name: s.name, name_zh: s.name_zh, day_start: s.day_start, day_end: s.day_end }; }), series: series };
  });
}

/* ======================= 5. Self-learning ======================= */
let busy = false; let lastRollup = null; let timer = null;
async function selfStudy(force) {
  if (busy) return { skipped: 'busy' };
  busy = true; const done = [];
  try {
    const today = db.today();
    // First run back-fills 120 days of daily climate, later runs refresh yesterday and today.
    const n = await rollupClimate(lastRollup ? addDays(today, -1) : addDays(today, -120), today); lastRollup = today; done.push('climate days ' + n);
    cache.invalidate('climate roll-up');
    const s = await settingsAi();
    if (!s.auto_retrain && !force) return { done: done, auto: false };
    // Yield: new harvests since the active model, or live accuracy drifting away from the tested accuracy.
    const active = await activeModel('yield');
    const cnt = await db.one("SELECT COUNT(*) AS n FROM batches WHERE status='completed' AND yield_kg > 0 AND area_m2 > 0" + (active && active.data_to ? ' AND harvest_date > ?' : ''), active && active.data_to ? [ymd(active.data_to)] : []);
    const live = await yieldLive(active); const newN = Number(cnt.n);
    let reason = null;
    if (!active && newN >= 20) reason = 'first model (' + newN + ' harvests available)';
    else if (active && newN >= s.min_new_batches) reason = newN + ' new harvests since v' + active.version;
    else if (active && live && live.n >= 5 && live.mae > s.drift_factor * active.metrics.test.mae) reason = 'drift: live MAE ' + live.mae + ' > ' + s.drift_factor + ' x tested ' + active.metrics.test.mae;
    if (reason) { const r = await trainYield({ trigger: 'auto', reason: reason }); done.push('yield v' + r.version + ' ' + r.status + ' (' + reason + ')'); }
    else if (active) await predictYield();
    // Pests: enough new scouting observations since the newest pest model.
    const last = await db.one("SELECT MAX(data_to) AS d FROM ml_models WHERE kind LIKE 'pest:%'");
    const sc = await db.one('SELECT COUNT(*) AS n FROM scouting_records' + (last && last.d ? ' WHERE observed_on > ?' : ''), last && last.d ? [ymd(last.d)] : []);
    if (Number(sc.n) >= s.min_new_scouting) { const r = await trainPests({ trigger: 'auto', reason: sc.n + ' new scouting observations' }); done.push('pests: ' + r.filter(function (x) { return x.status === 'active'; }).length + ' activated'); }
    return { done: done };
  } finally { busy = false; }
}
/* ======================= 5. Acting on pest & disease risk ======================= */
/** Features that make a disease humidity-driven: a positive rule weight on any of them lowers the humidity target. */
const HUMID_FEATS = ['h_botrytis_7d', 'h_downy_7d', 'h_rh95_7d', 'rh_mean_7d'];
/**
 * For every greenhouse and pest whose risk is at or above ai.action_risk_pct while a host crop grows:
 *  - a scouting task for the next morning (one open task per greenhouse and pest), with the drivers and advice;
 *  - for humidity-driven diseases, the greenhouse's humidity target is lowered by ai.disease_hum_delta for 48 h
 *    (climate_adjustments, read by cps/targets.js), so ventilation / dehumidifying start earlier - only when an
 *    administrator has authorized it (ai.risk_auto_adjust = 'true', SRS 3.13: autonomous actuation needs explicit
 *    authorization). Otherwise the correction is returned as a suggestion and nothing changes in the climate.
 * Runs hourly with the self-learning job; idempotent.
 * opts.dryRun: only list the humidity corrections that apply now (no tasks, nothing changed).
 * opts.apply = { greenhouse_id, pest }: a person applies that one correction (authorized by the request itself).
 */
async function pestActions(opts) {
  opts = opts || {};
  const st = {}; (await db.query("SELECT skey, svalue FROM settings WHERE skey IN ('ai.action_risk_pct','ai.disease_hum_delta','ai.risk_auto_adjust')")).forEach(function (x) { st[x.skey] = x.skey === 'ai.risk_auto_adjust' ? x.svalue : Number(x.svalue); });
  const authorized = st['ai.risk_auto_adjust'] === 'true' || !!opts.apply;
  const threshold = isFinite(st['ai.action_risk_pct']) && st['ai.action_risk_pct'] > 0 ? st['ai.action_risk_pct'] : 40;
  const delta = isFinite(st['ai.disease_hum_delta']) ? st['ai.disease_hum_delta'] : 5;
  const catalog = {}; (await loadPests()).forEach(function (p) { catalog[p.code] = p; });
  const risk = await pestRisk(null);
  const out = { tasks: [], corrections: [], suggestions: [], auto_adjust: st['ai.risk_auto_adjust'] === 'true', threshold: threshold };
  const tomorrow = addDays(db.today(), 1);
  for (const g of risk.greenhouses) {
    if (opts.apply && g.id !== Number(opts.apply.greenhouse_id)) continue;
    for (const p of g.pests) {
      if (opts.apply && p.code !== opts.apply.pest) continue;
      if (p.risk < threshold || !p.host || !catalog[p.code]) continue;
      if (opts.dryRun) {
        const rl = catalog[p.code].rule || {};
        if (p.kind === 'disease' && delta > 0 && HUMID_FEATS.some(function (f) { return Number(rl[f]) > 0; })) {
          const active = await db.one("SELECT expires_at FROM climate_adjustments WHERE greenhouse_id=? AND field='hum_max' AND source_code=? AND expires_at > NOW()", [g.id, 'pest:' + p.code]);
          out.suggestions.push({ greenhouse: g.code, greenhouse_id: g.id, pest: p.code, pest_en: p.en, pest_zh: p.zh, risk: p.risk, field: 'hum_max', delta: -delta, applied_until: active ? active.expires_at : null });
        }
        continue;
      }
      const why = p.drivers.slice(0, 3).map(function (d) { return d.label[0] + ' ' + d.value; }).join(', ');
      const open = await db.one("SELECT id FROM operation_tasks WHERE greenhouse_id=? AND task_type='scouting' AND status IN ('pending','in_progress','delayed') AND notes LIKE ?", [g.id, 'pest:' + p.code + ';%']);
      if (!open) {
        const prefix = 'SCT-' + tomorrow.replace(/-/g, '') + '-';
        const last = await db.one('SELECT task_no FROM operation_tasks WHERE task_no LIKE ? ORDER BY task_no DESC LIMIT 1', [prefix + '%']);
        const no = prefix + String((last ? parseInt(String(last.task_no).slice(prefix.length), 10) || 0 : 0) + 1).padStart(3, '0');
        await db.query("INSERT INTO operation_tasks (task_no, task_type, title, greenhouse_id, plan_start, plan_end, status, notes) VALUES (?, 'scouting', ?, ?, ?, ?, 'pending', ?)",
          [no, ('Scout ' + g.code + ' for ' + p.en + ' (risk ' + p.risk + ' %)').slice(0, 150), g.id, tomorrow + ' 08:00:00', tomorrow + ' 10:00:00', ('pest:' + p.code + '; risk ' + p.risk + ' %; ' + why + '. ' + (p.advice[0] || '')).slice(0, 255)]);
        out.tasks.push({ task_no: no, greenhouse: g.code, pest: p.code, risk: p.risk });
        await logEvent('warning', g.code + ': ' + p.en + ' risk ' + p.risk + ' % - scouting task ' + no + ' created', g.code + '：' + p.zh + ' 风险 ' + p.risk + '% - 已创建巡查任务 ' + no);
      }
      const rule = catalog[p.code].rule || {};
      if (p.kind === 'disease' && delta > 0 && HUMID_FEATS.some(function (f) { return Number(rule[f]) > 0; })) {
        if (!authorized) { out.suggestions.push({ greenhouse: g.code, greenhouse_id: g.id, pest: p.code, risk: p.risk, field: 'hum_max', delta: -delta, reason: p.en + ' risk ' + p.risk + ' %: lower the humidity target by ' + delta + ' %RH for 48 h' }); continue; }
        const had = await db.one("SELECT id FROM climate_adjustments WHERE greenhouse_id=? AND field='hum_max' AND source_code=? AND expires_at > NOW()", [g.id, 'pest:' + p.code]);
        await db.query("INSERT INTO climate_adjustments (greenhouse_id, field, delta, source_code, reason, expires_at) VALUES (?, 'hum_max', ?, ?, ?, DATE_ADD(NOW(), INTERVAL 48 HOUR)) " +
          'ON DUPLICATE KEY UPDATE delta=VALUES(delta), reason=VALUES(reason), expires_at=VALUES(expires_at)', [g.id, -delta, 'pest:' + p.code, (p.en + ' risk ' + p.risk + ' %: humidity target -' + delta + ' %RH').slice(0, 255)]);
        if (!had) {
          out.corrections.push({ greenhouse: g.code, pest: p.code, field: 'hum_max', delta: -delta });
          await logEvent('warning', g.code + ': ' + p.en + ' risk ' + p.risk + ' % - humidity target lowered by ' + delta + ' %RH for 48 h', g.code + '：' + p.zh + ' 风险 ' + p.risk + '% - 湿度目标降低 ' + delta + '%RH，持续 48 小时');
        }
      }
    }
  }
  if (out.corrections.length) require('../cps/engine').requestTargets();
  return out;
}

function start() {
  if (timer) return;
  const run = function () {
    selfStudy(false).catch(function (e) { console.error('[ai] self-study failed:', e.message); })
      .then(function () { return pestActions(); }).catch(function (e) { console.error('[ai] pest actions failed:', e.message); });
  };
  setTimeout(run, 20000);
  timer = setInterval(run, 3600 * 1000);
  if (timer.unref) timer.unref();
}

/** Cached views (lib/cache.js): reused between pages and engine cycles until data changes or the TTL ends. */
const cache = require('./cache');
function growthCached(batchId) { return cache.memo('ai.growth:' + (batchId || ''), 600000, function () { return growth(batchId); }); }
function pestRiskCached(ghId) { return cache.memo('ai.pestRisk:' + (ghId || ''), 600000, function () { return pestRisk(ghId); }); }

module.exports = { dayStats: dayStats, rollupClimate: rollupClimate, trainYield: trainYield, predictYield: predictYield, resolveBatch: resolveBatch, yieldLive: yieldLive, activeModel: activeModel,
  pestRisk: pestRiskCached, pestRiskFresh: pestRisk, pestActions: pestActions, trainPests: trainPests, loadPests: loadPests, invalidatePests: invalidatePests, PEST_FEATS: PEST_FEATS, growth: growthCached, growthFresh: growth, selfStudy: selfStudy, start: start, settingsAi: settingsAi, parseModel: parseModel, Y_LABEL: Y_LABEL, P_LABEL: P_LABEL, cropBase: cropBase, ruleProb: ruleProb, pestFeatures: pestFeatures };
