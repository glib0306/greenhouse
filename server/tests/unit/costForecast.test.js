'use strict';
const assert = require('assert');
const { test } = require('../harness');
const cf = require('../../src/lib/costForecast');

test('cost forecast: reference rates per crop, fallback to all crops, leave-one-out error', function () {
  const done = [
    { crop_id: 1, days: 100, area: 100, total: 1000, rate: 0.1, kg_m2: 10 }, { crop_id: 1, days: 100, area: 100, total: 1200, rate: 0.12, kg_m2: 12 },
    { crop_id: 1, days: 100, area: 100, total: 1100, rate: 0.11, kg_m2: null }, { crop_id: 2, days: 50, area: 200, total: 2000, rate: 0.2, kg_m2: 5 }];
  const refs = cf.references(done);
  assert.ok(Math.abs(refs[1].rate - 0.11) < 1e-12 && refs[1].n === 3 && Math.abs(refs[1].kg_m2 - 11) < 1e-12);
  const r1 = cf.refFor(refs, 1), r2 = cf.refFor(refs, 2);
  assert.strictEqual(r1.basis, 'crop'); assert.strictEqual(r2.basis, 'all crops'); // crop 2 has fewer than 3 batches
  assert.ok(Math.abs(r2.rate - (0.1 + 0.12 + 0.11 + 0.2) / 4) < 1e-12);
  const bt = cf.backtest(done);
  assert.strictEqual(bt.batches, 4);
  assert.ok(bt.mape_pct > 0 && bt.mape_pct < 100, JSON.stringify(bt));
  assert.strictEqual(cf.backtest([]), null);
});
