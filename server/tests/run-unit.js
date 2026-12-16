'use strict';
/**
 * Unit tests: pure functions of the server, no database or running API needed.
 *   npm run test:unit            all files in server/tests/unit
 *   npm run test:unit -- metrics only files whose name contains "metrics"
 * The API and database are covered by npm test (scripts/smoke-test.js) against a running server.
 */
const fs = require('fs');
const path = require('path');
const h = require('./harness');

const dir = path.join(__dirname, 'unit');
const only = process.argv[2];
const files = fs.readdirSync(dir).filter(function (f) { return /\.test\.js$/.test(f) && (!only || f.indexOf(only) >= 0); }).sort();
files.forEach(function (f) { h.setFile(f); require(path.join(dir, f)); });

(async function () {
  let pass = 0, fail = 0; const t0 = Date.now(); let last = null;
  for (const t of h.tests) {
    if (t.file !== last) { console.log('\n' + t.file); last = t.file; }
    try { await t.fn(); pass++; console.log('  ok   ' + t.name); }
    catch (e) { fail++; console.log('  FAIL ' + t.name + '\n       ' + String(e && e.message || e).split('\n').join('\n       ')); }
  }
  console.log('\n' + pass + ' passed, ' + fail + ' failed (' + files.length + ' files, ' + (Date.now() - t0) + ' ms)');
  process.exit(fail ? 1 : 0);
})();
