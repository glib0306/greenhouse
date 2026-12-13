'use strict';
/**
 * Minimal MySQL client (text protocol) built on Node's `net` module.
 * Supports MySQL 5.6+ / MariaDB 10.x with mysql_native_password authentication,
 * COM_QUERY with client-side parameter escaping, multi-statements and a small pool.
 * Written because the shared node_modules has no MySQL driver.
 * Node 12 compatible: no optional chaining / nullish coalescing.
 */
const net = require('net');
const crypto = require('crypto');

const CLIENT = {
  LONG_PASSWORD: 0x1, FOUND_ROWS: 0x2, LONG_FLAG: 0x4, CONNECT_WITH_DB: 0x8,
  PROTOCOL_41: 0x200, TRANSACTIONS: 0x2000, SECURE_CONNECTION: 0x8000,
  MULTI_STATEMENTS: 0x10000, MULTI_RESULTS: 0x20000, PLUGIN_AUTH: 0x80000
};
const SERVER_MORE_RESULTS_EXISTS = 0x08;
const UTF8MB4_UNICODE_CI = 224;
const NUMERIC_TYPES = { 1: 1, 2: 1, 3: 1, 4: 1, 5: 1, 8: 1, 9: 1, 13: 1, 246: 1, 0: 1 };

function sha1(b) { return crypto.createHash('sha1').update(b).digest(); }
function nativePassword(password, scramble) {
  if (!password) return Buffer.alloc(0);
  const p1 = sha1(Buffer.from(password, 'utf8'));
  const p2 = sha1(p1);
  const p3 = sha1(Buffer.concat([scramble, p2]));
  const out = Buffer.alloc(p1.length);
  for (let i = 0; i < p1.length; i++) out[i] = p1[i] ^ p3[i];
  return out;
}

class Reader {
  constructor(buf) { this.b = buf; this.o = 0; }
  u8() { return this.b[this.o++]; }
  u16() { const v = this.b.readUInt16LE(this.o); this.o += 2; return v; }
  u32() { const v = this.b.readUInt32LE(this.o); this.o += 4; return v; }
  lenenc() {
    const f = this.u8();
    if (f < 0xfb) return f;
    if (f === 0xfb) return null;
    if (f === 0xfc) return this.u16();
    if (f === 0xfd) { const v = this.b.readUIntLE(this.o, 3); this.o += 3; return v; }
    const lo = this.b.readUInt32LE(this.o), hi = this.b.readUInt32LE(this.o + 4); this.o += 8;
    return hi * 4294967296 + lo;
  }
  lenencStr() { const n = this.lenenc(); if (n === null) return null; const s = this.b.toString('utf8', this.o, this.o + n); this.o += n; return s; }
  nulStr() { const e = this.b.indexOf(0, this.o); const s = this.b.toString('utf8', this.o, e < 0 ? this.b.length : e); this.o = e < 0 ? this.b.length : e + 1; return s; }
  bytes(n) { const s = this.b.slice(this.o, this.o + n); this.o += n; return s; }
  rest() { return this.b.slice(this.o); }
}

