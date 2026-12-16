'use strict';
/**
 * Image-based crop monitoring API (logic in lib/vision.js): photos, labels, analysis, training and the scouting
 * record an analysis proposes. Read: ai:read. Upload, label, analyse, train: ai:write. Scouting record: scouting:write.
 */
const { Router, bad, notFound } = require('../lib/http');
const { requirePerm, audit } = require('../lib/auth');
const db = require('../db');
const { coerce } = require('../lib/resource');
const vision = require('../lib/vision');

const r = new Router();
const B64 = /^[A-Za-z0-9+/=\s]+$/;
function imageData(s) {
  const m = /^data:(image\/(?:png|jpeg));base64,(.*)$/s.exec(String(s || ''));
  const mime = m ? m[1] : 'image/png'; const data = (m ? m[2] : String(s || '')).replace(/\s/g, '');
  if (!data || !B64.test(data)) throw bad('Image must be a base64 PNG or JPEG');
  const buf = Buffer.from(data, 'base64');
  const png = buf.slice(0, 8).toString('hex') === '89504e470d0a1a0a'; const jpg = buf[0] === 0xff && buf[1] === 0xd8;
  if (!png && !jpg) throw bad('Image must be a PNG or JPEG');
  if (buf.length > 1000000) throw bad('Image too large (max 1 MB; the app scales photos to 640 px)');
  return { mime: png ? 'image/png' : 'image/jpeg', data: data, size: buf };
}
function pngSize(buf) { return buf.slice(0, 8).toString('hex') === '89504e470d0a1a0a' ? { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) } : { w: null, h: null }; }
const LIST = 'SELECT i.id, i.greenhouse_id, g.code AS greenhouse_code, i.zone_id, i.device_id, i.batch_id, b.batch_no, i.taken_at, i.width, i.height, i.source, i.use_for_training, (i.label_mask IS NOT NULL) AS labelled, ' +
  'i.model_version, i.canopy_pct, i.symptom_pct, i.top_class, i.status, i.scouting_id, i.notes, i.created_at FROM crop_images i LEFT JOIN greenhouses g ON g.id=i.greenhouse_id LEFT JOIN batches b ON b.id=i.batch_id ';

r.get('/vision/overview', requirePerm('ai:read'), async function () {
  const model = await vision.activeModel(); const py = await vision.pythonInfo();
  const counts = await db.one("SELECT COUNT(*) AS images, SUM(source='synthetic') AS synthetic, SUM(label_mask IS NOT NULL) AS labelled, SUM(use_for_training=1 AND label_mask IS NOT NULL) AS training, SUM(analysis IS NOT NULL) AS analysed, SUM(symptom_pct >= (SELECT IFNULL(MAX(svalue+0),3) FROM settings WHERE skey='vision.alert_pct')) AS alerts FROM crop_images");
  const versions = await db.query("SELECT id, version, status, reason, n_train, n_test, metrics, demo_data, trained_at, activated_at FROM ml_models WHERE kind='vision' ORDER BY version DESC LIMIT 10");
  return { model: model ? { version: model.version, exists: model.exists, metrics: model.metrics, synthetic: model.synthetic, trained_at: model.trained_at } : null, python: py, engine: py ? 'python' : 'node', classes: vision.CLASSES, counts: counts,
    versions: versions.map(function (v) { const m = v.metrics ? JSON.parse(v.metrics) : {}; return { id: v.id, version: v.version, status: v.status, reason: v.reason, n_train: v.n_train, n_test: v.n_test, miou: m.miou, pixel_acc: m.pixel_acc, iou: m.iou, synthetic: !!v.demo_data, trained_at: v.trained_at, activated_at: v.activated_at }; }) };
});

