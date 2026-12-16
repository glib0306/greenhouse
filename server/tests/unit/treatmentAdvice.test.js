'use strict';
const assert = require('assert');
const { test } = require('../harness');
const ta = require('../../src/lib/treatmentAdvice');

test('treatment advice: product quantity for an area from the label dose', function () {
  // 1 g/L at 50 L per 100 m2 over 500 m2 = 250 L of spray, 250 g = 0.25 kg in a kg-stocked material
  assert.deepStrictEqual(ta.quantityFor({ dose: 1, dose_unit: 'g/L', water_l_per_100m2: 50 }, 500, 'kg'), { qty: 0.25, unit: 'kg', water_l: 250 });
  assert.deepStrictEqual(ta.quantityFor({ dose: 1.5, dose_unit: 'ml/L', water_l_per_100m2: 100 }, 200, 'mL'), { qty: 300, unit: 'mL', water_l: 200 });
  assert.deepStrictEqual(ta.quantityFor({ dose: 2, dose_unit: 'L/ha', water_l_per_100m2: null }, 5000, 'L'), { qty: 1, unit: 'L', water_l: null });
  assert.deepStrictEqual(ta.quantityFor({ dose: 0.04, dose_unit: 'units/m2' }, 1010, null), { qty: 41, unit: 'units', water_l: null });
  assert.strictEqual(ta.quantityFor({ dose: 1, dose_unit: 'g/L', water_l_per_100m2: null }, 500, 'kg'), null); // no spray volume
  assert.strictEqual(ta.quantityFor({ dose: null, dose_unit: null }, 500, 'kg'), null);
  assert.strictEqual(ta.quantityFor({ dose: 1, dose_unit: 'other' }, 500, 'kg'), null);
});
