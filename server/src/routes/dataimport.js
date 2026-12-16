'use strict';
/**
 * Local file import (SRS 10.1 "Local file import/export"): master data and sensor history from CSV or XLSX.
 *   GET  /import/targets           what can be imported, its columns and whether this user may
 *   POST /import/preview           { target, file (base64), filename, mode } -> column mapping and every row checked
 *   POST /import/run               same body -> rows written; nothing for a row that fails its check
 * Master data rows go through the normal API inside the server (lib/dispatch.js): the same permissions,
 * validation, business rules and audit log as a record typed in on screen. Rows are matched to existing records
 * by code: mode 'create' skips codes that exist, 'upsert' updates them. Columns are matched by name; a column
 * <thing>_code (e.g. category_code, crop_code) is looked up and fills <thing>_id.
 * Sensor history rows (device_code, metric, value, unit, recorded_at) are stored with source 'imported', so
 * they are never shown as live measurements.
 */
const { Router, bad, forbidden } = require('../lib/http');
const { requirePerm, can, audit } = require('../lib/auth');
const db = require('../db');

const r = new Router();
const MAX_ROWS = 5000;
const MAX_BYTES = 1.5 * 1024 * 1024;

/** Importable master data: resource definition (routes/resources.js or erp.js) and its API path. */
const MASTER = ['crops', 'varieties', 'suppliers', 'material_categories', 'materials', 'departments', 'employees', 'customers', 'climate_profiles', 'packaging_types', 'stock_locations', 'vehicles', 'substrate_types'];
/** <name>_id fields that can be given as <name>_code: the table to look the code up in. */
const LOOKUP = { crop_id: 'crops', category_id: 'material_categories', supplier_id: 'suppliers', department_id: 'departments', location_id: 'stock_locations', greenhouse_id: 'greenhouses', site_id: 'sites', farm_id: 'farms', org_id: 'organizations', climate_profile_id: 'climate_profiles' };
const LABEL = { crops: ['Crops', '作物'], varieties: ['Varieties', '品种'], suppliers: ['Suppliers', '供应商'], material_categories: ['Material categories', '物料类别'], materials: ['Materials', '物料'], departments: ['Departments', '部门'], employees: ['Employees', '员工'], customers: ['Customers', '客户'], climate_profiles: ['Climate profiles', '气候档案'], packaging_types: ['Packaging types', '包装类型'], stock_locations: ['Stock locations', '库位'], vehicles: ['Vehicles', '车辆'], substrate_types: ['Growing media', '栽培基质'], sensor_readings: ['Sensor history', '传感器历史数据'] };

function defOf(target) {
  const res = require('./resources').defs;
  if (res[target]) return res[target];
  const erp = require('./erp').defs;
  return erp && erp[target] ? erp[target] : null;
}
const SENSOR_FIELDS = [
  { name: 'device_code', type: 'string', required: true }, { name: 'metric', type: 'string', required: true }, { name: 'value', type: 'number', required: true },
  { name: 'unit', type: 'string', required: false }, { name: 'recorded_at', type: 'datetime', required: true }
];

function targetInfo(t, user) {
  if (t === 'sensor_readings') return { key: t, en: LABEL[t][0], zh: LABEL[t][1], perm: 'devices:write', allowed: can(user, 'devices:write'), match: null, fields: SENSOR_FIELDS };
  const d = defOf(t);
  const fields = Object.keys(d.fields).map(function (k) { const f = d.fields[k]; return { name: k, type: f.type, required: !!f.required, values: f.values || undefined, lookup: LOOKUP[k] ? k.replace(/_id$/, '_code') : undefined }; });
  return { key: t, en: LABEL[t][0], zh: LABEL[t][1], perm: d.perm + ':write', allowed: can(user, d.perm + ':write'), match: 'code', fields: fields };
}

r.get('/import/targets', requirePerm('reports:read'), async function (req) {
  return { max_rows: MAX_ROWS, max_mb: MAX_BYTES / 1048576, targets: MASTER.concat(['sensor_readings']).map(function (t) { return targetInfo(t, req.user); }) };
});

