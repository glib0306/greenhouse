'use strict';
const assert = require('assert');
const { test } = require('../harness');
const m = require('../../src/lib/meterAccounting');

const T0 = new Date(2026, 11, 16, 10, 0, 0).getTime();
const MIN = 60000;
const meter = function (id, gh, endUse) { return { id: id, greenhouse_id: gh, register_map: endUse ? JSON.stringify({ end_use: endUse }) : null }; };
const pending = function () { const o = {}; Object.keys(m._state.pending).forEach(function (k) { o[k] = Math.round(m._state.pending[k] * 1000) / 1000; }); return o; };

test('meters: a cumulative counter books its increase; a reset books nothing', function () {
  m._reset();
  const d = meter(1, 7, 'heating');
  m.onReadings(d, [{ metric: 'energy_kwh', value: 1000 }], T0);
  m.onReadings(d, [{ metric: 'energy_kwh', value: 1002.5 }], T0 + MIN);
  m.onReadings(d, [{ metric: 'energy_kwh', value: 3 }], T0 + 2 * MIN); // meter replaced
  m.onReadings(d, [{ metric: 'energy_kwh', value: 4 }], T0 + 3 * MIN);
  assert.deepStrictEqual(pending(), { '7|2026-12-16 10:00:00|heating': 3.5 });
});
test('meters: power is integrated (trapezoid) unless the meter has a counter; gaps over 10 min are not bridged', function () {
  m._reset();
  const d = meter(2, 8, null);
  m.onReadings(d, [{ metric: 'power', value: 10 }], T0);
  m.onReadings(d, [{ metric: 'power', value: 20 }], T0 + 6 * MIN);   // 15 kW x 0.1 h = 1.5 kWh
  m.onReadings(d, [{ metric: 'power', value: 20 }], T0 + 26 * MIN);  // 20 min gap: skipped
  assert.deepStrictEqual(pending(), { '8|2026-12-16 10:00:00|base': 1.5 });
  const c = meter(3, 8, 'lighting');
  m.onReadings(c, [{ metric: 'energy_kwh', value: 50 }, { metric: 'power', value: 30 }], T0);
  m.onReadings(c, [{ metric: 'energy_kwh', value: 51 }, { metric: 'power', value: 30 }], T0 + 6 * MIN); // counter wins: 1 kWh, not 3
  assert.strictEqual(pending()['8|2026-12-16 10:00:00|lighting'], 1);
  assert.deepStrictEqual(m.loadNow(T0 + 6 * MIN), { 8: 50 });
  assert.deepStrictEqual(m.loadNow(T0 + 30 * MIN), {});
});
test('meters: unknown end use counts as base; PV and flush write measured rows, skipping simulated greenhouses', async function () {
  m._reset();
  assert.strictEqual(m.endUseOf(meter(4, 1, 'sauna')), 'base');
  const inv = meter(5, 9, null);
  m.onReadings(inv, [{ metric: 'pv_power', value: 40 }], T0);
  m.onReadings(inv, [{ metric: 'pv_power', value: 60 }], T0 + 6 * MIN); // 5 kWh
  m.onReadings(meter(6, 9, 'pumping'), [{ metric: 'energy_kwh', value: 10 }], T0);
  m.onReadings(meter(6, 9, 'pumping'), [{ metric: 'energy_kwh', value: 12 }], T0 + MIN);
  m.onReadings(meter(7, 1, 'heating'), [{ metric: 'energy_kwh', value: 10 }], T0);
  m.onReadings(meter(7, 1, 'heating'), [{ metric: 'energy_kwh', value: 15 }], T0 + MIN);
  const sql = [];
  await m.flush(function (q, p) { sql.push([q.split(' ')[2], p]); return Promise.resolve([]); }, function (gid) { return gid === 1; }, function (gid) { return gid === 9 ? 3 : null; });
  assert.deepStrictEqual(sql.filter(function (x) { return x[0] === 'energy_use_hourly'; }).map(function (x) { return x[1]; }), [[9, '2026-12-16 10:00:00', 'pumping', 2]]);
  assert.strictEqual(sql.filter(function (x) { return x[0] === 'resource_usage'; }).length, 1);
  assert.deepStrictEqual(sql.filter(function (x) { return x[0] === 'energy_site_hourly'; }).map(function (x) { return x[1]; }), [[3, '2026-12-16 10:00:00', 5]]);
  assert.deepStrictEqual(m._state.pending, {});
});
test('meters: a drain meter books litres per greenhouse and day (counter or flow)', async function () {
  m._reset();
  m.onReadings(meter(8, 4), [{ metric: 'drain_volume', value: 100 }], T0);
  m.onReadings(meter(8, 4), [{ metric: 'drain_volume', value: 130 }], T0 + MIN);
  m.onReadings(meter(9, 4), [{ metric: 'drain_flow', value: 2 }], T0);
  m.onReadings(meter(9, 4), [{ metric: 'drain_flow', value: 4 }], T0 + 5 * MIN); // 3 L/min x 5 min = 15 L
  const sql = [];
  await m.flush(function (q, p) { sql.push(p); return Promise.resolve([]); }, function () { return false; }, function () { return null; });
  assert.deepStrictEqual(sql, [[4, '2026-12-16', 45]]);
});
