'use strict';
/**
 * Deterministic calculation library: every formula of the two engineering references in plain JavaScript
 * (no native modules, no Python), so the engine, the routes and the tests share one implementation.
 *   - Greenhouse IIMS Technical Reference v1.0 (sections 02-08, 11)
 *   - Eagle ERP, MES & CPS Mathematical models, AI methods and industrial algorithms (sections 2-15)
 *
 * Conventions (both references): SI units unless a parameter says otherwise; an undefined ratio (zero
 * denominator, no data) returns null, never 0 or Infinity; inputs are not mutated. Optimisers say what they are:
 * the job-shop solver is a Giffler-Thompson heuristic with restarts, not an exact CP-SAT solver; MPC uses a
 * bounded pattern search on the plant model; LP problems with network structure (transportation, single-item
 * aggregate planning) are solved exactly as minimum-cost flows.
 *
 * Every function is listed in CATALOG (name, group, arguments, reference) for the /engineering API.
 */
const ml = require('./ml');

// ---------------------------------------------------------------- helpers
function isNum(v) { return typeof v === 'number' && isFinite(v); }
function num(v, d) { const n = v === null || v === undefined || v === '' ? NaN : Number(v); return isFinite(n) ? n : d; }
function div(a, b) { return isNum(a) && isNum(b) && b !== 0 ? a / b : null; }
function sum(a) { let s = 0; for (let i = 0; i < a.length; i++) s += a[i]; return s; }
function mean(a) { return a && a.length ? sum(a) / a.length : null; }
function clamp(x, a, b) { return Math.max(a, Math.min(b, x)); }
function round(v, d) { if (!isNum(v)) return null; const f = Math.pow(10, d === undefined ? 4 : d); return Math.round(v * f) / f; }
function req(o, k) { const v = o[k]; if (!isNum(Number(v)) || v === null || v === '' || v === undefined) throw new Error('Missing or invalid number: ' + k); return Number(v); }
function arr(v, name) { if (!Array.isArray(v)) throw new Error((name || 'value') + ' must be an array'); return v.map(Number); }
/** Seeded generator (Park-Miller) so stochastic methods (isolation forest, EnKF, DES) are reproducible. */
function rng(seed) { return ml.rng(seed === undefined ? 1 : seed); }
function gauss(r) { let u = 0, v = 0; while (!u) u = r(); while (!v) v = r(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); }

// ---------------------------------------------------------------- linear algebra (small dense matrices)
const mat = {
  zeros: function (r, c) { const m = []; for (let i = 0; i < r; i++) { m.push(new Array(c).fill(0)); } return m; },
  eye: function (n) { const m = mat.zeros(n, n); for (let i = 0; i < n; i++) m[i][i] = 1; return m; },
  T: function (A) { return A[0].map(function (_, j) { return A.map(function (r) { return r[j]; }); }); },
  mul: function (A, B) {
    const n = A.length, m = B[0].length, k = B.length; const C = mat.zeros(n, m);
    for (let i = 0; i < n; i++) for (let j = 0; j < m; j++) { let s = 0; for (let t = 0; t < k; t++) s += A[i][t] * B[t][j]; C[i][j] = s; }
    return C;
  },
  add: function (A, B) { return A.map(function (r, i) { return r.map(function (v, j) { return v + B[i][j]; }); }); },
  sub: function (A, B) { return A.map(function (r, i) { return r.map(function (v, j) { return v - B[i][j]; }); }); },
  scale: function (A, s) { return A.map(function (r) { return r.map(function (v) { return v * s; }); }); },
  col: function (v) { return v.map(function (x) { return [x]; }); },
  flat: function (A) { return A.map(function (r) { return r[0]; }); },
  /** Inverse by Gauss-Jordan with partial pivoting; null when singular. */
  inv: function (A) {
    const n = A.length; const M = A.map(function (r, i) { return r.concat(mat.eye(n)[i]); });
    for (let c = 0; c < n; c++) {
      let p = c; for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
      if (Math.abs(M[p][c]) < 1e-12) return null;
      const t = M[c]; M[c] = M[p]; M[p] = t;
      const d = M[c][c]; for (let j = 0; j < 2 * n; j++) M[c][j] /= d;
      for (let r = 0; r < n; r++) { if (r === c) continue; const f = M[r][c]; if (!f) continue; for (let j = 0; j < 2 * n; j++) M[r][j] -= f * M[c][j]; }
    }
    return M.map(function (r) { return r.slice(n); });
  },
  m: function (v) { return Array.isArray(v[0]) ? v : [v]; }
};
function asMat(v, rows) { if (isNum(v)) return [[v]]; if (Array.isArray(v) && !Array.isArray(v[0])) return rows ? mat.col(v) : [v]; return v; }

// ================================================================ GREENHOUSE IIMS 02: climate physics
const climate = {
  /** Saturation vapour pressure (kPa), T in °C (Tetens): e(T) = 0.6108 exp(17.27 T / (T + 237.3)). */
  svp: function (T) { return 0.6108 * Math.exp(17.27 * T / (T + 237.3)); },
  /** Air VPD (kPa) = e(T) (1 - RH/100). 25 °C, 70 % -> 0.95 kPa. */
  vpd: function (T, RH) { return climate.svp(T) * (1 - RH / 100); },
  /** Leaf VPD (kPa) = e(Tleaf) - RH e(Tair) / 100; negative: condensation potential on the leaf. */
  leafVpd: function (Tleaf, Tair, RH) { return climate.svp(Tleaf) - RH * climate.svp(Tair) / 100; },
  /** Dew point (°C, Magnus): g = ln(RH/100) + 17.27 T / (237.3 + T); Td = 237.3 g / (17.27 - g). RH must be > 0. */
  dewPoint: function (T, RH) { if (!(RH > 0)) return null; const g = Math.log(RH / 100) + 17.27 * T / (237.3 + T); return 237.3 * g / (17.27 - g); },
  /** Actual vapour pressure (kPa) from T and RH. */
  vapourPressure: function (T, RH) { return climate.svp(T) * RH / 100; },
  /** Absolute humidity w (kg/m3) = e / (Rv (T + 273.15)), Rv = 461.5 J/kg/K. */
  absoluteHumidity: function (T, RH) { return climate.vapourPressure(T, RH) * 1000 / (461.5 * (T + 273.15)); },
  /** CO2 ppm -> mass concentration (kg/m3) at T (°C) and pressure P (Pa): c = ppm 1e-6 P M / (R T). */
  co2KgM3: function (ppm, T, P) { return ppm * 1e-6 * (P || 101325) * 0.04401 / (8.314 * (T + 273.15)); },
  co2Ppm: function (kgM3, T, P) { return kgM3 * 8.314 * (T + 273.15) / ((P || 101325) * 0.04401) * 1e6; },
  /**
   * Heat balance: C dT/dt = Qsolar + Qheat - U A (T - Tout) - rho cp q (T - Tout) - lambda E.
   * C J/K, Q W, U W/m2/K, A m2, q m3/s, E kg/s, dt s. Returns dT/dt (K/s), the terms (W) and T after dt.
   */
  heatBalance: function (o) {
    const T = req(o, 'T'), Tout = req(o, 'Tout'), C = req(o, 'C');
    const rho = num(o.rho, 1.2), cp = num(o.cp, 1006), lambda = num(o.lambda, 2.45e6);
    const terms = { solar: num(o.Qsolar, 0), heat: num(o.Qheat, 0), envelope: -num(o.U, 0) * num(o.A, 0) * (T - Tout),
      ventilation: -rho * cp * num(o.q, 0) * (T - Tout), latent: -lambda * num(o.E, 0), other: num(o.Qother, 0) };
    const net = sum(Object.keys(terms).map(function (k) { return terms[k]; }));
    const dTdt = net / C; const dt = num(o.dt, 0);
    return { dTdt: dTdt, net_w: net, terms: terms, T_next: T + dTdt * dt };
  },
  /** Moisture balance: V dw/dt = E + Ffog - q (w - wout) - Fcond. w kg/m3, flows kg/s, q m3/s. */
  moistureBalance: function (o) {
    const V = req(o, 'V'), w = req(o, 'w'), wout = req(o, 'wout');
    const terms = { transpiration: num(o.E, 0), fog: num(o.Ffog, 0), ventilation: -num(o.q, 0) * (w - wout), condensation: -num(o.Fcond, 0) };
    const net = sum(Object.keys(terms).map(function (k) { return terms[k]; }));
    return { dwdt: net / V, terms: terms, w_next: w + net / V * num(o.dt, 0) };
  },
  /**
   * Condensation flux (kg/s) on a surface of area A (m2) colder than the air's dew point, mass-transfer model
   * F = h_m A (w_air - w_sat(Ts)), h_m (m/s) default 0.003; 0 when the surface is above the dew point.
   */
  condensation: function (o) {
    const Ts = req(o, 'Ts'), T = req(o, 'T'), RH = req(o, 'RH'); const A = num(o.A, 1), hm = num(o.hm, 0.003);
    const td = climate.dewPoint(T, RH); const wa = climate.absoluteHumidity(T, RH), ws = climate.absoluteHumidity(Ts, 100);
    return { dew_point: td, condensing: td !== null && Ts < td, flux_kg_s: Math.max(0, hm * A * (wa - ws)) };
  },
  /** CO2 mass balance: V dc/dt = q (cout - c) + Sinj - Ucrop. c kg/m3, q m3/s, Sinj and Ucrop kg/s. */
  co2Balance: function (o) {
    const V = req(o, 'V'), c = req(o, 'c'), cout = req(o, 'cout');
    const terms = { ventilation: num(o.q, 0) * (cout - c), injection: num(o.Sinj, 0), uptake: -num(o.Ucrop, 0) };
    const net = terms.ventilation + terms.injection + terms.uptake;
    return { dcdt: net / V, terms: terms, c_next: c + net / V * num(o.dt, 0) };
  }
};

// ================================================================ GREENHOUSE IIMS 03-04: light, physiology, crop models
const crop = {
  /** DLI (mol/m2/d) = 1e-6 PPFD t; PPFD umol/m2/s, t s. 300 for 16 h -> 17.28. */
  dli: function (ppfd, seconds) { return 1e-6 * ppfd * seconds; },
  /** DLI from samples [{ppfd, dt_s}] or [ppfd...] with a fixed dt_s. */
  dliSeries: function (samples, dtS) { let s = 0; samples.forEach(function (x) { s += typeof x === 'object' ? x.ppfd * x.dt_s : x * dtS; }); return s / 1e6; },
  /** Beer-Lambert interception: IPAR = PAR (1 - exp(-k LAI)). */
  ipar: function (par, lai, k) { return par * (1 - Math.exp(-(k === undefined ? 0.7 : k) * lai)); },
  /**
   * Leaf light response, non-rectangular hyperbola: A = [phi I + Amax - sqrt((phi I + Amax)^2 - 4 theta phi I Amax)] / (2 theta) - Rd.
   * theta = 0 is the rectangular hyperbola limit phi I Amax / (phi I + Amax).
   */
  lightResponse: function (I, o) {
    const phi = num(o.phi, 0.05), Amax = req(o, 'Amax'), theta = num(o.theta, 0.7), Rd = num(o.Rd, 0);
    const a = phi * I;
    if (theta <= 1e-9) return a * Amax / (a + Amax || 1) - Rd;
    return (a + Amax - Math.sqrt(Math.max(0, (a + Amax) * (a + Amax) - 4 * theta * a * Amax))) / (2 * theta) - Rd;
  },
  /** Potential electron transport J from absorbed PPFD (non-rectangular hyperbola with Jmax), alpha 0.3 e-/photon. */
  electronTransport: function (I, Jmax, theta, alpha) {
    const a = (alpha === undefined ? 0.3 : alpha) * I; const t = theta === undefined ? 0.7 : theta;
    return (a + Jmax - Math.sqrt(Math.max(0, (a + Jmax) * (a + Jmax) - 4 * t * a * Jmax))) / (2 * t);
  },
  /**
   * Farquhar-von Caemmerer-Berry C3: A = min(Wc, Wj, Wp) - Rd;
   * Wc = Vcmax (Ci - G*) / [Ci + Kc (1 + O/Ko)], Wj = J (Ci - G*) / [4 (Ci + 2 G*)], Wp = 3 TPU.
   * Consistent units: Ci, G*, Kc in umol/mol (or Pa), O and Ko in mmol/mol (or kPa). Defaults at 25 °C (Bernacchi 2001).
   */
  farquhar: function (o) {
    const Ci = req(o, 'Ci'), Vcmax = req(o, 'Vcmax');
    const gs = num(o.gammaStar, 42.75), Kc = num(o.Kc, 404.9), Ko = num(o.Ko, 278.4), O = num(o.O, 210), Rd = num(o.Rd, 0);
    const J = isNum(Number(o.J)) && o.J !== null && o.J !== undefined ? Number(o.J) : o.I !== undefined ? crop.electronTransport(Number(o.I), num(o.Jmax, 2 * Vcmax), o.theta, o.alpha) : null;
    const Wc = Vcmax * (Ci - gs) / (Ci + Kc * (1 + O / Ko));
    const Wj = J === null ? Infinity : J * (Ci - gs) / (4 * (Ci + 2 * gs));
    const Wp = isNum(Number(o.TPU)) && o.TPU !== undefined && o.TPU !== null ? 3 * Number(o.TPU) : Infinity;
    const w = Math.min(Wc, Wj, Wp);
    return { Wc: Wc, Wj: isFinite(Wj) ? Wj : null, Wp: isFinite(Wp) ? Wp : null, A: w - Rd, limiting: w === Wc ? 'rubisco' : w === Wj ? 'electron_transport' : 'tpu' };
  },
  /** Degree-days of one day: max(0, min((Tmax + Tmin)/2, Tupper) - Tbase). */
  gdd: function (Tmax, Tmin, Tbase, Tupper) { let m = (Tmax + Tmin) / 2; if (isNum(Tupper)) m = Math.min(m, Tupper); return Math.max(0, m - Tbase); },
  /** Sum over days [{tmax, tmin}]. */
  gddSum: function (days, Tbase, Tupper) { return sum(days.map(function (d) { return crop.gdd(Number(d.tmax), Number(d.tmin), Tbase, Tupper); })); },
  /** Monteith: B = RUE IPAR fT fW fN (g/m2/d from MJ/m2/d and g/MJ), stress factors clamped to 0..1. */
  rueBiomass: function (o) { const f = function (k) { return clamp(num(o[k], 1), 0, 1); }; return req(o, 'rue') * req(o, 'ipar') * f('fT') * f('fW') * f('fN'); },
  /** Organ allocation: B_i = p_i B (sum p_i = 1); fresh yield = B_fruit / fDM. */
  partition: function (B, p, fDM) {
    const keys = Object.keys(p); const s = sum(keys.map(function (k) { return Number(p[k]); }));
    if (Math.abs(s - 1) > 1e-6) throw new Error('Partition coefficients must sum to 1 (got ' + round(s, 6) + ')');
    const out = { organs: {} }; keys.forEach(function (k) { out.organs[k] = B * Number(p[k]); });
    out.fresh_fruit = out.organs.fruit !== undefined && fDM ? out.organs.fruit / fDM : null;
    return out;
  },
  freshYield: function (Bfruit, fDM) { return div(Bfruit, fDM); },
  /** Canopy gross photosynthesis (umol CO2/m2/s) by 3-point Gaussian integration of leaf light response over LAI. */
  canopyPhotosynthesis: function (I0, lai, k, leaf) {
    const G = [0.1127, 0.5, 0.8873], W = [0.2778, 0.4444, 0.2778]; let s = 0;
    for (let i = 0; i < 3; i++) { const L = lai * G[i]; const Il = k * I0 * Math.exp(-k * L); s += W[i] * Math.max(0, crop.lightResponse(Il, Object.assign({}, leaf, { Rd: 0 }))); }
    return s * lai;
  },
  /**
   * TOMSIM-type daily step for tomato (after Heuvelink 1999): canopy gross assimilation (Gaussian integration of the
   * leaf non-rectangular hyperbola), maintenance respiration of organ masses with Q10 = 2, conversion efficiency to
   * dry matter, partitioning between fruits and vegetative organs by relative sink strength (fruit sink grows with
   * the number of trusses formed, a temperature-driven development rate), LAI from leaf mass x SLA.
   * state {leaf, stem, root, fruit (g DM/m2), trusses}; climate {par (umol/m2/s daytime mean), daylength_h, t (°C), co2 (ppm)}.
   */
  tomsimStep: function (state, cl, prm) {
    const p = Object.assign({ sla: 0.0266, k: 0.72, phi: 0.055, amax: 30, theta: 0.7, cvf: 0.69, rm: { leaf: 0.03, stem: 0.015, root: 0.01, fruit: 0.01 },
      vegSinkPerTruss: 0, vegSink: 2.8, fruitSinkPerTruss: 1.0, trussRate: function (t) { return Math.max(0, -0.2863 + 0.1454 * Math.log(Math.max(t, 1))) ; }, rootShare: 0.15, leafShare: 0.6 }, prm || {});
    const s = Object.assign({ leaf: 40, stem: 30, root: 10, fruit: 0, trusses: 0 }, state || {});
    const T = num(cl.t, 20), co2 = num(cl.co2, 400), dl = num(cl.daylength_h, 12), par = num(cl.par, 300);
    const lai = s.leaf * p.sla;
    const amax = p.amax * clamp(1 + 0.35 * Math.log(co2 / 400), 0.7, 1.35) * clamp(1 - Math.abs(T - 24) / 20, 0.1, 1);
    const gross = crop.canopyPhotosynthesis(par, lai, p.k, { phi: p.phi, Amax: amax, theta: p.theta }); // umol CO2/m2/s
    const ch2o = gross * dl * 3600 * 1e-6 * 30;                                                       // g CH2O/m2/d
    const q10 = Math.pow(2, (T - 25) / 10);
    const rm = (s.leaf * p.rm.leaf + s.stem * p.rm.stem + s.root * p.rm.root + s.fruit * p.rm.fruit) * q10;
    const growth = Math.max(0, ch2o - rm) * p.cvf;
    const trusses = s.trusses + p.trussRate(T);
    const fruitSink = p.fruitSinkPerTruss * Math.max(0, trusses - 6); const vegSink = p.vegSink;
    const fFruit = fruitSink / (fruitSink + vegSink);
    const veg = growth * (1 - fFruit);
    const next = { leaf: s.leaf + veg * p.leafShare * (1 - p.rootShare), stem: s.stem + veg * (1 - p.leafShare) * (1 - p.rootShare), root: s.root + veg * p.rootShare, fruit: s.fruit + growth * fFruit, trusses: trusses };
    return { state: next, lai: next.leaf * p.sla, gross_ch2o: ch2o, maintenance: rm, growth: growth, fruit_fraction: fFruit };
  },
  /**
   * TOMGRO-type cohort adapter (after Jones et al. 1991, reduced): fruit cohorts by truss age; each cohort grows at a
   * temperature-dependent potential rate limited by the assimilate supply ratio; cohorts are harvested at maturity
   * (thermal time). state {cohorts: [{age_dd, dm}], ...tomsim state}; returns harvested dry matter.
   */
  tomgroStep: function (state, cl, prm) {
    const p = Object.assign({ mature_dd: 900, potential: 0.4 }, prm || {});
    const r = crop.tomsimStep(state, cl, prm); const T = num(cl.t, 20); const dd = Math.max(0, T - 10);
    const cohorts = (state && state.cohorts ? state.cohorts : []).map(function (c) { return { age_dd: c.age_dd, dm: c.dm }; });
    if (Math.floor(r.state.trusses) > Math.floor(num(state && state.trusses, 0))) cohorts.push({ age_dd: 0, dm: 0 });
    const pot = cohorts.map(function () { return p.potential * Math.max(0, T - 8) / 15; }); const demand = sum(pot);
    const supply = r.state.fruit - num(state && state.fruit, 0); const ratio = demand > 0 ? Math.min(1, supply / demand) : 0;
    let harvested = 0; const keep = [];
    cohorts.forEach(function (c, i) { c.dm += pot[i] * ratio; c.age_dd += dd; if (c.age_dd >= p.mature_dd) harvested += c.dm; else keep.push(c); });
    r.state.cohorts = keep; r.harvested_dm = harvested; r.supply_demand = round(ratio, 4);
    return r;
  }
};

