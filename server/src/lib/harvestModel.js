'use strict';
/**
 * Harvest forecast: yield (kg/m2) and days from start to harvest per growing batch, from a small neural network
 * (MLP, Gemm + Relu) trained offline by analytics/harvest.py and shipped as analytics/models/harvest-yield.onnx with
 * its model card harvest-yield.json. The card says what the network was trained on (simulated batches from the LUE
 * crop model plus the demo database's harvests - not field-measured), so every output is a MODEL ESTIMATE.
 *
 * Inference runs in Node with onnxruntime-node. Input: one row of raw features (order in the card); the network
 * standardises them itself and returns [yield kg/m2, days]. The same feature builder is used by the training-data
 * generator (server/scripts/harvest-sim.js), so training and inference cannot drift apart.
 *
 * Registry: ml_models kind 'harvest', algorithm 'onnx-mlp', demo_data 1. ensure() registers the shipped file once
 * (keyed by its SHA-256; a retrained file becomes the next version). Forecasts are kept per batch in
 * harvest_forecasts (and the yield also in ml_predictions kind 'harvest') and resolved against the harvest.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const db = require('../db');
const config = require('../config');

const DAY = 86400000;
const MODEL_FILE = path.join(config.SERVER_DIR, 'analytics', 'models', 'harvest-yield.onnx');
const CARD_FILE = MODEL_FILE.replace(/\.onnx$/, '.json');
/** Crops of the seeded catalogue with a one-hot input; other crops are described by their parameters only. */
const CROP_CODES = ['CR-001', 'CR-002', 'CR-003', 'CR-004', 'CR-005', 'CR-006', 'CR-007', 'CR-008', 'CR-009', 'CR-010', 'CR-011', 'CR-012'];
const BASE_FEATURES = ['cycle_mid', 'cycle_span', 't_opt', 'dli_target', 'doy_sin', 'doy_cos', 'log_area', 't_mean', 'dli_mean', 'co2_mean', 'gdd10_day', 'compliance'];
const FEATURES = CROP_CODES.map(function (c) { return 'crop_' + c; }).concat(BASE_FEATURES);

const ymd = function (v) { return v ? (v instanceof Date ? db.formatDate(v) : String(v)).slice(0, 10) : null; };
const addDays = function (d, n) { const t = new Date(ymd(d) + 'T00:00:00'); t.setDate(t.getDate() + n); return db.formatDate(t).slice(0, 10); };
const daysBetween = function (a, b) { return Math.round((new Date(ymd(b) + 'T00:00:00') - new Date(ymd(a) + 'T00:00:00')) / DAY); };
const num = function (v) { return v === null || v === undefined || v === '' ? null : Number(v); };
const round = function (v, d) { if (v === null || v === undefined || !isFinite(v)) return null; const f = Math.pow(10, d === undefined ? 2 : d); return Math.round(v * f) / f; };
const mean = function (a) { let s = 0; for (let i = 0; i < a.length; i++) s += a[i]; return a.length ? s / a.length : null; };

/** Crop descriptors (catalogue values; defaults where the crop has none). */
function cropDesc(c) {
  const lo = num(c.cycle_days_min), hi = num(c.cycle_days_max);
  const cmin = lo || hi || 40, cmax = hi || lo || 40;
  const tmin = num(c.temp_min) === null ? 18 : num(c.temp_min), tmax = num(c.temp_max) === null ? 26 : num(c.temp_max);
  return { cycle_mid: (cmin + cmax) / 2, cycle_span: cmax - cmin, t_opt: (tmin + tmax) / 2, t_min: tmin, t_max: tmax, dli_target: num(c.dli_target) || 14, cycle_min: cmin, cycle_max: cmax };
}

/** Climate summary of daily rows [{t, dli, co2}]: mean temperature, DLI, CO2 and degree-days above 10 C per day. */
function climateSummary(days) {
  const t = days.map(function (d) { return d.t; }).filter(function (v) { return v !== null && v !== undefined; });
  const l = days.map(function (d) { return d.dli; }).filter(function (v) { return v !== null && v !== undefined; });
  const c = days.map(function (d) { return d.co2; }).filter(function (v) { return v !== null && v !== undefined && v > 0; });
  return { t_mean: mean(t), dli_mean: mean(l), co2_mean: c.length ? mean(c) : null, gdd10_day: t.length ? mean(t.map(function (v) { return Math.max(0, v - 10); })) : null };
}

