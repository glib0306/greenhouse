'use strict';
/**
 * Adapter self-test: runs each protocol adapter against an in-process test peer.
 *   Modbus TCP     modbus-serial ServerTCP
 *   Modbus RTU     RTU frames over TCP (as an RS485-to-Ethernet gateway would pass them), small CRC16 slave
 *   MQTT           minimal broker built on mqtt-packet (QoS 0/1, exact topics, no persistence)
 *   OPC UA         node-opcua server
 *   Serial lines   serialport SerialPortMock (USB / RS232 text-line instruments)
 * Each test also checks the failure path (peer stopped -> read rejects). Nothing touches the database.
 *
 *   node server/scripts/adapter-test.js
 */
const net = require('net');
const path = require('path');
const os = require('os');
const fs = require('fs');

let failures = 0;
function ok(cond, msg) { console.log((cond ? '  ok   ' : '  FAIL ') + msg); if (!cond) failures++; }
function near(a, b) { return Math.abs(a - b) < 1e-6; }
async function rejects(p, re, msg) {
  try { await p; ok(false, msg + ' (expected an error)'); } catch (e) { ok(re.test(e.message), msg + ' -> ' + e.message.split('\n')[0]); }
}
function byMetric(rows) { const o = {}; rows.forEach(function (r) { o[r.metric] = r.value; }); return o; }
function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
function freePort() { return new Promise(function (res) { const s = net.createServer().listen(0, '127.0.0.1', function () { const p = s.address().port; s.close(function () { res(p); }); }); }); }
function floatWords(f) { const b = Buffer.alloc(4); b.writeFloatBE(f, 0); return [b.readUInt16BE(0), b.readUInt16BE(2)]; }

const SENSOR_MAP = {
  unit: 1,
  read: [
    { metric: 'temperature', register: 0, type: 'int16', scale: 0.1, unit: '°C' },
    { metric: 'humidity', register: 1, type: 'float32', unit: '%' },
    { metric: 'co2', register: 10, fc: 4, unit: 'ppm' }
  ],
  write: { type: 'coil', address: 0 }
};

// ---------------------------------------------------------------- Modbus TCP
async function testModbusTcp() {
  console.log('Modbus TCP');
  const ModbusRTU = require('modbus-serial');
  const { ModbusTcpAdapter } = require('../src/cps/adapters');
  const hr = [0xFF1B /* -229 -> -22.9 */].concat(floatWords(61.25)); const ir = {}; ir[10] = 812; const coils = {};
  const port = await freePort();
  const server = new ModbusRTU.ServerTCP({
    getHoldingRegister: function (a) { return hr[a] || 0; },
    getInputRegister: function (a) { return ir[a] || 0; },
    getCoil: function (a) { return !!coils[a]; },
    setCoil: function (a, v) { coils[a] = v; },
    setRegister: function (a, v) { hr[a] = v; }
  }, { host: '127.0.0.1', port: port, unitID: 1 });
  await sleep(200);
  const a = new ModbusTcpAdapter();
  const dev = { id: 1, code: 'T1', address: '127.0.0.1:' + port, register_map: JSON.stringify(SENSOR_MAP) };
  const v = byMetric(await a.read(dev));
  ok(near(v.temperature, -22.9), 'int16 scaled = ' + v.temperature);
  ok(near(v.humidity, 61.25), 'float32 BE = ' + v.humidity);
  ok(v.co2 === 812, 'FC04 input register = ' + v.co2);
  await a.write(dev, 'on'); ok(coils[0] === true, 'FC05 coil on');
  const regDev = { id: 2, address: '127.0.0.1:' + port, register_map: JSON.stringify({ unit: 1, write: { type: 'register', address: 5, scale: 0.1 } }) };
  await a.write(regDev, 'set', 42.5); ok(hr[5] === 425, 'FC06 register set 42.5 -> ' + hr[5]);
  await new Promise(function (r) { server.close(r); });
  await rejects(a.read(dev), /ECONNREFUSED|timeout|closed/i, 'server stopped -> read rejects');
}

