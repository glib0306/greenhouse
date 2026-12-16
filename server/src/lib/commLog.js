'use strict';
/**
 * Device communication log: the last exchanges with each device (reads, writes, pushes), in memory.
 * Each entry: at (ISO), dir ('read' | 'write' | 'push'), ok, ms, detail (readings or command) and error.
 * Used to diagnose a field device from Equipment -> device -> Communication without a packet sniffer.
 * Kept per device as a ring of PER_DEVICE entries in memory (starts empty after a restart).
 *
 * Stored history (SRS IOT-010), written in batches every 15 s once start() has run:
 *   device_comm_events  failures and recoveries. At most one failure row per device and minute; a row's `repeats` is
 *                       the number of failures it stands for (itself plus the ones folded into it). A recovery row is
 *                       written on the first success after failures, with the number of failures in a row.
 *   device_comm_hourly  per device and hour: successes, failures, mean response time.
 * Both are purged after retention.days (at least 30), checked once a day.
 */
const PER_DEVICE = 100;
const logs = new Map(); // device id -> { entries: [], ok, fail, ms_sum, n_ms, last_ok, last_fail, since }

const T = ' ENGINE=InnoDB DEFAULT CHARSET=utf8mb4';
const TABLES = [
  { name: 'device_comm_events', ddl: 'CREATE TABLE IF NOT EXISTS device_comm_events (id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY, device_id INT UNSIGNED NOT NULL, at DATETIME NOT NULL, kind VARCHAR(10) NOT NULL, dir VARCHAR(6) NULL, protocol VARCHAR(20) NULL, ms DECIMAL(9,1) NULL, repeats INT NOT NULL DEFAULT 1, detail VARCHAR(300) NULL, error VARCHAR(300) NULL, KEY idx_dce_dev (device_id, at), KEY idx_dce_at (at))' + T },
  { name: 'device_comm_hourly', ddl: 'CREATE TABLE IF NOT EXISTS device_comm_hourly (device_id INT UNSIGNED NOT NULL, hour DATETIME NOT NULL, ok INT NOT NULL DEFAULT 0, fail INT NOT NULL DEFAULT 0, ms_sum DECIMAL(14,1) NOT NULL DEFAULT 0, n_ms INT NOT NULL DEFAULT 0, PRIMARY KEY (device_id, hour), KEY idx_dch_hour (hour))' + T }
];
const ERROR_GAP_MS = 60000; // one stored failure per device and minute
const MAX_QUEUE = 5000;
let queue = [];            // event rows waiting for the next flush
const hourly = new Map();   // 'id|YYYY-MM-DD HH:00:00' -> { ok, fail, ms_sum, n_ms }
let persisting = false;
const pad = function (n) { return (n < 10 ? '0' : '') + n; };
const local = function (t) { return t.getFullYear() + '-' + pad(t.getMonth() + 1) + '-' + pad(t.getDate()) + ' ' + pad(t.getHours()) + ':' + pad(t.getMinutes()) + ':' + pad(t.getSeconds()); };

function slot(id) {
  let s = logs.get(String(id));
  if (!s) { s = { entries: [], ok: 0, fail: 0, ms_sum: 0, n_ms: 0, last_ok: null, last_fail: null, since: new Date().toISOString() }; logs.set(String(id), s); }
  return s;
}

/** Short text of readings: "temperature=21.4 °C, humidity=63 %" (at most 6). */
function summarize(readings) {
  if (!Array.isArray(readings)) return null;
  const parts = readings.slice(0, 6).map(function (r) { return r.metric + '=' + (typeof r.value === 'number' ? Math.round(r.value * 1000) / 1000 : String(r.value)) + (r.unit ? ' ' + r.unit : ''); });
  return parts.join(', ') + (readings.length > 6 ? ' (+' + (readings.length - 6) + ')' : '');
}

function record(id, e) {
  if (id === undefined || id === null) return;
  const s = slot(id);
  const at = new Date().toISOString();
  const entry = { at: at, dir: e.dir, ok: !!e.ok, ms: e.ms === undefined || e.ms === null ? null : Math.round(e.ms * 10) / 10, protocol: e.protocol || null, detail: e.detail ? String(e.detail).slice(0, 300) : null, error: e.error ? String(e.error).slice(0, 300) : null };
  s.entries.push(entry);
  if (s.entries.length > PER_DEVICE) s.entries.splice(0, s.entries.length - PER_DEVICE);
  if (entry.ok) { s.ok++; s.last_ok = at; } else { s.fail++; s.last_fail = at; }
  if (entry.ms !== null) { s.ms_sum += entry.ms; s.n_ms++; }
  if (persisting) persist(id, s, entry);
}

