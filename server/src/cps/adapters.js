'use strict';
/**
 * Device communication adapters. Each adapter implements:
 *   read(device)               -> Promise<[{metric, value, unit}]>   (sensors)
 *   write(device, cmd, value)  -> Promise<void>                       (actuators)
 * Adapters are selected by devices.protocol and can be replaced without touching the CPS engine.
 *
 * register_map formats: Modbus TCP/RTU see modbusCodec.js, MQTT see mqttAdapter.js, OPC UA see opcuaAdapter.js.
 */
const net = require('net');
const { SENSOR_METRICS } = require('./simModel');
const codec = require('./modbusCodec');

class NotImplementedAdapter {
  constructor(name) { this.name = name; }
  read() { return Promise.reject(new Error(this.name + ' adapter is not implemented in this build')); }
  write() { return Promise.reject(new Error(this.name + ' adapter is not implemented in this build')); }
}

/** Simulated adapter: reads from / writes to the physics model (engine supplies the model). */
class SimulatedAdapter {
  constructor(getSim) { this.getSim = getSim; this.disconnected = new Set(); this.faults = new Map(); }
  /** Test faults on a simulated sensor: stuck (frozen value), drift (offset growing 0.05 per read), spike (a wrong but plausible value
   *  every 5th read) or noise (large random error). Used to try the sensor fault detection (lib/sensorHealth.js). */
  setFault(id, type) { if (!type || type === 'none') this.faults.delete(id); else this.faults.set(id, { type: type, n: 0, frozen: null }); }
  _fault(id, metric, v) {
    const f = this.faults.get(id); if (!f || typeof v !== 'number') return v;
    if (f.type === 'stuck') { f.frozen = f.frozen || {}; if (f.frozen[metric] === undefined) f.frozen[metric] = v; return f.frozen[metric]; }
    if (f.type === 'drift') return v + 0.05 * f.n * (Math.abs(v) > 100 ? 20 : 1);
    if (f.type === 'spike') { if (f.n % 5 !== 4) return v; if (Math.abs(v) > 100) return v * 0.6; return v > 50 ? v - Math.max(8, v * 0.25) : v + Math.max(8, Math.abs(v) * 0.25); } // wrong but inside the valid range
    if (f.type === 'noise') return v + (Math.random() - 0.5) * Math.max(4, Math.abs(v) * 0.3);
    return v;
  }
  read(device) {
    if (this.disconnected.has(device.id)) return Promise.reject(new Error('Simulated communication loss'));
    const sim = this.getSim(device.greenhouse_id);
    if (!sim) return Promise.reject(new Error('No simulation model for greenhouse'));
    const metrics = SENSOR_METRICS[device.subtype] || [];
    const self = this, f = this.faults.get(device.id); if (f) f.n++;
    return Promise.resolve(metrics.map(function (m) { return { metric: m[0], value: self._fault(device.id, m[0], sim.s[m[0]]), unit: m[1] }; }));
  }
  write(device) {
    if (this.disconnected.has(device.id)) return Promise.reject(new Error('Simulated communication loss'));
    return Promise.resolve();
  }
}

/** HTTP push adapter: ESP32/edge nodes POST to /api/ingest; nothing to poll. */
class PushAdapter {
  read() { return Promise.resolve(null); }
  write() { return Promise.reject(new Error('Push devices receive commands by polling /api/ingest/commands')); }
}

