'use strict';
/**
 * Offline synchronisation protocol, version 1 (SRS 3.20). Tables and pushable routes: syncSchema.js.
 *
 * A device signs in as a user (Bearer token) and identifies itself with the header X-Device-Id.
 *   1. POST /sync/devices            register (or update) the device
 *   2. GET  /sync/snapshot           first load, table by table, in id order; keep `seq` from the first page
 *   3. GET  /sync/pull?since=seq     incremental: rows changed after seq (latest version of each row, or a delete)
 *   4. POST /sync/push               offline changes as API calls, each with a client_uid (idempotent)
 *                                    and, for updates, base_seq = the seq at which the device last saw the row
 * A pushed update whose row changed on the server after base_seq (by anyone else) is not applied: it becomes a
 * conflict that an administrator applies or discards (Settings -> Network & Sync). Inserts never conflict.
 * Pushes run through the normal API (lib/dispatch.js): same permissions, validation, business rules and audit.
 * Change-log entries older than GHN_SYNC_RETENTION_DAYS (90) are pruned; a device whose cursor is older gets 410 and
 * must take a new snapshot.
 */
const { Router, bad, notFound, conflict, forbidden } = require('../lib/http');
const { requirePerm, audit, can } = require('../lib/auth');
const { coerce } = require('../lib/resource');
const dispatch = require('../lib/dispatch');
const S = require('../syncSchema');
const db = require('../db');
const r = new Router();

const PROTOCOL = 1;
const RETENTION_DAYS = Math.max(7, Number(process.env.GHN_SYNC_RETENTION_DAYS || 90));

function visibleTables(user) { return Object.keys(S.TABLES).filter(function (t) { return can(user, S.TABLES[t].perm + ':read'); }); }
function strip(t, row) { (S.TABLES[t].hide || []).forEach(function (c) { delete row[c]; }); return row; }
async function maxSeq() { const x = await db.one('SELECT COALESCE(MAX(seq),0) AS s FROM sync_changes'); return Number(x.s); }
async function prunedUpto() { const x = await db.one("SELECT svalue FROM settings WHERE skey='sync.pruned_upto'"); return x ? Number(x.svalue) : 0; }
async function log(dev, direction, entity, records, status, message) {
  await db.query('INSERT INTO sync_logs (site_code, direction, entity, records, status, message) VALUES (?,?,?,?,?,?)', [String(dev.device_uid).slice(0, 40), direction, String(entity).slice(0, 60), records, status, message ? String(message).slice(0, 250) : null]);
}
/** The calling device: registered, active, and seen now. */
async function device(req) {
  const uid = String(req.headers['x-device-id'] || '').trim();
  if (!uid) throw bad('Header X-Device-Id is required (register the device with POST /sync/devices)');
  const d = await db.one('SELECT * FROM sync_devices WHERE device_uid=?', [uid]);
  if (!d) throw notFound('Device not registered');
  if (d.status !== 'active') throw forbidden('This device has been revoked by an administrator');
  await db.query('UPDATE sync_devices SET last_seen=NOW(), user_id=? WHERE id=?', [req.user.id, d.id]);
  return d;
}

