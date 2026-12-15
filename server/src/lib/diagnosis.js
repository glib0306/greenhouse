'use strict';
/**
 * Image diagnosis: which disease, pest, nutrient deficiency or other problem a crop photo most likely shows
 * (SRS 3.7, 4.2, 4.3). No diagnosis model ships with the system: a model must be trained on real, labelled photos of
 * the crops grown here, delivered as a signed package, and validated on photos confirmed on this site before use.
 *
 * Package (one file, e.g. on a USB stick), JSON:
 *   { "format": "ghn-model/1", "card": {...}, "onnx_sha256": "<hex>", "onnx_base64": "...",
 *     "signature": { "alg": "ed25519", "key_id": "<16 hex>", "value": "<base64>" } }
 * signed bytes = "ghn-model/1\n" + canonical JSON of card (sorted keys) + "\n" + onnx_sha256.
 * card: name, version, kind "diagnosis", publisher, crops (crop codes or "*"),
 *       input { size, mean[3], std[3], scale } (NCHW RGB, value/scale then (v-mean)/std),
 *       labels [{ code, type: healthy|pest|nutrient|abiotic|other, name_en, name_zh }] in output order,
 *       training { images, source }, validation { images, accuracy, dataset } as reported by the publisher,
 *       test_only (true for pipeline tests: never a real diagnosis).
 * server/tools/model-package.js creates keys, signs and verifies packages.
 *
 * Activation needs a local validation on photos confirmed here (at least ai.diagnosis_min_validation photos,
 * accuracy at least ai.diagnosis_min_accuracy), or an administrator's override with a reason (recorded and shown).
 * Results always carry confidence, alternatives and how to verify; nothing is treated or recorded automatically.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const db = require('../db');
const config = require('../config');

const DIR = path.join(config.dataDir, 'diagnosis');
const FORMAT = 'ghn-model/1';
const TYPES = ['healthy', 'pest', 'nutrient', 'abiotic', 'other'];
/** Labels besides the pest catalogue that a person can confirm on a photo. */
const EXTRA_CODES = [
  ['HEALTHY', 'healthy', 'Healthy', '健康'],
  ['DEF-N', 'nutrient', 'Nitrogen deficiency', '缺氮'], ['DEF-P', 'nutrient', 'Phosphorus deficiency', '缺磷'], ['DEF-K', 'nutrient', 'Potassium deficiency', '缺钾'],
  ['DEF-CA', 'nutrient', 'Calcium deficiency', '缺钙'], ['DEF-MG', 'nutrient', 'Magnesium deficiency', '缺镁'], ['DEF-FE', 'nutrient', 'Iron deficiency', '缺铁'],
  ['DEF-MN', 'nutrient', 'Manganese deficiency', '缺锰'], ['DEF-B', 'nutrient', 'Boron deficiency', '缺硼'],
  ['ABIOTIC', 'abiotic', 'Abiotic damage (heat, cold, sunscald, chemical)', '非生物损伤（高温、低温、日灼、药害）'],
  ['UNKNOWN', 'other', 'Not identified', '无法识别']
];
const GUIDE = {
  pest: ['Check several plants nearby and the undersides of leaves; record what you find as a scouting record.', '检查附近多株植物及叶背，并将发现登记为巡查记录。'],
  nutrient: ['Compare with the fertigation EC/pH and drain values; a leaf or substrate analysis confirms a deficiency.', '对照水肥 EC/pH 与回液数据；叶片或基质分析可确认缺素。'],
  abiotic: ['Check the climate history (temperature, light) and recent sprays for the area before treating anything.', '处理前先查看该区域的环境历史（温度、光照）与近期施药。'],
  healthy: ['No problem expected; keep scouting on the normal round.', '未见异常；按正常巡查继续。'],
  other: ['Not identified: take a sample to an agronomist or plant clinic.', '无法识别：请取样交农艺师或植物诊所鉴定。']
};

