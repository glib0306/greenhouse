'use strict';
/**
 * Server-to-server replication, protocol 1 (schema and table list: replSchema.js).
 *
 * Site side (sender). An administrator enters the head office's https:// address, the fingerprint of its CA
 * certificate (read off the head-office screen) and the site code and token the head office issued. The CA
 * certificate is fetched once, its fingerprint compared, and from then on every request is verified against that
 * certificate only. Every few minutes (and on "Replicate now") the site sends:
 *   - a full copy (mode "full") the first time, after the change log was pruned past its cursor, after either
 *     database was restored from a backup, or when the head office asks for one; rows the full copy does not
 *     contain are then marked deleted at the head office;
 *   - otherwise the rows changed since its cursor (mode "changes"), latest version of each row, or a delete.
 * The cursor only advances when the head office has stored a batch, so a broken link loses nothing.
 *
 * Head-office side (receiver). POST /api/replication/hello and /api/replication/ingest authenticate the site by
 * its code and token (stored as SHA-256). Rows are kept as JSON in replica_rows; nothing a site sends is applied to
 * the head office's own tables.
 *
 * Back to the site (feature "edits"). The head office may change a site's master and planning records (replSchema
 * DOWN): the change is queued in replication_outbox with the values it saw ("base") and the new values ("set").
 * The site always opens the connection: each run it pulls the queue (POST /replication/pull), applies every change
 * in its own database and answers (POST /replication/ack) with applied, conflict, refused or error. A field is
 * written only if the site's value still equals the base or already equals the new value; if the site changed it
 * in the meantime the whole change is refused as a conflict and both values are reported (the site wins).
 * The site records every change id in replication_inbox in the same transaction, so a change delivered twice is
 * applied once. Applied changes enter the site's change log and come back to the head office with the next batch.
 */
const fs = require('fs');
const path = require('path');
const https = require('https');
const crypto = require('crypto');
const config = require('../config');
const db = require('../db');
const R = require('../replSchema');
const { HttpError } = require('./http');

const DIR = path.join(config.dataDir, 'replication');
const FILE = path.join(DIR, 'upstream.json');
const BATCH_BYTES = 900 * 1024;
const MAX_BATCHES = 400;

function sha(s) { return crypto.createHash('sha256').update(String(s)).digest('hex'); }
function newToken() { return crypto.randomBytes(24).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }
function hexOnly(fp) { return String(fp || '').replace(/[^0-9a-fA-F]/g, '').toUpperCase(); }
function pretty(hex) { return (hex.match(/.{2}/g) || []).join(':'); }
function derOf(pem) { return Buffer.from(String(pem).replace(/-----[^-]+-----/g, '').replace(/\s+/g, ''), 'base64'); }
function fingerprintOf(pem) { return crypto.createHash('sha256').update(derOf(pem)).digest('hex').toUpperCase(); }
function strip(t, row) { ((R.TABLES[t] || {}).hide || []).forEach(function (c) { delete row[c]; }); return row; }
async function maxSeq() { const x = await db.one('SELECT COALESCE(MAX(seq),0) AS s FROM sync_changes'); return Number(x.s); }
async function prunedUpto() { const x = await db.one("SELECT svalue FROM settings WHERE skey='sync.pruned_upto'"); return x ? Number(x.svalue) : 0; }
async function localTables() {
  const rows = await db.query("SELECT TABLE_NAME AS n FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND COLUMN_NAME='id'");
  const have = {}; rows.forEach(function (r) { have[r.n] = true; });
  return Object.keys(R.TABLES).filter(function (t) { return have[t]; });
}

// ======================================================================= head office (receiver)

/** The calling site, from X-Site-Code and "Authorization: Replica <token>". */
async function siteOf(req) {
  const code = String(req.headers['x-site-code'] || '').trim();
  const h = String(req.headers.authorization || '');
  const token = h.indexOf('Replica ') === 0 ? h.slice(8).trim() : '';
  if (!code || !token) throw new HttpError(401, 'unauthorized', 'Site code and replication token required');
  const l = await db.one('SELECT * FROM replication_links WHERE site_code=?', [code]);
  const ok = l && crypto.timingSafeEqual(Buffer.from(l.token_hash, 'hex'), Buffer.from(sha(token), 'hex'));
  if (!ok) throw new HttpError(401, 'unauthorized', 'Unknown site code or wrong replication token');
  if (l.status !== 'active') throw new HttpError(403, 'forbidden', 'This site has been revoked at the head office');
  const src = (req.body && req.body.source) || {};
  await db.query('UPDATE replication_links SET last_contact=NOW(), source_host=COALESCE(?, source_host), source_version=COALESCE(?, source_version) WHERE id=?',
    [src.host ? String(src.host).slice(0, 120) : null, src.version ? String(src.version).slice(0, 40) : null, l.id]);
  return l;
}

async function hello(req) {
  const l = await siteOf(req);
  if (Number((req.body || {}).protocol) !== R.PROTOCOL) throw new HttpError(400, 'protocol', 'Replication protocol ' + R.PROTOCOL + ' expected');
  return { ok: true, protocol: R.PROTOCOL, features: R.FEATURES, site_code: l.site_code, name: l.name, last_seq: Number(l.last_seq), generation: Number(l.generation), head_office: require('../brand').short,
    pending_edits: Number((await db.one("SELECT COUNT(*) AS n FROM replication_outbox WHERE link_id=? AND status IN ('pending','sent')", [l.id])).n) };
}

