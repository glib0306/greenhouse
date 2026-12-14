'use strict';
/**
 * Root-zone response model for fertigation (drain EC / drain pH after an irrigation run), run with onnxruntime-node.
 *
 * The model is a small MLP (Gemm + Relu) trained by analytics/fertigation.py on a SYNTHETIC root-zone mass-balance and
 * uptake simulation (see the card analytics/models/fertigation-ec.json). It is registered in ml_models (kind
 * 'fertigation', algorithm 'onnx-mlp', demo_data=1) and its file lives in <data>/fertigation. The fertigation controller
 * (cps/fertigation.js) asks it, before each run, which supply EC gives the wanted drain EC; without a model it falls
 * back to plain PI feedback on the recipe's target EC.
 *
 * Retraining (Python + analytics/pylib) adds the logged runs from fert_runs (their source - simulated or measured - is
 * kept and reported in the card) to the synthetic cases; a new version becomes active when its held-out drain-EC MAE is
 * not worse than the active one's (champion / challenger).
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const db = require('../db');
const config = require('../config');

const FEATURES = ['supply_ec', 'supply_ph', 'vol_l_m2', 'prev_ec', 'prev_ph', 'rad_mol', 'moisture', 'temp'];
const STARTER = path.join(config.SERVER_DIR, 'analytics', 'models', 'fertigation-ec.onnx');
const SCRIPT = path.join(config.SERVER_DIR, 'analytics', 'fertigation.py');
const MODEL_DIR = path.join(config.dataDir, 'fertigation');

function readCard(file) { try { return JSON.parse(fs.readFileSync(file.replace(/\.onnx$/, '.json'), 'utf8')); } catch (e) { return null; } }

/** Register the shipped starter model as version 1 when no fertigation model exists yet (idempotent). */
async function installStarter(userId) {
  const any = await db.one("SELECT COUNT(*) AS n FROM ml_models WHERE kind='fertigation'");
  if (any && Number(any.n) > 0) return { skipped: 'a fertigation model is already registered' };
  if (!fs.existsSync(STARTER)) return { skipped: 'starter model not found (' + STARTER + ')' };
  const card = readCard(STARTER) || {};
  if (!fs.existsSync(MODEL_DIR)) fs.mkdirSync(MODEL_DIR, { recursive: true });
  const file = 'fertigation-ec-v1.onnx';
  fs.copyFileSync(STARTER, path.join(MODEL_DIR, file));
  const metrics = Object.assign({}, card.metrics || {}, { file: file, starter: true, trained_on: card.trained_on || 'synthetic', sources: card.sources || null });
  const model = { file: file, inputs: card.inputs || FEATURES, outputs: card.outputs || ['drain_ec', 'drain_ph'], input_ranges: card.input_ranges || null, synthetic: true, starter: true, trained_on: card.trained_on || null, architecture: card.architecture || null };
  const ins = await db.query("INSERT INTO ml_models (kind, version, algorithm, status, trigger_type, reason, n_train, n_test, metrics, model, data_from, data_to, demo_data, trained_by, trained_at, activated_at) VALUES ('fertigation',1,'onnx-mlp','active','starter',?,?,?,?,?,NULL,CURDATE(),1,?,NOW(),NOW())",
    ['starter model, trained on a synthetic root-zone simulation (not measured data)', card.n_train || 0, card.n_val || 0, JSON.stringify(metrics), JSON.stringify(model), userId || null]);
  return { id: ins.insertId, version: 1, metrics: metrics.val || null };
}

let cached = { id: null, sess: null, error: null, row: null };
/** The active model (row, parsed card, ONNX Runtime session); session cached until another version becomes active. */
async function active() {
  const r = await db.one("SELECT id, version, algorithm, status, reason, n_train, n_test, metrics, model, demo_data, trained_at, activated_at FROM ml_models WHERE kind='fertigation' AND status='active' ORDER BY id DESC LIMIT 1");
  if (!r) { cached = { id: null, sess: null, error: 'no active fertigation model', row: null }; return null; }
  if (cached.id === r.id && (cached.sess || cached.error)) return cached;
  let model = {}, metrics = {};
  try { model = JSON.parse(r.model || '{}'); } catch (e) { model = {}; }
  try { metrics = JSON.parse(r.metrics || '{}'); } catch (e) { metrics = {}; }
  const file = path.join(MODEL_DIR, path.basename(model.file || ''));
  const out = { id: r.id, sess: null, error: null, row: { id: r.id, version: r.version, algorithm: r.algorithm, reason: r.reason, n_train: r.n_train, n_test: r.n_test, demo_data: r.demo_data, trained_at: r.trained_at, activated_at: r.activated_at, model: model, metrics: metrics, file: path.basename(file) } };
  try {
    if (!fs.existsSync(file)) throw new Error('model file missing (' + path.basename(file) + ')');
    const ort = require('onnxruntime-node');
    out.sess = await ort.InferenceSession.create(file);
  } catch (e) { out.error = e.message; }
  cached = out;
  return out;
}