// ---------------------------------------------------------------- state estimation (EKF / EnKF / linear Kalman)
function jacobian(f, x, eps) {
  const fx = f(x); const J = mat.zeros(fx.length, x.length);
  for (let j = 0; j < x.length; j++) { const h = (eps || 1e-6) * Math.max(1, Math.abs(x[j])); const xp = x.slice(); xp[j] += h; const fp = f(xp); for (let i = 0; i < fx.length; i++) J[i][j] = (fp[i] - fx[i]) / h; }
  return J;
}
const estimation = {
  /**
   * Linear Kalman filter step. x- = A x + B u, P- = A P A' + Q; K = P- C' (C P- C' + R)^-1;
   * x = x- + K (y - C x-); P = (I - K C) P-.  x, u, y vectors; A, B, C, P, Q, R matrices.
   */
  kalman: function (o) {
    const x = o.x.map(Number); const n = x.length;
    const A = o.A || mat.eye(n), C = asMat(o.C || o.H), P = o.P, Q = asMat(o.Q), R = asMat(o.R);
    let xp = mat.mul(A, mat.col(x)); if (o.B && o.u) xp = mat.add(xp, mat.mul(asMat(o.B, true).length === n ? asMat(o.B, true) : o.B, mat.col([].concat(o.u))));
    const Pp = mat.add(mat.mul(mat.mul(A, P), mat.T(A)), Q);
    if (o.y === undefined || o.y === null) return { x: mat.flat(xp), P: Pp, predicted_only: true };
    const S = mat.add(mat.mul(mat.mul(C, Pp), mat.T(C)), R); const Si = mat.inv(S); if (!Si) throw new Error('Innovation covariance is singular');
    const K = mat.mul(mat.mul(Pp, mat.T(C)), Si);
    const innov = mat.sub(mat.col([].concat(o.y).map(Number)), mat.mul(C, xp));
    const xn = mat.add(xp, mat.mul(K, innov)); const Pn = mat.mul(mat.sub(mat.eye(n), mat.mul(K, C)), Pp);
    return { x: mat.flat(xn), P: Pn, K: K, innovation: mat.flat(innov) };
  },
  /** Extended Kalman filter: x' = f(x, u) + w, y = h(x) + v with numerical Jacobians. f(x, u) and h(x) return arrays. */
  ekf: function (o) {
    const f = function (x) { return o.f(x, o.u); }; const x = o.x.slice(); const n = x.length;
    const F = jacobian(f, x); const xp = f(x); const Pp = mat.add(mat.mul(mat.mul(F, o.P), mat.T(F)), asMat(o.Q));
    if (o.y === undefined || o.y === null) return { x: xp, P: Pp };
    const H = jacobian(o.h, xp); const S = mat.add(mat.mul(mat.mul(H, Pp), mat.T(H)), asMat(o.R)); const Si = mat.inv(S); if (!Si) throw new Error('Innovation covariance is singular');
    const K = mat.mul(mat.mul(Pp, mat.T(H)), Si); const innov = [].concat(o.y).map(function (v, i) { return v - o.h(xp)[i]; });
    const xn = mat.flat(mat.add(mat.col(xp), mat.mul(K, mat.col(innov))));
    return { x: xn, P: mat.mul(mat.sub(mat.eye(n), mat.mul(K, H)), Pp), innovation: innov };
  },
  /** Ensemble Kalman filter (perturbed observations). ensemble: array of state vectors. Returns the updated ensemble, mean and spread. */
  enkf: function (o) {
    const r = rng(o.seed); const Q = o.Q ? asMat(o.Q) : null; const R = asMat(o.R);
    let E = o.ensemble.map(function (x) { const xp = o.f ? o.f(x.slice(), o.u) : x.slice(); if (Q) for (let i = 0; i < xp.length; i++) xp[i] += Math.sqrt(Q[i][i]) * gauss(r); return xp; });
    const N = E.length, n = E[0].length;
    const mx = new Array(n).fill(0); E.forEach(function (x) { x.forEach(function (v, i) { mx[i] += v / N; }); });
    if (o.y !== undefined && o.y !== null) {
      const y = [].concat(o.y).map(Number); const HE = E.map(function (x) { return o.h(x); }); const m = y.length;
      const my = new Array(m).fill(0); HE.forEach(function (v) { v.forEach(function (a, i) { my[i] += a / N; }); });
      const Pxy = mat.zeros(n, m), Pyy = mat.zeros(m, m);
      for (let k = 0; k < N; k++) for (let i = 0; i < n; i++) for (let j = 0; j < m; j++) Pxy[i][j] += (E[k][i] - mx[i]) * (HE[k][j] - my[j]) / (N - 1);
      for (let k = 0; k < N; k++) for (let i = 0; i < m; i++) for (let j = 0; j < m; j++) Pyy[i][j] += (HE[k][i] - my[i]) * (HE[k][j] - my[j]) / (N - 1);
      const K = mat.mul(Pxy, mat.inv(mat.add(Pyy, R)));
      E = E.map(function (x, k) { const d = y.map(function (v, i) { return v + Math.sqrt(R[i][i]) * gauss(r) - HE[k][i]; }); return mat.flat(mat.add(mat.col(x), mat.mul(K, mat.col(d)))); });
    }
    const mean_ = new Array(n).fill(0); E.forEach(function (x) { x.forEach(function (v, i) { mean_[i] += v / N; }); });
    const sd = mean_.map(function (m, i) { return Math.sqrt(sum(E.map(function (x) { return (x[i] - m) * (x[i] - m); })) / (N - 1)); });
    return { ensemble: E, mean: mean_, sd: sd };
  }
};

// ================================================================ GREENHOUSE IIMS 05: water and nutrients
const water = {
  /**
   * FAO-56 Penman-Monteith reference ET0 (mm/d):
   * ET0 = [0.408 D (Rn - G) + g 900/(T + 273) u2 (es - ea)] / [D + g (1 + 0.34 u2)].
   * T mean °C (or tmax/tmin), u2 m/s at 2 m, Rn and G MJ/m2/d, ea kPa (or rh / rh_min+rh_max), altitude m (or P kPa).
   */
  et0: function (o) {
    const hasMinMax = isNum(Number(o.tmax)) && isNum(Number(o.tmin)) && o.tmax !== undefined && o.tmin !== undefined;
    const T = hasMinMax ? (Number(o.tmax) + Number(o.tmin)) / 2 : req(o, 'T');
    const es = hasMinMax ? (climate.svp(Number(o.tmax)) + climate.svp(Number(o.tmin))) / 2 : climate.svp(T);
    let ea = o.ea !== undefined ? Number(o.ea) : null;
    if (ea === null && o.rh_max !== undefined && hasMinMax) ea = (climate.svp(Number(o.tmin)) * Number(o.rh_max) / 100 + climate.svp(Number(o.tmax)) * Number(o.rh_min) / 100) / 2;
    if (ea === null && o.rh !== undefined) ea = es * Number(o.rh) / 100;
    if (ea === null) throw new Error('Give ea, rh, or rh_min and rh_max');
    const P = o.P !== undefined ? Number(o.P) : 101.3 * Math.pow((293 - 0.0065 * num(o.altitude, 0)) / 293, 5.26);
    const gamma = 0.000665 * P; const delta = 4098 * climate.svp(T) / Math.pow(T + 237.3, 2);
    const u2 = req(o, 'u2'), Rn = req(o, 'Rn'), G = num(o.G, 0);
    const et0 = (0.408 * delta * (Rn - G) + gamma * 900 / (T + 273) * u2 * (es - ea)) / (delta + gamma * (1 + 0.34 * u2));
    return { et0: et0, delta: delta, gamma: gamma, es: es, ea: ea, P: P };
  },
  /** Crop evapotranspiration ETc = Kc ET0. */
  etc: function (kc, et0) { return kc * et0; },
  /** Root-zone water balance (mm): S_t = S_t-1 + I + P - ETc - D - R. Also depletion against field capacity when given. */
  rootZoneBalance: function (o) {
    let S = req(o, 'S0'); const fc = o.fc !== undefined ? Number(o.fc) : null; const steps = o.steps || [o];
    const out = steps.map(function (s) {
      S = S + num(s.I, 0) + num(s.P, 0) - num(s.ETc, 0) - num(s.D, 0) - num(s.R, 0);
      return { S: S, depletion: fc === null ? null : Math.max(0, fc - S) };
    });
    return { S: S, steps: out };
  },
  /**
   * Hydroponic tank mass balance: d(V C)/dt = Qin Cin + M - Qout C - U; dV/dt = Qin - Qout.
   * V L, C mg/L, flows L/time, dosing M and uptake U mg/time. Zero flows conserve mass.
   */
  tankMassBalance: function (o) {
    const V = req(o, 'V'), C = req(o, 'C'), dt = num(o.dt, 1);
    const Qin = num(o.Qin, 0), Cin = num(o.Cin, 0), Qout = num(o.Qout, 0), M = num(o.M, 0), U = num(o.U, 0);
    const mass = V * C + (Qin * Cin + M - Qout * C - U) * dt; const Vn = V + (Qin - Qout) * dt;
    return { V: Vn, C: Vn > 0 ? mass / Vn : null, mass: mass, mass_before: V * C };
  },
  /** EC compensated to 25 °C: EC25 = EC_T / [1 + a (T - 25)], a ~ 0.02 /°C. */
  ec25: function (ecT, T, a) { const d = 1 + (a === undefined ? 0.02 : a) * (T - 25); return d > 0 ? ecT / d : null; },
  /** pH = -log10(aH+). */
  ph: function (aH) { return aH > 0 ? -Math.log10(aH) : null; },
  hActivity: function (pH) { return Math.pow(10, -pH); },
  /** Drain fraction DF = Vdrain / Virrig. */
  drainFraction: function (vDrain, vIrrig) { return div(vDrain, vIrrig); },
  /** Water productivity WP = Y_marketable / V_water (kg/m3 when Y kg and V m3). */
  waterProductivity: function (y, v) { return div(y, v); }
};

