'use strict';
/**
 * Service supervisor for a headless server (SRS 8.2: automatic service recovery). Runs the API and keeps it running:
 *   - restarts it when it exits unexpectedly, waiting 2, 4, 8 ... up to 60 s between attempts
 *     (the wait resets after 10 minutes of stable running);
 *   - restarts it when it hangs: /api/health is checked every 30 s and three failed checks in a row
 *     (after a 90 s start-up grace) stop the process and start it again;
 *   - writes every start, exit and restart to <data>/logs/supervisor.log and its state to
 *     <data>/supervisor.json (shown in Settings > Platform > Performance).
 * Field controllers keep running on their own while the API restarts.
 *   npm run serve           (or: node server/tools/supervise.js)
 * Stop with Ctrl+C or SIGTERM; the API gets a clean shutdown.
 */
const fs = require('fs');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const ROOT = path.join(__dirname, '..', '..');
try { require(path.join(ROOT, 'node_modules', 'dotenv')).config({ path: path.join(ROOT, '.env') }); } catch (e) { /* optional */ }

const DATA = path.resolve(process.env.GHN_DATA_DIR || path.join(ROOT, 'data'));
const LOG_DIR = path.join(DATA, 'logs');
fs.mkdirSync(LOG_DIR, { recursive: true });
const SUP_LOG = path.join(LOG_DIR, 'supervisor.log');
const API_LOG = path.join(LOG_DIR, 'api.log');
const STATE = path.join(DATA, 'supervisor.json');
const PORT = Number(process.env.GHN_API_PORT || 4000);
const CHECK_MS = Number(process.env.GHN_SUPERVISE_CHECK_MS || 30000);
const GRACE_MS = Number(process.env.GHN_SUPERVISE_GRACE_MS || 90000);
const MAX_FAILS = 3;
const SCRIPT = process.env.GHN_SUPERVISE_SCRIPT || path.join(ROOT, 'server', 'src', 'server.js'); // tests start a stand-in
const TIMEOUT_MS = Number(process.env.GHN_SUPERVISE_TIMEOUT_MS || 10000);
const MIN_WAIT = Number(process.env.GHN_SUPERVISE_MIN_WAIT_MS || 2000);

const state = { supervisor_pid: process.pid, started_at: new Date().toISOString(), api_pid: null, api_started_at: null, restarts: 0, last_exit: null, last_restart_reason: null, history: [] };
let inFlight = false;
let child = null, stopping = false, backoff = MIN_WAIT, fails = 0, checkTimer = null, stableTimer = null;

function log(msg) {
  const line = new Date().toISOString() + ' ' + msg;
  console.log('[supervise] ' + msg);
  try { fs.appendFileSync(SUP_LOG, line + '\n'); } catch (e) { /* disk full: keep running */ }
}
function save() { try { fs.writeFileSync(STATE, JSON.stringify(state, null, 2)); } catch (e) { /* ignore */ } }

function start() {
  const out = fs.createWriteStream(API_LOG, { flags: 'a' });
  out.write('\n==== ' + new Date().toISOString() + ' API start (supervised) ====\n');
  const tail = [];
  child = spawn(process.execPath, [SCRIPT], { cwd: ROOT, env: Object.assign({}, process.env, { GHN_SUPERVISED: '1' }), windowsHide: true });
  const keep = function (d) { out.write(d); process.stdout.write(d); String(d).split(/\r?\n/).forEach(function (l) { if (l.trim()) { tail.push(l); if (tail.length > 20) tail.shift(); } }); };
  child.stdout.on('data', keep); child.stderr.on('data', keep);
  state.api_pid = child.pid; state.api_started_at = new Date().toISOString(); save();
  log('API started, pid ' + child.pid);
  fails = 0;
  clearTimeout(stableTimer); stableTimer = setTimeout(function () { backoff = MIN_WAIT; }, 10 * 60000);
  const me = child;
  child.on('exit', function (code, signal) {
    out.end();
    if (me !== child) return;
    child = null;
    state.last_exit = { at: new Date().toISOString(), code: code, signal: signal, tail: tail.slice(-8) }; save();
    if (stopping) { log('API stopped (code ' + code + ')'); return; }
    log('API exited unexpectedly (code ' + code + (signal ? ', signal ' + signal : '') + '); restarting in ' + backoff / 1000 + ' s');
    restartLater(code === 0 ? 'exit_0' : 'crash');
  });
}

function restartLater(reason) {
  const wait = backoff; backoff = Math.min(60000, backoff * 2);
  state.last_restart_reason = reason;
  state.history.push({ at: new Date().toISOString(), reason: reason, wait_s: wait / 1000 }); if (state.history.length > 50) state.history.shift();
  save();
  setTimeout(function () { if (!stopping) { state.restarts++; start(); } }, wait);
}

function stopChild(cb) {
  if (!child) return cb && cb();
  const c = child; let done = false;
  const finish = function () { if (!done) { done = true; if (cb) cb(); } };
  c.once('exit', finish);
  try { c.kill('SIGTERM'); } catch (e) { /* gone */ }
  setTimeout(function () { try { c.kill('SIGKILL'); } catch (e) { /* gone */ } finish(); }, 10000);
}

/** Health check: a hung API (no answer within 10 s) is restarted after three failures in a row. */
function check() {
  if (!child || stopping) return;
  if (inFlight || Date.now() - new Date(state.api_started_at).getTime() < GRACE_MS) return;
  inFlight = true;
  const req = http.get({ host: '127.0.0.1', port: PORT, path: '/api/health', timeout: TIMEOUT_MS }, function (res) {
    let body = ''; res.on('data', function (d) { body += d; });
    res.on('end', function () {
      let ok = res.statusCode === 200; try { ok = ok && JSON.parse(body).status === 'ok'; } catch (e) { ok = false; }
      onResult(ok, ok ? null : 'HTTP ' + res.statusCode + ' ' + body.slice(0, 80));
    });
  });
  req.on('timeout', function () { req.destroy(new Error('timeout')); });
  req.on('error', function (e) { onResult(false, e.message); });
}
function onResult(ok, why) {
  inFlight = false;
  if (ok) { if (fails) log('health check ok again'); fails = 0; return; }
  fails++;
  log('health check failed (' + fails + '/' + MAX_FAILS + '): ' + why);
  if (fails >= MAX_FAILS && child) {
    log('API not healthy; restarting it');
    const c = child; child = null; // the exit handler of the old process must not schedule a second restart
    state.last_exit = { at: new Date().toISOString(), code: null, signal: 'health', tail: [] };
    try { c.kill('SIGTERM'); } catch (e) { /* gone */ }
    setTimeout(function () { try { c.kill('SIGKILL'); } catch (e) { /* gone */ } }, 10000);
    restartLater('unhealthy');
  }
}

function shutdown() {
  if (stopping) return; stopping = true;
  clearInterval(checkTimer); clearTimeout(stableTimer);
  log('stopping');
  stopChild(function () { state.api_pid = null; save(); process.exit(0); });
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

log('supervisor started, pid ' + process.pid + ', health check every ' + CHECK_MS / 1000 + ' s on port ' + PORT);
start();
checkTimer = setInterval(check, CHECK_MS);
