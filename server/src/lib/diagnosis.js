'use strict';
/**
 * Image models for crop photos (SRS 3.7, 3.8, 4.2, 4.3), one governed slot per task:
 *
 *   diagnosis      classification: disease, pest, nutrient deficiency, abiotic damage, healthy   truth: confirmed_code
 *   maturity       classification: unripe … overripe; "ripe" means ready to harvest              truth: confirmed_maturity
 *   grade          classification: visual quality grade A / B / C / Rejected                    truth: confirmed_grade
 *   fruit_count    counting: fruits in the photo                                                  truth: fruit_count
 *   flower_count   counting: open flowers in the photo                                            truth: flower_count
 *   plant_count    counting: plants in the photo                                                  truth: plant_count
 *   weed           classification: weed cover none / low / medium / high                          truth: confirmed_weed
 *   plant_id       classification: which crop the plant is (crop catalogue), checked against the
 *                  photo's batch so a wrong tray or row label shows up                            truth: confirmed_plant
 *   fruit_size     measurement: fruit diameter in mm                                              truth: fruit_size_mm
 *   plant_height   measurement: plant height in cm                                                truth: plant_height_cm
 *
 * No model ships with the system: each must be trained on real, labelled photos of the crops grown here, delivered as a
 * signed package, and validated on photos confirmed on this site before use.
 *
 * Package (one file, e.g. on a USB stick), JSON:
 *   { "format": "ghn-model/1", "card": {...}, "onnx_sha256": "<hex>", "onnx_base64": "...",
 *     "signature": { "alg": "ed25519", "key_id": "<16 hex>", "value": "<base64>" } }
 * signed bytes = "ghn-model/1\n" + canonical JSON of card (sorted keys) + "\n" + onnx_sha256.
 * card: name, version, kind (one of the tasks above), publisher, crops (crop codes or "*"),
 *       input { size, mean[3], std[3], scale } (NCHW RGB, value/scale then (v-mean)/std),
 *       classification: labels [{ code, type, name_en, name_zh }] in output order (one probability each);
 *       counting: output "count" (one value) or "density" (a map whose sum is the count),
 *       measurement: output "value" (one number) and unit (mm for fruit_size, cm for plant_height); capture says how
 *       photos must be taken for the size to be valid (distance, reference marker), shown with every result,
 *       training { images, source }, validation { images, accuracy | mae | mape, dataset } as reported by the publisher,
 *       test_only (true for pipeline tests: never a real result).
 * server/tools/model-package.js creates keys, signs and verifies packages.
 *
 * Activation needs a local validation on photos confirmed here: at least ai.diagnosis_min_validation photos and, for
 * classification, accuracy ≥ ai.diagnosis_min_accuracy, for counting, mean absolute percentage error ≤
 * ai.count_max_mape, for measurement ≤ ai.measure_max_mape; otherwise an administrator's override with a reason (recorded and shown with every result).
 * Results carry confidence or error, alternatives and how to verify; nothing is acted on automatically.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const db = require('../db');
const config = require('../config');

const DIR = path.join(config.dataDir, 'diagnosis');
const FORMAT = 'ghn-model/1';
const TYPES = ['healthy', 'pest', 'nutrient', 'abiotic', 'other', 'maturity', 'grade', 'weed', 'crop'];
/** Labels besides the pest catalogue that a person can confirm on a photo. */
const EXTRA_CODES = [
  ['HEALTHY', 'healthy', 'Healthy', '健康'],
  ['DEF-N', 'nutrient', 'Nitrogen deficiency', '缺氮'], ['DEF-P', 'nutrient', 'Phosphorus deficiency', '缺磷'], ['DEF-K', 'nutrient', 'Potassium deficiency', '缺钾'],
  ['DEF-CA', 'nutrient', 'Calcium deficiency', '缺钙'], ['DEF-MG', 'nutrient', 'Magnesium deficiency', '缺镁'], ['DEF-FE', 'nutrient', 'Iron deficiency', '缺铁'],
  ['DEF-MN', 'nutrient', 'Manganese deficiency', '缺锰'], ['DEF-B', 'nutrient', 'Boron deficiency', '缺硼'],
  ['ABIOTIC', 'abiotic', 'Abiotic damage (heat, cold, sunscald, chemical)', '非生物损伤（高温、低温、日灼、药害）'],
  ['UNKNOWN', 'other', 'Not identified', '无法识别']
];
const MATURITY = [['UNRIPE', 'Unripe', '未成熟'], ['BREAKER', 'Breaker (first colour)', '转色期'], ['TURNING', 'Turning', '变色期'], ['RIPE', 'Ripe (ready to harvest)', '成熟（可采收）'], ['OVERRIPE', 'Overripe', '过熟']];
const GRADES = [['A', 'Grade A', 'A 级'], ['B', 'Grade B', 'B 级'], ['C', 'Grade C', 'C 级'], ['REJECTED', 'Rejected', '不合格']];
const WEEDS = [['NONE', 'No weeds', '无杂草'], ['LOW', 'Few weeds (under 5 % of the ground)', '少量杂草（地面 5% 以下）'], ['MEDIUM', 'Weeds on 5-25 % of the ground', '杂草覆盖地面 5-25%'], ['HIGH', 'Weeds on over 25 % of the ground', '杂草覆盖地面 25% 以上']];
const TASKS = {
  diagnosis: { type: 'class', truth: 'confirmed_code', en: 'Diagnosis', zh: '诊断' },
  maturity: { type: 'class', truth: 'confirmed_maturity', en: 'Maturity / harvest readiness', zh: '成熟度 / 可采收' },
  grade: { type: 'class', truth: 'confirmed_grade', en: 'Visual quality grade', zh: '外观质量等级' },
  fruit_count: { type: 'count', truth: 'fruit_count', en: 'Fruit count', zh: '果实计数' },
  flower_count: { type: 'count', truth: 'flower_count', en: 'Flower count', zh: '花朵计数' },
  plant_count: { type: 'count', truth: 'plant_count', en: 'Plant count', zh: '植株计数' },
  weed: { type: 'class', truth: 'confirmed_weed', en: 'Weed cover', zh: '杂草覆盖' },
  plant_id: { type: 'class', truth: 'confirmed_plant', en: 'Plant identification', zh: '植物识别' },
  fruit_size: { type: 'measure', truth: 'fruit_size_mm', unit: 'mm', min: 1, max: 500, en: 'Fruit size (diameter)', zh: '果实大小（直径）' },
  plant_height: { type: 'measure', truth: 'plant_height_cm', unit: 'cm', min: 0.5, max: 1500, en: 'Plant height', zh: '株高' }
};
const GUIDE = {
  pest: ['Check several plants nearby and the undersides of leaves; record what you find as a scouting record.', '检查附近多株植物及叶背，并将发现登记为巡查记录。'],
  nutrient: ['Compare with the fertigation EC/pH and drain values; a leaf or substrate analysis confirms a deficiency.', '对照水肥 EC/pH 与回液数据；叶片或基质分析可确认缺素。'],
  abiotic: ['Check the climate history (temperature, light) and recent sprays for the area before treating anything.', '处理前先查看该区域的环境历史（温度、光照）与近期施药。'],
  healthy: ['No problem expected; keep scouting on the normal round.', '未见异常；按正常巡查继续。'],
  other: ['Not identified: take a sample to an agronomist or plant clinic.', '无法识别：请取样交农艺师或植物诊所鉴定。'],
  maturity: ['Check colour and firmness of several fruits before planning the harvest; one photo shows only part of the crop.', '安排采收前请检查多个果实的颜色与硬度；一张照片只代表部分作物。'],
  grade: ['Check the grade on a sample of the harvested lot with the quality standard before selling it.', '销售前请按质量标准对采收批次抽样核对等级。'],
  count: ['Counts from one photo cover only what the camera sees; count a few plants by hand to check before using the number for a forecast.', '单张照片的计数仅覆盖镜头所见；用于预测前请人工抽查几株核对。'],
  weed: ['Walk the bed, the paths and under the canopy; record the weeds found as a scouting observation before choosing hand weeding or a treatment.', '巡查苗床、过道及冠层下方；先将发现的杂草登记为巡查记录，再决定人工除草或处理方式。'],
  plant_id: ['Check the tray or row label and the batch record; a plant that does not match its batch may be a mix-up at sowing or transplanting.', '核对穴盘或种植行标签与批次记录；与批次不符的植株可能是播种或移栽时混淆。'],
  measure: ['A size from a photo depends on distance and angle; measure a few with a calliper or ruler before using the number.', '照片测得的尺寸取决于拍摄距离与角度；使用前请用卡尺或尺子实测几株核对。']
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
function task(t) { if (!TASKS[t]) throw err(400, 'Unknown image task: ' + t); return TASKS[t]; }

/** Labels a person may confirm for a classification task. */
async function labelCatalog(t) {
  t = t || 'diagnosis';
  if (t === 'maturity') return MATURITY.map(function (x) { return { code: x[0], type: 'maturity', name_en: x[1], name_zh: x[2] }; });
  if (t === 'grade') return GRADES.map(function (x) { return { code: x[0], type: 'grade', name_en: x[1], name_zh: x[2] }; });
  if (t === 'weed') return WEEDS.map(function (x) { return { code: x[0], type: 'weed', name_en: x[1], name_zh: x[2] }; });
  if (t === 'plant_id') {
    const crops = await db.query('SELECT code, name_en, name_zh FROM crops ORDER BY code');
    return crops.map(function (c) { return { code: c.code, type: 'crop', name_en: c.name_en, name_zh: c.name_zh }; })
      .concat([{ code: 'WEED', type: 'weed', name_en: 'A weed, not a crop', name_zh: '杂草（非作物）' }, { code: 'UNKNOWN', type: 'other', name_en: 'Not identified', name_zh: '无法识别' }]);
  }
  if (t !== 'diagnosis') return [];
  const pests = await db.query('SELECT code, name_en, name_zh, kind, advice_en, advice_zh FROM pests WHERE is_active=1 ORDER BY sort_order, code');
  return EXTRA_CODES.map(function (x) { return { code: x[0], type: x[1], name_en: x[2], name_zh: x[3] }; })
    .concat(pests.map(function (p) { return { code: p.code, type: 'pest', name_en: p.name_en, name_zh: p.name_zh, kind: p.kind, advice_en: p.advice_en, advice_zh: p.advice_zh }; }));
}

function checkCard(c) {
  if (!c || typeof c !== 'object') throw err(400, 'Package has no model card');
  if (!TASKS[c.kind]) throw err(400, 'Model card kind must be one of: ' + Object.keys(TASKS).join(', '));
  ['name', 'version', 'publisher'].forEach(function (k) { if (!c[k] || typeof c[k] !== 'string') throw err(400, 'Model card needs ' + k); });
  const i = c.input || {};
  if (!(Number.isInteger(i.size) && i.size >= 16 && i.size <= 640)) throw err(400, 'card.input.size must be 16-640');
  ['mean', 'std'].forEach(function (k) { if (!Array.isArray(i[k]) || i[k].length !== 3 || !i[k].every(function (x) { return typeof x === 'number' && isFinite(x); })) throw err(400, 'card.input.' + k + ' must be 3 numbers'); });
  if (i.std.some(function (x) { return x === 0; })) throw err(400, 'card.input.std must not be 0');
  if (!(i.scale === 1 || i.scale === 255)) throw err(400, 'card.input.scale must be 1 or 255');
  if (TASKS[c.kind].type === 'class') {
    if (!Array.isArray(c.labels) || c.labels.length < 2 || c.labels.length > 500) throw err(400, 'card.labels must list 2-500 labels in output order');
    c.labels.forEach(function (l, k) { if (!l || typeof l.code !== 'string' || !l.code || TYPES.indexOf(l.type) < 0) throw err(400, 'card.labels[' + k + '] needs a code and a type (' + TYPES.join(', ') + ')'); });
  } else if (TASKS[c.kind].type === 'measure') {
    if (c.output !== 'value') throw err(400, 'card.output must be "value" (one number) for a measurement model');
    if (c.unit !== TASKS[c.kind].unit) throw err(400, 'card.unit must be "' + TASKS[c.kind].unit + '" for ' + c.kind);
    if (c.capture !== undefined && typeof c.capture !== 'string') throw err(400, 'card.capture must be text (how photos are taken for a valid size)');
  } else if (['count', 'density'].indexOf(c.output) < 0) throw err(400, 'card.output must be "count" (one value) or "density" (a map summed to the count)');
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
  const kind = pkg.card.kind, T = TASKS[kind];
  const onnx = Buffer.from(String(pkg.onnx_base64 || ''), 'base64');
  const sha = crypto.createHash('sha256').update(onnx).digest('hex');
  if (!onnx.length || sha !== pkg.onnx_sha256) throw err(400, 'Model file damaged: SHA-256 does not match the package');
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
  const dup = await db.one('SELECT id, version FROM ml_models WHERE kind=? AND model LIKE ?', [kind, '%"sha256":"' + sha + '"%']);
  if (dup) throw err(409, 'This model is already imported (' + kind + ' model v' + dup.version + ')');
  fs.mkdirSync(DIR, { recursive: true });
  const fname = kind + '-' + sha.slice(0, 12) + '.onnx';
  const full = path.join(DIR, fname);
  fs.writeFileSync(full, onnx);
  try {
    const ort = require('onnxruntime-node');
    const s = await ortSession(full);
    const S = pkg.card.input.size;
    const out = await s.run({ [s.inputNames[0]]: new ort.Tensor('float32', new Float32Array(3 * S * S), [1, 3, S, S]) });
    const o = out[s.outputNames[0]];
    if (T.type === 'class' && o.data.length !== pkg.card.labels.length) throw new Error('model gives ' + o.data.length + ' outputs for ' + pkg.card.labels.length + ' labels');
    if (T.type === 'count' && pkg.card.output === 'count' && o.data.length !== 1) throw new Error('a "count" model must give one value, this one gives ' + o.data.length);
    if (T.type === 'measure' && o.data.length !== 1) throw new Error('a measurement model must give one value, this one gives ' + o.data.length);
  } catch (e) { try { fs.unlinkSync(full); } catch (x) { /* ignore */ } throw err(400, 'Model does not run as described by its card: ' + e.message); }
  const v = await db.one('SELECT COALESCE(MAX(version),0)+1 AS v FROM ml_models WHERE kind=?', [kind]);
  const meta = { file: fname, sha256: sha, card: pkg.card, signature: sig, key_id: pkg.signature ? pkg.signature.key_id : null, publisher: publisher || pkg.card.publisher, source_file: path.basename(file) };
  let ins;
  try {
    ins = await db.query("INSERT INTO ml_models (kind, version, algorithm, status, trigger_type, reason, n_train, n_test, metrics, model, demo_data, trained_by, trained_at) VALUES (?,?,?,'candidate','import',?,?,?,?,?,?,?,NOW())",
      [kind, v.v, T.type === 'class' ? 'onnx-classifier' : T.type === 'measure' ? 'onnx-regressor' : 'onnx-counter', ('Imported ' + path.basename(file)).slice(0, 250), Number((pkg.card.training || {}).images) || 0, Number((pkg.card.validation || {}).images) || 0,
        JSON.stringify({ reported: pkg.card.validation || null }), JSON.stringify(meta), pkg.card.test_only ? 1 : 0, userId || null]);
  } catch (e) { try { fs.unlinkSync(full); } catch (x) { /* ignore */ } throw e; }
  return { id: ins.insertId, kind: kind, version: v.v, signature: sig, publisher: meta.publisher, labels: T.type === 'class' ? pkg.card.labels.length : 0, test_only: !!pkg.card.test_only };
}

async function loadModel(id) {
  const m = await db.one('SELECT * FROM ml_models WHERE id=? AND kind IN (?)', [id, Object.keys(TASKS)]);
  if (!m) throw err(404, 'Image model not found');
  m.meta = JSON.parse(m.model); m.metricsObj = m.metrics ? JSON.parse(m.metrics) : {};
  return m;
}
const sessions = {};
async function session(m) { const f = path.join(DIR, m.meta.file); if (!sessions[f]) sessions[f] = await ortSession(f); return sessions[f]; }

/** PNG (base64) -> raw model output. */
async function runModel(m, pngB64) {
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
  return Array.from(out[s.outputNames[0]].data);
}
/** Probabilities per label, in label order. */
async function classify(m, pngB64) {
  let p = await runModel(m, pngB64);
  const sum = p.reduce(function (a, b) { return a + b; }, 0);
  if (p.some(function (v) { return v < 0; }) || Math.abs(sum - 1) > 0.01) { const mx = Math.max.apply(null, p); const e = p.map(function (v) { return Math.exp(v - mx); }); const t = e.reduce(function (a, b) { return a + b; }, 0); p = e.map(function (v) { return v / t; }); }
  return p;
}
/** Measurement: the model's one output value, rounded to 0.1. */
async function measureOf(m, pngB64) {
  const o = await runModel(m, pngB64);
  return Math.round(Number(o[0]) * 10) / 10;
}
/** The numeric output of a count or measurement model. */
function numericOf(T, m, pngB64) { return T.type === 'measure' ? measureOf(m, pngB64) : countOf(m, pngB64); }
/** Count from a "count" output (one value) or a density map (its sum); never negative. */
async function countOf(m, pngB64) {
  const o = await runModel(m, pngB64);
  const v = o.reduce(function (a, b) { return a + b; }, 0);
  return Math.max(0, Math.round(v * 10) / 10);
}

async function activeModel(t) {
  const m = await db.one("SELECT id FROM ml_models WHERE kind=? AND status='active' ORDER BY id DESC LIMIT 1", [t]);
  return m ? loadModel(m.id) : null;
}
async function photo(imageId) {
  const im = await db.one('SELECT i.id, i.mime, i.data, i.batch_id, i.vision_results, c.code AS crop_code FROM crop_images i LEFT JOIN batches b ON b.id=i.batch_id LEFT JOIN crops c ON c.id=b.crop_id WHERE i.id=?', [imageId]);
  if (!im) throw err(404, 'Image not found');
  if (im.mime !== 'image/png') throw err(400, 'The image models need a PNG photo');
  return im;
}

/** Runs the active model of a task on one photo. The result is stored on the photo; a person confirms the truth. */
async function analyse(t, imageId) {
  const T = task(t);
  const m = await activeModel(t);
  if (!m) throw err(409, 'No ' + T.en.toLowerCase() + ' model is active. Import a signed model trained on your crops and validate it on confirmed photos first.');
  const im = await photo(imageId);
  const card = m.meta.card;
  const inScope = card.crops.indexOf('*') >= 0 || (im.crop_code && card.crops.indexOf(im.crop_code) >= 0);
  const base = { task: t, model_id: m.id, model_version: m.version, model_name: card.name + ' ' + card.version, test_only: !!card.test_only, validated: !!m.meta.local_ok, signature: m.meta.signature, in_scope: !!inScope, crop_code: im.crop_code || null, at: db.now() };
  let out;
  if (T.type === 'class') {
    const probs = await classify(m, im.data);
    const cat = {}; (await labelCatalog(t)).forEach(function (l) { cat[l.code] = l; });
    const ranked = probs.map(function (p, i) { return { i: i, p: p }; }).sort(function (a, b) { return b.p - a.p; }).slice(0, 3).map(function (x) {
      const l = card.labels[x.i]; const c = cat[l.code] || {};
      return { code: l.code, type: l.type, name_en: l.name_en || c.name_en || l.code, name_zh: l.name_zh || c.name_zh || l.code, p: Math.round(x.p * 1000) / 1000, advice_en: c.advice_en || null, advice_zh: c.advice_zh || null };
    });
    const minP = Number(await setting('ai.diagnosis_uncertain_p', '0.6'));
    const uncertain = ranked[0].p < minP || (ranked[1] && ranked[0].p - ranked[1].p < 0.2);
    const g = t === 'diagnosis' ? (GUIDE[ranked[0].type] || GUIDE.other) : GUIDE[t];
    out = Object.assign(base, { top: ranked, confidence: ranked[0].p, uncertain: uncertain,
      harvest_ready: t === 'maturity' ? ranked[0].code === 'RIPE' && !uncertain : undefined,
      // plant identification: does the plant match the crop of the photo's batch? (a mix-up at sowing or transplanting)
      batch_mismatch: t === 'plant_id' && im.crop_code && !uncertain ? ranked[0].code !== im.crop_code : undefined,
      verify_en: (uncertain ? 'Uncertain result: treat it as a hint only. ' : '') + (!inScope ? 'This crop is not among the crops the model was trained on. ' : '') + g[0] + (t === 'diagnosis' ? ' Do not treat or report anything on this result alone.' : ''),
      verify_zh: (uncertain ? '结果不确定：仅供参考。' : '') + (!inScope ? '该作物不在模型训练范围内。' : '') + g[1] + (t === 'diagnosis' ? '不要仅凭此结果用药或上报。' : '') });
    if (out.batch_mismatch) { out.verify_en = 'The model sees ' + ranked[0].name_en + ' but the batch is ' + im.crop_code + '. ' + out.verify_en; out.verify_zh = '模型识别为' + ranked[0].name_zh + '，但批次作物为 ' + im.crop_code + '。' + out.verify_zh; }
  } else if (T.type === 'measure') {
    const v = await measureOf(m, im.data);
    const loc = m.metricsObj.local;
    const outside = !(v >= T.min && v <= T.max);
    out = Object.assign(base, { value: v, unit: T.unit, mae: loc ? loc.mae : null, mape: loc ? loc.mape : null, out_of_range: outside, capture: card.capture || null,
      verify_en: (outside ? 'Outside the plausible range ' + T.min + '-' + T.max + ' ' + T.unit + ': do not use it. ' : '') + (!inScope ? 'This crop is not among the crops the model was trained on. ' : '') + (card.capture ? 'Valid only for photos taken as the model needs: ' + card.capture + '. ' : '') + (loc ? 'On confirmed photos it was off by ' + loc.mae + ' ' + T.unit + ' on average. ' : '') + GUIDE.measure[0],
      verify_zh: (outside ? '超出合理范围 ' + T.min + '-' + T.max + ' ' + T.unit + '：请勿使用。' : '') + (!inScope ? '该作物不在模型训练范围内。' : '') + (card.capture ? '仅适用于按模型要求拍摄的照片：' + card.capture + '。' : '') + (loc ? '在已确认照片上平均误差为 ' + loc.mae + ' ' + T.unit + '。' : '') + GUIDE.measure[1] });
  } else {
    const n = await countOf(m, im.data);
    const loc = m.metricsObj.local;
    out = Object.assign(base, { count: n, mae: loc ? loc.mae : null, mape: loc ? loc.mape : null,
      verify_en: (!inScope ? 'This crop is not among the crops the model was trained on. ' : '') + (loc ? 'On confirmed photos the count was off by ' + loc.mae + ' on average. ' : '') + GUIDE.count[0],
      verify_zh: (!inScope ? '该作物不在模型训练范围内。' : '') + (loc ? '在已确认照片上平均误差为 ' + loc.mae + '。' : '') + GUIDE.count[1] });
  }
  if (t === 'diagnosis') await db.query('UPDATE crop_images SET diagnosis=?, diagnosed_at=NOW(), diagnosis_model_id=? WHERE id=?', [JSON.stringify(out), m.id, im.id]);
  else {
    const vr = im.vision_results ? JSON.parse(im.vision_results) : {};
    vr[t] = out;
    await db.query('UPDATE crop_images SET vision_results=? WHERE id=?', [JSON.stringify(vr), im.id]);
  }
  await require('./imageHistory').record(im.id, t, out);
  return out;
}

/** Runs a model on every photo confirmed on this site and stores its error there. */
async function validate(modelId) {
  const m = await loadModel(modelId);
  const t = m.kind, T = TASKS[t];
  const minN = Number(await setting('ai.diagnosis_min_validation', '30'));
  let local;
  if (T.type === 'class') {
    const labels = m.meta.card.labels.map(function (l) { return l.code; });
    const rows = await db.query('SELECT id, data, ' + T.truth + " AS truth FROM crop_images WHERE " + T.truth + " IS NOT NULL AND mime='image/png' ORDER BY id");
    const conf = labels.map(function () { return labels.map(function () { return 0; }); });
    let n = 0, correct = 0, outside = 0;
    for (const r of rows) {
      const ti = labels.indexOf(r.truth);
      if (ti < 0) { outside++; continue; }
      const p = await classify(m, r.data);
      let best = 0; p.forEach(function (v, i) { if (v > p[best]) best = i; });
      conf[ti][best]++; n++; if (best === ti) correct++;
    }
    const per = labels.map(function (code, i) {
      const tp = conf[i][i], actual = conf[i].reduce(function (a, b) { return a + b; }, 0), predicted = conf.reduce(function (a, row) { return a + row[i]; }, 0);
      const c = require('./formulas').evaluation.classification({ tp: tp, fp: predicted - tp, fn: actual - tp, tn: n - actual - predicted + tp });
      const r3 = function (v) { return v === null ? null : Math.round(1000 * v) / 1000; };
      return { code: code, n: actual, precision: r3(c.precision), recall: r3(c.recall), f1: r3(c.f1) };
    });
    const minAcc = Number(await setting('ai.diagnosis_min_accuracy', '0.85'));
    const acc = n ? Math.round(1000 * correct / n) / 1000 : null;
    local = { n: n, accuracy: acc, outside_labels: outside, per_label: per, confusion: conf, labels: labels, min_n: minN, min_accuracy: minAcc, passed: n >= minN && acc !== null && acc >= minAcc, at: db.now() };
  } else {
    const rows = await db.query('SELECT id, data, ' + T.truth + " AS truth FROM crop_images WHERE " + T.truth + " IS NOT NULL AND mime='image/png' ORDER BY id");
    let n = 0, abs = 0, pct = 0, pctN = 0, bias = 0; const pairs = [];
    for (const r of rows) {
      const c = await numericOf(T, m, r.data), tr = Number(r.truth);
      n++; abs += Math.abs(c - tr); bias += c - tr; if (tr > 0) { pct += Math.abs(c - tr) / tr; pctN++; }
      if (pairs.length < 200) pairs.push([tr, c]);
    }
    const maxMape = T.type === 'measure' ? Number(await setting('ai.measure_max_mape', '0.1')) : Number(await setting('ai.count_max_mape', '0.2'));
    const mae = n ? Math.round(100 * abs / n) / 100 : null, mape = pctN ? Math.round(1000 * pct / pctN) / 1000 : null;
    local = { n: n, mae: mae, mape: mape, bias: n ? Math.round(100 * bias / n) / 100 : null, unit: T.unit || null, pairs: pairs, min_n: minN, max_mape: maxMape, passed: n >= minN && mape !== null && mape <= maxMape, at: db.now() };
  }
  m.metricsObj.local = local; m.meta.local_ok = local.passed;
  await db.query('UPDATE ml_models SET metrics=?, model=?, n_test=? WHERE id=?', [JSON.stringify(m.metricsObj), JSON.stringify(m.meta), local.n, m.id]);
  return local;
}

/** Makes a model the one in use for its task. Without a passed local validation an override reason is required and kept. */
async function activate(modelId, opts, userId) {
  const m = await loadModel(modelId);
  const local = m.metricsObj.local;
  const passed = !!(local && local.passed);
  if (!passed) {
    const reason = String((opts && opts.reason) || '').trim();
    if (!(opts && opts.override) || reason.length < 10) throw err(409, local ? 'Local validation not passed (' + local.n + ' photos, ' + (local.accuracy !== undefined ? 'accuracy ' + local.accuracy : 'error ' + local.mape) + '). Activating anyway needs override and a reason (10+ characters).' : 'Validate the model on confirmed photos first, or activate with override and a reason (10+ characters).');
    m.meta.override = { reason: reason.slice(0, 250), by: userId || null, at: db.now() };
  }
  m.meta.local_ok = passed;
  await db.query("UPDATE ml_models SET status='retired' WHERE kind=? AND status='active' AND id<>?", [m.kind, m.id]);
  await db.query("UPDATE ml_models SET status='active', activated_at=NOW(), model=? WHERE id=?", [JSON.stringify(m.meta), m.id]);
  return { id: m.id, kind: m.kind, validated: passed, override: !passed };
}

/** Records what is really in the photo for a task: a label code, or a count. */
async function confirmTask(t, imageId, value, notes, userId) {
  const T = task(t);
  let v;
  if (T.type === 'class') {
    const cat = await labelCatalog(t);
    v = String(value || '');
    if (!cat.some(function (l) { return l.code === v; })) throw err(400, 'Unknown ' + T.en.toLowerCase() + ' code: ' + v);
  } else if (T.type === 'measure') {
    v = Number(value);
    if (value === null || value === '' || !isFinite(v) || v < T.min || v > T.max) throw err(400, T.en + ' must be a number from ' + T.min + ' to ' + T.max + ' ' + T.unit);
    v = Math.round(v * 10) / 10;
  } else {
    v = Number(value);
    if (!(Number.isInteger(v) && v >= 0 && v <= 100000)) throw err(400, 'The count must be a whole number from 0 to 100000');
  }
  let sql = 'UPDATE crop_images SET ' + T.truth + '=?';
  const p = [v];
  if (t === 'diagnosis') { sql += ', confirmed_by=?, confirmed_at=NOW(), confirm_notes=?'; p.push(userId, notes ? String(notes).slice(0, 255) : null); }
  const r = await db.query(sql + ' WHERE id=?', p.concat([imageId]));
  if (!r.affectedRows) throw err(404, 'Image not found');
  return { id: Number(imageId), task: t, value: v };
}
async function confirm(imageId, code, notes, userId) { const r = await confirmTask('diagnosis', imageId, code, notes, userId); return { id: r.id, confirmed_code: r.value }; }

/** Confirmed photos per label (classification) or count statistics (counting). */
async function dataset(t) {
  t = t || 'diagnosis';
  const T = task(t);
  if (T.type === 'class') {
    const rows = await db.query('SELECT i.' + T.truth + " AS code, COALESCE(c.code, '-') AS crop, COUNT(*) AS n FROM crop_images i LEFT JOIN batches b ON b.id=i.batch_id LEFT JOIN crops c ON c.id=b.crop_id WHERE i." + T.truth + ' IS NOT NULL GROUP BY i.' + T.truth + ', crop ORDER BY i.' + T.truth + ', crop');
    const tot = await db.one('SELECT COUNT(*) AS n, SUM(' + T.truth + ' IS NOT NULL) AS confirmed FROM crop_images');
    return { task: t, rows: rows, images: Number(tot.n), confirmed: Number(tot.confirmed || 0), recommended_per_label: 50 };
  }
  const s = await db.one('SELECT COUNT(*) AS n, SUM(' + T.truth + ' IS NOT NULL) AS confirmed, AVG(' + T.truth + ') AS mean, MIN(' + T.truth + ') AS lo, MAX(' + T.truth + ') AS hi FROM crop_images');
  return { task: t, rows: [], images: Number(s.n), confirmed: Number(s.confirmed || 0), mean: s.mean === null ? null : Math.round(10 * Number(s.mean)) / 10, min: s.lo === null ? null : Number(s.lo), max: s.hi === null ? null : Number(s.hi), unit: T.unit || null, recommended_total: T.type === 'measure' ? 100 : 200 };
}

/** Writes confirmed photos for a task, for training on another machine. */
async function exportDataset(t) {
  t = t || 'diagnosis';
  const T = task(t);
  const stamp = db.now().replace(/[-: ]/g, '').slice(0, 12);
  const out = path.join(config.dataDir, 'exports', t + '-' + stamp);
  const rows = await db.query('SELECT i.id, i.data, i.mime, i.' + T.truth + ' AS truth, i.taken_at, c.code AS crop, g.code AS greenhouse FROM crop_images i LEFT JOIN batches b ON b.id=i.batch_id LEFT JOIN crops c ON c.id=b.crop_id LEFT JOIN greenhouses g ON g.id=i.greenhouse_id WHERE i.' + T.truth + ' IS NOT NULL ORDER BY i.id');
  if (!rows.length) throw err(409, 'No confirmed photos yet');
  fs.mkdirSync(out, { recursive: true });
  const csv = ['image_id,file,' + (T.type === 'class' ? 'label' : T.type === 'measure' ? 'value_' + T.unit : 'count') + ',crop,greenhouse,taken_at'];
  rows.forEach(function (r) {
    const sub = T.type === 'class' ? String(r.truth).replace(/[^A-Za-z0-9_-]/g, '_') : 'images';
    const dir = path.join(out, sub); fs.mkdirSync(dir, { recursive: true });
    const f = r.id + (r.mime === 'image/png' ? '.png' : '.jpg');
    fs.writeFileSync(path.join(dir, f), Buffer.from(r.data, 'base64'));
    csv.push([r.id, sub + '/' + f, r.truth, r.crop || '', r.greenhouse || '', String(r.taken_at)].join(','));
  });
  fs.writeFileSync(path.join(out, 'labels.csv'), csv.join('\n') + '\n');
  fs.writeFileSync(path.join(out, 'README.txt'), 'Greenhouse IIMS ' + T.en + ' dataset, exported ' + db.now() + '\n' +
    (T.type === 'class' ? 'One folder per confirmed label; labels.csv lists every photo. Train an image classifier and export it to ONNX (input [1,3,S,S] RGB, one probability per label).\n'
      : T.type === 'measure' ? 'labels.csv gives the size measured by hand for each photo, in ' + T.unit + '. Train a regression model (one value in ' + T.unit + ') and export it to ONNX (input [1,3,S,S] RGB). Describe in card.capture how photos must be taken (distance, reference marker) for the size to hold.\n'
      : 'labels.csv gives the count confirmed for each photo. Train a counting model (one value, or a density map whose sum is the count) and export it to ONNX (input [1,3,S,S] RGB).\n') +
    'Package and sign it with server/tools/model-package.js and import it in Crop Vision. Keep a part of the photos out of training: the system validates every model on the photos confirmed on site.\n');
  return { dir: out, images: rows.length, labels: T.type === 'class' ? Object.keys(rows.reduce(function (a, r) { a[r.truth] = 1; return a; }, {})).length : null };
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

module.exports = { TASKS: TASKS, importPackage: importPackage, validate: validate, activate: activate, analyse: analyse, diagnose: function (id) { return analyse('diagnosis', id); },
  confirm: confirm, confirmTask: confirmTask, dataset: dataset, exportDataset: exportDataset, findPackages: findPackages, labelCatalog: labelCatalog, loadModel: loadModel,
  keyIdOf: keyIdOf, signedBytes: signedBytes, canonical: canonical, FORMAT: FORMAT, DIR: DIR };
