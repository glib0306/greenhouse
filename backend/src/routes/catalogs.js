'use strict';
/**
 * Database-held catalogues edited in the UI: value lists (lookups: crop and expense categories) and crop photos.
 * Pests are in routes/ai.js, climate cut-offs and valid sensor ranges are settings (routes/system.js).
 */
const { Router, bad, notFound } = require('../lib/http');
const { requirePerm, audit } = require('../lib/auth');
const catalogs = require('../catalogs');
const db = require('../db');

const r = new Router();
/** Where each list's codes are used (a used code can be deactivated but not deleted or renamed). */
const USED_IN = { crop_category: ['crops', 'category'], expense_category: ['expenses', 'category'] };
const listOf = function (v) { const l = String(v || ''); if (catalogs.LOOKUP_LISTS.indexOf(l) < 0) throw bad('Unknown list: ' + l + ' (' + catalogs.LOOKUP_LISTS.join(', ') + ')', { field: 'list' }); return l; };
async function usage(list, code) { const u = USED_IN[list]; return Number((await db.one('SELECT COUNT(*) AS n FROM ' + u[0] + ' WHERE ' + u[1] + '=?', [code])).n); }

/* ---------------- Value lists ---------------- */
r.get('/lookups', async function (req) {
  const where = []; const p = [];
  if (req.query.list) { where.push('list=?'); p.push(listOf(req.query.list)); }
  if (req.query.active === '1') where.push('is_active=1');
  const rows = await db.query('SELECT id, list, code, name_en, name_zh, sort_order, is_active FROM lookups' + (where.length ? ' WHERE ' + where.join(' AND ') : '') + ' ORDER BY list, sort_order, code', p);
  rows.forEach(function (x) { x.is_active = !!Number(x.is_active); });
  return { rows: rows, lists: catalogs.LOOKUP_LISTS };
});
function lookupBody(b, ex) {
  const o = {};
  if (!ex) o.list = listOf(b.list);
  if (!ex || b.code !== undefined) { o.code = String(b.code || '').trim().toLowerCase(); if (!/^[a-z0-9_]{1,40}$/.test(o.code)) throw bad('Code: 1-40 lower-case letters, digits or _', { field: 'code' }); }
  if (!ex || b.name_en !== undefined) { o.name_en = String(b.name_en || '').trim().slice(0, 120); if (!o.name_en) throw bad('Name (EN) is required', { field: 'name_en' }); }
  if (b.name_zh !== undefined) o.name_zh = String(b.name_zh || '').trim().slice(0, 120) || null;
  if (b.sort_order !== undefined) { o.sort_order = parseInt(b.sort_order, 10); if (!isFinite(o.sort_order)) throw bad('Sort order must be a whole number', { field: 'sort_order' }); }
  if (b.is_active !== undefined) o.is_active = b.is_active === true || b.is_active === 1 || b.is_active === '1' || b.is_active === 'true' ? 1 : 0;
  return o;
}
r.post('/lookups', requirePerm('settings:write'), async function (req) {
  const o = lookupBody(req.body || {}, null);
  if (o.sort_order === undefined) o.sort_order = Number((await db.one('SELECT IFNULL(MAX(sort_order), 0) + 10 AS n FROM lookups WHERE list=?', [o.list])).n);
  const k = Object.keys(o);
  const ins = await db.query('INSERT INTO lookups (' + k.join(',') + ') VALUES (' + k.map(function () { return '?'; }).join(',') + ')', k.map(function (x) { return o[x]; }));
  await audit(req, 'create', 'lookups', ins.insertId, o);
  return { id: ins.insertId };
});
r.put('/lookups/:id', requirePerm('settings:write'), async function (req) {
  const ex = await db.one('SELECT * FROM lookups WHERE id=?', [req.params.id]); if (!ex) throw notFound();
  const o = lookupBody(req.body || {}, ex);
  if (o.code !== undefined && o.code !== ex.code && await usage(ex.list, ex.code)) throw bad('The code is in use and cannot change; edit the names instead', { field: 'code' });
  const k = Object.keys(o); if (!k.length) return { ok: true };
  await db.query('UPDATE lookups SET ' + k.map(function (x) { return x + '=?'; }).join(', ') + ' WHERE id=?', k.map(function (x) { return o[x]; }).concat([ex.id]));
  await audit(req, 'update', 'lookups', ex.id, o);
  return { ok: true };
});
r.del('/lookups/:id', requirePerm('settings:write'), async function (req) {
  const ex = await db.one('SELECT * FROM lookups WHERE id=?', [req.params.id]); if (!ex) throw notFound();
  const n = await usage(ex.list, ex.code); if (n) throw bad('Used by ' + n + ' record(s): deactivate it instead');
  if (ex.list === 'crop_category' && (await db.one('SELECT COUNT(*) AS n FROM pests WHERE FIND_IN_SET(?, hosts)', [ex.code])).n) throw bad('Named as a host in the pest catalogue: remove it there first');
  await db.query('DELETE FROM lookups WHERE id=?', [ex.id]); await audit(req, 'delete', 'lookups', ex.id, { list: ex.list, code: ex.code });
  return { ok: true };
});

