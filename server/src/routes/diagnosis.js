'use strict';
/** Image diagnosis API (lib/diagnosis.js). */
const crypto = require('crypto');
const { Router, bad, notFound, conflict, HttpError } = require('../lib/http');
const { requirePerm, audit } = require('../lib/auth');
const { coerce } = require('../lib/resource');
const dx = require('../lib/diagnosis');
const db = require('../db');
const r = new Router();

function wrap(fn) { return async function (req, res) { try { return await fn(req, res); } catch (e) { if (e.status && !(e instanceof HttpError)) throw new HttpError(e.status, e.status === 404 ? 'not_found' : e.status === 409 ? 'conflict' : 'bad_request', e.message); throw e; } }; }

r.get('/diagnosis/overview', requirePerm('ai:read'), wrap(async function () {
  const models = await db.query("SELECT m.id, m.version, m.status, m.reason, m.n_train, m.n_test, m.metrics, m.model, m.demo_data, m.trained_at, m.activated_at, u.username AS imported_by FROM ml_models m LEFT JOIN users u ON u.id=m.trained_by WHERE m.kind='diagnosis' ORDER BY m.id DESC");
  models.forEach(function (m) { const meta = JSON.parse(m.model); m.card = meta.card; m.signature = meta.signature; m.publisher = meta.publisher; m.validated = !!meta.local_ok; m.override = meta.override || null; m.source_file = meta.source_file; m.metrics = m.metrics ? JSON.parse(m.metrics) : {}; delete m.model; });
  const s = {}; (await db.query("SELECT skey, svalue FROM settings WHERE skey LIKE 'ai.diagnosis%' OR skey='ai.allow_unsigned_models'")).forEach(function (x) { s[x.skey] = x.svalue; });
  return { models: models, active: models.filter(function (m) { return m.status === 'active'; })[0] || null, dataset: await dx.dataset(), labels: await dx.labelCatalog(),
    publishers: await db.query('SELECT p.id, p.name, p.key_id, p.status, p.created_at, u.username AS added_by FROM model_publishers p LEFT JOIN users u ON u.id=p.added_by WHERE p.purpose=\'model\' ORDER BY p.id'),
    settings: { min_validation: Number(s['ai.diagnosis_min_validation'] || 30), min_accuracy: Number(s['ai.diagnosis_min_accuracy'] || 0.85), uncertain_p: Number(s['ai.diagnosis_uncertain_p'] || 0.6), allow_unsigned: s['ai.allow_unsigned_models'] === 'true' } };
}));
r.get('/diagnosis/images', requirePerm('ai:read'), async function (req) {
  const where = []; const p = [];
  if (req.query.state === 'to_confirm') where.push('i.confirmed_code IS NULL');
  if (req.query.state === 'confirmed') where.push('i.confirmed_code IS NOT NULL');
  const rows = await db.query('SELECT i.id, i.taken_at, i.width, i.height, i.diagnosis, i.diagnosed_at, i.confirmed_code, i.confirmed_at, i.confirm_notes, i.notes, g.code AS greenhouse_code, b.batch_no, c.code AS crop_code, c.name_en AS crop_name, c.name_zh AS crop_name_zh, u.username AS confirmed_by_name ' +
    'FROM crop_images i LEFT JOIN greenhouses g ON g.id=i.greenhouse_id LEFT JOIN batches b ON b.id=i.batch_id LEFT JOIN crops c ON c.id=b.crop_id LEFT JOIN users u ON u.id=i.confirmed_by' + (where.length ? ' WHERE ' + where.join(' AND ') : '') + ' ORDER BY i.taken_at DESC, i.id DESC LIMIT 60', p);
  rows.forEach(function (x) { x.diagnosis = x.diagnosis ? JSON.parse(x.diagnosis) : null; });
  return { rows: rows };
});
r.get('/diagnosis/images/:id/thumb', requirePerm('ai:read'), async function (req, res) {
  const x = await db.one('SELECT mime, data FROM crop_images WHERE id=?', [req.params.id]);
  if (!x) throw notFound();
  const b = Buffer.from(x.data, 'base64');
  res.writeHead(200, { 'Content-Type': x.mime, 'Content-Length': b.length, 'Cache-Control': 'private, max-age=3600' }); res.end(b);
});
r.post('/diagnosis/images/:id/diagnose', requirePerm('ai:write'), wrap(async function (req) { return dx.diagnose(Number(req.params.id)); }));
r.put('/diagnosis/images/:id/confirm', requirePerm('ai:write'), wrap(async function (req) {
  const b = req.body || {};
  const code = coerce('code', { type: 'string', required: true, max: 40 }, b.code);
  const out = await dx.confirm(Number(req.params.id), code, b.notes, req.user.id);
  await audit(req, 'confirm_diagnosis', 'crop_images', Number(req.params.id), { code: code });
  return out;
}));

