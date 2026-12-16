'use strict';
/**
 * Small HTTP framework on Node's `http` module (the shared node_modules has no Express).
 * Router with :params, JSON bodies, CORS, security headers, rate limiting and error mapping.
 */
const url = require('url');

class HttpError extends Error {
  constructor(status, code, message, details) { super(message || code); this.status = status; this.code = code; this.details = details; }
}
const bad = function (msg, details) { return new HttpError(400, 'bad_request', msg, details); };
const notFound = function (msg) { return new HttpError(404, 'not_found', msg || 'Not found'); };
const forbidden = function (msg) { return new HttpError(403, 'forbidden', msg || 'Permission denied'); };
const conflict = function (msg) { return new HttpError(409, 'conflict', msg); };

function compile(pattern) {
  const keys = [];
  const re = pattern.replace(/\/:([a-zA-Z_]+)/g, function (_, k) { keys.push(k); return '/([^/]+)'; });
  return { re: new RegExp('^' + re + '/?$'), keys: keys };
}

class Router {
  constructor() { this.routes = []; }
  add(method, pattern, handlers) { const c = compile(pattern); this.routes.push({ method: method, re: c.re, keys: c.keys, handlers: handlers, pattern: pattern }); }
  get(p) { this.add('GET', p, [].slice.call(arguments, 1)); }
  post(p) { this.add('POST', p, [].slice.call(arguments, 1)); }
  put(p) { this.add('PUT', p, [].slice.call(arguments, 1)); }
  patch(p) { this.add('PATCH', p, [].slice.call(arguments, 1)); }
  del(p) { this.add('DELETE', p, [].slice.call(arguments, 1)); }
  /** Mount another router's routes under a prefix. */
  use(prefix, router) {
    const self = this;
    router.routes.forEach(function (r) {
      const src = r.re.source.slice(1); // drop ^
      self.routes.push({ method: r.method, re: new RegExp('^' + prefix.replace(/\//g, '\\/') + src), keys: r.keys, handlers: r.handlers, pattern: prefix + r.pattern });
    });
  }
  match(method, path) {
    let methodMismatch = false;
    for (let i = 0; i < this.routes.length; i++) {
      const r = this.routes[i]; const m = r.re.exec(path);
      if (!m) continue;
      if (r.method !== method) { methodMismatch = true; continue; }
      const params = {};
      r.keys.forEach(function (k, j) { params[k] = decodeURIComponent(m[j + 1]); });
      return { route: r, params: params };
    }
    return methodMismatch ? 'method' : null;
  }
}

function readBody(req, limit) {
  return new Promise(function (resolve, reject) {
    let size = 0; const chunks = [];
    req.on('data', function (c) {
      size += c.length;
      if (size > limit) { reject(new HttpError(413, 'payload_too_large', 'Request body too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', function () { resolve(Buffer.concat(chunks)); });
    req.on('error', reject);
  });
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}

/** Fixed-window rate limiter keyed by ip+bucket. */
function rateLimiter(windowMs, max) {
  const hits = new Map();
  setInterval(function () { hits.clear(); }, windowMs).unref();
  return function (req) {
    const k = req.ip + '|' + req.path;
    const n = (hits.get(k) || 0) + 1; hits.set(k, n);
    if (n > max) throw new HttpError(429, 'rate_limited', 'Too many requests, try again later');
  };
}

function createHandler(router, opts) {
  const origins = opts.corsOrigins || [];
  return async function (req, res) {
    const t0 = process.hrtime();
    const parsed = url.parse(req.url, true);
    req.path = parsed.pathname; req.query = parsed.query;
    req.ip = (req.socket && req.socket.remoteAddress) || '';
    const origin = req.headers.origin;
    // Security headers
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cache-Control', 'no-store');
    if (origin && (origins.indexOf(origin) >= 0 || origins.indexOf('*') >= 0)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, X-Device-Key, X-Device-Id');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
      res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition');
    }
    if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }
    try {
      const m = router.match(req.method, req.path);
      if (m === 'method') throw new HttpError(405, 'method_not_allowed', 'Method not allowed');
      if (!m) throw notFound('No route ' + req.method + ' ' + req.path);
      req.params = m.params;
      // request timing per route pattern (lib/metrics.js); a stream counts until it closes, so streams are skipped
      if (opts.metrics && m.route.pattern !== '/api/stream') { const route = m.route; res.on('finish', function () { const d = process.hrtime(t0); opts.metrics.record(req.method, route.pattern, res.statusCode, d[0] * 1e3 + d[1] / 1e6); }); }
      if (req.method !== 'GET' && req.method !== 'DELETE') {
        const raw = await readBody(req, opts.bodyLimit || 2 * 1024 * 1024);
        const ct = req.headers['content-type'] || '';
        if (raw.length && ct.indexOf('application/json') >= 0) {
          try { req.body = JSON.parse(raw.toString('utf8')); } catch (e) { throw bad('Invalid JSON body'); }
        } else { req.body = raw.length ? raw : {}; }
      } else req.body = {};
      let result;
      for (let i = 0; i < m.route.handlers.length; i++) {
        result = await m.route.handlers[i](req, res);
        if (res.writableEnded || res.headersSent) return;
      }
      // A successful write: cached value-chain / AI results are stale (device ingest and sign-in change no business data)
      if (req.method !== 'GET' && !/\/(ingest|auth\/(login|refresh|logout))/.test(req.path)) require('./cache').invalidate(req.method + ' ' + req.path);
      if (result === undefined) { res.writeHead(204); res.end(); return; }
      sendJson(res, req.method === 'POST' && result && result.id !== undefined ? 201 : 200, result);
    } catch (e) {
      if (res.headersSent) { try { res.end(); } catch (_) {} return; }
      if (e instanceof HttpError) return sendJson(res, e.status, { error: e.code, message: e.message, details: e.details });
      if (e && e.code === 1062) return sendJson(res, 409, { error: 'duplicate', message: 'A record with the same unique value already exists' });
      if (e && (e.code === 1451 || e.code === 1452)) return sendJson(res, 409, { error: 'reference', message: 'Operation violates a reference to another record' });
      console.error('[api]', req.method, req.path, e);
      sendJson(res, 500, { error: 'internal', message: 'Internal server error' });
    }
  };
}

module.exports = { Router: Router, HttpError: HttpError, bad: bad, notFound: notFound, forbidden: forbidden, conflict: conflict, createHandler: createHandler, rateLimiter: rateLimiter, sendJson: sendJson };