/** First sheet of a CSV or XLSX file, or the records of a JSON or XML file -> { headers, rows: [ {header: value} ] }. */
function readFile(b) {
  if (!b.file || typeof b.file !== 'string') throw bad('Choose a CSV, XLSX, JSON or XML file');
  const buf = Buffer.from(b.file, 'base64');
  if (!buf.length) throw bad('The file is empty');
  if (buf.length > MAX_BYTES) throw bad('The file is larger than 1.5 MB; split it into smaller files');
  const name = String(b.filename || '').toLowerCase();
  if (/\.json$|\.xml$/.test(name)) {
    const rf = require('../lib/recordFile');
    const t = (/\.json$/.test(name) ? rf.parseJson : rf.parseXml)(buf.toString('utf8'));
    if (t.rows.length > MAX_ROWS) throw bad('At most ' + MAX_ROWS + ' rows per file (this one has ' + t.rows.length + ')');
    return t;
  }
  const XLSX = require('xlsx');
  let wb;
  try { wb = /\.csv$|\.txt$/.test(name) ? XLSX.read(buf.toString('utf8').replace(/^﻿/, ''), { type: 'string', raw: true }) : XLSX.read(buf, { type: 'buffer', cellDates: false }); }
  catch (e) { throw bad('Cannot read the file: ' + e.message); }
  const ws = wb.Sheets[wb.SheetNames[0]];
  if (!ws) throw bad('The file has no sheet');
  const aoa = XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: '' });
  const nonEmpty = aoa.filter(function (row) { return row.some(function (c) { return String(c).trim() !== ''; }); });
  if (nonEmpty.length < 2) throw bad('The file needs a header row and at least one data row');
  const headers = nonEmpty[0].map(function (h) { return String(h).trim(); });
  const rows = nonEmpty.slice(1).map(function (row) { const o = {}; headers.forEach(function (h, i) { o[h] = row[i] === undefined ? '' : row[i]; }); return o; });
  if (rows.length > MAX_ROWS) throw bad('At most ' + MAX_ROWS + ' rows per file (this one has ' + rows.length + ')');
  return { headers: headers, rows: rows };
}

const norm = function (s) { return String(s).trim().toLowerCase().replace(/[\s.\-/]+/g, '_').replace(/[^a-z0-9_]/g, ''); };
/** Column -> field: exact field name, or <x>_code for a lookup field <x>_id. Unknown columns are ignored and reported. */
function mapColumns(headers, info) {
  const map = {}, ignored = [];
  headers.forEach(function (h) {
    const n = norm(h);
    const f = info.fields.find(function (x) { return x.name === n || (x.lookup && x.lookup === n); });
    if (f && !Object.keys(map).some(function (k) { return map[k].field === f.name; })) map[h] = { field: f.name, via: f.lookup === n ? 'code' : 'value' };
    else ignored.push(h);
  });
  return { map: map, ignored: ignored };
}

function excelDate(v) { // a date cell read raw from XLSX is a serial day number
  const ms = Math.round((Number(v) - 25569) * 864e5);
  const d = new Date(ms); return d.toISOString().slice(0, 19).replace('T', ' ');
}
/** 'YYYY-MM-DD' or 'YYYY-MM-DD HH:MM:SS' that is a real calendar date and clock time. */
function realTime(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?: (\d{2}):(\d{2}):(\d{2}))?$/.exec(s);
  if (!m) return false;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0)));
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3] && d.getUTCHours() === +(m[4] || 0) && d.getUTCMinutes() === +(m[5] || 0) && d.getUTCSeconds() === +(m[6] || 0);
}
function convert(f, v) {
  if (v === '' || v === null || v === undefined) return undefined;
  if (f.type === 'int' || f.type === 'number') { const n = Number(String(v).replace(/,/g, '')); if (!isFinite(n)) throw new Error(f.name + ' must be a number'); return f.type === 'int' ? Math.round(n) : n; }
  if (f.type === 'bool') { const s = String(v).toLowerCase(); if (['1', 'true', 'yes', 'y'].indexOf(s) >= 0) return true; if (['0', 'false', 'no', 'n'].indexOf(s) >= 0) return false; throw new Error(f.name + ' must be yes or no'); }
  if (f.type === 'date') { if (typeof v === 'number') return excelDate(v).slice(0, 10); const s = String(v).trim().slice(0, 10); if (!realTime(s)) throw new Error(f.name + ' must be a date YYYY-MM-DD'); return s; }
  if (f.type === 'datetime') {
    if (typeof v === 'number') return excelDate(v);
    let s = String(v).trim().replace('T', ' ').replace(/Z$/, '');
    s = s.length === 10 ? s + ' 00:00:00' : s.length === 16 ? s + ':00' : s;
    if (!realTime(s)) throw new Error(f.name + ' must be a date and time YYYY-MM-DD HH:MM');
    return s;
  }
  if (f.type === 'enum') { const s = String(v).trim(); if (f.values.indexOf(s) < 0) throw new Error(f.name + ' must be one of ' + f.values.join(', ')); return s; }
  return String(v).trim();
}