function pad2(n) { return n < 10 ? '0' + n : '' + n; }
function formatDate(d) {
  return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' +
    pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
}
function escapeString(s) {
  return "'" + String(s).replace(/[\0\n\r\b\t\\'"\x1a]/g, function (c) {
    switch (c) {
      case '\0': return '\\0'; case '\n': return '\\n'; case '\r': return '\\r';
      case '\b': return '\\b'; case '\t': return '\\t'; case '\x1a': return '\\Z';
      default: return '\\' + c;
    }
  }) + "'";
}
function escape(v) {
  if (v === undefined || v === null) return 'NULL';
  if (typeof v === 'number') { if (!isFinite(v)) throw new Error('Non-finite number in query'); return String(v); }
  if (typeof v === 'boolean') return v ? '1' : '0';
  if (v instanceof Date) return escapeString(formatDate(v));
  if (Array.isArray(v)) return v.map(escape).join(', ');
  if (Buffer.isBuffer(v)) return "X'" + v.toString('hex') + "'";
  if (typeof v === 'object') return escapeString(JSON.stringify(v));
  return escapeString(v);
}
function escapeId(id) { return '`' + String(id).replace(/`/g, '``') + '`'; }
/** Replace ? placeholders outside quoted strings. */
function format(sql, params) {
  if (!params || !params.length) return sql;
  let i = 0, out = '', q = null;
  for (let k = 0; k < sql.length; k++) {
    const c = sql[k];
    if (q) { out += c; if (c === '\\') { out += sql[++k] || ''; } else if (c === q) q = null; continue; }
    if (c === "'" || c === '"' || c === '`') { q = c; out += c; continue; }
    if (c === '?') {
      if (i >= params.length) throw new Error('Not enough query parameters');
      out += escape(params[i++]);
    } else out += c;
  }
  return out;
}

class Connection {
  constructor(opts) {
    this.opts = opts; this.sock = null; this.buf = Buffer.alloc(0);
    this.waiters = []; this.queue = Promise.resolve(); this.dead = false; this.seq = 0;
  }
  connect() {
    const self = this;
    return new Promise(function (resolve, reject) {
      const sock = net.connect({ host: self.opts.host, port: self.opts.port });
      self.sock = sock;
      sock.setNoDelay(true);
      const fail = function (err) { self.dead = true; const w = self.waiters.splice(0); w.forEach(function (x) { x.reject(err); }); };
      sock.on('data', function (d) { self.buf = Buffer.concat([self.buf, d]); self._drain(); });
      sock.on('error', function (e) { fail(e); reject(e); });
      sock.on('close', function () { fail(new Error('MySQL connection closed')); });
      sock.setTimeout(self.opts.connectTimeout || 10000, function () { sock.destroy(new Error('MySQL connect timeout')); });
      self._handshake().then(function () { sock.setTimeout(0); resolve(self); }, function (e) { sock.destroy(); reject(e); });
    });
  }
  _drain() {
    while (this.waiters.length && this.buf.length >= 4) {
      const len = this.buf.readUIntLE(0, 3);
      if (this.buf.length < 4 + len) return;
      this.seq = (this.buf[3] + 1) & 0xff;
      const payload = this.buf.slice(4, 4 + len);
      this.buf = this.buf.slice(4 + len);
      this.waiters.shift().resolve(payload);
    }
  }
  _read() {
    const self = this;
    if (this.dead) return Promise.reject(new Error('MySQL connection closed'));
    return new Promise(function (resolve, reject) { self.waiters.push({ resolve: resolve, reject: reject }); self._drain(); });
  }
  _write(payload) {
    const h = Buffer.alloc(4); h.writeUIntLE(payload.length, 0, 3); h[3] = this.seq; this.seq = (this.seq + 1) & 0xff;
    this.sock.write(Buffer.concat([h, payload]));
  }
  _err(p) {
    const r = new Reader(p); r.u8(); const code = r.u16(); let state = '';
    if (p[3] === 0x23) { r.u8(); state = r.bytes(5).toString(); }
    const e = new Error(r.rest().toString('utf8')); e.code = code; e.sqlState = state; return e;
  }
  async _handshake() {
    const p = await this._read();
    if (p[0] === 0xff) throw this._err(p);
    const r = new Reader(p);
    r.u8(); this.serverVersion = r.nulStr(); this.threadId = r.u32();
    let scramble = r.bytes(8); r.u8();
    const capLo = r.u16(); r.u8(); r.u16(); const capHi = r.u16();
    const authLen = r.u8(); r.bytes(10);
    const caps = capLo | (capHi << 16);
    if (caps & CLIENT.SECURE_CONNECTION) {
      const n = Math.max(13, authLen - 8);
      scramble = Buffer.concat([scramble, r.bytes(n - 1)]); r.u8();
    }
    let plugin = (caps & CLIENT.PLUGIN_AUTH) ? r.nulStr() : 'mysql_native_password';
    const flags = CLIENT.LONG_PASSWORD | CLIENT.FOUND_ROWS | CLIENT.LONG_FLAG | CLIENT.PROTOCOL_41 |
      CLIENT.TRANSACTIONS | CLIENT.SECURE_CONNECTION | CLIENT.MULTI_STATEMENTS | CLIENT.MULTI_RESULTS |
      CLIENT.PLUGIN_AUTH | (this.opts.database ? CLIENT.CONNECT_WITH_DB : 0);
    const auth = nativePassword(this.opts.password, scramble);
    const head = Buffer.alloc(32); head.writeUInt32LE(flags >>> 0, 0); head.writeUInt32LE(0x1000000, 4); head[8] = UTF8MB4_UNICODE_CI;
    const parts = [head, Buffer.from((this.opts.user || 'root') + '\0', 'utf8'), Buffer.from([auth.length]), auth];
    if (this.opts.database) parts.push(Buffer.from(this.opts.database + '\0', 'utf8'));
    parts.push(Buffer.from('mysql_native_password\0'));
    this._write(Buffer.concat(parts));
    let res = await this._read();
    if (res[0] === 0xfe) { // auth switch
      const sr = new Reader(res); sr.u8(); plugin = sr.nulStr();
      if (plugin !== 'mysql_native_password') throw new Error('Unsupported auth plugin: ' + plugin + ' (use mysql_native_password)');
      const s2 = sr.rest(); const sc = s2[s2.length - 1] === 0 ? s2.slice(0, -1) : s2;
      this._write(nativePassword(this.opts.password, sc));
      res = await this._read();
    }
    if (res[0] === 0xff) throw this._err(res);
  }
  /** Run one SQL text. Returns array of results when multiple statements, else one result. */
  query(sql, params) {
    const self = this;
    const run = function () { return self._query(format(sql, params)); };
    const pr = this.queue.then(run, run);
    this.queue = pr.catch(function () {});
    return pr;
  }
  async _query(sql) {
    this.seq = 0;
    this._write(Buffer.concat([Buffer.from([0x03]), Buffer.from(sql, 'utf8')]));
    const results = []; let firstErr = null;
    for (;;) {
      const p = await this._read();
      let status = 0;
      if (p[0] === 0xff) { firstErr = this._err(p); firstErr.sql = sql.length > 500 ? sql.slice(0, 500) + '…' : sql; break; }
      if (p[0] === 0x00) {
        const r = new Reader(p); r.u8();
        const ok = { affectedRows: r.lenenc(), insertId: r.lenenc() }; status = r.u16(); ok.warningCount = r.u16();
        results.push(ok);
      } else {
        const cols = new Reader(p).lenenc(); const fields = [];
        for (let i = 0; i < cols; i++) {
          const r = new Reader(await this._read());
          r.lenencStr(); r.lenencStr(); r.lenencStr(); r.lenencStr();
          const name = r.lenencStr(); r.lenencStr(); r.lenenc(); r.u16(); r.u32();
          const type = r.u8(); const flags = r.u16();
          fields.push({ name: name, type: type, flags: flags });
        }
        await this._read(); // EOF after column defs
        const rows = [];
        for (;;) {
          const rp = await this._read();
          if (rp[0] === 0xfe && rp.length < 9) { const r = new Reader(rp); r.u8(); r.u16(); status = r.u16(); break; }
          if (rp[0] === 0xff) { firstErr = this._err(rp); break; }
          const r = new Reader(rp); const row = {};
          for (let i = 0; i < cols; i++) {
            const f = fields[i]; let v = r.lenencStr();
            if (v !== null && NUMERIC_TYPES[f.type]) v = Number(v);
            row[f.name] = v;
          }
          rows.push(row);
        }
        rows.fields = fields; results.push(rows);
        if (firstErr) break;
      }
      if (!(status & SERVER_MORE_RESULTS_EXISTS)) break;
    }
    if (firstErr) throw firstErr;
    return results.length === 1 ? results[0] : results;
  }
  close() { if (this.sock) { this.dead = true; this.sock.end(); } }
}

class Pool {
  constructor(opts) { this.opts = opts; this.size = opts.connectionLimit || 8; this.idle = []; this.count = 0; this.pending = []; }
  async getConnection() {
    while (this.idle.length) { const c = this.idle.pop(); if (!c.dead) return c; this.count--; }
    if (this.count < this.size) {
      this.count++;
      try { return await new Connection(this.opts).connect(); } catch (e) { this.count--; throw e; }
    }
    const self = this;
    return new Promise(function (resolve, reject) {
      const t = setTimeout(function () { const i = self.pending.indexOf(resolve); if (i >= 0) self.pending.splice(i, 1); reject(new Error('DB pool timeout')); }, 15000);
      self.pending.push(function (c) { clearTimeout(t); resolve(c); });
    });
  }
  release(c) {
    if (c.dead) { this.count--; if (this.pending.length) { const self = this; const next = this.pending.shift(); this.getConnection().then(next, function () { self.pending.unshift(next); }); } return; }
    if (this.pending.length) this.pending.shift()(c); else this.idle.push(c);
  }
  async query(sql, params) {
    const c = await this.getConnection();
    try { return await c.query(sql, params); } finally { this.release(c); }
  }
  /** Run fn(conn) inside a transaction. conn.query has the same API. */
  async transaction(fn) {
    const c = await this.getConnection();
    try {
      await c.query('START TRANSACTION');
      const r = await fn(c);
      await c.query('COMMIT');
      return r;
    } catch (e) {
      try { await c.query('ROLLBACK'); } catch (_) { c.dead = true; }
      throw e;
    } finally { this.release(c); }
  }
  end() { this.idle.forEach(function (c) { c.close(); }); this.idle = []; }
}

module.exports = { Pool: Pool, Connection: Connection, escape: escape, escapeId: escapeId, format: format, formatDate: formatDate };