r.post('/sync/devices', async function (req) {
  const b = req.body || {};
  const uid = coerce('device_uid', { type: 'string', required: true, max: 64 }, b.device_uid);
  if (!/^[A-Za-z0-9_.:-]{8,64}$/.test(uid)) throw bad('device_uid: 8-64 characters, letters, digits and _ . : -', { field: 'device_uid' });
  const name = coerce('name', { type: 'string', required: true, max: 120 }, b.name);
  const platform = coerce('platform', { type: 'enum', values: ['android', 'windows', 'web', 'edge', 'other'] }, b.platform || 'android');
  const ver = b.app_version ? coerce('app_version', { type: 'string', max: 40 }, b.app_version) : null;
  const ex = await db.one('SELECT * FROM sync_devices WHERE device_uid=?', [uid]);
  if (ex && ex.status !== 'active') throw forbidden('This device has been revoked by an administrator');
  let id;
  if (ex) { await db.query('UPDATE sync_devices SET name=?, platform=?, app_version=?, user_id=?, last_seen=NOW() WHERE id=?', [name, platform, ver, req.user.id, ex.id]); id = ex.id; }
  else { const ins = await db.query('INSERT INTO sync_devices (device_uid, name, platform, app_version, user_id, last_seen) VALUES (?,?,?,?,?,NOW())', [uid, name, platform, ver, req.user.id]); id = ins.insertId; await audit(req, 'register', 'sync_devices', id, { device_uid: uid, name: name }); }
  return { id: id, device_uid: uid, protocol: PROTOCOL, seq: await maxSeq(), tables: visibleTables(req.user),
    push_routes: S.PUSH_ROUTES.map(function (p) { return p.method + ' ' + p.re.source.replace(/^\^\\\//, '/').replace(/\$$/, '').replace(/\\\//g, '/').replace('(\\d+)', ':id'); }) };
});

r.get('/sync/snapshot', async function (req) {
  const dev = await device(req);
  const t = String(req.query.table || '');
  if (!S.TABLES[t]) throw bad('Unknown table: ' + t);
  if (!can(req.user, S.TABLES[t].perm + ':read')) throw forbidden('No permission to read ' + t);
  const after = Math.max(0, parseInt(req.query.after_id, 10) || 0);
  const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 500, 1), 2000);
  const seq = await maxSeq(); // read before the rows: changes made meanwhile are pulled again afterwards
  const rows = await db.query('SELECT * FROM `' + t + '` WHERE id > ? ORDER BY id LIMIT ' + limit, [after]);
  rows.forEach(function (x) { strip(t, x); });
  if (after === 0) await log(dev, 'snapshot', t, rows.length, 'ok', null);
  return { table: t, seq: seq, rows: rows, next_after_id: rows.length ? rows[rows.length - 1].id : after, done: rows.length < limit };
});

r.get('/sync/pull', async function (req) {
  const dev = await device(req);
  const since = Math.max(0, parseInt(req.query.since, 10) || 0);
  const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 500, 1), 2000);
  const pr = await prunedUpto();
  const HttpError = require('../lib/http').HttpError;
  if (since < pr) throw new HttpError(410, 'resnapshot', 'Change log was pruned up to seq ' + pr + ': take a new snapshot');
  // a cursor beyond the newest change means the database was restored from a backup since the device last synced
  if (since > await maxSeq()) throw new HttpError(410, 'resnapshot', 'The server database was restored from a backup: take a new snapshot');
  const tables = visibleTables(req.user);
  if (!tables.length) return { changes: [], next: since, has_more: false, seq: await maxSeq() };
  const keys = await db.query('SELECT tbl, row_id, MAX(seq) AS seq FROM sync_changes WHERE seq > ? AND tbl IN (?) GROUP BY tbl, row_id ORDER BY seq LIMIT ' + limit, [since, tables]);
  const byTbl = {}; keys.forEach(function (k) { (byTbl[k.tbl] = byTbl[k.tbl] || []).push(k.row_id); });
  const rows = {};
  for (const t of Object.keys(byTbl)) { (await db.query('SELECT * FROM `' + t + '` WHERE id IN (?)', [byTbl[t]])).forEach(function (x) { rows[t + ':' + x.id] = strip(t, x); }); }
  const changes = keys.map(function (k) { const row = rows[k.tbl + ':' + k.row_id]; return row ? { seq: Number(k.seq), table: k.tbl, op: 'upsert', id: k.row_id, row: row } : { seq: Number(k.seq), table: k.tbl, op: 'delete', id: k.row_id }; });
  const next = changes.length ? changes[changes.length - 1].seq : since;
  await db.query('UPDATE sync_devices SET last_seq=GREATEST(last_seq, ?) WHERE id=?', [next, dev.id]);
  if (changes.length) await log(dev, 'pull', 'changes', changes.length, 'ok', 'since ' + since);
  return { changes: changes, next: next, has_more: keys.length === limit, seq: await maxSeq() };
});