// ---------------------------------------------------------------- Modbus RTU (over TCP)
function crc16(buf) {
  let crc = 0xFFFF;
  for (let i = 0; i < buf.length; i++) { crc ^= buf[i]; for (let j = 0; j < 8; j++) crc = (crc & 1) ? (crc >> 1) ^ 0xA001 : crc >> 1; }
  return crc;
}
function withCrc(b) { const c = crc16(b); return Buffer.concat([b, Buffer.from([c & 0xff, c >> 8])]); }

function rtuSlave(unitId, regs) {
  const seen = { frames: 0, units: [] };
  const server = net.createServer(function (sock) {
    let buf = Buffer.alloc(0);
    sock.on('data', function (d) {
      buf = Buffer.concat([buf, d]);
      while (buf.length >= 8) {
        const f = buf.slice(0, 8); buf = buf.slice(8);
        if (crc16(f.slice(0, 6)) !== f.readUInt16LE(6)) { seen.badCrc = true; continue; }
        seen.frames++; seen.units.push(f[0]);
        if (f[0] !== unitId) continue; // other slaves on the bus stay silent
        const fc = f[1], addr = f.readUInt16BE(2), qty = f.readUInt16BE(4);
        if (fc === 3 || fc === 4) {
          const table = fc === 3 ? regs.hr : regs.ir;
          const body = Buffer.alloc(3 + qty * 2); body[0] = unitId; body[1] = fc; body[2] = qty * 2;
          for (let i = 0; i < qty; i++) body.writeUInt16BE(table[addr + i] || 0, 3 + i * 2);
          sock.write(withCrc(body));
        } else if (fc === 5) { regs.coils[addr] = qty === 0xFF00; sock.write(f); }
        else if (fc === 6) { regs.hr[addr] = qty; sock.write(f); }
        else sock.write(withCrc(Buffer.from([unitId, fc | 0x80, 1])));
      }
    });
    sock.on('error', function () {});
  });
  return { server: server, seen: seen };
}

async function testModbusRtu() {
  console.log('Modbus RTU (RTU frames over TCP)');
  const { ModbusRtuAdapter } = require('../src/cps/modbusRtuAdapter');
  const regs = { hr: [235].concat(floatWords(55.5)), ir: {}, coils: {} }; regs.ir[10] = 640;
  const slave = rtuSlave(7, regs);
  const port = await freePort();
  await new Promise(function (r) { slave.server.listen(port, '127.0.0.1', r); });
  const a = new ModbusRtuAdapter();
  const map = Object.assign({}, SENSOR_MAP, { unit: 7, timeout_ms: 500 });
  const dev = { id: 3, code: 'R1', address: 'rtu-tcp://127.0.0.1:' + port, register_map: JSON.stringify(map) };
  const v = byMetric(await a.read(dev));
  ok(near(v.temperature, 23.5) && near(v.humidity, 55.5) && v.co2 === 640, 'read unit 7: ' + JSON.stringify(v));
  ok(!slave.seen.badCrc, 'all request CRCs valid');
  // Concurrent reads from two devices share the bus and must be serialized
  const other = { id: 4, code: 'R2', address: dev.address, register_map: JSON.stringify({ unit: 7, timeout_ms: 500, read: [{ metric: 'co2', register: 10, fc: 4 }] }) };
  const both = await Promise.all([a.read(dev), a.read(other), a.read(dev)]);
  ok(both.every(function (x) { return x.length; }), 'three concurrent reads on one bus succeed');
  await a.write(dev, 'on'); ok(regs.coils[0] === true, 'FC05 coil on');
  // A unit that does not answer times out but leaves the bus usable
  const silent = { id: 5, address: dev.address, register_map: JSON.stringify({ unit: 9, timeout_ms: 300, read: [{ metric: 'x', register: 0 }] }) };
  await rejects(a.read(silent), /timed out/i, 'unit 9 silent -> timeout');
  const again = byMetric(await a.read(dev)); ok(again.co2 === 640, 'bus still usable after a timeout');
  a.close();
  await new Promise(function (r) { slave.server.close(r); });
  await rejects(a.read(dev), /Cannot open|ECONNREFUSED/i, 'gateway stopped -> read rejects');
}

