'use strict';
/**
 * Declarative CRUD resources. Each definition whitelists writable fields with validation,
 * so the API never accepts arbitrary columns. Produces list/get/create/update/delete routes.
 */
const db = require('../db');
const { bad, notFound } = require('./http');
const { requirePerm, audit } = require('./auth');
const scope = require('./scope');

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DT_RE = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2})?$/;
const TIME_RE = /^\d{2}:\d{2}(:\d{2})?$/;

function coerce(name, spec, v) {
  if (v === '' || v === undefined) v = null;
  if (v === null) { if (spec.required) throw bad(name + ' is required', { field: name }); return null; }
  switch (spec.type) {
    case 'int': { const n = Number(v); if (!Number.isInteger(n)) throw bad(name + ' must be an integer', { field: name }); if (spec.min !== undefined && n < spec.min) throw bad(name + ' must be >= ' + spec.min, { field: name }); if (spec.max !== undefined && n > spec.max) throw bad(name + ' must be <= ' + spec.max, { field: name }); return n; }
    case 'number': { const n = Number(v); if (!isFinite(n)) throw bad(name + ' must be a number', { field: name }); if (spec.min !== undefined && n < spec.min) throw bad(name + ' must be >= ' + spec.min, { field: name }); if (spec.max !== undefined && n > spec.max) throw bad(name + ' must be <= ' + spec.max, { field: name }); return n; }
    case 'bool': return v === true || v === 1 || v === '1' || v === 'true' ? 1 : 0;
    case 'date': if (!DATE_RE.test(String(v))) throw bad(name + ' must be YYYY-MM-DD', { field: name }); return String(v);
    case 'datetime': if (!DT_RE.test(String(v))) throw bad(name + ' must be YYYY-MM-DD HH:MM', { field: name }); return String(v).replace('T', ' ');
    case 'time': if (!TIME_RE.test(String(v))) throw bad(name + ' must be HH:MM', { field: name }); return String(v);
    case 'enum': if (spec.values.indexOf(String(v)) < 0) throw bad(name + ' must be one of ' + spec.values.join(', '), { field: name }); return String(v);
    default: { const s = String(v).trim(); if (spec.required && !s) throw bad(name + ' is required', { field: name }); if (s.length > (spec.max || 255)) throw bad(name + ' is too long', { field: name }); return s; }
  }
}

function pick(def, body, isCreate) {
  const out = {};
  Object.keys(def.fields).forEach(function (k) {
    const spec = def.fields[k];
    if (spec.readonly) return;
    if (body[k] === undefined) { if (isCreate && spec.required && spec.default === undefined) throw bad(k + ' is required', { field: k }); if (isCreate && spec.default !== undefined) out[k] = spec.default; return; }
    out[k] = coerce(k, spec, body[k]);
  });
  return out;
}

function listQuery(def, q) {
  const where = []; const params = [];
  if (q.search && def.search) {
    where.push('(' + def.search.map(function (c) { return c + ' LIKE ?'; }).join(' OR ') + ')');
    def.search.forEach(function () { params.push('%' + String(q.search).slice(0, 80) + '%'); });
  }
  Object.keys(def.filters || {}).forEach(function (k) {
    if (q[k] !== undefined && q[k] !== '' && q[k] !== 'all') { where.push(def.filters[k] + ' = ?'); params.push(q[k]); }
  });
  if (def.baseWhere) where.push(def.baseWhere);
  return { where: where.length ? ' WHERE ' + where.join(' AND ') : '', params: params };
}

function mount(router, path, def) {
  const perm = def.perm;
  const alias = def.alias || 't';
  const select = def.select || ('SELECT ' + alias + '.* FROM ' + def.table + ' ' + alias);

  router.get(path, requirePerm(perm + ':read'), async function (req) {
    const w = listQuery(def, req.query);
    const pageSize = Math.min(Math.max(parseInt(req.query.pageSize, 10) || 50, 1), 500);
    const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
    let sortCol = def.order || (alias + '.id DESC');
    if (req.query.sort && def.sortable && def.sortable[req.query.sort]) sortCol = def.sortable[req.query.sort] + (req.query.dir === 'desc' ? ' DESC' : ' ASC');
    const offset = (page - 1) * pageSize;
    const rows = await db.query(select + w.where + ' ORDER BY ' + sortCol + ' LIMIT ' + pageSize + ' OFFSET ' + offset, w.params);
    // A partial, non-empty page (or an empty first page) already tells us the total; only count otherwise.
    let total;
    if ((rows.length > 0 && rows.length < pageSize) || (rows.length === 0 && offset === 0)) total = offset + rows.length;
    else { const totalRow = await db.one('SELECT COUNT(*) AS n FROM (' + select + w.where + ') cnt', w.params); total = totalRow ? totalRow.n : 0; }
    return { rows: def.map ? rows.map(def.map) : rows, total: total, page: page, pageSize: pageSize };
  });

  router.get(path + '/:id', requirePerm(perm + ':read'), async function (req) {
    const row = await db.one(select + ' WHERE ' + alias + '.id = ?', [req.params.id]);
    if (!row) throw notFound();
    return def.map ? def.map(row) : row;
  });

  if (def.readonly) return;

  router.post(path, requirePerm(perm + ':write'), async function (req) {
    const data = pick(def, req.body || {}, true);
    if (def.beforeSave) await def.beforeSave(data, req, null);
    const cols = Object.keys(data);
    const r = await db.query('INSERT INTO ' + def.table + ' (' + cols.map(db.escapeId).join(',') + ') VALUES (' + cols.map(function () { return '?'; }).join(',') + ')', cols.map(function (c) { return data[c]; }));
    await audit(req, 'create', def.table, r.insertId, data);
    if (def.afterSave) await def.afterSave(r.insertId, data, req);
    return { id: r.insertId };
  });

  router.put(path + '/:id', requirePerm(perm + ':write'), async function (req) {
    const existing = await db.one('SELECT * FROM ' + def.table + ' WHERE id = ?', [req.params.id]);
    if (!existing) throw notFound();
    scope.checkRow(req, existing);
    const data = pick(def, req.body || {}, false);
    if (def.beforeSave) await def.beforeSave(data, req, existing);
    const cols = Object.keys(data);
    if (!cols.length) throw bad('No valid fields to update');
    await db.query('UPDATE ' + def.table + ' SET ' + cols.map(function (c) { return db.escapeId(c) + ' = ?'; }).join(', ') + ' WHERE id = ?', cols.map(function (c) { return data[c]; }).concat([req.params.id]));
    await audit(req, 'update', def.table, req.params.id, data);
    if (def.afterSave) await def.afterSave(Number(req.params.id), data, req);
    return { id: Number(req.params.id) };
  });

  router.del(path + '/:id', requirePerm(perm + ':delete'), async function (req) {
    if (req.scope) scope.checkRow(req, await db.one('SELECT * FROM ' + def.table + ' WHERE id = ?', [req.params.id]));
    const r = await db.query('DELETE FROM ' + def.table + ' WHERE id = ?', [req.params.id]);
    if (!r.affectedRows) throw notFound();
    await audit(req, 'delete', def.table, req.params.id);
    return { ok: true };
  });
}

module.exports = { mount: mount, coerce: coerce, pick: pick };
