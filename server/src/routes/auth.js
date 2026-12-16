'use strict';
const { Router, HttpError, bad, notFound, forbidden, rateLimiter } = require('../lib/http');
const auth = require('../lib/auth');
const { coerce } = require('../lib/resource');
const db = require('../db');
const config = require('../config');

const pub = new Router();   // no auth
const priv = new Router();  // authenticated
const limitLogin = rateLimiter(60000, 20);
const MAX_FAILS = 5, LOCK_MIN = 15;

pub.post('/auth/login', async function (req) {
  limitLogin(req);
  const b = req.body || {};
  const username = String(b.username || '').trim(), password = String(b.password || '');
  if (!username || !password) throw bad('Username and password are required');
  const u = await db.one('SELECT u.*, r.code AS role FROM users u JOIN roles r ON r.id=u.role_id WHERE u.username=?', [username]);
  const generic = new HttpError(401, 'invalid_credentials', 'Invalid username or password');
  if (!u) { await auth.securityEvent('login_failed', username, req.ip, 'unknown user'); throw generic; }
  if (u.locked_until && new Date(String(u.locked_until).replace(' ', 'T')) > new Date()) {
    await auth.securityEvent('login_locked', username, req.ip);
    throw new HttpError(423, 'account_locked', 'Account temporarily locked after repeated failed logins. Try again later.');
  }
  if (!u.is_active) { await auth.securityEvent('login_inactive', username, req.ip); throw generic; }
  const ok = await auth.verifyPassword(password, u.password_hash);
  if (!ok) {
    const fails = u.failed_logins + 1;
    await db.query('UPDATE users SET failed_logins=?, locked_until=? WHERE id=?', [fails >= MAX_FAILS ? 0 : fails, fails >= MAX_FAILS ? db.formatDate(new Date(Date.now() + LOCK_MIN * 60000)) : null, u.id]);
    await auth.securityEvent(fails >= MAX_FAILS ? 'account_locked' : 'login_failed', username, req.ip);
    throw generic;
  }
  return issueSession(u, req, 'login_ok');
});

async function issueSession(u, req, event, details) {
  await db.query('UPDATE users SET failed_logins=0, locked_until=NULL, last_login_at=? WHERE id=?', [db.now(), u.id]);
  await auth.securityEvent(event, u.username, req.ip, details);
  const token = auth.sign({ sub: u.id, tv: u.token_version, role: u.role });
  return { token: token, user: { id: u.id, username: u.username, display_name: u.display_name, role: u.role, language: u.language, theme: u.theme, unit_system: u.unit_system, must_change_password: !u.password_changed_at } };
}

// ---------------- Password recovery (offline) ----------------
// No e-mail or SMS: each user keeps one-time recovery codes created in Settings. A code plus a new password
// replaces the password, revokes all sessions and signs the user in. Without a code, an administrator resets the
// password (Settings -> Users), or someone at the server PC runs: npm run user:reset-password -- <username>
const REC_COUNT = 10, REC_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O, 1/I
const limitRecover = rateLimiter(60000, 6);
function newRecoveryCode() {
  const bytes = require('crypto').randomBytes(10); let s = '';
  for (let i = 0; i < 10; i++) s += REC_ALPHABET[bytes[i] % REC_ALPHABET.length];
  return s.slice(0, 5) + '-' + s.slice(5);
}
function normCode(c) { return String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, ''); }

