'use strict';
/**
 * Data scope by site or farm (SRS 7: users see the farms and sites they are responsible for).
 *
 * users.access_scope:  'site' (default) - the greenhouses of the user's site (users.site_id)
 *                      'farm'           - the greenhouses of every site of the farm that site belongs to
 *                      'all'            - every greenhouse
 * Super administrators, organization administrators and auditors always see everything; so does a user without a
 * site. The scope applies to greenhouse operations - greenhouses, zones, devices, climate, irrigation, production,
 * alarms, scouting and every other record that belongs to a greenhouse:
 *   - a request that names a greenhouse outside the scope (greenhouse_id in the query or body, :ghId / :gid in the
 *     path, /greenhouses/:id) is refused with 403;
 *   - a record read, changed or deleted through the generic resource routes is refused when it belongs to a
 *     greenhouse outside the scope;
 *   - lists in a response (any array of records with a greenhouse_id, and the greenhouse lists) are filtered.
 * Company-wide records (customers, suppliers, ledger, inventory without a greenhouse) are not split by site.
 */
const db = require('../db');
const { forbidden } = require('./http');

const UNSCOPED_ROLES = ['admin', 'org_admin', 'auditor'];
const TTL_MS = 30000;
const cache = new Map();

/** null (everything) or { mode, site_id, ids: Set of greenhouse ids }. */
async function of(user) {
  if (!user || UNSCOPED_ROLES.indexOf(user.role) >= 0) return null;
  const hit = cache.get(user.id);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.scope;
  const u = await db.one('SELECT site_id, access_scope FROM users WHERE id=?', [user.id]);
  let scope = null;
  const mode = u && u.access_scope ? u.access_scope : 'site';
  if (u && u.site_id && mode !== 'all') {
    const rows = mode === 'farm'
      ? await db.query('SELECT g.id FROM greenhouses g JOIN sites s ON s.id=g.site_id WHERE s.id=? OR (s.farm_id IS NOT NULL AND s.farm_id=(SELECT farm_id FROM sites WHERE id=?))', [u.site_id, u.site_id])
      : await db.query('SELECT id FROM greenhouses WHERE site_id=?', [u.site_id]);
    scope = { mode: mode, site_id: u.site_id, ids: new Set(rows.map(function (r) { return Number(r.id); })) };
  }
  cache.set(user.id, { at: Date.now(), scope: scope });
  return scope;
}
function invalidate(userId) { if (userId === undefined) cache.clear(); else cache.delete(Number(userId)); }

function allowed(scope, gid) {
  if (!scope || gid === null || gid === undefined || gid === '' || gid === 'all') return true;
  const n = Number(gid);
  return !Number.isFinite(n) || scope.ids.has(n);
}
function deny() { return forbidden('This greenhouse is outside your site'); }

/** Middleware after authenticate: req.scope, and refuse requests that name a greenhouse outside it. */
async function guard(req) {
  const s = req.scope = await of(req.user);
  if (!s) return;
  const p = req.params || {}; const q = req.query || {}; const b = req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body) ? req.body : {};
  const cands = [q.greenhouse_id, b.greenhouse_id, p.ghId, p.gid, p.greenhouseId, p.greenhouse_id];
  if (/^\/api\/greenhouses\/[^/]+/.test(req.path) && p.id !== undefined) cands.push(p.id);
  for (const c of cands) if (!allowed(s, c)) throw deny();
}

/** Remove records outside the scope from the arrays of a response; a single record outside it is refused. */
function filterResult(result, scope, path) {
  if (!scope || !result || typeof result !== 'object' || Buffer.isBuffer(result)) return result;
  const isGhList = function (k) { return k === 'greenhouses' || (k === 'rows' && /^\/api\/greenhouses\/?$/.test(path)); };
  const keep = function (k, arr) {
    if (!arr.length || typeof arr[0] !== 'object' || arr[0] === null) return arr;
    if (isGhList(k)) return arr.filter(function (x) { return !x || x.id === undefined || allowed(scope, x.id); });
    if (!arr.some(function (x) { return x && x.greenhouse_id !== undefined; })) return arr;
    return arr.filter(function (x) { return !x || x.greenhouse_id === null || x.greenhouse_id === undefined || allowed(scope, x.greenhouse_id); });
  };
  if (Array.isArray(result)) return keep('rows', result);
  if (result.greenhouse_id !== undefined && result.greenhouse_id !== null && !allowed(scope, result.greenhouse_id)) throw deny();
  const out = Object.assign({}, result);
  Object.keys(out).forEach(function (k) { if (Array.isArray(out[k])) out[k] = keep(k, out[k]); });
  return out;
}

/** Wraps a route's last handler so its result is filtered. */
function wrap(handler) {
  return async function (req, res) {
    const r = await handler(req, res);
    return req.scope ? filterResult(r, req.scope, req.path) : r;
  };
}

/** For the generic resource routes: refuse a stored record outside the scope. */
function checkRow(req, row) {
  if (req && req.scope && row && row.greenhouse_id !== undefined && !allowed(req.scope, row.greenhouse_id)) throw deny();
  if (req && req.scope && row && row.site_id !== undefined && row.code !== undefined && row.greenhouse_id === undefined && row.length_m !== undefined && !allowed(req.scope, row.id)) throw deny(); // a greenhouse row
}

module.exports = { of: of, guard: guard, wrap: wrap, filterResult: filterResult, checkRow: checkRow, allowed: allowed, invalidate: invalidate, UNSCOPED_ROLES: UNSCOPED_ROLES };