function canonical(v) {
  if (Array.isArray(v)) return '[' + v.map(canonical).join(',') + ']';
  if (v && typeof v === 'object') return '{' + Object.keys(v).sort().map(function (k) { return JSON.stringify(k) + ':' + canonical(v[k]); }).join(',') + '}';
  return JSON.stringify(v);
}
function signedBytes(card, sha) { return Buffer.from(FORMAT + '\n' + canonical(card) + '\n' + sha, 'utf8'); }
function keyIdOf(pem) { const der = crypto.createPublicKey(pem).export({ type: 'spki', format: 'der' }); return crypto.createHash('sha256').update(der).digest('hex').slice(0, 16); }
function err(status, msg) { const e = new Error(msg); e.status = status; return e; }
async function setting(k, d) { const r = await db.one('SELECT svalue FROM settings WHERE skey=?', [k]); return r && r.svalue !== null && r.svalue !== '' ? r.svalue : d; }

/** Every code a person may confirm: the pest catalogue plus EXTRA_CODES. */
async function labelCatalog() {
  const pests = await db.query('SELECT code, name_en, name_zh, kind, advice_en, advice_zh FROM pests WHERE is_active=1 ORDER BY sort_order, code');
  return EXTRA_CODES.map(function (x) { return { code: x[0], type: x[1], name_en: x[2], name_zh: x[3] }; })
    .concat(pests.map(function (p) { return { code: p.code, type: 'pest', name_en: p.name_en, name_zh: p.name_zh, kind: p.kind, advice_en: p.advice_en, advice_zh: p.advice_zh }; }));
}

function checkCard(c) {
  if (!c || typeof c !== 'object') throw err(400, 'Package has no model card');
  if (c.kind !== 'diagnosis') throw err(400, 'Model card kind must be "diagnosis"');
  ['name', 'version', 'publisher'].forEach(function (k) { if (!c[k] || typeof c[k] !== 'string') throw err(400, 'Model card needs ' + k); });
  const i = c.input || {};
  if (!(Number.isInteger(i.size) && i.size >= 16 && i.size <= 640)) throw err(400, 'card.input.size must be 16-640');
  ['mean', 'std'].forEach(function (k) { if (!Array.isArray(i[k]) || i[k].length !== 3 || !i[k].every(function (x) { return typeof x === 'number' && isFinite(x); })) throw err(400, 'card.input.' + k + ' must be 3 numbers'); });
  if (i.std.some(function (x) { return x === 0; })) throw err(400, 'card.input.std must not be 0');
  if (!(i.scale === 1 || i.scale === 255)) throw err(400, 'card.input.scale must be 1 or 255');
  if (!Array.isArray(c.labels) || c.labels.length < 2 || c.labels.length > 500) throw err(400, 'card.labels must list 2-500 labels in output order');
  c.labels.forEach(function (l, k) { if (!l || typeof l.code !== 'string' || !l.code || TYPES.indexOf(l.type) < 0) throw err(400, 'card.labels[' + k + '] needs a code and a type (' + TYPES.join(', ') + ')'); });
  if (!Array.isArray(c.crops) || !c.crops.length) throw err(400, 'card.crops must list the crop codes the model was trained for (or "*")');
}

async function ortSession(file) { return require('onnxruntime-node').InferenceSession.create(file); }