/** Check every row: values, lookups, required fields, and whether it creates, updates or skips. */
async function plan(target, parsed, user, mode) {
  const info = targetInfo(target, user);
  const m = mapColumns(parsed.headers, info);
  const missing = info.fields.filter(function (f) { return f.required && !Object.keys(m.map).some(function (h) { return m.map[h].field === f.name; }); }).map(function (f) { return f.lookup ? f.name + ' (or ' + f.lookup + ')' : f.name; });
  const lookups = {};
  for (const h of Object.keys(m.map)) if (m.map[h].via === 'code') {
    const tbl = LOOKUP[m.map[h].field]; const codes = Array.from(new Set(parsed.rows.map(function (x) { return String(x[h]).trim(); }).filter(Boolean)));
    lookups[h] = {}; if (codes.length) (await db.query('SELECT id, code FROM ' + tbl + ' WHERE code IN (?)', [codes])).forEach(function (x) { lookups[h][x.code] = x.id; });
  }
  let existing = {};
  if (info.match === 'code') {
    const codeCol = Object.keys(m.map).find(function (h) { return m.map[h].field === 'code'; });
    const codes = codeCol ? parsed.rows.map(function (x) { return String(x[codeCol]).trim(); }).filter(Boolean) : [];
    if (codes.length) (await db.query('SELECT id, code FROM ' + defOf(target).table + ' WHERE code IN (?)', [codes])).forEach(function (x) { existing[x.code] = x.id; });
  }
  let devices = {};
  if (target === 'sensor_readings') {
    const col = Object.keys(m.map).find(function (h) { return m.map[h].field === 'device_code'; });
    const codes = col ? Array.from(new Set(parsed.rows.map(function (x) { return String(x[col]).trim(); }))) : [];
    if (codes.length) (await db.query('SELECT id, code, greenhouse_id, device_type FROM devices WHERE code IN (?)', [codes])).forEach(function (x) { devices[x.code] = x; });
  }
  const seen = {};
  const rows = parsed.rows.map(function (raw, i) {
    const out = { row: i + 2, data: {}, errors: [], action: 'create' };
    Object.keys(m.map).forEach(function (h) {
      const f = info.fields.find(function (x) { return x.name === m.map[h].field; });
      try {
        if (m.map[h].via === 'code') { const c = String(raw[h]).trim(); if (!c) return; if (lookups[h][c] === undefined) throw new Error(f.lookup + ' "' + c + '" not found'); out.data[f.name] = lookups[h][c]; }
        else { const v = convert(f, raw[h]); if (v !== undefined) out.data[f.name] = v; }
      } catch (e) { out.errors.push(e.message); }
    });
    info.fields.forEach(function (f) { if (f.required && out.data[f.name] === undefined && !out.errors.some(function (e) { return e.indexOf(f.name) === 0 || (f.lookup && e.indexOf(f.lookup) === 0); })) out.errors.push(f.name + ' is required'); });
    if (info.match === 'code' && out.data.code) {
      if (seen[out.data.code]) out.errors.push('code ' + out.data.code + ' repeats row ' + seen[out.data.code]); else seen[out.data.code] = out.row;
      if (existing[out.data.code]) { out.id = existing[out.data.code]; out.action = mode === 'upsert' ? 'update' : 'skip'; }
    }
    if (target === 'sensor_readings' && out.data.device_code) {
      const d = devices[out.data.device_code];
      if (!d) out.errors.push('device_code "' + out.data.device_code + '" not found');
      else if (['sensor', 'meter'].indexOf(d.device_type) < 0) out.errors.push(out.data.device_code + ' is not a sensor or meter');
      else { out.device = d; if (!/^[a-z][a-z0-9_]{0,29}$/.test(String(out.data.metric || ''))) out.errors.push('metric must be a name such as temperature'); }
      if (out.data.recorded_at && out.data.recorded_at > db.now()) out.errors.push('recorded_at is in the future');
    }
    if (out.errors.length) out.action = 'error';
    return out;
  });
  const counts = { create: 0, update: 0, skip: 0, error: 0 };
  rows.forEach(function (x) { counts[x.action]++; });
  return { target: info, columns: Object.keys(m.map).map(function (h) { return { column: h, field: m.map[h].field, via: m.map[h].via }; }), ignored: m.ignored, missing: missing, rows: rows, counts: counts };
}