pub.post('/auth/recover', async function (req) {
  limitRecover(req);
  const b = req.body || {};
  const username = String(b.username || '').trim(), code = normCode(b.code);
  if (!username || !code) throw bad('Username and recovery code are required');
  auth.checkPasswordPolicy(b.new_password);
  const generic = new HttpError(401, 'invalid_recovery', 'Username or recovery code is not valid');
  const u = await db.one('SELECT u.*, r.code AS role FROM users u JOIN roles r ON r.id=u.role_id WHERE u.username=?', [username]);
  if (!u || !u.is_active) { await auth.securityEvent('recovery_failed', username, req.ip, u ? 'inactive' : 'unknown user'); throw generic; }
  if (u.locked_until && new Date(String(u.locked_until).replace(' ', 'T')) > new Date()) {
    await auth.securityEvent('login_locked', username, req.ip, 'recovery');
    throw new HttpError(423, 'account_locked', 'Account temporarily locked after repeated failed attempts. Try again later.');
  }
  const codes = await db.query('SELECT id, code_hash FROM user_recovery_codes WHERE user_id=? AND used_at IS NULL', [u.id]);
  let hit = null;
  for (const c of codes) if (await auth.verifyPassword(code, c.code_hash)) { hit = c; break; }
  if (!hit) {
    const fails = u.failed_logins + 1;
    await db.query('UPDATE users SET failed_logins=?, locked_until=? WHERE id=?', [fails >= MAX_FAILS ? 0 : fails, fails >= MAX_FAILS ? db.formatDate(new Date(Date.now() + LOCK_MIN * 60000)) : null, u.id]);
    await auth.securityEvent(fails >= MAX_FAILS ? 'account_locked' : 'recovery_failed', username, req.ip, codes.length ? 'wrong code' : 'no codes');
    throw generic;
  }
  const hash = await auth.hashPassword(b.new_password);
  await db.transaction(async function (c) {
    const used = await c.query('UPDATE user_recovery_codes SET used_at=? WHERE id=? AND used_at IS NULL', [db.now(), hit.id]);
    if (!used.affectedRows) throw generic; // the same code used twice at once
    await c.query('UPDATE users SET password_hash=?, password_changed_at=?, token_version=token_version+1 WHERE id=?', [hash, db.now(), u.id]);
  });
  await auth.audit({ user: { id: u.id, username: u.username }, ip: req.ip }, 'password_recovered', 'users', u.id, { codes_left: codes.length - 1 });
  const fresh = await db.one('SELECT u.*, r.code AS role FROM users u JOIN roles r ON r.id=u.role_id WHERE u.id=?', [u.id]);
  const out = await issueSession(fresh, req, 'password_recovered', (codes.length - 1) + ' codes left');
  out.codes_left = codes.length - 1;
  return out;
});

// ---------------- Face sign-in ----------------
// The browser computes a 128-value face descriptor (face-api.js, offline models); images never leave the PC.
// Matching is 1:N over enrolled users: the best match must be closer than FACE_MATCH and clearly closer than
// the nearest other user (FACE_MARGIN), otherwise the attempt is refused.
const FACE_MATCH = 0.45, FACE_MARGIN = 0.06, FACE_SAMPLES_MIN = 3, FACE_SAMPLES_MAX = 6;
const limitFace = rateLimiter(60000, 12);

function descriptor(v, name) {
  if (!Array.isArray(v) || v.length !== 128 || v.some(function (x) { return typeof x !== 'number' || !isFinite(x) || Math.abs(x) > 2; })) throw bad((name || 'descriptor') + ' must be an array of 128 numbers');
  return v;
}
function distance(a, b) { let s = 0; for (let i = 0; i < 128; i++) { const d = a[i] - b[i]; s += d * d; } return Math.sqrt(s); }
async function faceLoginEnabled() {
  const r = await db.one("SELECT svalue FROM settings WHERE skey='auth.face_login'");
  return !r || String(r.svalue) !== 'false'; // on unless an administrator switched it off
}
/** Best distance per user against all enrolled templates (optionally excluding one user). */
async function faceDistances(desc, excludeUserId) {
  const rows = await db.query('SELECT f.user_id, f.descriptor FROM user_faces f JOIN users u ON u.id=f.user_id WHERE u.is_active=1' + (excludeUserId ? ' AND f.user_id<>?' : ''), excludeUserId ? [excludeUserId] : []);
  const best = {};
  rows.forEach(function (r) { let d; try { d = distance(desc, JSON.parse(r.descriptor)); } catch (e) { return; } if (best[r.user_id] === undefined || d < best[r.user_id]) best[r.user_id] = d; });
  return Object.keys(best).map(function (k) { return { user_id: Number(k), d: best[k] }; }).sort(function (a, b) { return a.d - b.d; });
}

pub.get('/auth/face/status', async function () { return { enabled: await faceLoginEnabled() }; });

