'use strict';
/**
 * Minimal ONNX writer (protobuf wire format by hand, opset 13), the Node twin of the exporter in analytics/vision.py.
 * Used by server/tools/model-package.js to build the TEST-ONLY pipeline model; real diagnosis models are trained elsewhere.
 */
function varint(n) { const b = []; do { let x = n % 128; n = Math.floor(n / 128); if (n) x |= 0x80; b.push(x); } while (n); return Buffer.from(b); }
function key(field, wire) { return varint(field * 8 + wire); }
function fInt(field, n) { return Buffer.concat([key(field, 0), varint(n)]); }
function fBytes(field, data) { const d = Buffer.isBuffer(data) ? data : Buffer.from(String(data), 'utf8'); return Buffer.concat([key(field, 2), varint(d.length), d]); }

/** Float32 tensor initializer. */
function tensor(name, dims, values) {
  const raw = Buffer.alloc(values.length * 4); values.forEach(function (v, i) { raw.writeFloatLE(v, i * 4); });
  return Buffer.concat(dims.map(function (d) { return fInt(1, d); }).concat([fInt(2, 1), fBytes(8, name), fBytes(9, raw)]));
}
function attrInt(name, v) { return Buffer.concat([fBytes(1, name), fInt(3, v), fInt(20, 2)]); }
function attrFloat(name, v) { const b = Buffer.alloc(4); b.writeFloatLE(v, 0); return Buffer.concat([fBytes(1, name), key(2, 5), b, fInt(20, 1)]); }
function node(op, inputs, outputs, name, attrs) {
  return Buffer.concat(inputs.map(function (i) { return fBytes(1, i); }).concat(outputs.map(function (o) { return fBytes(2, o); }), [fBytes(3, name), fBytes(4, op)], (attrs || []).map(function (a) { return fBytes(5, a); })));
}
function valueInfo(name, dims) {
  const shape = Buffer.concat(dims.map(function (d) { return fBytes(1, typeof d === 'number' ? fInt(1, d) : fBytes(2, d)); }));
  return Buffer.concat([fBytes(1, name), fBytes(2, fBytes(1, Buffer.concat([fInt(1, 1), fBytes(2, shape)])))]);
}
function model(nodes, inits, input, output, graphName) {
  const graph = Buffer.concat(nodes.map(function (n) { return fBytes(1, n); }).concat([fBytes(2, graphName)], inits.map(function (t) { return fBytes(5, t); }), [fBytes(11, valueInfo(input[0], input[1])), fBytes(12, valueInfo(output[0], output[1]))]));
  return Buffer.concat([fInt(1, 7), fBytes(2, 'greenhouse-iims'), fBytes(3, '1'), fBytes(7, graph), fBytes(8, Buffer.concat([fBytes(1, ''), fInt(2, 13)]))]);
}

/**
 * Image classifier of the simplest possible kind: mean colour of the image -> linear layer -> softmax.
 * x [1,3,S,S] -> GlobalAveragePool -> Flatten -> Gemm(W [K,3], b [K], transB) -> Softmax -> prob [1,K]
 */
function meanColourClassifier(weights, bias, size) {
  const K = bias.length;
  const W = []; weights.forEach(function (row) { row.forEach(function (v) { W.push(v); }); });
  return model([
    node('GlobalAveragePool', ['x'], ['gap'], 'gap'),
    node('Flatten', ['gap'], ['flat'], 'flatten', [attrInt('axis', 1)]),
    node('Gemm', ['flat', 'W', 'b'], ['z'], 'gemm', [attrInt('transB', 1), attrFloat('alpha', 1), attrFloat('beta', 1)]),
    node('Softmax', ['z'], ['prob'], 'softmax', [attrInt('axis', 1)])
  ], [tensor('W', [K, 3], W), tensor('b', [K], bias)], ['x', [1, 3, size, size]], ['prob', [1, K]], 'ghn_mean_colour_test');
}

/** Mean colour -> linear layer, no softmax: x [1,3,S,S] -> out [1,K] (TEST-ONLY counting model when K = 1). */
function meanColourLinear(weights, bias, size) {
  const K = bias.length;
  const W = []; weights.forEach(function (row) { row.forEach(function (v) { W.push(v); }); });
  return model([
    node('GlobalAveragePool', ['x'], ['gap'], 'gap'),
    node('Flatten', ['gap'], ['flat'], 'flatten', [attrInt('axis', 1)]),
    node('Gemm', ['flat', 'W', 'b'], ['out'], 'gemm', [attrInt('transB', 1), attrFloat('alpha', 1), attrFloat('beta', 1)])
  ], [tensor('W', [K, 3], W), tensor('b', [K], bias)], ['x', [1, 3, size, size]], ['out', [1, K]], 'ghn_mean_colour_linear_test');
}

module.exports = { meanColourClassifier: meanColourClassifier, meanColourLinear: meanColourLinear };