/** Stores rows [{ t, id, seq, row|null }] of one site, 200 per statement; unless forced, an older version never overwrites a newer one. */
async function upsertMany(linkId, gen, items, force) {
  for (let i = 0; i < items.length; i += 200) {
    const part = items.slice(i, i + 200);
    const vals = [], p = [];
    part.forEach(function (x) { vals.push('(?,?,?,?,?,?,?,NOW())'); p.push(linkId, x.t, x.id, x.seq, gen, x.row ? 0 : 1, x.row ? JSON.stringify(x.row) : null); });
    await db.query('INSERT INTO replica_rows (link_id, tbl, row_id, seq, generation, deleted, data, updated_at) VALUES ' + vals.join(',') + ' ON DUPLICATE KEY UPDATE ' + (force
      ? 'data=VALUES(data), deleted=VALUES(deleted), seq=VALUES(seq), generation=VALUES(generation), updated_at=NOW()'
      : 'data=IF(VALUES(seq) >= seq, VALUES(data), data), deleted=IF(VALUES(seq) >= seq, VALUES(deleted), deleted), generation=IF(VALUES(seq) >= seq, VALUES(generation), generation), updated_at=IF(VALUES(seq) >= seq, NOW(), updated_at), seq=GREATEST(seq, VALUES(seq))'), p);
  }
}

/** One batch from a site. Answers 409 "resync" when the site must send a full copy. */
async function ingest(req) {
  const l = await siteOf(req);
  const b = req.body || {};
  if (Number(b.protocol) !== R.PROTOCOL) throw new HttpError(400, 'protocol', 'Replication protocol ' + R.PROTOCOL + ' expected');
  const gen = Number(b.generation);
  if (!(Number.isInteger(gen) && gen > 0)) throw new HttpError(400, 'bad_request', 'generation must be a positive integer');
  const known = function (t) { if (!R.TABLES[t]) throw new HttpError(400, 'bad_request', 'Table not replicated: ' + t); return t; };
  if (b.mode === 'full') {
    if (l.full_gen !== null && Number(l.full_gen) !== gen && !b.start) throw new HttpError(409, 'resync', 'Another full copy is in progress; start again');
    if (b.start) await db.query('UPDATE replication_links SET full_gen=? WHERE id=?', [gen, l.id]);
    else if (l.full_gen === null) throw new HttpError(409, 'resync', 'No full copy in progress; start again');
    const rows = Array.isArray(b.rows) ? b.rows : [];
    const t = rows.length ? known(String(b.table)) : null;
    const seq = Number(b.upto) || 0;
    const items = rows.map(function (row) { if (!row || !(Number(row.id) > 0)) throw new HttpError(400, 'bad_request', 'Every row needs an id'); return { t: t, id: Number(row.id), seq: seq, row: row }; });
    await upsertMany(l.id, gen, items, true);
    if (rows.length) await db.query('UPDATE replication_links SET rows_received=rows_received+? WHERE id=?', [rows.length, l.id]);
    if (b.done) {
      const gone = await db.query('UPDATE replica_rows SET deleted=1, data=NULL, updated_at=NOW() WHERE link_id=? AND generation<>? AND deleted=0', [l.id, gen]);
      await db.query('UPDATE replication_links SET generation=?, full_gen=NULL, last_seq=?, last_full_at=NOW() WHERE id=?', [gen, seq, l.id]);
      return { ok: true, last_seq: seq, generation: gen, stored: rows.length, removed: gone.affectedRows };
    }
    return { ok: true, stored: rows.length };
  }
  if (b.mode !== 'changes') throw new HttpError(400, 'bad_request', 'mode must be full or changes');
  const since = Number(b.since), upto = Number(b.upto);
  if (gen !== Number(l.generation) || since > Number(l.last_seq)) throw new HttpError(409, 'resync', 'The head office needs a full copy from this site');
  const ch = Array.isArray(b.changes) ? b.changes : [];
  const items = ch.map(function (c) {
    const t = known(String(c.table)); const id = Number(c.id); const seq = Number(c.seq);
    if (!(id > 0 && seq > 0)) throw new HttpError(400, 'bad_request', 'Every change needs id and seq');
    return { t: t, id: id, seq: seq, row: c.op === 'delete' ? null : (c.row || null) };
  });
  await upsertMany(l.id, gen, items, false);
  await db.query('UPDATE replication_links SET last_seq=GREATEST(last_seq, ?), rows_received=rows_received+? WHERE id=?', [upto || since, ch.length, l.id]);
  return { ok: true, last_seq: Math.max(Number(l.last_seq), upto || since), stored: ch.length };
}

// ------------------------------------------------------------------ changes for a site (head office)