r.get('/vision/images', requirePerm('ai:read'), async function (req) {
  const w = []; const p = [];
  if (req.query.greenhouse_id) { w.push('i.greenhouse_id=?'); p.push(Number(req.query.greenhouse_id)); }
  if (req.query.source) { w.push('i.source=?'); p.push(String(req.query.source)); }
  if (req.query.device_id) { w.push('i.device_id=?'); p.push(Number(req.query.device_id)); }
  if (req.query.alerts === '1') w.push("i.symptom_pct >= (SELECT IFNULL(MAX(svalue+0),3) FROM settings WHERE skey='vision.alert_pct')");
  const rows = await db.query(LIST + (w.length ? 'WHERE ' + w.join(' AND ') + ' ' : '') + 'ORDER BY i.id DESC LIMIT 200', p);
  return { rows: rows };
});
/** Every model result recorded for one photo, newest first (AIH-009). */
r.get('/vision/images/:id/inferences', requirePerm('ai:read'), async function (req) {
  const im = await db.one('SELECT id, greenhouse_id FROM crop_images WHERE id=?', [req.params.id]);
  if (!im) throw notFound();
  return { image_id: im.id, greenhouse_id: im.greenhouse_id, rows: await require('../lib/imageHistory').ofImage(im.id) };
});
/** Image-based crop health history and growth trend: ?greenhouse_id=&batch_id=&days=90 */
r.get('/vision/health-history', requirePerm('ai:read'), async function (req) {
  const q = req.query || {};
  return require('../lib/imageHistory').health({ greenhouse_id: q.greenhouse_id && q.greenhouse_id !== 'all' ? coerce('greenhouse_id', { type: 'int' }, q.greenhouse_id) : null, batch_id: q.batch_id ? coerce('batch_id', { type: 'int' }, q.batch_id) : null, days: q.days ? coerce('days', { type: 'int', min: 7, max: 365 }, q.days) : 90 });
});
r.get('/vision/images/:id', requirePerm('ai:read'), async function (req) {
  const x = await db.one(LIST.replace(' FROM crop_images', ', i.mime, i.data, i.label_mask, i.analysis FROM crop_images') + 'WHERE i.id=?', [req.params.id]);
  if (!x) throw notFound();
  x.analysis = x.analysis ? JSON.parse(x.analysis) : null;
  return x;
});
r.post('/vision/images', requirePerm('ai:write'), async function (req) {
  const b = req.body || {};
  const im = imageData(b.data); const sz = pngSize(im.size);
  if (b.greenhouse_id && !(await db.one('SELECT id FROM greenhouses WHERE id=?', [b.greenhouse_id]))) throw bad('Unknown greenhouse');
  const taken = b.taken_at ? String(b.taken_at).replace('T', ' ').slice(0, 19) : db.now();
  const ins = await db.query("INSERT INTO crop_images (greenhouse_id, zone_id, batch_id, taken_at, mime, data, width, height, source, notes, created_by) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
    [b.greenhouse_id || null, b.zone_id || null, b.batch_id || null, taken, im.mime, im.data, sz.w, sz.h, ['upload', 'camera'].indexOf(b.source) >= 0 ? b.source : 'upload', b.notes ? String(b.notes).slice(0, 255) : null, req.user.id]);
  await audit(req, 'create', 'crop_images', ins.insertId);
  let analysis = null, error = null;
  if (b.analyse !== false) { try { analysis = await vision.analyse(ins.insertId); } catch (e) { error = e.message; } }
  return { id: ins.insertId, analysis: analysis, analysis_error: error };
});
r.post('/vision/images/:id/analyse', requirePerm('ai:write'), async function (req) {
  try { return await vision.analyse(Number(req.params.id)); } catch (e) { if (e.status === 404) throw notFound(); if (e.status === 409) throw bad(e.message); throw e; }
});
/** Label: mask PNG (class index per pixel: 0 background, 1 healthy, 2 chlorosis, 3 necrosis, 4 powdery). */
r.put('/vision/images/:id/label', requirePerm('ai:write'), async function (req) {
  const b = req.body || {};
  const x = await db.one('SELECT id, width, height FROM crop_images WHERE id=?', [req.params.id]);
  if (!x) throw notFound();
  let mask = null;
  if (b.mask) {
    const im = imageData(b.mask); if (im.mime !== 'image/png') throw bad('Mask must be a PNG');
    const PNG = require('pngjs').PNG; const p = PNG.sync.read(im.size);
    if (x.width && (p.width !== x.width || p.height !== x.height)) throw bad('Mask must have the image size ' + x.width + ' x ' + x.height);
    // Store as an 8-bit grey PNG of class indices (from the red channel), clamped to the classes
    const g = new PNG({ width: p.width, height: p.height, colorType: 0, inputColorType: 0, bitDepth: 8, inputHasAlpha: false });
    g.data = Buffer.alloc(p.width * p.height);
    for (let i = 0; i < p.width * p.height; i++) g.data[i] = Math.min(vision.CLASSES.length - 1, p.data[4 * i]);
    mask = PNG.sync.write(g, { colorType: 0, inputColorType: 0, inputHasAlpha: false }).toString('base64');
  }
  await db.query("UPDATE crop_images SET label_mask=IFNULL(?, label_mask), labelled_by=?, use_for_training=?, status=IF(? IS NULL, status, 'labelled') WHERE id=?", [mask, req.user.id, b.use_for_training === false ? 0 : 1, mask, x.id]);
  await audit(req, 'label', 'crop_images', x.id, { use_for_training: b.use_for_training !== false });
  return { id: x.id, labelled: true };
});
r.del('/vision/images/:id', requirePerm('ai:write'), async function (req) {
  const x = await db.query('DELETE FROM crop_images WHERE id=?', [req.params.id]);
  if (!x.affectedRows) throw notFound();
  await audit(req, 'delete', 'crop_images', Number(req.params.id));
  return { ok: true };
});
r.post('/vision/synthesize', requirePerm('ai:write'), async function (req) {
  const n = Math.max(10, Math.min(200, Number((req.body || {}).n) || 80));
  try { const o = await vision.synthesize(n, req.user.id); await audit(req, 'synthesize', 'crop_images', null, o); return o; } catch (e) { if (e.status === 409) throw bad(e.message); throw e; }
});
r.post('/vision/train', requirePerm('ai:write'), async function (req) {
  try { const o = await vision.train({ userId: req.user.id, force: !!(req.body || {}).force, reason: (req.body || {}).reason }); await audit(req, 'train', 'ml_models', o.id, { kind: 'vision', version: o.version, status: o.status }); return o; }
  catch (e) { if (e.status === 409) throw bad(e.message); throw e; }
});
/** Record the scouting observation an analysis proposes (the user confirms pest and severity). */
r.post('/vision/images/:id/scouting', requirePerm('scouting:write'), async function (req) {
  const b = req.body || {};
  const x = await db.one('SELECT id, greenhouse_id, zone_id, batch_id, taken_at, analysis, scouting_id FROM crop_images WHERE id=?', [req.params.id]);
  if (!x) throw notFound();
  if (!x.greenhouse_id) throw bad('Assign the image to a greenhouse first');
  if (x.scouting_id) throw bad('A scouting record already exists for this image (#' + x.scouting_id + ')');
  const a = x.analysis ? JSON.parse(x.analysis) : null; const s = (a && a.suggestion) || {};
  const pest = String(b.pest_code || s.pest_code || '');
  if (!pest || !(await db.one('SELECT id FROM pests WHERE code=?', [pest]))) throw bad('Choose the pest or disease (pest_code)');
  const sev = Number(b.severity !== undefined ? b.severity : s.severity); if (!(sev >= 0 && sev <= 4)) throw bad('severity must be 0-4');
  const day = String(db.formatDate(x.taken_at instanceof Date ? x.taken_at : new Date(String(x.taken_at).replace(' ', 'T')))).slice(0, 10);
  const ins = await db.query('INSERT INTO scouting_records (round_no, greenhouse_id, zone_id, batch_id, observed_on, pest_code, severity, incidence_pct, notes, scout_id) VALUES (?,?,?,?,?,?,?,?,?,?)',
    ['IMG-' + x.id, x.greenhouse_id, x.zone_id, x.batch_id, day, pest, Math.round(sev), b.incidence_pct !== undefined ? Number(b.incidence_pct) : (s.incidence_pct === undefined ? null : s.incidence_pct),
      ('Image #' + x.id + (a ? ': ' + a.top_class + ' ' + a.symptom_pct + ' % of canopy (vision model v' + a.model_version + ')' : '') + (b.notes ? '; ' + b.notes : '')).slice(0, 255), req.user.id]);
  await db.query("UPDATE crop_images SET scouting_id=?, status='confirmed' WHERE id=?", [ins.insertId, x.id]);
  await audit(req, 'create', 'scouting_records', ins.insertId, { from_image: x.id });
  return { id: ins.insertId };
});

module.exports = { router: r };
