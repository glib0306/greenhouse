'use strict';
/**
 * Machine-learning algorithms in plain JavaScript: no native modules, no Python, so they run inside the API on
 * every installation (desktop included) and stay deterministic. Sized for greenhouse data: hundreds to a few
 * thousand rows, tens of features.
 *   - ridge regression (closed form, standardised features)
 *   - gradient-boosted regression trees (depth-limited, shrinkage, row subsampling)
 *   - L2-regularised logistic regression (Newton / IRLS)
 *   - a per-group mean baseline every model must beat
 * A model is a plain JSON object ({type, ...}) so it can be stored in ml_models and reloaded.
 */

function mean(a) { let s = 0; for (let i = 0; i < a.length; i++) s += a[i]; return a.length ? s / a.length : 0; }
function quantile(a, q) {
  if (!a.length) return 0;
  const s = a.slice().sort(function (x, y) { return x - y; }); const pos = (s.length - 1) * q; const lo = Math.floor(pos), hi = Math.ceil(pos);
  return s[lo] + (s[hi] - s[lo]) * (pos - lo);
}
/** Deterministic pseudo-random generator (Park-Miller), so retraining the same data gives the same model. */
function rng(seed) { let s = (seed % 2147483646) + 1; return function () { s = (s * 16807) % 2147483647; return (s - 1) / 2147483646; }; }

