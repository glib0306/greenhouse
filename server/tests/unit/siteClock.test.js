'use strict';
const assert = require('assert');
const { test } = require('../harness');
const sc = require('../../src/lib/siteClock');

test('site clock: IANA names accepted, others refused', function () {
  assert.ok(sc.valid('Asia/Shanghai')); assert.ok(sc.valid('UTC')); assert.ok(sc.valid('America/New_York'));
  assert.ok(!sc.valid('UTC+8')); assert.ok(!sc.valid('Mars/Base')); assert.ok(!sc.valid('')); assert.ok(!sc.valid(null));
});
test('site clock: offsets of zones with and without daylight saving', function () {
  const winter = new Date(Date.UTC(2026, 0, 15, 12, 0, 0)), summer = new Date(Date.UTC(2026, 6, 15, 12, 0, 0));
  assert.strictEqual(sc.offsetMin('Asia/Shanghai', winter), 480); assert.strictEqual(sc.offsetMin('Asia/Shanghai', summer), 480);
  assert.strictEqual(sc.offsetMin('Europe/Berlin', winter), 60); assert.strictEqual(sc.offsetMin('Europe/Berlin', summer), 120);
  assert.strictEqual(sc.offsetMin('Asia/Kolkata', winter), 330);
});
test('site clock: wall() local getters show the site time, across the date line', function () {
  const t = new Date(Date.UTC(2026, 11, 15, 20, 30, 15)); // 04:30:15 on 16 Dec in Shanghai
  const w = sc.wall('Asia/Shanghai', t);
  assert.strictEqual(sc.ymd(w) + ' ' + sc.hms(w), '2026-12-16 04:30:15');
  const u = sc.wall('UTC', t);
  assert.strictEqual(sc.ymd(u) + ' ' + sc.hms(u), '2026-12-15 20:30:15');
  assert.strictEqual(sc.wall('Not/AZone', t), t); // unknown zone: unchanged
});
test('site clock: control follows the site only in site mode and only for a known zone', function () {
  const st = sc._state; const keep = { mode: st.mode, zones: st.zones };
  try {
    const t = new Date(Date.UTC(2026, 11, 15, 20, 30, 0));
    st.zones = { 1: 'Asia/Shanghai' }; st.mode = 'server';
    assert.strictEqual(sc.at(1, t), t);
    st.mode = 'site';
    assert.strictEqual(sc.today(1, t), '2026-12-16'); assert.strictEqual(sc.at(1, t).getHours(), 4);
    assert.strictEqual(sc.at(2, t), t); // greenhouse without a site zone: server clock
    const d = sc.describe([{ id: 1, code: 'GH-01', site_code: 'S1', timezone: 'Asia/Shanghai' }, { id: 2, code: 'GH-02', timezone: 'bad' }], t);
    assert.strictEqual(d.greenhouses[0].control_clock, 'site'); assert.strictEqual(d.greenhouses[0].site_time, '2026-12-16 04:30:00');
    assert.strictEqual(d.greenhouses[1].control_clock, 'server'); assert.strictEqual(d.greenhouses[1].timezone, null);
  } finally { st.mode = keep.mode; st.zones = keep.zones; }
});
