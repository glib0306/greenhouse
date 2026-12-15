'use strict';
/** Signed offline software updates (lib/updates.js) and the trusted release keys. */
const crypto = require('crypto');
const { Router, bad, notFound, conflict, HttpError } = require('../lib/http');
const { requirePerm, audit } = require('../lib/auth');
const { coerce } = require('../lib/resource');
const RS = require('../lib/releaseManifest');
const up = require('../lib/updates');
const BRAND = require('../brand');
const db = require('../db');
const r = new Router();

function wrap(fn) { return async function (req, res) { try { return await fn(req, res); } catch (e) { if (e.status && !(e instanceof HttpError)) throw new HttpError(e.status, e.status === 404 ? 'not_found' : e.status === 409 ? 'conflict' : 'bad_request', e.message); throw e; } }; }

r.get('/system/updates', requirePerm('system:backup'), wrap(async function () {
  return { current_version: BRAND.version, desktop: process.env.GHN_DESKTOP === '1', updates: await up.scan(),
    release_keys: await db.query("SELECT p.id, p.name, p.key_id, p.status, p.created_at, u.username AS added_by FROM model_publishers p LEFT JOIN users u ON u.id=p.added_by WHERE p.purpose='release' ORDER BY p.id") };
}));
r.post('/system/updates/check', requirePerm('system:backup'), wrap(async function (req) {
  return up.check(coerce('path', { type: 'string', required: true, max: 500 }, (req.body || {}).path));
}));
r.post('/system/updates/install', requirePerm('system:backup'), wrap(async function (req) {
  const b = req.body || {};
  const file = coerce('path', { type: 'string', required: true, max: 500 }, b.path);
  const out = await up.install(file, b.launch === true);
  await audit(req, out.launched ? 'start_update' : 'prepare_update', 'system', null, { version: out.version, installer: out.installer, manifest: file });
  return out;
}));
r.post('/system/release-keys', requirePerm('settings:write'), wrap(async function (req) {
  const b = req.body || {};
  const name = coerce('name', { type: 'string', required: true, max: 120 }, b.name);
  const pem = coerce('public_key_pem', { type: 'string', required: true, max: 4000 }, b.public_key_pem);
  let key;
  try { key = crypto.createPublicKey(pem); } catch (e) { throw bad('Not a public key (PEM): ' + e.message); }
  if (key.asymmetricKeyType !== 'ed25519') throw bad('Only Ed25519 public keys are accepted');
  const kid = RS.keyId(pem);
  if (await db.one('SELECT id FROM model_publishers WHERE key_id=?', [kid])) throw conflict('This key is already listed (key id ' + kid + ')');
  const ins = await db.query("INSERT INTO model_publishers (name, key_id, public_key_pem, added_by, purpose) VALUES (?,?,?,?,'release')", [name, kid, key.export({ type: 'spki', format: 'pem' }), req.user.id]);
  await audit(req, 'trust_release_key', 'model_publishers', ins.insertId, { name: name, key_id: kid });
  return { id: ins.insertId, key_id: kid };
}));
r.post('/system/release-keys/:id/revoke', requirePerm('settings:write'), wrap(async function (req) {
  const p = await db.one("SELECT * FROM model_publishers WHERE id=? AND purpose='release'", [req.params.id]);
  if (!p) throw notFound();
  await db.query("UPDATE model_publishers SET status='revoked' WHERE id=?", [p.id]);
  await audit(req, 'revoke_release_key', 'model_publishers', p.id, { key_id: p.key_id });
  return { ok: true };
}));

module.exports = { router: r };