// ================================================================ control: PID, MPC, energy and lighting
const control = {
  /**
   * PID with anti-windup (conditional integration + integral clamp), derivative on measurement with first-order
   * filter (tf s), output limits, rate limit, and bumpless transfer (track()). u = Kp e + Ki ∫e dt + Kd de/dt.
   */
  pid: function (o) {
    const p = Object.assign({ kp: 1, ki: 0, kd: 0, outMin: -Infinity, outMax: Infinity, tf: 0, rate: Infinity }, o || {});
    const st = { i: 0, yPrev: null, d: 0, u: 0 };
    return {
      state: st,
      step: function (r, y, dt) {
        const e = r - y; const dy = st.yPrev === null ? 0 : (y - st.yPrev) / dt; st.yPrev = y;
        const a = p.tf > 0 ? dt / (p.tf + dt) : 1; st.d = st.d + a * (-p.kd * dy - st.d);
        const uUnsat = p.kp * e + st.i + st.d; const sat = uUnsat > p.outMax ? 1 : uUnsat < p.outMin ? -1 : 0;
        if (!(sat > 0 && e > 0) && !(sat < 0 && e < 0)) st.i = clamp(st.i + p.ki * e * dt, p.outMin, p.outMax); // anti-windup
        let u = clamp(p.kp * e + st.i + st.d, p.outMin, p.outMax);
        if (isFinite(p.rate)) u = clamp(u, st.u - p.rate * dt, st.u + p.rate * dt);
        st.u = u; return u;
      },
      /** Bumpless transfer from manual: set the integral so the next output equals u. */
      track: function (u, r, y) { st.i = clamp(u - p.kp * (r - y), p.outMin, p.outMax); st.u = u; st.yPrev = y; st.d = 0; }
    };
  },
  /** Run a PID against a series of [r, y] pairs at a fixed dt (for the calculator). */
  pidSeries: function (o) { const c = control.pid(o); return o.series.map(function (s) { return c.step(Number(s[0]), Number(s[1]), num(o.dt, 1)); }); },
  /**
   * Model predictive control by bounded pattern search over the move sequence:
   * min Σ (x - r)' Q (x - r) + u' R u + c' u + Δu' Rd Δu, x_k+1 = f(x_k, u_k, d_k), u in [uMin, uMax], |Δu| <= duMax,
   * x in [xMin, xMax] (penalised). Returns the first move (receding horizon) and the predicted trajectory;
   * feasible = false when the bounds on x cannot be met (fall back to local control).
   */
  mpc: function (o) {
    const H = num(o.H, 10); const nu = [].concat(o.u0 !== undefined ? o.u0 : 0).length;
    const uMin = [].concat(o.uMin !== undefined ? o.uMin : -Infinity), uMax = [].concat(o.uMax !== undefined ? o.uMax : Infinity);
    const duMax = [].concat(o.duMax !== undefined ? o.duMax : Infinity); const u0 = [].concat(o.u0 !== undefined ? o.u0 : 0).map(Number);
    const Q = [].concat(o.Q !== undefined ? o.Q : 1), R = [].concat(o.R !== undefined ? o.R : 0), Rd = [].concat(o.Rd !== undefined ? o.Rd : 0), c = [].concat(o.c !== undefined ? o.c : 0);
    const ref = function (k, i) { const r = o.r; return Array.isArray(r) ? (Array.isArray(r[0]) ? r[Math.min(k, r.length - 1)][i] : r[i]) : r; };
    const at = function (v, i) { return v[Math.min(i, v.length - 1)]; };
    function rollout(U) {
      let x = [].concat(o.x0).map(Number); let J = 0, viol = 0; const traj = [];
      for (let k = 0; k < H; k++) {
        const u = U[k]; x = [].concat(o.f(x, u.length === 1 ? u[0] : u, o.d ? o.d[k] : undefined)); traj.push(x.slice());
        x.forEach(function (v, i) { const e = v - ref(k, i); J += at(Q, i) * e * e;
          if (o.xMin !== undefined && v < at([].concat(o.xMin), i)) viol += at([].concat(o.xMin), i) - v; if (o.xMax !== undefined && v > at([].concat(o.xMax), i)) viol += v - at([].concat(o.xMax), i); });
        u.forEach(function (v, i) { const prev = k ? U[k - 1][i] : u0[i]; J += at(R, i) * v * v + at(c, i) * v + at(Rd, i) * (v - prev) * (v - prev); });
      }
      return { J: J + 1e6 * viol, viol: viol, traj: traj };
    }
    const proj = function (U) { for (let k = 0; k < H; k++) for (let i = 0; i < nu; i++) { const prev = k ? U[k - 1][i] : u0[i]; U[k][i] = clamp(clamp(U[k][i], prev - at(duMax, i), prev + at(duMax, i)), at(uMin, i), at(uMax, i)); } return U; };
    let U = proj(Array.from({ length: H }, function () { return u0.slice(); })); let best = rollout(U);
    let step = isFinite(at(uMax, 0) - at(uMin, 0)) ? (at(uMax, 0) - at(uMin, 0)) / 4 : 1; const iters = num(o.iters, 60);
    for (let it = 0; it < iters && step > 1e-6; it++) {
      let improved = false;
      for (let k = 0; k < H; k++) for (let i = 0; i < nu; i++) for (const s of [step, -step]) {
        const V = proj(U.map(function (r) { return r.slice(); })); V[k][i] += s; proj(V); const r = rollout(V);
        if (r.J < best.J - 1e-12) { U = V; best = r; improved = true; }
      }
      if (!improved) step /= 2;
    }
    return { u: U[0].length === 1 ? U[0][0] : U[0], plan: U, predicted: best.traj, cost: best.J, feasible: best.viol < 1e-9 };
  },
  /** E = Σ P Δt (kWh from kW and h); Cost = Σ tariff P Δt. */
  energyCost: function (powerKw, dtH, tariff) {
    let e = 0, c = 0; powerKw.forEach(function (p, i) { const de = Number(p) * (Array.isArray(dtH) ? Number(dtH[i]) : Number(dtH)); e += de; c += de * Number(Array.isArray(tariff) ? tariff[i] : tariff); });
    return { energy_kwh: e, cost: c };
  },
  /**
   * Lighting schedule: choose the cheapest allowed hours to supply the DLI deficit (mol/m2) with lamps of ppfd
   * (umol/m2/s) and kw, within maxHours and a power cap; hours are consecutive blocks of at least minOn hours.
   */
  lightingSchedule: function (o) {
    const need = req(o, 'deficit_mol'), ppfd = req(o, 'lamp_ppfd'), kw = req(o, 'lamp_kw'); const tariff = arr(o.tariff, 'tariff');
    const allowed = o.allowed ? o.allowed.map(Boolean) : tariff.map(function () { return true; });
    const hours = Math.ceil(need / (ppfd * 3600 / 1e6) - 1e-9); const maxH = num(o.max_hours, 24); const minOn = Math.max(1, num(o.min_on_h, 1));
    if (o.power_cap_kw !== undefined && kw > Number(o.power_cap_kw)) return { feasible: false, reason: 'lamp load above the power cap', hours: [] };
    if (hours > maxH) return { feasible: false, reason: 'deficit needs ' + hours + ' h, more than max_hours', hours: [] };
    const n = tariff.length; const blocks = [];
    for (let s = 0; s < n; s++) { const h = []; for (let k = 0; k < minOn; k++) { const t = (s + k) % n; if (!allowed[t]) { h.length = 0; break; } h.push(t); } if (h.length) blocks.push({ hours: h, cost: sum(h.map(function (t) { return tariff[t]; })) / h.length }); }
    blocks.sort(function (a, b) { return a.cost - b.cost; }); const chosen = new Set();
    for (const b of blocks) { if (chosen.size >= hours) break; if (b.hours.some(function (t) { return chosen.has(t); })) continue; b.hours.forEach(function (t) { chosen.add(t); }); }
    const hs = Array.from(chosen).sort(function (a, b) { return a - b; });
    if (hs.length < hours) return { feasible: false, reason: 'not enough allowed hours', hours: hs };
    const r = control.energyCost(hs.map(function () { return kw; }), 1, hs.map(function (t) { return tariff[t]; }));
    return { feasible: true, hours: hs, supplied_mol: hs.length * ppfd * 3600 / 1e6, energy_kwh: r.energy_kwh, cost: r.cost };
  }
};

// ================================================================ forecasting and error metrics (IIMS 07, Eagle 2)
const forecast = {
  /** Trailing moving average of the last n observations: next = (1/n) Σ d_t-i. [100,120,110], n 3 -> 110. */
  movingAverage: function (d, n) { if (d.length < n || n < 1) return null; return mean(d.slice(-n)); },
  /** Simple exponential smoothing: F_t+1 = a d_t + (1 - a) F_t, F_1 = d_1. Returns the next forecast and the fitted path. */
  ses: function (d, a) { if (!d.length) return null; let F = d[0]; const fit = [F]; for (let t = 0; t < d.length; t++) { F = a * d[t] + (1 - a) * F; fit.push(F); } return { next: F, fitted: fit.slice(0, d.length) }; },
  /** Holt linear trend (ETS A,A,N). */
  holt: function (d, a, b, h) {
    if (d.length < 2) return null; let L = d[0], T = d[1] - d[0];
    for (let t = 1; t < d.length; t++) { const Lp = L; L = a * d[t] + (1 - a) * (L + T); T = b * (L - Lp) + (1 - b) * T; }
    const out = []; for (let k = 1; k <= (h || 1); k++) out.push(L + k * T); return { level: L, trend: T, forecast: out };
  },
  /** Holt-Winters additive seasonality (ETS A,A,A), season length m. */
  holtWinters: function (d, m, a, b, g, h) {
    if (d.length < 2 * m) return null;
    let L = mean(d.slice(0, m)), T = (mean(d.slice(m, 2 * m)) - L) / m; const S = d.slice(0, m).map(function (v) { return v - L; });
    for (let t = m; t < d.length; t++) { const Lp = L; const s = S[t % m]; L = a * (d[t] - s) + (1 - a) * (L + T); T = b * (L - Lp) + (1 - b) * T; S[t % m] = g * (d[t] - L) + (1 - g) * s; }
    const out = []; for (let k = 1; k <= (h || 1); k++) out.push(L + k * T + S[(d.length + k - 1) % m]); return { level: L, trend: T, season: S, forecast: out };
  },
  /** Seasonal naive: the value one season ago. */
  seasonalNaive: function (d, m, h) { const out = []; for (let k = 1; k <= (h || 1); k++) out.push(d[d.length - m + ((k - 1) % m)]); return out; },
  /** Croston (and SBA bias correction) for intermittent demand. */
  croston: function (d, a, sba) {
    let z = null, p = null, q = 1;
    for (let t = 0; t < d.length; t++) { if (d[t] > 0) { if (z === null) { z = d[t]; p = q; } else { z = a * d[t] + (1 - a) * z; p = a * q + (1 - a) * p; } q = 1; } else q++; }
    if (z === null) return 0; return (sba ? 1 - a / 2 : 1) * z / p;
  },
  /**
   * ARIMA(p, d, q) by differencing d times and Hannan-Rissanen estimation (long AR for the innovations, then least
   * squares on p lags of w and q lags of the innovations, with intercept). Forecasts h steps and integrates back.
   */
  arima: function (y, p, d, q, h) {
    let w = y.slice(); const lasts = [];
    for (let k = 0; k < d; k++) { lasts.push(w[w.length - 1]); w = w.slice(1).map(function (v, i) { return v - w[i]; }); }
    let e = new Array(w.length).fill(0);
    if (q > 0) { const m = Math.min(Math.max(p + q + 2, 6), Math.floor(w.length / 3)); const ar = signal.arFit(w, m); if (ar) e = ar.residuals; }
    const lag = Math.max(p, q); const X = [], Y = [];
    for (let t = lag; t < w.length; t++) { const row = [1]; for (let i = 1; i <= p; i++) row.push(w[t - i]); for (let j = 1; j <= q; j++) row.push(e[t - j]); X.push(row); Y.push(w[t]); }
    if (X.length <= p + q + 1) return null;
    const beta = dynamics.leastSquares(X, Y).theta; const res = Y.map(function (v, i) { return v - sum(X[i].map(function (x, j) { return x * beta[j]; })); });
    const ww = w.slice(), ee = e.slice(lag).length ? e.slice() : e; for (let i = 0; i < res.length; i++) ee[lag + i] = res[i];
    const fw = [];
    for (let k = 0; k < (h || 1); k++) { const t = ww.length; let v = beta[0]; for (let i = 1; i <= p; i++) v += beta[i] * ww[t - i]; for (let j = 1; j <= q; j++) v += beta[p + j] * (t - j < ee.length ? ee[t - j] : 0); ww.push(v); ee.push(0); fw.push(v); }
    let f = fw; for (let k = d - 1; k >= 0; k--) { let base = lasts[k]; f = f.map(function (v) { base += v; return base; }); }
    return { coef: { c: beta[0], ar: beta.slice(1, 1 + p), ma: beta.slice(1 + p) }, sigma2: sum(res.map(function (r) { return r * r; })) / res.length, forecast: f };
  },
  mae: function (y, f) { return y.length ? sum(y.map(function (v, i) { return Math.abs(v - f[i]); })) / y.length : null; },
  rmse: function (y, f) { return y.length ? Math.sqrt(sum(y.map(function (v, i) { return (v - f[i]) * (v - f[i]); })) / y.length) : null; },
  /** MAPE % over observations with a nonzero actual. */
  mape: function (y, f) { const k = y.map(function (v, i) { return [v, f[i]]; }).filter(function (x) { return x[0] !== 0; }); return k.length ? 100 * sum(k.map(function (x) { return Math.abs((x[0] - x[1]) / x[0]); })) / k.length : null; },
  /** WAPE % = Σ|y - f| / Σ|y| x 100; null when Σ|y| = 0. */
  wape: function (y, f) { const den = sum(y.map(Math.abs)); return den ? 100 * sum(y.map(function (v, i) { return Math.abs(v - f[i]); })) / den : null; },
  /** Bias = mean(y - f); positive = under-forecasting. */
  bias: function (y, f) { return y.length ? sum(y.map(function (v, i) { return v - f[i]; })) / y.length : null; },
  metrics: function (y, f) { return { n: y.length, mae: forecast.mae(y, f), rmse: forecast.rmse(y, f), mape: forecast.mape(y, f), wape: forecast.wape(y, f), bias: forecast.bias(y, f) }; }
};

