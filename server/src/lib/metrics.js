'use strict';
/**
 * In-process performance metrics: API response times per route (p50 / p95 / p99 over the
 * last 500 calls of each route), request and error rates per minute for the last hour,
 * event-loop delay, memory and live-channel clients. Nothing leaves the server.
 */
const KEEP = 500;          // samples kept per route
const MINUTES = 60;        // per-minute buckets kept
const routes = new Map();  // 'GET /api/x/:id' -> { n, err, slow, sum, max, samples[], i }
const minutes = [];        // { t: minute start ms, n, err, sum }
const startedAt = Date.now();
let lag = { last: 0, max: 0, samples: [] };

function pct(sorted, p) {
  if (!sorted.length) return null;
  const i = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p / 100 * sorted.length) - 1));
  return sorted[i];
}
const r2 = function (x) { return x === null || x === undefined ? null : Math.round(x * 100) / 100; };

function bucket(now) {
  const t = now - now % 60000;
  let b = minutes[minutes.length - 1];
  if (!b || b.t !== t) { b = { t: t, n: 0, err: 0, sum: 0 }; minutes.push(b); while (minutes.length > MINUTES) minutes.shift(); }
  return b;
}

/** Called by lib/http.js when a response finishes. */
function record(method, pattern, status, ms) {
  const key = method + ' ' + pattern;
  let r = routes.get(key);
  if (!r) { r = { method: method, path: pattern, n: 0, err: 0, slow: 0, sum: 0, max: 0, samples: [], i: 0, last: 0 }; routes.set(key, r); }
  r.n++; r.sum += ms; if (ms > r.max) r.max = ms; r.last = Date.now();
  if (status >= 500) r.err++;
  if (ms > 1000) r.slow++;
  if (r.samples.length < KEEP) r.samples.push(ms); else { r.samples[r.i] = ms; r.i = (r.i + 1) % KEEP; }
  const b = bucket(Date.now()); b.n++; b.sum += ms; if (status >= 500) b.err++;
}

/** Event-loop delay: how late a 500 ms timer fires. High values mean the server is CPU-bound. */
let expected = Date.now() + 500;
setInterval(function () {
  const now = Date.now(); const d = Math.max(0, now - expected); expected = now + 500;
  lag.last = d; if (d > lag.max) lag.max = d;
  lag.samples.push(d); if (lag.samples.length > 240) lag.samples.shift();
}, 500).unref();

function routeStats(r) {
  const s = r.samples.slice().sort(function (a, b) { return a - b; });
  return { method: r.method, path: r.path, count: r.n, errors: r.err, slow: r.slow, avg_ms: r2(r.sum / r.n), p50_ms: r2(pct(s, 50)), p95_ms: r2(pct(s, 95)), p99_ms: r2(pct(s, 99)), max_ms: r2(r.max), last_at: new Date(r.last).toISOString() };
}

function snapshot(o) {
  o = o || {};
  const all = []; routes.forEach(function (r) { all.push(r); });
  const list = all.map(routeStats);
  const sortKey = ['p95_ms', 'count', 'avg_ms', 'errors', 'max_ms'].indexOf(o.sort) >= 0 ? o.sort : 'p95_ms';
  list.sort(function (a, b) { return (b[sortKey] || 0) - (a[sortKey] || 0); });
  const every = []; all.forEach(function (r) { every.push.apply(every, r.samples); }); every.sort(function (a, b) { return a - b; });
  const total = all.reduce(function (a, r) { return { n: a.n + r.n, err: a.err + r.err, slow: a.slow + r.slow }; }, { n: 0, err: 0, slow: 0 });
  const now = Date.now(); bucket(now);
  const perMin = [];
  for (let k = MINUTES - 1; k >= 0; k--) {
    const t = now - now % 60000 - k * 60000;
    const b = minutes.find(function (x) { return x.t === t; });
    perMin.push({ t: new Date(t).toISOString(), requests: b ? b.n : 0, errors: b ? b.err : 0, avg_ms: b && b.n ? r2(b.sum / b.n) : null });
  }
  const last5 = perMin.slice(-5);
  const ls = lag.samples.slice().sort(function (a, b) { return a - b; });
  const mem = process.memoryUsage();
  return {
    since: new Date(startedAt).toISOString(), uptime_s: Math.round(process.uptime()),
    totals: { requests: total.n, errors_5xx: total.err, slow_over_1s: total.slow, routes: list.length, p50_ms: r2(pct(every, 50)), p95_ms: r2(pct(every, 95)), p99_ms: r2(pct(every, 99)),
      rpm_5: Math.round(last5.reduce(function (a, b) { return a + b.requests; }, 0) / 5 * 10) / 10 },
    event_loop: { last_ms: lag.last, p95_ms: pct(ls, 95), max_ms: lag.max },
    memory_mb: { rss: Math.round(mem.rss / 1048576), heap_used: Math.round(mem.heapUsed / 1048576), heap_total: Math.round(mem.heapTotal / 1048576) },
    per_minute: perMin,
    routes: list.slice(0, Math.min(500, Math.max(1, Number(o.limit) || 50)))
  };
}

function reset() { routes.clear(); minutes.length = 0; lag = { last: 0, max: 0, samples: [] }; }

module.exports = { record: record, snapshot: snapshot, reset: reset, pct: pct };
