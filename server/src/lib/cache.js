'use strict';
/**
 * In-process cache for the value-chain and AI computations (growth model, pest risk, crop model, supply forecasts),
 * which are read by several pages and by the engine every cycle but change only when data changes.
 *
 * An entry is reused while it is younger than its TTL and the data generation has not moved on. The generation is
 * bumped by every successful write through the API (lib/http.js), by the hourly climate roll-up and by model
 * training, so a cached answer never outlives the data it was computed from by more than one request; the TTL
 * covers changes no request reports (new sensor readings, the date rolling over). Concurrent callers of a key that
 * is being computed share the one computation. Results are returned as stored: callers must not mutate them.
 */
let generation = 0;
const store = new Map(); // key -> { gen, at, value, ttl }
const pending = new Map(); // key -> { gen, promise }
const stats = { hits: 0, misses: 0, shared: 0, invalidations: 0, saved_ms: 0 };
const MAX = 500;

/** The data changed: every entry is stale from now on. */
function invalidate(reason) { generation++; stats.invalidations++; stats.last_reason = reason || null; }

/**
 * Cached result of fn() under key, for ttlMs. fn is async. Returns the value (not a copy).
 */
async function memo(key, ttlMs, fn) {
  const now = Date.now();
  const e = store.get(key);
  if (e && e.gen === generation && now - e.at < ttlMs) { stats.hits++; stats.saved_ms += e.cost; return e.value; }
  const p = pending.get(key);
  if (p && p.gen === generation) { stats.shared++; return p.promise; }
  stats.misses++;
  const gen = generation; const t0 = Date.now();
  const promise = Promise.resolve().then(fn).then(function (value) {
    if (gen === generation) {
      if (store.size >= MAX) store.delete(store.keys().next().value);
      store.set(key, { gen: gen, at: Date.now(), value: value, cost: Date.now() - t0 });
    }
    return value;
  });
  pending.set(key, { gen: gen, promise: promise });
  const done = function () { const q = pending.get(key); if (q && q.promise === promise) pending.delete(key); };
  promise.then(done, done);
  return promise;
}

function info() {
  const n = stats.hits + stats.misses + stats.shared;
  return { generation: generation, entries: store.size, hits: stats.hits, misses: stats.misses, shared: stats.shared, invalidations: stats.invalidations,
    hit_rate: n ? Math.round(1000 * (stats.hits + stats.shared) / n) / 10 : null, saved_ms: stats.saved_ms, last_reason: stats.last_reason || null,
    keys: Array.from(store.keys()).slice(0, 50) };
}
function clear() { store.clear(); pending.clear(); invalidate('cleared'); }

module.exports = { memo: memo, invalidate: invalidate, info: info, clear: clear };