/** Minimal Modbus TCP client (FC03 read holding registers, FC05 write coil, FC06 write register). */
class ModbusTcpAdapter {
  constructor() { this.tid = 1; }
  _request(host, port, unit, pdu) {
    const self = this;
    return new Promise(function (resolve, reject) {
      const tid = self.tid = (self.tid + 1) & 0xffff;
      const mbap = Buffer.alloc(7); mbap.writeUInt16BE(tid, 0); mbap.writeUInt16BE(0, 2); mbap.writeUInt16BE(pdu.length + 1, 4); mbap[6] = unit;
      const sock = net.connect({ host: host, port: port });
      let buf = Buffer.alloc(0);
      sock.setTimeout(3000, function () { sock.destroy(new Error('Modbus timeout')); });
      sock.on('connect', function () { sock.write(Buffer.concat([mbap, pdu])); });
      sock.on('data', function (d) {
        buf = Buffer.concat([buf, d]);
        if (buf.length < 7) return;
        const len = buf.readUInt16BE(4);
        if (buf.length < 6 + len) return;
        sock.end();
        const resp = buf.slice(7, 6 + len);
        if (resp[0] & 0x80) return reject(new Error('Modbus exception code ' + resp[1]));
        resolve(resp);
      });
      sock.on('error', reject);
    });
  }
  _target(device) {
    const addr = String(device.address || device.ip_address || '');
    const parts = addr.split(':');
    if (!parts[0]) throw new Error('Device address (host:port) is not configured');
    const map = codec.parseMap(device);
    return { host: parts[0], port: Number(parts[1] || 502), map: map, unit: map.unit === undefined ? 1 : map.unit };
  }
  async read(device) {
    const t = this._target(device);
    const out = [];
    for (const r of (t.map.read || [])) {
      const n = codec.wordCount(r);
      const fc = r.fc === 4 ? 0x04 : 0x03;
      const pdu = Buffer.from([fc, (r.register >> 8) & 0xff, r.register & 0xff, 0, n]);
      const resp = await this._request(t.host, t.port, t.unit, pdu);
      if (resp[1] < n * 2) throw new Error('Short Modbus response for ' + r.metric);
      const words = []; for (let i = 0; i < n; i++) words.push(resp.readUInt16BE(2 + i * 2));
      out.push(codec.decode(r, words));
    }
    return out;
  }
  async write(device, command, value) {
    const t = this._target(device);
    const w = codec.encodeWrite(t.map, command, value);
    const pdu = w.kind === 'coil'
      ? Buffer.from([0x05, (w.address >> 8) & 0xff, w.address & 0xff, w.on ? 0xff : 0x00, 0x00])
      : Buffer.from([0x06, (w.address >> 8) & 0xff, w.address & 0xff, (w.value >> 8) & 0xff, w.value & 0xff]);
    await this._request(t.host, t.port, t.unit, pdu);
  }
}

/** Defers loading a protocol module (and its library) until a device actually uses it. */
class LazyAdapter {
  constructor(load) { this.load = load; this.impl = null; }
  _get() { if (!this.impl) this.impl = this.load(); return this.impl; }
  read(device) { try { return this._get().read(device); } catch (e) { return Promise.reject(e); } }
  write(device, command, value) { try { return this._get().write(device, command, value); } catch (e) { return Promise.reject(e); } }
  close() { if (this.impl && this.impl.close) return this.impl.close(); }
}

function createAdapters(getSim) {
  return {
    simulated: new SimulatedAdapter(getSim),
    modbus_tcp: new ModbusTcpAdapter(),
    http: new PushAdapter(),
    modbus_rtu: new LazyAdapter(function () { return new (require('./modbusRtuAdapter').ModbusRtuAdapter)(); }),
    mqtt: new LazyAdapter(function () { return new (require('./mqttAdapter').MqttAdapter)(); }),
    opcua: new LazyAdapter(function () { return new (require('./opcuaAdapter').OpcUaAdapter)(); }),
    // text lines over USB / RS232 (serialAdapter.js); RS485 Modbus devices use modbus_rtu
    serial: new LazyAdapter(function () { return new (require('./serialAdapter').SerialLineAdapter)(); })
  };
}

function closeAll(adapters) {
  return Promise.all(Object.keys(adapters).map(function (k) {
    try { return Promise.resolve(adapters[k].close && adapters[k].close()).catch(function () {}); } catch (e) { return null; }
  }));
}

/** Protocol-specific register_map check used when a device is saved. Throws with a readable message. */
function validateDevice(protocol, registerMap) {
  if (!registerMap) return;
  let map;
  try { map = typeof registerMap === 'string' ? JSON.parse(registerMap) : registerMap; } catch (e) { throw new Error('register_map is not valid JSON'); }
  if (!map || typeof map !== 'object' || Array.isArray(map)) throw new Error('register_map must be a JSON object');
  if (protocol === 'modbus_tcp' || protocol === 'modbus_rtu') codec.validate(map, protocol);
  else if (protocol === 'mqtt') require('./mqttAdapter').validate(map);
  else if (protocol === 'opcua') require('./opcuaAdapter').validate(map);
  else if (protocol === 'serial') require('./serialAdapter').validate(map);
}

module.exports = { createAdapters: createAdapters, closeAll: closeAll, validateDevice: validateDevice, ModbusTcpAdapter: ModbusTcpAdapter };