/** One pushed operation -> { client_uid, outcome: applied | conflict | rejected, http_status, body, conflict_id } */
async function pushOne(req, dev, op) {
  const uid = coerce('client_uid', { type: 'string', required: true, max: 64 }, op.client_uid);
  const prior = await db.one('SELECT * FROM sync_inbox WHERE device_id=? AND client_uid=?', [dev.id, uid]);
  if (prior) { let body = null; try { body = JSON.parse(prior.result); } catch (e) { body = null; } return { client_uid: uid, outcome: prior.outcome, http_status: prior.http_status, body: body, replayed: true }; }
  const method = String(op.method || '').toUpperCase(), path = String(op.path || '');
  const store = async function (res) {
    try { await db.query('INSERT INTO sync_inbox (device_id, client_uid, method, path, outcome, http_status, result) VALUES (?,?,?,?,?,?,?)', [dev.id, uid, method.slice(0, 6), path.slice(0, 200), res.outcome, res.http_status, JSON.stringify(res.body === undefined ? null : res.body).slice(0, 60000)]); }
    catch (e) { if (e.code !== 1062) throw e; }
    return Object.assign({ client_uid: uid }, res);
  };
  const route = S.PUSH_ROUTES.filter(function (p) { return p.method === method && p.re.test(path); })[0];
  if (!route || path.indexOf('?') >= 0) return store({ outcome: 'rejected', http_status: 400, body: { error: 'route_not_allowed', message: 'Not a pushable operation: ' + method + ' ' + path } });
  if (op.body !== undefined && (op.body === null || typeof op.body !== 'object' || Array.isArray(op.body))) return store({ outcome: 'rejected', http_status: 400, body: { error: 'bad_request', message: 'body must be an object' } });
  const m = path.match(route.re);
  const rowId = method === 'PUT' && m[1] ? Number(m[1]) : null;
  if (rowId) {
    const base = Number(op.base_seq);
    if (!Number.isInteger(base) || base < 0) return store({ outcome: 'rejected', http_status: 400, body: { error: 'bad_request', message: 'base_seq (the seq at which the device last saw the row) is required for updates' } });
    const later = await db.one('SELECT MAX(seq) AS s FROM sync_changes WHERE tbl=? AND row_id=? AND seq > ? AND (device_id IS NULL OR device_id <> ?)', [route.tbl, rowId, base, dev.id]);
    if (later && later.s) {
      const cur = await db.one('SELECT * FROM `' + route.tbl + '` WHERE id=?', [rowId]);
      const ins = await db.query('INSERT INTO sync_conflicts (device_id, user_id, client_uid, tbl, row_id, method, path, payload, base_seq, server_seq, server_row) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
        [dev.id, req.user.id, uid, route.tbl, rowId, method, path, JSON.stringify(op.body || {}), base, Number(later.s), cur ? JSON.stringify(strip(route.tbl, cur)) : null]);
      return store({ outcome: 'conflict', http_status: 409, body: { error: 'sync_conflict', message: 'The record changed on the server after this device last saw it; an administrator decides which version to keep', server_seq: Number(later.s) }, conflict_id: ins.insertId });
    }
  }
  const before = await maxSeq();
  const res = await dispatch.call(req, method, path, op.body || {});
  const okRes = res.status >= 200 && res.status < 300;
  const id = rowId || (okRes && res.body && Number(res.body.id)) || null;
  if (okRes && id) await db.query('UPDATE sync_changes SET device_id=? WHERE tbl=? AND row_id=? AND seq > ? AND device_id IS NULL', [dev.id, route.tbl, id, before]);
  return store({ outcome: okRes ? 'applied' : 'rejected', http_status: res.status, body: res.body });
}

r.post('/sync/push', async function (req) {
  const dev = await device(req);
  const ops = (req.body || {}).ops;
  if (!Array.isArray(ops) || !ops.length) throw bad('ops must be a non-empty array');
  if (ops.length > 200) throw bad('At most 200 operations per push');
  const results = [];
  for (const op of ops) {
    try { results.push(await pushOne(req, dev, op || {})); }
    catch (e) { results.push({ client_uid: op && op.client_uid, outcome: 'rejected', http_status: e.status || 500, body: { error: e.code || 'internal', message: e.message } }); }
  }
  const n = function (o) { return results.filter(function (x) { return x.outcome === o && !x.replayed; }).length; };
  await log(dev, 'push', 'ops', results.length, n('rejected') || n('conflict') ? 'partial' : 'ok', 'applied ' + n('applied') + ', conflicts ' + n('conflict') + ', rejected ' + n('rejected'));
  return { results: results, seq: await maxSeq() };
});