/** Values as both servers compare them: booleans as 1/0, numbers by value when either side is a number. */
function norm(v) { return v === true ? 1 : v === false ? 0 : v === undefined ? null : v; }
function same(a, b) {
  a = norm(a); b = norm(b);
  if (a === null || b === null) return a === b;
  if (typeof a === 'number' || typeof b === 'number') { const x = Number(a), y = Number(b); return String(a).trim() !== '' && String(b).trim() !== '' && Number.isFinite(x) && Number.isFinite(y) && Math.abs(x - y) < 1e-9; }
  return String(a) === String(b);
}
function checkSet(t, set) {
  if (!set || typeof set !== 'object' || Array.isArray(set)) throw new HttpError(400, 'bad_request', 'set must be an object of column: value');
  const out = {};
  Object.keys(set).forEach(function (k) {
    if (!R.editableColumn(t, k)) throw new HttpError(400, 'bad_request', 'Column ' + k + ' of ' + t + ' cannot be changed from the head office', { field: k });
    const v = set[k];
    if (!(v === null || typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean')) throw new HttpError(400, 'bad_request', 'Column ' + k + ': text, number, true/false or null only', { field: k });
    if (typeof v === 'string' && v.length > 4000) throw new HttpError(400, 'bad_request', 'Column ' + k + ': at most 4000 characters', { field: k });
    if (typeof v === 'number' && !Number.isFinite(v)) throw new HttpError(400, 'bad_request', 'Column ' + k + ': not a number', { field: k });
    out[k] = norm(v);
  });
  return out;
}

/** Queues a change to one of a site's records: { table, op: update|insert|delete, row_id, set, note }. */
async function queueEdit(linkId, input, userId) {
  const l = await db.one('SELECT id, site_code, status FROM replication_links WHERE id=?', [linkId]);
  if (!l) throw new HttpError(404, 'not_found', 'No such site');
  const t = String(input.table || '');
  if (!R.TABLES[t] || !R.TABLES[t].down) throw new HttpError(400, 'bad_request', 'Records of ' + (t || '?') + ' belong to the site and cannot be changed from the head office. Changeable: ' + R.DOWN.join(', '));
  const op = String(input.op || '');
  if (['update', 'insert', 'delete'].indexOf(op) < 0) throw new HttpError(400, 'bad_request', 'op must be update, insert or delete');
  let set = op === 'delete' ? {} : checkSet(t, input.set);
  const note = input.note ? String(input.note).slice(0, 200) : null;
  let rowId = null, base = {};
  if (op !== 'insert') {
    rowId = Number(input.row_id);
    if (!(Number.isInteger(rowId) && rowId > 0)) throw new HttpError(400, 'bad_request', 'row_id required');
    const rr = await db.one('SELECT data FROM replica_rows WHERE link_id=? AND tbl=? AND row_id=? AND deleted=0', [l.id, t, rowId]);
    if (!rr) throw new HttpError(404, 'not_found', 'This record is not in the copy of ' + l.site_code + ' (deleted at the site, or not sent yet)');
    const busy = await db.one("SELECT id FROM replication_outbox WHERE link_id=? AND tbl=? AND row_id=? AND status IN ('pending','sent') LIMIT 1", [l.id, t, rowId]);
    if (busy) throw new HttpError(409, 'pending', 'A change to this record is still waiting for the site; cancel it or wait until the site has answered');
    const cur = JSON.parse(rr.data);
    if (op === 'update') {
      Object.keys(set).forEach(function (k) { if (!(k in cur)) throw new HttpError(400, 'bad_request', 'The site does not send column ' + k + ' of ' + t, { field: k }); });
      Object.keys(set).forEach(function (k) { if (same(cur[k], set[k])) delete set[k]; else base[k] = cur[k] === undefined ? null : cur[k]; });
      if (!Object.keys(set).length) throw new HttpError(400, 'bad_request', 'Nothing changed');
    } else {
      Object.keys(cur).forEach(function (k) { if (R.editableColumn(t, k)) base[k] = cur[k]; });
    }
  } else {
    if (!Object.keys(set).length) throw new HttpError(400, 'bad_request', 'A new record needs at least one value');
    const any = await db.one('SELECT data FROM replica_rows WHERE link_id=? AND tbl=? AND deleted=0 LIMIT 1', [l.id, t]);
    if (any) { const cols = JSON.parse(any.data); Object.keys(set).forEach(function (k) { if (!(k in cols)) throw new HttpError(400, 'bad_request', 'The site does not send column ' + k + ' of ' + t, { field: k }); }); }
  }
  const uid = crypto.randomBytes(16).toString('hex');
  const ins = await db.query('INSERT INTO replication_outbox (link_id, uid, tbl, op, row_id, base, set_data, note, created_by) VALUES (?,?,?,?,?,?,?,?,?)',
    [l.id, uid, t, op, rowId, JSON.stringify(base), JSON.stringify(set), note, userId || null]);
  return { id: ins.insertId, uid: uid, site_code: l.site_code, table: t, op: op, row_id: rowId, base: base, set: set, status: 'pending' };
}

/** The site fetches its queued changes, oldest first; a change stays "sent" until the site answers. */
async function pull(req) {
  const l = await siteOf(req);
  const rows = await db.query("SELECT id, uid, tbl, op, row_id, base, set_data, note FROM replication_outbox WHERE link_id=? AND status IN ('pending','sent') ORDER BY id LIMIT 100", [l.id]);
  if (rows.length) await db.query("UPDATE replication_outbox SET status='sent', sent_at=COALESCE(sent_at, NOW()) WHERE id IN (?) AND status='pending'", [rows.map(function (r) { return r.id; })]);
  return { ops: rows.map(function (r) { return { uid: r.uid, table: r.tbl, op: r.op, row_id: r.row_id, base: JSON.parse(r.base || '{}'), set: JSON.parse(r.set_data || '{}'), note: r.note }; }) };
}

/** The site's answers; a change already answered (or cancelled) keeps its first answer. */
async function ack(req) {
  const l = await siteOf(req);
  const res = Array.isArray((req.body || {}).results) ? req.body.results : [];
  let n = 0;
  for (const x of res.slice(0, 500)) {
    const st = String(x.status || '');
    if (['applied', 'conflict', 'refused', 'error'].indexOf(st) < 0) continue;
    const detail = { message: x.message ? String(x.message).slice(0, 300) : null, conflicts: Array.isArray(x.conflicts) ? x.conflicts.slice(0, 100) : undefined, changed: x.changed };
    const u = await db.query("UPDATE replication_outbox SET status=?, result=?, result_row_id=?, done_at=NOW() WHERE link_id=? AND uid=? AND status IN ('pending','sent')",
      [st, JSON.stringify(detail), Number(x.row_id) > 0 ? Number(x.row_id) : null, l.id, String(x.uid || '')]);
    n += u.affectedRows;
  }
  return { ok: true, recorded: n };
}

async function listEdits(q) {
  const where = [], p = [];
  if (q.link_id) { where.push('o.link_id=?'); p.push(Number(q.link_id)); }
  if (q.status === 'open') where.push("o.status IN ('pending','sent')");
  else if (q.status) { where.push('o.status=?'); p.push(String(q.status)); }
  const rows = await db.query('SELECT o.id, o.uid, o.link_id, l.site_code, o.tbl, o.op, o.row_id, o.base, o.set_data, o.note, o.status, o.result, o.result_row_id, o.created_at, o.sent_at, o.done_at, u.username AS created_by ' +
    'FROM replication_outbox o JOIN replication_links l ON l.id=o.link_id LEFT JOIN users u ON u.id=o.created_by' + (where.length ? ' WHERE ' + where.join(' AND ') : '') + ' ORDER BY o.id DESC LIMIT 200', p);
  return rows.map(function (r) { return Object.assign({}, r, { base: JSON.parse(r.base || '{}'), set: JSON.parse(r.set_data || '{}'), set_data: undefined, result: r.result ? JSON.parse(r.result) : null }); });
}
async function cancelEdit(id) {
  const u = await db.query("UPDATE replication_outbox SET status='cancelled', done_at=NOW() WHERE id=? AND status='pending'", [id]);
  if (!u.affectedRows) {
    const x = await db.one('SELECT status FROM replication_outbox WHERE id=?', [id]);
    if (!x) throw new HttpError(404, 'not_found', 'No such change');
    throw new HttpError(409, 'not_pending', x.status === 'sent' ? 'The site has already fetched this change; wait for its answer' : 'This change is already ' + x.status);
  }
  return { ok: true };
}

// ------------------------------------------------------------------ cross-site summary (head office)
const DAY30 = function () { return db.formatDate(new Date(Date.now() - 30 * 86400e3)).slice(0, 10); };
/** The same figures from the local tables (this server) or from one site's replica rows. */
async function figures(linkId) {
  const local = linkId === null;
  const f = function (c) { return local ? '`' + c + '`' : "JSON_UNQUOTE(JSON_EXTRACT(data, '$." + c + "'))"; };
  const from = function (t) { return local ? '`' + t + '` WHERE 1=1' : 'replica_rows WHERE link_id=' + Number(linkId) + " AND tbl='" + t + "' AND deleted=0"; };
  const one = async function (sql, p) { try { const r = await db.one(sql, p || []); return r ? Number(r.v || 0) : 0; } catch (e) { return null; } };
  // Money in each site's base currency: document amount x its rate (1 for rows from before currencies)
  const rate = function () { return 'COALESCE(NULLIF(' + f('fx_rate') + ", 'null'), 1)"; };
  const d30 = DAY30();
  return {
    greenhouses: await one('SELECT COUNT(*) AS v FROM ' + from('greenhouses')),
    active_batches: await one('SELECT COUNT(*) AS v FROM ' + from('batches') + ' AND ' + f('status') + " IN ('in_progress','on_hold','planned','growing')"),
    harvest_kg_30d: await one('SELECT COALESCE(SUM(' + f('quantity_kg') + '),0) AS v FROM ' + from('harvest_records') + ' AND LEFT(' + f('harvested_on') + ',10) >= ?', [d30]),
    sales_30d: await one('SELECT COALESCE(SUM(' + f('total') + ' * ' + rate() + '),0) AS v FROM ' + from('sales_orders') + ' AND LEFT(' + f('order_date') + ",10) >= ? AND " + f('status') + " NOT IN ('cancelled','draft')", [d30]),
    open_orders: await one('SELECT COUNT(*) AS v FROM ' + from('sales_orders') + ' AND ' + f('status') + " IN ('confirmed','in_production','ready','partially_delivered')"),
    receivables: await one('SELECT COALESCE(SUM((' + f('total') + ' - ' + f('paid_amount') + ') * ' + rate() + '),0) AS v FROM ' + from('invoices') + ' AND ' + f('kind') + "='ar' AND " + f('status') + " IN ('open','partial','overdue')"),
    active_alarms: await one('SELECT COUNT(*) AS v FROM ' + from('alarms') + ' AND ' + f('status') + " IN ('active','acknowledged')"),
    open_ncrs: await one('SELECT COUNT(*) AS v FROM ' + from('ncrs') + ' AND ' + f('status') + " <> 'closed'")
  };
}
async function summary() {
  const links = await db.query('SELECT id, site_code, name, status, last_contact, last_full_at, last_seq FROM replication_links ORDER BY site_code');
  const rows = [{ site_code: null, name: 'This server', local: true, figures: await figures(null) }];
  for (const l of links) rows.push({ site_code: l.site_code, name: l.name, status: l.status, last_contact: l.last_contact, figures: await figures(l.id) });
  const total = {};
  rows.forEach(function (r) { Object.keys(r.figures).forEach(function (k) { total[k] = Math.round(((total[k] || 0) + (r.figures[k] || 0)) * 100) / 100; }); });
  return { since: DAY30(), rows: rows, total: total };
}

// ======================================================================= site (sender)

function load() { try { return JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch (e) { return null; } }
function save(cfg) { fs.mkdirSync(DIR, { recursive: true }); fs.writeFileSync(FILE, JSON.stringify(cfg, null, 1), { mode: 0o600 }); }
function publicView(cfg) {
  if (!cfg) return { configured: false };
  return { configured: true, url: cfg.url, site_code: cfg.site_code, fingerprint: pretty(cfg.fingerprint), head_office: cfg.head_office || null, link_name: cfg.link_name || null,
    cursor: cfg.cursor, generation: cfg.generation, interval_min: cfg.interval_min, enabled: cfg.enabled !== false, accept_down: cfg.accept_down !== false,
    last_ok_at: cfg.last_ok_at || null, last_error: cfg.last_error || null, last_error_at: cfg.last_error_at || null, last_result: cfg.last_result || null };
}
function parseUrl(u) {
  let x;
  try { x = new URL(String(u || '').trim()); } catch (e) { throw new HttpError(400, 'bad_request', 'Head-office address must look like https://192.168.1.10:48621'); }
  if (x.protocol !== 'https:') throw new HttpError(400, 'bad_request', 'Replication uses https:// only');
  if (x.pathname !== '/' && x.pathname !== '') throw new HttpError(400, 'bad_request', 'Give the server address only, without a path');
  return x.protocol + '//' + x.host;
}

/** HTTPS request to the head office; `ca` pins its certificate authority (null only to fetch the CA itself). */
function request(base, method, p, body, ca, headers) {
  return new Promise(function (resolve, reject) {
    const u = new URL(base + p);
    const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const opts = { method: method, hostname: u.hostname, port: u.port || 443, path: u.pathname + u.search, timeout: 30000,
      headers: Object.assign({ Accept: 'application/json' }, data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {}, headers || {}) };
    if (ca) { opts.ca = ca; opts.rejectUnauthorized = true; opts.checkServerIdentity = function () { return undefined; }; } // chain must lead to the pinned CA; the address may be any of the head office's
    else opts.rejectUnauthorized = false;
    const rq = https.request(opts, function (res) {
      const chunks = []; res.on('data', function (c) { chunks.push(c); });
      res.on('end', function () { const s = Buffer.concat(chunks).toString('utf8'); let j = null; try { j = JSON.parse(s); } catch (e) { j = null; } resolve({ status: res.statusCode, body: j, text: s }); });
    });
    rq.on('timeout', function () { rq.destroy(new Error('No answer from the head office within 30 s')); });
    rq.on('error', function (e) { reject(new Error(/self signed|unable to verify|certificate/i.test(e.message) ? 'The head office certificate does not match the pinned CA (' + e.message + ')' : e.message)); });
    if (data) rq.write(data); rq.end();
  });
}
function call(cfg, p, body) {
  return request(cfg.url, 'POST', '/api/replication/' + p, Object.assign({ protocol: R.PROTOCOL, source: { host: require('os').hostname(), version: require('../brand').version } }, body),
    cfg.ca_pem, { Authorization: 'Replica ' + cfg.token, 'X-Site-Code': cfg.site_code }).then(function (r) {
    if (r.status >= 200 && r.status < 300) return r.body;
    const e = new Error((r.body && r.body.message) || ('Head office answered HTTP ' + r.status));
    e.status = r.status; e.code = r.body && r.body.error; throw e;
  });
}

/** Connects this site to a head office: pins its CA by fingerprint, checks the code and token. */
async function configure(input) {
  const url = parseUrl(input.url);
  const fp = hexOnly(input.fingerprint);
  if (fp.length !== 64) throw new HttpError(400, 'bad_request', 'The CA fingerprint has 32 pairs of characters (SHA-256), as shown on the head-office server');
  const code = String(input.site_code || '').trim();
  if (!/^[A-Za-z0-9_.-]{2,40}$/.test(code)) throw new HttpError(400, 'bad_request', 'Site code: 2-40 letters, digits, _ . -');
  const token = String(input.token || '').trim();
  if (token.length < 20) throw new HttpError(400, 'bad_request', 'Paste the replication token issued by the head office');
  const interval = input.interval_min === undefined ? 5 : Number(input.interval_min);
  if (!(Number.isInteger(interval) && interval >= 1 && interval <= 1440)) throw new HttpError(400, 'bad_request', 'interval_min: 1-1440 minutes');
  let ca;
  try { ca = await request(url, 'GET', '/api/tls/ca.crt', undefined, null); } catch (e) { throw new HttpError(502, 'unreachable', 'Head office not reachable: ' + e.message); }
  if (ca.status !== 200 || !/BEGIN CERTIFICATE/.test(ca.text)) throw new HttpError(502, 'unreachable', 'The head office did not provide its CA certificate (HTTP ' + ca.status + ')');
  const got = fingerprintOf(ca.text);
  if (got !== fp) throw new HttpError(400, 'fingerprint_mismatch', 'The CA fingerprint of ' + url + ' is ' + pretty(got) + ', not the one entered. Do not connect: check the address and the fingerprint shown on the head-office server.');
  const prev = load();
  const same = prev && prev.url === url && prev.site_code === code && prev.fingerprint === fp;
  const cfg = { url: url, fingerprint: fp, ca_pem: ca.text, site_code: code, token: token, interval_min: interval, enabled: true,
    cursor: same ? prev.cursor : null, generation: same ? prev.generation : 0, accept_down: prev && prev.accept_down === false ? false : true };
  let h;
  try { h = await call(cfg, 'hello', {}); } catch (e) { throw new HttpError(e.status === 401 || e.status === 403 ? 400 : 502, 'hello_failed', 'Head office refused the connection: ' + e.message); }
  cfg.head_office = h.head_office; cfg.link_name = h.name;
  save(cfg);
  return publicView(cfg);
}

function changesSince(since, tables, limit) {
  return db.query('SELECT tbl, row_id, MAX(seq) AS seq FROM sync_changes WHERE seq > ? AND tbl IN (?) GROUP BY tbl, row_id ORDER BY seq LIMIT ' + limit, [since, tables]);
}
/** Splits items into batches of at most BATCH_BYTES of JSON. */
function chunks(items) {
  const out = []; let cur = [], size = 0;
  items.forEach(function (x) { const n = JSON.stringify(x).length + 1; if (cur.length && size + n > BATCH_BYTES) { out.push(cur); cur = []; size = 0; } cur.push(x); size += n; });
  if (cur.length) out.push(cur);
  return out;
}

async function sendFull(cfg, why) {
  const tables = await localTables();
  const gen = (Number(cfg.generation) || 0) + 1;
  const upto = await maxSeq();
  let rows = 0, batches = 0, first = true;
  for (const t of tables) {
    let after = 0;
    for (;;) {
      const page = await db.query('SELECT * FROM `' + t + '` WHERE id > ? ORDER BY id LIMIT 1000', [after]);
      if (!page.length) break;
      after = page[page.length - 1].id;
      for (const part of chunks(page.map(function (r) { return strip(t, r); }))) {
        await call(cfg, 'ingest', { mode: 'full', start: first, generation: gen, table: t, rows: part, upto: upto });
        first = false; rows += part.length; batches++;
      }
      if (page.length < 1000) break;
    }
  }
  const end = await call(cfg, 'ingest', { mode: 'full', start: first, generation: gen, rows: [], upto: upto, done: true });
  cfg.generation = gen; cfg.cursor = upto; save(cfg);
  return { mode: 'full', reason: why, rows: rows, batches: batches + 1, removed: end.removed || 0, cursor: upto };
}

async function sendChanges(cfg) {
  const tables = (await localTables()).filter(function (t) { return !R.TABLES[t].rollup; });
  let sent = 0, batches = 0;
  for (let i = 0; i < MAX_BATCHES; i++) {
    const keys = await changesSince(cfg.cursor, tables, 500);
    if (!keys.length) break;
    const byTbl = {}; keys.forEach(function (k) { (byTbl[k.tbl] = byTbl[k.tbl] || []).push(k.row_id); });
    const rows = {};
    for (const t of Object.keys(byTbl)) (await db.query('SELECT * FROM `' + t + '` WHERE id IN (?)', [byTbl[t]])).forEach(function (x) { rows[t + ':' + x.id] = strip(t, x); });
    const changes = keys.map(function (k) { const row = rows[k.tbl + ':' + k.row_id]; return row ? { seq: Number(k.seq), table: k.tbl, op: 'upsert', id: k.row_id, row: row } : { seq: Number(k.seq), table: k.tbl, op: 'delete', id: k.row_id }; });
    for (const part of chunks(changes)) {
      const upto = part[part.length - 1].seq;
      await call(cfg, 'ingest', { mode: 'changes', generation: cfg.generation, since: cfg.cursor, upto: upto, changes: part });
      cfg.cursor = upto; save(cfg); sent += part.length; batches++;
    }
    if (keys.length < 500) break;
  }
  return { mode: 'changes', rows: sent, batches: batches, cursor: cfg.cursor };
}

/** Daily roll-ups (no change log): the last 3 days of each, every run. */
async function sendRollups(cfg) {
  const tables = (await localTables()).filter(function (t) { return R.TABLES[t].rollup; });
  const from = db.formatDate(new Date(Date.now() - 3 * 86400e3)).slice(0, 10);
  const seq = Math.max(1, Number(cfg.cursor) || 0);
  let sent = 0;
  for (const t of tables) {
    const rows = await db.query('SELECT * FROM `' + t + '` WHERE `' + R.TABLES[t].rollup + '` >= ? ORDER BY id', [from]);
    for (const part of chunks(rows.map(function (r) { return { seq: seq, table: t, op: 'upsert', id: r.id, row: strip(t, r) }; }))) {
      await call(cfg, 'ingest', { mode: 'changes', generation: cfg.generation, since: cfg.cursor, upto: cfg.cursor, changes: part });
      sent += part.length;
    }
  }
  return { mode: 'daily', rows: sent };
}

// ------------------------------------------------------------------ changes from the head office (site)

/** Applies one change inside a transaction (c); returns the answer for the head office. */
async function applyOne(c, op) {
  const t = String(op.table || '');
  if (!R.TABLES[t] || !R.TABLES[t].down) return { status: 'refused', message: 'This site does not let the head office change ' + t };
  const cols = {};
  (await c.query('SELECT COLUMN_NAME AS n FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=?', [t])).forEach(function (x) { cols[x.n] = true; });
  if (!cols.id) return { status: 'refused', message: 'Table ' + t + ' does not exist on this site' };
  const set = op.set && typeof op.set === 'object' ? op.set : {}, base = op.base && typeof op.base === 'object' ? op.base : {};
  const keys = Object.keys(set);
  for (const k of keys) {
    if (!R.editableColumn(t, k)) return { status: 'refused', message: 'Column ' + k + ' of ' + t + ' cannot be changed from the head office' };
    if (!cols[k]) return { status: 'error', message: 'Column ' + k + ' does not exist in ' + t + ' on this site' };
    const v = set[k]; if (!(v === null || typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean')) return { status: 'error', message: 'Column ' + k + ': unsupported value' };
  }
  const vals = keys.map(function (k) { return norm(set[k]); });
  if (op.op === 'insert') {
    if (!keys.length) return { status: 'error', message: 'Nothing to insert' };
    const r = await c.query('INSERT INTO `' + t + '` (' + keys.map(function (k) { return '`' + k + '`'; }).join(',') + ') VALUES (?)', [vals]);
    return { status: 'applied', row_id: r.insertId, changed: keys.length };
  }
  const id = Number(op.row_id);
  if (!(id > 0)) return { status: 'error', message: 'row_id missing' };
  const row = (await c.query('SELECT * FROM `' + t + '` WHERE id=? FOR UPDATE', [id]))[0];
  if (op.op === 'delete') {
    if (!row) return { status: 'applied', row_id: id, changed: 0, message: 'Already deleted at the site' };
    const conflicts = Object.keys(base).filter(function (k) { return k in row && !same(row[k], base[k]); }).map(function (k) { return { field: k, head_office_saw: base[k], site: row[k] }; });
    if (conflicts.length) return { status: 'conflict', row_id: id, conflicts: conflicts, message: 'Changed at the site since the head office saw it; not deleted' };
    await c.query('DELETE FROM `' + t + '` WHERE id=?', [id]);
    return { status: 'applied', row_id: id, changed: 1 };
  }
  if (op.op !== 'update') return { status: 'error', message: 'Unknown operation ' + op.op };
  if (!row) return { status: 'conflict', row_id: id, conflicts: [], message: 'Deleted at the site' };
  const write = {}, conflicts = [];
  keys.forEach(function (k) {
    if (same(row[k], set[k])) return;                               // already the new value
    if (same(row[k], k in base ? base[k] : null)) write[k] = norm(set[k]); // unchanged at the site: take the head office's value
    else conflicts.push({ field: k, head_office_saw: k in base ? base[k] : null, head_office_new: set[k], site: row[k] });
  });
  if (conflicts.length) return { status: 'conflict', row_id: id, conflicts: conflicts, message: 'Changed at the site since the head office saw it; nothing applied' };
  const w = Object.keys(write);
  if (w.length) await c.query('UPDATE `' + t + '` SET ' + w.map(function (k) { return '`' + k + '`=?'; }).join(', ') + ' WHERE id=?', w.map(function (k) { return write[k]; }).concat([id]));
  return { status: 'applied', row_id: id, changed: w.length };
}

/** Applies changes received from the head office, each once (replication_inbox), and returns the answers. */
async function applyEdits(cfg, ops) {
  const out = [];
  for (const op of ops) {
    const uid = String(op.uid || '');
    if (!/^[0-9a-f]{32}$/.test(uid)) continue;
    const had = await db.one('SELECT status, row_id, message, result FROM replication_inbox WHERE uid=?', [uid]);
    if (had) { out.push(Object.assign({ uid: uid }, had.result ? JSON.parse(had.result) : {}, { status: had.status, row_id: had.row_id })); continue; }
    const record = function (c, res) {
      return c.query('INSERT IGNORE INTO replication_inbox (uid, tbl, op, row_id, status, message, result, note) VALUES (?,?,?,?,?,?,?,?)',
        [uid, String(op.table || '').slice(0, 40), String(op.op || '').slice(0, 8), Number(res.row_id || op.row_id) || null, res.status, res.message ? String(res.message).slice(0, 300) : null,
          JSON.stringify({ message: res.message || null, conflicts: res.conflicts, changed: res.changed, set: op.set }), op.note ? String(op.note).slice(0, 200) : null]);
    };
    let res;
    if (cfg.accept_down === false) { res = { status: 'refused', message: 'This site does not accept changes from the head office' }; await record(db, res); }
    else {
      try { res = await db.transaction(async function (c) { const r = await applyOne(c, op); await record(c, r); return r; }); }
      catch (e) { res = { status: 'error', message: /foreign key/i.test(e.message) ? 'Still used by other records at the site (' + e.message.slice(0, 160) + ')' : e.message.slice(0, 300) }; await record(db, res); }
      if (res.status === 'applied') await require('./auth').audit({ user: { id: null, username: 'head office' }, ip: null }, 'replicated_' + op.op, String(op.table), res.row_id || null, { uid: uid, set: op.set, note: op.note || undefined });
    }
    out.push(Object.assign({ uid: uid }, res));
  }
  return out;
}

async function receiveEdits(cfg) {
  const tally = { mode: 'received', rows: 0, applied: 0, conflict: 0, refused: 0, error: 0 };
  for (let i = 0; i < 20; i++) {
    const p = await call(cfg, 'pull', {});
    const ops = (p && p.ops) || [];
    if (!ops.length) break;
    const res = await applyEdits(cfg, ops);
    await call(cfg, 'ack', { results: res });
    res.forEach(function (r) { tally.rows++; tally[r.status] = (tally[r.status] || 0) + 1; });
    if (ops.length < 100) break;
  }
  return tally;
}

let running = null;
/** One replication run (scheduler or "Replicate now"). Never runs twice at the same time. */
function runOnce(force) {
  if (running) return running;
  running = (async function () {
    const cfg = load();
    if (!cfg) throw new HttpError(409, 'not_configured', 'This server is not connected to a head office');
    const t0 = Date.now();
    try {
      const h = await call(cfg, 'hello', {});
      const out = [];
      if ((h.features || []).indexOf('edits') >= 0) out.push(await receiveEdits(cfg)); // first, so what was applied goes back in this same run
      const top = await maxSeq(), pr = await prunedUpto();
      let why = null;
      if (cfg.cursor === null || cfg.cursor === undefined) why = 'first copy';
      else if (force === 'full') why = 'requested';
      else if (Number(h.generation) !== Number(cfg.generation)) why = 'head office has a different copy';
      else if (cfg.cursor > top) why = 'this database was restored from a backup';
      else if (Number(h.last_seq) > cfg.cursor) why = 'head office is ahead of this site';
      else if (Number(h.last_seq) < cfg.cursor) { cfg.cursor = Number(h.last_seq); } // head office lost recent batches: send them again
      if (!why && cfg.cursor < pr) why = 'change log pruned past the last copy';
      if (why) out.push(await sendFull(cfg, why));
      try { out.push(await sendChanges(cfg)); }
      catch (e) { if (e.code !== 'resync') throw e; out.push(await sendFull(cfg, 'head office asked for a full copy')); out.push(await sendChanges(cfg)); }
      out.push(await sendRollups(cfg));
      const res = { ok: true, at: db.now(), ms: Date.now() - t0, steps: out, rows: out.reduce(function (s, x) { return s + (x.mode === 'received' ? 0 : x.rows); }, 0), received: out.filter(function (x) { return x.mode === 'received'; }).reduce(function (s, x) { return s + x.rows; }, 0) };
      cfg.last_ok_at = res.at; cfg.last_error = null; cfg.last_result = res; save(cfg);
      return res;
    } catch (e) {
      cfg.last_error = e.message; cfg.last_error_at = db.now(); save(cfg);
      throw e instanceof HttpError ? e : new HttpError(502, 'replication_failed', e.message);
    }
  })();
  running.then(function () { running = null; }, function () { running = null; });
  return running;
}

let lastTick = 0;
/** Called every minute by the server scheduler. */
async function tick() {
  const cfg = load();
  if (!cfg || cfg.enabled === false) return null;
  if (Date.now() - lastTick < (Number(cfg.interval_min) || 5) * 60e3 - 5e3) return null;
  lastTick = Date.now();
  try { return await runOnce(); } catch (e) { console.error('[replication] ' + e.message); return null; }
}

function disconnect() { try { fs.unlinkSync(FILE); } catch (e) { /* not configured */ } }
function setAccept(on) { const cfg = load(); if (!cfg) throw new HttpError(409, 'not_configured', 'Not connected to a head office'); cfg.accept_down = !!on; save(cfg); return publicView(cfg); }
function setEnabled(on) { const cfg = load(); if (!cfg) throw new HttpError(409, 'not_configured', 'Not connected to a head office'); cfg.enabled = !!on; save(cfg); return publicView(cfg); }

module.exports = { hello: hello, ingest: ingest, pull: pull, ack: ack, queueEdit: queueEdit, listEdits: listEdits, cancelEdit: cancelEdit, setAccept: setAccept, same: same, summary: summary, figures: figures, configure: configure, runOnce: runOnce, tick: tick, status: function () { return publicView(load()); },
  disconnect: disconnect, setEnabled: setEnabled, newToken: newToken, sha: sha, pretty: pretty, fingerprintOf: fingerprintOf };
