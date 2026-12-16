'use strict';
/**
 * In-process GET of another API route as the signed-in user (executive dashboard, custom and summary reports).
 * The route's own permission checks run, so a user only sees what the route would show them; a refused or missing
 * route gives null instead of an error.
 */
const url = require('url');
const { HttpError } = require('./http');

let router = null;
function setRouter(r) { router = r; }

async function get(user, pathWithQuery) {
  if (!router) throw new Error('internal router not set');
  const u = url.parse('/api' + pathWithQuery, true);
  const m = router.match('GET', u.pathname);
  if (!m || m === 'method') return null;
  const { authenticate } = require('./auth');
  const req = { method: 'GET', path: u.pathname, query: u.query, params: m.params, body: {}, user: user, headers: {}, ip: '127.0.0.1', internal: true };
  const res = { writableEnded: false, headersSent: false, setHeader: function () {}, writeHead: function () { this.headersSent = true; }, end: function () { this.writableEnded = true; }, write: function () {} };
  try {
    let out;
    for (const h of m.route.handlers) {
      if (h === authenticate) continue;
      out = await h(req, res);
      if (res.headersSent) return null;
    }
    return out === undefined ? null : out;
  } catch (e) {
    if (e instanceof HttpError && (e.status === 403 || e.status === 404 || e.status === 409)) return null;
    throw e;
  }
}

module.exports = { setRouter: setRouter, get: get, router: function () { return router; } };