/** Feature object of one batch (raw values; the network standardises). */
function featureRow(crop, startDate, areaM2, clim, compliance) {
  const o = {}; const cd = cropDesc(crop);
  CROP_CODES.forEach(function (c) { o['crop_' + c] = (crop.code || crop.crop_code) === c ? 1 : 0; });
  const s = new Date(ymd(startDate) + 'T00:00:00'); const doy = Math.floor((s - new Date(s.getFullYear(), 0, 0)) / DAY);
  o.cycle_mid = cd.cycle_mid; o.cycle_span = cd.cycle_span; o.t_opt = cd.t_opt; o.dli_target = cd.dli_target;
  o.doy_sin = Math.sin(2 * Math.PI * doy / 365.25); o.doy_cos = Math.cos(2 * Math.PI * doy / 365.25);
  o.log_area = Math.log10(Math.max(1, Number(areaM2) || 100));
  o.t_mean = clim.t_mean === null ? cd.t_opt : clim.t_mean;
  o.dli_mean = clim.dli_mean === null ? cd.dli_target : clim.dli_mean;
  o.co2_mean = clim.co2_mean === null ? 420 : clim.co2_mean;
  o.gdd10_day = clim.gdd10_day === null ? Math.max(0, o.t_mean - 10) : clim.gdd10_day;
  o.compliance = compliance === null || compliance === undefined ? 90 : Math.max(0, Math.min(100, Number(compliance)));
  return o;
}