// ================================================================ Eagle 3: inventory and MRP
/** Standard normal quantile (Acklam, |error| < 1.2e-9). */
function normInv(p) {
  if (!(p > 0 && p < 1)) return null;
  const a = [-3.969683028665376e+01, 2.209460984245205e+02, -2.759285104469687e+02, 1.383577518672690e+02, -3.066479806614716e+01, 2.506628277459239e+00];
  const b = [-5.447609879822406e+01, 1.615858368580409e+02, -1.556989798598866e+02, 6.680131188771972e+01, -1.328068155288572e+01];
  const c = [-7.784894002430293e-03, -3.223964580411365e-01, -2.400758277161838e+00, -2.549732539343734e+00, 4.374664141464968e+00, 2.938163982698783e+00];
  const d = [7.784695709041462e-03, 3.224671290700398e-01, 2.445134137142996e+00, 3.754408661907416e+00];
  const pl = 0.02425; let q, r;
  if (p < pl) { q = Math.sqrt(-2 * Math.log(p)); return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1); }
  if (p > 1 - pl) { q = Math.sqrt(-2 * Math.log(1 - p)); return -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1); }
  q = p - 0.5; r = q * q; return (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
}
function normCdf(x) { const t = 1 / (1 + 0.2316419 * Math.abs(x)); const dd = 0.3989423 * Math.exp(-x * x / 2); const pp = dd * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274)))); return x > 0 ? 1 - pp : pp; }

const inventory = {
  normInv: normInv, normCdf: normCdf,
  /** EOQ = sqrt(2 D S / H). D 12000, S 40, H 3 -> 565.7. */
  eoq: function (D, S, H) { return D > 0 && S >= 0 && H > 0 ? Math.sqrt(2 * D * S / H) : null; },
  /** Total cost TC(Q) = D/Q S + Q/2 H. */
  totalCost: function (Q, D, S, H) { return Q > 0 ? D / Q * S + Q / 2 * H : null; },
  /**
   * Safety stock SS = z sigma_d sqrt(L) (constant lead time), or z sqrt(E[L] sigma_d^2 + mu_d^2 sigma_L^2) when
   * sigma_L is given. z from service level when z is omitted. Rounded up when round_up.
   */
  safetyStock: function (o) {
    const z = o.z !== undefined ? Number(o.z) : normInv(req(o, 'service_level')); const sd = req(o, 'sigma'), L = req(o, 'L');
    const ss = o.sigma_L !== undefined ? z * Math.sqrt(L * sd * sd + Math.pow(num(o.mu, 0), 2) * Math.pow(Number(o.sigma_L), 2)) : z * sd * Math.sqrt(L);
    return o.round_up ? Math.ceil(ss - 1e-9) : ss;
  },
  /** Reorder point ROP = mu L + SS. mu 40, L 5, SS 30 -> 230. */
  reorderPoint: function (mu, L, ss) { return mu * L + ss; },
  /** Inventory position IP = OH + OO - BO. */
  inventoryPosition: function (oh, oo, bo) { return oh + (oo || 0) - (bo || 0); },
  /**
   * Single-item time-phased MRP: projected PB_t = PB_t-1 + SR_t + POR_t - GR_t;
   * net NR_t = max(0, GR_t + SS - PB_t-1 - SR_t); lot sizing L4L | FOQ | POQ (periods) | EOQ; planned releases offset by lead time;
   * gross requirements grossed up for yield (GR / yield).
   */
  mrp: function (o) {
    const GR = arr(o.gross, 'gross').map(function (g) { return g / num(o.yield, 1); }); const T = GR.length;
    const SR = o.scheduled ? arr(o.scheduled) : new Array(T).fill(0); const SS = num(o.safety_stock, 0), LT = num(o.lead_time, 0);
    const lot = o.lot || 'L4L'; let pb = num(o.on_hand, 0) - num(o.backorders, 0);
    const rows = []; const releases = new Array(T).fill(0); const late = [];
    for (let t = 0; t < T; t++) {
      const net = Math.max(0, GR[t] + SS - pb - num(SR[t], 0)); let por = 0;
      if (net > 0) {
        if (lot === 'FOQ') { const q = req(o, 'lot_qty'); por = Math.ceil(net / q) * q; }
        else if (lot === 'POQ') { const p = num(o.periods, 2); let need = 0; for (let k = t; k < Math.min(T, t + p); k++) need += GR[k]; por = Math.max(net, need + SS - pb - num(SR[t], 0)); }
        else if (lot === 'EOQ') por = Math.max(net, req(o, 'lot_qty'));
        else por = net;
      }
      const pbNew = pb + num(SR[t], 0) + por - GR[t];
      rows.push({ period: t + 1, gross: GR[t], scheduled: num(SR[t], 0), projected_before: pb, net: net, planned_receipt: por, projected: pbNew });
      if (por > 0) { if (t - LT >= 0) releases[t - LT] += por; else late.push({ period: t + 1, qty: por }); }
      pb = pbNew;
    }
    rows.forEach(function (r, i) { r.planned_release = releases[i]; });
    return { rows: rows, past_due_releases: late };
  },
  /**
   * Multi-level MRP explosion. items {id: {on_hand, lead_time, safety_stock, scheduled[], lot, lot_qty, yield}},
   * bom [{parent, child, qty}], demand {id: gross[]}. Validates the BOM as a DAG, sorts by low-level code, explodes
   * planned releases x usage to children and pegs requirements to parents.
   */
  mrpExplode: function (o) {
    const items = o.items || {}; const bom = o.bom || []; const T = num(o.periods, (function () { const k = Object.keys(o.demand || {})[0]; return k ? o.demand[k].length : 0; })());
    const kids = {}; bom.forEach(function (b) { (kids[b.parent] = kids[b.parent] || []).push(b); });
    const ids = Object.keys(items); bom.forEach(function (b) { [b.parent, b.child].forEach(function (x) { if (ids.indexOf(String(x)) < 0) ids.push(String(x)); }); });
    const llc = {}; const visiting = {};
    function walk(id, lvl, path) {
      if (visiting[id]) throw new Error('BOM cycle: ' + path.concat(id).join(' -> '));
      llc[id] = Math.max(llc[id] || 0, lvl); visiting[id] = true; (kids[id] || []).forEach(function (b) { walk(String(b.child), lvl + 1, path.concat(id)); }); visiting[id] = false;
    }
    const children = new Set(bom.map(function (b) { return String(b.child); }));
    ids.filter(function (i) { return !children.has(i); }).forEach(function (i) { walk(i, 0, []); });
    ids.forEach(function (i) { if (llc[i] === undefined) walk(i, 0, []); });
    const gross = {}; const pegging = {}; ids.forEach(function (i) { gross[i] = (o.demand && o.demand[i] ? o.demand[i].map(Number) : new Array(T).fill(0)).slice(0, T); while (gross[i].length < T) gross[i].push(0); });
    const order = ids.slice().sort(function (a, b) { return llc[a] - llc[b]; }); const plans = {};
    order.forEach(function (id) {
      const it = items[id] || {}; const r = inventory.mrp(Object.assign({}, it, { gross: gross[id] })); plans[id] = Object.assign({ low_level_code: llc[id] }, r);
      (kids[id] || []).forEach(function (b) { const c = String(b.child); r.rows.forEach(function (row, t) { if (row.planned_release > 0) { gross[c][t] += row.planned_release * Number(b.qty); (pegging[c] = pegging[c] || []).push({ parent: id, period: t + 1, qty: row.planned_release * Number(b.qty) }); } }); });
    });
    return { plans: plans, pegging: pegging, low_level_codes: llc };
  },
  /** ABC by annual usage value: items [{id, value}] sorted by value; A while the cumulative share is <= a (80 %, the top item is always A), B while <= b (95 %), else C. */
  abc: function (items, a, b) {
    const s = items.slice().sort(function (x, y) { return y.value - x.value; }); const tot = sum(s.map(function (x) { return Number(x.value); })); let cum = 0;
    return s.map(function (x) { cum += Number(x.value); const share = tot ? cum / tot : 0; return { id: x.id, value: Number(x.value), cum_share: share, class: share <= (a || 0.8) + 1e-9 || cum === Number(x.value) ? 'A' : share <= (b || 0.95) + 1e-9 ? 'B' : 'C' }; });
  },
  /** XYZ by coefficient of variation of demand: X <= 0.5, Y <= 1.0, else Z. */
  xyz: function (items, x, y) {
    return items.map(function (it) { const d = it.series.map(Number); const m = mean(d); const sd = quality.stdev(d); const cv = m ? sd / m : null; return { id: it.id, cv: cv, class: cv === null ? 'Z' : cv <= (x || 0.5) ? 'X' : cv <= (y || 1) ? 'Y' : 'Z' }; });
  },
  /** Newsvendor: critical fractile cu / (cu + co); Q* = mu + z sigma (normal) or the empirical quantile of demands. */
  newsvendor: function (o) {
    const cu = req(o, 'cu'), co = req(o, 'co'); const cf = cu / (cu + co);
    if (o.demands) return { critical_fractile: cf, q: ml.quantile(o.demands.map(Number), cf) };
    return { critical_fractile: cf, z: normInv(cf), q: req(o, 'mu') + normInv(cf) * req(o, 'sigma') };
  },
  /** Wagner-Whitin dynamic lot sizing (O(T^2)): setup S per order, holding h per unit per period. */
  wagnerWhitin: function (demand, S, h) {
    const d = demand.map(Number); const T = d.length; const F = new Array(T + 1).fill(Infinity); const from = new Array(T + 1).fill(0); F[0] = 0;
    for (let t = 1; t <= T; t++) for (let j = 1; j <= t; j++) { let hold = 0; for (let k = j; k <= t; k++) hold += h * (k - j) * d[k - 1]; const c = F[j - 1] + (sum(d.slice(j - 1, t)) > 0 ? S : 0) + hold; if (c < F[t]) { F[t] = c; from[t] = j; } }
    const lots = new Array(T).fill(0); let t = T; while (t > 0) { const j = from[t]; lots[j - 1] = sum(d.slice(j - 1, t)); t = j - 1; }
    return { cost: F[T], lots: lots };
  }
};

// ================================================================ Eagle 4: supply chain optimisation
/** Minimum-cost flow by successive shortest paths (Bellman-Ford, so negative costs on residual arcs are allowed). */
function minCostFlow(n, edges, s, t, maxFlow) {
  const g = Array.from({ length: n }, function () { return []; }); const E = [];
  edges.forEach(function (e, i) { const a = { to: e.to, cap: e.cap, cost: e.cost, flow: 0, id: i }; const b = { to: e.from, cap: 0, cost: -e.cost, flow: 0, id: -1 }; a.rev = b; b.rev = a; g[e.from].push(a); g[e.to].push(b); E.push(a); });
  let flow = 0, cost = 0; const lim = maxFlow === undefined ? Infinity : maxFlow;
  while (flow < lim) {
    const dist = new Array(n).fill(Infinity), pe = new Array(n).fill(null); dist[s] = 0;
    for (let it = 0; it < n; it++) { let ch = false; for (let u = 0; u < n; u++) { if (dist[u] === Infinity) continue; g[u].forEach(function (a) { if (a.cap - a.flow > 1e-12 && dist[u] + a.cost < dist[a.to] - 1e-12) { dist[a.to] = dist[u] + a.cost; pe[a.to] = a; ch = true; } }); } if (!ch) break; }
    if (dist[t] === Infinity) break;
    let f = lim - flow; for (let v = t; v !== s; v = pe[v].rev.to) f = Math.min(f, pe[v].cap - pe[v].flow);
    for (let v = t; v !== s; v = pe[v].rev.to) { pe[v].flow += f; pe[v].rev.flow -= f; }
    flow += f; cost += f * dist[t];
  }
  return { flow: flow, cost: cost, edgeFlows: E.map(function (a) { return a.flow; }) };
}
const supply = {
  minCostFlow: minCostFlow,
  /**
   * Transportation problem: min Σ c_ij x_ij, Σ_j x_ij <= a_i, Σ_i x_ij = b_j, x >= 0. When supply is short the
   * shortage is explicit (dummy source at shortage_penalty per unit), never a silently relaxed demand.
   */
  transportation: function (o) {
    const a = arr(o.supply, 'supply'), b = arr(o.demand, 'demand'), c = o.cost; const m = a.length, n = b.length; const pen = num(o.shortage_penalty, 1e6);
    const S = 0, T = m + n + 2, D = m + n + 1; const edges = [];
    a.forEach(function (v, i) { edges.push({ from: S, to: 1 + i, cap: v, cost: 0 }); });
    for (let i = 0; i < m; i++) for (let j = 0; j < n; j++) if (c[i][j] !== null && c[i][j] !== undefined) edges.push({ from: 1 + i, to: 1 + m + j, cap: Infinity, cost: Number(c[i][j]) });
    edges.push({ from: S, to: D, cap: sum(b), cost: 0 }); for (let j = 0; j < n; j++) edges.push({ from: D, to: 1 + m + j, cap: Infinity, cost: pen });
    b.forEach(function (v, j) { edges.push({ from: 1 + m + j, to: T, cap: v, cost: 0 }); });
    const r = minCostFlow(T + 1, edges, S, T, sum(b));
    const x = Array.from({ length: m }, function () { return new Array(n).fill(0); }); const shortage = new Array(n).fill(0); let k = m; let cost = 0;
    for (let i = 0; i < m; i++) for (let j = 0; j < n; j++) if (c[i][j] !== null && c[i][j] !== undefined) { x[i][j] = r.edgeFlows[k]; cost += x[i][j] * Number(c[i][j]); k++; }
    k++; for (let j = 0; j < n; j++) { shortage[j] = r.edgeFlows[k++]; }
    return { x: x, cost: cost, shortage: shortage, shortage_cost: sum(shortage) * pen, feasible: sum(shortage) < 1e-9 };
  },
  /**
   * Single-item aggregate production plan as a minimum-cost flow (exact LP optimum):
   * min Σ (cp p_t + ch I_t + cb B_t), I_t - B_t = I_t-1 - B_t-1 + p_t - d_t, p_t <= C_t / a; unmet demand at the
   * horizon end is reported as lost at lost_penalty.
   */
  aggregatePlan: function (o) {
    const d = arr(o.demand, 'demand'); const T = d.length; const capU = d.map(function (_, t) { const C = Array.isArray(o.capacity_hours) ? Number(o.capacity_hours[t]) : num(o.capacity_hours, Infinity); return C / num(o.hours_per_unit, 1); });
    const cp = num(o.prod_cost, 0), ch = num(o.hold_cost, 0), cb = num(o.backlog_cost, 0), pen = num(o.lost_penalty, 1e6), I0 = num(o.I0, 0);
    const S = 0, sink = T + 1, LOST = T + 2, INIT = T + 3; const edges = [];
    for (let t = 0; t < T; t++) edges.push({ from: S, to: 1 + t, cap: capU[t], cost: cp });
    edges.push({ from: S, to: INIT, cap: I0, cost: 0 }); edges.push({ from: INIT, to: 1, cap: I0, cost: 0 });
    for (let t = 0; t < T - 1; t++) { edges.push({ from: 1 + t, to: 2 + t, cap: Infinity, cost: ch }); edges.push({ from: 2 + t, to: 1 + t, cap: Infinity, cost: cb }); }
    for (let t = 0; t < T; t++) edges.push({ from: 1 + t, to: sink, cap: d[t], cost: 0 });
    edges.push({ from: S, to: LOST, cap: sum(d), cost: 0 }); for (let t = 0; t < T; t++) edges.push({ from: LOST, to: 1 + t, cap: Infinity, cost: pen });
    const r = minCostFlow(T + 4, edges, S, sink, sum(d)); const f = r.edgeFlows;
    const p = f.slice(0, T); let k = T + 2; const I = new Array(T).fill(0), B = new Array(T).fill(0);
    for (let t = 0; t < T - 1; t++) { I[t] = f[k++]; B[t] = f[k++]; }
    k += T + 1; const lost = f.slice(k, k + T);
    return { production: p, inventory: I, backlog: B, lost: lost, cost: sum(p) * cp + sum(I) * ch + sum(B) * cb + sum(lost) * pen };
  },
  /** Supplier score S = Σ w_k v_k with v min-max normalised to [0,1] and oriented higher-is-better; weights sum to 1. */
  supplierScore: function (o) {
    const crit = o.criteria; const w = o.weights; const sw = sum(Object.keys(w).map(function (k) { return Number(w[k]); }));
    if (Math.abs(sw - 1) > 1e-6) throw new Error('Weights must sum to 1');
    const sup = o.suppliers.filter(function (s) { return !o.eligible || o.eligible(s); });
    const norm = {}; Object.keys(w).forEach(function (k) { const vs = sup.map(function (s) { return Number(s[k]); }); norm[k] = { lo: Math.min.apply(null, vs), hi: Math.max.apply(null, vs), dir: crit && crit[k] === 'lower' ? -1 : 1 }; });
    return sup.map(function (s) { let sc = 0; Object.keys(w).forEach(function (k) { const nk = norm[k]; let v = nk.hi > nk.lo ? (Number(s[k]) - nk.lo) / (nk.hi - nk.lo) : 1; if (nk.dir < 0) v = 1 - v; sc += Number(w[k]) * v; }); return { id: s.id, score: sc }; })
      .sort(function (a, b) { return b.score - a.score; });
  },
  /** Dijkstra shortest path (nonnegative costs). edges [{from, to, cost}]. */
  shortestPath: function (edges, s, t) {
    const adj = {}; edges.forEach(function (e) { if (e.cost < 0) throw new Error('Dijkstra needs nonnegative costs'); (adj[e.from] = adj[e.from] || []).push(e); });
    const dist = {}; const prev = {}; dist[s] = 0; const done = new Set(); const nodes = new Set([s]);
    while (true) {
      let u = null; nodes.forEach(function (v) { if (!done.has(v) && (u === null || dist[v] < dist[u])) u = v; }); if (u === null) break; done.add(u); if (u === t) break;
      (adj[u] || []).forEach(function (e) { const nd = dist[u] + e.cost; if (dist[e.to] === undefined || nd < dist[e.to]) { dist[e.to] = nd; prev[e.to] = u; nodes.add(e.to); } });
    }
    if (dist[t] === undefined) return { cost: null, path: [] }; const path = [t]; while (path[0] !== s) path.unshift(prev[path[0]]);
    return { cost: dist[t], path: path };
  }
};

