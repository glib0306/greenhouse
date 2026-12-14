'use strict';
/**
 * Shared Modbus register-map handling for the TCP and RTU adapters.
 *
 * register_map:
 *   { "unit": 1,
 *     "read":  [{ "metric": "temperature", "register": 0, "fc": 3, "type": "int16", "scale": 0.1, "offset": 0, "unit": "°C",
 *                 "word_order": "BE" }],
 *     "write": { "type": "coil" | "register", "address": 0, "scale": 1 } }
 *
 * fc: 3 = holding registers (default), 4 = input registers.
 * type: uint16 (default), int16, uint32, int32, float32. 32-bit values span two registers;
 *       word_order "BE" = high word first (default), "LE" = low word first.
 * The legacy flag "signed": true means int16.
 */

const TYPES = { uint16: 1, int16: 1, uint32: 2, int32: 2, float32: 2 };

function parseMap(device) {
  let map = {};
  try { map = device.register_map ? JSON.parse(device.register_map) : {}; } catch (e) { throw new Error('Invalid register_map JSON'); }
  return map;
}

function entryType(r) { return r.type || (r.signed ? 'int16' : 'uint16'); }
function wordCount(r) {
  const n = TYPES[entryType(r)];
  if (!n) throw new Error('Unsupported register type "' + r.type + '" for ' + r.metric);
  return n;
}

/** words: array of 16-bit unsigned register values (length = wordCount). */
function decode(r, words) {
  const t = entryType(r);
  let raw;
  if (t === 'uint16') raw = words[0];
  else if (t === 'int16') raw = words[0] > 0x7fff ? words[0] - 0x10000 : words[0];
  else {
    const hi = r.word_order === 'LE' ? words[1] : words[0];
    const lo = r.word_order === 'LE' ? words[0] : words[1];
    const b = Buffer.alloc(4); b.writeUInt16BE(hi, 0); b.writeUInt16BE(lo, 2);
    raw = t === 'uint32' ? b.readUInt32BE(0) : t === 'int32' ? b.readInt32BE(0) : b.readFloatBE(0);
  }
  const v = raw * (r.scale === undefined ? 1 : Number(r.scale)) + (Number(r.offset) || 0);
  return { metric: r.metric, value: Math.round(v * 1e6) / 1e6, unit: r.unit || '' };
}

/** What to write for an actuator command. Returns { kind: 'coil', on } or { kind: 'register', value }. */
function encodeWrite(map, command, value) {
  const w = map.write;
  if (!w || w.address === undefined) throw new Error('register_map.write is not configured for this actuator');
  const on = command === 'on' || command === 'open' || (command === 'set' && Number(value) > 0);
  if (w.type === 'coil') return { kind: 'coil', address: Number(w.address), on: on };
  const v = command === 'set' ? Math.round(Number(value) / (w.scale || 1)) : (on ? 1 : 0);
  if (!(v >= 0 && v <= 0xffff)) throw new Error('Register value out of range: ' + v);
  return { kind: 'register', address: Number(w.address), value: v };
}

function validate(map, protocol) {
  (map.read || []).forEach(function (r, i) {
    if (!r.metric) throw new Error('read[' + i + '].metric is required');
    if (!(Number.isInteger(r.register) && r.register >= 0 && r.register <= 0xffff)) throw new Error('read[' + i + '].register must be 0-65535');
    if (r.fc !== undefined && r.fc !== 3 && r.fc !== 4) throw new Error('read[' + i + '].fc must be 3 or 4');
    wordCount(r);
  });
  if (map.write && !(Number.isInteger(map.write.address) && map.write.address >= 0)) throw new Error('write.address must be a non-negative integer');
  if (map.unit !== undefined && !(Number.isInteger(map.unit) && map.unit >= 0 && map.unit <= 247)) throw new Error(protocol + ' unit id must be 0-247');
}

module.exports = { parseMap: parseMap, wordCount: wordCount, decode: decode, encodeWrite: encodeWrite, validate: validate };