/** Queue the stored history of one exchange (failures, recoveries, hourly counters). */
function persist(id, s, e) {
  const now = new Date(); const ts = local(now); const key = id + '|' + ts.slice(0, 13) + ':00:00';
  const h = hourly.get(key) || { ok: 0, fail: 0, ms_sum: 0, n_ms: 0 }; hourly.set(key, h);
  if (e.ok) h.ok++; else h.fail++;
  if (e.ms !== null) { h.ms_sum += e.ms; h.n_ms++; }
  if (queue.length >= MAX_QUEUE) return;
  if (!e.ok) {
    s.consec = (s.consec || 0) + 1; s.folded = (s.folded || 0) + 1;
    if (!s.lastStoredErr || now - s.lastStoredErr >= ERROR_GAP_MS) {
      queue.push([Number(id), ts, 'error', e.dir, e.protocol, e.ms, s.folded, e.detail, e.error]);
      s.lastStoredErr = now; s.folded = 0;
    }
  } else if (s.consec) {
    queue.push([Number(id), ts, 'recovered', e.dir, e.protocol, e.ms, s.consec, 'ok after ' + s.consec + ' failure' + (s.consec === 1 ? '' : 's'), null]);
    s.consec = 0; s.folded = 0; s.lastStoredErr = null;
  }
}

/** Multi-row INSERT in chunks of 300 (the pool takes flat parameter lists only). */
async function insertRows(db, head, rows, tail) {
  for (let i = 0; i < rows.length; i += 300) {
    const part = rows.slice(i, i + 300); const ph = '(' + part[0].map(function () { return '?'; }).join(',') + ')';
    await db.query(head + ' VALUES ' + part.map(function () { return ph; }).join(',') + (tail || ''), [].concat.apply([], part));
  }
}

async function flush() {
  const db = require('../db');
  const rows = queue; queue = [];
  if (rows.length) await insertRows(db, 'INSERT INTO device_comm_events (device_id, at, kind, dir, protocol, ms, repeats, detail, error)', rows);
  if (hourly.size) {
    const hs = []; hourly.forEach(function (v, k) { const p = k.split('|'); hs.push([Number(p[0]), p[1], v.ok, v.fail, Math.round(v.ms_sum * 10) / 10, v.n_ms]); }); hourly.clear();
    await insertRows(db, 'INSERT INTO device_comm_hourly (device_id, hour, ok, fail, ms_sum, n_ms)', hs, ' ON DUPLICATE KEY UPDATE ok=ok+VALUES(ok), fail=fail+VALUES(fail), ms_sum=ms_sum+VALUES(ms_sum), n_ms=n_ms+VALUES(n_ms)');
  }
  return { events: rows.length };
}

let lastPurge = 0;
async function purge(force) {
  if (!force && Date.now() - lastPurge < 86400000) return null;
  lastPurge = Date.now();
  const db = require('../db');
  const row = await db.one("SELECT svalue FROM settings WHERE skey='retention.days'");
  const days = Math.max(30, Number(row ? row.svalue : 90) || 90);
  const a = await db.query('DELETE FROM device_comm_events WHERE at < DATE_SUB(NOW(), INTERVAL ? DAY)', [days]);
  const b = await db.query('DELETE FROM device_comm_hourly WHERE hour < DATE_SUB(NOW(), INTERVAL ? DAY)', [days]);
  return { days: days, events_deleted: a.affectedRows, hours_deleted: b.affectedRows };
}

let timer = null;
function start() {
  if (timer) return;
  persisting = true;
  timer = setInterval(function () { flush().then(function () { return purge(false); }).catch(function (e) { console.error('[comm log]', e.message); }); }, 15000);
  if (timer.unref) timer.unref();
}

