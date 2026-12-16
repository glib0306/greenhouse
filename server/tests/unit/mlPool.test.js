'use strict';
const assert = require('assert');
const { test } = require('../harness');
const pool = require('../../src/lib/mlPool');
const ml = require('../../src/lib/ml');

test('ml pool: worker-thread fits equal the same fits on the main thread; errors are returned', async function () {
  const X = [], y = [];
  for (let i = 0; i < 60; i++) { const a = (i % 10) / 10, b = Math.floor(i / 10) / 6; X.push([a, b]); y.push(2 * a - b + (i % 3) * 0.01); }
  const [r, g, l] = await Promise.all([pool.run('ridgeFit', X, y, 1), pool.run('gbtFit', X, y, { rounds: 30, lr: 0.1, depth: 2, minLeaf: 3, subsample: 1 }),
    pool.run('logisticFit', X, y.map(function (v) { return v > 0.5 ? 1 : 0; }), 2)]);
  assert.deepStrictEqual(r, ml.ridgeFit(X, y, 1));
  assert.deepStrictEqual(g, ml.gbtFit(X, y, { rounds: 30, lr: 0.1, depth: 2, minLeaf: 3, subsample: 1 }));
  assert.ok(Math.abs(ml.predict(l, [0.9, 0]) - ml.predict(ml.logisticFit(X, y.map(function (v) { return v > 0.5 ? 1 : 0; }), 2), [0.9, 0])) < 1e-12);
  await assert.rejects(pool.run('nope'), /unknown ml function|not a function/);
  const info = pool.info();
  assert.ok(info.jobs >= 4 && info.failed >= 1);
});
