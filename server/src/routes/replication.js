'use strict';
/**
 * Server-to-server replication (lib/replication.js, replSchema.js).
 *   Head office: sites it accepts (links with a token), what each site sent, and figures across all sites.
 *   Site: its connection to a head office, status and "Replicate now".
 *   Both: changes the head office sends to a site's master and planning records, and what the site answered.
 * /replication/hello, ingest, pull and ack are called by site servers with their own token, not by users.
 */
const { Router, bad, notFound } = require('../lib/http');
const { requirePerm, audit } = require('../lib/auth');
const { coerce } = require('../lib/resource');
const R = require('../replSchema');
const rep = require('../lib/replication');
const tls = require('../lib/tls');
const db = require('../db');

const pub = new Router();
pub.post('/replication/hello', async function (req) { return rep.hello(req); });
pub.post('/replication/ingest', async function (req) { return rep.ingest(req); });
pub.post('/replication/pull', async function (req) { return rep.pull(req); });
pub.post('/replication/ack', async function (req) { return rep.ack(req); });

const r = new Router();

// ---------- head office
r.get('/replication/links', requirePerm('settings:read'), async function () {
  const links = await db.query('SELECT l.id, l.site_code, l.name, l.status, l.last_seq, l.generation, l.full_gen, l.source_host, l.source_version, l.last_contact, l.last_full_at, l.rows_received, l.created_at, u.username AS created_by, ' +
    '(SELECT COUNT(*) FROM replica_rows x WHERE x.link_id=l.id AND x.deleted=0) AS rows_held, ' +
    "(SELECT COUNT(*) FROM replication_outbox o WHERE o.link_id=l.id AND o.status IN ('pending','sent')) AS edits_open, " +
    "(SELECT COUNT(*) FROM replication_outbox o WHERE o.link_id=l.id AND o.status='conflict') AS edits_conflict " +
    'FROM replication_links l LEFT JOIN users u ON u.id=l.created_by ORDER BY l.site_code');
  const ca = tls.caPem();
  return { rows: links, protocol: R.PROTOCOL, tables: Object.keys(R.TABLES), editable: R.DOWN, ca_fingerprint: ca ? rep.pretty(rep.fingerprintOf(ca)) : null };
});
r.post('/replication/links', requirePerm('settings:write'), async function (req) {
  const b = req.body || {};
  const code = coerce('site_code', { type: 'string', required: true, max: 40 }, b.site_code);
  if (!/^[A-Za-z0-9_.-]{2,40}$/.test(code)) throw bad('site_code: 2-40 letters, digits, _ . -', { field: 'site_code' });
  const name = coerce('name', { type: 'string', required: true, max: 120 }, b.name);
  if (await db.one('SELECT id FROM replication_links WHERE site_code=?', [code])) throw bad('A site with this code already exists', { field: 'site_code' });
  const token = rep.newToken();
  const ins = await db.query('INSERT INTO replication_links (site_code, name, token_hash, created_by) VALUES (?,?,?,?)', [code, name, rep.sha(token), req.user.id]);
  await audit(req, 'create', 'replication_links', ins.insertId, { site_code: code, name: name });
  return { id: ins.insertId, site_code: code, name: name, token: token, note: 'The token is shown only now. Enter it on the site server together with this server\'s address and CA fingerprint.' };
});
r.post('/replication/links/:id/token', requirePerm('settings:write'), async function (req) {
  const l = await db.one('SELECT * FROM replication_links WHERE id=?', [req.params.id]);
  if (!l) throw notFound();
  const token = rep.newToken();
  await db.query('UPDATE replication_links SET token_hash=? WHERE id=?', [rep.sha(token), l.id]);
  await audit(req, 'new_token', 'replication_links', l.id, { site_code: l.site_code });
  return { id: l.id, site_code: l.site_code, token: token };
});
r.post('/replication/links/:id/status', requirePerm('settings:write'), async function (req) {
  const st = coerce('status', { type: 'enum', values: ['active', 'revoked'], required: true }, (req.body || {}).status);
  const l = await db.one('SELECT * FROM replication_links WHERE id=?', [req.params.id]);
  if (!l) throw notFound();
  await db.query('UPDATE replication_links SET status=? WHERE id=?', [st, l.id]);
  await audit(req, st === 'revoked' ? 'revoke' : 'activate', 'replication_links', l.id, { site_code: l.site_code });
  return { ok: true };
});
/** Removes a site and everything it sent. */
r.del('/replication/links/:id', requirePerm('settings:write'), async function (req) {
  const l = await db.one('SELECT * FROM replication_links WHERE id=?', [req.params.id]);
  if (!l) throw notFound();
  const del = await db.query('DELETE FROM replica_rows WHERE link_id=?', [l.id]);
  await db.query('DELETE FROM replication_outbox WHERE link_id=?', [l.id]);
  await db.query('DELETE FROM replication_links WHERE id=?', [l.id]);
  await audit(req, 'delete', 'replication_links', l.id, { site_code: l.site_code, rows: del.affectedRows });
  return { ok: true, rows_removed: del.affectedRows };
});
/** Rows a site sent, per table (read-only). */
r.get('/replication/links/:id/tables', requirePerm('settings:read'), async function (req) {
  const l = await db.one('SELECT id, site_code, name FROM replication_links WHERE id=?', [req.params.id]);
  if (!l) throw notFound();
  const rows = await db.query('SELECT tbl, SUM(deleted=0) AS n, SUM(deleted=1) AS deleted, MAX(updated_at) AS updated_at FROM replica_rows WHERE link_id=? GROUP BY tbl ORDER BY tbl', [l.id]);
  return { link: l, rows: rows.map(function (x) { return Object.assign(x, { editable: R.DOWN.indexOf(x.tbl) >= 0 }); }), editable: R.DOWN };
});
r.get('/replication/links/:id/rows', requirePerm('settings:read'), async function (req) {
  const t = String(req.query.table || '');
  if (!R.TABLES[t]) throw bad('Unknown table: ' + t);
  const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 100, 1), 500);
  const after = Math.max(0, parseInt(req.query.after_id, 10) || 0);
  const rows = await db.query('SELECT row_id, seq, updated_at, data FROM replica_rows WHERE link_id=? AND tbl=? AND deleted=0 AND row_id > ? ORDER BY row_id LIMIT ' + limit, [req.params.id, t, after]);
  const open = {};
  (await db.query("SELECT row_id, status FROM replication_outbox WHERE link_id=? AND tbl=? AND status IN ('pending','sent') AND row_id IS NOT NULL", [req.params.id, t])).forEach(function (x) { open[x.row_id] = x.status; });
  const cols = rows.length ? Object.keys(JSON.parse(rows[0].data)).filter(function (c) { return R.editableColumn(t, c); }) : [];
  return { table: t, editable: R.DOWN.indexOf(t) >= 0, columns: cols, rows: rows.map(function (x) { const d = JSON.parse(x.data); return Object.assign({ _seq: Number(x.seq), _updated_at: x.updated_at, _pending: open[x.row_id] || null }, d); }) };
});
/** Queue a change to a site's record; the site applies it on its next run (site wins a conflict). */
r.post('/replication/links/:id/edits', requirePerm('settings:write'), async function (req) {
  const out = await rep.queueEdit(Number(req.params.id), req.body || {}, req.user.id);
  await audit(req, 'queue_' + out.op, 'replication_outbox', out.id, { site_code: out.site_code, table: out.table, row_id: out.row_id, set: out.set });
  return out;
});
r.get('/replication/edits', requirePerm('settings:read'), async function (req) { return { rows: await rep.listEdits(req.query || {}) }; });
r.post('/replication/edits/:id/cancel', requirePerm('settings:write'), async function (req) {
  const out = await rep.cancelEdit(Number(req.params.id));
  await audit(req, 'cancel', 'replication_outbox', req.params.id, null);
  return out;
});
/** Figures for this server and every site, from the copies held here (last 30 days where it applies). */
r.get('/replication/summary', requirePerm('settings:read'), async function () { return rep.summary(); });