/** Stored history of one device: failures / recoveries and hourly counters, newest first. */
async function history(id, o) {
  o = o || {};
  const db = require('../db');
  await flush().catch(function () {});
  const days = Math.max(1, Math.min(400, Number(o.days) || 7));
  const since = local(new Date(Date.now() - days * 86400000));
  const events = await db.query('SELECT at, kind, dir, protocol, ms, repeats, detail, error FROM device_comm_events WHERE device_id=? AND at >= ? ORDER BY at DESC, id DESC LIMIT ?', [id, since, Math.max(1, Math.min(1000, Number(o.limit) || 200))]);
  const hours = await db.query('SELECT hour, ok, fail, ms_sum, n_ms FROM device_comm_hourly WHERE device_id=? AND hour >= ? ORDER BY hour', [id, since.slice(0, 13) + ':00:00']);
  const tot = hours.reduce(function (t, h) { t.ok += Number(h.ok); t.fail += Number(h.fail); t.ms += Number(h.ms_sum); t.n += Number(h.n_ms); return t; }, { ok: 0, fail: 0, ms: 0, n: 0 });
  return { days: days, events: events.map(function (e) { return Object.assign({}, e, { ms: e.ms === null ? null : Number(e.ms) }); }),
    hourly: hours.map(function (h) { return { hour: h.hour, ok: Number(h.ok), fail: Number(h.fail), avg_ms: Number(h.n_ms) ? Math.round(Number(h.ms_sum) / Number(h.n_ms) * 10) / 10 : null }; }),
    totals: { ok: tot.ok, fail: tot.fail, fail_pct: tot.ok + tot.fail ? Math.round(1000 * tot.fail / (tot.ok + tot.fail)) / 10 : null, avg_ms: tot.n ? Math.round(tot.ms / tot.n * 10) / 10 : null,
      outages: events.filter(function (e) { return e.kind === 'recovered'; }).length } };
}

/** Devices ranked by failure share over the last hours (stored counters). */
async function health(hours) {
  const db = require('../db');
  await flush().catch(function () {});
  const h = Math.max(1, Math.min(24 * 90, Number(hours) || 24));
  const since = local(new Date(Date.now() - h * 3600000)).slice(0, 13) + ':00:00';
  const rows = await db.query('SELECT c.device_id, d.code, d.name, d.protocol, d.status, d.greenhouse_id, SUM(c.ok) AS ok, SUM(c.fail) AS fail, SUM(c.ms_sum) AS ms_sum, SUM(c.n_ms) AS n_ms, ' +
    '(SELECT COUNT(*) FROM device_comm_events e WHERE e.device_id=c.device_id AND e.kind=\'recovered\' AND e.at >= ?) AS outages, (SELECT MAX(e.at) FROM device_comm_events e WHERE e.device_id=c.device_id AND e.kind=\'error\') AS last_error_at ' +
    'FROM device_comm_hourly c JOIN devices d ON d.id=c.device_id WHERE c.hour >= ? GROUP BY c.device_id ORDER BY SUM(c.fail) / GREATEST(1, SUM(c.ok) + SUM(c.fail)) DESC, d.code', [since, since]);
  return { hours: h, rows: rows.map(function (r) { const n = Number(r.ok) + Number(r.fail); return { device_id: r.device_id, code: r.code, name: r.name, protocol: r.protocol, status: r.status, greenhouse_id: r.greenhouse_id, ok: Number(r.ok), fail: Number(r.fail), fail_pct: n ? Math.round(1000 * Number(r.fail) / n) / 10 : null, avg_ms: Number(r.n_ms) ? Math.round(Number(r.ms_sum) / Number(r.n_ms) * 10) / 10 : null, outages: Number(r.outages), last_error_at: r.last_error_at }; }) };
}

function get(id, opts) {
  opts = opts || {};
  const s = logs.get(String(id));
  if (!s) return { entries: [], stats: { ok: 0, fail: 0, avg_ms: null, last_ok: null, last_fail: null, since: null }, kept: PER_DEVICE };
  let list = s.entries.slice().reverse();
  if (opts.errors) list = list.filter(function (x) { return !x.ok; });
  if (opts.dir) list = list.filter(function (x) { return x.dir === opts.dir; });
  return { entries: list.slice(0, Math.max(1, Math.min(PER_DEVICE, Number(opts.limit) || PER_DEVICE))), stats: { ok: s.ok, fail: s.fail, avg_ms: s.n_ms ? Math.round(s.ms_sum / s.n_ms * 10) / 10 : null, last_ok: s.last_ok, last_fail: s.last_fail, since: s.since }, kept: PER_DEVICE };
}

function clear(id) { logs.delete(String(id)); }

module.exports = { record: record, get: get, clear: clear, summarize: summarize, PER_DEVICE: PER_DEVICE, TABLES: TABLES, start: start, flush: flush, purge: purge, history: history, health: health,
  _test: { enable: function () { persisting = true; }, take: function () { const q = queue; queue = []; const h = {}; hourly.forEach(function (v, k) { h[k] = v; }); hourly.clear(); return { events: q, hourly: h }; } } };