/* ---------------- Crop photos ---------------- */
const MAX_PHOTO = 1200 * 1024; // bytes after decoding; the request body limit is 2 MB
const MIMES = { 'image/jpeg': [0xff, 0xd8], 'image/png': [0x89, 0x50], 'image/webp': [0x52, 0x49] };
/** The image itself (img src via authUrl, so the session token rides in the query string). */
r.get('/crops/:id/photo', requirePerm('crops:read'), async function (req, res) {
  const p = await db.one('SELECT mime, data FROM crop_photos WHERE crop_id=?', [req.params.id]);
  if (!p) throw notFound('No photo');
  const buf = Buffer.from(p.data, 'base64');
  res.writeHead(200, { 'Content-Type': p.mime, 'Content-Length': buf.length, 'Cache-Control': 'private, max-age=86400' });
  res.end(buf);
});
/** Body: { data: base64 or data: URL, credit? }. */
r.put('/crops/:id/photo', requirePerm('crops:write'), async function (req) {
  const crop = await db.one('SELECT id, code FROM crops WHERE id=?', [req.params.id]); if (!crop) throw notFound();
  const b = req.body || {}; let data = String(b.data || ''); let mime = null;
  const m = /^data:([a-z/+-]+);base64,/.exec(data); if (m) { mime = m[1]; data = data.slice(m[0].length); }
  const buf = Buffer.from(data, 'base64');
  if (!buf.length) throw bad('No image data', { field: 'data' });
  if (buf.length > MAX_PHOTO) throw bad('Photo is larger than 1.2 MB: resize it first', { field: 'data' });
  const sniff = Object.keys(MIMES).filter(function (k) { return buf[0] === MIMES[k][0] && buf[1] === MIMES[k][1]; })[0];
  if (!sniff || (mime && mime !== sniff)) throw bad('Use a JPEG, PNG or WebP image', { field: 'data' });
  const credit = b.credit ? String(b.credit).slice(0, 255) : null;
  await db.query('INSERT INTO crop_photos (crop_id, mime, data, credit, updated_at) VALUES (?,?,?,?,NOW()) ON DUPLICATE KEY UPDATE mime=VALUES(mime), data=VALUES(data), credit=VALUES(credit), updated_at=NOW()', [crop.id, sniff, buf.toString('base64'), credit]);
  await audit(req, 'update', 'crop_photos', crop.id, { crop: crop.code, bytes: buf.length, mime: sniff, credit: credit });
  return { ok: true, bytes: buf.length };
});
r.del('/crops/:id/photo', requirePerm('crops:write'), async function (req) {
  const x = await db.query('DELETE FROM crop_photos WHERE crop_id=?', [req.params.id]);
  if (!x.affectedRows) throw notFound('No photo');
  await audit(req, 'delete', 'crop_photos', Number(req.params.id));
  return { ok: true };
});

module.exports = { router: r };