/** Imports a package file (e.g. from a USB stick). Returns the new candidate model; it is not used until activated. */
async function importPackage(file, userId) {
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) throw err(404, 'File not found: ' + file);
  if (fs.statSync(file).size > 400 * 1024 * 1024) throw err(400, 'Package larger than 400 MB');
  let pkg;
  try { pkg = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { throw err(400, 'Not a model package (JSON expected): ' + e.message); }
  if (pkg.format !== FORMAT) throw err(400, 'Unsupported package format: ' + pkg.format);
  checkCard(pkg.card);
  const onnx = Buffer.from(String(pkg.onnx_base64 || ''), 'base64');
  const sha = crypto.createHash('sha256').update(onnx).digest('hex');
  if (!onnx.length || sha !== pkg.onnx_sha256) throw err(400, 'Model file damaged: SHA-256 does not match the package');
  // signature
  let sig = 'unsigned', publisher = null;
  if (pkg.signature && pkg.signature.alg === 'ed25519' && pkg.signature.value) {
    const pub = await db.one("SELECT * FROM model_publishers WHERE key_id=? AND status='trusted' AND purpose='model'", [String(pkg.signature.key_id || '')]);
    if (!pub) throw err(409, 'Package signed by an unknown or revoked publisher key (' + pkg.signature.key_id + '). Add the publisher\'s public key first.');
    const ok = crypto.verify(null, signedBytes(pkg.card, sha), crypto.createPublicKey(pub.public_key_pem), Buffer.from(pkg.signature.value, 'base64'));
    if (!ok) throw err(409, 'Signature check failed: the package was changed after signing or the key does not match');
    sig = 'verified'; publisher = pub.name;
  } else if ((await setting('ai.allow_unsigned_models', 'false')) !== 'true') {
    throw err(409, 'Package is not signed. Only signed packages from trusted publishers can be imported (setting ai.allow_unsigned_models).');
  }
  const dup = await db.one("SELECT id, version FROM ml_models WHERE kind='diagnosis' AND model LIKE ?", ['%"sha256":"' + sha + '"%']);
  if (dup) throw err(409, 'This model is already imported (diagnosis model v' + dup.version + ')');
  fs.mkdirSync(DIR, { recursive: true });
  const fname = 'diagnosis-' + sha.slice(0, 12) + '.onnx';
  const full = path.join(DIR, fname);
  fs.writeFileSync(full, onnx);
  // the model must load and give one probability per label
  try {
    const ort = require('onnxruntime-node');
    const s = await ortSession(full);
    const S = pkg.card.input.size;
    const out = await s.run({ [s.inputNames[0]]: new ort.Tensor('float32', new Float32Array(3 * S * S), [1, 3, S, S]) });
    const o = out[s.outputNames[0]];
    if (o.data.length !== pkg.card.labels.length) throw new Error('model gives ' + o.data.length + ' outputs for ' + pkg.card.labels.length + ' labels');
  } catch (e) { try { fs.unlinkSync(full); } catch (x) { /* ignore */ } throw err(400, 'Model does not run as described by its card: ' + e.message); }
  const v = await db.one("SELECT COALESCE(MAX(version),0)+1 AS v FROM ml_models WHERE kind='diagnosis'");
  const meta = { file: fname, sha256: sha, card: pkg.card, signature: sig, key_id: pkg.signature ? pkg.signature.key_id : null, publisher: publisher || pkg.card.publisher, source_file: path.basename(file) };
  let ins;
  try {
  ins = await db.query("INSERT INTO ml_models (kind, version, algorithm, status, trigger_type, reason, n_train, n_test, metrics, model, demo_data, trained_by, trained_at) VALUES ('diagnosis',?,?,'candidate','import',?,?,?,?,?,?,?,NOW())",
    [v.v, 'onnx-classifier', ('Imported ' + path.basename(file)).slice(0, 250), Number((pkg.card.training || {}).images) || 0, Number((pkg.card.validation || {}).images) || 0,
      JSON.stringify({ reported: pkg.card.validation || null }), JSON.stringify(meta), pkg.card.test_only ? 1 : 0, userId || null]);
  } catch (e) { try { fs.unlinkSync(full); } catch (x) { /* ignore */ } throw e; }
  return { id: ins.insertId, version: v.v, signature: sig, publisher: meta.publisher, labels: pkg.card.labels.length, test_only: !!pkg.card.test_only };
}

async function loadModel(id) {
  const m = await db.one("SELECT * FROM ml_models WHERE id=? AND kind='diagnosis'", [id]);
  if (!m) throw err(404, 'Diagnosis model not found');
  m.meta = JSON.parse(m.model); m.metricsObj = m.metrics ? JSON.parse(m.metrics) : {};
  return m;
}
const sessions = {};
async function session(m) { const f = path.join(DIR, m.meta.file); if (!sessions[f]) sessions[f] = await ortSession(f); return sessions[f]; }