pub.post('/auth/face/login', async function (req) {
  limitFace(req);
  if (!(await faceLoginEnabled())) throw forbidden('Face sign-in is switched off. Sign in with your password.');
  const desc = descriptor((req.body || {}).descriptor);
  const list = await faceDistances(desc);
  const best = list[0], second = list[1];
  const refused = new HttpError(401, 'face_not_recognised', 'Face not recognised. Try again with better light, or sign in with your password.');
  if (!best || best.d > FACE_MATCH || (second && second.d - best.d < FACE_MARGIN)) {
    await auth.securityEvent('face_login_failed', null, req.ip, best ? 'best ' + best.d.toFixed(3) : 'no templates');
    throw refused;
  }
  const u = await db.one('SELECT u.*, r.code AS role FROM users u JOIN roles r ON r.id=u.role_id WHERE u.id=?', [best.user_id]);
  if (!u || !u.is_active) throw refused;
  if (u.locked_until && new Date(String(u.locked_until).replace(' ', 'T')) > new Date()) {
    await auth.securityEvent('login_locked', u.username, req.ip, 'face');
    throw new HttpError(423, 'account_locked', 'Account temporarily locked after repeated failed logins. Try again later.');
  }
  return issueSession(u, req, 'login_ok_face', 'distance ' + best.d.toFixed(3));
});

// Identifies this server and (as an opaque hash) the database it supervises, so the desktop shell can tell
// "another copy of Greenhouse IIMS on the same database" (connect to it) from an unrelated program on the port.
const DB_ID = require('crypto').createHash('sha256').update([config.db.host, config.db.port, config.db.database].join('|')).digest('hex').slice(0, 16);
pub.get('/health', async function () {
  let dbOk = true;
  try { await db.query('SELECT 1'); } catch (e) { dbOk = false; }
  return { status: dbOk ? 'ok' : 'degraded', database: dbOk, time: db.now(), app: 'greenhouse-iims', db_id: DB_ID };
});

priv.get('/auth/me', async function (req) {
  const u = req.user;
  return { id: u.id, username: u.username, display_name: u.display_name, role: u.role, site_id: u.site_id, language: u.language, theme: u.theme, unit_system: u.unit_system, permissions: u.permissions, base_currency: await require('../lib/fx').base(db.query.bind(db)) };
});

priv.put('/auth/me/preferences', async function (req) {
  const b = req.body || {}; const sets = {};
  if (b.language !== undefined) sets.language = coerce('language', { type: 'enum', values: ['en', 'zh'] }, b.language);
  if (b.theme !== undefined) sets.theme = coerce('theme', { type: 'enum', values: ['dark', 'light'] }, b.theme);
  if (b.unit_system !== undefined) sets.unit_system = coerce('unit_system', { type: 'enum', values: ['metric', 'imperial'] }, b.unit_system);
  const keys = Object.keys(sets);
  if (!keys.length) throw bad('Nothing to update');
  await db.query('UPDATE users SET ' + keys.map(function (k) { return k + '=?'; }).join(', ') + ' WHERE id=?', keys.map(function (k) { return sets[k]; }).concat([req.user.id]));
  return { ok: true };
});

priv.post('/auth/change-password', async function (req) {
  const b = req.body || {};
  const u = await db.one('SELECT password_hash FROM users WHERE id=?', [req.user.id]);
  if (!(await auth.verifyPassword(String(b.current_password || ''), u.password_hash))) throw new HttpError(400, 'invalid_password', 'Current password is incorrect');
  auth.checkPasswordPolicy(b.new_password);
  await db.query('UPDATE users SET password_hash=?, password_changed_at=?, token_version=token_version+1 WHERE id=?', [await auth.hashPassword(b.new_password), db.now(), req.user.id]);
  await auth.audit(req, 'change_password', 'users', req.user.id);
  const v = await db.one('SELECT token_version FROM users WHERE id=?', [req.user.id]);
  return { token: auth.sign({ sub: req.user.id, tv: v.token_version, role: req.user.role }) };
});

priv.get('/auth/face', async function (req) {
  const r = await db.one('SELECT COUNT(*) AS n, MAX(created_at) AS at FROM user_faces WHERE user_id=?', [req.user.id]);
  return { enabled: await faceLoginEnabled(), enrolled: Number(r.n) > 0, samples: Number(r.n), enrolled_at: r.at };
});