/* ---------------- model file, card and registry ---------------- */
let cardCache = { mtime: 0, card: null };
function card() {
  if (!fs.existsSync(CARD_FILE)) return null;
  const mt = fs.statSync(CARD_FILE).mtimeMs;
  if (cardCache.card && cardCache.mtime === mt) return cardCache.card;
  try { cardCache = { mtime: mt, card: JSON.parse(fs.readFileSync(CARD_FILE, 'utf8')) }; } catch (e) { cardCache = { mtime: 0, card: null }; }
  return cardCache.card;
}
function sha256(file) { return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'); }

let ensuring = null;
/** Register the shipped model in ml_models (idempotent; a changed file becomes a new active version). */
async function ensure(userId) {
  if (!fs.existsSync(MODEL_FILE)) return { skipped: 'model file not found (' + MODEL_FILE + '): run analytics/harvest.py train' };
  const c = card(); if (!c) return { skipped: 'model card harvest-yield.json missing or invalid' };
  const sha = sha256(MODEL_FILE);
  const rows = await db.query("SELECT id, version, status, model FROM ml_models WHERE kind='harvest' ORDER BY version DESC");
  const same = rows.filter(function (r) { try { return JSON.parse(r.model || '{}').sha256 === sha; } catch (e) { return false; } })[0];
  if (same) {
    if (same.status !== 'active' && !rows.some(function (r) { return r.status === 'active'; })) await db.query("UPDATE ml_models SET status='active', activated_at=NOW() WHERE id=?", [same.id]);
    return { id: same.id, version: same.version, existing: true };
  }
  const version = (rows.length ? Number(rows[0].version) : 0) + 1;
  const metrics = Object.assign({}, c.metrics || {}, { trained_on: c.trained_on });
  const model = { file: path.basename(MODEL_FILE), sha256: sha, features: c.features, targets: c.targets, trained_on: c.trained_on, n_sim: c.n_sim, n_db: c.n_db, trained_at: c.trained_at, estimate: true };
  const ins = await db.query("INSERT INTO ml_models (kind, version, algorithm, status, trigger_type, reason, n_train, n_test, metrics, model, data_from, data_to, demo_data, trained_by, trained_at, activated_at) VALUES ('harvest',?,'onnx-mlp','active','starter',?,?,?,?,?,NULL,CURDATE(),1,?,NOW(),NOW())",
    [version, String(c.trained_on || 'harvest model').slice(0, 255), c.n_train || 0, c.n_val || 0, JSON.stringify(metrics), JSON.stringify(model), userId || null]);
  await db.query("UPDATE ml_models SET status='retired' WHERE kind='harvest' AND status='active' AND id<>?", [ins.insertId]);
  return { id: ins.insertId, version: version, registered: true };
}
function ensureOnce() { if (!ensuring) ensuring = ensure().catch(function (e) { ensuring = null; throw e; }); return ensuring; }

async function activeModel() {
  await ensureOnce();
  const r = await db.one("SELECT id, version, metrics, model, trained_at, demo_data FROM ml_models WHERE kind='harvest' AND status='active' ORDER BY id DESC LIMIT 1");
  if (!r) return null;
  let m = {}; try { m = JSON.parse(r.model || '{}'); } catch (e) { m = {}; }
  return { id: r.id, version: r.version, metrics: r.metrics ? JSON.parse(r.metrics) : null, trained_on: m.trained_on, features: m.features || FEATURES, demo_data: !!r.demo_data, trained_at: r.trained_at, sha256: m.sha256 };
}

let session = { sha: null, sess: null };
async function getSession() {
  const ort = require('onnxruntime-node');
  const sha = sha256(MODEL_FILE);
  if (session.sess && session.sha === sha) return session.sess;
  session = { sha: sha, sess: await ort.InferenceSession.create(MODEL_FILE) };
  return session.sess;
}

/** Run the network on feature objects; returns [{kg_m2, days}]. */
async function predictRows(rows) {
  if (!rows.length) return [];
  const c = card(); if (!c) throw new Error('harvest model card missing');
  const names = c.features; const F = names.length;
  const x = new Float32Array(rows.length * F);
  rows.forEach(function (o, i) { names.forEach(function (n, j) { const v = Number(o[n]); x[i * F + j] = isFinite(v) ? v : 0; }); });
  const ort = require('onnxruntime-node'); const sess = await getSession();
  const out = await sess.run({ x: new ort.Tensor('float32', x, [rows.length, F]) });
  const y = out.y.data;
  return rows.map(function (o, i) { return { kg_m2: Math.max(0, y[2 * i]), days: Math.max(1, y[2 * i + 1]) }; });
}

/* ---------------- per-batch features from the database ---------------- */
const BATCH_SQL = 'SELECT b.id, b.batch_no, b.crop_id, b.greenhouse_id, b.zone_id, b.start_date, b.harvest_date, b.area_m2, b.yield_kg, b.status, b.climate_score, ' +
  'c.code, c.name_en AS crop_name, c.name_zh AS crop_name_zh, c.category, c.cycle_days_min, c.cycle_days_max, c.temp_min, c.temp_max, c.dli_target, g.code AS greenhouse_code, z.code AS zone_code ' +
  'FROM batches b JOIN crops c ON c.id=b.crop_id JOIN greenhouses g ON g.id=b.greenhouse_id LEFT JOIN zones z ON z.id=b.zone_id ';

/**
 * Climate and compliance of a batch between start and end: measured days (>= 12 h) from climate_daily; with fewer
 * than 3, the greenhouse's last 14 days; else the crop's optimum (source 'assumed'). Compliance: the batch's CPS
 * score (stored at harvest, else computed from the hourly readings), else the share of days whose mean
 * temperature is inside the crop range +/- 2 C.
 */
async function batchClimate(b, end, opts) {
  opts = opts || {};
  const start = ymd(b.start_date);
  let rows = await db.query('SELECT day, t_mean, dli, co2_mean, hours FROM climate_daily WHERE greenhouse_id=? AND day BETWEEN ? AND ? AND hours >= 12 AND t_mean IS NOT NULL ORDER BY day', [b.greenhouse_id, start, end]);
  let source = 'measured';
  if (rows.length < 3) {
    rows = await db.query('SELECT day, t_mean, dli, co2_mean, hours FROM climate_daily WHERE greenhouse_id=? AND day <= ? AND hours >= 12 AND t_mean IS NOT NULL ORDER BY day DESC LIMIT 14', [b.greenhouse_id, end]);
    source = rows.length ? 'recent' : 'assumed';
  }
  const days = rows.map(function (r) { return { t: num(r.t_mean), dli: num(r.dli), co2: num(r.co2_mean) }; });
  const sum = climateSummary(days);
  let compliance = num(b.climate_score); let csrc = compliance !== null ? 'cps' : null;
  if (compliance === null && opts.cps !== false) {
    try { const cc = await require('./chain').climateCompliance(db.query, b.id, end); if (cc && cc.score !== null) { compliance = cc.score; csrc = 'cps'; } } catch (e) { /* no sensor data */ }
  }
  if (compliance === null && days.length) {
    const cd = cropDesc(b); const ok = days.filter(function (d) { return d.t !== null && d.t >= cd.t_min - 2 && d.t <= cd.t_max + 2; }).length;
    compliance = 100 * ok / days.length; csrc = 'daily';
  }
  return { summary: sum, days: days.length, source: source, compliance: compliance, compliance_source: csrc || 'assumed' };
}

/** Forecast every growing batch (in progress / on hold, started); stores the latest forecast per batch. */
async function forecastGrowing(opts) {
  opts = opts || {};
  const m = await activeModel();
  if (!m) return { model: null, rows: [], note: 'No harvest model: run analytics/harvest.py train (see the card)' };
  const today = db.today();
  const batches = await db.query(BATCH_SQL + "WHERE b.status IN ('in_progress','on_hold') AND b.start_date <= ?" + (opts.batchId ? ' AND b.id=?' : '') + ' ORDER BY b.start_date', opts.batchId ? [today, opts.batchId] : [today]);
  const harvested = batches.length ? await db.query('SELECT batch_id, SUM(quantity_kg) AS kg, COUNT(*) AS n, MIN(harvested_on) AS first_on FROM harvest_records WHERE batch_id IN (?) GROUP BY batch_id', [batches.map(function (b) { return b.id; })]) : [];
  const hb = {}; harvested.forEach(function (h) { hb[h.batch_id] = h; });
  const ctx = []; const feats = [];
  for (const b of batches) {
    const cl = await batchClimate(b, today);
    ctx.push(cl); feats.push(featureRow(b, b.start_date, b.area_m2, cl.summary, cl.compliance));
  }
  const preds = await predictRows(feats);
  const mae = m.metrics && m.metrics.val ? m.metrics.val : {};
  const ranges = (card() || {}).feature_ranges || null;
  const out = [];
  for (let i = 0; i < batches.length; i++) {
    const b = batches[i], p = preds[i], cl = ctx[i];
    // Inputs outside the training range (+/- 5 % of the span) are flagged; days are kept within 0.5 x minimum .. 2 x maximum cycle
    const oor = ranges ? Object.keys(ranges).filter(function (n) { const v = feats[i][n], rg = ranges[n], span = (rg[1] - rg[0]) || 1; return v < rg[0] - 0.05 * span || v > rg[1] + 0.05 * span; }) : [];
    const cd = cropDesc(b); const dLo = Math.max(1, 0.5 * cd.cycle_min), dHi = 2 * cd.cycle_max;
    const clamped = p.days < dLo || p.days > dHi; if (clamped) p.days = Math.min(dHi, Math.max(dLo, p.days));
    const area = num(b.area_m2); const days = Math.round(p.days);
    const pdate = addDays(b.start_date, days);
    const row = { batch_id: b.id, batch_no: b.batch_no, crop_id: b.crop_id, crop_code: b.code, crop_name: b.crop_name, crop_name_zh: b.crop_name_zh, greenhouse_id: b.greenhouse_id, greenhouse_code: b.greenhouse_code, zone_code: b.zone_code,
      status: b.status, start_date: ymd(b.start_date), planned_harvest: ymd(b.harvest_date), area_m2: area, age_days: daysBetween(b.start_date, today),
      predicted_kg_m2: round(p.kg_m2, 2), predicted_kg: area ? round(p.kg_m2 * area, 0) : null, predicted_days: round(p.days, 1), predicted_date: pdate,
      kg_m2_range: mae.kg_m2_mae !== undefined ? [round(Math.max(0, p.kg_m2 - mae.kg_m2_mae), 2), round(p.kg_m2 + mae.kg_m2_mae, 2)] : null,
      days_range: mae.days_mae !== undefined ? [round(Math.max(1, p.days - mae.days_mae), 0), round(p.days + mae.days_mae, 0)] : null,
      harvested_kg: hb[b.id] ? round(Number(hb[b.id].kg), 1) : 0, harvests: hb[b.id] ? Number(hb[b.id].n) : 0,
      climate: { source: cl.source, days: cl.days, t_mean: round(cl.summary.t_mean, 1), dli_mean: round(cl.summary.dli_mean, 1), co2_mean: round(cl.summary.co2_mean, 0), compliance: round(cl.compliance, 1), compliance_source: cl.compliance_source },
      out_of_range: oor, clamped: clamped, estimate: true };
    out.push(row);
    if (opts.store !== false) {
      await db.query('INSERT INTO harvest_forecasts (batch_id, model_id, made_on, predicted_kg_m2, predicted_days, predicted_date, predicted_kg, features) VALUES (?,?,?,?,?,?,?,?) ' +
        'ON DUPLICATE KEY UPDATE made_on=IF(resolved_at IS NULL, VALUES(made_on), made_on), predicted_kg_m2=IF(resolved_at IS NULL, VALUES(predicted_kg_m2), predicted_kg_m2), predicted_days=IF(resolved_at IS NULL, VALUES(predicted_days), predicted_days), ' +
        'predicted_date=IF(resolved_at IS NULL, VALUES(predicted_date), predicted_date), predicted_kg=IF(resolved_at IS NULL, VALUES(predicted_kg), predicted_kg), features=IF(resolved_at IS NULL, VALUES(features), features)',
        [b.id, m.id, today, p.kg_m2, p.days, pdate, area ? p.kg_m2 * area : null, JSON.stringify(feats[i])]);
      const lo = row.kg_m2_range ? row.kg_m2_range[0] : null, hi = row.kg_m2_range ? row.kg_m2_range[1] : null;
      await db.query("INSERT INTO ml_predictions (model_id, kind, batch_id, predicted, low, high) VALUES (?, 'harvest', ?, ?, ?, ?) ON DUPLICATE KEY UPDATE predicted=IF(resolved_at IS NULL, VALUES(predicted), predicted), low=IF(resolved_at IS NULL, VALUES(low), low), high=IF(resolved_at IS NULL, VALUES(high), high)",
        [m.id, b.id, p.kg_m2, lo, hi]);
    }
  }
  return { model: { id: m.id, version: m.version, trained_on: m.trained_on, metrics: m.metrics, trained_at: m.trained_at, demo_data: m.demo_data }, rows: out };
}

/** Compare the stored forecasts of a completed batch with its harvest. */
async function resolve(batchId) {
  const b = await db.one('SELECT start_date, harvest_date, yield_kg, area_m2, status FROM batches WHERE id=?', [batchId]);
  if (!b || b.status !== 'completed' || !(Number(b.yield_kg) > 0) || !(Number(b.area_m2) > 0) || !b.harvest_date) return null;
  const a = Number(b.yield_kg) / Number(b.area_m2); const days = daysBetween(b.start_date, b.harvest_date);
  await db.query('UPDATE harvest_forecasts SET actual_kg_m2=?, actual_days=?, err_kg_m2=predicted_kg_m2-?, err_days=predicted_days-?, resolved_at=NOW() WHERE batch_id=? AND resolved_at IS NULL', [a, days, a, days, batchId]);
  await db.query("UPDATE ml_predictions SET actual=?, abs_err=ABS(predicted-?), resolved_at=NOW() WHERE batch_id=? AND kind='harvest' AND resolved_at IS NULL", [a, a, batchId]);
  return { actual_kg_m2: a, actual_days: days };
}

/**
 * Hindcast: for completed batches without a forecast of the active model, predict as the model would have early in
 * the season - climate known up to made_on = start + 14 days (or a quarter of the shortest cycle), compliance from
 * those days only (not the CPS score stored at harvest) - and compare with the harvest. Rows are marked
 * features.hindcast = true and shown as hindcasts; they measure the model on harvests it did not see at that date.
 */
async function hindcast(opts) {
  opts = opts || {};
  const m = await activeModel(); if (!m) return { model: null, made: 0 };
  const days = Number(opts.days) > 0 ? Number(opts.days) : 120;
  const rows = await db.query(BATCH_SQL + "WHERE b.status='completed' AND b.harvest_date >= DATE_SUB(CURDATE(), INTERVAL ? DAY) AND b.yield_kg > 0 AND b.area_m2 > 0 " +
    'AND NOT EXISTS (SELECT 1 FROM harvest_forecasts f WHERE f.batch_id=b.id AND f.model_id=?) ORDER BY b.harvest_date DESC LIMIT ?', [days, m.id, Number(opts.limit) || 40]);
  let made = 0;
  for (const b of rows) {
    const cd = cropDesc(b);
    const lead = Math.max(3, Math.min(14, Math.round(cd.cycle_min / 4)));
    const madeOn = addDays(b.start_date, lead);
    if (madeOn >= ymd(b.harvest_date)) continue;
    const cl = await batchClimate(Object.assign({}, b, { climate_score: null }), madeOn, { cps: false });
    const feat = featureRow(b, b.start_date, b.area_m2, cl.summary, cl.compliance);
    const p = (await predictRows([feat]))[0];
    const dLo = Math.max(1, 0.5 * cd.cycle_min), dHi = 2 * cd.cycle_max; p.days = Math.min(dHi, Math.max(dLo, p.days));
    const area = Number(b.area_m2);
    await db.query('INSERT IGNORE INTO harvest_forecasts (batch_id, model_id, made_on, predicted_kg_m2, predicted_days, predicted_date, predicted_kg, features) VALUES (?,?,?,?,?,?,?,?)',
      [b.id, m.id, madeOn, p.kg_m2, p.days, addDays(b.start_date, Math.round(p.days)), p.kg_m2 * area, JSON.stringify(Object.assign({ hindcast: true, climate_days: cl.days, climate_source: cl.source }, feat))]);
    const a = Number(b.yield_kg) / area, ad = daysBetween(b.start_date, b.harvest_date);
    await db.query('UPDATE harvest_forecasts SET actual_kg_m2=?, actual_days=?, err_kg_m2=predicted_kg_m2-?, err_days=predicted_days-?, resolved_at=NOW() WHERE batch_id=? AND model_id=? AND resolved_at IS NULL', [a, ad, a, ad, b.id, m.id]);
    made++;
  }
  return { model: m.id, made: made };
}

/** Resolved forecasts (model estimate vs actual). */
async function accuracy() {
  const rows = await db.query('SELECT f.*, b.batch_no, c.name_en AS crop_name, c.name_zh AS crop_name_zh, m.version FROM harvest_forecasts f JOIN batches b ON b.id=f.batch_id JOIN crops c ON c.id=b.crop_id JOIN ml_models m ON m.id=f.model_id WHERE f.resolved_at IS NOT NULL ORDER BY f.resolved_at DESC LIMIT 50');
  const ek = rows.map(function (r) { return Math.abs(Number(r.err_kg_m2)); }), ed = rows.map(function (r) { return Math.abs(Number(r.err_days)); });
  return { n: rows.length, mae_kg_m2: round(mean(ek), 3), mae_days: round(mean(ed), 1), rows: rows.map(function (r) {
    return { batch_id: r.batch_id, batch_no: r.batch_no, crop_name: r.crop_name, crop_name_zh: r.crop_name_zh, model_version: r.version, made_on: ymd(r.made_on), predicted_kg_m2: round(Number(r.predicted_kg_m2), 2), actual_kg_m2: round(Number(r.actual_kg_m2), 2),
      predicted_days: round(Number(r.predicted_days), 1), actual_days: r.actual_days, predicted_date: ymd(r.predicted_date), resolved_at: r.resolved_at, hindcast: /"hindcast":true/.test(String(r.features || '')) };
  }) };
}

module.exports = { MODEL_FILE: MODEL_FILE, CARD_FILE: CARD_FILE, CROP_CODES: CROP_CODES, FEATURES: FEATURES, cropDesc: cropDesc, climateSummary: climateSummary, featureRow: featureRow,
  card: card, ensure: ensure, ensureOnce: ensureOnce, activeModel: activeModel, predictRows: predictRows, batchClimate: batchClimate, BATCH_SQL: BATCH_SQL, forecastGrowing: forecastGrowing, resolve: resolve, accuracy: accuracy, hindcast: hindcast };
