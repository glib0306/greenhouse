'use strict';
const assert = require('assert');
const { test } = require('../harness');
const cf = require('../../src/lib/climateForecast');

test('climate forecast: learns the daily profile, carries a decaying anomaly, beats persistence', function () {
  const series = {}; const origin = new Date(2026, 10, 30, 0, 0, 0).getTime();
  const daily = function (t) { return 22 + 4 * Math.sin((new Date(t).getHours() - 8) / 24 * 2 * Math.PI); };
  for (let h = 24 * 22; h >= 1; h--) { const t = origin - h * 3600000; series[cf.hourKey(new Date(t))] = daily(t); }
  // the last observed hour runs 3 degrees warm
  const lastKey = cf.hourKey(new Date(origin - 3600000)); series[lastKey] += 3;
  const f = cf.forecastFrom(series, origin, 24);
  // the warm hour is also one of the 14 days in its profile hour: anomaly = 3 - 3/14
  assert.ok(Math.abs(f.anomaly - (3 - 3 / 14)) < 1e-9, f.anomaly);
  assert.ok(Math.abs(f.points[0].value - (daily(origin) + f.anomaly * Math.exp(-1 / 6))) < 1e-6);
  assert.ok(Math.abs(f.points[23].value - (daily(origin + 23 * 3600000) + 3 / 14)) < 0.06); // anomaly has decayed (hour 23 profile holds the warm day)
  series[lastKey] -= 3;
  const bt = cf.backtest(series, origin);
  assert.ok(bt && bt.days === 7 && bt.mae < 0.01 && bt.mae_persistence > 1, JSON.stringify(bt));
  // no data -> null
  assert.strictEqual(cf.forecastFrom({}, origin, 24), null);
});

test('image history: least-squares slope for the canopy trend', function () {
  const ih = require('../../src/lib/imageHistory');
  assert.strictEqual(ih.slope([{ x: 0, y: 1 }, { x: 1, y: 3 }]), null); // fewer than 3 points
  assert.ok(Math.abs(ih.slope([{ x: 0, y: 10 }, { x: 7, y: 17 }, { x: 14, y: 24 }]) - 1) < 1e-12);
  assert.strictEqual(ih.slope([{ x: 2, y: 1 }, { x: 2, y: 3 }, { x: 2, y: 5 }]), null); // no spread in x
});
