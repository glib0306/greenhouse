'use strict';
/**
 * Image-based crop monitoring and disease detection, local and offline.
 *
 * analytics/vision.py does the work with OpenCV and ONNX Runtime (Python, analytics/pylib): synthetic training
 * images, training of the per-pixel model (numpy) with export to ONNX, and analysis (canopy cover, share of the
 * canopy per symptom class, lesion count, overlay). Where Python with its libraries is not installed (the desktop
 * build ships without the 370 MB pylib) the analysis runs the same ONNX model in Node with onnxruntime-node on the
 * PNG (pngjs) with the same 6-channel preprocessing (OpenCV's RGB->HSV formula); training then needs Python.
 *
 * Models are versioned in ml_models (kind 'vision', algorithm 'onnx-cnn'); the file lives in data/vision. A new
 * version becomes active when no model is active or its held-out mIoU is at least the active one's (champion /
 * challenger), or on request. A symptom share at or above vision.alert_pct proposes a scouting record.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const db = require('../db');
const config = require('../config');

const CLASSES = ['background', 'healthy', 'chlorosis', 'necrosis', 'powdery'];
/** Symptom class -> pest catalogue code it most likely indicates (null: check nutrition / virus / mites). */
const SYMPTOM_PEST = { powdery: 'POWDERY', necrosis: 'BOTRYTIS', chlorosis: null };
const SCRIPT = path.join(config.SERVER_DIR, 'analytics', 'vision.py');
const MODEL_DIR = path.join(config.dataDir, 'vision');

function tmpDir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'ghn-vision-')); }
function rmDir(d) { try { fs.readdirSync(d).forEach(function (f) { fs.unlinkSync(path.join(d, f)); }); fs.rmdirSync(d); } catch (e) { /* temp */ } }

/** Run vision.py; resolves with its JSON, rejects with its error message. */
function py(args, timeoutMs) {
  return new Promise(function (resolve, reject) {
    execFile(config.pythonBin, [SCRIPT].concat(args), { timeout: timeoutMs || 60000, maxBuffer: 8 * 1024 * 1024, windowsHide: true }, function (err, stdout) {
      let o = null; try { o = JSON.parse(String(stdout || '')); } catch (e) { o = null; }
      if (o && o.error) return reject(new Error(o.error));
      if (err || !o) return reject(new Error(err && err.code === 'ENOENT' ? 'Python not found (' + config.pythonBin + ')' : 'vision.py failed: ' + ((err && err.message) || 'no output').slice(0, 200)));
      resolve(o);
    });
  });
}

let probe = { at: 0, value: undefined };
/** Python + OpenCV + ONNX Runtime available? Cached 10 min (1 min after a failure). */
async function pythonInfo() {
  const ttl = probe.value ? 600000 : 60000;
  if (probe.value !== undefined && Date.now() - probe.at < ttl) return probe.value;
  let v = null; try { v = await py(['ping'], 30000); } catch (e) { v = null; }
  probe = { at: Date.now(), value: v };
  return v;
}

async function activeModel() {
  const r = await db.one("SELECT id, version, model, metrics, demo_data, trained_at, activated_at FROM ml_models WHERE kind='vision' AND status='active' ORDER BY id DESC LIMIT 1");
  if (!r) return null;
  const m = JSON.parse(r.model || '{}'); const file = path.join(MODEL_DIR, path.basename(m.file || ''));
  return { id: r.id, version: r.version, file: file, exists: fs.existsSync(file), classes: m.classes || CLASSES, metrics: r.metrics ? JSON.parse(r.metrics) : null, synthetic: !!m.synthetic, trained_at: r.trained_at };
}

