'use strict';
const assert = require('assert');
const { test } = require('../harness');
const rf = require('../../src/lib/recordFile');

function throws(fn, re) { assert.throws(fn, function (e) { return e.status === 400 && re.test(e.message); }); }

test('record files: JSON arrays and wrapped arrays become a header row and rows', function () {
  const a = rf.parseJson('﻿[{"code":"MT-1","name":"Peat","min_stock":5},{"code":"MT-2","unit":"kg","active":true}]');
  assert.deepStrictEqual(a.headers, ['code', 'name', 'min_stock', 'unit', 'active']);
  assert.deepStrictEqual(a.rows[1], { code: 'MT-2', name: '', min_stock: '', unit: 'kg', active: true });
  const b = rf.parseJson('{"exported":"2026-12-16","materials":[{"code":"A","note":null}]}');
  assert.deepStrictEqual(b.rows, [{ code: 'A', note: '' }]);
  throws(function () { rf.parseJson('{"a":[],"b":[]}'); }, /exactly one array/);
  throws(function () { rf.parseJson('[{"code":"A","x":{"y":1}}]'); }, /nested/);
  throws(function () { rf.parseJson('[1,2]'); }, /not an object/);
  throws(function () { rf.parseJson('[]'); }, /no records/);
  throws(function () { rf.parseJson('{bad'); }, /Cannot read the JSON/);
});

test('record files: XML records from attributes, child elements, entities and CDATA', function () {
  const x = rf.parseXml('<?xml version="1.0" encoding="UTF-8"?>\n<!-- export -->\n<materials>\n' +
    '  <material code="MT-1"><name>Peat &amp; perlite</name><min_stock>5</min_stock></material>\n' +
    '  <material code=\'MT-2\'><name><![CDATA[Coir <washed> & buffered]]></name><unit>kg</unit></material>\n' +
    '  <material code="MT-3"/>\n</materials>');
  assert.deepStrictEqual(x.headers, ['code', 'name', 'min_stock', 'unit']);
  assert.strictEqual(x.rows[0].name, 'Peat & perlite');
  assert.strictEqual(x.rows[1].name, 'Coir <washed> & buffered');
  assert.deepStrictEqual(x.rows[2], { code: 'MT-3', name: '', min_stock: '', unit: '' });
  assert.strictEqual(rf.parseXml('<r><x a="&#x4E2D;&#25991;"/></r>').rows[0].a, '中文');
});

test('record files: XML with DTDs, entities, nesting or bad structure is refused', function () {
  throws(function () { rf.parseXml('<!DOCTYPE r [<!ENTITY e SYSTEM "file:///etc/passwd">]><r><x>&e;</x></r>'); }, /DOCTYPE/);
  throws(function () { rf.parseXml('<r><x><a><b>1</b></a></x></r>'); }, /nested/);
  throws(function () { rf.parseXml('<r><x><a>1</a><a>2</a></x></r>'); }, /twice/);
  throws(function () { rf.parseXml('<r><x><a>1</b></x></r>'); }, /does not close/);
  throws(function () { rf.parseXml('<r><x a="1">'); }, /not closed/);
  throws(function () { rf.parseXml('<r/><s/>'); }, /one root/);
  throws(function () { rf.parseXml('<r></r>'); }, /no records/);
});
