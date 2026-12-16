'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const { spawn } = require('child_process');
const { test } = require('../harness');

/** A stand-in API: 1st start crashes after a second, 2nd start hangs (stops answering /api/health), 3rd stays healthy. */
const STANDIN = [
  "const fs = require('fs'), http = require('http');",
  "const f = process.env.RUNS_FILE; const run = (fs.existsSync(f) ? Number(fs.readFileSync(f, 'utf8')) : 0) + 1; fs.writeFileSync(f, String(run));",
  "let hung = false;",
  "const srv = http.createServer(function (req, res) { if (hung) return; res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ status: 'ok' })); });",
  "(function listen() { srv.once('error', function () { setTimeout(listen, 100); }); srv.listen(Number(process.env.GHN_API_PORT), '127.0.0.1'); })();",
  "if (run === 1) setTimeout(function () { process.exit(3); }, 1000);",
  "if (run === 2) setTimeout(function () { hung = true; }, 600);"
].join('\n');

function freePort() { return new Promise(function (res) { const s = net.createServer().listen(0, '127.0.0.1', function () { const p = s.address().port; s.close(function () { res(p); }); }); }); }
function until(fn, ms) { return new Promise(function (res, rej) { const t0 = Date.now(); (function poll() { let v; try { v = fn(); } catch (e) { v = null; } if (v) return res(v); if (Date.now() - t0 > ms) return rej(new Error('timed out')); setTimeout(poll, 100); })(); }); }

test('supervisor restarts the API after a crash and after a hang', async function () {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ghn-sup-'));
  const script = path.join(dir, 'standin.js'); fs.writeFileSync(script, STANDIN);
  const port = await freePort();
  const sup = spawn(process.execPath, [path.join(__dirname, '..', '..', 'tools', 'supervise.js')], { env: Object.assign({}, process.env, {
    GHN_SUPERVISE_SCRIPT: script, GHN_DATA_DIR: dir, GHN_API_PORT: String(port), RUNS_FILE: path.join(dir, 'runs'),
    GHN_SUPERVISE_CHECK_MS: '250', GHN_SUPERVISE_GRACE_MS: '300', GHN_SUPERVISE_MIN_WAIT_MS: '300', GHN_SUPERVISE_TIMEOUT_MS: '400' }), stdio: 'ignore', windowsHide: true });
  try {
    const st = await until(function () { const s = JSON.parse(fs.readFileSync(path.join(dir, 'supervisor.json'), 'utf8')); return s.restarts >= 2 && fs.existsSync(path.join(dir, 'runs')) && fs.readFileSync(path.join(dir, 'runs'), 'utf8') === '3' ? s : null; }, 20000);
    assert.deepStrictEqual(st.history.map(function (h) { return h.reason; }).slice(0, 2), ['crash', 'unhealthy']);
    assert.strictEqual(Number(fs.readFileSync(path.join(dir, 'runs'), 'utf8')), 3);
    const log = fs.readFileSync(path.join(dir, 'logs', 'supervisor.log'), 'utf8');
    assert.ok(/exited unexpectedly \(code 3\)/.test(log) && /health check failed \(3\/3\)/.test(log) && /not healthy; restarting/.test(log), log);
  } finally {
    sup.kill();
    await new Promise(function (r) { setTimeout(r, 400); });
    try { fs.rmdirSync(dir, { recursive: true }); } catch (e) { /* a stand-in may still hold a file on Windows */ }
  }
});
