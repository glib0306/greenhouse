'use strict';
/**
 * USB / RS232 serial line adapter (SRS 10.1 "USB serial") for instruments and microcontrollers that talk
 * plain text lines: an Arduino or ESP32 on USB, a weather station, a pH/EC transmitter with an ASCII
 * output. (RS485 Modbus devices use modbus_rtu instead.)
 *
 * devices.address: "COM5" or "/dev/ttyUSB0"
 * register_map:
 *   { "baud": 9600, "data_bits": 8, "parity": "none", "stop_bits": 1, "eol": "\n",
 *     "poll": "READ\r\n",              sent before each read; leave out when the device sends lines on its own
 *     "timeout_ms": 2000,              wait for the answer to a poll
 *     "max_age_ms": 30000,             without poll: the newest line must be at most this old
 *     "format": "kv" | "json" | "csv",
 *     "fields": [{ "metric": "temperature", "key": "T", "unit": "°C", "scale": 1, "offset": 0 }],
 *     "write": { "on": "RELAY ON\r\n", "off": "RELAY OFF\r\n", "set": "SET {value}\r\n" } }
 *   kv   "T=21.5;H=63"  or "T:21.5, H:63"   (key = field.key, or the metric name when key is left out)
 *   json {"T": 21.5, "H": 63}
 *   csv  "21.5,63"                          (values in the order of fields)
 * Several devices may share one port (e.g. a multi-sensor logger); its line is read once per poll.
 */
const FORMATS = ['kv', 'json', 'csv'];

function parseMap(device) {
  let m = device.register_map;
  if (typeof m === 'string') { try { m = JSON.parse(m); } catch (e) { throw new Error('register_map is not valid JSON'); } }
  return m || {};
}

/** Throws a readable error for a bad map (checked when the device is saved). */
function validate(map) {
  if (map.format !== undefined && FORMATS.indexOf(map.format) < 0) throw new Error('register_map.format must be kv, json or csv');
  if (!Array.isArray(map.fields) || !map.fields.length) throw new Error('register_map.fields needs at least one { "metric": ... }');
  map.fields.forEach(function (f, i) {
    if (!f || typeof f.metric !== 'string' || !/^[a-z][a-z0-9_]{0,29}$/.test(f.metric)) throw new Error('fields[' + i + '].metric must be a metric name such as temperature');
    if (f.scale !== undefined && typeof f.scale !== 'number') throw new Error('fields[' + i + '].scale must be a number');
  });
  if (map.baud !== undefined && [1200, 2400, 4800, 9600, 19200, 38400, 57600, 115200, 230400].indexOf(Number(map.baud)) < 0) throw new Error('register_map.baud is not a standard rate');
  if (map.poll !== undefined && (typeof map.poll !== 'string' || map.poll.length > 200)) throw new Error('register_map.poll must be a short text');
  if (map.write) ['on', 'off', 'set'].forEach(function (k) { if (map.write[k] !== undefined && typeof map.write[k] !== 'string') throw new Error('register_map.write.' + k + ' must be text'); });
}

/** One text line -> [{ metric, value, unit }]; fields that are missing or not numbers are left out. */
function parseLine(map, line) {
  const fields = map.fields || [];
  const fmt = map.format || 'kv';
  const raw = {};
  const text = String(line).trim();
  if (fmt === 'json') { let o; try { o = JSON.parse(text); } catch (e) { throw new Error('Line is not JSON: ' + text.slice(0, 60)); } if (o && typeof o === 'object') Object.keys(o).forEach(function (k) { raw[k] = o[k]; }); }
  else if (fmt === 'csv') { text.split(/[,;\t]/).forEach(function (v, i) { if (fields[i]) raw[fields[i].key || fields[i].metric] = v.trim(); }); }
  else text.split(/[;,&\s]+/).forEach(function (pair) { const m = /^([A-Za-z_][\w.-]*)\s*[=:]\s*(-?[\d.eE+-]+)$/.exec(pair); if (m) raw[m[1]] = m[2]; });
  const out = [];
  fields.forEach(function (f) {
    const v = raw[f.key || f.metric];
    if (v === undefined || v === null || v === '') return;
    const n = Number(v);
    if (!isFinite(n)) return;
    out.push({ metric: f.metric, value: Math.round((n * (f.scale === undefined ? 1 : f.scale) + (f.offset || 0)) * 1e6) / 1e6, unit: f.unit || '' });
  });
  return out;
}

/** Text to send for an actuator command; {value} is replaced by the set value. */
function encodeCommand(map, command, value) {
  const w = map.write || {};
  const key = command === 'open' ? 'on' : command === 'close' ? 'off' : command;
  const t = w[key];
  if (typeof t !== 'string') throw new Error('register_map.write.' + key + ' is not configured for this device');
  if (key === 'set') { const n = Number(value); if (!isFinite(n)) throw new Error('Set value must be a number'); return t.replace(/\{value\}/g, String(n)); }
  return t;
}