// ================================================================ Eagle 5: finance
const finance = {
  grossProfit: function (R, cogs) { return R - cogs; },
  grossMarginPct: function (R, cogs) { const r = div(R - cogs, R); return r === null ? null : 100 * r; },
  /** Unit contribution margin P - V and ratio (P - V) / P. */
  contributionMargin: function (P, V) { return { unit: P - V, ratio: div(P - V, P) }; },
  /** Break-even quantity F / (P - V); null unless the unit contribution is positive. */
  breakEven: function (F, P, V) { const cm = P - V; if (!(cm > 0)) return null; return { units: F / cm, revenue: F / cm * P }; },
  inventoryTurnover: function (cogs, avgInv) { return div(cogs, avgInv); },
  /** DIO = avg inventory / COGS x T; DSO = avg receivables / credit sales x T; DPO = avg payables / credit purchases x T. */
  dio: function (avgInv, cogs, T) { const r = div(avgInv, cogs); return r === null ? null : r * T; },
  dso: function (avgAR, creditSales, T) { const r = div(avgAR, creditSales); return r === null ? null : r * T; },
  dpo: function (avgAP, purchases, T) { const r = div(avgAP, purchases); return r === null ? null : r * T; },
  /** Cash conversion cycle = DIO + DSO - DPO (null if any part is undefined). */
  ccc: function (dio, dso, dpo) { return [dio, dso, dpo].every(isNum) ? dio + dso - dpo : null; },
  /** NPV = -C0 + Σ CF_t / (1 + r)^t, cashflows [CF0 (negative investment), CF1, ...]. */
  npv: function (r, cfs) { return sum(cfs.map(function (c, t) { return Number(c) / Math.pow(1 + r, t); })); },
  /** IRR by bisection on [-0.99, 10]; null when NPV does not change sign. */
  irr: function (cfs) { let lo = -0.99, hi = 10; let flo = finance.npv(lo, cfs), fhi = finance.npv(hi, cfs); if (flo * fhi > 0) return null; for (let i = 0; i < 200; i++) { const m = (lo + hi) / 2; const fm = finance.npv(m, cfs); if (flo * fm <= 0) { hi = m; fhi = fm; } else { lo = m; flo = fm; } } return (lo + hi) / 2; },
  /** ROI % = (gain - cost) / cost x 100. */
  roi: function (gain, cost) { const r = div(gain - cost, cost); return r === null ? null : 100 * r; },
  payback: function (cfs) { let c = 0; for (let t = 0; t < cfs.length; t++) { const prev = c; c += Number(cfs[t]); if (t > 0 && c >= 0) return t - 1 + (-prev) / Number(cfs[t]); } return null; },
  /** Accounting invariant: Σ debits = Σ credits (to the cent). lines [{debit, credit}]. */
  journalBalanced: function (lines) { const d = sum(lines.map(function (l) { return num(l.debit, 0); })), c = sum(lines.map(function (l) { return num(l.credit, 0); })); return { debit: round(d, 2), credit: round(c, 2), balanced: Math.abs(d - c) < 0.005 }; }
};

// ================================================================ Eagle 6: production performance
const production = {
  /** OEE = A x P x Q; A = RT/PPT, P = ICT N / RT, Q = G / N. PPT 480, RT 420, ICT 0.5, N 780, G 760 -> 79.17 %. */
  oee: function (o) {
    const A = div(num(o.rt), num(o.ppt)), P = div(num(o.ict) * num(o.total), num(o.rt)), Q = div(num(o.good), num(o.total));
    return { availability: A, performance: P, quality: Q, oee: A !== null && P !== null && Q !== null ? A * P * Q : null, over_100: P !== null && P > 1 };
  },
  /** Little's law W = λ CT; give any two of wip, throughput, cycle_time. */
  littlesLaw: function (o) {
    const w = o.wip, th = o.throughput, ct = o.cycle_time;
    if (th !== undefined && ct !== undefined) return { wip: th * ct, throughput: th, cycle_time: ct };
    if (w !== undefined && ct !== undefined) return { wip: w, throughput: div(w, ct), cycle_time: ct };
    if (w !== undefined && th !== undefined) return { wip: w, throughput: th, cycle_time: div(w, th) };
    throw new Error('Give two of wip, throughput, cycle_time');
  },
  /** Takt time = available time / customer demand. */
  takt: function (available, demand) { return div(available, demand); },
  /** Utilisation = busy / available, or λ / (c μ) for a queue. */
  utilisation: function (busy, available) { return div(busy, available); },
  /** Rolled throughput yield = Π first-pass yields. */
  rty: function (yields) { return yields.reduce(function (p, y) { return p * Number(y); }, 1); }
};

// ================================================================ Eagle 7: scheduling
const scheduling = {
  /** Critical ratio = (due - now) / remaining work; null for no remaining work. */
  criticalRatio: function (due, now, remaining) { return remaining > 0 ? (due - now) / remaining : null; },
  /** Order jobs by FIFO | SPT | EDD | CR | WSPT. jobs [{id, arrival, p, due, weight}]. */
  dispatch: function (jobs, rule, now) {
    const t = num(now, 0); const k = {
      FIFO: function (j) { return j.arrival || 0; }, SPT: function (j) { return j.p; }, EDD: function (j) { return j.due; },
      CR: function (j) { const c = scheduling.criticalRatio(j.due, t, j.p); return c === null ? Infinity : c; }, WSPT: function (j) { return j.p / (j.weight || 1); } }[rule || 'FIFO'];
    if (!k) throw new Error('Unknown rule ' + rule);
    return jobs.slice().sort(function (a, b) { return k(a) - k(b) || String(a.id).localeCompare(String(b.id)); });
  },
  /** Single-machine sequence evaluation: C_j, lateness L = C - d, tardiness T = max(0, L), makespan, Σ w T. */
  evaluateSequence: function (seq, start) {
    let t = num(start, 0); const rows = seq.map(function (j) { t = Math.max(t, j.release || 0) + j.p; return { id: j.id, completion: t, lateness: t - j.due, tardiness: Math.max(0, t - j.due) }; });
    return { rows: rows, makespan: t, total_tardiness: sum(rows.map(function (r) { return r.tardiness; })), weighted_tardiness: sum(rows.map(function (r, i) { return r.tardiness * (seq[i].weight || 1); })), late_jobs: rows.filter(function (r) { return r.tardiness > 0; }).length };
  },
  /**
   * Job shop: jobs [{id, due, weight, release, ops: [{machines: [..] | machine, p}]}], machine calendars as blocked
   * intervals {machine: [[s, e], ...]}. Giffler-Thompson active-schedule generation with a priority rule, repeated with
   * randomised tie-breaking (seeded); keeps the best by w1 makespan + w2 Σ v T + w3 Σ C. Heuristic, not CP-SAT.
   */
  jobShop: function (o) {
    const jobs = o.jobs; const w = Object.assign({ makespan: 1, tardiness: 1, completion: 0 }, o.weights || {}); const r = rng(o.seed || 7);
    const blocked = o.blocked || {}; const restarts = num(o.restarts, 50); const rule = o.rule || 'EDD';
    function fit(m, t, p) { let s = t; const bl = (blocked[m] || []).slice().sort(function (a, b) { return a[0] - b[0]; }); let moved = true; while (moved) { moved = false; bl.forEach(function (b) { if (s < b[1] && s + p > b[0]) { s = b[1]; moved = true; } }); } return s; }
    function build(noise) {
      const next = jobs.map(function () { return 0; }); const ready = jobs.map(function (j) { return num(j.release, 0); }); const mFree = {}; const ops = []; let remaining = sum(jobs.map(function (j) { return j.ops.length; }));
      const intervals = {};
      while (remaining) {
        const cand = []; jobs.forEach(function (j, ji) { if (next[ji] >= j.ops.length) return; const op = j.ops[next[ji]]; const ms = op.machines || [op.machine];
          ms.forEach(function (m) { let s = Math.max(ready[ji], mFree[m] || 0); s = fit(m, s, op.p); cand.push({ ji: ji, m: m, s: s, e: s + op.p, op: op }); }); });
        const eMin = Math.min.apply(null, cand.map(function (c) { return c.e; })); const mStar = cand.filter(function (c) { return c.e === eMin; })[0].m;
        const conflict = cand.filter(function (c) { return c.m === mStar && c.s < eMin; });
        const pr = function (c) { const j = jobs[c.ji]; const rem = sum(j.ops.slice(next[c.ji]).map(function (x) { return x.p; })); const base = rule === 'SPT' ? c.op.p : rule === 'CR' ? (j.due - c.s) / rem : rule === 'FIFO' ? ready[c.ji] : j.due; return base + noise * r() * (Math.abs(base) + 1); };
        conflict.sort(function (a, b) { return pr(a) - pr(b); }); const c = conflict[0];
        ops.push({ job: jobs[c.ji].id, op: next[c.ji], machine: c.m, start: c.s, end: c.e }); (intervals[c.m] = intervals[c.m] || []).push([c.s, c.e]);
        mFree[c.m] = c.e; ready[c.ji] = c.e; next[c.ji]++; remaining--;
      }
      const comp = jobs.map(function (j) { return Math.max.apply(null, ops.filter(function (x) { return x.job === j.id; }).map(function (x) { return x.end; })); });
      const tard = jobs.map(function (j, i) { return Math.max(0, comp[i] - (j.due === undefined ? Infinity : j.due)); });
      const mk = Math.max.apply(null, comp);
      return { ops: ops, makespan: mk, completion: comp, tardiness: tard, objective: w.makespan * mk + w.tardiness * sum(tard.map(function (t, i) { return t * (jobs[i].weight || 1); })) + w.completion * sum(comp) };
    }
    let best = build(0); for (let k = 0; k < restarts; k++) { const s = build(0.3); if (s.objective < best.objective) best = s; }
    best.conflicts = scheduling.validate(best.ops, jobs, blocked); best.method = 'Giffler-Thompson heuristic (' + rule + ', ' + restarts + ' randomised restarts)';
    return best;
  },
  /** Independent check of a schedule: machine overlaps, precedence inside a job, blocked calendar intervals. */
  validate: function (ops, jobs, blocked) {
    const issues = []; const byM = {}; ops.forEach(function (o) { (byM[o.machine] = byM[o.machine] || []).push(o); });
    Object.keys(byM).forEach(function (m) { const l = byM[m].slice().sort(function (a, b) { return a.start - b.start; }); for (let i = 1; i < l.length; i++) if (l[i].start < l[i - 1].end - 1e-9) issues.push('overlap on ' + m + ': ' + l[i - 1].job + '/' + l[i].job);
      (blocked && blocked[m] || []).forEach(function (b) { l.forEach(function (o) { if (o.start < b[1] && o.end > b[0]) issues.push('calendar block on ' + m + ' used by ' + o.job); }); }); });
    (jobs || []).forEach(function (j) { const l = ops.filter(function (o) { return o.job === j.id; }).sort(function (a, b) { return a.op - b.op; }); for (let i = 1; i < l.length; i++) if (l[i].start < l[i - 1].end - 1e-9) issues.push('precedence broken in ' + j.id); });
    return issues;
  }
};

