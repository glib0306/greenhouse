'use strict';
const assert = require('assert');
const { test } = require('../harness');
const imp = require('../../src/routes/dataimport');

const b64 = function (s) { return Buffer.from(s, 'utf8').toString('base64'); };
const info = { fields: [{ name: 'code', type: 'string', required: true }, { name: 'name', type: 'string', required: true }, { name: 'category_id', type: 'int', required: true, lookup: 'category_code' }, { name: 'min_stock', type: 'number' }] };

test('CSV: header row and data rows, UTF-8 with BOM and Chinese text', function () {
  const p = imp.readFile({ file: b64('﻿code,name,min_stock\nM-1,番茄种子,5\nM-2,"Rock wool, 1 m",\n'), filename: 'm.csv' });
  assert.deepStrictEqual(p.headers, ['code', 'name', 'min_stock']);
  assert.strictEqual(p.rows.length, 2); assert.strictEqual(p.rows[0].name, '番茄种子'); assert.strictEqual(p.rows[1].name, 'Rock wool, 1 m');
});
test('XLSX: first sheet read', function () {
  const XLSX = require('xlsx');
  const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['code', 'name'], ['A', 'Alpha'], ['B', 'Beta']]), 'S');
  const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  const p = imp.readFile({ file: buf.toString('base64'), filename: 'x.xlsx' });
  assert.strictEqual(p.rows.length, 2); assert.strictEqual(p.rows[1].name, 'Beta');
});
test('empty file, header only and too-large files are refused', function () {
  assert.throws(function () { imp.readFile({ file: '', filename: 'a.csv' }); });
  assert.throws(function () { imp.readFile({ file: b64('code,name\n'), filename: 'a.csv' }); }, /at least one data row/);
  assert.throws(function () { imp.readFile({ file: Buffer.alloc(2 * 1024 * 1024, 65).toString('base64'), filename: 'a.csv' }); }, /1.5 MB/);
});
test('columns matched by name, case and spaces ignored; _code columns are lookups; unknown columns ignored', function () {
  const m = imp.mapColumns(['Code', 'Name', 'Category Code', 'Min Stock', 'Colour'], info);
  assert.deepStrictEqual(m.map['Category Code'], { field: 'category_id', via: 'code' });
  assert.deepStrictEqual(m.map['Min Stock'], { field: 'min_stock', via: 'value' });
  assert.deepStrictEqual(m.ignored, ['Colour']);
});
test('values converted by field type', function () {
  assert.strictEqual(imp.convert({ name: 'n', type: 'number' }, '1,250.5'), 1250.5);
  assert.strictEqual(imp.convert({ name: 'n', type: 'int' }, '7'), 7);
  assert.strictEqual(imp.convert({ name: 'b', type: 'bool' }, 'yes'), true);
  assert.strictEqual(imp.convert({ name: 'd', type: 'date' }, '2026-03-04'), '2026-03-04');
  assert.strictEqual(imp.convert({ name: 'd', type: 'date' }, 46085), '2026-03-04');
  assert.strictEqual(imp.convert({ name: 't', type: 'datetime' }, '2026-03-04 05:06'), '2026-03-04 05:06:00');
  assert.strictEqual(imp.convert({ name: 'x', type: 'string' }, ''), undefined);
  assert.throws(function () { imp.convert({ name: 'n', type: 'number' }, 'abc'); }, /number/);
  assert.throws(function () { imp.convert({ name: 'e', type: 'enum', values: ['a', 'b'] }, 'c'); }, /one of a, b/);
  assert.throws(function () { imp.convert({ name: 'd', type: 'date' }, '04/03/2026'); }, /YYYY-MM-DD/);
  assert.throws(function () { imp.convert({ name: 'd', type: 'date' }, '2026-02-30'); }, /YYYY-MM-DD/);
  assert.throws(function () { imp.convert({ name: 't', type: 'datetime' }, '2026-03-04 99:00'); }, /HH:MM/);
});