/** PNG (base64) -> probabilities per label, in label order. */
async function classify(m, pngB64) {
  const ort = require('onnxruntime-node'); const PNG = require('pngjs').PNG;
  const img = PNG.sync.read(Buffer.from(pngB64, 'base64'));
  const inp = m.meta.card.input, S = inp.size, W = img.width, H = img.height;
  const x = new Float32Array(3 * S * S);
  for (let y = 0; y < S; y++) {
    const fy = Math.min(H - 1, Math.max(0, (y + 0.5) * H / S - 0.5)), y0 = Math.floor(fy), y1 = Math.min(H - 1, y0 + 1), wy = fy - y0;
    for (let xx = 0; xx < S; xx++) {
      const fx = Math.min(W - 1, Math.max(0, (xx + 0.5) * W / S - 0.5)), x0 = Math.floor(fx), x1 = Math.min(W - 1, x0 + 1), wx = fx - x0;
      for (let c = 0; c < 3; c++) {
        const p = function (a, b) { return img.data[4 * (b * W + a) + c]; };
        const v = (p(x0, y0) * (1 - wx) + p(x1, y0) * wx) * (1 - wy) + (p(x0, y1) * (1 - wx) + p(x1, y1) * wx) * wy;
        x[c * S * S + y * S + xx] = ((inp.scale === 255 ? v / 255 : v) - inp.mean[c]) / inp.std[c];
      }
    }
  }
  const s = await session(m);
  const out = await s.run({ [s.inputNames[0]]: new ort.Tensor('float32', x, [1, 3, S, S]) });
  let p = Array.from(out[s.outputNames[0]].data);
  const sum = p.reduce(function (a, b) { return a + b; }, 0);
  if (p.some(function (v) { return v < 0; }) || Math.abs(sum - 1) > 0.01) { const mx = Math.max.apply(null, p); const e = p.map(function (v) { return Math.exp(v - mx); }); const t = e.reduce(function (a, b) { return a + b; }, 0); p = e.map(function (v) { return v / t; }); }
  return p;
}

async function activeModel() {
  const m = await db.one("SELECT id FROM ml_models WHERE kind='diagnosis' AND status='active' ORDER BY id DESC LIMIT 1");
  return m ? loadModel(m.id) : null;
}

/** Diagnosis of one photo with the active model. Stored on the photo; the person confirms what is on the plant. */
async function diagnose(imageId) {
  const m = await activeModel();
  if (!m) throw err(409, 'No diagnosis model is active. Import a signed model trained on your crops and validate it on confirmed photos first.');
  const im = await db.one('SELECT i.id, i.mime, i.data, i.batch_id, c.code AS crop_code FROM crop_images i LEFT JOIN batches b ON b.id=i.batch_id LEFT JOIN crops c ON c.id=b.crop_id WHERE i.id=?', [imageId]);
  if (!im) throw err(404, 'Image not found');
  if (im.mime !== 'image/png') throw err(400, 'Diagnosis needs a PNG photo');
  const probs = await classify(m, im.data);
  const card = m.meta.card;
  const cat = {}; (await labelCatalog()).forEach(function (l) { cat[l.code] = l; });
  const ranked = probs.map(function (p, i) { return { i: i, p: p }; }).sort(function (a, b) { return b.p - a.p; }).slice(0, 3).map(function (x) {
    const l = card.labels[x.i]; const c = cat[l.code] || {};
    return { code: l.code, type: l.type, name_en: l.name_en || c.name_en || l.code, name_zh: l.name_zh || c.name_zh || l.code, p: Math.round(x.p * 1000) / 1000, advice_en: c.advice_en || null, advice_zh: c.advice_zh || null };
  });
  const minP = Number(await setting('ai.diagnosis_uncertain_p', '0.6'));
  const uncertain = ranked[0].p < minP || (ranked[1] && ranked[0].p - ranked[1].p < 0.2);
  const inScope = card.crops.indexOf('*') >= 0 || (im.crop_code && card.crops.indexOf(im.crop_code) >= 0);
  const g = GUIDE[ranked[0].type] || GUIDE.other;
  const out = { model_id: m.id, model_version: m.version, model_name: card.name + ' ' + card.version, test_only: !!card.test_only, validated: !!m.meta.local_ok, signature: m.meta.signature,
    top: ranked, confidence: ranked[0].p, uncertain: uncertain, in_scope: !!inScope, crop_code: im.crop_code || null,
    verify_en: (uncertain ? 'Uncertain result: treat it as a hint only. ' : '') + (!inScope ? 'This crop is not among the crops the model was trained on. ' : '') + g[0] + ' Do not treat or report anything on this result alone.',
    verify_zh: (uncertain ? '结果不确定：仅供参考。' : '') + (!inScope ? '该作物不在模型训练范围内。' : '') + g[1] + '不要仅凭此结果用药或上报。',
    at: db.now() };
  await db.query('UPDATE crop_images SET diagnosis=?, diagnosed_at=NOW(), diagnosis_model_id=? WHERE id=?', [JSON.stringify(out), m.id, im.id]);
  return out;
}

