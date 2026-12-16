'use strict';
const assert = require('assert');
const { test } = require('../harness');
const cs = require('../../src/lib/cropSchedule');

test('cultivation schedules: occurrences from the first day, every n days, up to the last day or the cycle', function () {
  assert.deepStrictEqual(cs.occurrences({ first_day: 14, every_days: 7, last_day: 35 }, 400), [14, 21, 28, 35]);
  assert.deepStrictEqual(cs.occurrences({ first_day: 14, every_days: 7, last_day: null }, 30), [14, 21, 28]);
  assert.deepStrictEqual(cs.occurrences({ first_day: 5, every_days: null, last_day: null }, 30), [5]);
  assert.deepStrictEqual(cs.occurrences({ first_day: 40, every_days: 7, last_day: null }, 30), []);
});
