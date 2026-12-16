'use strict';
/**
 * Image-based crop health history (SRS AIH-009) and growth trend from photos.
 *
 * Every model run on a photo is appended to image_inferences (the photo itself keeps only the latest result per
 * task), so a re-run with a newer model never erases what an earlier model said, and the page can show how the
 * answers for one photo changed.
 *
 * health(): per day, the photos of a greenhouse or batch with their mean canopy cover and symptom cover (vision
 * segmentation), the leading diagnosis classes, and the growth trend: the least-squares slope of canopy cover in
 * percentage points per week over the period. Photos taken under different conditions add noise; the trend counts
 * only analysed photos and reports how many it used.
 */
const db = require('../db');

const T = ' ENGINE=InnoDB DEFAULT CHARSET=utf8mb4';
const TABLE = { name: 'image_inferences', ddl: 'CREATE TABLE IF NOT EXISTS image_inferences (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, image_id INT UNSIGNED NOT NULL, task VARCHAR(20) NOT NULL, ' +
  'model_ref VARCHAR(80) NULL, top_class VARCHAR(40) NULL, confidence DECIMAL(5,3) NULL, value DECIMAL(12,3) NULL, canopy_pct DECIMAL(5,1) NULL, symptom_pct DECIMAL(5,1) NULL, ' +
  'uncertain TINYINT(1) NULL, result TEXT NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, KEY idx_ii_image (image_id, id), KEY idx_ii_task (task, created_at))' + T };

const num = function (v) { return v === null || v === undefined || v === '' || !isFinite(Number(v)) ? null : Number(v); };

/** Append one result (never throws: the analysis itself has already succeeded). */
async function record(imageId, task, r) {
  try {
    const slim = Object.assign({}, r); delete slim.overlay; delete slim.verify_zh;
    const top = Array.isArray(r.top) && r.top[0] ? r.top[0].code : (r.top_class || null);
    const value = r.value !== undefined ? r.value : r.count !== undefined ? r.count : null;
    await db.query('INSERT INTO image_inferences (image_id, task, model_ref, top_class, confidence, value, canopy_pct, symptom_pct, uncertain, result) VALUES (?,?,?,?,?,?,?,?,?,?)',
      [imageId, task, String(r.model_name || (r.model_version !== undefined ? 'v' + r.model_version : '') || '').slice(0, 80) || null, top ? String(top).slice(0, 40) : null, num(r.confidence),
        num(value), num(r.canopy_pct), num(r.symptom_pct), r.uncertain === undefined ? null : r.uncertain ? 1 : 0, JSON.stringify(slim).slice(0, 60000)]);
  } catch (e) { console.error('[image history]', e.message); }
}

async function ofImage(imageId) {
  const rows = await db.query('SELECT id, task, model_ref, top_class, confidence, value, canopy_pct, symptom_pct, uncertain, created_at FROM image_inferences WHERE image_id=? ORDER BY id DESC LIMIT 200', [imageId]);
  return rows.map(function (x) { return { id: x.id, task: x.task, model_ref: x.model_ref, top_class: x.top_class, confidence: num(x.confidence), value: num(x.value), canopy_pct: num(x.canopy_pct), symptom_pct: num(x.symptom_pct), uncertain: x.uncertain === null ? null : !!x.uncertain, created_at: x.created_at }; });
}

/** Least-squares slope of y on x (x in days); null with fewer than 3 points or no spread. */
function slope(points) {
  if (points.length < 3) return null;
  const n = points.length; const mx = points.reduce(function (s, p) { return s + p.x; }, 0) / n, my = points.reduce(function (s, p) { return s + p.y; }, 0) / n;
  let sxy = 0, sxx = 0; points.forEach(function (p) { sxy += (p.x - mx) * (p.y - my); sxx += (p.x - mx) * (p.x - mx); });
  return sxx > 0 ? sxy / sxx : null;
}