/** Predict [drain_ec, drain_ph] for rows of the 8 inputs (FEATURES order). Null when no model can be run. */
async function predict(rows) {
  const m = await active();
  if (!m || !m.sess) return null;
  const ort = require('onnxruntime-node');
  const x = new Float32Array(rows.length * FEATURES.length);
  rows.forEach(function (r, i) { for (let j = 0; j < FEATURES.length; j++) x[i * FEATURES.length + j] = Number(r[j]); });
  const res = await m.sess.run({ x: new ort.Tensor('float32', x, [rows.length, FEATURES.length]) });
  const y = res.y.data;
  return rows.map(function (_, i) { return [y[2 * i], y[2 * i + 1]]; });
}

/** Clamp a feature row into the training envelope; returns the clamped row and the names that were outside. */
function clampToRanges(row, ranges) {
  const outside = [];
  const r = row.map(function (v, j) {
    const rg = ranges && ranges[FEATURES[j]]; if (!rg) return v;
    if (v < rg[0] || v > rg[1]) { outside.push(FEATURES[j]); return Math.max(rg[0], Math.min(rg[1], v)); }
    return v;
  });
  return { row: r, outside: outside };
}

/** Retrain with Python: synthetic cases + logged runs (fert_runs with features and drain values at the end). */
async function retrain(opts) {
  opts = opts || {};
  const runs = await db.query("SELECT features, drain_ec_end, drain_ph_end, source FROM fert_runs WHERE status='completed' AND features IS NOT NULL AND drain_ec_end IS NOT NULL AND drain_ph_end IS NOT NULL");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ghn-fert-'));
  try {
    const lines = [FEATURES.concat(['drain_ec', 'drain_ph', 'source']).join(',')];
    runs.forEach(function (r) {
      let f = null; try { f = JSON.parse(r.features); } catch (e) { f = null; }
      if (!f || !f.row || f.row.length !== FEATURES.length) return;
      lines.push(f.row.concat([r.drain_ec_end, r.drain_ph_end, String(r.source || 'simulated').replace(/,/g, ' ')]).join(','));
    });
    const csv = path.join(dir, 'runs.csv'); fs.writeFileSync(csv, lines.join('\n') + '\n');
    const vr = await db.one("SELECT MAX(version) AS v FROM ml_models WHERE kind='fertigation'"); const version = (vr && vr.v ? Number(vr.v) : 0) + 1;
    if (!fs.existsSync(MODEL_DIR)) fs.mkdirSync(MODEL_DIR, { recursive: true });
    const file = 'fertigation-ec-v' + version + '.onnx';
    const card = await new Promise(function (resolve, reject) {
      execFile(config.pythonBin, [SCRIPT, 'train', '--out', path.join(MODEL_DIR, file), '--extra', csv, '--seed', String(version + 6)], { timeout: 600000, maxBuffer: 4 * 1024 * 1024, windowsHide: true }, function (err, stdout) {
        let o = null; try { o = JSON.parse(String(stdout || '')); } catch (e) { o = null; }
        if (o && o.error) return reject(new Error(o.error));
        if (err || !o) return reject(new Error(err && err.code === 'ENOENT' ? 'Python not found (' + config.pythonBin + ')' : 'fertigation.py failed: ' + ((err && err.message) || 'no output').slice(0, 200)));
        resolve(o);
      });
    });
    const cur = await active();
    const curMae = cur && cur.row && cur.row.metrics && cur.row.metrics.val && cur.row.metrics.val.drain_ec ? cur.row.metrics.val.drain_ec.mae : null;
    const newMae = card.metrics.val.drain_ec.mae;
    const promote = opts.force || !cur || !cur.sess || curMae === null || newMae <= curMae * 1.05;
    const measured = Object.keys(card.sources || {}).some(function (k) { return /measured/.test(k); });
    const metrics = Object.assign({}, card.metrics, { file: file, trained_on: card.trained_on, sources: card.sources });
    const model = { file: file, inputs: card.inputs, outputs: card.outputs, input_ranges: card.input_ranges, synthetic: !measured, trained_on: card.trained_on, architecture: card.architecture };
    const ins = await db.query("INSERT INTO ml_models (kind, version, algorithm, status, trigger_type, reason, n_train, n_test, metrics, model, data_from, data_to, demo_data, trained_by, trained_at, activated_at) VALUES ('fertigation',?,'onnx-mlp',?,?,?,?,?,?,?,NULL,CURDATE(),?,?,NOW(),?)",
      [version, promote ? 'active' : 'rejected', opts.trigger || 'manual', ('synthetic root-zone simulation + ' + (lines.length - 1) + ' logged runs').slice(0, 255), card.n_train, card.n_val, JSON.stringify(metrics), JSON.stringify(model), measured ? 0 : 1, opts.userId || null, promote ? db.now() : null]);
    if (promote) await db.query("UPDATE ml_models SET status='retired' WHERE kind='fertigation' AND status='active' AND id<>?", [ins.insertId]);
    return { id: ins.insertId, version: version, status: promote ? 'active' : 'rejected', logged_runs: lines.length - 1, metrics: card.metrics, previous_mae: curMae };
  } finally { try { fs.readdirSync(dir).forEach(function (f) { fs.unlinkSync(path.join(dir, f)); }); fs.rmdirSync(dir); } catch (e) { /* temp */ } }
}

module.exports = { FEATURES: FEATURES, installStarter: installStarter, active: active, predict: predict, clampToRanges: clampToRanges, retrain: retrain };
