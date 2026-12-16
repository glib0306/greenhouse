'use strict';
const assert = require('assert');
const { test } = require('../harness');
const c = require('../../src/cps/modbusCodec');

test('int16 with scale: 0xFFF6 x 0.1 = -1.0', function () { assert.strictEqual(c.decode({ type: 'int16', scale: 0.1 }, [0xFFF6]).value, -1); });
test('legacy signed flag means int16', function () { assert.strictEqual(c.decode({ signed: true }, [0xFFFF]).value, -1); });
test('uint16 is the default type', function () { assert.strictEqual(c.decode({}, [0xFFFF]).value, 65535); });
test('float32, high word first: 0x41C80000 = 25', function () { assert.strictEqual(c.decode({ type: 'float32' }, [0x41C8, 0x0000]).value, 25); });
test('uint32 low word first', function () { assert.strictEqual(c.decode({ type: 'uint32', word_order: 'LE' }, [1, 2]).value, 2 * 65536 + 1); });
test('32-bit types span two registers', function () { assert.strictEqual(c.wordCount({ type: 'float32' }), 2); assert.strictEqual(c.wordCount({ type: 'int16' }), 1); });
test('offset is added after scaling', function () { assert.strictEqual(c.decode({ scale: 0.5, offset: -10 }, [40]).value, 10); });
test('coil write: on / open / set > 0 switch on', function () {
  const m = { write: { type: 'coil', address: 3 } };
  assert.deepStrictEqual(c.encodeWrite(m, 'on'), { kind: 'coil', address: 3, on: true });
  assert.strictEqual(c.encodeWrite(m, 'open').on, true);
  assert.strictEqual(c.encodeWrite(m, 'off').on, false);
  assert.strictEqual(c.encodeWrite(m, 'set', '0').on, false);
});
test('register write divides by scale (engineering = raw x scale)', function () {
  assert.deepStrictEqual(c.encodeWrite({ write: { type: 'register', address: 5, scale: 0.1 } }, 'set', '2.5'), { kind: 'register', address: 5, value: 25 });
});
test('register value outside 0..65535 is refused', function () {
  assert.throws(function () { c.encodeWrite({ write: { type: 'register', address: 1 } }, 'set', '70000'); }, /out of range/);
});
test('write without a configured address is refused', function () { assert.throws(function () { c.encodeWrite({}, 'on'); }, /not configured/); });
test('validate rejects a negative register', function () { assert.throws(function () { c.validate({ read: [{ metric: 't', register: -1 }] }, 'modbus_tcp'); }, /register/); });
