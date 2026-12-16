'use strict';
const assert = require('assert');
const { test } = require('../harness');
const { Router } = require('../../src/lib/http');
const metrics = require('../../src/lib/metrics');
const sh = require('../../src/lib/sensorHealth');

test('router: params, prefix and route pattern kept for docs and metrics', function () {
  const a = new Router(), b = new Router();
  b.get('/greenhouses/:id/zones', function () {});
  a.use('/api', b);
  const m = a.match('GET', '/api/greenhouses/7/zones');
  assert.deepStrictEqual(m.params, { id: '7' });
  assert.strictEqual(m.route.pattern, '/api/greenhouses/:id/zones');
  assert.strictEqual(a.match('POST', '/api/greenhouses/7/zones'), 'method');
  assert.strictEqual(a.match('GET', '/api/nothing'), null);
});
test('requirePerm tags its handler with the permission', function () {
  const { requirePerm } = require('../../src/lib/auth');
  assert.strictEqual(requirePerm('reports:write').perm, 'reports:write');
});
test('metrics: nearest-rank percentiles', function () {
  const s = []; for (let i = 1; i <= 100; i++) s.push(i);
  assert.strictEqual(metrics.pct(s, 50), 50); assert.strictEqual(metrics.pct(s, 95), 95); assert.strictEqual(metrics.pct([], 50), null);
});
test('metrics: per-route counts, errors and slow calls', function () {
  metrics.reset();
  for (let i = 0; i < 20; i++) metrics.record('GET', '/api/x', 200, i + 1);
  metrics.record('GET', '/api/x', 500, 1500);
  const s = metrics.snapshot();
  const r = s.routes.find(function (x) { return x.path === '/api/x'; });
  assert.strictEqual(r.count, 21); assert.strictEqual(r.errors, 1); assert.strictEqual(r.slow, 1); assert.strictEqual(r.max_ms, 1500);
  assert.strictEqual(s.totals.requests, 21); assert.strictEqual(s.per_minute.length, 60);
  metrics.reset();
});

function feed(id, gid, metric, fn, n, stepMs) {
  const t0 = Date.now() - n * stepMs;
  for (let i = 0; i < n; i++) sh.observe({ id: id, greenhouse_id: gid, code: 'T-' + id }, metric, fn(i), '°C', t0 + i * stepMs);
}
test('sensor health: a frozen value is stuck', function () {
  sh._series.clear();
  feed(1, 1, 'temperature', function () { return 21.4; }, 150, 5000);
  const f = sh.evaluate().filter(function (x) { return x.device_id === 1; });
  assert.ok(f.some(function (x) { return x.type === 'stuck'; }), JSON.stringify(f));
});
test('sensor health: a normal series is ok, an isolated jump is a spike', function () {
  sh._series.clear();
  feed(2, 1, 'temperature', function (i) { return 20 + Math.sin(i / 10) * 0.3; }, 150, 5000);
  feed(3, 2, 'temperature', function (i) { return 20 + Math.sin(i / 10) * 0.3 + (i === 100 ? 15 : 0); }, 150, 5000);
  const f = sh.evaluate();
  assert.ok(!f.some(function (x) { return x.device_id === 2; }), JSON.stringify(f));
  assert.ok(f.some(function (x) { return x.device_id === 3 && x.type === 'spike'; }), JSON.stringify(f));
});
test('sensor health: large random error is noise (not also spike)', function () {
  sh._series.clear();
  let k = 0; const rnd = function () { k = (k * 9301 + 49297) % 233280; return k / 233280; };
  feed(4, 1, 'temperature', function () { return 20 + (rnd() - 0.5) * 6; }, 150, 5000);
  const f = sh.evaluate().filter(function (x) { return x.device_id === 4; });
  assert.deepStrictEqual(f.map(function (x) { return x.type; }), ['noise']);
});
test('sensor health: two sensors of one greenhouse that disagree are flagged as peers', function () {
  sh._series.clear();
  feed(5, 9, 'temperature', function (i) { return 20 + Math.sin(i / 10) * 0.3; }, 150, 5000);
  feed(6, 9, 'temperature', function (i) { return 24 + Math.sin(i / 10) * 0.3; }, 150, 5000);
  feed(7, 8, 'temperature', function (i) { return 24 + Math.sin(i / 10) * 0.3; }, 150, 5000); // another greenhouse: not a peer
  const f = sh.evaluate().filter(function (x) { return x.type === 'peer'; });
  assert.deepStrictEqual(f.map(function (x) { return x.device_id; }).sort(), [5, 6]);
  assert.ok(/differs from T-6 by -4/.test(f.find(function (x) { return x.device_id === 5; }).message_en));
});
test('sensor health: too few readings is learning, not ok', function () {
  sh._series.clear();
  feed(8, 1, 'temperature', function () { return 20; }, 5, 5000);
  sh.evaluate();
  assert.strictEqual(sh.report().series[0].status, 'learning');
  sh._series.clear();
});
test('sensor health: metrics without rules (light, power) are not tracked', function () {
  sh._series.clear();
  feed(9, 1, 'light', function () { return 0; }, 150, 5000);
  assert.strictEqual(sh._series.size, 0);
});