/** Runs a model on every photo confirmed on this site and stores accuracy, per-label precision/recall and the confusion matrix. */
async function validate(modelId) {
  const m = await loadModel(modelId);
  const labels = m.meta.card.labels.map(function (l) { return l.code; });
  const rows = await db.query("SELECT id, data, confirmed_code FROM crop_images WHERE confirmed_code IS NOT NULL AND mime='image/png' ORDER BY id");
  const conf = labels.map(function () { return labels.map(function () { return 0; }); });
  let n = 0, correct = 0, outside = 0;
  for (const r of rows) {
    const t = labels.indexOf(r.confirmed_code);
    if (t < 0) { outside++; continue; }
    const p = await classify(m, r.data);
    let best = 0; p.forEach(function (v, i) { if (v > p[best]) best = i; });
    conf[t][best]++; n++; if (best === t) correct++;
  }
  const per = labels.map(function (code, i) {
    const tp = conf[i][i], actual = conf[i].reduce(function (a, b) { return a + b; }, 0), predicted = conf.reduce(function (a, row) { return a + row[i]; }, 0);
    return { code: code, n: actual, precision: predicted ? Math.round(1000 * tp / predicted) / 1000 : null, recall: actual ? Math.round(1000 * tp / actual) / 1000 : null };
  });
  const minN = Number(await setting('ai.diagnosis_min_validation', '30')), minAcc = Number(await setting('ai.diagnosis_min_accuracy', '0.85'));
  const acc = n ? Math.round(1000 * correct / n) / 1000 : null;
  const local = { n: n, accuracy: acc, outside_labels: outside, per_label: per, confusion: conf, labels: labels, min_n: minN, min_accuracy: minAcc, passed: n >= minN && acc !== null && acc >= minAcc, at: db.now() };
  m.metricsObj.local = local; m.meta.local_ok = local.passed;
  await db.query('UPDATE ml_models SET metrics=?, model=?, n_test=? WHERE id=?', [JSON.stringify(m.metricsObj), JSON.stringify(m.meta), n, m.id]);
  return local;
}

/** Makes a model the one in use. Without a passed local validation an override reason is required and kept. */
async function activate(modelId, opts, userId) {
  const m = await loadModel(modelId);
  const local = m.metricsObj.local;
  const passed = !!(local && local.passed);
  if (!passed) {
    const reason = String((opts && opts.reason) || '').trim();
    if (!(opts && opts.override) || reason.length < 10) throw err(409, local ? 'Local validation not passed (' + local.n + ' photos, accuracy ' + local.accuracy + '). Activating anyway needs override and a reason (10+ characters).' : 'Validate the model on confirmed photos first, or activate with override and a reason (10+ characters).');
    m.meta.override = { reason: reason.slice(0, 250), by: userId || null, at: db.now() };
  }
  m.meta.local_ok = passed;
  await db.query("UPDATE ml_models SET status='retired' WHERE kind='diagnosis' AND status='active' AND id<>?", [m.id]);
  await db.query("UPDATE ml_models SET status='active', activated_at=NOW(), model=? WHERE id=?", [JSON.stringify(m.meta), m.id]);
  return { id: m.id, validated: passed, override: !passed };
}

async function confirm(imageId, code, notes, userId) {
  const cat = await labelCatalog();
  if (!cat.some(function (l) { return l.code === code; })) throw err(400, 'Unknown diagnosis code: ' + code);
  const r = await db.query('UPDATE crop_images SET confirmed_code=?, confirmed_by=?, confirmed_at=NOW(), confirm_notes=? WHERE id=?', [code, userId, notes ? String(notes).slice(0, 255) : null, imageId]);
  if (!r.affectedRows) throw err(404, 'Image not found');
  return { id: Number(imageId), confirmed_code: code };
}