function body(req) {
  const b = req.body || {};
  const target = String(b.target || '');
  if (MASTER.indexOf(target) < 0 && target !== 'sensor_readings') throw bad('Unknown import target');
  const mode = b.mode === 'upsert' ? 'upsert' : 'create';
  return { b: b, target: target, mode: mode };
}

r.post('/import/preview', requirePerm('reports:read'), async function (req) {
  const x = body(req);
  const p = await plan(x.target, readFile(x.b), req.user, x.mode);
  return { target: p.target.key, allowed: p.target.allowed, columns: p.columns, ignored: p.ignored, missing: p.missing, counts: p.counts, total: p.rows.length,
    rows: p.rows.slice(0, 200).map(function (r0) { return { row: r0.row, action: r0.action, data: r0.data, errors: r0.errors }; }) };
});

r.post('/import/run', requirePerm('reports:read'), async function (req) {
  const x = body(req);
  const p = await plan(x.target, readFile(x.b), req.user, x.mode);
  if (!p.target.allowed) throw forbidden('Missing permission: ' + p.target.perm);
  if (p.missing.length) throw bad('Required column missing: ' + p.missing.join(', '));
  const results = []; const counts = { created: 0, updated: 0, skipped: 0, failed: 0 };
  if (x.target === 'sensor_readings') {
    const ok = p.rows.filter(function (r0) { return r0.action !== 'error'; });
    for (let i = 0; i < ok.length; i += 500) {
      const part = ok.slice(i, i + 500);
      await db.query('INSERT INTO sensor_readings (device_id, greenhouse_id, metric, value, unit, quality, source, recorded_at) VALUES ' + part.map(function () { return '(?,?,?,?,?,?,?,?)'; }).join(','),
        [].concat.apply([], part.map(function (r0) { return [r0.device.id, r0.device.greenhouse_id, r0.data.metric, r0.data.value, r0.data.unit || '', 'good', 'imported', r0.data.recorded_at]; })));
    }
    counts.created = ok.length;
    p.rows.forEach(function (r0) { if (r0.action === 'error') { counts.failed++; results.push({ row: r0.row, status: 'failed', message: r0.errors.join('; ') }); } });
  } else {
    const dispatch = require('../lib/dispatch');
    const path = '/' + x.target.replace(/_/g, '-');
    for (const r0 of p.rows) {
      if (r0.action === 'error') { counts.failed++; results.push({ row: r0.row, status: 'failed', message: r0.errors.join('; ') }); continue; }
      if (r0.action === 'skip') { counts.skipped++; continue; }
      const res = r0.action === 'update' ? await dispatch.call(req, 'PUT', path + '/' + r0.id, r0.data) : await dispatch.call(req, 'POST', path, r0.data);
      if (res.status >= 200 && res.status < 300) { if (r0.action === 'update') counts.updated++; else counts.created++; }
      else { counts.failed++; results.push({ row: r0.row, status: 'failed', message: (res.body && res.body.message) || ('HTTP ' + res.status) }); }
    }
  }
  await audit(req, 'import', x.target, null, { file: String(x.b.filename || '').slice(0, 120), mode: x.mode, rows: p.rows.length, counts: counts });
  return { target: x.target, total: p.rows.length, counts: counts, failures: results.slice(0, 500) };
});

module.exports = { router: r, readFile: readFile, mapColumns: mapColumns, convert: convert, MASTER: MASTER };
