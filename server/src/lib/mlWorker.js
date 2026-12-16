'use strict';
/** Worker thread of lib/mlPool.js: runs one function of lib/ml.js per message and posts the result back. */
const { parentPort } = require('worker_threads');
const ml = require('./ml');

parentPort.on('message', function (m) {
  try {
    const f = ml[m.fn];
    if (typeof f !== 'function') throw new Error('unknown ml function ' + m.fn);
    parentPort.postMessage({ id: m.id, result: f.apply(null, m.args) });
  } catch (e) { parentPort.postMessage({ id: m.id, error: e && e.message ? e.message : String(e) }); }
});
