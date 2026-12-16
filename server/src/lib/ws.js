'use strict';
/**
 * WebSocket live channel at /api/ws (the shared node_modules has ws 8).
 * Carries the same events as the Server-Sent Events stream (/api/stream): tick, alarm,
 * device, irrigation and event. It is for SCADA screens, wall displays and other programs
 * that prefer one two-way socket over SSE.
 *
 * Sign-in: the access token as ?token=... or as the subprotocol "bearer.<token>" (offer "ghn.v1" too and the
 * server answers with that one, so the token is not echoed back).
 * Client messages (JSON):
 *   {"op":"subscribe","topics":["tick","alarm"]}   only these topics (default: all)
 *   {"op":"unsubscribe","topics":["tick"]}
 *   {"op":"ping","id":1}                           -> {"type":"pong","id":1,"at":...}
 *   {"op":"snapshot"}                              -> {"type":"snapshot", env, devices} (current CPS state)
 * Server messages: {"type": topic, "data": {...}, "at": ISO time}.
 * Every socket is checked again every 60 s; a revoked session or disabled user is closed (4401).
 */
const url = require('url');
const sse = require('./sse');
const { authenticate } = require('./auth');

const TOPICS = ['tick', 'alarm', 'device', 'irrigation', 'event'];
const MAX_CLIENTS = 200;
const MAX_MSG = 4096;
let wss = null;
const clients = new Set();
const stats = { opened: 0, refused: 0, messages_out: 0 };

function tokenOf(req) {
  const q = url.parse(req.url, true).query || {};
  if (q.token) return String(q.token);
  const proto = String(req.headers['sec-websocket-protocol'] || '').split(',').map(function (x) { return x.trim(); });
  const p = proto.find(function (x) { return x.indexOf('bearer.') === 0; });
  return p ? p.slice(7) : null;
}

async function userOf(token) {
  const fake = { headers: { authorization: 'Bearer ' + token }, query: {} };
  try { await authenticate(fake); return fake.user; } catch (e) { return null; }
}

function send(c, type, data) {
  if (c.ws.readyState !== 1) return;
  if (c.ws.bufferedAmount > 4 * 1024 * 1024) return; // slow reader: drop rather than queue without bound
  c.ws.send(JSON.stringify({ type: type, data: data, at: new Date().toISOString() }));
  stats.messages_out++;
}

function onMessage(c, raw) {
  if (raw.length > MAX_MSG) return send(c, 'error', { message: 'Message too large' });
  let m; try { m = JSON.parse(String(raw)); } catch (e) { return send(c, 'error', { message: 'Messages must be JSON' }); }
  const topics = Array.isArray(m.topics) ? m.topics.filter(function (t) { return TOPICS.indexOf(t) >= 0; }) : [];
  if (m.op === 'subscribe') { c.topics = topics.length ? new Set(topics) : new Set(TOPICS); return send(c, 'subscribed', { topics: Array.from(c.topics) }); }
  if (m.op === 'unsubscribe') { topics.forEach(function (t) { c.topics.delete(t); }); return send(c, 'subscribed', { topics: Array.from(c.topics) }); }
  if (m.op === 'ping') return send(c, 'pong', { id: m.id === undefined ? null : m.id });
  if (m.op === 'snapshot') {
    const st = require('../cps/engine').state;
    return send(c, 'snapshot', { at: st.lastTick, env: st.env, devices: Object.keys(st.devices).map(function (k) { const d = st.devices[k]; return { id: d.id, status: d.status, state: d.state }; }) });
  }
  send(c, 'error', { message: 'Unknown op; use subscribe, unsubscribe, ping or snapshot' });
}

/** Attach to an http or https server. Safe to call for both. */
function attach(server) {
  const WebSocket = require('ws');
  if (!wss) {
    wss = new WebSocket.Server({ noServer: true, maxPayload: MAX_MSG, handleProtocols: function (protocols) { const l = Array.from(protocols); if (l.indexOf('ghn.v1') >= 0) return 'ghn.v1'; const p = l.find(function (x) { return x.indexOf('bearer.') === 0; }); return p || false; } });
    sse.onPublish(function (type, data) { clients.forEach(function (c) { if (c.topics.has(type)) send(c, type, data); }); });
    const beat = setInterval(function () {
      clients.forEach(function (c) {
        if (!c.alive) { c.ws.terminate(); return; }
        c.alive = false; try { c.ws.ping(); } catch (e) { /* closed */ }
      });
    }, 25000); beat.unref();
    const recheck = setInterval(function () {
      clients.forEach(function (c) { userOf(c.token).then(function (u) { if (!u) c.ws.close(4401, 'Session is no longer valid'); }); });
    }, 60000); recheck.unref();
  }
  server.on('upgrade', function (req, socket, head) {
    if (url.parse(req.url).pathname !== '/api/ws') { socket.destroy(); return; }
    const reject = function (code, text) { stats.refused++; socket.write('HTTP/1.1 ' + code + ' ' + text + '\r\nConnection: close\r\nContent-Length: 0\r\n\r\n'); socket.destroy(); };
    if (clients.size >= MAX_CLIENTS) return reject(503, 'Service Unavailable');
    const token = tokenOf(req);
    if (!token) return reject(401, 'Unauthorized');
    userOf(token).then(function (user) {
      if (!user) return reject(401, 'Unauthorized');
      wss.handleUpgrade(req, socket, head, function (ws) {
        const c = { ws: ws, user: user, token: token, topics: new Set(TOPICS), alive: true, since: new Date().toISOString(), ip: req.socket.remoteAddress };
        clients.add(c); stats.opened++;
        ws.on('pong', function () { c.alive = true; });
        ws.on('message', function (raw) { c.alive = true; onMessage(c, raw); });
        ws.on('close', function () { clients.delete(c); });
        ws.on('error', function () { clients.delete(c); });
        send(c, 'hello', { user: user.username, topics: TOPICS, protocol: 1 });
      });
    }, function () { reject(500, 'Internal Server Error'); });
  });
}

function status() {
  return { clients: clients.size, max_clients: MAX_CLIENTS, opened: stats.opened, refused: stats.refused, messages_out: stats.messages_out, topics: TOPICS,
    sessions: Array.from(clients).map(function (c) { return { user: c.user.username, since: c.since, topics: Array.from(c.topics) }; }) };
}

module.exports = { attach: attach, status: status, TOPICS: TOPICS };