// ---------------------------------------------------------------- MQTT
function miniBroker() {
  const mqttPacket = require('mqtt-packet');
  const clients = new Set();
  const server = net.createServer(function (sock) {
    const parser = mqttPacket.parser({ protocolVersion: 4 });
    const subs = new Set();
    const me = { sock: sock, subs: subs };
    clients.add(me);
    const send = function (p) { if (!sock.destroyed) sock.write(mqttPacket.generate(p)); };
    parser.on('packet', function (p) {
      if (p.cmd === 'connect') send({ cmd: 'connack', returnCode: 0, sessionPresent: false });
      else if (p.cmd === 'subscribe') { p.subscriptions.forEach(function (s) { subs.add(s.topic); }); send({ cmd: 'suback', messageId: p.messageId, granted: p.subscriptions.map(function (s) { return Math.min(s.qos, 1); }) }); }
      else if (p.cmd === 'publish') {
        if (p.qos === 1) send({ cmd: 'puback', messageId: p.messageId });
        server.emit('published', p.topic, p.payload);
        clients.forEach(function (c) { if (c.subs.has(p.topic)) c.sock.write(mqttPacket.generate({ cmd: 'publish', topic: p.topic, payload: p.payload, qos: 0, retain: false })); });
      } else if (p.cmd === 'pingreq') send({ cmd: 'pingresp' });
      else if (p.cmd === 'disconnect') sock.end();
    });
    sock.on('data', function (d) { parser.parse(d); });
    sock.on('close', function () { clients.delete(me); });
    sock.on('error', function () {});
  });
  server.kill = function () { clients.forEach(function (c) { c.sock.destroy(); }); return new Promise(function (r) { server.close(r); }); };
  return server;
}

async function testMqtt() {
  console.log('MQTT');
  const mqtt = require('mqtt');
  const { MqttAdapter } = require('../src/cps/mqttAdapter');
  const broker = miniBroker();
  const port = await freePort();
  await new Promise(function (r) { broker.listen(port, '127.0.0.1', r); });
  const url = 'mqtt://127.0.0.1:' + port;
  const a = new MqttAdapter();
  const dev = { id: 6, code: 'M1', register_map: JSON.stringify({
    broker: url, max_age_s: 2,
    read: [{ metric: 'temperature', topic: 'gh01/z1/th1', json_path: 'data.t', unit: '°C' }, { metric: 'humidity', topic: 'gh01/z1/rh', unit: '%' }],
    write: { topic: 'gh01/fan1/set', values: { on: 'ON', off: 'OFF' } }
  }) };
  await rejects(a.read(dev), /not connected|No fresh/i, 'first read before any data rejects');
  await sleep(400);
  const pub = mqtt.connect(url, { reconnectPeriod: 0 });
  await new Promise(function (r) { pub.on('connect', r); });
  pub.publish('gh01/z1/th1', JSON.stringify({ data: { t: 24.7 } }));
  pub.publish('gh01/z1/rh', '68.5');
  await sleep(300);
  const v = byMetric(await a.read(dev));
  ok(near(v.temperature, 24.7) && near(v.humidity, 68.5), 'json_path + plain payload: ' + JSON.stringify(v));
  const got = new Promise(function (r) { broker.once('published', function (t, p) { r(t + '=' + p.toString()); }); });
  await a.write(dev, 'on');
  ok((await got) === 'gh01/fan1/set=ON', 'write publishes mapped value (QoS 1 acked)');
  await sleep(2200);
  await rejects(a.read(dev), /No fresh/i, 'values older than max_age_s are not reported');
  pub.end(true);
  await broker.kill();
  await sleep(300);
  await rejects(a.write(dev, 'off'), /not connected/i, 'broker stopped -> write rejects');
  a.close();
}

