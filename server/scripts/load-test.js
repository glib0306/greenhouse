'use strict';
/**
 * Load test against a running API (npm run backend), read-only: it changes no data.
 * Usage: node server/scripts/load-test.js [--users=25] [--seconds=30]
 *
 * Each virtual user signs in once and then requests, back to back with no think time, a weighted mix of
 * dashboards (the SRS 8.1 target is under 2 s) and ordinary queries (target under 500 ms), including a 30-day
 * sensor history. Reported per endpoint: requests, errors, median / 95th / 99th percentile latency; overall:
 * throughput. The run passes when there are no errors and every endpoint's 95th percentile is within its target.
 * The users share the API with the control engine, which keeps polling devices meanwhile.
 */
const http = require('http');
const config = require('../src/config');
const arg = function (k, d) { const a = process.argv.filter(function (x) { return x.indexOf('--' + k + '=') === 0; })[0]; return a ? Number(a.split('=')[1]) : d; };
const USERS = Math.max(1, Math.min(500, arg('users', 25)));
const SECONDS = Math.max(5, Math.min(3600, arg('seconds', 30)));
const PW = process.env.GHN_TEST_PASSWORD || 'Admin@2025';
const agent = new http.Agent({ keepAlive: true, maxSockets: USERS });

function call(method, p, body, tok) {
  return new Promise(function (resolve) {
    const data = body ? Buffer.from(JSON.stringify(body)) : null; const t0 = process.hrtime();
    const req = http.request({ host: '127.0.0.1', port: config.port, agent: agent, method: method, path: '/api' + p, timeout: 30000, headers: Object.assign({ 'Content-Type': 'application/json' }, data ? { 'Content-Length': data.length } : {}, tok ? { Authorization: 'Bearer ' + tok } : {}) }, function (res) {
      const chunks = []; res.on('data', function (c) { chunks.push(c); });
      res.on('end', function () { const t = process.hrtime(t0); let j = null; try { j = JSON.parse(Buffer.concat(chunks).toString()); } catch (e) { /* not JSON */ } resolve({ status: res.statusCode, ms: t[0] * 1000 + t[1] / 1e6, body: j }); });
    });
    req.on('timeout', function () { req.destroy(new Error('timeout')); });
    req.on('error', function () { const t = process.hrtime(t0); resolve({ status: 0, ms: t[0] * 1000 + t[1] / 1e6 }); });
    if (data) req.write(data); req.end();
  });
}

(async function () {
  const login = await call('POST', '/auth/login', { username: 'admin', password: PW });
  if (login.status !== 200) { console.error('Sign-in failed (' + login.status + ')'); process.exit(2); }
  const tok = login.body.token;
  const gh = ((await call('GET', '/greenhouses?pageSize=1', null, tok)).body.rows || [])[0];
  // [path, weight, target ms]
  const MIX = [
    ['/dashboard', 3, 2000], ['/dashboard/executive', 1, 2000], ['/cps/live', 4, 500], ['/alarms', 3, 500],
    ['/greenhouses?pageSize=20', 2, 500], ['/batches?pageSize=20', 2, 500], ['/materials?pageSize=20', 2, 500],
    ['/devices?pageSize=20', 2, 500], ['/harvest/records?pageSize=20', 1, 500], ['/operation-tasks?pageSize=20', 1, 500],
    ['/greenhouses/' + gh.id + '/history?hours=24', 2, 500], ['/greenhouses/' + gh.id + '/history?hours=720', 1, 2000]
  ];
  const bag = []; MIX.forEach(function (m, i) { for (let k = 0; k < m[1]; k++) bag.push(i); });
  const stats = MIX.map(function () { return { ms: [], errors: 0 }; });
  console.log('Load test: ' + USERS + ' users, ' + SECONDS + ' s, ' + MIX.length + ' endpoints (read-only)');
  const end = Date.now() + SECONDS * 1000; let total = 0;
  async function user(u) {
    let i = u;
    while (Date.now() < end) {
      const k = bag[(i++ * 7 + u) % bag.length];
      const r = await call('GET', MIX[k][0], null, tok);
      stats[k].ms.push(r.ms); if (r.status !== 200) stats[k].errors++; total++;
    }
  }
  const t0 = Date.now();
  await Promise.all(Array.from({ length: USERS }, function (_, u) { return user(u); }));
  const secs = (Date.now() - t0) / 1000;
  const pct = function (a, p) { if (!a.length) return null; const s = a.slice().sort(function (x, y) { return x - y; }); return s[Math.min(s.length - 1, Math.floor(p / 100 * s.length))]; };
  let ok = true;
  console.log('\n' + 'endpoint'.padEnd(44) + 'req'.padStart(6) + 'err'.padStart(5) + 'p50'.padStart(8) + 'p95'.padStart(8) + 'p99'.padStart(8) + 'target'.padStart(8));
  MIX.forEach(function (m, i) {
    const s = stats[i]; const p95 = pct(s.ms, 95); const pass = s.errors === 0 && p95 !== null && p95 <= m[2];
    if (!pass) ok = false;
    console.log((pass ? '  ' : '! ') + m[0].slice(0, 41).padEnd(42) + String(s.ms.length).padStart(6) + String(s.errors).padStart(5) + (Math.round(pct(s.ms, 50)) + '').padStart(8) + (Math.round(p95) + '').padStart(8) + (Math.round(pct(s.ms, 99)) + '').padStart(8) + (m[2] + '').padStart(8));
  });
  console.log('\n' + total + ' requests in ' + secs.toFixed(1) + ' s = ' + (total / secs).toFixed(1) + ' req/s; ' + (ok ? 'PASS' : 'FAIL') + ' (no errors and p95 within target, ms)');
  process.exit(ok ? 0 : 1);
})().catch(function (e) { console.error(e); process.exit(2); });