/** o: { greenhouse_id?, batch_id?, days? } */
async function health(o) {
  const days = Math.max(7, Math.min(365, Number(o.days) || 90));
  const where = ['i.taken_at >= DATE_SUB(NOW(), INTERVAL ? DAY)']; const p = [days];
  if (o.greenhouse_id) { where.push('i.greenhouse_id=?'); p.push(o.greenhouse_id); }
  if (o.batch_id) { where.push('i.batch_id=?'); p.push(o.batch_id); }
  const imgs = await db.query("SELECT i.id, DATE_FORMAT(i.taken_at, '%Y-%m-%d') AS day, i.taken_at, i.greenhouse_id, i.batch_id, i.canopy_pct, i.symptom_pct, i.top_class, " +
    "JSON_UNQUOTE(JSON_EXTRACT(i.diagnosis, '$.top[0].code')) AS diag_code, JSON_UNQUOTE(JSON_EXTRACT(i.diagnosis, '$.top[0].name_en')) AS diag_name, JSON_EXTRACT(i.diagnosis, '$.confidence') AS diag_p " +
    'FROM crop_images i WHERE ' + where.join(' AND ') + ' ORDER BY i.taken_at', p);
  const byDay = {};
  imgs.forEach(function (x) {
    const d = byDay[x.day] = byDay[x.day] || { day: x.day, photos: 0, canopy: [], symptom: [], diagnoses: {} };
    d.photos++;
    if (x.canopy_pct !== null) d.canopy.push(Number(x.canopy_pct));
    if (x.symptom_pct !== null) d.symptom.push(Number(x.symptom_pct));
    if (x.diag_code && x.diag_code !== 'null') { const k = x.diag_code; d.diagnoses[k] = d.diagnoses[k] || { code: k, name_en: x.diag_name, n: 0 }; d.diagnoses[k].n++; }
  });
  const mean = function (a) { return a.length ? Math.round(10 * a.reduce(function (s, v) { return s + v; }, 0) / a.length) / 10 : null; };
  const series = Object.keys(byDay).sort().map(function (k) { const d = byDay[k]; return { day: d.day, photos: d.photos, canopy_pct: mean(d.canopy), symptom_pct: mean(d.symptom), diagnoses: Object.keys(d.diagnoses).map(function (c) { return d.diagnoses[c]; }).sort(function (a, b) { return b.n - a.n; }) }; });
  const t0 = imgs.length ? new Date(String(imgs[0].day) + 'T00:00:00').getTime() : 0;
  const pts = function (key) { return imgs.filter(function (x) { return x[key] !== null; }).map(function (x) { return { x: (new Date(x.taken_at).getTime() - t0) / 86400000, y: Number(x[key]) }; }); };
  const cp = pts('canopy_pct'), sp = pts('symptom_pct');
  const sc = slope(cp), ss = slope(sp);
  const diagTotals = {}; series.forEach(function (d) { d.diagnoses.forEach(function (x) { diagTotals[x.code] = diagTotals[x.code] || { code: x.code, name_en: x.name_en, n: 0 }; diagTotals[x.code].n += x.n; }); });
  return { days: days, photos: imgs.length, analysed: cp.length, series: series,
    trend: { canopy_pp_per_week: sc === null ? null : Math.round(sc * 7 * 10) / 10, symptom_pp_per_week: ss === null ? null : Math.round(ss * 7 * 10) / 10, points: cp.length },
    diagnoses: Object.keys(diagTotals).map(function (k) { return diagTotals[k]; }).sort(function (a, b) { return b.n - a.n; }),
    inferences: Number((await db.one('SELECT COUNT(*) AS n FROM image_inferences ii JOIN crop_images i ON i.id=ii.image_id WHERE ' + where.join(' AND '), p)).n) };
}

module.exports = { TABLE: TABLE, record: record, ofImage: ofImage, health: health, slope: slope };