// ---------------------------------------------------------------- OPC UA
async function testOpcUa() {
  console.log('OPC UA');
  const o = require('node-opcua');
  const { OpcUaAdapter } = require('../src/cps/opcuaAdapter');
  const port = await freePort();
  const pkiRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ghn-opcua-srv-'));
  const server = new o.OPCUAServer({ port: port, resourcePath: '/test', serverCertificateManager: new o.OPCUACertificateManager({ rootFolder: pkiRoot, automaticallyAcceptUnknownCertificate: true }) });
  await server.initialize();
  const ns = server.engine.addressSpace.getOwnNamespace();
  const folder = ns.addObject({ organizedBy: server.engine.addressSpace.rootFolder.objects, browseName: 'GH01' });
  let temp = 21.75; let fan = false;
  ns.addVariable({ componentOf: folder, browseName: 'Temp', nodeId: 's=GH01.Temp', dataType: 'Double', value: { get: function () { return new o.Variant({ dataType: o.DataType.Double, value: temp }); } } });
  ns.addVariable({ componentOf: folder, browseName: 'Fan', nodeId: 's=GH01.Fan', dataType: 'Boolean', accessLevel: 'CurrentRead | CurrentWrite', userAccessLevel: 'CurrentRead | CurrentWrite',
    value: { get: function () { return new o.Variant({ dataType: o.DataType.Boolean, value: fan }); }, set: function (v) { fan = v.value; return o.StatusCodes.Good; } } });
  await server.start();
  const nsIdx = ns.index;
  const endpoint = 'opc.tcp://127.0.0.1:' + port + '/test';
  const a = new OpcUaAdapter();
  const dev = { id: 7, code: 'O1', register_map: JSON.stringify({
    endpoint: endpoint,
    read: [{ metric: 'temperature', node_id: 'ns=' + nsIdx + ';s=GH01.Temp', unit: '°C' }, { metric: 'missing', node_id: 'ns=' + nsIdx + ';s=Nope' }],
    write: { node_id: 'ns=' + nsIdx + ';s=GH01.Fan', data_type: 'Boolean' }
  }) };
  const v = byMetric(await a.read(dev));
  ok(near(v.temperature, 21.75), 'read Double = ' + v.temperature);
  ok(v.missing === undefined, 'bad node skipped, good values still returned');
  await a.write(dev, 'on'); ok(fan === true, 'write Boolean on');
  await a.write(dev, 'off'); ok(fan === false, 'write Boolean off');
  temp = 25; ok(near(byMetric(await a.read(dev)).temperature, 25), 'session reused, new value read');
  await server.shutdown(0);
  await rejects(a.read(dev), /OPC UA/i, 'server stopped -> read rejects');
  a.close();
}

// ---------------------------------------------------------------- validation
/** USB / RS232 text-line adapter against serialport's in-memory mock port (no hardware). */
async function testSerial() {
  console.log('Serial text lines (USB / RS232)');
  const { SerialPortMock } = require('serialport');
  const { SerialLineAdapter } = require('../src/cps/serialAdapter');
  SerialPortMock.binding.reset();
  SerialPortMock.binding.createPort('/dev/ttyMOCK0', { echo: false, record: true });
  SerialPortMock.binding.createPort('/dev/ttyMOCK1', { echo: false, record: true });
  const opened = [];
  const open = function (p, map) { return new Promise(function (resolve, reject) { const sp = new SerialPortMock({ path: p, baudRate: Number(map.baud || 9600), autoOpen: false }); sp.open(function (e) { if (e) reject(e); else { opened.push(sp); resolve(sp); } }); }); };
  const a = new SerialLineAdapter(open);
  // polled instrument: answers READ with a key=value line
  const polled = { id: 1, address: '/dev/ttyMOCK0', register_map: JSON.stringify({ poll: 'READ\r\n', timeout_ms: 500, format: 'kv', fields: [{ metric: 'temperature', key: 'T', unit: '°C' }, { metric: 'humidity', key: 'H', unit: '%' }, { metric: 'co2', key: 'C', unit: 'ppm', scale: 10 }], write: { on: 'RELAY ON\r\n', off: 'RELAY OFF\r\n', set: 'SET {value}\r\n' } }) };
  const reading = a.read(polled);
  await sleep(30);
  const port0 = opened[0];
  ok(port0 && port0.port.recording.toString() === 'READ\r\n', 'poll command sent');
  port0.port.emitData(Buffer.from('T=21.5;H=63.2;C=48\r\n'));
  const r = byMetric(await reading);
  ok(near(r.temperature, 21.5) && near(r.humidity, 63.2) && near(r.co2, 480), 'kv line decoded with scale: ' + JSON.stringify(r));
  await a.write(polled, 'on'); await a.write(polled, 'set', '42');
  ok(port0.port.recording.toString().slice(-('RELAY ON\r\nSET 42\r\n').length) === 'RELAY ON\r\nSET 42\r\n', 'commands written as text');
  await rejects(a.write(polled, 'set', 'abc'), /number/, 'non-numeric set value refused');
  const shared = byMetric(await a.read(Object.assign({}, polled, { id: 4 })));
  ok(near(shared.temperature, 21.5), 'a second device on the same port within 0.5 s reuses the answer');
  await sleep(600);
  await rejects(a.read(polled), /No answer/, 'silent device times out');
  // streaming device: sends JSON lines on its own, newest line is used
  const stream = { id: 2, address: '/dev/ttyMOCK1', register_map: JSON.stringify({ format: 'json', max_age_ms: 2000, fields: [{ metric: 'soil_moisture', key: 'sm', unit: '%' }, { metric: 'root_temperature', key: 'rt', unit: '°C' }] }) };
  await rejects(a.read(stream), /No line/, 'no line yet -> read rejects');
  const port1 = opened[1];
  port1.port.emitData(Buffer.from('{"sm": 31.0, "rt": 19.0}\n{"sm": 32.5'));
  await sleep(20);
  port1.port.emitData(Buffer.from(', "rt": 19.4}\n'));
  await sleep(20);
  const s = byMetric(await a.read(stream));
  ok(near(s.soil_moisture, 32.5) && near(s.root_temperature, 19.4), 'JSON line split across chunks, newest used: ' + JSON.stringify(s));
  const codec = require('../src/cps/serialAdapter');
  const csv = byMetric(codec.parseLine({ format: 'csv', fields: [{ metric: 'temperature' }, { metric: 'humidity' }] }, '20.1, 55'));
  ok(near(csv.temperature, 20.1) && near(csv.humidity, 55), 'CSV line by field order');
  await a.close();
  await rejects(a.read({ id: 3, address: '', register_map: '{"fields":[{"metric":"temperature"}]}' }), /port missing/, 'missing port refused');
}

