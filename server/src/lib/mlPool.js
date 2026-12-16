'use strict';
/**
 * Model fitting off the API thread (SRS 8.1: background processing for expensive AI operations).
 *
 * run(fn, ...args) calls lib/ml.js fn(...args) in a worker thread and resolves with its result, so the API keeps
 * answering (and the control engine keeps polling) while a yield or pest model trains. Up to SIZE workers
 * (GHN_ML_WORKERS, default: CPU cores - 1, at most 4; 0 runs everything on the API thread as before) are started
 * on first use and stop after IDLE_MS without work. A worker that crashes is replaced; its job fails with the error.
 * Arguments and results are plain arrays and objects (copied between threads).
 */
const path = require('path');
const os = require('os');
const ml = require('./ml');

let Worker = null; try { Worker = require('worker_threads').Worker; } catch (e) { Worker = null; }
const env = process.env.GHN_ML_WORKERS;
const SIZE = env !== undefined && env !== '' ? Math.max(0, Math.min(16, parseInt(env, 10) || 0)) : Math.max(1, Math.min(4, os.cpus().length - 1));
const IDLE_MS = 60000;
const workers = []; // { w, busy, timer }
const queue = []; // { id, fn, args, resolve, reject }
const jobs = new Map(); // id -> job
let seq = 0;
const stats = { jobs: 0, inline: 0, failed: 0, ms: 0, max_workers: 0 };

function spawnWorker() {
  const slot = { w: new Worker(path.join(__dirname, 'mlWorker.js')), busy: null, timer: null };
  slot.w.on('message', function (m) {
    const job = jobs.get(m.id); jobs.delete(m.id); slot.busy = null;
    if (job) { stats.ms += Date.now() - job.t0; if (m.error) { stats.failed++; job.reject(new Error(m.error)); } else job.resolve(m.result); }
    next();
  });
  slot.w.on('error', function (e) {
    const job = slot.busy ? jobs.get(slot.busy) : null; if (job) { jobs.delete(slot.busy); stats.failed++; job.reject(e); }
    remove(slot); next();
  });
  slot.w.on('exit', function () { remove(slot); });
  workers.push(slot); stats.max_workers = Math.max(stats.max_workers, workers.length);
  return slot;
}
function remove(slot) { const i = workers.indexOf(slot); if (i >= 0) workers.splice(i, 1); if (slot.timer) clearTimeout(slot.timer); }
function idle(slot) {
  if (slot.timer) clearTimeout(slot.timer);
  slot.w.unref(); // an idle worker does not keep a script (seed, tests) from exiting
  slot.timer = setTimeout(function () { if (!slot.busy) { remove(slot); slot.w.terminate(); } }, IDLE_MS);
  if (slot.timer.unref) slot.timer.unref();
}
function next() {
  while (queue.length) {
    let slot = workers.filter(function (s) { return !s.busy; })[0];
    if (!slot && workers.length < SIZE) slot = spawnWorker();
    if (!slot) return;
    const job = queue.shift(); slot.busy = job.id; if (slot.timer) { clearTimeout(slot.timer); slot.timer = null; }
    jobs.set(job.id, job); job.t0 = Date.now(); slot.w.ref(); // holds the process only while working
    slot.w.postMessage({ id: job.id, fn: job.fn, args: job.args });
  }
  workers.forEach(function (s) { if (!s.busy) idle(s); });
}

function run(fn) {
  const args = Array.prototype.slice.call(arguments, 1);
  stats.jobs++;
  if (!SIZE || !Worker) { stats.inline++; return Promise.resolve().then(function () { return ml[fn].apply(null, args); }); }
  return new Promise(function (resolve, reject) { queue.push({ id: ++seq, fn: fn, args: args, resolve: resolve, reject: reject }); next(); });
}

function info() { return { size: SIZE, threads: !!Worker && SIZE > 0, running: workers.length, busy: workers.filter(function (s) { return s.busy; }).length, queued: queue.length, jobs: stats.jobs, inline: stats.inline, failed: stats.failed, max_workers: stats.max_workers, busy_ms: stats.ms }; }

module.exports = { run: run, info: info, SIZE: SIZE };