// ================================================================ Eagle 8: quality and traceability
const quality = {
  mean: mean,
  /** Sample standard deviation s = sqrt(Σ (x - x̄)^2 / (n - 1)). */
  stdev: function (x) { if (x.length < 2) return null; const m = mean(x); return Math.sqrt(sum(x.map(function (v) { return (v - m) * (v - m); })) / (x.length - 1)); },
  /** X̄ chart limits: UCL/LCL = mu ± 3 sigma / sqrt(n). */
  xbarLimits: function (mu, sigma, n) { const h = 3 * sigma / Math.sqrt(n); return { cl: mu, ucl: mu + h, lcl: mu - h }; },
  /** p-chart limits: p̄ ± 3 sqrt(p̄ (1 - p̄) / n), clipped to [0, 1]. */
  pChart: function (pbar, n) { const h = 3 * Math.sqrt(pbar * (1 - pbar) / n); return { cl: pbar, ucl: Math.min(1, pbar + h), lcl: Math.max(0, pbar - h) }; },
  /** Points outside the limits and runs of 8 on one side of the centre line (Western Electric rule 4). */
  spcSignals: function (x, lim) { const out = []; let run = 0, side = 0; x.forEach(function (v, i) { if (v > lim.ucl || v < lim.lcl) out.push({ i: i, rule: 'beyond_3_sigma' }); const s = v > lim.cl ? 1 : v < lim.cl ? -1 : 0; run = s && s === side ? run + 1 : 1; side = s; if (run === 8) out.push({ i: i, rule: 'run_of_8' }); }); return out; },
  /** Cp = (USL - LSL) / 6 sigma. */
  cp: function (usl, lsl, sigma) { return div(usl - lsl, 6 * sigma); },
  /** Cpk = min((USL - mu) / 3 sigma, (mu - LSL) / 3 sigma). 9.90/10.10, mu 10.02, sigma 0.02 -> Cp 1.67, Cpk 1.33. */
  cpk: function (usl, lsl, mu, sigma) { if (!(sigma > 0)) return null; return Math.min((usl - mu) / (3 * sigma), (mu - lsl) / (3 * sigma)); },
  /** DPMO = defects / (units x opportunities) x 1e6. */
  dpmo: function (defects, units, opportunities) { const r = div(defects, units * opportunities); return r === null ? null : r * 1e6; },
  /**
   * Genealogy traversal (BFS) of a lot graph. edges [{from: consumed lot, to: produced lot, ...evidence}];
   * direction 'down' (where did it go) or 'up' (where did it come from). Visited set protects against cycles.
   */
  genealogy: function (edges, start, direction) {
    const adj = {}; edges.forEach(function (e) { const a = direction === 'up' ? e.to : e.from, b = direction === 'up' ? e.from : e.to; (adj[a] = adj[a] || []).push({ node: b, edge: e }); });
    const seen = new Set([String(start)]); const q = [{ node: start, depth: 0 }]; const out = []; let cycle = false;
    while (q.length) { const c = q.shift(); (adj[c.node] || []).forEach(function (x) { if (seen.has(String(x.node))) { if (String(x.node) === String(start)) cycle = true; return; } seen.add(String(x.node)); out.push({ lot: x.node, depth: c.depth + 1, via: x.edge }); q.push({ node: x.node, depth: c.depth + 1 }); }); }
    return { lots: out, cycle_detected: cycle };
  }
};

// ================================================================ Eagle 9: reliability
const reliability = {
  /** MTBF = uptime / failures; null for no failures (report exposure instead). */
  mtbf: function (uptime, failures) { return failures > 0 ? uptime / failures : null; },
  /** MTTR = repair downtime / repairs. */
  mttr: function (downtime, repairs) { return repairs > 0 ? downtime / repairs : null; },
  /** Intrinsic availability A = MTBF / (MTBF + MTTR). */
  availability: function (mtbf, mttr) { return isNum(mtbf) && isNum(mttr) && mtbf + mttr > 0 ? mtbf / (mtbf + mttr) : null; },
  /** Weibull survival R(t) = exp(-(t/eta)^beta). */
  weibullR: function (t, beta, eta) { return Math.exp(-Math.pow(Math.max(0, t) / eta, beta)); },
  /** Weibull hazard h(t) = (beta/eta) (t/eta)^(beta-1). */
  weibullHazard: function (t, beta, eta) { return beta / eta * Math.pow(Math.max(t, 1e-12) / eta, beta - 1); },
  /** Probability of failure in (t, t + H] given survival to t. */
  conditionalFailure: function (t, H, beta, eta) { return 1 - reliability.weibullR(t + H, beta, eta) / reliability.weibullR(t, beta, eta); },
  /**
   * Weibull MLE with right censoring. data [{t, failed: true|false}]. Solves the beta score equation by bisection,
   * eta = (Σ t^beta / r)^(1/beta). Needs at least 2 failures.
   */
  weibullFit: function (data) {
    const t = data.map(function (d) { return Number(d.t); }); const f = data.map(function (d) { return d.failed !== false; }); const r = f.filter(Boolean).length;
    if (r < 2) return null; const lf = t.filter(function (_, i) { return f[i]; }).map(Math.log); const slf = sum(lf);
    const g = function (b) { const tb = t.map(function (x) { return Math.pow(x, b); }); return sum(tb.map(function (x, i) { return x * Math.log(t[i]); })) / sum(tb) - 1 / b - slf / r; };
    let lo = 0.05, hi = 20; if (g(lo) * g(hi) > 0) return null; for (let i = 0; i < 100; i++) { const m = (lo + hi) / 2; if (g(lo) * g(m) <= 0) hi = m; else lo = m; }
    const beta = (lo + hi) / 2; const eta = Math.pow(sum(t.map(function (x) { return Math.pow(x, beta); })) / r, 1 / beta);
    return { beta: beta, eta: eta, failures: r, censored: data.length - r, trend: beta > 1.05 ? 'wear-out (increasing hazard)' : beta < 0.95 ? 'infant mortality (decreasing hazard)' : 'random (constant hazard)' };
  },
  /** Expected failure cost = P(failure within H) x consequence cost. */
  expectedFailureCost: function (p, cost) { return p * cost; },
  /** RUL from a linear degradation trend: fit value = a + b t, time until it crosses the failure limit. */
  rulLinear: function (points, limit) {
    if (points.length < 3) return null; const X = points.map(function (p) { return [1, Number(p.t)]; }); const y = points.map(function (p) { return Number(p.value); });
    const th = dynamics.leastSquares(X, y).theta; const b = th[1]; const tLast = Math.max.apply(null, points.map(function (p) { return Number(p.t); }));
    if (b === 0 || (limit - (th[0] + b * tLast)) / b < 0) return { slope: b, rul: null, note: 'not degrading towards the limit' };
    return { slope: b, intercept: th[0], rul: (limit - th[0]) / b - tLast };
  }
};

// ================================================================ Eagle 10: signals
const signal = {
  /** RMS = sqrt(Σ x^2 / N). */
  rms: function (x) { return x.length ? Math.sqrt(sum(x.map(function (v) { return v * v; })) / x.length) : null; },
  /** DFT X_k = Σ x_n exp(-j 2π k n / N); returns {re, im, mag, freq} with freq_k = k fs / N. */
  dft: function (x, fs) {
    const N = x.length; const out = [];
    for (let k = 0; k < N; k++) { let re = 0, im = 0; for (let n = 0; n < N; n++) { const a = -2 * Math.PI * k * n / N; re += x[n] * Math.cos(a); im += x[n] * Math.sin(a); } out.push({ k: k, freq: fs ? k * fs / N : null, re: re, im: im, mag: Math.hypot(re, im) }); }
    return out;
  },
  /** Radix-2 FFT (zero-padded to a power of two). */
  fft: function (x, fs) {
    let N = 1; while (N < x.length) N <<= 1; const re = x.concat(new Array(N - x.length).fill(0)).map(Number), im = new Array(N).fill(0);
    for (let i = 1, j = 0; i < N; i++) { let bit = N >> 1; for (; j & bit; bit >>= 1) j ^= bit; j ^= bit; if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
    for (let len = 2; len <= N; len <<= 1) { const a = -2 * Math.PI / len; for (let i = 0; i < N; i += len) for (let k = 0; k < len / 2; k++) { const wr = Math.cos(a * k), wi = Math.sin(a * k); const ur = re[i + k], ui = im[i + k]; const vr = re[i + k + len / 2] * wr - im[i + k + len / 2] * wi, vi = re[i + k + len / 2] * wi + im[i + k + len / 2] * wr; re[i + k] = ur + vr; im[i + k] = ui + vi; re[i + k + len / 2] = ur - vr; im[i + k + len / 2] = ui - vi; } }
    return re.map(function (r, k) { return { k: k, freq: fs ? k * fs / N : null, re: r, im: im[k], mag: Math.hypot(r, im[k]) }; });
  },
  /** Dominant frequency of a real signal (DC excluded). */
  dominantFrequency: function (x, fs) { const s = signal.fft(x, fs); const half = s.slice(1, s.length / 2); if (!half.length) return null; return half.reduce(function (b, c) { return c.mag > b.mag ? c : b; }).freq; },
  /** EMA low-pass y_t = a x_t + (1 - a) y_t-1 (0 < a <= 1), and residual r_t = x_t - y_t. */
  ema: function (x, a) { const y = []; x.forEach(function (v, i) { y.push(i ? a * v + (1 - a) * y[i - 1] : v); }); return { smoothed: y, residual: x.map(function (v, i) { return v - y[i]; }) }; },
  /** AR(p) least squares fit (used by ARIMA). */
  arFit: function (w, p) {
    if (w.length <= 2 * p + 1) return null; const X = [], Y = [];
    for (let t = p; t < w.length; t++) { const row = [1]; for (let i = 1; i <= p; i++) row.push(w[t - i]); X.push(row); Y.push(w[t]); }
    const th = dynamics.leastSquares(X, Y).theta; const res = new Array(p).fill(0).concat(Y.map(function (v, i) { return v - sum(X[i].map(function (x, j) { return x * th[j]; })); }));
    return { theta: th, residuals: res };
  },
  /** Discrete state space x_k+1 = A x_k + B u_k, y_k = C x_k (+ D u_k). Simulates over inputs u[]. */
  stateSpace: function (o) {
    let x = mat.col(o.x0.map(Number)); const ys = [], xs = [];
    (o.u || []).forEach(function (u) { const uu = mat.col([].concat(u)); const y = mat.mul(o.C, x); ys.push(mat.flat(o.D ? mat.add(y, mat.mul(o.D, uu)) : y)); x = mat.add(mat.mul(o.A, x), mat.mul(o.B, uu)); xs.push(mat.flat(x)); });
    return { x: xs, y: ys };
  }
};

// ================================================================ Eagle 11: dynamics and energy
const dynamics = {
  /** Mass-spring-damper m x'' + b x' + k x = F, semi-implicit Euler step. */
  msd: function (o) { const m = req(o, 'm'), b = num(o.b, 0), k = num(o.k, 0), F = num(o.F, 0), dt = req(o, 'dt'); const a = (F - b * o.v - k * o.x) / m; const v = o.v + a * dt; return { a: a, v: v, x: o.x + v * dt }; },
  /** Rotation J ω' = τ - b ω - τ_load. */
  rotation: function (o) { const J = req(o, 'J'); const dw = (num(o.tau, 0) - num(o.b, 0) * o.omega - num(o.tau_load, 0)) / J; return { domega: dw, omega: o.omega + dw * req(o, 'dt') }; },
  /** Lumped thermal C dT/dt = P - (T - Tamb) / R. */
  lumpedThermal: function (o) { const dT = (num(o.P, 0) - (o.T - o.Tamb) / req(o, 'R')) / req(o, 'C'); return { dTdt: dT, T: o.T + dT * num(o.dt, 0), steady_T: o.Tamb + num(o.P, 0) * o.R, tau_s: o.R * o.C }; },
  /** Tank level A dh/dt = q_in - q_out (m, m2, m3/s), not below 0. */
  tankLevel: function (o) { const dh = (num(o.qin, 0) - num(o.qout, 0)) / req(o, 'A'); return { dhdt: dh, h: Math.max(0, o.h + dh * num(o.dt, 0)) }; },
  /** Balanced three-phase P = √3 V_LL I cos φ (W); also S (VA) and Q (var). */
  threePhase: function (V, I, pf) { const S = Math.sqrt(3) * V * I; return { P: S * pf, S: S, Q: S * Math.sqrt(Math.max(0, 1 - pf * pf)) }; },
  /** Energy kWh = Σ P Δt / 3.6e6 (W and s). */
  energyKwh: function (powerW, dtS) { return sum(powerW.map(function (p, i) { return Number(p) * (Array.isArray(dtS) ? Number(dtS[i]) : Number(dtS)); })) / 3.6e6; },
  /** Efficiency η = P_out / P_in. */
  efficiency: function (pout, pin) { return div(pout, pin); },
  /** Least squares θ = argmin ||y - X θ||² (normal equations, tiny ridge for conditioning). */
  leastSquares: function (X, y, lambda) {
    const p = X[0].length; const XtX = mat.zeros(p, p), Xty = new Array(p).fill(0); const l = lambda === undefined ? 1e-10 : lambda;
    X.forEach(function (r, i) { for (let a = 0; a < p; a++) { Xty[a] += r[a] * y[i]; for (let b = 0; b < p; b++) XtX[a][b] += r[a] * r[b]; } });
    for (let a = 0; a < p; a++) XtX[a][a] += l; const inv = mat.inv(XtX); if (!inv) return { theta: new Array(p).fill(0), singular: true };
    const th = mat.flat(mat.mul(inv, mat.col(Xty))); const res = y.map(function (v, i) { return v - sum(X[i].map(function (x, j) { return x * th[j]; })); });
    return { theta: th, rmse: Math.sqrt(sum(res.map(function (r) { return r * r; })) / y.length) };
  },
  /** Recursive least squares with forgetting factor λ. */
  rls: function (p, lambda, delta) {
    const st = { theta: new Array(p).fill(0), P: mat.scale(mat.eye(p), delta || 1000) }; const lam = lambda || 1;
    return { state: st, update: function (phi, y) { const ph = mat.col(phi); const Pphi = mat.mul(st.P, ph); const den = lam + mat.mul(mat.T(ph), Pphi)[0][0]; const K = mat.scale(Pphi, 1 / den); const e = y - sum(phi.map(function (v, i) { return v * st.theta[i]; })); st.theta = st.theta.map(function (t, i) { return t + K[i][0] * e; }); st.P = mat.scale(mat.sub(st.P, mat.mul(K, mat.T(Pphi))), 1 / lam); return st.theta.slice(); } };
  },
  /** ARX(na, nb) identification y_t = Σ a_i y_t-i + Σ b_j u_t-j by least squares. */
  arx: function (u, y, na, nb) {
    const k0 = Math.max(na, nb); const X = [], Y = [];
    for (let t = k0; t < y.length; t++) { const row = []; for (let i = 1; i <= na; i++) row.push(y[t - i]); for (let j = 1; j <= nb; j++) row.push(u[t - j]); X.push(row); Y.push(y[t]); }
    const r = dynamics.leastSquares(X, Y); return { a: r.theta.slice(0, na), b: r.theta.slice(na), rmse: r.rmse };
  }
};

// ================================================================ Eagle 13: anomaly detection and simulation
function cFactor(n) { return n > 2 ? 2 * (Math.log(n - 1) + 0.5772156649) - 2 * (n - 1) / n : n === 2 ? 1 : 0; }
const anomaly = {
  /** z = (x - mu) / sigma, sigma > 0. */
  zScore: function (x, mu, sigma) { return sigma > 0 ? (x - mu) / sigma : null; },
  /** Robust z = (x - median) / (1.4826 MAD). */
  robustZ: function (x, sample) { const med = ml.quantile(sample, 0.5); const mad = ml.quantile(sample.map(function (v) { return Math.abs(v - med); }), 0.5) * 1.4826; return mad > 0 ? (x - med) / mad : null; },
  /** Mahalanobis D² = (r - mu)' Σ^-1 (r - mu), with ridge λ on the covariance for ill-conditioning. */
  mahalanobis: function (r, mu, cov, lambda) { const S = cov.map(function (row, i) { return row.map(function (v, j) { return v + (i === j ? (lambda || 0) : 0); }); }); const inv = mat.inv(S); if (!inv) return null; const d = mat.col(r.map(function (v, i) { return v - mu[i]; })); return mat.mul(mat.mul(mat.T(d), inv), d)[0][0]; },
  covariance: function (X) { const n = X.length, p = X[0].length; const mu = new Array(p).fill(0); X.forEach(function (x) { x.forEach(function (v, j) { mu[j] += v / n; }); }); const C = mat.zeros(p, p); X.forEach(function (x) { for (let a = 0; a < p; a++) for (let b = 0; b < p; b++) C[a][b] += (x[a] - mu[a]) * (x[b] - mu[b]) / (n - 1); }); return { mu: mu, cov: C }; },
  /**
   * Linear autoencoder (encoder = top-k principal components by power iteration, decoder = their transpose) on
   * standardised data. score(x) = (1/p) ||x - decoder(encoder(x))||² (reconstruction MSE); threshold = q99 of training scores.
   */
  autoencoderFit: function (X, k) {
    const n = X.length, p = X[0].length; const mu = new Array(p).fill(0), sd = new Array(p).fill(0);
    X.forEach(function (x) { x.forEach(function (v, j) { mu[j] += v / n; }); }); X.forEach(function (x) { x.forEach(function (v, j) { sd[j] += (v - mu[j]) * (v - mu[j]) / Math.max(1, n - 1); }); });
    for (let j = 0; j < p; j++) sd[j] = Math.sqrt(sd[j]) || 1;
    const Z = X.map(function (x) { return x.map(function (v, j) { return (v - mu[j]) / sd[j]; }); }); let C = mat.mul(mat.T(Z), Z).map(function (r) { return r.map(function (v) { return v / Math.max(1, n - 1); }); });
    const comps = []; const kk = Math.min(k || 1, p);
    for (let c = 0; c < kk; c++) { let v = new Array(p).fill(0).map(function (_, i) { return i === c ? 1 : 0.1; }); let lam = 0;
      for (let it = 0; it < 200; it++) { const w = mat.flat(mat.mul(C, mat.col(v))); const nr = Math.hypot.apply(null, w) || 1; v = w.map(function (x) { return x / nr; }); lam = nr; }
      comps.push(v); C = mat.sub(C, mat.scale(mat.mul(mat.col(v), [v]), lam)); }
    const model = { type: 'linear_autoencoder', mu: mu, sd: sd, W: comps };
    const scores = X.map(function (x) { return anomaly.autoencoderScore(model, x); }); model.threshold = ml.quantile(scores, 0.99); return model;
  },
  autoencoderScore: function (m, x) {
    const z = x.map(function (v, j) { return (v - m.mu[j]) / m.sd[j]; }); const code = m.W.map(function (w) { return sum(w.map(function (a, j) { return a * z[j]; })); });
    const rec = z.map(function (_, j) { return sum(m.W.map(function (w, c) { return w[j] * code[c]; })); });
    return sum(z.map(function (v, j) { return (v - rec[j]) * (v - rec[j]); })) / z.length;
  },
  /** Isolation forest (Liu et al. 2008): t trees on subsamples of psi, score s = 2^(-E[h(x)] / c(psi)). */
  isolationForestFit: function (X, o) {
    const opt = Object.assign({ trees: 100, sample: 256, seed: 1 }, o || {}); const r = rng(opt.seed); const psi = Math.min(opt.sample, X.length); const hmax = Math.ceil(Math.log2(Math.max(2, psi)));
    function grow(S, h) {
      if (h >= hmax || S.length <= 1) return { size: S.length };
      const p = S[0].length; const f = Math.floor(r() * p); let lo = Infinity, hi = -Infinity; S.forEach(function (x) { lo = Math.min(lo, x[f]); hi = Math.max(hi, x[f]); });
      if (hi <= lo) return { size: S.length }; const t = lo + r() * (hi - lo);
      return { f: f, t: t, l: grow(S.filter(function (x) { return x[f] < t; }), h + 1), r: grow(S.filter(function (x) { return x[f] >= t; }), h + 1) };
    }
    const trees = []; for (let k = 0; k < opt.trees; k++) { const S = []; for (let i = 0; i < psi; i++) S.push(X[Math.floor(r() * X.length)]); trees.push(grow(S, 0)); }
    return { type: 'isolation_forest', trees: trees, psi: psi };
  },
  isolationForestScore: function (m, x) {
    function path(n, h) { if (n.f === undefined) return h + cFactor(n.size); return path(x[n.f] < n.t ? n.l : n.r, h + 1); }
    const eh = mean(m.trees.map(function (t) { return path(t, 0); })); return Math.pow(2, -eh / cFactor(m.psi));
  },
  /**
   * Discrete-event simulation of a serial line: stations [{servers, service: {dist: 'exp'|'const'|'uniform', mean, min, max}}],
   * Poisson arrivals at rate, finite buffers ignored (infinite queues). Priority queue of events, seeded random
   * inputs, independent replications. Reports throughput, mean WIP (time-averaged), mean cycle time, utilisation.
   */
  des: function (o) {
    const reps = num(o.replications, 5), T = req(o, 'horizon'), warm = num(o.warmup, 0); const st = o.stations; const results = [];
    for (let rep = 0; rep < reps; rep++) {
      const r = rng((o.seed || 1) + rep * 7919); const draw = function (s) { const sv = s.service; if (sv.dist === 'const') return sv.mean; if (sv.dist === 'uniform') return sv.min + r() * (sv.max - sv.min); return -Math.log(1 - r()) * sv.mean; };
      const heap = []; const push = function (e) { heap.push(e); let i = heap.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (heap[p].t <= heap[i].t) break; const x = heap[p]; heap[p] = heap[i]; heap[i] = x; i = p; } };
      const pop = function () { const top = heap[0]; const last = heap.pop(); if (heap.length) { heap[0] = last; let i = 0; for (;;) { const l = 2 * i + 1, rr = l + 1; let m = i; if (l < heap.length && heap[l].t < heap[m].t) m = l; if (rr < heap.length && heap[rr].t < heap[m].t) m = rr; if (m === i) break; const x = heap[m]; heap[m] = heap[i]; heap[i] = x; i = m; } } return top; };
      const q = st.map(function () { return []; }); const busy = st.map(function () { return 0; }); const busyTime = st.map(function () { return 0; });
      let wip = 0, area = 0, last = 0, done = 0, ctSum = 0, id = 0;
      const adv = function (t) { const t0 = Math.max(last, warm), t1 = Math.max(t, warm); if (t1 > t0) { area += wip * (t1 - t0); busy.forEach(function (b, i) { busyTime[i] += b * (t1 - t0); }); } last = t; };
      const start = function (k, job, t) { busy[k]++; push({ t: t + draw(st[k]), type: 'done', k: k, job: job }); };
      push({ t: -Math.log(1 - r()) / o.arrival_rate, type: 'arrive' });
      while (heap.length) {
        const e = pop(); if (e.t > T) { adv(T); break; } adv(e.t);
        if (e.type === 'arrive') { const job = { id: id++, t0: e.t }; wip++; if (busy[0] < st[0].servers) start(0, job, e.t); else q[0].push(job); push({ t: e.t - Math.log(1 - r()) / o.arrival_rate, type: 'arrive' }); }
        else { busy[e.k]--; if (q[e.k].length) start(e.k, q[e.k].shift(), e.t);
          if (e.k + 1 < st.length) { if (busy[e.k + 1] < st[e.k + 1].servers) start(e.k + 1, e.job, e.t); else q[e.k + 1].push(e.job); }
          else { wip--; if (e.job.t0 >= warm) { done++; ctSum += e.t - e.job.t0; } } }
      }
      const span = T - warm; results.push({ throughput: done / span, wip: area / span, cycle_time: done ? ctSum / done : null, utilisation: busyTime.map(function (b, i) { return b / (span * st[i].servers); }) });
    }
    const avg = function (k) { return mean(results.map(function (x) { return x[k]; })); };
    return { replications: results, throughput: avg('throughput'), wip: avg('wip'), cycle_time: avg('cycle_time'), utilisation: st.map(function (_, i) { return mean(results.map(function (x) { return x.utilisation[i]; })); }) };
  }
};