/* ---------------- Node fallback: onnxruntime-node on a PNG ---------------- */
function hsvOpenCv(r, g, b) { // OpenCV 8-bit: H 0..180, S, V 0..255
  const v = Math.max(r, g, b), mn = Math.min(r, g, b), d = v - mn;
  const s = v === 0 ? 0 : 255 * d / v;
  let h = 0;
  if (d !== 0) { if (v === r) h = 60 * (g - b) / d; else if (v === g) h = 120 + 60 * (b - r) / d; else h = 240 + 60 * (r - g) / d; }
  if (h < 0) h += 360;
  return [Math.round(h / 2), Math.round(s), v];
}
async function analyseNode(model, png) {
  const ort = require('onnxruntime-node'); const PNG = require('pngjs').PNG;
  const img = PNG.sync.read(png); const w = img.width, h = img.height, n = w * h;
  if (w * h > 1024 * 1024) throw new Error('Image too large for the Node analysis (max 1 megapixel)');
  const x = new Float32Array(6 * n);
  for (let i = 0; i < n; i++) {
    const r = img.data[4 * i], g = img.data[4 * i + 1], b = img.data[4 * i + 2]; const hsv = hsvOpenCv(r, g, b);
    x[i] = r / 255; x[n + i] = g / 255; x[2 * n + i] = b / 255; x[3 * n + i] = hsv[0] / 180; x[4 * n + i] = hsv[1] / 255; x[5 * n + i] = hsv[2] / 255;
  }
  const sess = await ort.InferenceSession.create(model.file);
  const outp = await sess.run({ x: new ort.Tensor('float32', x, [1, 6, h, w]) });
  const p = outp.prob.data; const cls = new Uint8Array(n); const conf = new Float32Array(n);
  for (let i = 0; i < n; i++) { let best = 0, bv = -1; for (let c = 0; c < CLASSES.length; c++) { const v = p[c * n + i]; if (v > bv) { bv = v; best = c; } } cls[i] = best; conf[i] = bv; }
  const cnt = new Array(CLASSES.length).fill(0); let csum = 0;
  for (let i = 0; i < n; i++) { cnt[cls[i]]++; if (cls[i] > 0) csum += conf[i]; }
  const canopy = n - cnt[0]; const pct = {};
  for (let c = 1; c < CLASSES.length; c++) pct[CLASSES[c]] = canopy ? Math.round(10000 * cnt[c] / canopy) / 100 : 0;
  const symptom = Math.round(100 * (pct.chlorosis + pct.necrosis + pct.powdery)) / 100;
  const top = ['chlorosis', 'necrosis', 'powdery'].sort(function (a, b) { return pct[b] - pct[a]; })[0];
  // Overlay: symptom pixels tinted (no morphology / lesion count in the fallback)
  const COL = { 2: [240, 220, 40], 3: [140, 60, 30], 4: [240, 240, 240] };
  const ov = new PNG({ width: w, height: h });
  for (let i = 0; i < n; i++) { const c = COL[cls[i]]; for (let k = 0; k < 3; k++) ov.data[4 * i + k] = c ? Math.round(0.35 * img.data[4 * i + k] + 0.65 * c[k]) : img.data[4 * i + k]; ov.data[4 * i + 3] = 255; }
  return { res: { width: w, height: h, canopy_pct: Math.round(10000 * canopy / n) / 100, class_pct: pct, symptom_pct: symptom, top_class: pct[top] > 0 ? top : 'healthy', lesions: null,
    confidence: canopy ? Math.round(1000 * csum / canopy) / 1000 : null, engine: 'node: onnxruntime-node (no OpenCV post-processing)' }, overlay: PNG.sync.write(ov) };
}

/* ---------------- Analysis ---------------- */
async function settingAlert() { const r = await db.one("SELECT svalue FROM settings WHERE skey='vision.alert_pct'"); const v = r ? Number(r.svalue) : NaN; return isFinite(v) ? v : 3; }

function suggestion(res, alertPct) {
  if (!res || res.symptom_pct < alertPct || res.top_class === 'healthy') return null;
  const p = res.symptom_pct; const sev = p < 5 ? 1 : p < 15 ? 2 : p < 30 ? 3 : 4;
  return { symptom: res.top_class, pest_code: SYMPTOM_PEST[res.top_class] || null, severity: sev, incidence_pct: Math.min(100, Math.round(p * 10) / 10),
    note: res.top_class === 'chlorosis' ? 'Yellowing: check nutrition (EC, N/Mg/Fe), root health, virus and spider mites' : res.top_class === 'necrosis' ? 'Necrotic spots: check for grey mould (Botrytis) or leaf-spot diseases' : 'White patches: check for powdery mildew' };
}

/** Analyse a stored image with the active model; stores and returns the result. */
async function analyse(imageId) {
  const im = await db.one('SELECT id, mime, data FROM crop_images WHERE id=?', [imageId]);
  if (!im) { const e = new Error('Image not found'); e.status = 404; throw e; }
  const model = await activeModel();
  if (!model || !model.exists) { const e = new Error('No vision model yet: generate the synthetic training set and train one (Vision page)'); e.status = 409; throw e; }
  const buf = Buffer.from(im.data, 'base64');
  let res, overlay;
  if (await pythonInfo()) {
    const d = tmpDir();
    try {
      const f = path.join(d, 'in' + (/jpe?g/.test(im.mime) ? '.jpg' : '.png')); fs.writeFileSync(f, buf);
      res = await py(['infer', '--model', model.file, '--image', f, '--overlay', path.join(d, 'ov.png')], 60000);
      overlay = fs.readFileSync(path.join(d, 'ov.png'));
    } finally { rmDir(d); }
  } else {
    if (im.mime !== 'image/png') { const e = new Error('Without Python/OpenCV only PNG images can be analysed'); e.status = 409; throw e; }
    const o = await analyseNode(model, buf); res = o.res; overlay = o.overlay;
  }
  res.model_version = model.version; res.synthetic_model = model.synthetic;
  res.suggestion = suggestion(res, await settingAlert());
  res.overlay = overlay.toString('base64');
  await db.query("UPDATE crop_images SET analysis=?, model_version=?, canopy_pct=?, symptom_pct=?, top_class=?, status=IF(status='new','analysed',status) WHERE id=?",
    [JSON.stringify(res), model.version, res.canopy_pct, res.symptom_pct, res.top_class, imageId]);
  await require('./imageHistory').record(imageId, 'vision', res);
  return res;
}

