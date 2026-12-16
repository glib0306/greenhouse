'use strict';
const assert = require('assert');
const { test } = require('../harness');
const { duePeriod } = require('../../src/routes/reports');
const ds = require('../../src/lib/reportDatasets');

test('daily schedule: the day before', function () { assert.deepStrictEqual(duePeriod('daily', '2026-01-01'), { from: '2025-12-31', to: '2025-12-31' }); });
test('weekly schedule: last complete Monday-Sunday week', function () { assert.deepStrictEqual(duePeriod('weekly', '2026-12-15'), { from: '2026-12-07', to: '2026-12-13' }); });
test('weekly schedule on a Monday: the week that just ended', function () { assert.deepStrictEqual(duePeriod('weekly', '2026-12-14'), { from: '2026-12-07', to: '2026-12-13' }); });
test('monthly schedule: last complete month', function () { assert.deepStrictEqual(duePeriod('monthly', '2026-12-15'), { from: '2026-11-01', to: '2026-11-30' }); });
test('monthly schedule in January: December of last year', function () { assert.deepStrictEqual(duePeriod('monthly', '2027-01-05'), { from: '2026-12-01', to: '2026-12-31' }); });
test('report datasets: 13 whitelisted', function () { assert.strictEqual(Object.keys(ds.DATASETS).length, 13); });
test('custom report: unknown column refused', function () { assert.throws(function () { ds.normalise({ dataset: 'harvests', columns: ['nope'] }); }, /Unknown column/); });
test('custom report: unknown dataset refused', function () { assert.throws(function () { ds.normalise({ dataset: 'users', columns: ['x'] }); }); });
test('custom report: group with a total normalises', function () {
  const n = ds.normalise({ dataset: 'harvests', group_by: [{ col: 'crop' }], measures: [{ col: 'quantity_kg', agg: 'sum' }] });
  assert.deepStrictEqual(n.group_by, [{ col: 'crop', grain: null }]);
  assert.deepStrictEqual(n.measures, [{ col: 'quantity_kg', agg: 'sum' }]);
});
test('custom report: sum of a text column refused', function () { assert.throws(function () { ds.normalise({ dataset: 'harvests', group_by: [{ col: 'crop' }], measures: [{ col: 'crop', agg: 'sum' }] }); }); });
test('custom report: filter operator outside the whitelist refused', function () { assert.throws(function () { ds.normalise({ dataset: 'harvests', columns: ['crop'], filters: { conditions: [{ col: 'crop', op: 'regexp', value: 'x' }] } }); }); });