// ================================================================ Eagle 14-15: models and evaluation
const evaluation = {
  /** Precision TP/(TP+FP), recall TP/(TP+FN), F1 = 2PR/(P+R), accuracy (TP+TN)/N; undefined ratios are null. */
  classification: function (o) {
    let tp = o.tp, fp = o.fp, fn = o.fn, tn = o.tn;
    if (o.y && o.p) { tp = fp = fn = tn = 0; const th = num(o.threshold, 0.5); o.y.forEach(function (y, i) { const p = typeof o.p[i] === 'boolean' ? o.p[i] : Number(o.p[i]) >= th; if (y && p) tp++; else if (!y && p) fp++; else if (y && !p) fn++; else tn++; }); }
    const P = div(tp, tp + fp), R = div(tp, tp + fn); const F1 = P !== null && R !== null && P + R > 0 ? 2 * P * R / (P + R) : null;
    return { tp: tp, fp: fp, fn: fn, tn: tn, precision: P, recall: R, f1: F1, accuracy: div(tp + tn, tp + fp + fn + tn), false_alarm_rate: div(fp, fp + tn) };
  },
  /** PSI = Σ (q - p) ln(q / p) over bins, with eps smoothing for empty bins. */
  psi: function (p, q, eps) { const e = eps === undefined ? 1e-4 : eps; return sum(p.map(function (pi, i) { const a = Math.max(Number(pi), e), b = Math.max(Number(q[i]), e); return (b - a) * Math.log(b / a); })); },
  /** PSI from raw samples with stable bins = reference deciles. */
  psiSamples: function (ref, cur, bins) {
    const k = bins || 10; const edges = []; for (let i = 1; i < k; i++) edges.push(ml.quantile(ref, i / k));
    const hist = function (x) { const h = new Array(k).fill(0); x.forEach(function (v) { let b = 0; while (b < edges.length && v > edges[b]) b++; h[b]++; }); return h.map(function (c) { return c / x.length; }); };
    const p = hist(ref), q = hist(cur); const v = evaluation.psi(p, q); return { psi: v, level: v < 0.1 ? 'stable' : v < 0.25 ? 'moderate shift' : 'significant shift', ref: p, cur: q };
  },
  /** Logistic regression P(y=1|x) = 1 / (1 + exp(-(b + w'x))) and L2-regularised fit (Newton/IRLS, lib/ml.js). */
  logistic: function (b, w, x) { return ml.sigmoid(b + sum(w.map(function (wi, i) { return wi * x[i]; }))); },
  logisticFit: function (X, y, l2) { return ml.logisticFit(X, y, l2 === undefined ? 1 : l2); },
  /** Ridge regression θ = argmin (1/n) Σ (y - θ'x)² + λ ||θ||² (lib/ml.js, standardised features). */
  ridgeFit: function (X, y, lambda) { return ml.ridgeFit(X, y, lambda === undefined ? 1 : lambda); }
};

// ================================================================ IIMS A05: alarm state machine
/**
 * normal -> pending (condition true, waiting onDelay s) -> active -> acknowledged -> cleared -> normal.
 * Clearing needs the clear condition (outside the hysteresis band) to hold offDelay s. A condition that disappears
 * while pending goes straight back to normal (debounce: no alarm for a short spike).
 */
function alarmStep(prev, input, opts) {
  const o = Object.assign({ onDelay: 0, offDelay: 0 }, opts || {}); const s = Object.assign({ state: 'normal', since: null, clearSince: null }, prev || {}); const now = input.now;
  if (input.ack && s.state === 'active') return Object.assign(s, { state: 'acknowledged' });
  if (s.state === 'normal' || s.state === 'cleared') {
    if (input.hit) { if (o.onDelay <= 0) return { state: 'active', since: now, clearSince: null, raised: true }; return { state: 'pending', since: now, clearSince: null }; }
    return { state: 'normal', since: null, clearSince: null };
  }
  if (s.state === 'pending') {
    if (!input.hit) return { state: 'normal', since: null, clearSince: null, debounced: true };
    if (now - s.since >= o.onDelay * 1000) return { state: 'active', since: now, clearSince: null, raised: true };
    return s;
  }
  // active or acknowledged
  if (input.clear) { const cs = s.clearSince === null || s.clearSince === undefined ? now : s.clearSince; if (now - cs >= o.offDelay * 1000) return { state: 'cleared', since: now, clearSince: null, cleared: true }; return Object.assign({}, s, { clearSince: cs }); }
  return Object.assign({}, s, { clearSince: null });
}