/** Synthetic labelled images from the crop photos (database/crop-photos), stored for training. */
async function synthesize(n, userId) {
  if (!(await pythonInfo())) { const e = new Error('Generating training images needs Python with OpenCV (analytics/pylib)'); e.status = 409; throw e; }
  const d = tmpDir();
  try {
    const o = await py(['synth', '--photos', path.join(config.SERVER_DIR, 'database', 'crop-photos'), '--out', d, '--n', String(n), '--seed', String(Date.now() % 100000)], 180000);
    let k = 0;
    for (const it of o.images) {
      const img = fs.readFileSync(path.join(d, it.name + '.png')); const mask = fs.readFileSync(path.join(d, it.name + '_mask.png'));
      await db.query("INSERT INTO crop_images (taken_at, mime, data, width, height, source, label_mask, use_for_training, status, notes, created_by) VALUES (NOW(), 'image/png', ?, 192, 192, 'synthetic', ?, 1, 'labelled', ?, ?)",
        [img.toString('base64'), mask.toString('base64'), ('SYNTHETIC training image from ' + it.photo + ' (drawn leaves and painted symptoms)').slice(0, 255), userId || null]);
      k++;
    }
    return { created: k, synthetic: true };
  } finally { rmDir(d); }
}

/**
 * Starter model shipped in analytics/models (trained on synthetic images, see leafseg-starter.json). Registered as
 * version 1 when no vision model exists yet, so photos can be analysed on installations without Python.
 */
const STARTER = path.join(config.SERVER_DIR, 'analytics', 'models', 'leafseg-starter.onnx');
async function installStarter(userId) {
  const any = await db.one("SELECT COUNT(*) AS n FROM ml_models WHERE kind='vision'");
  if (any && Number(any.n) > 0) return { skipped: 'a vision model is already registered' };
  if (!fs.existsSync(STARTER)) return { skipped: 'starter model not found (' + STARTER + ')' };
  let meta = {}; try { meta = JSON.parse(fs.readFileSync(STARTER.replace(/\.onnx$/, '.json'), 'utf8')); } catch (e) { meta = {}; }
  if (!fs.existsSync(MODEL_DIR)) fs.mkdirSync(MODEL_DIR, { recursive: true });
  const file = 'leafseg-v1.onnx'; fs.copyFileSync(STARTER, path.join(MODEL_DIR, file));
  const m = Object.assign({}, meta.metrics || {}, { file: file, starter: true });
  const ins = await db.query("INSERT INTO ml_models (kind, version, algorithm, status, trigger_type, reason, n_train, n_test, metrics, model, data_from, data_to, demo_data, trained_by, trained_at, activated_at) VALUES ('vision',1,'onnx-cnn','active','starter',?,?,?,?,?,NULL,CURDATE(),1,?,NOW(),NOW())",
    ['starter model, trained on synthetic images', meta.n_train || null, meta.n_val || null, JSON.stringify(m), JSON.stringify({ file: file, classes: meta.classes || CLASSES, synthetic: true, starter: true }), userId || null]);
  return { id: ins.insertId, version: 1, miou: m.miou === undefined ? null : m.miou };
}

/**
 * One synthetic "field photo" for demo data: drawn leaves with the given symptom kinds (2 chlorosis, 3 necrosis,
 * 4 powdery) at a severity 0-1, stored unlabelled like an uploaded photo (source 'synthetic') and analysed.
 */
