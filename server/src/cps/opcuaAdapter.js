'use strict';
/**
 * OPC UA client adapter (node-opcua 2.60).
 *
 * register_map:
 *   { "endpoint": "opc.tcp://192.168.1.20:4840",
 *     "security_mode": "None" | "Sign" | "SignAndEncrypt",            default None
 *     "security_policy": "None" | "Basic256Sha256" | "Aes128_Sha256_RsaOaep",
 *     "read":  [{ "metric": "temperature", "node_id": "ns=2;s=GH01.Z1.Temp", "scale": 1, "offset": 0, "unit": "°C" }],
 *     "write": { "node_id": "ns=2;s=GH01.Fan1.Cmd", "data_type": "Boolean", "on_value": true, "off_value": false, "scale": 1 } }
 *
 * One session per endpoint is shared by all devices on that server and re-created after a failure.
 * User identity (optional) comes from GHN_OPCUA_USERNAME / GHN_OPCUA_PASSWORD, never from register_map.
 * Client certificates live in data/pki/opcua. Server certificates are trusted automatically only when
 * GHN_OPCUA_TRUST_UNKNOWN=true; otherwise move them from pki/opcua/rejected to pki/opcua/trusted/certs.
 */
const path = require('path');
const config = require('../config');
const codec = require('./modbusCodec');

let o = null;
function lib() { if (!o) o = require('node-opcua'); return o; }

const DATA_TYPES = ['Boolean', 'SByte', 'Byte', 'Int16', 'UInt16', 'Int32', 'UInt32', 'Float', 'Double'];

class Endpoint {
  constructor(key, map) { this.key = key; this.map = map; this.client = null; this.session = null; this.connecting = null; this.failedAt = 0; }
  async getSession() {
    if (this.session) return this.session;
    if (this.connecting) return this.connecting;
    if (Date.now() - this.failedAt < 10000) throw new Error('OPC UA ' + this.map.endpoint + ' unavailable (retrying)');
    const self = this;
    this.connecting = (async function () {
      const L = lib();
      const certificateManager = new L.OPCUACertificateManager({ rootFolder: path.join(config.dataDir, 'pki', 'opcua'), automaticallyAcceptUnknownCertificate: String(process.env.GHN_OPCUA_TRUST_UNKNOWN) === 'true' });
      const client = L.OPCUAClient.create({
        applicationName: 'Greenhouse IIMS', endpointMustExist: false, keepSessionAlive: true,
        securityMode: L.MessageSecurityMode[self.map.security_mode || 'None'], securityPolicy: L.SecurityPolicy[self.map.security_policy || 'None'],
        connectionStrategy: { maxRetry: 0, initialDelay: 500, maxDelay: 1000 }, requestedSessionTimeout: 60000, clientCertificateManager: certificateManager
      });
      client.on('connection_lost', function () { self.drop(); });
      try {
        await client.connect(self.map.endpoint);
        const user = process.env.GHN_OPCUA_USERNAME ? { type: L.UserTokenType.UserName, userName: process.env.GHN_OPCUA_USERNAME, password: process.env.GHN_OPCUA_PASSWORD || '' } : undefined;
        self.session = await client.createSession(user);
        self.client = client;
        return self.session;
      } catch (e) {
        self.failedAt = Date.now();
        try { await client.disconnect(); } catch (x) { /* ignore */ }
        throw new Error('OPC UA connect ' + self.map.endpoint + ' failed: ' + String(e.message).split('\n')[0]);
      } finally { self.connecting = null; }
    })();
    return this.connecting;
  }
  drop() {
    const s = this.session, c = this.client; this.session = null; this.client = null;
    if (s) s.close().catch(function () {});
    if (c) c.disconnect().catch(function () {});
  }
}

function asNumber(v) { if (typeof v === 'boolean') return v ? 1 : 0; if (v !== null && typeof v === 'object' && typeof v.toString === 'function' && !Array.isArray(v)) return Number(v.toString()); return Number(v); }