/** Confirmed photos per label: what a training or validation set can contain today. */
async function dataset() {
  const rows = await db.query("SELECT i.confirmed_code AS code, COALESCE(c.code, '-') AS crop, COUNT(*) AS n FROM crop_images i LEFT JOIN batches b ON b.id=i.batch_id LEFT JOIN crops c ON c.id=b.crop_id WHERE i.confirmed_code IS NOT NULL GROUP BY i.confirmed_code, crop ORDER BY i.confirmed_code, crop");
  const tot = await db.one('SELECT COUNT(*) AS n, SUM(confirmed_code IS NOT NULL) AS confirmed, SUM(diagnosis IS NOT NULL AND confirmed_code IS NULL) AS to_confirm FROM crop_images');
  return { rows: rows, images: Number(tot.n), confirmed: Number(tot.confirmed || 0), to_confirm: Number(tot.to_confirm || 0), recommended_per_label: 50 };
}

/** Writes confirmed photos as <code>/<id>.png plus labels.csv, for training on another machine. */
async function exportDataset() {
  const stamp = db.now().replace(/[-: ]/g, '').slice(0, 12);
  const out = path.join(config.dataDir, 'exports', 'diagnosis-' + stamp);
  const rows = await db.query("SELECT i.id, i.data, i.mime, i.confirmed_code, i.taken_at, i.confirmed_at, c.code AS crop, g.code AS greenhouse FROM crop_images i LEFT JOIN batches b ON b.id=i.batch_id LEFT JOIN crops c ON c.id=b.crop_id LEFT JOIN greenhouses g ON g.id=i.greenhouse_id WHERE i.confirmed_code IS NOT NULL ORDER BY i.id");
  if (!rows.length) throw err(409, 'No confirmed photos yet');
  fs.mkdirSync(out, { recursive: true });
  const csv = ['image_id,file,label,crop,greenhouse,taken_at,confirmed_at'];
  rows.forEach(function (r) {
    const dir = path.join(out, r.confirmed_code.replace(/[^A-Za-z0-9_-]/g, '_')); fs.mkdirSync(dir, { recursive: true });
    const f = r.id + (r.mime === 'image/png' ? '.png' : '.jpg');
    fs.writeFileSync(path.join(dir, f), Buffer.from(r.data, 'base64'));
    csv.push([r.id, path.basename(dir) + '/' + f, r.confirmed_code, r.crop || '', r.greenhouse || '', String(r.taken_at), String(r.confirmed_at)].join(','));
  });
  fs.writeFileSync(path.join(out, 'labels.csv'), csv.join('\n') + '\n');
  fs.writeFileSync(path.join(out, 'README.txt'), 'Greenhouse IIMS diagnosis dataset, exported ' + db.now() + '\nOne folder per confirmed label; labels.csv lists every photo.\nTrain an image classifier (e.g. MobileNet / EfficientNet) on these photos, export it to ONNX (input [1,3,S,S] RGB, output one probability per label),\nthen package and sign it with server/tools/model-package.js and import the package in Crop Vision -> Diagnosis.\nKeep a part of the photos out of training: the system validates every model on the photos confirmed on site.\n');
  return { dir: out, images: rows.length, labels: Object.keys(rows.reduce(function (a, r) { a[r.confirmed_code] = 1; return a; }, {})).length };
}

/** Package files on removable drives (root, \models, \ghn-models) and in <data>/model-inbox. */
function findPackages() {
  const dirs = [path.join(config.dataDir, 'model-inbox')];
  if (process.platform === 'win32') 'DEFGHIJKLMNOPQRSTUVWXYZ'.split('').forEach(function (d) { dirs.push(d + ':\\', d + ':\\models', d + ':\\ghn-models'); });
  else ['/media', '/mnt'].forEach(function (b) { try { fs.readdirSync(b).forEach(function (x) { dirs.push(path.join(b, x), path.join(b, x, 'models')); }); } catch (e) { /* none */ } });
  const out = [];
  dirs.forEach(function (d) { try { fs.readdirSync(d).forEach(function (f) { if (/\.ghnmodel$/i.test(f)) { const full = path.join(d, f); const st = fs.statSync(full); out.push({ path: full, size_bytes: st.size, modified: db.formatDate(st.mtime) }); } }); } catch (e) { /* drive not present */ } });
  return out;
}

module.exports = { importPackage: importPackage, validate: validate, activate: activate, diagnose: diagnose, confirm: confirm, dataset: dataset, exportDataset: exportDataset,
  findPackages: findPackages, labelCatalog: labelCatalog, loadModel: loadModel, keyIdOf: keyIdOf, signedBytes: signedBytes, canonical: canonical, FORMAT: FORMAT, DIR: DIR };