/** Solve A x = b (n x n) by Gaussian elimination with partial pivoting. */
function solve(A, b) {
  const n = b.length; const M = A.map(function (r, i) { return r.slice().concat([b[i]]); });
  for (let c = 0; c < n; c++) {
    let p = c; for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    if (Math.abs(M[p][c]) < 1e-12) continue;
    const t = M[c]; M[c] = M[p]; M[p] = t;
    for (let r = 0; r < n; r++) {
      if (r === c) continue; const f = M[r][c] / M[c][c]; if (!f) continue;
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  return M.map(function (r, i) { return Math.abs(r[i]) < 1e-12 ? 0 : r[n] / r[i]; });
}

function fitScaler(X) {
  const d = X[0] ? X[0].length : 0; const mu = [], sd = [];
  for (let j = 0; j < d; j++) {
    const col = X.map(function (r) { return r[j]; }); const m = mean(col);
    const v = mean(col.map(function (x) { return (x - m) * (x - m); }));
    mu.push(m); sd.push(Math.sqrt(v) > 1e-9 ? Math.sqrt(v) : 1);
  }
  return { mu: mu, sd: sd };
}
function z(x, s) { return x.map(function (v, j) { return (v - s.mu[j]) / s.sd[j]; }); }

/* ---------------- Ridge regression ---------------- */
function ridgeFit(X, y, alpha) {
  const s = fitScaler(X); const Z = X.map(function (r) { return z(r, s); }); const d = s.mu.length; const ym = mean(y);
  const A = []; const b = [];
  for (let i = 0; i < d; i++) { A.push(new Array(d).fill(0)); b.push(0); }
  for (let r = 0; r < Z.length; r++) {
    const zr = Z[r]; const yr = y[r] - ym;
    for (let i = 0; i < d; i++) { b[i] += zr[i] * yr; for (let j = i; j < d; j++) A[i][j] += zr[i] * zr[j]; }
  }
  for (let i = 0; i < d; i++) { for (let j = 0; j < i; j++) A[i][j] = A[j][i]; A[i][i] += alpha; }
  return { type: 'ridge', alpha: alpha, mu: s.mu, sd: s.sd, w: solve(A, b), b: ym };
}
function ridgePredict(m, x) { let v = m.b; for (let j = 0; j < m.w.length; j++) v += m.w[j] * (x[j] - m.mu[j]) / m.sd[j]; return v; }

/* ---------------- Gradient-boosted regression trees ---------------- */
function treeFit(X, r, idx, depth, minLeaf, imp) {
  const node = { v: mean(idx.map(function (i) { return r[i]; })) };
  if (depth <= 0 || idx.length < 2 * minLeaf) return node;
  const n = idx.length; let tot = 0, tot2 = 0;
  idx.forEach(function (i) { tot += r[i]; tot2 += r[i] * r[i]; });
  const sse0 = tot2 - tot * tot / n;
  let best = null;
  const d = X[idx[0]].length;
  for (let f = 0; f < d; f++) {
    const o = idx.slice().sort(function (a, b) { return X[a][f] - X[b][f]; });
    let ls = 0, ls2 = 0;
    for (let k = 0; k < n - 1; k++) {
      const v = r[o[k]]; ls += v; ls2 += v * v;
      const nl = k + 1, nr = n - nl;
      if (nl < minLeaf || nr < minLeaf || X[o[k]][f] === X[o[k + 1]][f]) continue;
      const rs = tot - ls, rs2 = tot2 - ls2;
      const sse = (ls2 - ls * ls / nl) + (rs2 - rs * rs / nr);
      const gain = sse0 - sse;
      if (gain > 1e-12 && (!best || gain > best.gain)) best = { f: f, t: (X[o[k]][f] + X[o[k + 1]][f]) / 2, gain: gain };
    }
  }
  if (!best) return node;
  imp[best.f] = (imp[best.f] || 0) + best.gain;
  const L = idx.filter(function (i) { return X[i][best.f] <= best.t; }), R = idx.filter(function (i) { return X[i][best.f] > best.t; });
  return { f: best.f, t: best.t, l: treeFit(X, r, L, depth - 1, minLeaf, imp), r: treeFit(X, r, R, depth - 1, minLeaf, imp) };
}
function treePredict(n, x) { while (n.f !== undefined) n = x[n.f] <= n.t ? n.l : n.r; return n.v; }
function gbtFit(X, y, o) {
  o = Object.assign({ rounds: 200, lr: 0.05, depth: 3, minLeaf: 5, subsample: 0.8, seed: 7 }, o || {});
  const rand = rng(o.seed); const base = mean(y); const pred = y.map(function () { return base; }); const trees = []; const imp = {};
  for (let k = 0; k < o.rounds; k++) {
    const res = y.map(function (v, i) { return v - pred[i]; });
    const idx = []; for (let i = 0; i < y.length; i++) if (rand() < o.subsample) idx.push(i);
    if (idx.length < 2 * o.minLeaf) continue;
    const t = treeFit(X, res, idx, o.depth, o.minLeaf, imp);
    trees.push(t);
    for (let i = 0; i < y.length; i++) pred[i] += o.lr * treePredict(t, X[i]);
  }
  return { type: 'gbt', base: base, lr: o.lr, trees: trees, params: { rounds: o.rounds, lr: o.lr, depth: o.depth, minLeaf: o.minLeaf, subsample: o.subsample }, gain: imp };
}
function gbtPredict(m, x) { let v = m.base; for (let k = 0; k < m.trees.length; k++) v += m.lr * treePredict(m.trees[k], x); return v; }

/* ---------------- Logistic regression (L2, Newton) ---------------- */
function sigmoid(v) { return v >= 0 ? 1 / (1 + Math.exp(-v)) : Math.exp(v) / (1 + Math.exp(v)); }
function logisticFit(X, y, l2) {
  const s = fitScaler(X); const Z = X.map(function (r) { return [1].concat(z(r, s)); }); const d = Z[0].length;
  let w = new Array(d).fill(0); const pbar = Math.min(0.99, Math.max(0.01, mean(y))); w[0] = Math.log(pbar / (1 - pbar));
  for (let it = 0; it < 40; it++) {
    const H = []; const g = new Array(d).fill(0);
    for (let i = 0; i < d; i++) H.push(new Array(d).fill(0));
    for (let r = 0; r < Z.length; r++) {
      const zr = Z[r]; let v = 0; for (let j = 0; j < d; j++) v += w[j] * zr[j];
      const p = sigmoid(v); const e = p - y[r]; const ww = Math.max(p * (1 - p), 1e-6);
      for (let i = 0; i < d; i++) { g[i] += e * zr[i]; for (let j = i; j < d; j++) H[i][j] += ww * zr[i] * zr[j]; }
    }
    for (let i = 0; i < d; i++) { for (let j = 0; j < i; j++) H[i][j] = H[j][i]; if (i > 0) { H[i][i] += l2; g[i] += l2 * w[i]; } }
    const step = solve(H, g); let mx = 0;
    w = w.map(function (v, i) { mx = Math.max(mx, Math.abs(step[i])); return v - step[i]; });
    if (mx < 1e-7) break;
  }
  return { type: 'logistic', l2: l2, mu: s.mu, sd: s.sd, w: w };
}
function logisticPredict(m, x) { let v = m.w[0]; for (let j = 0; j < m.mu.length; j++) v += m.w[j + 1] * (x[j] - m.mu[j]) / m.sd[j]; return sigmoid(v); }

/* ---------------- Baseline: mean of the target per group (e.g. per crop) ---------------- */
function baselineFit(X, y, groupCols) {
  const sums = groupCols.map(function () { return [0, 0]; });
  X.forEach(function (x, i) { const k = groupCols.findIndex(function (c) { return x[c] === 1; }); if (k >= 0) { sums[k][0] += y[i]; sums[k][1]++; } });
  const overall = mean(y);
  return { type: 'baseline', cols: groupCols, means: sums.map(function (s) { return s[1] ? s[0] / s[1] : overall; }), overall: overall };
}
function baselinePredict(m, x) { const k = m.cols.findIndex(function (c) { return x[c] === 1; }); return k >= 0 ? m.means[k] : m.overall; }

function predict(m, x) {
  if (m.type === 'ridge') return ridgePredict(m, x);
  if (m.type === 'gbt') return gbtPredict(m, x);
  if (m.type === 'logistic') return logisticPredict(m, x);
  if (m.type === 'baseline') return baselinePredict(m, x);
  throw new Error('Unknown model type ' + m.type);
}

/* ---------------- Metrics ---------------- */
function r4(v) { return Math.round(v * 10000) / 10000; }
function regMetrics(y, p) {
  const n = y.length; if (!n) return null; const ym = mean(y); let ae = 0, se = 0, st = 0, ape = 0, na = 0;
  for (let i = 0; i < n; i++) { const e = p[i] - y[i]; ae += Math.abs(e); se += e * e; st += (y[i] - ym) * (y[i] - ym); if (Math.abs(y[i]) > 1e-9) { ape += Math.abs(e / y[i]); na++; } }
  let sa = 0, sb = 0; for (let i = 0; i < n; i++) { sa += Math.abs(y[i]); sb += y[i] - p[i]; }
  // WAPE = sum|e| / sum|y| (null when the actuals sum to 0); bias = mean(actual - predicted), positive = under-forecast
  return { n: n, mae: r4(ae / n), rmse: r4(Math.sqrt(se / n)), r2: st > 0 ? r4(1 - se / st) : null, mape: na ? r4(100 * ape / na) : null, wape: sa > 0 ? r4(100 * ae / sa) : null, bias: r4(sb / n) };
}
function auc(y, p) {
  const o = y.map(function (v, i) { return [p[i], v]; }).sort(function (a, b) { return a[0] - b[0]; });
  let rank = 0, sumPos = 0, nPos = 0, i = 0;
  while (i < o.length) { let j = i; while (j + 1 < o.length && o[j + 1][0] === o[i][0]) j++; const avg = (i + j) / 2 + 1; for (let k = i; k <= j; k++) if (o[k][1]) { sumPos += avg; nPos++; } i = j + 1; rank = j; }
  const nNeg = o.length - nPos; if (!nPos || !nNeg) return null;
  return (sumPos - nPos * (nPos + 1) / 2) / (nPos * nNeg);
}
function clsMetrics(y, p) {
  const n = y.length; if (!n) return null; let b = 0, ll = 0;
  for (let i = 0; i < n; i++) { b += (p[i] - y[i]) * (p[i] - y[i]); const q = Math.min(1 - 1e-6, Math.max(1e-6, p[i])); ll -= y[i] ? Math.log(q) : Math.log(1 - q); }
  const a = auc(y, p);
  return { n: n, positives: y.filter(Boolean).length, base_rate: r4(mean(y)), auc: a === null ? null : r4(a), brier: r4(b / n), logloss: r4(ll / n) };
}

module.exports = { mean: mean, quantile: quantile, rng: rng, solve: solve, ridgeFit: ridgeFit, gbtFit: gbtFit, logisticFit: logisticFit, baselineFit: baselineFit, predict: predict, sigmoid: sigmoid, regMetrics: regMetrics, clsMetrics: clsMetrics };