/** Enrol (or replace) the signed-in user's face. Requires the current password, so an unattended session cannot be used to add a face. */
priv.post('/auth/face/enroll', async function (req) {
  const b = req.body || {};
  const u = await db.one('SELECT password_hash FROM users WHERE id=?', [req.user.id]);
  if (!(await auth.verifyPassword(String(b.password || ''), u.password_hash))) throw new HttpError(400, 'invalid_password', 'Current password is incorrect');
  const samples = b.samples;
  if (!Array.isArray(samples) || samples.length < FACE_SAMPLES_MIN || samples.length > FACE_SAMPLES_MAX) throw bad('Between ' + FACE_SAMPLES_MIN + ' and ' + FACE_SAMPLES_MAX + ' face samples are required');
  samples.forEach(function (s, i) { descriptor(s, 'samples[' + i + ']'); });
  // Samples must show the same face; a stray frame (another person, a bad detection) rejects the enrolment.
  for (let i = 0; i < samples.length; i++) for (let j = i + 1; j < samples.length; j++) if (distance(samples[i], samples[j]) > 0.5) throw bad('The face samples are not consistent. Look at the camera, keep still and try again.');
  // A face too close to another account's face would make sign-in ambiguous.
  for (const s of samples) {
    const others = await faceDistances(s, req.user.id);
    if (others.length && others[0].d < FACE_MATCH + FACE_MARGIN) throw new HttpError(409, 'face_conflict', 'This face is too similar to a face enrolled for another account.');
  }
  await db.transaction(async function (c) {
    await c.query('DELETE FROM user_faces WHERE user_id=?', [req.user.id]);
    for (const s of samples) await c.query('INSERT INTO user_faces (user_id, descriptor) VALUES (?,?)', [req.user.id, JSON.stringify(s.map(function (x) { return Math.round(x * 1e6) / 1e6; }))]);
  });
  await auth.audit(req, 'face_enroll', 'users', req.user.id, { samples: samples.length });
  return { ok: true, samples: samples.length };
});

priv.del('/auth/face', async function (req) {
  await db.query('DELETE FROM user_faces WHERE user_id=?', [req.user.id]);
  await auth.audit(req, 'face_remove', 'users', req.user.id);
  return { ok: true };
});

priv.get('/auth/recovery', async function (req) {
  const r = await db.one('SELECT SUM(used_at IS NULL) AS left_n, COUNT(*) AS n, MAX(created_at) AS at FROM user_recovery_codes WHERE user_id=?', [req.user.id]);
  return { remaining: Number(r.left_n || 0), total: Number(r.n || 0), created_at: r.at };
});

/** Create a new set of recovery codes (old ones stop working). Needs the current password. The codes are returned once. */
priv.post('/auth/recovery/generate', async function (req) {
  const b = req.body || {};
  const u = await db.one('SELECT password_hash FROM users WHERE id=?', [req.user.id]);
  if (!(await auth.verifyPassword(String(b.password || ''), u.password_hash))) throw new HttpError(400, 'invalid_password', 'Current password is incorrect');
  const codes = []; for (let i = 0; i < REC_COUNT; i++) codes.push(newRecoveryCode());
  const hashes = []; for (const c of codes) hashes.push(await auth.hashPassword(normCode(c)));
  await db.transaction(async function (c) {
    await c.query('DELETE FROM user_recovery_codes WHERE user_id=?', [req.user.id]);
    for (const h of hashes) await c.query('INSERT INTO user_recovery_codes (user_id, code_hash) VALUES (?,?)', [req.user.id, h]);
  });
  await auth.audit(req, 'recovery_codes', 'users', req.user.id, { count: codes.length });
  return { codes: codes };
});

priv.post('/auth/logout', async function (req) {
  await db.query('UPDATE users SET token_version=token_version+1 WHERE id=?', [req.user.id]); // revokes all sessions of this user
  return { ok: true };
});