async function addSynthetic(o) {
  if (!(await pythonInfo())) { const e = new Error('Generating images needs Python with OpenCV (analytics/pylib)'); e.status = 409; throw e; }
  const d = tmpDir();
  try {
    const out = await py(['synth', '--photos', path.join(config.SERVER_DIR, 'database', 'crop-photos'), '--out', d, '--n', '1', '--seed', String(o.seed || 1), '--kinds', (o.kinds || []).join(','), '--severity', String(o.severity || 0), '--size', String(o.size || 256)], 60000);
    const it = out.images[0]; const img = fs.readFileSync(path.join(d, it.name + '.png'));
    const ins = await db.query("INSERT INTO crop_images (greenhouse_id, batch_id, taken_at, mime, data, width, height, source, use_for_training, status, notes, created_by) VALUES (?, ?, ?, 'image/png', ?, ?, ?, 'synthetic', 0, 'new', ?, ?)",
      [o.greenhouse_id || null, o.batch_id || null, o.taken_at || db.now(), img.toString('base64'), o.size || 256, o.size || 256, String(o.notes || 'SYNTHETIC demo photo').slice(0, 255), o.userId || null]);
    let analysis = null; try { analysis = await analyse(ins.insertId); } catch (e) { analysis = { error: e.message }; }
    return { id: ins.insertId, analysis: analysis };
  } finally { rmDir(d); }
}

/** Train a new version on the labelled images (use_for_training); champion / challenger on held-out mIoU. */
async function train(opts) {
  opts = opts || {};
  if (!(await pythonInfo())) { const e = new Error('Training needs Python with numpy, OpenCV and ONNX Runtime (analytics/pylib)'); e.status = 409; throw e; }
  const rows = await db.query('SELECT id, source, data, label_mask FROM crop_images WHERE use_for_training=1 AND label_mask IS NOT NULL ORDER BY id');
  if (rows.length < 5) { const e = new Error('Need at least 5 labelled images (found ' + rows.length + ')'); e.status = 409; throw e; }
  const d = tmpDir();
  try {
    rows.forEach(function (r) { fs.writeFileSync(path.join(d, 'img' + r.id + '.png'), Buffer.from(r.data, 'base64')); fs.writeFileSync(path.join(d, 'img' + r.id + '_mask.png'), Buffer.from(r.label_mask, 'base64')); });
    const vr = await db.one("SELECT MAX(version) AS v FROM ml_models WHERE kind='vision'"); const version = (vr && vr.v ? Number(vr.v) : 0) + 1;
    if (!fs.existsSync(MODEL_DIR)) fs.mkdirSync(MODEL_DIR, { recursive: true });
    const file = 'leafseg-v' + version + '.onnx';
    const m = await py(['train', '--data', d, '--out', path.join(MODEL_DIR, file)], 900000);
    const synthetic = rows.every(function (r) { return r.source === 'synthetic'; });
    const cur = await activeModel();
    const promote = opts.force || !cur || !cur.exists || (m.miou !== null && (cur.metrics && cur.metrics.miou !== null ? m.miou >= cur.metrics.miou - 0.01 : true));
    const status = promote ? 'active' : 'rejected';
    const ins = await db.query("INSERT INTO ml_models (kind, version, algorithm, status, trigger_type, reason, n_train, n_test, metrics, model, data_from, data_to, demo_data, trained_by, trained_at, activated_at) VALUES ('vision',?,'onnx-cnn',?,?,?,?,?,?,?,NULL,CURDATE(),?,?,NOW(),?)",
      [version, status, opts.trigger || 'manual', (opts.reason || (synthetic ? 'synthetic training images' : 'labelled images')).slice(0, 255), m.n_train, m.n_val, JSON.stringify(m), JSON.stringify({ file: file, classes: m.classes, synthetic: synthetic, sources: rows.reduce(function (o, r) { o[r.source] = (o[r.source] || 0) + 1; return o; }, {}) }), synthetic ? 1 : 0, opts.userId || null, promote ? db.now() : null]);
    if (promote) await db.query("UPDATE ml_models SET status='retired' WHERE kind='vision' AND status='active' AND id<>?", [ins.insertId]);
    await db.query("INSERT INTO events (category, severity, message_en, message_zh) VALUES ('ai', 'info', ?, ?)", [('Vision model v' + version + ' ' + status + ' (mIoU ' + m.miou + ', ' + rows.length + ' images' + (synthetic ? ', synthetic' : '') + ')').slice(0, 255), ('视觉模型 v' + version + (promote ? ' 已启用' : ' 未采用') + '（mIoU ' + m.miou + '）').slice(0, 255)]);
    return { id: ins.insertId, version: version, status: status, metrics: m, synthetic: synthetic, previous: cur ? { version: cur.version, miou: cur.metrics ? cur.metrics.miou : null } : null };
  } finally { rmDir(d); }
}

module.exports = { CLASSES: CLASSES, SYMPTOM_PEST: SYMPTOM_PEST, pythonInfo: pythonInfo, activeModel: activeModel, analyse: analyse, synthesize: synthesize, train: train, installStarter: installStarter, addSynthetic: addSynthetic, suggestion: suggestion, analyseNode: analyseNode, hsvOpenCv: hsvOpenCv };
