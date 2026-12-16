'use strict';
/**
 * Password hashing (scrypt), HS256 signed tokens and permission checks.
 * Built on Node's crypto module (the shared node_modules has no bcrypt/jsonwebtoken).
 */
const crypto = require('crypto');
const config = require('../config');
const db = require('../db');
const { HttpError, forbidden } = require('./http');

const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 };

function hashPassword(password) {
  return new Promise(function (resolve, reject) {
    const salt = crypto.randomBytes(16);
    crypto.scrypt(password, salt, SCRYPT.keylen, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p }, function (err, key) {
      if (err) return reject(err);
      resolve(['scrypt', SCRYPT.N, SCRYPT.r, SCRYPT.p, salt.toString('base64'), key.toString('base64')].join('$'));
    });
  });
}
function verifyPassword(password, stored) {
  return new Promise(function (resolve) {
    const parts = String(stored || '').split('$');
    if (parts.length !== 6 || parts[0] !== 'scrypt') return resolve(false);
    const expected = Buffer.from(parts[5], 'base64');
    crypto.scrypt(password, Buffer.from(parts[4], 'base64'), expected.length, { N: +parts[1], r: +parts[2], p: +parts[3] }, function (err, key) {
      if (err) return resolve(false);
      resolve(key.length === expected.length && crypto.timingSafeEqual(key, expected));
    });
  });
}
/** Password policy: >= 8 chars with letters and digits. */
function checkPasswordPolicy(pw) {
  if (typeof pw !== 'string' || pw.length < 8 || !/[A-Za-z]/.test(pw) || !/\d/.test(pw)) {
    throw new HttpError(400, 'weak_password', 'Password must be at least 8 characters and contain letters and digits');
  }
}

const b64u = function (buf) { return Buffer.from(buf).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_'); };
function sign(payload, ttlSec) {
  const now = Math.floor(Date.now() / 1000);
  const body = Object.assign({}, payload, { iat: now, exp: now + (ttlSec || config.tokenTtlSec) });
  const head = b64u(JSON.stringify({ alg: 'HS256', typ: 'JWT' })) + '.' + b64u(JSON.stringify(body));
  return head + '.' + b64u(crypto.createHmac('sha256', config.jwtSecret).update(head).digest());
}
function verify(token) {
  const parts = String(token || '').split('.');
  if (parts.length !== 3) return null;
  const sig = b64u(crypto.createHmac('sha256', config.jwtSecret).update(parts[0] + '.' + parts[1]).digest());
  const a = Buffer.from(sig), b = Buffer.from(parts[2]);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  let body;
  try { body = JSON.parse(Buffer.from(parts[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8')); } catch (e) { return null; }
  if (!body.exp || body.exp < Math.floor(Date.now() / 1000)) return null;
  return body;
}

// Permission cache per role (refreshed every 30 s)
let permCache = { at: 0, map: {} };
async function rolePermissions(roleId) {
  if (Date.now() - permCache.at > 30000) {
    const rows = await db.query('SELECT role_id, permission FROM role_permissions');
    const map = {};
    rows.forEach(function (r) { (map[r.role_id] = map[r.role_id] || []).push(r.permission); });
    permCache = { at: Date.now(), map: map };
  }
  return permCache.map[roleId] || [];
}
function invalidatePermissions() { permCache.at = 0; }

/** Middleware: requires a valid bearer token; loads req.user. Token may also arrive as ?token= for SSE/downloads. */
async function authenticate(req) {
  const h = req.headers.authorization || '';
  const token = h.indexOf('Bearer ') === 0 ? h.slice(7) : (req.query && req.query.token);
  const claims = verify(token);
  if (!claims) throw new HttpError(401, 'unauthorized', 'Authentication required');
  const u = await db.one('SELECT u.id, u.username, u.display_name, u.role_id, u.site_id, u.language, u.theme, u.unit_system, u.is_active, u.token_version, r.code AS role FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = ?', [claims.sub]);
  if (!u || !u.is_active || u.token_version !== claims.tv) throw new HttpError(401, 'unauthorized', 'Session is no longer valid');
  u.permissions = await rolePermissions(u.role_id);
  req.user = u;
}
/** An active user with permissions, for work done on their behalf without a request (scheduled reports). */
async function userById(id) {
  const u = await db.one('SELECT u.id, u.username, u.display_name, u.role_id, u.site_id, u.language, u.is_active, r.code AS role FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = ?', [id]);
  if (!u || !u.is_active) return null;
  u.permissions = await rolePermissions(u.role_id);
  return u;
}
function can(user, perm) {
  if (!user) return false;
  const p = user.permissions || [];
  return p.indexOf('*') >= 0 || p.indexOf(perm) >= 0 || p.indexOf(perm.split(':')[0] + ':*') >= 0;
}
/** Middleware factory: require a permission such as 'production:write'. */
function requirePerm(perm) {
  const fn = function (req) { if (!can(req.user, perm)) throw forbidden('Missing permission: ' + perm); };
  fn.perm = perm; // read by the API reference (lib/apidoc.js)
  return fn;
}

async function audit(req, action, entity, entityId, details) {
  try {
    await db.query('INSERT INTO audit_logs (user_id, username, action, entity, entity_id, details, ip) VALUES (?,?,?,?,?,?,?)', [
      req && req.user ? req.user.id : null, req && req.user ? req.user.username : null, action, entity,
      entityId === undefined || entityId === null ? null : String(entityId),
      details ? JSON.stringify(details).slice(0, 4000) : null, req ? req.ip : null]);
  } catch (e) { console.error('[audit] failed', e.message); }
}
async function securityEvent(type, username, ip, details) {
  try { await db.query('INSERT INTO security_events (event_type, username, ip, details) VALUES (?,?,?,?)', [type, username || null, ip || null, details || null]); } catch (e) { console.error('[security] failed', e.message); }
}

module.exports = { hashPassword: hashPassword, verifyPassword: verifyPassword, checkPasswordPolicy: checkPasswordPolicy, sign: sign, verify: verify, authenticate: authenticate, userById: userById, requirePerm: requirePerm, can: can, audit: audit, securityEvent: securityEvent, invalidatePermissions: invalidatePermissions };
