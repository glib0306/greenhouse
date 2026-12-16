'use strict';
/**
 * Platform services: API reference (SRS 8.5, 10.1), performance metrics (SRS 8.1) and live-channel status (SRS 10.1).
 */
const { Router } = require('../lib/http');
const { requirePerm, audit } = require('../lib/auth');
const db = require('../db');

const r = new Router();

/** OpenAPI 3.0 description of every route of this server, generated from the running router. Any signed-in user. */
r.get('/openapi.json', async function () {
  return require('../lib/apidoc').build(require('../lib/internal').router(), require('../brand'));
});

/** Performance: API response times per route (p50/p95/p99), requests per minute, event-loop delay, memory, database pool, CPS tick. */
r.get('/system/metrics', requirePerm('settings:read'), async function (req) {
  const m = require('../lib/metrics').snapshot({ sort: req.query.sort, limit: req.query.limit });
  const engine = require('../cps/engine');
  const t0 = process.hrtime(); await db.query('SELECT 1'); const d = process.hrtime(t0);
  m.database = { ping_ms: Math.round((d[0] * 1e3 + d[1] / 1e6) * 100) / 100 };
  m.cps = { tick_ms: engine.state.tickMs, ticks: engine.state.tickCount, last_tick: engine.state.lastTick, devices: Object.keys(engine.state.devices).length };
  m.live = { sse_clients: require('../lib/sse').count(), ws: require('../lib/ws').status() };
  m.live.ws.sessions = m.live.ws.sessions.length; // counts only here; names in GET /system/live
  // started by server/tools/supervise.js: its restart count and the last unexpected exit
  m.supervisor = null;
  if (process.env.GHN_SUPERVISED === '1') { try { const st = JSON.parse(require('fs').readFileSync(require('path').join(require('../config').dataDir, 'supervisor.json'), 'utf8')); m.supervisor = { since: st.started_at, restarts: st.restarts, last_exit: st.last_exit ? { at: st.last_exit.at, code: st.last_exit.code, signal: st.last_exit.signal } : null, last_restart_reason: st.last_restart_reason }; } catch (e) { m.supervisor = { since: null, restarts: null }; } }
  return m;
});
r.post('/system/metrics/reset', requirePerm('settings:write'), async function (req) {
  require('../lib/metrics').reset();
  await audit(req, 'reset', 'metrics', null, null);
  return { ok: true };
});

/** Live channels: Server-Sent Events (/api/stream) and WebSocket (/api/ws) clients. */
r.get('/system/live', requirePerm('settings:read'), async function () {
  return { sse_clients: require('../lib/sse').count(), ws: require('../lib/ws').status(), endpoints: { sse: '/api/stream?token=...', ws: '/api/ws?token=...' } };
});

module.exports = { router: r };
