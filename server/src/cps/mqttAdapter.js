'use strict';
/**
 * MQTT adapter (mqtt 4.x). Requires an MQTT broker on the site network (e.g. Mosquitto); none is bundled.
 *
 * register_map:
 *   { "broker": "mqtt://192.168.1.10:1883",          optional; default GHN_MQTT_URL
 *     "max_age_s": 60,                               a value older than this is not reported
 *     "read":  [{ "metric": "temperature", "topic": "gh01/z1/th1", "json_path": "temp", "scale": 1, "offset": 0, "unit": "°C" }],
 *     "write": { "topic": "gh01/fan1/set", "payload": "text" | "json", "qos": 1, "retain": false,
 *                "values": { "on": "ON", "off": "OFF", "open": "OPEN", "close": "CLOSE" } } }
 *
 * json_path: dot path into a JSON payload ("data.temp"). Without it the payload must be a plain number
 * (or JSON number). Credentials are never stored in register_map (device API responses include it):
 * they come from GHN_MQTT_USERNAME / GHN_MQTT_PASSWORD.
 * Readings come from subscriptions; read() returns the latest fresh values and fails when none are fresh,
 * so a silent sensor is marked offline by the engine instead of showing a stale value as live.
 */
const os = require('os');
const crypto = require('crypto');
const codec = require('./modbusCodec');

let mqtt = null;
function lib() { if (!mqtt) mqtt = require('mqtt'); return mqtt; }

function pick(obj, p) { return String(p).split('.').reduce(function (o, k) { return o === null || o === undefined ? undefined : o[k]; }, obj); }
function toNumber(payload, jsonPath) {
  const s = payload.toString('utf8').trim();
  if (jsonPath) { let j; try { j = JSON.parse(s); } catch (e) { return NaN; } const v = pick(j, jsonPath); return typeof v === 'boolean' ? (v ? 1 : 0) : Number(v); }
  if (s === 'true' || s === 'ON' || s === 'on') return 1;
  if (s === 'false' || s === 'OFF' || s === 'off') return 0;
  return s === '' ? NaN : Number(s);
}

class Broker {
  constructor(url) {
    this.url = url; this.cache = {}; this.subscribed = {};
    const self = this;
    this.client = lib().connect(url, {
      clientId: 'ghn-' + os.hostname().replace(/[^A-Za-z0-9]/g, '').slice(0, 12) + '-' + crypto.randomBytes(3).toString('hex'),
      username: process.env.GHN_MQTT_USERNAME || undefined, password: process.env.GHN_MQTT_PASSWORD || undefined,
      reconnectPeriod: 5000, connectTimeout: 5000, clean: true, resubscribe: true
    });
    this.client.on('message', function (topic, payload) { self.cache[topic] = { payload: payload, at: Date.now() }; });
    this.client.on('error', function (e) { self.lastError = e.message; });
  }
  ensureSubscribed(topics) {
    const self = this;
    topics.forEach(function (t) {
      if (self.subscribed[t]) return;
      self.subscribed[t] = true;
      self.client.subscribe(t, { qos: 1 }, function (err) { if (err) { delete self.subscribed[t]; self.lastError = err.message; } });
    });
  }
  publish(topic, payload, opts) {
    const self = this;
    if (!this.client.connected) return Promise.reject(new Error('MQTT broker ' + this.url + ' not connected' + (this.lastError ? ': ' + this.lastError : '')));
    return new Promise(function (resolve, reject) {
      const timer = setTimeout(function () { reject(new Error('MQTT publish not acknowledged within 5 s')); }, 5000);
      self.client.publish(topic, payload, opts, function (err) { clearTimeout(timer); if (err) reject(err); else resolve(); });
    });
  }
  close() { try { this.client.end(true); } catch (e) { /* ignore */ } }
}

class MqttAdapter {
  constructor() { this.brokers = {}; }
  _target(device) {
    const map = codec.parseMap(device);
    const url = map.broker || process.env.GHN_MQTT_URL;
    if (!url) throw new Error('No MQTT broker: set register_map.broker or GHN_MQTT_URL');
    if (!this.brokers[url]) this.brokers[url] = new Broker(url);
    return { broker: this.brokers[url], map: map };
  }
  async read(device) {
    const t = this._target(device);
    const entries = t.map.read || [];
    if (!entries.length) return [];
    t.broker.ensureSubscribed(entries.map(function (r) { return r.topic; }));
    if (!t.broker.client.connected) throw new Error('MQTT broker ' + t.broker.url + ' not connected' + (t.broker.lastError ? ': ' + t.broker.lastError : ''));
    const maxAge = (Number(t.map.max_age_s) || 60) * 1000;
    const out = [];
    entries.forEach(function (r) {
      const c = t.broker.cache[r.topic];
      if (!c || Date.now() - c.at > maxAge) return;
      const v = toNumber(c.payload, r.json_path);
      if (!isFinite(v)) return;
      out.push({ metric: r.metric, value: v * (r.scale === undefined ? 1 : Number(r.scale)) + (Number(r.offset) || 0), unit: r.unit || '' });
    });
    if (!out.length) throw new Error('No fresh MQTT data (max age ' + maxAge / 1000 + ' s) on ' + entries.map(function (r) { return r.topic; }).join(', '));
    return out;
  }
  async write(device, command, value) {
    const t = this._target(device);
    const w = t.map.write;
    if (!w || !w.topic) throw new Error('register_map.write.topic is not configured for this actuator');
    const mapped = w.values && w.values[command] !== undefined ? w.values[command] : command;
    const payload = w.payload === 'json'
      ? JSON.stringify({ command: command, value: command === 'set' ? Number(value) : mapped, device: device.code, at: new Date().toISOString() })
      : String(command === 'set' ? Number(value) : mapped);
    await t.broker.publish(w.topic, payload, { qos: w.qos === 0 ? 0 : 1, retain: !!w.retain });
  }
  close() { const b = this.brokers; Object.keys(b).forEach(function (k) { b[k].close(); }); this.brokers = {}; }
}

function validate(map) {
  if (map.username !== undefined || map.password !== undefined) throw new Error('Do not put MQTT credentials in register_map; use GHN_MQTT_USERNAME / GHN_MQTT_PASSWORD');
  if (map.broker !== undefined && !/^(mqtts?|wss?|tcp|ssl):\/\/[^\s]+$/.test(map.broker)) throw new Error('broker must be a URL like mqtt://host:1883');
  (map.read || []).forEach(function (r, i) {
    if (!r.metric || !r.topic) throw new Error('read[' + i + '] needs metric and topic');
    if (/[#+]/.test(r.topic)) throw new Error('read[' + i + '].topic must be an exact topic (no wildcards)');
  });
  if (map.write && (!map.write.topic || /[#+]/.test(map.write.topic))) throw new Error('write.topic must be an exact topic');
}

module.exports = { MqttAdapter: MqttAdapter, validate: validate };