// ---------- administration
r.get('/sync/status', requirePerm('settings:read'), async function () {
  const devices = await db.query('SELECT d.*, u.username, (SELECT COUNT(*) FROM sync_conflicts c WHERE c.device_id=d.id AND c.status=\'open\') AS open_conflicts FROM sync_devices d LEFT JOIN users u ON u.id=d.user_id ORDER BY d.last_seen DESC');
  const c24 = await db.one('SELECT COUNT(*) AS n FROM sync_changes WHERE changed_at > DATE_SUB(NOW(), INTERVAL 1 DAY)');
  const logs = await db.query('SELECT * FROM sync_logs ORDER BY id DESC LIMIT 50');
  const open = await db.one("SELECT COUNT(*) AS n FROM sync_conflicts WHERE status='open'");
  return { protocol: PROTOCOL, seq: await maxSeq(), pruned_upto: await prunedUpto(), retention_days: RETENTION_DAYS, changes_24h: Number(c24.n), open_conflicts: Number(open.n),
    devices: devices, logs: logs, tables: Object.keys(S.TABLES).map(function (t) { return { table: t, perm: S.TABLES[t].perm + ':read', hidden: S.TABLES[t].hide || [] }; }),
    push_routes: S.PUSH_ROUTES.map(function (p) { return { method: p.method, path: p.re.source.replace(/^\^/, '').replace(/\$$/, '').replace(/\\\//g, '/').replace('(\\d+)', ':id'), table: p.tbl }; }) };
});
r.post('/sync/devices/:id/status', requirePerm('settings:write'), async function (req) {
  const st = coerce('status', { type: 'enum', values: ['active', 'revoked'], required: true }, (req.body || {}).status);
  const d = await db.one('SELECT * FROM sync_devices WHERE id=?', [req.params.id]);
  if (!d) throw notFound();
  await db.query('UPDATE sync_devices SET status=? WHERE id=?', [st, d.id]);
  await audit(req, st === 'revoked' ? 'revoke' : 'activate', 'sync_devices', d.id, { device_uid: d.device_uid });
  return { ok: true };
});
r.get('/sync/conflicts', requirePerm('settings:read'), async function (req) {
  const st = req.query.status && req.query.status !== 'all' ? String(req.query.status) : null;
  const rows = await db.query('SELECT c.*, d.name AS device_name, d.device_uid, u.username FROM sync_conflicts c JOIN sync_devices d ON d.id=c.device_id LEFT JOIN users u ON u.id=c.user_id' + (st ? ' WHERE c.status=?' : '') + ' ORDER BY c.id DESC LIMIT 200', st ? [st] : []);
  rows.forEach(function (x) { try { x.payload = JSON.parse(x.payload); } catch (e) { /* keep text */ } try { x.server_row = x.server_row ? JSON.parse(x.server_row) : null; } catch (e) { /* keep text */ } });
  return { rows: rows };
});
/** apply: run the device's change now (as the resolving administrator); discard: keep the server version. */
r.post('/sync/conflicts/:id/resolve', requirePerm('settings:write'), async function (req) {
  const b = req.body || {};
  const action = coerce('action', { type: 'enum', values: ['apply', 'discard'], required: true }, b.action);
  const note = b.note ? coerce('note', { type: 'string', max: 300 }, b.note) : null;
  const c = await db.one('SELECT * FROM sync_conflicts WHERE id=?', [req.params.id]);
  if (!c) throw notFound();
  if (c.status !== 'open') throw conflict('Conflict already resolved');
  let result = null;
  if (action === 'apply') {
    result = await dispatch.call(req, c.method, c.path, JSON.parse(c.payload));
    if (!(result.status >= 200 && result.status < 300)) throw conflict('The device change could not be applied: ' + ((result.body && result.body.message) || ('HTTP ' + result.status)));
  }
  await db.query('UPDATE sync_conflicts SET status=?, resolved_by=?, resolved_at=NOW(), note=? WHERE id=?', [action === 'apply' ? 'applied' : 'discarded', req.user.id, note, c.id]);
  await audit(req, 'resolve', 'sync_conflicts', c.id, { action: action, tbl: c.tbl, row_id: c.row_id });
  return { ok: true, status: action === 'apply' ? 'applied' : 'discarded' };
});

/** Drops change-log entries older than the retention period (called by the server scheduler). */
async function prune() {
  const row = await db.one('SELECT MAX(seq) AS s FROM sync_changes WHERE changed_at < DATE_SUB(NOW(), INTERVAL ? DAY)', [RETENTION_DAYS]);
  if (!row || !row.s) return 0;
  const del = await db.query('DELETE FROM sync_changes WHERE seq <= ?', [row.s]);
  await db.query("INSERT INTO settings (skey, svalue) VALUES ('sync.pruned_upto', ?) ON DUPLICATE KEY UPDATE svalue=VALUES(svalue)", [String(row.s)]);
  await db.query('DELETE FROM sync_inbox WHERE created_at < DATE_SUB(NOW(), INTERVAL ? DAY)', [RETENTION_DAYS]);
  return del.affectedRows;
}

module.exports = { router: r, prune: prune, PROTOCOL: PROTOCOL };