function testValidation() {
  console.log('register_map validation');
  const { validateDevice } = require('../src/cps/adapters');
  const bad = function (proto, map, re, msg) { try { validateDevice(proto, JSON.stringify(map)); ok(false, msg); } catch (e) { ok(re.test(e.message), msg + ' -> ' + e.message); } };
  const good = function (proto, map, msg) { try { validateDevice(proto, JSON.stringify(map)); ok(true, msg); } catch (e) { ok(false, msg + ' -> ' + e.message); } };
  good('modbus_rtu', SENSOR_MAP, 'valid Modbus map accepted');
  bad('modbus_tcp', { read: [{ metric: 'x', register: 70000 }] }, /0-65535/, 'register out of range');
  bad('modbus_tcp', { read: [{ metric: 'x', register: 1, type: 'float64' }] }, /Unsupported/, 'unknown type');
  bad('mqtt', { broker: 'mqtt://h', password: 'x' }, /credentials/, 'MQTT credentials refused');
  bad('mqtt', { read: [{ metric: 'x', topic: 'a/#' }] }, /wildcards/, 'MQTT wildcard refused');
  bad('opcua', { endpoint: 'http://x' }, /opc\.tcp/, 'OPC UA endpoint scheme');
  bad('opcua', { endpoint: 'opc.tcp://x:4840', write: { node_id: 'ns=1;s=a', data_type: 'Text' } }, /data_type/, 'OPC UA data_type');
  bad('opcua', '[1]', /object/, 'non-object map');
  good('serial', { poll: 'READ\r\n', format: 'kv', fields: [{ metric: 'temperature', key: 'T' }] }, 'valid serial map accepted');
  bad('serial', { format: 'xml', fields: [{ metric: 'temperature' }] }, /kv, json or csv/, 'serial format');
  bad('serial', { fields: [] }, /at least one/, 'serial fields required');
  bad('serial', { baud: 1234, fields: [{ metric: 'temperature' }] }, /standard rate/, 'serial baud rate');
}

(async function main() {
  const only = process.argv[2];
  const tests = { validation: testValidation, tcp: testModbusTcp, rtu: testModbusRtu, mqtt: testMqtt, opcua: testOpcUa, serial: testSerial };
  for (const k of Object.keys(tests)) {
    if (only && only !== k) continue;
    try { await tests[k](); } catch (e) { ok(false, k + ' crashed: ' + (e.stack || JSON.stringify(e))); }
  }
  console.log(failures ? '\n' + failures + ' FAILED' : '\nAll adapter tests passed');
  process.exit(failures ? 1 : 0);
})();
