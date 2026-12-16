'use strict';
/**
 * JSON and XML record files for the data import (the same { headers, rows } a CSV/XLSX sheet gives).
 *
 * JSON: an array of flat objects, or an object holding one such array (e.g. { "rows": [...] } or { "materials": [...] }).
 * XML:  a root element whose repeated children are the records; a record's attributes and simple child elements
 *       are its fields:  <materials><material code="MT-1"><name>Peat</name></material>...</materials>
 *
 * Only plain data: nested objects/elements inside a record are refused, and so is any DOCTYPE or entity
 * declaration (no external entities, no entity expansion). Field names keep their order of first appearance.
 */

const { bad } = require('./http');
function fail(msg) { return bad(msg); }

function scalar(v, where) {
  if (v === null || v === undefined) return '';
  if (typeof v === 'object') throw fail(where + ': nested values are not supported; flatten them into columns');
  return v;
}

function toTable(records, what) {
  if (!records.length) throw fail('The file has no records');
  const headers = []; const seen = {};
  records.forEach(function (o) { Object.keys(o).forEach(function (k) { if (!seen[k]) { seen[k] = true; headers.push(k); } }); });
  const rows = records.map(function (o) { const r = {}; headers.forEach(function (h) { r[h] = o[h] === undefined ? '' : o[h]; }); return r; });
  if (!headers.length) throw fail('The ' + what + ' records have no fields');
  return { headers: headers, rows: rows };
}

function parseJson(text) {
  let j;
  try { j = JSON.parse(String(text).replace(/^﻿/, '')); } catch (e) { throw fail('Cannot read the JSON file: ' + e.message); }
  let list = j;
  if (!Array.isArray(j)) {
    if (!j || typeof j !== 'object') throw fail('The JSON file must hold an array of records');
    const arrays = Object.keys(j).filter(function (k) { return Array.isArray(j[k]); });
    if (arrays.length !== 1) throw fail('The JSON file must be an array of records, or an object with exactly one array of records');
    list = j[arrays[0]];
  }
  const records = list.map(function (o, i) {
    if (!o || typeof o !== 'object' || Array.isArray(o)) throw fail('Record ' + (i + 1) + ' is not an object');
    const r = {}; Object.keys(o).forEach(function (k) { r[k] = scalar(o[k], 'Record ' + (i + 1) + ', field "' + k + '"'); });
    return r;
  });
  return toTable(records, 'JSON');
}

const ENT = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
function decode(s) {
  return s.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|lt|gt|amp|quot|apos);/g, function (m, e) {
    if (e[0] === '#') { const n = e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return n > 0 && n <= 0x10FFFF ? String.fromCodePoint(n) : ''; }
    return ENT[e];
  });
}
function attrs(s, where) {
  const o = {}; const re = /([A-Za-z_][\w.:-]*)\s*=\s*("([^"]*)"|'([^']*)')/g; let m; let rest = s;
  while ((m = re.exec(s))) { o[m[1]] = decode(m[3] !== undefined ? m[3] : m[4]); rest = rest.replace(m[0], ''); }
  if (rest.trim()) throw fail('Malformed attributes in ' + where);
  return o;
}

/** A small strict XML reader for flat record files (elements, attributes, text, CDATA, comments). */
function parseXml(text) {
  let s = String(text).replace(/^﻿/, '');
  if (/<!DOCTYPE|<!ENTITY/i.test(s)) throw fail('XML files with a DOCTYPE or entity declarations are not accepted');
  s = s.replace(/<\?[\s\S]*?\?>/g, '').replace(/<!--[\s\S]*?-->/g, '');
  const cdata = [];
  s = s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, function (m, c) { cdata.push(c); return '\u0000' + (cdata.length - 1) + '\u0000'; });
  const text1 = function (t) { return decode(t.replace(/\u0000(\d+)\u0000/g, function (m, i) { return '\u0001' + i + '\u0001'; })).replace(/\u0001(\d+)\u0001/g, function (m, i) { return cdata[Number(i)]; }); };
  // Tokenise into a tree.
  const root = { name: null, attrs: {}, children: [], text: '' }; const stack = [root];
  const re = /<(\/?)([A-Za-z_][\w.:-]*)([^>]*?)(\/?)>|([^<]+)/g; let m; let last = 0;
  while ((m = re.exec(s))) {
    if (m.index !== last) throw fail('Malformed XML near character ' + last);
    last = re.lastIndex;
    const top = stack[stack.length - 1];
    if (m[5] !== undefined) { top.text += m[5]; continue; }
    if (m[1]) {
      if (top.name !== m[2]) throw fail('Malformed XML: </' + m[2] + '> does not close <' + (top.name || '') + '>');
      stack.pop(); continue;
    }
    const el = { name: m[2], attrs: attrs(m[3], '<' + m[2] + '>'), children: [], text: '' };
    top.children.push(el);
    if (!m[4]) stack.push(el);
  }
  if (last !== s.length || stack.length !== 1) throw fail('Malformed XML: an element is not closed');
  if (root.text.replace(/\u0000\d+\u0000/g, 'x').trim()) throw fail('Malformed XML: text outside the root element');
  if (root.children.length !== 1) throw fail('The XML file must have one root element');
  const top = root.children[0];
  if (!top.children.length) throw fail('The XML root <' + top.name + '> holds no records');
  const records = top.children.map(function (rec, i) {
    const where = 'Record ' + (i + 1) + ' <' + rec.name + '>';
    const o = Object.assign({}, rec.attrs);
    rec.children.forEach(function (f) {
      if (f.children.length) throw fail(where + ', field <' + f.name + '>: nested elements are not supported; flatten them into fields');
      if (Object.prototype.hasOwnProperty.call(o, f.name)) throw fail(where + ': field <' + f.name + '> appears twice');
      o[f.name] = text1(f.text).trim();
    });
    if (!rec.children.length && !Object.keys(rec.attrs).length && rec.text.trim()) throw fail(where + ' has text but no fields');
    return o;
  });
  return toTable(records, 'XML');
}

module.exports = { parseJson: parseJson, parseXml: parseXml };
