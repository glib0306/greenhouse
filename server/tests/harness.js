'use strict';
/** Minimal unit-test harness (the shared node_modules has no test framework): test(name, fn), fn may be async. */
const tests = [];
let current = null;
function test(name, fn) { tests.push({ file: current, name: name, fn: fn }); }
function setFile(f) { current = f; }
module.exports = { test: test, tests: tests, setFile: setFile };