// ---------------- Users & roles (admin) ----------------
priv.get('/users', auth.requirePerm('users:read'), async function () {
  return { rows: await db.query('SELECT u.id, u.username, u.display_name, u.email, u.role_id, r.code AS role, r.name AS role_name, u.site_id, u.access_scope, (SELECT s.code FROM sites s WHERE s.id=u.site_id) AS site_code, u.language, u.is_active, u.last_login_at, u.locked_until, u.created_at, (SELECT COUNT(*) FROM user_faces f WHERE f.user_id=u.id) > 0 AS face_enrolled, (SELECT COUNT(*) FROM user_recovery_codes rc WHERE rc.user_id=u.id AND rc.used_at IS NULL) AS recovery_left FROM users u JOIN roles r ON r.id=u.role_id ORDER BY u.id') };
});
priv.del('/users/:id/face', auth.requirePerm('users:write'), async function (req) {
  await db.query('DELETE FROM user_faces WHERE user_id=?', [req.params.id]);
  await auth.audit(req, 'face_remove', 'users', req.params.id);
  return { ok: true };
});
priv.post('/users', auth.requirePerm('users:write'), async function (req) {
  const b = req.body || {};
  const username = coerce('username', { type: 'string', required: true, max: 60 }, b.username);
  if (!/^[A-Za-z0-9_.-]{3,60}$/.test(username)) throw bad('Username may contain letters, digits, _ . - (3-60 chars)');
  auth.checkPasswordPolicy(b.password);
  const r = await db.query('INSERT INTO users (username, password_hash, display_name, email, role_id, site_id, language, access_scope) VALUES (?,?,?,?,?,?,?,?)', [
    username, await auth.hashPassword(b.password), coerce('display_name', { type: 'string', required: true }, b.display_name), coerce('email', { type: 'string' }, b.email),
    coerce('role_id', { type: 'int', required: true }, b.role_id), coerce('site_id', { type: 'int' }, b.site_id), coerce('language', { type: 'enum', values: ['en', 'zh'] }, b.language || 'en'), coerce('access_scope', { type: 'enum', values: ['site', 'farm', 'all'] }, b.access_scope || 'site')]);
  await auth.audit(req, 'create', 'users', r.insertId, { username: username, role_id: b.role_id });
  return { id: r.insertId };
});
priv.put('/users/:id', auth.requirePerm('users:write'), async function (req) {
  const b = req.body || {}; const sets = {};
  if (b.display_name !== undefined) sets.display_name = coerce('display_name', { type: 'string', required: true }, b.display_name);
  if (b.email !== undefined) sets.email = coerce('email', { type: 'string' }, b.email);
  if (b.role_id !== undefined) sets.role_id = coerce('role_id', { type: 'int', required: true }, b.role_id);
  if (b.site_id !== undefined) sets.site_id = coerce('site_id', { type: 'int' }, b.site_id);
  if (b.access_scope !== undefined) sets.access_scope = coerce('access_scope', { type: 'enum', required: true, values: ['site', 'farm', 'all'] }, b.access_scope);
  if (b.is_active !== undefined) { sets.is_active = coerce('is_active', { type: 'bool' }, b.is_active); if (Number(req.params.id) === req.user.id && !sets.is_active) throw bad('You cannot deactivate your own account'); }
  if (b.password) { auth.checkPasswordPolicy(b.password); sets.password_hash = await auth.hashPassword(b.password); sets.password_changed_at = null; }
  if (b.unlock) { sets.locked_until = null; sets.failed_logins = 0; }
  const keys = Object.keys(sets);
  if (!keys.length) throw bad('Nothing to update');
  const revoke = sets.password_hash || sets.role_id !== undefined || sets.is_active === 0;
  require('../lib/scope').invalidate(req.params.id);
  const r = await db.query('UPDATE users SET ' + keys.map(function (k) { return k + '=?'; }).join(', ') + (revoke ? ', token_version=token_version+1' : '') + ' WHERE id=?', keys.map(function (k) { return sets[k]; }).concat([req.params.id]));
  if (!r.affectedRows) throw notFound();
  await auth.audit(req, 'update', 'users', req.params.id, Object.assign({}, sets, { password_hash: sets.password_hash ? '***' : undefined }));
  return { id: Number(req.params.id) };
});
priv.get('/roles', auth.requirePerm('users:read'), async function () {
  const roles = await db.query('SELECT * FROM roles ORDER BY id');
  const perms = await db.query('SELECT * FROM role_permissions');
  roles.forEach(function (r) { r.permissions = perms.filter(function (p) { return p.role_id === r.id; }).map(function (p) { return p.permission; }); });
  return { rows: roles };
});
priv.put('/roles/:id/permissions', auth.requirePerm('users:write'), async function (req) {
  const list = (req.body && req.body.permissions) || [];
  if (!Array.isArray(list) || list.some(function (p) { return typeof p !== 'string' || !/^[a-z_*]+(:[a-z_*]+)?$/.test(p); })) throw bad('permissions must be an array like ["production:read"]');
  const role = await db.one('SELECT code FROM roles WHERE id=?', [req.params.id]);
  if (!role) throw notFound();
  if (role.code === 'admin') throw forbidden('The administrator role cannot be modified');
  await db.transaction(async function (c) {
    await c.query('DELETE FROM role_permissions WHERE role_id=?', [req.params.id]);
    for (const p of list) await c.query('INSERT INTO role_permissions (role_id, permission) VALUES (?,?)', [req.params.id, p]);
  });
  auth.invalidatePermissions();
  await auth.audit(req, 'update_permissions', 'roles', req.params.id, list);
  return { ok: true };
});

module.exports = { pub: pub, priv: priv };