r.get('/diagnosis/packages', requirePerm('ai:write'), wrap(async function () { return { rows: dx.findPackages() }; }));
r.post('/diagnosis/models/import', requirePerm('ai:write'), wrap(async function (req) {
  const file = coerce('path', { type: 'string', required: true, max: 500 }, (req.body || {}).path);
  const out = await dx.importPackage(file, req.user.id);
  await audit(req, 'import_model', 'ml_models', out.id, { kind: 'diagnosis', version: out.version, signature: out.signature, publisher: out.publisher, file: file });
  return out;
}));
r.post('/diagnosis/models/:id/validate', requirePerm('ai:write'), wrap(async function (req) {
  const out = await dx.validate(Number(req.params.id));
  await audit(req, 'validate_model', 'ml_models', Number(req.params.id), { n: out.n, accuracy: out.accuracy, passed: out.passed });
  return out;
}));
r.post('/diagnosis/models/:id/activate', requirePerm('ai:write'), wrap(async function (req) {
  const b = req.body || {};
  const out = await dx.activate(Number(req.params.id), { override: b.override === true, reason: b.reason }, req.user.id);
  await audit(req, 'activate_model', 'ml_models', out.id, { kind: 'diagnosis', override: out.override, reason: out.override ? b.reason : undefined });
  return out;
}));
r.post('/diagnosis/models/:id/retire', requirePerm('ai:write'), wrap(async function (req) {
  const m = await dx.loadModel(Number(req.params.id));
  await db.query("UPDATE ml_models SET status='retired' WHERE id=?", [m.id]);
  await audit(req, 'retire_model', 'ml_models', m.id, { kind: 'diagnosis' });
  return { ok: true };
}));
r.post('/diagnosis/export', requirePerm('ai:write'), wrap(async function (req) {
  const out = await dx.exportDataset();
  await audit(req, 'export_dataset', 'crop_images', null, { images: out.images, dir: out.dir });
  return out;
}));

// Trusted publishers of model packages (Ed25519 public keys). Trust is a security decision: settings:write.
r.post('/diagnosis/publishers', requirePerm('settings:write'), wrap(async function (req) {
  const b = req.body || {};
  const name = coerce('name', { type: 'string', required: true, max: 120 }, b.name);
  const pem = coerce('public_key_pem', { type: 'string', required: true, max: 4000 }, b.public_key_pem);
  let key;
  try { key = crypto.createPublicKey(pem); } catch (e) { throw bad('Not a public key (PEM): ' + e.message); }
  if (key.asymmetricKeyType !== 'ed25519') throw bad('Only Ed25519 public keys are accepted');
  const kid = dx.keyIdOf(pem);
  if (await db.one('SELECT id FROM model_publishers WHERE key_id=?', [kid])) throw conflict('This key is already listed (key id ' + kid + ')');
  const ins = await db.query('INSERT INTO model_publishers (name, key_id, public_key_pem, added_by) VALUES (?,?,?,?)', [name, kid, key.export({ type: 'spki', format: 'pem' }), req.user.id]);
  await audit(req, 'trust_publisher', 'model_publishers', ins.insertId, { name: name, key_id: kid });
  return { id: ins.insertId, key_id: kid };
}));
r.post('/diagnosis/publishers/:id/revoke', requirePerm('settings:write'), wrap(async function (req) {
  const p = await db.one('SELECT * FROM model_publishers WHERE id=?', [req.params.id]);
  if (!p) throw notFound();
  await db.query("UPDATE model_publishers SET status='revoked' WHERE id=?", [p.id]);
  await audit(req, 'revoke_publisher', 'model_publishers', p.id, { key_id: p.key_id });
  return { ok: true };
}));

