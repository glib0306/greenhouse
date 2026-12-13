'use strict';
/**
 * Modbus RTU adapter (RS485) using modbus-serial.
 *
 * devices.address:
 *   "COM3" or "/dev/ttyUSB0"        serial port (RS485 adapter)
 *   "rtu-tcp://192.168.1.50:4001"   RS485-to-Ethernet gateway in transparent mode (raw RTU frames over TCP)
 * register_map: see modbusCodec.js, plus serial settings
 *   { "unit": 3, "baud": 9600, "parity": "none" | "even" | "odd", "data_bits": 8, "stop_bits": 1, "timeout_ms": 1000, ... }
 *
 * All devices on one port share a single bus. Transactions are queued, because an RS485 bus carries
 * one request/response at a time; each request selects the device's unit id.
 */
const codec = require('./modbusCodec');

let ModbusRTU = null; // loaded on first use
function lib() { if (!ModbusRTU) ModbusRTU = require('modbus-serial'); return ModbusRTU; }

class Bus {
  constructor(key, open) { this.key = key; this.open = open; this.client = null; this.chain = Promise.resolve(); this.failedAt = 0; }
  /** Runs fn(client) after all earlier transactions on this bus have finished. */
  run(fn) {
    const self = this;
    const job = this.chain.then(async function () {
      if (!self.client || !self.client.isOpen) {
        if (Date.now() - self.failedAt < 5000) throw new Error('Bus ' + self.key + ' unavailable (retrying)');
        try { self.client = await self.open(); } catch (e) { self.failedAt = Date.now(); self.client = null; throw new Error('Cannot open ' + self.key + ': ' + ((e && e.message) || e)); }
      }
      try { return await fn(self.client); }
      catch (err) {
        // modbus-serial rejects with plain objects ({name, message, errno}); normalise to Error.
        const e = err instanceof Error ? err : new Error((err && err.message) || String(err));
        // Port-level errors close the bus so the next transaction reopens it; device timeouts keep it open.
        if (!/timed out|Timed out|exception/i.test(e.message || '')) self.close();
        throw e;
      }
    });
    this.chain = job.catch(function () {});
    return job;
  }
  close() { const c = this.client; this.client = null; if (c) { try { c.close(function () {}); } catch (e) { /* ignore */ } } }
}

class ModbusRtuAdapter {
  constructor() { this.buses = {}; }
  _target(device) {
    const map = codec.parseMap(device);
    const address = String(device.address || '').trim();
    if (!address) throw new Error('Device address (serial port or rtu-tcp://host:port) is not configured');
    const timeout = Number(map.timeout_ms) || 1000;
    let key, open;
    const m = /^rtu-tcp:\/\/([^:/]+):(\d+)$/.exec(address);
    if (m) {
      key = address;
      // Raw RTU frames (with CRC) over a TCP socket, as transparent RS485 gateways pass them.
      // Gateways that convert to Modbus TCP (MBAP header) are configured as protocol modbus_tcp instead.
      open = async function () { const c = new (lib())(); await c.connectTelnet(m[1], { port: Number(m[2]) }); c.setTimeout(timeout); return c; };
    } else {
      const opts = { baudRate: Number(map.baud) || 9600, parity: map.parity || 'none', dataBits: Number(map.data_bits) || 8, stopBits: Number(map.stop_bits) || 1 };
      key = address + '@' + opts.baudRate + ',' + opts.dataBits + opts.parity.charAt(0).toUpperCase() + opts.stopBits;
      open = async function () { const c = new (lib())(); await c.connectRTUBuffered(address, opts); c.setTimeout(timeout); return c; };
    }
    if (!this.buses[key]) this.buses[key] = new Bus(key, open);
    return { bus: this.buses[key], map: map, unit: map.unit === undefined ? 1 : Number(map.unit) };
  }
  async read(device) {
    const t = this._target(device);
    const entries = t.map.read || [];
    if (!entries.length) return [];
    return t.bus.run(async function (c) {
      c.setID(t.unit);
      const out = [];
      for (const r of entries) {
        const n = codec.wordCount(r);
        const res = r.fc === 4 ? await c.readInputRegisters(r.register, n) : await c.readHoldingRegisters(r.register, n);
        out.push(codec.decode(r, res.data));
      }
      return out;
    });
  }
  async write(device, command, value) {
    const t = this._target(device);
    const w = codec.encodeWrite(t.map, command, value);
    return t.bus.run(async function (c) {
      c.setID(t.unit);
      if (w.kind === 'coil') await c.writeCoil(w.address, w.on);
      else await c.writeRegister(w.address, w.value);
    });
  }
  close() { const b = this.buses; Object.keys(b).forEach(function (k) { b[k].close(); }); this.buses = {}; }
}

module.exports = { ModbusRtuAdapter: ModbusRtuAdapter };