// ---------- site
r.get('/replication/upstream', requirePerm('settings:read'), async function () { return rep.status(); });
r.put('/replication/upstream', requirePerm('settings:write'), async function (req) {
  const out = await rep.configure(req.body || {});
  await audit(req, 'connect', 'replication', null, { url: out.url, site_code: out.site_code, fingerprint: out.fingerprint });
  return out;
});
r.post('/replication/upstream/enabled', requirePerm('settings:write'), async function (req) {
  const on = coerce('enabled', { type: 'bool', required: true }, (req.body || {}).enabled);
  const out = rep.setEnabled(on);
  await audit(req, on ? 'enable' : 'pause', 'replication', null, null);
  return out;
});
r.post('/replication/upstream/accept', requirePerm('settings:write'), async function (req) {
  const on = coerce('accept', { type: 'bool', required: true }, (req.body || {}).accept);
  const out = rep.setAccept(on);
  await audit(req, on ? 'accept_changes' : 'refuse_changes', 'replication', null, null);
  return out;
});
/** Changes received from the head office, newest first. */
r.get('/replication/upstream/received', requirePerm('settings:read'), async function () {
  const rows = await db.query('SELECT uid, tbl, op, row_id, status, message, result, note, received_at FROM replication_inbox ORDER BY received_at DESC, uid LIMIT 100');
  return { rows: rows.map(function (x) { const d = x.result ? JSON.parse(x.result) : {}; return Object.assign({}, x, { result: undefined, set: d.set || {}, conflicts: d.conflicts || [] }); }) };
});
r.post('/replication/upstream/run', requirePerm('settings:write'), async function (req) {
  const full = (req.body || {}).full === true;
  const out = await rep.runOnce(full ? 'full' : undefined);
  await audit(req, 'replicate', 'replication', null, { rows: out.rows, received: out.received, full: full });
  return out;
});
r.del('/replication/upstream', requirePerm('settings:write'), async function (req) {
  rep.disconnect();
  await audit(req, 'disconnect', 'replication', null, null);
  return { ok: true };
});

module.exports = { pub: pub, router: r };