// ---------- all image tasks (diagnosis, maturity, grade, fruit / flower / plant count, weed, plant id, fruit size, plant height)
function taskOf(req) { const t = String(req.params.task || ''); if (!dx.TASKS[t]) throw bad('Unknown image task: ' + t); return t; }
r.get('/image-models/tasks', requirePerm('ai:read'), wrap(async function () {
  const out = [];
  for (const t of Object.keys(dx.TASKS)) {
    const a = await db.one("SELECT COUNT(*) AS n, SUM(status='active') AS active FROM ml_models WHERE kind=?", [t]);
    out.push({ task: t, type: dx.TASKS[t].type, unit: dx.TASKS[t].unit || null, en: dx.TASKS[t].en, zh: dx.TASKS[t].zh, models: Number(a.n), active: Number(a.active || 0) > 0 });
  }
  return { rows: out };
}));
r.get('/image-models/:task/overview', requirePerm('ai:read'), wrap(async function (req) {
  const t = taskOf(req);
  const models = await db.query("SELECT m.id, m.kind, m.version, m.status, m.reason, m.n_train, m.n_test, m.metrics, m.model, m.demo_data, m.trained_at, m.activated_at, u.username AS imported_by FROM ml_models m LEFT JOIN users u ON u.id=m.trained_by WHERE m.kind=? ORDER BY m.id DESC", [t]);
  models.forEach(function (m) { const meta = JSON.parse(m.model); m.card = meta.card; m.signature = meta.signature; m.publisher = meta.publisher; m.validated = !!meta.local_ok; m.override = meta.override || null; m.source_file = meta.source_file; m.metrics = m.metrics ? JSON.parse(m.metrics) : {}; delete m.model; });
  const T = dx.TASKS[t];
  const lim = T.type === 'measure' ? ((await db.one("SELECT svalue FROM settings WHERE skey='ai.measure_max_mape'")) || { svalue: '0.1' }).svalue : T.type === 'count' ? ((await db.one("SELECT svalue FROM settings WHERE skey='ai.count_max_mape'")) || { svalue: '0.2' }).svalue : null;
  return { task: t, type: T.type, unit: T.unit || null, range: T.type === 'measure' ? [T.min, T.max] : null, max_error: lim === null ? null : Number(lim), models: models, active: models.filter(function (m) { return m.status === 'active'; })[0] || null, dataset: await dx.dataset(t), labels: await dx.labelCatalog(t) };
}));
r.get('/image-models/:task/images', requirePerm('ai:read'), wrap(async function (req) {
  const t = taskOf(req), col = dx.TASKS[t].truth;
  const where = req.query.state === 'to_confirm' ? ' WHERE i.' + col + ' IS NULL' : req.query.state === 'confirmed' ? ' WHERE i.' + col + ' IS NOT NULL' : '';
  const rows = await db.query('SELECT i.id, i.taken_at, i.' + col + ' AS truth, i.diagnosis, i.vision_results, g.code AS greenhouse_code, b.batch_no, c.code AS crop_code, c.name_en AS crop_name, c.name_zh AS crop_name_zh ' +
    'FROM crop_images i LEFT JOIN greenhouses g ON g.id=i.greenhouse_id LEFT JOIN batches b ON b.id=i.batch_id LEFT JOIN crops c ON c.id=b.crop_id' + where + ' ORDER BY i.taken_at DESC, i.id DESC LIMIT 60');
  rows.forEach(function (x) { const vr = x.vision_results ? JSON.parse(x.vision_results) : {}; x.result = t === 'diagnosis' ? (x.diagnosis ? JSON.parse(x.diagnosis) : null) : (vr[t] || null); delete x.diagnosis; delete x.vision_results; });
  return { rows: rows };
}));
r.post('/image-models/:task/images/:id/run', requirePerm('ai:write'), wrap(async function (req) { return dx.analyse(taskOf(req), Number(req.params.id)); }));
r.put('/image-models/:task/images/:id/confirm', requirePerm('ai:write'), wrap(async function (req) {
  const t = taskOf(req);
  const out = await dx.confirmTask(t, Number(req.params.id), (req.body || {}).value, (req.body || {}).notes, req.user.id);
  await audit(req, 'confirm_' + t, 'crop_images', Number(req.params.id), { value: out.value });
  return out;
}));
r.post('/image-models/:task/export', requirePerm('ai:write'), wrap(async function (req) {
  const t = taskOf(req);
  const out = await dx.exportDataset(t);
  await audit(req, 'export_dataset', 'crop_images', null, { task: t, images: out.images, dir: out.dir });
  return out;
}));

module.exports = { router: r };