// ================================================================ catalog for the API
const G1 = 'Greenhouse IIMS', G2 = 'Eagle ERP/MES/CPS';
const CATALOG = [
  ['climate.svp', climate.svp, ['T'], G1 + ' 02'], ['climate.vpd', climate.vpd, ['T', 'RH'], G1 + ' 02'], ['climate.leafVpd', climate.leafVpd, ['Tleaf', 'Tair', 'RH'], G1 + ' 02'],
  ['climate.dewPoint', climate.dewPoint, ['T', 'RH'], G1 + ' 02'], ['climate.absoluteHumidity', climate.absoluteHumidity, ['T', 'RH'], G1 + ' 02'], ['climate.co2KgM3', climate.co2KgM3, ['ppm', 'T', 'P'], G1 + ' 02'],
  ['climate.heatBalance', climate.heatBalance, ['{T,Tout,C,Qsolar,Qheat,U,A,q,E,dt}'], G1 + ' 02'], ['climate.moistureBalance', climate.moistureBalance, ['{V,w,wout,E,Ffog,q,Fcond,dt}'], G1 + ' 02'],
  ['climate.condensation', climate.condensation, ['{Ts,T,RH,A,hm}'], G1 + ' 02'], ['climate.co2Balance', climate.co2Balance, ['{V,c,cout,q,Sinj,Ucrop,dt}'], G1 + ' 02'],
  ['crop.dli', crop.dli, ['ppfd', 'seconds'], G1 + ' 03'], ['crop.ipar', crop.ipar, ['par', 'lai', 'k'], G1 + ' 03'], ['crop.lightResponse', crop.lightResponse, ['I', '{phi,Amax,theta,Rd}'], G1 + ' 03'],
  ['crop.farquhar', crop.farquhar, ['{Ci,Vcmax,J|I,TPU,gammaStar,Kc,Ko,O,Rd}'], G1 + ' 03'], ['crop.gdd', crop.gdd, ['Tmax', 'Tmin', 'Tbase', 'Tupper'], G1 + ' 03'], ['crop.gddSum', crop.gddSum, ['[{tmax,tmin}]', 'Tbase', 'Tupper'], G1 + ' 03'],
  ['crop.rueBiomass', crop.rueBiomass, ['{rue,ipar,fT,fW,fN}'], G1 + ' 04'], ['crop.partition', crop.partition, ['B', '{leaf,stem,root,fruit}', 'fDM'], G1 + ' 04'], ['crop.freshYield', crop.freshYield, ['Bfruit', 'fDM'], G1 + ' 04'],
  ['crop.tomsimStep', crop.tomsimStep, ['state', '{par,daylength_h,t,co2}', 'params'], G1 + ' 04'], ['crop.tomgroStep', crop.tomgroStep, ['state', '{par,daylength_h,t,co2}', 'params'], G1 + ' 04'],
  ['estimation.kalman', estimation.kalman, ['{x,P,A,B,u,C,Q,R,y}'], G1 + ' 04 / ' + G2 + ' 10'], ['estimation.enkfLinear', function (o) { return estimation.enkf(Object.assign({}, o, { f: o.A ? function (x, u) { let v = mat.mul(o.A, mat.col(x)); if (o.B && u !== undefined) v = mat.add(v, mat.mul(o.B, mat.col([].concat(u)))); return mat.flat(v); } : null, h: function (x) { return mat.flat(mat.mul(asMat(o.C), mat.col(x))); } })); }, ['{ensemble[][],A,B,u,C,Q,R,y,seed}'], G1 + ' 04'],
  ['control.mpcLinear', function (o) { return control.mpc(Object.assign({}, o, { f: function (x, u) { return mat.flat(mat.add(mat.mul(o.A, mat.col(x)), mat.mul(o.B, mat.col([].concat(u))))); } })); }, ['{A,B,x0,r,H,Q,R,Rd,c,uMin,uMax,duMax,xMin,xMax,u0}'], G1 + ' 06 / ' + G2 + ' 12'],
  ['water.et0', water.et0, ['{T|tmax,tmin,rh|ea,u2,Rn,G,altitude}'], G1 + ' 05'], ['water.etc', water.etc, ['kc', 'et0'], G1 + ' 05'], ['water.rootZoneBalance', water.rootZoneBalance, ['{S0,fc,steps:[{I,P,ETc,D,R}]}'], G1 + ' 05'],
  ['water.tankMassBalance', water.tankMassBalance, ['{V,C,Qin,Cin,M,Qout,U,dt}'], G1 + ' 05'], ['water.ec25', water.ec25, ['ecT', 'T', 'alpha'], G1 + ' 05'], ['water.ph', water.ph, ['aH'], G1 + ' 05'],
  ['water.drainFraction', water.drainFraction, ['vDrain', 'vIrrig'], G1 + ' 05'], ['water.waterProductivity', water.waterProductivity, ['yield', 'volume'], G1 + ' 05'],
  ['control.pidSeries', control.pidSeries, ['{kp,ki,kd,outMin,outMax,tf,dt,series:[[r,y]]}'], G1 + ' 06 / ' + G2 + ' 12'], ['control.energyCost', control.energyCost, ['powerKw[]', 'dtH', 'tariff'], G1 + ' 06'],
  ['control.lightingSchedule', control.lightingSchedule, ['{deficit_mol,lamp_ppfd,lamp_kw,tariff[24],allowed,max_hours,min_on_h,power_cap_kw}'], G1 + ' 06'],
  ['forecast.movingAverage', forecast.movingAverage, ['series', 'n'], G2 + ' 2'], ['forecast.ses', forecast.ses, ['series', 'alpha'], G2 + ' 2'], ['forecast.holt', forecast.holt, ['series', 'alpha', 'beta', 'h'], G2 + ' 2'],
  ['forecast.holtWinters', forecast.holtWinters, ['series', 'm', 'alpha', 'beta', 'gamma', 'h'], G2 + ' 2'], ['forecast.seasonalNaive', forecast.seasonalNaive, ['series', 'm', 'h'], G2 + ' 2'], ['forecast.croston', forecast.croston, ['series', 'alpha', 'sba'], G2 + ' 2'],
  ['forecast.arima', forecast.arima, ['series', 'p', 'd', 'q', 'h'], G2 + ' 2'], ['forecast.metrics', forecast.metrics, ['actual[]', 'forecast[]'], G1 + ' 07 / ' + G2 + ' 2'],
  ['inventory.eoq', inventory.eoq, ['D', 'S', 'H'], G2 + ' 3'], ['inventory.totalCost', inventory.totalCost, ['Q', 'D', 'S', 'H'], G2 + ' 3'], ['inventory.safetyStock', inventory.safetyStock, ['{z|service_level,sigma,L,mu,sigma_L,round_up}'], G2 + ' 3'],
  ['inventory.reorderPoint', inventory.reorderPoint, ['mu', 'L', 'ss'], G2 + ' 3'], ['inventory.inventoryPosition', inventory.inventoryPosition, ['oh', 'oo', 'bo'], G2 + ' 3'], ['inventory.mrp', inventory.mrp, ['{gross[],scheduled[],on_hand,safety_stock,lead_time,lot,lot_qty,periods,yield}'], G2 + ' 3'],
  ['inventory.mrpExplode', inventory.mrpExplode, ['{items,bom,demand}'], G2 + ' 3'], ['inventory.abc', inventory.abc, ['[{id,value}]', 'a', 'b'], G2 + ' 3'], ['inventory.xyz', inventory.xyz, ['[{id,series}]', 'x', 'y'], G2 + ' 3'],
  ['inventory.newsvendor', inventory.newsvendor, ['{cu,co,mu,sigma|demands}'], G2 + ' 3'], ['inventory.wagnerWhitin', inventory.wagnerWhitin, ['demand[]', 'S', 'h'], G2 + ' 3'],
  ['supply.transportation', supply.transportation, ['{supply[],demand[],cost[][],shortage_penalty}'], G2 + ' 4'], ['supply.aggregatePlan', supply.aggregatePlan, ['{demand[],capacity_hours,hours_per_unit,prod_cost,hold_cost,backlog_cost,I0}'], G2 + ' 4'],
  ['supply.supplierScore', supply.supplierScore, ['{suppliers:[{id,...}],weights,criteria:{k:"lower"}}'], G2 + ' 4'], ['supply.shortestPath', supply.shortestPath, ['[{from,to,cost}]', 's', 't'], G2 + ' 4'],
  ['finance.grossMarginPct', finance.grossMarginPct, ['R', 'COGS'], G2 + ' 5'], ['finance.contributionMargin', finance.contributionMargin, ['P', 'V'], G2 + ' 5'], ['finance.breakEven', finance.breakEven, ['F', 'P', 'V'], G2 + ' 5'],
  ['finance.inventoryTurnover', finance.inventoryTurnover, ['COGS', 'avgInventory'], G2 + ' 5'], ['finance.dio', finance.dio, ['avgInventory', 'COGS', 'T'], G2 + ' 5'], ['finance.dso', finance.dso, ['avgAR', 'creditSales', 'T'], G2 + ' 5'],
  ['finance.dpo', finance.dpo, ['avgAP', 'purchases', 'T'], G2 + ' 5'], ['finance.ccc', finance.ccc, ['dio', 'dso', 'dpo'], G2 + ' 5'], ['finance.npv', finance.npv, ['rate', 'cashflows[]'], G2 + ' 5'],
  ['finance.irr', finance.irr, ['cashflows[]'], G2 + ' 5'], ['finance.roi', finance.roi, ['gain', 'cost'], G2 + ' 5'], ['finance.payback', finance.payback, ['cashflows[]'], G2 + ' 5'], ['finance.journalBalanced', finance.journalBalanced, ['[{debit,credit}]'], G2 + ' 5'],
  ['production.oee', production.oee, ['{ppt,rt,ict,total,good}'], G2 + ' 6'], ['production.littlesLaw', production.littlesLaw, ['{wip,throughput,cycle_time} (two of)'], G2 + ' 6'], ['production.takt', production.takt, ['available', 'demand'], G2 + ' 6'],
  ['production.utilisation', production.utilisation, ['busy', 'available'], G2 + ' 6'], ['production.rty', production.rty, ['yields[]'], G2 + ' 6'],
  ['scheduling.dispatch', scheduling.dispatch, ['[{id,arrival,p,due,weight}]', 'FIFO|SPT|EDD|CR|WSPT', 'now'], G2 + ' 7'], ['scheduling.evaluateSequence', scheduling.evaluateSequence, ['[{id,p,due,release,weight}]', 'start'], G2 + ' 7'],
  ['scheduling.criticalRatio', scheduling.criticalRatio, ['due', 'now', 'remaining'], G2 + ' 7'], ['scheduling.jobShop', scheduling.jobShop, ['{jobs:[{id,due,ops:[{machine|machines,p}]}],blocked,rule,weights,restarts}'], G2 + ' 7'],
  ['quality.stdev', quality.stdev, ['x[]'], G2 + ' 8'], ['quality.xbarLimits', quality.xbarLimits, ['mu', 'sigma', 'n'], G2 + ' 8'], ['quality.pChart', quality.pChart, ['pbar', 'n'], G2 + ' 8'],
  ['quality.cp', quality.cp, ['USL', 'LSL', 'sigma'], G2 + ' 8'], ['quality.cpk', quality.cpk, ['USL', 'LSL', 'mu', 'sigma'], G2 + ' 8'], ['quality.dpmo', quality.dpmo, ['defects', 'units', 'opportunities'], G2 + ' 8'],
  ['quality.genealogy', quality.genealogy, ['[{from,to}]', 'start', 'up|down'], G2 + ' 8'],
  ['reliability.mtbf', reliability.mtbf, ['uptime', 'failures'], G2 + ' 9'], ['reliability.mttr', reliability.mttr, ['downtime', 'repairs'], G2 + ' 9'], ['reliability.availability', reliability.availability, ['mtbf', 'mttr'], G2 + ' 9'],
  ['reliability.weibullR', reliability.weibullR, ['t', 'beta', 'eta'], G2 + ' 9'], ['reliability.weibullHazard', reliability.weibullHazard, ['t', 'beta', 'eta'], G2 + ' 9'], ['reliability.weibullFit', reliability.weibullFit, ['[{t,failed}]'], G2 + ' 9'],
  ['reliability.conditionalFailure', reliability.conditionalFailure, ['t', 'H', 'beta', 'eta'], G2 + ' 9'], ['reliability.expectedFailureCost', reliability.expectedFailureCost, ['p', 'cost'], G2 + ' 9'], ['reliability.rulLinear', reliability.rulLinear, ['[{t,value}]', 'limit'], G2 + ' 9'],
  ['signal.rms', signal.rms, ['x[]'], G2 + ' 10'], ['signal.dft', signal.dft, ['x[]', 'fs'], G2 + ' 10'], ['signal.fft', signal.fft, ['x[]', 'fs'], G2 + ' 10'], ['signal.dominantFrequency', signal.dominantFrequency, ['x[]', 'fs'], G2 + ' 10'],
  ['signal.ema', signal.ema, ['x[]', 'alpha'], G2 + ' 10'], ['signal.stateSpace', signal.stateSpace, ['{A,B,C,D,x0,u[]}'], G2 + ' 10'],
  ['dynamics.msd', dynamics.msd, ['{m,b,k,F,x,v,dt}'], G2 + ' 11'], ['dynamics.rotation', dynamics.rotation, ['{J,b,tau,tau_load,omega,dt}'], G2 + ' 11'], ['dynamics.lumpedThermal', dynamics.lumpedThermal, ['{C,R,P,T,Tamb,dt}'], G2 + ' 11'],
  ['dynamics.tankLevel', dynamics.tankLevel, ['{A,h,qin,qout,dt}'], G2 + ' 11'], ['dynamics.threePhase', dynamics.threePhase, ['V', 'I', 'pf'], G2 + ' 11'], ['dynamics.energyKwh', dynamics.energyKwh, ['powerW[]', 'dtS'], G2 + ' 11'],
  ['dynamics.efficiency', dynamics.efficiency, ['Pout', 'Pin'], G2 + ' 11'], ['dynamics.leastSquares', dynamics.leastSquares, ['X[][]', 'y[]', 'lambda'], G2 + ' 11'], ['dynamics.arx', dynamics.arx, ['u[]', 'y[]', 'na', 'nb'], G2 + ' 11'],
  ['anomaly.zScore', anomaly.zScore, ['x', 'mu', 'sigma'], G2 + ' 13'], ['anomaly.robustZ', anomaly.robustZ, ['x', 'sample[]'], G2 + ' 5/13'], ['anomaly.mahalanobis', anomaly.mahalanobis, ['r[]', 'mu[]', 'cov[][]', 'lambda'], G2 + ' 13'],
  ['anomaly.des', anomaly.des, ['{arrival_rate,stations:[{servers,service:{dist,mean}}],horizon,warmup,replications,seed}'], G2 + ' 13'],
  ['evaluation.classification', evaluation.classification, ['{tp,fp,fn,tn} | {y[],p[],threshold}'], G2 + ' 15'], ['evaluation.psi', evaluation.psi, ['p[]', 'q[]', 'eps'], G2 + ' 15'], ['evaluation.psiSamples', evaluation.psiSamples, ['ref[]', 'cur[]', 'bins'], G2 + ' 15'],
  ['evaluation.logistic', evaluation.logistic, ['b', 'w[]', 'x[]'], G2 + ' 14']
].map(function (c) { return { name: c[0], fn: c[1], args: c[2], ref: c[3] }; });
// Model-fitting entries that take data matrices (callable through the API, listed separately)
[['anomaly.autoencoder', function (X, k, x) { const m = anomaly.autoencoderFit(X, k); return { threshold: m.threshold, scores: (x || X).map(function (r) { return anomaly.autoencoderScore(m, r); }) }; }, ['X[][]', 'k', 'score_rows[][]'], G1 + ' 07 / ' + G2 + ' 13'],
 ['anomaly.isolationForest', function (X, o, x) { const m = anomaly.isolationForestFit(X, o); return { scores: (x || X).map(function (r) { return anomaly.isolationForestScore(m, r); }) }; }, ['X[][]', '{trees,sample,seed}', 'score_rows[][]'], G1 + ' 07 / ' + G2 + ' 13'],
 ['evaluation.ridgeFit', evaluation.ridgeFit, ['X[][]', 'y[]', 'lambda'], G2 + ' 14'], ['evaluation.logisticFit', evaluation.logisticFit, ['X[][]', 'y[]', 'l2'], G2 + ' 14'],
 ['alarm.step', alarmStep, ['prev', '{hit,clear,ack,now}', '{onDelay,offDelay}'], G1 + ' 08 A05']
].forEach(function (c) { CATALOG.push({ name: c[0], fn: c[1], args: c[2], ref: c[3] }); });
const BY_NAME = {}; CATALOG.forEach(function (c) { BY_NAME[c.name] = c; });

/** Call a catalog function by name with positional arguments (from JSON); results are plain data. */
function call(name, args) {
  const c = BY_NAME[name]; if (!c) throw new Error('Unknown formula ' + name);
  const a = Array.isArray(args) ? args : [args];
  return c.fn.apply(null, a);
}
function list() { return CATALOG.map(function (c) { return { name: c.name, group: c.name.split('.')[0], args: c.args, ref: c.ref }; }); }

module.exports = {
  climate: climate, crop: crop, estimation: estimation, water: water, control: control, forecast: forecast, inventory: inventory, supply: supply,
  finance: finance, production: production, scheduling: scheduling, quality: quality, reliability: reliability, signal: signal, dynamics: dynamics,
  anomaly: anomaly, evaluation: evaluation, alarmStep: alarmStep, mat: mat, normInv: normInv, call: call, list: list, round: round
};
