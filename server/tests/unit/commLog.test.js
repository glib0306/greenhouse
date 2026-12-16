'use strict';
const assert = require('assert');
const { test } = require('../harness');
const cl = require('../../src/lib/commLog');

test('comm log history: failures folded per minute, one recovery row, hourly counters', function () {
  cl._test.enable(); cl._test.take();
  const id = 990001;
  cl.record(id, { dir: 'read', ok: true, ms: 10 });
  for (let i = 0; i < 5; i++) cl.record(id, { dir: 'read', ok: false, ms: 2000, error: 'timeout' });
  cl.record(id, { dir: 'read', ok: true, ms: 12, detail: 'temperature=21' });
  cl.record(id, { dir: 'read', ok: true, ms: 14 });
  const t = cl._test.take();
  const ev = t.events.filter(function (e) { return e[0] === id; });
  assert.strictEqual(ev.length, 2, JSON.stringify(ev));
  assert.strictEqual(ev[0][2], 'error'); assert.strictEqual(ev[0][6], 1); assert.strictEqual(ev[0][8], 'timeout');
  assert.strictEqual(ev[1][2], 'recovered'); assert.strictEqual(ev[1][6], 5); assert.ok(/after 5 failures/.test(ev[1][7]));
  const h = Object.keys(t.hourly).filter(function (k) { return k.indexOf(id + '|') === 0; }).map(function (k) { return t.hourly[k]; });
  const ok = h.reduce(function (s, x) { return s + x.ok; }, 0), fail = h.reduce(function (s, x) { return s + x.fail; }, 0);
  assert.strictEqual(ok, 3); assert.strictEqual(fail, 5);
  // a new outage after the recovery stores a new failure row at once
  cl.record(id, { dir: 'write', ok: false, error: 'refused' });
  const t2 = cl._test.take();
  assert.strictEqual(t2.events.filter(function (e) { return e[0] === id && e[2] === 'error'; }).length, 1);
});