class OpcUaAdapter {
  constructor() { this.endpoints = {}; }
  _target(device) {
    const map = codec.parseMap(device);
    if (!map.endpoint) throw new Error('register_map.endpoint (opc.tcp://host:port) is not configured');
    const key = map.endpoint + '|' + (map.security_mode || 'None') + '|' + (map.security_policy || 'None');
    if (!this.endpoints[key]) this.endpoints[key] = new Endpoint(key, map);
    return { ep: this.endpoints[key], map: map };
  }
  async read(device) {
    const t = this._target(device);
    const entries = t.map.read || [];
    if (!entries.length) return [];
    const L = lib();
    const session = await t.ep.getSession();
    let dvs;
    try { dvs = await session.read(entries.map(function (r) { return { nodeId: r.node_id, attributeId: L.AttributeIds.Value }; })); }
    catch (e) { t.ep.drop(); throw new Error('OPC UA read failed: ' + String(e.message).split('\n')[0]); }
    const out = []; const bad = [];
    dvs.forEach(function (dv, i) {
      const r = entries[i];
      const v = dv.value ? asNumber(dv.value.value) : NaN;
      if (dv.statusCode !== L.StatusCodes.Good || !isFinite(v)) { bad.push(r.node_id + ' ' + dv.statusCode.name); return; }
      out.push({ metric: r.metric, value: v * (r.scale === undefined ? 1 : Number(r.scale)) + (Number(r.offset) || 0), unit: r.unit || '' });
    });
    if (!out.length) throw new Error('No good OPC UA values: ' + bad.join('; '));
    return out;
  }
  async write(device, command, value) {
    const t = this._target(device);
    const w = t.map.write;
    if (!w || !w.node_id) throw new Error('register_map.write.node_id is not configured for this actuator');
    const L = lib();
    const type = w.data_type || (command === 'set' ? 'Double' : 'Boolean');
    const on = command === 'on' || command === 'open';
    let v = command === 'set' ? Number(value) / (w.scale || 1) : on ? (w.on_value === undefined ? true : w.on_value) : (w.off_value === undefined ? false : w.off_value);
    if (type === 'Boolean') v = v === true || v === 1 || v === 'true';
    else { v = Number(v); if (!isFinite(v)) throw new Error('Value is not numeric'); if (type !== 'Float' && type !== 'Double') v = Math.round(v); }
    const session = await t.ep.getSession();
    let status;
    try { status = await session.write({ nodeId: w.node_id, attributeId: L.AttributeIds.Value, value: { value: { dataType: L.DataType[type], value: v } } }); }
    catch (e) { t.ep.drop(); throw new Error('OPC UA write failed: ' + String(e.message).split('\n')[0]); }
    if (status !== L.StatusCodes.Good) throw new Error('OPC UA write rejected: ' + status.name);
  }
  close() { const e = this.endpoints; Object.keys(e).forEach(function (k) { e[k].drop(); }); this.endpoints = {}; }
}

function validate(map) {
  if (!map.endpoint || !/^opc\.tcp:\/\/[^\s]+$/.test(map.endpoint)) throw new Error('endpoint must be opc.tcp://host:port[/path]');
  if (map.username !== undefined || map.password !== undefined) throw new Error('Do not put OPC UA credentials in register_map; use GHN_OPCUA_USERNAME / GHN_OPCUA_PASSWORD');
  if (map.security_mode && ['None', 'Sign', 'SignAndEncrypt'].indexOf(map.security_mode) < 0) throw new Error('security_mode must be None, Sign or SignAndEncrypt');
  (map.read || []).forEach(function (r, i) { if (!r.metric || !r.node_id) throw new Error('read[' + i + '] needs metric and node_id'); });
  if (map.write) {
    if (!map.write.node_id) throw new Error('write.node_id is required');
    if (map.write.data_type && DATA_TYPES.indexOf(map.write.data_type) < 0) throw new Error('write.data_type must be one of ' + DATA_TYPES.join(', '));
  }
}

module.exports = { OpcUaAdapter: OpcUaAdapter, validate: validate };