/** One open serial port with a queue: a poll and its answer never overlap with another transaction. */
class Port {
  constructor(path, map, open) {
    this.path = path; this.map = map; this.open = open; this.sp = null; this.buf = ''; this.last = null; this.waiters = []; this.chain = Promise.resolve(); this.failedAt = 0;
  }
  async ensure() {
    if (this.sp && this.sp.isOpen) return;
    if (Date.now() - this.failedAt < 5000) throw new Error('Port ' + this.path + ' unavailable (retrying)');
    const self = this;
    try { this.sp = await this.open(this.path, this.map); }
    catch (e) { this.failedAt = Date.now(); this.sp = null; throw new Error('Cannot open ' + this.path + ': ' + ((e && e.message) || e)); }
    const eol = this.map.eol || '\n';
    this.sp.on('data', function (d) {
      self.buf += d.toString('utf8');
      if (self.buf.length > 65536) self.buf = self.buf.slice(-4096); // a device without line ends must not fill memory
      let i;
      while ((i = self.buf.indexOf(eol)) >= 0) {
        const line = self.buf.slice(0, i).replace(/\r$/, ''); self.buf = self.buf.slice(i + eol.length);
        if (!line.trim()) continue;
        self.last = { line: line, at: Date.now() };
        const w = self.waiters.shift(); if (w) w(line);
      }
    });
    this.sp.on('close', function () { self.sp = null; });
    this.sp.on('error', function () { /* reported by the next transaction */ });
  }
  run(fn) {
    const self = this;
    const job = this.chain.then(async function () { await self.ensure(); return fn(self); });
    this.chain = job.catch(function () {});
    return job;
  }
  nextLine(ms) {
    const self = this;
    return new Promise(function (resolve, reject) {
      const t = setTimeout(function () { const k = self.waiters.indexOf(done); if (k >= 0) self.waiters.splice(k, 1); reject(new Error('No answer from ' + self.path + ' within ' + ms + ' ms')); }, ms);
      const done = function (line) { clearTimeout(t); resolve(line); };
      self.waiters.push(done);
    });
  }
  send(text) {
    const sp = this.sp;
    return new Promise(function (resolve, reject) { sp.write(text, function (e) { if (e) return reject(e); sp.drain(function (e2) { if (e2) reject(e2); else resolve(); }); }); });
  }
  close() { const sp = this.sp; this.sp = null; if (sp && sp.isOpen) return new Promise(function (r) { sp.close(function () { r(); }); }); }
}

function defaultOpen(path, map) {
  const { SerialPort } = require('serialport');
  return new Promise(function (resolve, reject) {
    const sp = new SerialPort({ path: path, baudRate: Number(map.baud || 9600), dataBits: Number(map.data_bits || 8), parity: map.parity || 'none', stopBits: Number(map.stop_bits || 1), autoOpen: false });
    sp.open(function (e) { if (e) reject(e); else resolve(sp); });
  });
}

class SerialLineAdapter {
  /** open(path, map) -> Promise<port with write/drain/close/on/isOpen>; tests pass SerialPortMock here. */
  constructor(open) { this.openPort = open || defaultOpen; this.ports = new Map(); }
  _port(device) {
    const map = parseMap(device);
    const path = String(device.address || '').trim();
    if (!path) throw new Error('Serial port missing: set the address to e.g. COM5 or /dev/ttyUSB0');
    let p = this.ports.get(path);
    if (!p) { p = new Port(path, map, this.openPort); this.ports.set(path, p); }
    return { port: p, map: map };
  }
  async read(device) {
    const t = this._port(device); const map = t.map;
    const line = await t.port.run(async function (p) {
      if (map.poll) {
        // devices sharing the port reuse an answer younger than half a second instead of polling again
        if (p.last && Date.now() - p.last.at < 500) return p.last.line;
        const wait = p.nextLine(Number(map.timeout_ms || 2000));
        await p.send(map.poll);
        return wait;
      }
      const maxAge = Number(map.max_age_ms || 30000);
      if (!p.last || Date.now() - p.last.at > maxAge) throw new Error('No line from ' + p.path + ' in the last ' + Math.round(maxAge / 1000) + ' s');
      return p.last.line;
    });
    const out = parseLine(map, line);
    if (!out.length) throw new Error('Line had none of the configured fields: ' + String(line).slice(0, 80));
    return out;
  }
  async write(device, command, value) {
    const t = this._port(device);
    const text = encodeCommand(t.map, command, value);
    await t.port.run(function (p) { return p.send(text); });
  }
  close() { const all = []; this.ports.forEach(function (p) { all.push(p.close()); }); this.ports.clear(); return Promise.all(all); }
}

module.exports = { SerialLineAdapter: SerialLineAdapter, parseLine: parseLine, encodeCommand: encodeCommand, validate: validate, parseMap: parseMap };
