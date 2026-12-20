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
/** Relative humidity must be a percentage within 0..100 (callers clamp sensor noise just above 100 first). */
function rhIn(RH) { return isNum(RH) && RH >= 0 && RH <= 100; }
function positive(o, k) { const v = req(o, k); if (!(v > 0)) throw new Error(k + ' must be positive'); return v; }
function sameLen(y, f) { if (!Array.isArray(y) || !Array.isArray(f) || y.length !== f.length) throw new Error('actual and forecast must be arrays of the same length'); }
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
  vpd: function (T, RH) { if (!rhIn(RH)) return null; return climate.svp(T) * (1 - RH / 100); },
  /** Leaf VPD (kPa) = e(Tleaf) - RH e(Tair) / 100; negative: condensation potential on the leaf. */
  leafVpd: function (Tleaf, Tair, RH) { if (!rhIn(RH)) return null; return climate.svp(Tleaf) - RH * climate.svp(Tair) / 100; },
  /** Dew point (°C, Magnus): g = ln(RH/100) + 17.27 T / (237.3 + T); Td = 237.3 g / (17.27 - g). RH must be > 0. */
  dewPoint: function (T, RH) { if (!(RH > 0) || !rhIn(RH)) return null; const g = Math.log(RH / 100) + 17.27 * T / (237.3 + T); return 237.3 * g / (17.27 - g); },
  /** Actual vapour pressure (kPa) from T and RH. */
  vapourPressure: function (T, RH) { if (!rhIn(RH)) return null; return climate.svp(T) * RH / 100; },
  /** Absolute humidity w (kg/m3) = e / (Rv (T + 273.15)), Rv = 461.5 J/kg/K. */
  absoluteHumidity: function (T, RH) { if (!rhIn(RH)) return null; return climate.vapourPressure(T, RH) * 1000 / (461.5 * (T + 273.15)); },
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
    const dTdt = div(net, C); const dt = num(o.dt, 0);
    return { dTdt: dTdt, net_w: net, terms: terms, T_next: dTdt === null ? null : T + dTdt * dt };
  },
  /** Moisture balance: V dw/dt = E + Ffog - q (w - wout) - Fcond. w kg/m3, flows kg/s, q m3/s. */
  moistureBalance: function (o) {
    const V = req(o, 'V'), w = req(o, 'w'), wout = req(o, 'wout');
    const terms = { transpiration: num(o.E, 0), fog: num(o.Ffog, 0), ventilation: -num(o.q, 0) * (w - wout), condensation: -num(o.Fcond, 0) };
    const net = sum(Object.keys(terms).map(function (k) { return terms[k]; }));
    const dwdt = div(net, V);
    return { dwdt: dwdt, terms: terms, w_next: dwdt === null ? null : w + dwdt * num(o.dt, 0) };
  },
  /**
   * Condensation flux (kg/s) on a surface of area A (m2) colder than the air's dew point, mass-transfer model
   * F = h_m A (rho_v,air - rho_v,sat(Ts)), h_m (m/s) default 0.003; 0 when the surface is above the dew point. Both
   * vapour densities are taken at the surface film temperature Ts, so the driving force is the vapour-pressure
   * difference e_air - e_sat(Ts) and the flux is positive exactly when Ts is below the dew point.
   */
  condensation: function (o) {
    const Ts = req(o, 'Ts'), T = req(o, 'T'), RH = req(o, 'RH'); const A = num(o.A, 1), hm = num(o.hm, 0.003);
    const td = climate.dewPoint(T, RH); const rv = 461.5 * (Ts + 273.15);
    const wa = climate.vapourPressure(T, RH) * 1000 / rv, ws = climate.svp(Ts) * 1000 / rv;
    return { dew_point: td, condensing: td !== null && Ts < td, flux_kg_s: Math.max(0, hm * A * (wa - ws)) };
  },
  /** CO2 mass balance: V dc/dt = q (cout - c) + Sinj - Ucrop. c kg/m3, q m3/s, Sinj and Ucrop kg/s. */
  co2Balance: function (o) {
    const V = req(o, 'V'), c = req(o, 'c'), cout = req(o, 'cout');
    const terms = { ventilation: num(o.q, 0) * (cout - c), injection: num(o.Sinj, 0), uptake: -num(o.Ucrop, 0) };
    const net = terms.ventilation + terms.injection + terms.uptake;
    const dcdt = div(net, V);
    return { dcdt: dcdt, terms: terms, c_next: dcdt === null ? null : c + dcdt * num(o.dt, 0) };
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
    if (!(theta >= 0 && theta <= 1)) throw new Error('theta must be in [0, 1]');
    const a = phi * I;
    if (theta <= 1e-9) return a * Amax / (a + Amax || 1) - Rd;
    return (a + Amax - Math.sqrt(Math.max(0, (a + Amax) * (a + Amax) - 4 * theta * a * Amax))) / (2 * theta) - Rd;
  },
  /** Potential electron transport J from absorbed PPFD (non-rectangular hyperbola with Jmax), alpha 0.3 e-/photon. */
  electronTransport: function (I, Jmax, theta, alpha) {
    const a = (alpha === undefined || alpha === null ? 0.3 : alpha) * I; const t = theta === undefined || theta === null ? 0.7 : theta;
    if (!(t >= 0 && t <= 1)) throw new Error('theta must be in [0, 1]');
    if (t <= 1e-9) return a + Jmax > 0 ? a * Jmax / (a + Jmax) : 0; // rectangular hyperbola limit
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
    if (!isNum(w)) return { Wc: isNum(Wc) ? Wc : null, Wj: isNum(Wj) ? Wj : null, Wp: isNum(Wp) ? Wp : null, A: null, limiting: null };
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
   * (thermal time). Dry matter is conserved: fruit growth = min(supply to fruit, cohort demand), any surplus goes back
   * to the vegetative organs, harvested fruit leaves the fruit pool (state.fruit = Σ cohorts), and leaves above
   * max_lai are pruned (removed, reported as pruned_leaf_dm) - harvest and leaf removal are tracked separately.
   * state {cohorts: [{age_dd, dm}], ...tomsim state}; returns harvested and pruned dry matter.
   */
  tomgroStep: function (state, cl, prm) {
    const p = Object.assign({ mature_dd: 900, potential: 0.4, max_lai: 3.5, sla: 0.0266, leafShare: 0.6, rootShare: 0.15 }, prm || {});
    const r = crop.tomsimStep(state, cl, prm); const T = num(cl.t, 20); const dd = Math.max(0, T - 10);
    const prevFruit = num(state && state.fruit, 0);
    const cohorts = (state && state.cohorts ? state.cohorts : []).map(function (c) { return { age_dd: c.age_dd, dm: c.dm }; });
    if (Math.floor(r.state.trusses) > Math.floor(num(state && state.trusses, 0))) cohorts.push({ age_dd: 0, dm: 0 });
    const pot = cohorts.map(function () { return p.potential * Math.max(0, T - 8) / 15; }); const demand = sum(pot);
    const supply = Math.max(0, r.state.fruit - prevFruit); const fruitGrowth = Math.min(supply, demand); const ratio = demand > 0 ? fruitGrowth / demand : 0;
    const surplus = supply - fruitGrowth; // assimilate the fruits cannot use goes to the vegetative organs
    r.state.leaf += surplus * p.leafShare * (1 - p.rootShare); r.state.stem += surplus * (1 - p.leafShare) * (1 - p.rootShare); r.state.root += surplus * p.rootShare;
    let harvested = 0; const keep = [];
    cohorts.forEach(function (c, i) { c.dm += pot[i] * ratio; c.age_dd += dd; if (c.age_dd >= p.mature_dd) harvested += c.dm; else keep.push(c); });
    r.state.fruit = prevFruit + fruitGrowth - harvested; // = Σ cohorts when the initial pool was Σ cohorts
    let pruned = 0; const maxLeaf = p.max_lai / p.sla; if (isNum(maxLeaf) && r.state.leaf > maxLeaf) { pruned = r.state.leaf - maxLeaf; r.state.leaf = maxLeaf; }
    r.lai = r.state.leaf * p.sla; r.state.cohorts = keep; r.harvested_dm = harvested; r.pruned_leaf_dm = pruned; r.fruit_growth = fruitGrowth; r.supply_demand = round(ratio, 4);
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
  // kalman (Joseph form, as in the references) is defined with the UKF and particle filter below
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
    const N = E.length; if (N < 2) throw new Error('The ensemble needs at least 2 members'); const n = E[0].length;
    const mx = new Array(n).fill(0); E.forEach(function (x) { x.forEach(function (v, i) { mx[i] += v / N; }); });
    if (o.y !== undefined && o.y !== null) {
      const y = [].concat(o.y).map(Number); const HE = E.map(function (x) { return o.h(x); }); const m = y.length;
      const my = new Array(m).fill(0); HE.forEach(function (v) { v.forEach(function (a, i) { my[i] += a / N; }); });
      const Pxy = mat.zeros(n, m), Pyy = mat.zeros(m, m);
      for (let k = 0; k < N; k++) for (let i = 0; i < n; i++) for (let j = 0; j < m; j++) Pxy[i][j] += (E[k][i] - mx[i]) * (HE[k][j] - my[j]) / (N - 1);
      for (let k = 0; k < N; k++) for (let i = 0; i < m; i++) for (let j = 0; j < m; j++) Pyy[i][j] += (HE[k][i] - my[i]) * (HE[k][j] - my[j]) / (N - 1);
      const Si = mat.inv(mat.add(Pyy, R)); if (!Si) throw new Error('Innovation covariance is singular (collapsed ensemble with R = 0)'); const K = mat.mul(Pxy, Si);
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
    // A missing value may arrive as undefined, null or '' (JSON): all mean "not given", never 0.
    const has = function (k) { return o[k] !== undefined && o[k] !== null && o[k] !== ''; };
    const rhOk = function (k) { const v = Number(o[k]); if (!(v >= 0 && v <= 100)) throw new Error(k + ' must be within 0..100 %'); return v; };
    const hasMinMax = has('tmax') && has('tmin') && isNum(Number(o.tmax)) && isNum(Number(o.tmin));
    const T = hasMinMax ? (Number(o.tmax) + Number(o.tmin)) / 2 : req(o, 'T');
    const es = hasMinMax ? (climate.svp(Number(o.tmax)) + climate.svp(Number(o.tmin))) / 2 : climate.svp(T);
    let ea = has('ea') ? Number(o.ea) : null; if (ea !== null && !(ea >= 0)) throw new Error('ea must be a non-negative vapour pressure (kPa)');
    if (ea === null && (has('rh_max') || has('rh_min'))) {
      if (!(has('rh_max') && has('rh_min') && hasMinMax)) throw new Error('rh_max and rh_min need each other and tmax, tmin');
      ea = (climate.svp(Number(o.tmin)) * rhOk('rh_max') / 100 + climate.svp(Number(o.tmax)) * rhOk('rh_min') / 100) / 2;
    }
    if (ea === null && has('rh')) ea = es * rhOk('rh') / 100;
    if (ea === null) throw new Error('Give ea, rh, or rh_min and rh_max');
    const P = has('P') ? Number(o.P) : 101.3 * Math.pow((293 - 0.0065 * num(o.altitude, 0)) / 293, 5.26); if (!(P > 0)) throw new Error('P must be a positive pressure (kPa)');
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
    // Removing more solute (or water) than the tank holds is physically impossible: report it instead of a negative value.
    if (mass < -1e-9 || Vn < -1e-9) return { V: Vn < 0 ? null : Vn, C: null, mass: null, mass_before: V * C, infeasible: mass < 0 ? 'outflow and uptake exceed the dissolved mass' : 'outflow exceeds the tank volume' };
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
        if (!(dt > 0)) return st.u; // no time has passed (or a bad dt): hold the output rather than divide by zero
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
   * Model predictive control by bounded pattern search over the move sequence, in the references' form:
   * min Σ (y - r)' Q (y - r) + Δu' R Δu (+ u' Ru u + c' u when given), x_k+1 = f(x_k, u_k, d_k), y = g(x) (default
   * y = x), u in [uMin, uMax], |Δu| <= duMax, x in [xMin, xMax] (penalised). R weights the change in command (Rd is
   * accepted as an older alias). Q, R and Ru may be numbers, diagonal vectors or full matrices. Returns the first move (receding horizon) and the predicted trajectory;
   * feasible = false when the bounds on x cannot be met (fall back to local control).
   */
  mpc: function (o) {
    const H = num(o.H, 10); const nu = [].concat(o.u0 !== undefined ? o.u0 : 0).length;
    const uMin = [].concat(o.uMin !== undefined ? o.uMin : -Infinity), uMax = [].concat(o.uMax !== undefined ? o.uMax : Infinity);
    const duMax = [].concat(o.duMax !== undefined ? o.duMax : Infinity); const u0 = [].concat(o.u0 !== undefined ? o.u0 : 0).map(Number);
    const Q = [].concat(o.Q !== undefined ? o.Q : 1), Ru = [].concat(o.Ru !== undefined ? o.Ru : 0), Rd = [].concat(o.R !== undefined ? o.R : o.Rd !== undefined ? o.Rd : 0), c = [].concat(o.c !== undefined ? o.c : 0);
    // A weight given as a matrix (array of rows) is used as a full quadratic form e' W e; a number or vector as a diagonal.
    const quad = function (W, e) { if (Array.isArray(W[0])) { let q = 0; for (let i = 0; i < e.length; i++) for (let j = 0; j < e.length; j++) q += e[i] * Number(W[i][j]) * e[j]; return q; } let q = 0; e.forEach(function (v, i) { q += at(W, i) * v * v; }); return q; };
    const ref = function (k, i) { const r = o.r; return Array.isArray(r) ? (Array.isArray(r[0]) ? r[Math.min(k, r.length - 1)][i] : r[i]) : r; };
    const at = function (v, i) { return v[Math.min(i, v.length - 1)]; };
    function rollout(U) {
      let x = [].concat(o.x0).map(Number); let J = 0, viol = 0; const traj = [];
      for (let k = 0; k < H; k++) {
        const u = U[k]; x = [].concat(o.f(x, u.length === 1 ? u[0] : u, o.d ? o.d[k] : undefined)); traj.push(x.slice());
        const y = o.g ? [].concat(o.g(x)) : x; J += quad(Q, y.map(function (v, i) { return v - ref(k, i); }));
        x.forEach(function (v, i) { if (o.xMin !== undefined && v < at([].concat(o.xMin), i)) viol += at([].concat(o.xMin), i) - v; if (o.xMax !== undefined && v > at([].concat(o.xMax), i)) viol += v - at([].concat(o.xMax), i); });
        J += quad(Ru, u) + quad(Rd, u.map(function (v, i) { return v - (k ? U[k - 1][i] : u0[i]); })); u.forEach(function (v, i) { J += at(c, i) * v; });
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
   * Lighting schedule: the cheapest set of allowed hours that supplies the DLI deficit (mol/m2) with lamps of ppfd
   * (umol/m2/s) and kw, with at most max_hours lamp hours, every on-period at least min_on_h consecutive hours (the
   * day is circular), and the lamp load within the power cap. Exact: dynamic programming over (hour, hours used, run
   * length) for every rotation of the day, so the result is optimal, never above max_hours.
   */
  lightingSchedule: function (o) {
    const need = req(o, 'deficit_mol'), ppfd = req(o, 'lamp_ppfd'), kw = req(o, 'lamp_kw'); const tariff = arr(o.tariff, 'tariff');
    const allowed = o.allowed ? o.allowed.map(Boolean) : tariff.map(function () { return true; }); const n = tariff.length;
    if (!(ppfd > 0)) throw new Error('lamp_ppfd must be positive');
    const hours = Math.max(0, Math.ceil(need / (ppfd * 3600 / 1e6) - 1e-9)); const maxH = Math.min(n, num(o.max_hours, n)); const minOn = Math.max(1, num(o.min_on_h, 1));
    if (o.power_cap_kw !== undefined && o.power_cap_kw !== null && kw > Number(o.power_cap_kw)) return { feasible: false, reason: 'lamp load above the power cap', hours: [] };
    if (hours > maxH) return { feasible: false, reason: 'deficit needs ' + hours + ' h, more than max_hours', hours: [] };
    if (hours === 0) return { feasible: true, hours: [], supplied_mol: 0, energy_kwh: 0, cost: 0 };
    let best = null;
    for (let rot = 0; rot < n; rot++) {
      // state key u * (minOn + 1) + r: u lamp hours used, r = 0 off, 1..minOn-1 run too short to end, minOn run may end
      const W = minOn + 1; let cur = new Map(); cur.set(0, { c: 0, hs: [] });
      for (let i = 0; i < n; i++) {
        const h = (rot + i) % n; const nxt = new Map();
        const put = function (k, v) { const e = nxt.get(k); if (!e || v.c < e.c - 1e-12) nxt.set(k, v); };
        cur.forEach(function (v, k) { const u = Math.floor(k / W), r = k % W;
          if (r === 0 || r === minOn) put(u * W, v); // lamps off this hour (a run may end only after minOn hours)
          if (allowed[h] && u < maxH) put((u + 1) * W + Math.min(minOn, r + 1), { c: v.c + tariff[h], hs: v.hs.concat([h]) }); });
        cur = nxt;
      }
      cur.forEach(function (v, k) { const u = Math.floor(k / W), r = k % W; if (u >= hours && (r === 0 || r === minOn) && (!best || v.c < best.c - 1e-12 || (Math.abs(v.c - best.c) <= 1e-12 && v.hs.length < best.hs.length))) best = v; });
    }
    if (!best) return { feasible: false, reason: 'not enough allowed hours for runs of ' + minOn + ' h within max_hours', hours: [] };
    const hs = best.hs.slice().sort(function (a, b) { return a - b; });
    const r = control.energyCost(hs.map(function () { return kw; }), 1, hs.map(function (t) { return tariff[t]; }));
    return { feasible: true, hours: hs, supplied_mol: hs.length * ppfd * 3600 / 1e6, energy_kwh: r.energy_kwh, cost: r.cost };
  }
};

// ================================================================ forecasting and error metrics (IIMS 07, Eagle 2)
const forecast = {
  /** Trailing moving average of the last n observations: next = (1/n) Σ d_t-i. [100,120,110], n 3 -> 110. */
  movingAverage: function (d, n) { if (d.length < n || n < 1) return null; return mean(d.slice(-n)); },
  /** Simple exponential smoothing: F_t+1 = a d_t + (1 - a) F_t, F_1 = d_1. Returns the next forecast and the fitted path. */
  ses: function (d, a) { if (!(a > 0 && a <= 1)) throw new Error('alpha must be in (0, 1]'); if (!d.length) return null; let F = d[0]; const fit = [F]; for (let t = 0; t < d.length; t++) { F = a * d[t] + (1 - a) * F; fit.push(F); } return { next: F, fitted: fit.slice(0, d.length) }; },
  /** Holt linear trend (ETS A,A,N). */
  holt: function (d, a, b, h) {
    if (d.length < 2) return null; let L = d[0], T = d[1] - d[0];
    for (let t = 1; t < d.length; t++) { const Lp = L; L = a * d[t] + (1 - a) * (L + T); T = b * (L - Lp) + (1 - b) * T; }
    const out = []; for (let k = 1; k <= (h || 1); k++) out.push(L + k * T); return { level: L, trend: T, forecast: out };
  },
  /** Holt-Winters additive seasonality (ETS A,A,A), season length m. */
  holtWinters: function (d, m, a, b, g, h) {
    if (d.length < 2 * m) return null;
    // Start-up (one common convention; the references give none): level = mean of season 1, trend = (mean of season 2 -
    // mean of season 1) / m, seasonal indices = season 1 minus that level. Smoothing then runs from period m + 1.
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
  mae: function (y, f) { sameLen(y, f); return y.length ? sum(y.map(function (v, i) { return Math.abs(v - f[i]); })) / y.length : null; },
  rmse: function (y, f) { sameLen(y, f); return y.length ? Math.sqrt(sum(y.map(function (v, i) { return (v - f[i]) * (v - f[i]); })) / y.length) : null; },
  /** MAPE % over observations with a nonzero actual. */
  mape: function (y, f) { sameLen(y, f); const k = y.map(function (v, i) { return [v, f[i]]; }).filter(function (x) { return x[0] !== 0; }); return k.length ? 100 * sum(k.map(function (x) { return Math.abs((x[0] - x[1]) / x[0]); })) / k.length : null; },
  /** WAPE % = Σ|y - f| / Σ|y| x 100; null when Σ|y| = 0. */
  wape: function (y, f) { sameLen(y, f); const den = sum(y.map(Math.abs)); return den ? 100 * sum(y.map(function (v, i) { return Math.abs(v - f[i]); })) / den : null; },
  /** Bias = mean(y - f); positive = under-forecasting. */
  bias: function (y, f) { sameLen(y, f); return y.length ? sum(y.map(function (v, i) { return v - f[i]; })) / y.length : null; },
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
    if (o.z === undefined) { const sl = req(o, 'service_level'); if (!(sl > 0 && sl < 1)) throw new Error('service_level must be between 0 and 1 (exclusive)'); }
    const z = o.z !== undefined ? Number(o.z) : normInv(req(o, 'service_level')); const sd = req(o, 'sigma'), L = req(o, 'L');
    if (L < 0) throw new Error('L must be >= 0'); if (sd < 0) throw new Error('sigma must be >= 0'); if (o.sigma_L !== undefined && Number(o.sigma_L) < 0) throw new Error('sigma_L must be >= 0');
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
    const yl = num(o.yield, 1); if (!(yl > 0 && yl <= 1)) throw new Error('yield must be in (0, 1]');
    const GR = arr(o.gross, 'gross').map(function (g) { return g / yl; }); const T = GR.length;
    const SR = o.scheduled ? arr(o.scheduled) : new Array(T).fill(0); const SS = num(o.safety_stock, 0), LT = num(o.lead_time, 0);
    const lot = o.lot || 'L4L'; let pb = num(o.on_hand, 0) - num(o.backorders, 0);
    const rows = []; const releases = new Array(T).fill(0); const late = [];
    for (let t = 0; t < T; t++) {
      const net = Math.max(0, GR[t] + SS - pb - num(SR[t], 0)); let por = 0;
      if (net > 0) {
        if (lot === 'FOQ') { const q = req(o, 'lot_qty'); por = Math.ceil(net / q) * q; }
        else if (lot === 'POQ') { // cover every period of the window: the largest cumulative shortfall over its prefixes
          const p = num(o.periods, 2); let cum = 0; por = net; for (let k = t; k < Math.min(T, t + p); k++) { cum += GR[k] - num(SR[k], 0); por = Math.max(por, cum + SS - pb); } }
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
      (kids[id] || []).forEach(function (b) { const c = String(b.child); r.rows.forEach(function (row, t) { if (row.planned_release > 0) { gross[c][t] += row.planned_release * Number(b.qty); (pegging[c] = pegging[c] || []).push({ parent: id, period: t + 1, qty: row.planned_release * Number(b.qty) }); } });
        // releases already past due still need their components: they are required now, in period 1
        r.past_due_releases.forEach(function (pd) { if (T > 0) { gross[c][0] += pd.qty * Number(b.qty); (pegging[c] = pegging[c] || []).push({ parent: id, period: 1, past_due: true, qty: pd.qty * Number(b.qty) }); } }); });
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
    const cu = req(o, 'cu'), co = req(o, 'co'); const cf = div(cu, cu + co);
    if (cf === null) return { critical_fractile: null, z: null, q: null };
    if (o.demands) { // smallest observed demand whose empirical CDF reaches the critical fractile
      const ds = o.demands.map(Number).sort(function (a, b) { return a - b; }); if (!ds.length) return { critical_fractile: cf, q: null };
      return { critical_fractile: cf, q: ds[Math.min(ds.length - 1, Math.max(0, Math.ceil(cf * ds.length - 1e-9) - 1))] }; }
    const z = normInv(cf); // null at cf 0 or 1: the normal quantile is unbounded, so there is no finite Q*
    return { critical_fractile: cf, z: z, q: z === null ? null : req(o, 'mu') + z * req(o, 'sigma') };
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
function minCostFlow(n, edges, s, t, maxFlow, stopWhenNonNegative) {
  const g = Array.from({ length: n }, function () { return []; }); const E = [];
  edges.forEach(function (e, i) { const a = { to: e.to, cap: e.cap, cost: e.cost, flow: 0, id: i }; const b = { to: e.from, cap: 0, cost: -e.cost, flow: 0, id: -1 }; a.rev = b; b.rev = a; g[e.from].push(a); g[e.to].push(b); E.push(a); });
  let flow = 0, cost = 0; const lim = maxFlow === undefined ? Infinity : maxFlow;
  while (flow < lim) {
    const dist = new Array(n).fill(Infinity), pe = new Array(n).fill(null); dist[s] = 0;
    for (let it = 0; it < n; it++) { let ch = false; for (let u = 0; u < n; u++) { if (dist[u] === Infinity) continue; g[u].forEach(function (a) { if (a.cap - a.flow > 1e-12 && dist[u] + a.cost < dist[a.to] - 1e-12) { dist[a.to] = dist[u] + a.cost; pe[a.to] = a; ch = true; } }); } if (!ch) break; }
    if (dist[t] === Infinity) break;
    if (stopWhenNonNegative && dist[t] >= -1e-12) break; // path costs never decrease, so this is the min-cost flow of any size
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
    const a = arr(o.supply, 'supply'), b = arr(o.demand, 'demand'), c = o.cost; const m = a.length, n = b.length; const pen = num(o.shortage_penalty, (function () { let mx = 0; (c || []).forEach(function (r) { (r || []).forEach(function (v) { if (v !== null && v !== undefined) mx = Math.max(mx, Math.abs(Number(v))); }); }); return Math.max(1e6, 10 * mx + 1); })()); // default always dearer than any real route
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
   * min Σ (cp p_t + ch I_t + cb B_t), I_t - B_t = I_t-1 - B_t-1 + p_t - d_t, p_t <= C_t / a. Every balance equation
   * holds: initial stock I0 is always carried (never silently dropped), a shortfall is carried forward as backlog, and
   * only the backlog still open at the horizon end B_T is lost, at lost_penalty per unit (plus its backlog cost).
   */
  aggregatePlan: function (o) {
    const d = arr(o.demand, 'demand'); const T = d.length; const capU = d.map(function (_, t) { const C = Array.isArray(o.capacity_hours) ? Number(o.capacity_hours[t]) : num(o.capacity_hours, Infinity); return C / num(o.hours_per_unit, 1); });
    const cp = num(o.prod_cost, 0), ch = num(o.hold_cost, 0), cb = num(o.backlog_cost, 0), pen = num(o.lost_penalty, 1e6), I0 = num(o.I0, 0);
    const S = 0, sink = T + 1, LOST = T + 2; const edges = []; const add = function (e) { return edges.push(e) - 1; };
    // Large rewards make the min-cost flow (of any size) serve all demand and carry all of I0; every real route is
    // cheaper than either reward, so the real costs are then minimised exactly.
    const BIG = 10 * (pen + cp + (ch + cb) * (T + 1) + 1);
    const prod = d.map(function (_, t) { return add({ from: S, to: 1 + t, cap: capU[t], cost: cp }); });
    const init = add({ from: S, to: 1, cap: I0, cost: -BIG });
    const hold = [], back = []; for (let t = 0; t < T - 1; t++) { hold.push(add({ from: 1 + t, to: 2 + t, cap: Infinity, cost: ch })); back.push(add({ from: 2 + t, to: 1 + t, cap: Infinity, cost: cb })); }
    for (let t = 0; t < T; t++) add({ from: 1 + t, to: sink, cap: d[t], cost: -BIG });
    const endInv = add({ from: T, to: sink, cap: Infinity, cost: ch }); // ending stock I_T
    add({ from: S, to: LOST, cap: sum(d), cost: 0 }); const lostArc = add({ from: LOST, to: T, cap: Infinity, cost: pen + cb }); // B_T, lost
    const r = minCostFlow(T + 3, edges, S, sink, Infinity, true); const f = r.edgeFlows;
    const p = prod.map(function (i) { return f[i]; }); const I = hold.map(function (i) { return f[i]; }).concat([f[endInv]]); const B = back.map(function (i) { return f[i]; }).concat([f[lostArc]]);
    const lost = new Array(T).fill(0); lost[T - 1] = f[lostArc];
    return { production: p, inventory: I, backlog: B, lost: lost, initial_used: f[init], cost: sum(p) * cp + sum(I) * ch + sum(B) * cb + sum(lost) * pen };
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
  npv: function (r, cfs) { if (!(r > -1)) return null; return sum(cfs.map(function (c, t) { return Number(c) / Math.pow(1 + r, t); })); },
  /** IRR by bisection on [-0.99, 10]; null when NPV does not change sign. */
  irr: function (cfs) { let lo = -0.99, hi = 10; let flo = finance.npv(lo, cfs), fhi = finance.npv(hi, cfs); if (flo * fhi > 0) return null; for (let i = 0; i < 200; i++) { const m = (lo + hi) / 2; const fm = finance.npv(m, cfs); if (flo * fm <= 0) { hi = m; fhi = fm; } else { lo = m; flo = fm; } } return (lo + hi) / 2; },
  /** ROI % = (gain - cost) / cost x 100. */
  roi: function (gain, cost) { const r = div(gain - cost, cost); return r === null ? null : 100 * r; },
  payback: function (cfs) { // 0 when the cumulative flow is never negative and turns positive; null when it never recovers (or never moves)
    let c = 0, wasNeg = false; for (let t = 0; t < cfs.length; t++) { const prev = c; c += Number(cfs[t]); if (prev < 0 && c >= 0) return t - 1 + (-prev) / Number(cfs[t]); if (c < 0) wasNeg = true; else if (!wasNeg && c > 0) return 0; } return null; },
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
   * Job shop (Eagle 7): jobs [{id, due, weight (priority v), release, ops: [{machines: [..] | machine, p}]}], machine
   * calendars as blocked intervals {machine: [[s, e], ...]}, sequence-dependent changeover times
   * setup {machine: [[from job][to job]]} (job indices; setup_initial {machine: [per job]} before a machine's first job)
   * and their cost setup_cost (same shape, default = the setup time). Objective as in the reference:
   * min w1 Cmax + w2 Σ v_j T_j + w3 SetupCost (+ optional w_completion Σ C_j). A changeover occupies the machine just
   * before the operation and must also avoid calendar blocks. Giffler-Thompson construction with randomised restarts,
   * then simulated annealing on the operation sequence (semi-active decoding). Heuristic, not CP-SAT: the schedule is
   * feasible and independently validated, but carries no optimality proof.
   */
  jobShop: function (o) {
    const jobs = o.jobs; const w = Object.assign({ makespan: 1, tardiness: 1, setup: 1, completion: 0 }, o.weights || {}); const r = rng(o.seed || 7);
    const blocked = o.blocked || {}; const restarts = num(o.restarts, 50); const rule = o.rule || 'EDD';
    const su = scheduling.setupTime(o), sc = scheduling.setupCost(o);
    const blocks = {}; Object.keys(blocked).forEach(function (m) { blocks[m] = blocked[m].slice().sort(function (a, b) { return a[0] - b[0]; }); });
    function place(m, free, ready, st, p) { let s0 = Math.max(free, ready - st); let moved = true; while (moved) { moved = false; (blocks[m] || []).forEach(function (b) { if (s0 < b[1] && s0 + st + p > b[0]) { s0 = b[1]; moved = true; } }); } return s0 + st; }
    function cand(ji, next, ready, mFree, mLast) { const op = jobs[ji].ops[next[ji]]; return (op.machines || [op.machine]).map(function (m) { const prev = mLast[m] === undefined ? null : mLast[m]; const st = su(m, prev, ji); const s = place(m, mFree[m] || 0, ready[ji], st, op.p); return { ji: ji, m: m, s: s, e: s + op.p, st: st, cost: sc(m, prev, ji), op: op }; }); }
    function commit(c, S) { S.ops.push({ job: jobs[c.ji].id, op: S.next[c.ji], machine: c.m, start: c.s, end: c.e, setup: c.st, setup_start: c.s - c.st, setup_cost: c.cost }); S.mFree[c.m] = c.e; S.mLast[c.m] = c.ji; S.ready[c.ji] = c.e; S.next[c.ji]++; }
    function fresh() { return { next: jobs.map(function () { return 0; }), ready: jobs.map(function (j) { return num(j.release, 0); }), mFree: {}, mLast: {}, ops: [] }; }
    function score(ops) {
      const comp = jobs.map(function (j) { return Math.max.apply(null, ops.filter(function (x) { return x.job === j.id; }).map(function (x) { return x.end; })); });
      const tard = jobs.map(function (j, i) { return Math.max(0, comp[i] - (j.due === undefined ? Infinity : j.due)); }); const mk = Math.max.apply(null, comp); const setupCost = sum(ops.map(function (x) { return x.setup_cost; }));
      return { ops: ops, makespan: mk, completion: comp, tardiness: tard, setup_cost: setupCost, objective: w.makespan * mk + w.tardiness * sum(tard.map(function (t, i) { return t * (jobs[i].weight || 1); })) + w.setup * setupCost + w.completion * sum(comp) };
    }
    function build(noise) {
      const S = fresh(); let remaining = sum(jobs.map(function (j) { return j.ops.length; }));
      while (remaining--) {
        let cs = []; jobs.forEach(function (j, ji) { if (S.next[ji] < j.ops.length) cs = cs.concat(cand(ji, S.next, S.ready, S.mFree, S.mLast)); });
        const eMin = Math.min.apply(null, cs.map(function (c) { return c.e; })); const mStar = cs.filter(function (c) { return c.e === eMin; })[0].m;
        const conflict = cs.filter(function (c) { return c.m === mStar && c.s < eMin; });
        const pr = function (c) { const j = jobs[c.ji]; const rem = sum(j.ops.slice(S.next[c.ji]).map(function (x) { return x.p; })); const base = rule === 'SPT' ? c.op.p : rule === 'CR' ? (j.due - c.s) / rem : rule === 'FIFO' ? S.ready[c.ji] : j.due; return base + noise * r() * (Math.abs(base) + 1); };
        conflict.sort(function (a, b) { return pr(a) - pr(b); }); commit(conflict[0], S);
      }
      return score(S.ops);
    }
    function decode(seq) { const S = fresh(); seq.forEach(function (ji) { const cs = cand(ji, S.next, S.ready, S.mFree, S.mLast); cs.sort(function (a, b) { return a.e - b.e; }); commit(cs[0], S); }); return score(S.ops); }
    let best = build(0); for (let k = 0; k < restarts; k++) { const s = build(0.3); if (s.objective < best.objective) best = s; }
    const idOf = {}; jobs.forEach(function (j, i) { idOf[j.id] = i; });
    let cur = best.ops.slice().sort(function (a, b) { return a.start - b.start || a.op - b.op; }).map(function (x) { return idOf[x.job]; });
    const fromSeq = decode(cur); if (fromSeq.objective < best.objective) best = fromSeq; let curObj = fromSeq.objective;
    const nOps = sum(jobs.map(function (j) { return j.ops.length; })); const iters = num(o.sa_iters, Math.min(20000, Math.floor(2e6 / Math.max(1, nOps)))); const T0 = Math.max(1e-9, 0.02 * best.objective), T1 = T0 * 1e-3;
    for (let k = 0; k < iters && cur.length > 1; k++) {
      const T = T0 * Math.pow(T1 / T0, k / iters); const i = Math.floor(r() * cur.length), j = Math.floor(r() * cur.length); if (cur[i] === cur[j]) continue;
      const nb = cur.slice(); if (r() < 0.5) { nb[i] = cur[j]; nb[j] = cur[i]; } else { const v = nb.splice(i, 1)[0]; nb.splice(j, 0, v); }
      const s = decode(nb); const dlt = s.objective - curObj;
      if (dlt <= 0 || r() < Math.exp(-dlt / T)) { cur = nb; curObj = s.objective; if (s.objective < best.objective - 1e-12) best = s; }
    }
    best.conflicts = scheduling.validate(best.ops, jobs, blocked, o); best.method = 'Giffler-Thompson (' + rule + ', ' + restarts + ' randomised restarts) + simulated annealing (' + iters + ' moves)';
    return best;
  },
  /** Changeover time on machine m from job index prev (null: first on the machine) to job index j. */
  setupTime: function (o) { const setup = o.setup || {}, s0 = o.setup_initial || {}; return function (m, prev, j) { if (prev === null || prev === undefined) return s0[m] ? num(s0[m][j], 0) : 0; return setup[m] && setup[m][prev] ? num(setup[m][prev][j], 0) : 0; }; },
  setupCost: function (o) { if (!o.setup_cost) return scheduling.setupTime(o); return scheduling.setupTime({ setup: o.setup_cost, setup_initial: o.setup_cost_initial }); },
  /**
   * Independent check of a schedule: machine overlaps including the changeover required between consecutive jobs,
   * precedence inside a job, durations, and blocked calendar intervals (for the changeover and the operation).
   */
  validate: function (ops, jobs, blocked, o) {
    const issues = []; const byM = {}; ops.forEach(function (x) { (byM[x.machine] = byM[x.machine] || []).push(x); });
    const idOf = {}; (jobs || []).forEach(function (j, i) { idOf[j.id] = i; }); const su = scheduling.setupTime(o || {});
    Object.keys(byM).forEach(function (m) { const l = byM[m].slice().sort(function (a, b) { return a.start - b.start; });
      l.forEach(function (x, i) { const need = su(m, i ? idOf[l[i - 1].job] : null, idOf[x.job]); const prevEnd = i ? l[i - 1].end : -Infinity;
        if (x.start - need < prevEnd - 1e-9) issues.push((need ? 'changeover/overlap' : 'overlap') + ' on ' + m + ': ' + (i ? l[i - 1].job + '/' : '') + x.job); });
      (blocked && blocked[m] || []).forEach(function (b) { l.forEach(function (x) { const s0 = x.start - (x.setup || 0); if (s0 < b[1] && x.end > b[0]) issues.push('calendar block on ' + m + ' used by ' + x.job); }); }); });
    (jobs || []).forEach(function (j) { const l = ops.filter(function (x) { return x.job === j.id; }).sort(function (a, b) { return a.op - b.op; });
      if (l.length !== j.ops.length) issues.push('missing operations in ' + j.id);
      for (let i = 0; i < l.length; i++) { if (i && l[i].start < l[i - 1].end - 1e-9) issues.push('precedence broken in ' + j.id); if (Math.abs(l[i].end - l[i].start - j.ops[l[i].op].p) > 1e-9) issues.push('wrong duration in ' + j.id); if (l[i].start < num(j.release, 0) - 1e-9) issues.push('starts before release: ' + j.id); } });
    return issues;
  }
};

// ================================================================ Eagle 8: quality and traceability
const quality = {
  mean: mean,
  /** Sample standard deviation s = sqrt(Σ (x - x̄)^2 / (n - 1)). */
  stdev: function (x) { if (x.length < 2) return null; const m = mean(x); return Math.sqrt(sum(x.map(function (v) { return (v - m) * (v - m); })) / (x.length - 1)); },
  /** X̄ chart limits: UCL/LCL = mu ± 3 sigma / sqrt(n). */
  xbarLimits: function (mu, sigma, n) { if (!(n > 0) || !(sigma >= 0)) return null; const h = 3 * sigma / Math.sqrt(n); return { cl: mu, ucl: mu + h, lcl: mu - h }; },
  /** p-chart limits: p̄ ± 3 sqrt(p̄ (1 - p̄) / n), clipped to [0, 1]. */
  pChart: function (pbar, n) { if (!(n > 0) || !(pbar >= 0 && pbar <= 1)) return null; const h = 3 * Math.sqrt(pbar * (1 - pbar) / n); return { cl: pbar, ucl: Math.min(1, pbar + h), lcl: Math.max(0, pbar - h) }; },
  /** Points outside the limits and runs of 8 on one side of the centre line (Western Electric rule 4). */
  spcSignals: function (x, lim) { const out = []; let run = 0, side = 0; x.forEach(function (v, i) { if (v > lim.ucl || v < lim.lcl) out.push({ i: i, rule: 'beyond_3_sigma' }); const s = v > lim.cl ? 1 : v < lim.cl ? -1 : 0; run = s && s === side ? run + 1 : 1; side = s; if (run === 8) out.push({ i: i, rule: 'run_of_8' }); }); return out; },
  /** Cp = (USL - LSL) / 6 sigma. */
  cp: function (usl, lsl, sigma) { return sigma > 0 ? (usl - lsl) / (6 * sigma) : null; },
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
  weibullR: function (t, beta, eta) { if (!(beta > 0) || !(eta > 0)) return null; return Math.exp(-Math.pow(Math.max(0, t) / eta, beta)); },
  /** Weibull hazard h(t) = (beta/eta) (t/eta)^(beta-1). */
  weibullHazard: function (t, beta, eta) { if (!(beta > 0) || !(eta > 0)) return null; return beta / eta * Math.pow(Math.max(t, 1e-12) / eta, beta - 1); },
  /** Probability of failure in (t, t + H] given survival to t. */
  conditionalFailure: function (t, H, beta, eta) {
    // In log space: 1 - exp(-[((t+H)/eta)^beta - (t/eta)^beta]), so a survivor far into the tail still gets a finite answer.
    if (!(beta > 0) || !(eta > 0) || !(H >= 0)) return null; const tt = Math.max(0, t);
    return 1 - Math.exp(-(Math.pow((tt + H) / eta, beta) - Math.pow(tt / eta, beta)));
  },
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
  ema: function (x, a) { if (!(a > 0 && a <= 1)) throw new Error('alpha must be in (0, 1]'); const y = []; x.forEach(function (v, i) { y.push(i ? a * v + (1 - a) * y[i - 1] : v); }); return { smoothed: y, residual: x.map(function (v, i) { return v - y[i]; }) }; },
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
  msd: function (o) { const m = req(o, 'm'); if (!(m > 0)) return null; const b = num(o.b, 0), k = num(o.k, 0), F = num(o.F, 0), dt = req(o, 'dt'); const a = (F - b * o.v - k * o.x) / m; const v = o.v + a * dt; return { a: a, v: v, x: o.x + v * dt }; },
  /** Rotation J ω' = τ - b ω - τ_load. */
  rotation: function (o) { const J = req(o, 'J'); const dw = (num(o.tau, 0) - num(o.b, 0) * o.omega - num(o.tau_load, 0)) / J; return { domega: dw, omega: o.omega + dw * req(o, 'dt') }; },
  /** Lumped thermal C dT/dt = P - (T - Tamb) / R. */
  lumpedThermal: function (o) { if (!(req(o, 'R') > 0) || !(req(o, 'C') > 0)) return null; const dT = (num(o.P, 0) - (o.T - o.Tamb) / req(o, 'R')) / req(o, 'C'); return { dTdt: dT, T: o.T + dT * num(o.dt, 0), steady_T: o.Tamb + num(o.P, 0) * o.R, tau_s: o.R * o.C }; },
  /** Tank level A dh/dt = q_in - q_out (m, m2, m3/s), not below 0. */
  tankLevel: function (o) { if (!(req(o, 'A') > 0)) return null; const dh = (num(o.qin, 0) - num(o.qout, 0)) / req(o, 'A'); return { dhdt: dh, h: Math.max(0, o.h + dh * num(o.dt, 0)) }; },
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
    if (!Array.isArray(X) || X.length < 2) throw new Error('The isolation forest needs at least 2 rows');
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
  /**
   * Logistic regression P(y=1|x) = 1 / (1 + exp(-(b + w'x))) and L2-regularised fit (Newton/IRLS, lib/ml.js, standardised
   * features): min (1/n) Σ log-loss + λ ||w||² (intercept not penalised). lib/ml.js minimises Σ log-loss + (l2/2) ||w||²,
   * so l2 = 2 n λ is passed. Default λ = 1/(2n), the old fixed l2 = 1.
   */
  logistic: function (b, w, x) { return ml.sigmoid(b + sum(w.map(function (wi, i) { return wi * x[i]; }))); },
  logisticFit: function (X, y, lambda) { if (!X.length) throw new Error('X is empty'); return ml.logisticFit(X, y, lambda === undefined ? 1 : 2 * X.length * Number(lambda)); },
  /**
   * Ridge regression θ = argmin (1/n) Σ (y - θ'x)² + λ ||θ||² (standardised features, intercept not penalised). lib/ml.js
   * minimises Σ (y - θ'x)² + α ||θ||², so α = n λ is passed. Default λ = 1/n, the old fixed α = 1.
   */
  ridgeFit: function (X, y, lambda) { if (!X.length) throw new Error('X is empty'); return ml.ridgeFit(X, y, lambda === undefined ? 1 : X.length * Number(lambda)); }
};

// ================================================================ IIMS A05: alarm state machine
/**
 * normal -> pending (condition true, waiting onDelay s) -> active -> acknowledged -> cleared -> normal.
 * Clearing needs the clear condition (outside the hysteresis band) to hold offDelay s. A condition that disappears
 * while pending goes straight back to normal (debounce: no alarm for a short spike).
 * requireAck (the reference's strict order): an active alarm whose condition has cleared stays active, flagged
 * returned_to_normal, until it is acknowledged; it is then cleared. Without requireAck (the engine's choice) an
 * unacknowledged alarm clears when its condition clears, and the alarm record keeps that it was never acknowledged.
 */
function alarmStep(prev, input, opts) {
  const o = Object.assign({ onDelay: 0, offDelay: 0, requireAck: false }, opts || {}); const s = Object.assign({ state: 'normal', since: null, clearSince: null }, prev || {}); const now = input.now;
  if (input.ack && s.state === 'active') {
    if (o.requireAck && s.returned_to_normal) return { state: 'cleared', since: now, clearSince: null, cleared: true, acknowledged: true };
    return Object.assign({}, s, { state: 'acknowledged' });
  }
  if (o.requireAck && s.state === 'active' && s.returned_to_normal) { // waiting for acknowledgement; a new hit re-arms it
    if (input.hit) return Object.assign({}, s, { returned_to_normal: false, clearSince: null });
    return s;
  }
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
  if (input.clear) { const cs = s.clearSince === null || s.clearSince === undefined ? now : s.clearSince;
    if (now - cs >= o.offDelay * 1000) { if (o.requireAck && s.state === 'active') return Object.assign({}, s, { returned_to_normal: true, clearSince: null }); return { state: 'cleared', since: now, clearSince: null, cleared: true }; }
    return Object.assign({}, s, { clearSince: cs }); }
  return Object.assign({}, s, { clearSince: null });
}

// ================================================================ remaining formulas of both references
/** Nelder-Mead minimiser (SARIMA conditional sum of squares, system identification). Non-finite values count as +Inf. */
function nelderMead(f0, x0, o) {
  o = o || {}; const n = x0.length; const maxIt = num(o.iters, 400 * n + 200); const tol = num(o.tol, 1e-12); const st = num(o.step, 0.1);
  const f = function (x) { const v = f0(x); return isFinite(v) ? v : Infinity; };
  const comb = function (a, b, t) { return a.map(function (v, i) { return v + t * (b[i] - v); }); };
  let best = { x: x0.slice(), f: f(x0) }; let it = 0;
  for (let restart = 0; restart < num(o.restarts, 3); restart++) {
    const s0 = best.x; let P = [s0.slice()]; for (let i = 0; i < n; i++) { const x = s0.slice(); x[i] += Math.abs(x[i]) > 1e-8 ? st * Math.abs(x[i]) : st; P.push(x); }
    let F = P.map(f);
    for (let k = 0; k < maxIt; k++, it++) {
      const ord = F.map(function (_, i) { return i; }).sort(function (a, b) { return F[a] - F[b]; }); P = ord.map(function (i) { return P[i]; }); F = ord.map(function (i) { return F[i]; });
      if (Math.abs(F[n] - F[0]) <= tol * (Math.abs(F[0]) + tol)) break;
      const c = new Array(n).fill(0); for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) c[j] += P[i][j] / n;
      const xr = comb(c, P[n], -1), fr = f(xr);
      if (fr < F[0]) { const xe = comb(c, P[n], -2), fe = f(xe); if (fe < fr) { P[n] = xe; F[n] = fe; } else { P[n] = xr; F[n] = fr; } }
      else if (fr < F[n - 1]) { P[n] = xr; F[n] = fr; }
      else {
        const xc = fr < F[n] ? comb(c, P[n], -0.5) : comb(c, P[n], 0.5), fc = f(xc);
        if (fc < Math.min(fr, F[n])) { P[n] = xc; F[n] = fc; } else { for (let i = 1; i <= n; i++) { P[i] = comb(P[0], P[i], 0.5); F[i] = f(P[i]); } }
      }
    }
    let b = 0; for (let i = 1; i <= n; i++) if (F[i] < F[b]) b = i;
    const improved = F[b] < best.f - 1e-15 * (Math.abs(best.f) + 1); if (F[b] <= best.f) best = { x: P[b], f: F[b] }; if (!improved && restart > 0) break;
  }
  return { x: best.x, f: best.f, iterations: it };
}
/** Cholesky factor L (A = L L'); null when A is not positive definite. */
function chol(A) {
  const n = A.length; const L = mat.zeros(n, n);
  for (let i = 0; i < n; i++) for (let j = 0; j <= i; j++) {
    let s = A[i][j]; for (let k = 0; k < j; k++) s -= L[i][k] * L[j][k];
    if (i === j) { if (!(s > 1e-14)) return null; L[i][i] = Math.sqrt(s); } else L[i][j] = s / L[j][j];
  }
  return L;
}
function polyMul(a, b) { const r = new Array(a.length + b.length - 1).fill(0); a.forEach(function (x, i) { b.forEach(function (y, j) { r[i + j] += x * y; }); }); return r; }
function linModel(o) {
  return { f: function (x, u) { let v = mat.mul(asMat(o.A), mat.col(x)); if (o.B && u !== undefined && u !== null) v = mat.add(v, mat.mul(asMat(o.B, true).length === x.length ? asMat(o.B, true) : o.B, mat.col([].concat(u)))); return mat.flat(v); },
    h: function (x) { return mat.flat(mat.mul(asMat(o.C), mat.col(x))); } };
}

/* ---- estimation: Joseph-form Kalman (reference form), UKF, particle filter ---- */
Object.assign(estimation, {
  /**
   * Linear Kalman filter step in the references' form: x- = A x + B u, P- = A P A' + Q; K = P- C' (C P- C' + R)^-1;
   * x = x- + K (y - C x-); P = (I - K C) P- (I - K C)' + K R K' (Joseph form: stays symmetric positive semidefinite).
   */
  kalman: function (o) {
    const x = o.x.map(Number); const n = x.length;
    const A = o.A || mat.eye(n), C = asMat(o.C || o.H), P = o.P, Q = asMat(o.Q), R = asMat(o.R);
    let xp = mat.mul(A, mat.col(x)); if (o.B && o.u !== undefined && o.u !== null) xp = mat.add(xp, mat.mul(asMat(o.B, true).length === n ? asMat(o.B, true) : o.B, mat.col([].concat(o.u))));
    const Pp = mat.add(mat.mul(mat.mul(A, P), mat.T(A)), Q);
    if (o.y === undefined || o.y === null) return { x: mat.flat(xp), P: Pp, predicted_only: true };
    const S = mat.add(mat.mul(mat.mul(C, Pp), mat.T(C)), R); const Si = mat.inv(S); if (!Si) throw new Error('Innovation covariance is singular');
    const K = mat.mul(mat.mul(Pp, mat.T(C)), Si);
    const innov = mat.sub(mat.col([].concat(o.y).map(Number)), mat.mul(C, xp));
    const xn = mat.add(xp, mat.mul(K, innov)); const IKC = mat.sub(mat.eye(n), mat.mul(K, C));
    const Pn = mat.add(mat.mul(mat.mul(IKC, Pp), mat.T(IKC)), mat.mul(mat.mul(K, R), mat.T(K)));
    return { x: mat.flat(xn), P: Pn, K: K, innovation: mat.flat(innov) };
  },
  /**
   * Unscented Kalman filter step (scaled sigma points, alpha, beta, kappa; defaults 1, 2, 0): x' = f(x, u) + w,
   * y = h(x) + v. Exact Kalman filter on linear models; second-order accurate on nonlinear ones.
   */
  ukf: function (o) {
    const x = o.x.map(Number); const n = x.length; const a = num(o.alpha, 1), b = num(o.beta, 2), k = num(o.kappa, 0);
    const lam = a * a * (n + k) - n; if (!(n + lam > 0)) throw new Error('alpha and kappa give n + lambda <= 0');
    const Wm = [lam / (n + lam)], Wc = [lam / (n + lam) + 1 - a * a + b]; for (let i = 0; i < 2 * n; i++) { Wm.push(1 / (2 * (n + lam))); Wc.push(1 / (2 * (n + lam))); }
    const sigma = function (m, P) { const L = chol(mat.scale(P, n + lam)); if (!L) throw new Error('Covariance is not positive definite'); const pts = [m.slice()];
      for (let i = 0; i < n; i++) pts.push(m.map(function (v, r) { return v + L[r][i]; })); for (let i = 0; i < n; i++) pts.push(m.map(function (v, r) { return v - L[r][i]; })); return pts; };
    const wmean = function (Y) { const mu = new Array(Y[0].length).fill(0); Y.forEach(function (y, i) { y.forEach(function (v, j) { mu[j] += Wm[i] * v; }); }); return mu; };
    const wcov = function (Y, mY, Z, mZ) { const C = mat.zeros(mY.length, mZ.length); Y.forEach(function (y, i) { for (let r = 0; r < mY.length; r++) for (let c = 0; c < mZ.length; c++) C[r][c] += Wc[i] * (y[r] - mY[r]) * (Z[i][c] - mZ[c]); }); return C; };
    const X1 = sigma(x, o.P).map(function (s) { return [].concat(o.f(s, o.u)).map(Number); }); const xp = wmean(X1); const Pp = mat.add(wcov(X1, xp, X1, xp), asMat(o.Q));
    if (o.y === undefined || o.y === null) return { x: xp, P: Pp, predicted_only: true };
    const X2 = sigma(xp, Pp); const Y = X2.map(function (s) { return [].concat(o.h(s)).map(Number); }); const yp = wmean(Y);
    const S = mat.add(wcov(Y, yp, Y, yp), asMat(o.R)); const Si = mat.inv(S); if (!Si) throw new Error('Innovation covariance is singular');
    const K = mat.mul(wcov(X2, xp, Y, yp), Si); const innov = [].concat(o.y).map(function (v, i) { return Number(v) - yp[i]; });
    return { x: mat.flat(mat.add(mat.col(xp), mat.mul(K, mat.col(innov)))), P: mat.sub(Pp, mat.mul(mat.mul(K, S), mat.T(K))), K: K, innovation: innov };
  },
  /**
   * Particle filter step (sequential importance resampling): propagate x' = f(x, u) + w (w ~ N(0, diag Q)), weight by
   * the Gaussian likelihood of y = h(x) + v (v ~ N(0, R)), systematic resampling when the effective sample size
   * N_eff = 1 / Σ w² falls below resample_threshold x N. Returns the weighted mean and spread before resampling.
   */
  particleFilter: function (o) {
    const r = rng(o.seed); const Q = o.Q ? asMat(o.Q) : null; const N = o.particles.length;
    let X = o.particles.map(function (p) { const xp = o.f ? [].concat(o.f(p.slice(), o.u)).map(Number) : p.map(Number); if (Q) for (let i = 0; i < xp.length; i++) xp[i] += Math.sqrt(Q[i][i]) * gauss(r); return xp; });
    let w = o.weights ? o.weights.map(Number) : X.map(function () { return 1 / N; });
    if (o.y !== undefined && o.y !== null) {
      const y = [].concat(o.y).map(Number); const Ri = mat.inv(asMat(o.R)); if (!Ri) throw new Error('R is singular');
      const ll = X.map(function (x) { const hx = [].concat(o.h(x)); const e = y.map(function (v, i) { return v - hx[i]; }); return -0.5 * mat.mul(mat.mul([e], Ri), mat.col(e))[0][0]; });
      const mx = Math.max.apply(null, ll); w = w.map(function (wi, i) { return wi * Math.exp(ll[i] - mx); });
    }
    const s = sum(w); if (!(s > 0)) throw new Error('All particle weights are zero'); w = w.map(function (v) { return v / s; });
    const n = X[0].length; const m = new Array(n).fill(0); X.forEach(function (x, k) { x.forEach(function (v, i) { m[i] += w[k] * v; }); });
    const sd = m.map(function (mu, i) { return Math.sqrt(sum(X.map(function (x, k) { return w[k] * (x[i] - mu) * (x[i] - mu); }))); });
    const ess = 1 / sum(w.map(function (v) { return v * v; })); let resampled = false;
    if (ess < num(o.resample_threshold, 0.5) * N) {
      const u0 = r() / N; const out = []; let c = w[0], j = 0;
      for (let i = 0; i < N; i++) { const u = u0 + i / N; while (u > c && j < N - 1) { j++; c += w[j]; } out.push(X[j].slice()); }
      X = out; w = X.map(function () { return 1 / N; }); resampled = true;
    }
    return { particles: X, weights: w, mean: m, sd: sd, ess: ess, resampled: resampled };
  }
});

/* ---- forecasting: persistence baseline, seasonal ARIMA ---- */
Object.assign(forecast, {
  /** Persistence (naive) baseline: every horizon step equals the last observation. */
  persistence: function (d, h) { if (!d.length) return null; const out = []; for (let k = 0; k < (h || 1); k++) out.push(Number(d[d.length - 1])); return out; },
  /**
   * Seasonal ARIMA(p,d,q)(P,D,Q)_m: φ(B) Φ(B^m) (1 - B)^d (1 - B^m)^D y_t = c + θ(B) Θ(B^m) ε_t, with the
   * multiplicative polynomials expanded exactly. Fitted by conditional sum of squares (Nelder-Mead from zero);
   * constant c included by default only when d + D = 0. Forecasts h steps with future ε = 0 and integrates back
   * through both differencing levels. (0,0,0)(0,1,0)_m reproduces the seasonal naive forecast.
   */
  sarima: function (y, o) {
    o = o || {}; const p = num(o.p, 0), d = num(o.d, 0), q = num(o.q, 0), P = num(o.P, 0), D = num(o.D, 0), Q = num(o.Q, 0), m = num(o.m, 1), h = num(o.h, 1);
    const useC = o.constant !== undefined ? !!o.constant : d + D === 0;
    let z = y.map(Number); const levels = [];
    for (let k = 0; k < D; k++) { levels.push({ s: z, lag: m }); const prev = z; z = z.slice(m).map(function (v, i) { return v - prev[i]; }); }
    for (let k = 0; k < d; k++) { levels.push({ s: z, lag: 1 }); const prev = z; z = z.slice(1).map(function (v, i) { return v - prev[i]; }); }
    const w = z; const nPar = (useC ? 1 : 0) + p + P + q + Q;
    const unpack = function (th) { let i = 0; const c = useC ? th[i++] : 0; const phi = th.slice(i, i + p); i += p; const Phi = th.slice(i, i + P); i += P; const tht = th.slice(i, i + q); i += q; const Tht = th.slice(i, i + Q);
      const seasA = new Array(P * m + 1).fill(0); seasA[0] = 1; Phi.forEach(function (v, j) { seasA[(j + 1) * m] = -v; });
      const seasB = new Array(Q * m + 1).fill(0); seasB[0] = 1; Tht.forEach(function (v, j) { seasB[(j + 1) * m] = v; });
      return { c: c, phi: phi, Phi: Phi, theta: tht, Theta: Tht, a: polyMul([1].concat(phi.map(function (v) { return -v; })), seasA), b: polyMul([1].concat(tht), seasB) }; };
    const t0 = p + P * m; if (w.length - t0 < nPar + 2) return null;
    const resid = function (M) { const e = new Array(w.length).fill(0); let sse = 0;
      for (let t = t0; t < w.length; t++) { let v = -M.c; for (let i = 0; i < M.a.length; i++) v += M.a[i] * w[t - i]; for (let j = 1; j < M.b.length; j++) if (t - j >= 0) v -= M.b[j] * e[t - j]; e[t] = v; sse += v * v; }
      return { e: e, sse: sse }; };
    let th = new Array(nPar).fill(0); if (useC) th[0] = mean(w);
    if (nPar > 0) th = nelderMead(function (x) { return resid(unpack(x)).sse; }, th, { iters: num(o.iters, 3000), step: 0.1 }).x;
    const M = unpack(th); const R = resid(M); const nEff = w.length - t0;
    const ww = w.slice(), ee = R.e.slice(); const fw = [];
    for (let k = 0; k < h; k++) { const t = ww.length; let v = M.c; for (let i = 1; i < M.a.length; i++) v -= M.a[i] * ww[t - i]; for (let j = 1; j < M.b.length; j++) if (t - j >= 0) v += M.b[j] * ee[t - j]; ww.push(v); ee.push(0); fw.push(v); }
    let out = fw; for (let L = levels.length - 1; L >= 0; L--) { const s = levels[L].s.slice(), lag = levels[L].lag; out = out.map(function (v) { const nv = v + s[s.length - lag]; s.push(nv); return nv; }); }
    const sigma2 = R.sse / nEff;
    return { coef: { c: M.c, ar: M.phi, sar: M.Phi, ma: M.theta, sma: M.Theta }, sigma2: sigma2, aic: nEff * Math.log(sigma2 > 0 ? sigma2 : 1e-300) + 2 * (nPar + 1), n: nEff, forecast: out, method: 'conditional sum of squares' };
  }
});

/* ---- inventory: multi-echelon simulation ---- */
Object.assign(inventory, {
  /**
   * Serial multi-echelon inventory simulation with periodic review and echelon-local base-stock policies. stages from
   * the customer upstream: [{base_stock, lead_time, hold_cost}], demand[] per period (or {mu, sigma, periods, seed}).
   * Each period: receive shipments, fill demand (backorders allowed), order up to base stock from the next stage
   * (the top stage orders from an unlimited supplier). Returns fill rate and mean on-hand / backorders per stage.
   */
  multiEchelonSim: function (o) {
    const st = o.stages; const K = st.length; const r = rng(o.seed);
    const dem = Array.isArray(o.demand) ? o.demand.map(Number) : (function () { const g = o.demand; const out = []; for (let t = 0; t < num(g.periods, 365); t++) out.push(Math.max(0, Math.round(num(g.mu, 0) + num(g.sigma, 0) * gauss(r)))); return out; })();
    // Lead times are in periods (at least 1: a shipment is received at the start of a later period).
    const S = st.map(function (s) { return num(s.base_stock, 0); }), L = st.map(function (s) { return Math.max(1, num(s.lead_time, 1)); });
    const oh = S.slice(), bo = new Array(K).fill(0), pipe = st.map(function () { return []; });
    const sumOh = new Array(K).fill(0), sumBo = new Array(K).fill(0); let filled = 0, total = 0;
    for (let t = 0; t < dem.length; t++) {
      for (let k = 0; k < K; k++) { pipe[k] = pipe[k].filter(function (x) { if (x.at <= t) { oh[k] += x.q; return false; } return true; }); }
      let request = dem[t]; // demand on stage 0, then each stage's order on the stage above it
      for (let k = 0; k < K; k++) {
        const boPrev = bo[k]; const due = request + boPrev; const ship = Math.min(oh[k], due); oh[k] -= ship; bo[k] = due - ship; // backorders are served first
        if (k === 0) { filled += Math.min(dem[t], Math.max(0, ship - boPrev)); total += dem[t]; } else pipe[k - 1].push({ at: t + L[k - 1], q: ship });
        const ip = oh[k] - bo[k] + sum(pipe[k].map(function (x) { return x.q; })) + (k < K - 1 ? bo[k + 1] : 0); // inventory position incl. what the stage above still owes
        const ord = Math.max(0, S[k] - ip);
        if (k === K - 1) { if (ord > 0) pipe[k].push({ at: t + L[k], q: ord }); } else request = ord;
      }
      for (let k = 0; k < K; k++) { sumOh[k] += oh[k]; sumBo[k] += bo[k]; }
    }
    const T = dem.length || 1;
    return { periods: dem.length, fill_rate: total ? filled / total : null, stages: st.map(function (s, k) { return { avg_on_hand: sumOh[k] / T, avg_backorders: sumBo[k] / T, holding_cost: num(s.hold_cost, 0) * sumOh[k] }; }) };
  }
});

/* ---- supply: LP, MILP, multi-item aggregate plan, facility location, bin packing, VRP ---- */
/** Two-phase dense simplex with Bland's rule. min c'x, A_ub x <= b_ub, A_eq x = b_eq, lb <= x <= ub with lb >= 0. */
function lpCore(o) {
  const c = o.c.map(Number); const n = c.length; const rows = []; const EPS = 1e-9;
  (o.A_ub || []).forEach(function (a, i) { const b = Number(o.b_ub[i]); rows.push(b < 0 ? { a: a.map(function (v) { return -Number(v); }), b: -b, type: 'ge' } : { a: a.map(Number), b: b, type: 'le' }); });
  (o.A_eq || []).forEach(function (a, i) { const b = Number(o.b_eq[i]); rows.push(b < 0 ? { a: a.map(function (v) { return -Number(v); }), b: -b, type: 'eq' } : { a: a.map(Number), b: b, type: 'eq' }); });
  (o.ub || []).forEach(function (u, j) { if (u !== null && u !== undefined && isFinite(u)) { const a = new Array(n).fill(0); a[j] = 1; rows.push({ a: a, b: Number(u), type: 'le' }); } });
  (o.lb || []).forEach(function (l, j) { if (l !== null && l !== undefined && Number(l) > 0) { const a = new Array(n).fill(0); a[j] = 1; rows.push({ a: a, b: Number(l), type: 'ge' }); } });
  let m = rows.length; const nS = rows.filter(function (r) { return r.type !== 'eq'; }).length, nA = rows.filter(function (r) { return r.type !== 'le'; }).length; const N = n + nS + nA;
  const T = [], basis = [], isArt = new Array(N).fill(false); let si = n, ai = n + nS;
  rows.forEach(function (r) { const row = new Array(N + 1).fill(0); r.a.forEach(function (v, j) { row[j] = v; }); row[N] = r.b;
    if (r.type === 'le') { row[si] = 1; basis.push(si++); } else { if (r.type === 'ge') row[si++] = -1; row[ai] = 1; isArt[ai] = true; basis.push(ai++); } T.push(row); });
  const pivot = function (r, col) { const pv = T[r][col]; for (let j = 0; j <= N; j++) T[r][j] /= pv; for (let i = 0; i < m; i++) if (i !== r) { const f = T[i][col]; if (f !== 0) for (let j = 0; j <= N; j++) T[i][j] -= f * T[r][j]; } basis[r] = col; };
  const run = function (cost, allowed) {
    for (let it = 0; it < 100000; it++) {
      let enter = -1; for (let j = 0; j < N && enter < 0; j++) { if (!allowed(j) || basis.indexOf(j) >= 0) continue; let rc = cost[j]; for (let i = 0; i < m; i++) rc -= cost[basis[i]] * T[i][j]; if (rc < -EPS) enter = j; }
      if (enter < 0) return 'optimal';
      let leave = -1, best = Infinity; for (let i = 0; i < m; i++) if (T[i][enter] > EPS) { const ratio = T[i][N] / T[i][enter]; if (ratio < best - 1e-12 || (Math.abs(ratio - best) <= 1e-12 && basis[i] < basis[leave])) { best = ratio; leave = i; } }
      if (leave < 0) return 'unbounded'; pivot(leave, enter);
    }
    return 'iteration_limit';
  };
  if (nA) {
    const c1 = isArt.map(function (a) { return a ? 1 : 0; }); run(c1, function () { return true; });
    let w = 0; for (let i = 0; i < m; i++) if (isArt[basis[i]]) w += T[i][N]; if (w > 1e-7) return { status: 'infeasible', x: null, objective: null };
    for (let i = m - 1; i >= 0; i--) if (isArt[basis[i]]) { let j = 0; while (j < N && (isArt[j] || Math.abs(T[i][j]) < EPS)) j++; if (j < N) pivot(i, j); else { T.splice(i, 1); basis.splice(i, 1); m--; } }
  }
  const c2 = new Array(N).fill(0); c.forEach(function (v, j) { c2[j] = v; }); const status = run(c2, function (j) { return !isArt[j]; });
  if (status !== 'optimal') return { status: status, x: null, objective: null };
  const x = new Array(n).fill(0); for (let i = 0; i < m; i++) if (basis[i] < n) x[basis[i]] = T[i][N];
  return { status: 'optimal', x: x, objective: sum(x.map(function (v, j) { return v * c[j]; })) };
}
/**
 * LP with any bounds: lb defaults to 0; a negative lb is handled by the shift x = lb + y (y >= 0), and lb '-inf'
 * (or -Infinity) makes the variable free, split as x = y+ - y-. Then solved by lpCore.
 */
function lpSolve(o) {
  const n = o.c.length; const lbOf = function (j) { const l = (o.lb || [])[j]; if (l === undefined || l === null) return 0; if (l === '-inf' || l === -Infinity) return -Infinity; return Number(l); };
  const ubOf = function (j) { const u = (o.ub || [])[j]; return u === undefined || u === null || u === 'inf' ? Infinity : Number(u); };
  let simple = true; for (let j = 0; j < n; j++) { if (lbOf(j) < 0) simple = false; if (ubOf(j) < lbOf(j)) return { status: 'infeasible', x: null, objective: null }; }
  if (simple) return lpCore(o);
  const cols = [], shift = new Array(n).fill(0); const extra = [];
  for (let j = 0; j < n; j++) { const l = lbOf(j); if (isFinite(l)) { shift[j] = l; cols.push({ j: j, s: 1, ub: ubOf(j) - l }); } else { cols.push({ j: j, s: 1, ub: Infinity }); cols.push({ j: j, s: -1, ub: Infinity }); if (isFinite(ubOf(j))) extra.push(j); } }
  const map = function (a) { return cols.map(function (cl) { return cl.s * Number(a[cl.j] || 0); }); };
  const dot = function (a) { let t = 0; for (let j = 0; j < n; j++) t += Number(a[j] || 0) * shift[j]; return t; };
  const A_ub = (o.A_ub || []).map(map), b_ub = (o.A_ub || []).map(function (a, i) { return Number(o.b_ub[i]) - dot(a); });
  extra.forEach(function (j) { const e = new Array(n).fill(0); e[j] = 1; A_ub.push(map(e)); b_ub.push(ubOf(j)); });
  const A_eq = (o.A_eq || []).map(map), b_eq = (o.A_eq || []).map(function (a, i) { return Number(o.b_eq[i]) - dot(a); });
  const r = lpCore({ c: map(o.c), A_ub: A_ub, b_ub: b_ub, A_eq: A_eq, b_eq: b_eq, ub: cols.map(function (cl) { return cl.ub; }) });
  if (r.status !== 'optimal') return r;
  const x = shift.slice(); cols.forEach(function (cl, k) { x[cl.j] += cl.s * r.x[k]; });
  return { status: 'optimal', x: x, objective: sum(x.map(function (v, j) { return v * Number(o.c[j]); })) };
}
/** MILP by depth-first branch and bound on lpSolve. integer: indices of integer variables. */
function milpSolve(o) {
  const ints = o.integer || []; const n = o.c.length; let best = null, nodes = 0; const maxNodes = num(o.max_nodes, 20000);
  const root = lpSolve(o); if (root.status === 'unbounded') return { status: 'unbounded', x: null, objective: null, nodes: 1 };
  const stack = [{ lb: (o.lb || new Array(n).fill(0)).slice(), ub: (o.ub || new Array(n).fill(Infinity)).slice() }];
  while (stack.length && nodes < maxNodes) {
    const nd = stack.pop(); nodes++; const r = lpSolve(Object.assign({}, o, { lb: nd.lb, ub: nd.ub }));
    if (r.status !== 'optimal' || (best && r.objective >= best.objective - 1e-9)) continue;
    let frac = -1; for (let k = 0; k < ints.length; k++) { const v = r.x[ints[k]]; if (Math.abs(v - Math.round(v)) > 1e-6) { frac = ints[k]; break; } }
    if (frac < 0) { const x = r.x.map(function (v, j) { return ints.indexOf(j) >= 0 ? Math.round(v) : v; }); best = { x: x, objective: sum(x.map(function (v, j) { return v * Number(o.c[j]); })) }; continue; }
    const v = r.x[frac]; const up = { lb: nd.lb.slice(), ub: nd.ub.slice() }, dn = { lb: nd.lb.slice(), ub: nd.ub.slice() }; up.lb[frac] = Math.ceil(v); dn.ub[frac] = Math.floor(v);
    stack.push(up); stack.push(dn);
  }
  return { status: best ? (stack.length ? 'feasible (node limit)' : 'optimal') : (stack.length ? 'node limit' : 'infeasible'), x: best ? best.x : null, objective: best ? best.objective : null, nodes: nodes };
}
Object.assign(supply, {
  lp: lpSolve,
  milp: milpSolve,
  /**
   * Multi-item aggregate plan (exact LP): min Σ_i,t (c^p p_it + c^I I_it + c^b b_it) + lost_penalty b_iT,
   * I_it - b_it = I_i,t-1 - b_i,t-1 + p_it - d_it, Σ_i a_ri p_it <= C_rt. items [{demand[], prod_cost, hold_cost,
   * backlog_cost, I0, lost_penalty}], usage a[r][i] hours per unit, capacity C[r][t] (or C[r] for every period).
   */
  aggregatePlanMulti: function (o) {
    const it = o.items; const nI = it.length; const T = it[0].demand.length; const nR = o.usage.length; const V = 3 * nI * T;
    const idx = function (i, t, k) { return (i * T + t) * 3 + k; }; // k 0 = p, 1 = I, 2 = b
    const c = new Array(V).fill(0), Aeq = [], beq = [], Aub = [], bub = [];
    it.forEach(function (x, i) { for (let t = 0; t < T; t++) {
      c[idx(i, t, 0)] = num(x.prod_cost, 0); c[idx(i, t, 1)] = num(x.hold_cost, 0); c[idx(i, t, 2)] = num(x.backlog_cost, 0) + (t === T - 1 ? num(x.lost_penalty, 1e6) : 0);
      const a = new Array(V).fill(0); a[idx(i, t, 1)] = 1; a[idx(i, t, 2)] = -1; a[idx(i, t, 0)] = -1; if (t > 0) { a[idx(i, t - 1, 1)] = -1; a[idx(i, t - 1, 2)] = 1; }
      Aeq.push(a); beq.push(-Number(x.demand[t]) + (t === 0 ? num(x.I0, 0) : 0)); } });
    for (let r = 0; r < nR; r++) for (let t = 0; t < T; t++) { const a = new Array(V).fill(0); for (let i = 0; i < nI; i++) a[idx(i, t, 0)] = Number(o.usage[r][i]); Aub.push(a); bub.push(Number(Array.isArray(o.capacity[r]) ? o.capacity[r][t] : o.capacity[r])); }
    const s = lpSolve({ c: c, A_ub: Aub, b_ub: bub, A_eq: Aeq, b_eq: beq }); if (s.status !== 'optimal') return { status: s.status };
    const g = function (i, k) { const out = []; for (let t = 0; t < T; t++) out.push(round(s.x[idx(i, t, k)], 6)); return out; };
    return { status: 'optimal', cost: s.objective, items: it.map(function (x, i) { const b = g(i, 2); return { production: g(i, 0), inventory: g(i, 1), backlog: b, lost_at_end: b[T - 1] }; }),
      resource_use: o.usage.map(function (u, r) { const out = []; for (let t = 0; t < T; t++) { let h = 0; for (let i = 0; i < nI; i++) h += Number(u[i]) * s.x[idx(i, t, 0)]; out.push(round(h, 6)); } return out; }) };
  },
  /**
   * Capacitated facility location (exact MILP): min Σ f_i y_i + Σ c_ij x_ij, Σ_i x_ij = d_j, Σ_j x_ij <= u_i y_i,
   * x_ij <= d_j y_i, y binary. fixed[i], capacity[i], demand[j], cost[i][j] per unit.
   */
  facilityLocation: function (o) {
    const f = o.fixed.map(Number), u = o.capacity.map(Number), d = o.demand.map(Number), C = o.cost; const m = f.length, n = d.length; const V = m * n + m;
    const x = function (i, j) { return i * n + j; }, y = function (i) { return m * n + i; };
    const c = new Array(V).fill(0); for (let i = 0; i < m; i++) { c[y(i)] = f[i]; for (let j = 0; j < n; j++) c[x(i, j)] = Number(C[i][j]); }
    const Aeq = [], beq = [], Aub = [], bub = [];
    for (let j = 0; j < n; j++) { const a = new Array(V).fill(0); for (let i = 0; i < m; i++) a[x(i, j)] = 1; Aeq.push(a); beq.push(d[j]); }
    for (let i = 0; i < m; i++) { const a = new Array(V).fill(0); for (let j = 0; j < n; j++) a[x(i, j)] = 1; a[y(i)] = -u[i]; Aub.push(a); bub.push(0);
      for (let j = 0; j < n; j++) { const b = new Array(V).fill(0); b[x(i, j)] = 1; b[y(i)] = -d[j]; Aub.push(b); bub.push(0); } }
    const ub = new Array(V).fill(Infinity); for (let i = 0; i < m; i++) ub[y(i)] = 1; const ints = []; for (let i = 0; i < m; i++) ints.push(y(i));
    const s = milpSolve({ c: c, A_ub: Aub, b_ub: bub, A_eq: Aeq, b_eq: beq, ub: ub, integer: ints, max_nodes: o.max_nodes });
    if (!s.x) return { status: s.status, nodes: s.nodes };
    const flows = []; for (let i = 0; i < m; i++) { const row = []; for (let j = 0; j < n; j++) row.push(round(s.x[x(i, j)], 6)); flows.push(row); }
    return { status: s.status, cost: s.objective, open: f.map(function (_, i) { return s.x[y(i)] === 1; }), flows: flows, nodes: s.nodes };
  },
  /**
   * Bin packing (exact branch and bound, first-fit-decreasing incumbent, lower bound ceil(Σ s / C)): bins of capacity C,
   * item sizes s. Returns the bins as lists of item indices.
   */
  binPacking: function (sizes, C, maxNodes) {
    const s = sizes.map(Number); const cap = Number(C); if (s.some(function (v) { return v > cap; })) throw new Error('An item is larger than the bin');
    const order = s.map(function (_, i) { return i; }).sort(function (a, b) { return s[b] - s[a]; }); const lb = Math.max(1, Math.ceil(sum(s) / cap - 1e-9));
    const ffd = []; order.forEach(function (i) { const b = ffd.find(function (x) { return x.load + s[i] <= cap + 1e-9; }); if (b) { b.items.push(i); b.load += s[i]; } else ffd.push({ items: [i], load: s[i] }); });
    let best = ffd.map(function (b) { return b.items.slice(); }); let nodes = 0; const limit = num(maxNodes, 200000); let complete = best.length === lb;
    const bins = [];
    (function rec(k) {
      if (complete || nodes++ > limit) return; if (bins.length >= best.length) return;
      if (k === order.length) { best = bins.map(function (b) { return b.items.slice(); }); if (best.length === lb) complete = true; return; }
      const i = order[k]; const seen = {};
      for (let b = 0; b < bins.length; b++) { const L = bins[b].load; if (L + s[i] > cap + 1e-9 || seen[L]) continue; seen[L] = 1; bins[b].items.push(i); bins[b].load += s[i]; rec(k + 1); bins[b].items.pop(); bins[b].load -= s[i]; }
      if (bins.length + 1 < best.length) { bins.push({ items: [i], load: s[i] }); rec(k + 1); bins.pop(); }
    })(0);
    return { bins: best, count: best.length, lower_bound: lb, optimal: complete || nodes <= limit, nodes: nodes };
  },
  /**
   * Capacitated vehicle routing: depot 0, customers 1..n with demand[], capacity Q, distances dist[][] (or coords).
   * n <= max_exact (default 10): exact (Held-Karp route costs + set-partition DP). Larger: Clarke-Wright savings with
   * 2-opt per route (heuristic, reported as such).
   */
  vrp: function (o) {
    const D = o.dist || o.coords.map(function (a) { return o.coords.map(function (b) { return Math.hypot(a[0] - b[0], a[1] - b[1]); }); });
    const q = o.demand.map(Number); const Q = Number(o.capacity); const n = D.length - 1; if (q.slice(1).some(function (v) { return v > Q; })) throw new Error('A customer demand exceeds the vehicle capacity');
    const routeCost = function (r) { let c = 0, prev = 0; r.forEach(function (v) { c += D[prev][v]; prev = v; }); return c + D[prev][0]; };
    if (n <= num(o.max_exact, 10)) {
      const S = 1 << n; const g = Array.from({ length: S }, function () { return new Array(n).fill(Infinity); }); const par = Array.from({ length: S }, function () { return new Array(n).fill(-1); });
      for (let j = 0; j < n; j++) g[1 << j][j] = D[0][j + 1];
      for (let s = 1; s < S; s++) for (let j = 0; j < n; j++) { if (!(s & (1 << j)) || g[s][j] === Infinity) continue; for (let k = 0; k < n; k++) { if (s & (1 << k)) continue; const t = s | (1 << k), v = g[s][j] + D[j + 1][k + 1]; if (v < g[t][k]) { g[t][k] = v; par[t][k] = j; } } }
      const load = new Array(S).fill(0); for (let s = 1; s < S; s++) { const j = Math.log2(s & -s) | 0; load[s] = load[s & (s - 1)] + q[j + 1]; }
      const rc = new Array(S).fill(Infinity), last = new Array(S).fill(-1);
      for (let s = 1; s < S; s++) if (load[s] <= Q + 1e-9) for (let j = 0; j < n; j++) if (s & (1 << j)) { const v = g[s][j] + D[j + 1][0]; if (v < rc[s]) { rc[s] = v; last[s] = j; } }
      const best = new Array(S).fill(Infinity), pick = new Array(S).fill(0); best[0] = 0;
      for (let s = 1; s < S; s++) { const low = s & -s; for (let t = s; t; t = (t - 1) & s) { if (!(t & low) || rc[t] === Infinity) continue; const v = rc[t] + best[s ^ t]; if (v < best[s]) { best[s] = v; pick[s] = t; } } }
      const routes = []; for (let s = S - 1; s; s ^= pick[s]) { let t = pick[s], j = last[t]; const r = []; while (j >= 0) { r.unshift(j + 1); const pj = par[t][j]; t ^= 1 << j; j = pj; } routes.push(r); }
      return { routes: routes, cost: best[S - 1], loads: routes.map(function (r) { return sum(r.map(function (v) { return q[v]; })); }), method: 'exact (Held-Karp + set partition)' };
    }
    let routes = []; for (let i = 1; i <= n; i++) routes.push([i]); const of = {}; routes.forEach(function (r, k) { of[r[0]] = k; });
    const sav = []; for (let i = 1; i <= n; i++) for (let j = i + 1; j <= n; j++) sav.push([D[i][0] + D[0][j] - D[i][j], i, j]); sav.sort(function (a, b) { return b[0] - a[0]; });
    const ld = function (r) { return sum(r.map(function (v) { return q[v]; })); };
    sav.forEach(function (s) { const a = of[s[1]], b = of[s[2]]; if (a === b || s[0] <= 0) return; let A = routes[a], B = routes[b]; if (ld(A) + ld(B) > Q + 1e-9) return;
      const i = s[1], j = s[2]; let merged = null;
      if (A[A.length - 1] === i && B[0] === j) merged = A.concat(B); else if (B[B.length - 1] === j && A[0] === i) merged = B.concat(A);
      else if (A[0] === i && B[0] === j) merged = A.slice().reverse().concat(B); else if (A[A.length - 1] === i && B[B.length - 1] === j) merged = A.concat(B.slice().reverse());
      if (!merged) return; routes[a] = merged; routes[b] = null; merged.forEach(function (v) { of[v] = a; }); });
    routes = routes.filter(Boolean).map(function (r) { let improved = true; while (improved) { improved = false; for (let i = 0; i < r.length - 1; i++) for (let k = i + 1; k < r.length; k++) { const c = r.slice(0, i).concat(r.slice(i, k + 1).reverse(), r.slice(k + 1)); if (routeCost(c) < routeCost(r) - 1e-9) { r = c; improved = true; } } } return r; });
    return { routes: routes, cost: sum(routes.map(routeCost)), loads: routes.map(ld), method: 'heuristic (Clarke-Wright savings + 2-opt)' };
  }
});

/* ---- finance: weighted-average cost and COGS ---- */
Object.assign(finance, {
  /** Weighted-average unit cost c̄ = Σ q_i c_i / Σ q_i over lots [{q, c}]; null when Σ q = 0. */
  weightedAverageCost: function (lots) { return div(sum(lots.map(function (l) { return Number(l.q) * Number(l.c); })), sum(lots.map(function (l) { return Number(l.q); }))); },
  /** COGS = Σ q_i^sold c_i^assigned over sold lines [{q, c}]. */
  cogs: function (sold) { return sum(sold.map(function (l) { return Number(l.q) * Number(l.c); })); }
});
/* ---- production: first-pass yield ---- */
Object.assign(production, {
  /** First-pass yield FPY = first-pass good / total entering; null when nothing entered. */
  fpy: function (good, entering) { return div(good, entering); }
});
/* ---- dynamics: specific energy consumption, recursive least squares, system identification ---- */
Object.assign(dynamics, {
  /** Specific energy consumption SEC = energy consumed / good production; null for zero production. */
  sec: function (energy, good) { return div(energy, good); },
  /**
   * Recursive least squares with forgetting factor λ (default 1): K = P x / (λ + x' P x), θ += K (y - x' θ),
   * P = (P - K x' P) / λ; P0 = δ I (default 1000). X rows are regressors, y outputs.
   */
  rlsBatch: function (X, y, lambda, delta) {
    const lam = num(lambda, 1), n = X[0].length; let th = new Array(n).fill(0); let P = mat.scale(mat.eye(n), num(delta, 1000)); const hist = [];
    X.forEach(function (row, k) { const x = mat.col(row.map(Number)); const Px = mat.mul(P, x); const den = lam + mat.mul(mat.T(x), Px)[0][0]; const K = mat.scale(Px, 1 / den);
      const e = Number(y[k]) - sum(row.map(function (v, i) { return Number(v) * th[i]; })); th = th.map(function (v, i) { return v + K[i][0] * e; });
      P = mat.scale(mat.sub(P, mat.mul(K, mat.mul(mat.T(x), P))), 1 / lam); hist.push(th.slice()); });
    return { theta: th, P: P, history: hist };
  },
  /**
   * System identification θ* = argmin Σ_k ||y_k - ŷ_k(θ)||² by simulation and Nelder-Mead (positive parameters fitted
   * in log space). model: firstOrder {u[], θ = [K, tau]}: tau dy/dt = K u - y; lumpedThermal {u = [[P, Ta]], θ = [C, R]};
   * tankLevel {u = [[qin, qout]], θ = [A]}; or simulate(θ) -> ŷ[] (programmatic use).
   */
  identify: function (o) {
    const y = o.y.map(Number), dt = num(o.dt, 1); const u = o.u || [];
    const sims = {
      firstOrder: function (th) { const K = th[0], tau = th[1]; const out = [y[0]]; for (let k = 1; k < y.length; k++) { const p = out[k - 1]; out.push(p + dt / tau * (K * Number(u[k - 1]) - p)); } return out; },
      lumpedThermal: function (th) { const C = th[0], R = th[1]; const out = [y[0]]; for (let k = 1; k < y.length; k++) { const p = out[k - 1]; out.push(p + dt / C * (Number(u[k - 1][0]) - (p - Number(u[k - 1][1])) / R)); } return out; },
      tankLevel: function (th) { const A = th[0]; const out = [y[0]]; for (let k = 1; k < y.length; k++) out.push(out[k - 1] + dt / A * (Number(u[k - 1][0]) - Number(u[k - 1][1]))); return out; }
    };
    const sim = o.simulate || sims[o.model]; if (!sim) throw new Error('Unknown model ' + o.model + ' (firstOrder, lumpedThermal, tankLevel)');
    const positive = o.simulate ? !!o.positive : true; const th0 = (o.theta0 || (o.model === 'tankLevel' ? [1] : [1, 1])).map(Number);
    const map = function (z) { return positive ? z.map(Math.exp) : z; };
    const sse = function (z) { const yh = sim(map(z)); let s = 0; for (let k = 0; k < y.length; k++) s += (y[k] - yh[k]) * (y[k] - yh[k]); return s; };
    const r = nelderMead(sse, positive ? th0.map(function (v) { return Math.log(Math.max(v, 1e-12)); }) : th0, { iters: num(o.iters, 4000), step: 0.5 });
    const th = map(r.x); const fit = sim(th);
    return { theta: th, sse: r.f, rmse: Math.sqrt(r.f / y.length), fitted: fit };
  }
});

/* ---- crop: AquaCrop water productivity; hybrid digital twin ---- */
Object.assign(crop, {
  /**
   * AquaCrop biomass and yield: B = WP* Σ (Tr_i / ET0_i) (normalised water productivity WP* in g/m², optionally
   * scaled by co2_factor), Y = HI B. Days with ET0 <= 0 are skipped.
   */
  aquacrop: function (o) {
    const tr = o.tr.map(Number), et = o.et0.map(Number); let s = 0; tr.forEach(function (v, i) { if (et[i] > 0) s += v / et[i]; });
    const B = req(o, 'wp_star') * num(o.co2_factor, 1) * s; return { normalized_transpiration: s, biomass: B, yield: o.hi !== undefined ? Number(o.hi) * B : null };
  }
});
const twin = {
  /**
   * Hybrid digital twin x_k+1 = f_physics(x_k, u_k) + f_ML(x_k, u_k): fits one ridge model per state to the residual
   * of the physics model (linear A, B here, or physics(x, u)), so conservation laws stay and the ML learns corrections.
   */
  hybridFit: function (o) {
    const phys = o.physics || linModel(o).f; const lam = num(o.lambda, 1);
    const feats = o.X.map(function (x, k) { return x.map(Number).concat([].concat(o.U ? o.U[k] : []).map(Number)); });
    const n = o.X[0].length; const res = o.X.map(function (x, k) { const fp = phys(x.map(Number), o.U ? o.U[k] : undefined); return o.Xnext[k].map(function (v, i) { return Number(v) - fp[i]; }); });
    const models = []; for (let i = 0; i < n; i++) models.push(ml.ridgeFit(feats, res.map(function (r) { return r[i]; }), lam));
    const rms = function (a) { return Math.sqrt(mean(a.map(function (v) { return v * v; }))); };
    const after = res.map(function (r, k) { return r.map(function (v, i) { return v - ml.predict(models[i], feats[k]); }); });
    return { models: models, residual_rms_physics: res[0].map(function (_, i) { return rms(res.map(function (r) { return r[i]; })); }), residual_rms_hybrid: after[0].map(function (_, i) { return rms(after.map(function (r) { return r[i]; })); }) };
  },
  /** One hybrid step, clamped to physically meaningful bounds {min[], max[]}. */
  hybridStep: function (o) {
    const phys = o.physics || linModel(o).f; const x = o.x.map(Number); const fe = x.concat([].concat(o.u === undefined ? [] : o.u).map(Number));
    const fp = phys(x, o.u); const xn = fp.map(function (v, i) { let z = v + ml.predict(o.model.models[i], fe); if (o.bounds) { if (o.bounds.min) z = Math.max(z, o.bounds.min[i]); if (o.bounds.max) z = Math.min(z, o.bounds.max[i]); } return z; });
    return { x: xn, physics: fp, correction: xn.map(function (v, i) { return v - fp[i]; }) };
  }
};

/* ---- evaluation: Brier score, IoU, average precision ---- */
Object.assign(evaluation, {
  /** Brier score = (1/n) Σ (p_i - y_i)², y in {0, 1}. */
  brier: function (p, y) { return p.length ? sum(p.map(function (v, i) { return (Number(v) - Number(y[i])) * (Number(v) - Number(y[i])); })) / p.length : null; },
  /** Intersection over union of two boxes [x1, y1, x2, y2]. */
  iou: function (a, b) { const iw = Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0])), ih = Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1])); const I = iw * ih;
    const U = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - I; return div(I, U); },
  /**
   * Average precision per class (all-point interpolated precision-recall area) and mAP. detections
   * [{image, class, box, score}], truths [{image, class, box}]; a detection is a true positive when it matches an
   * unmatched truth of its class in the same image with IoU >= threshold (default 0.5).
   */
  averagePrecision: function (dets, truths, thr) {
    const th = num(thr, 0.5); const classes = {}; truths.forEach(function (t) { classes[t.class] = 1; }); dets.forEach(function (d) { classes[d.class] = 1; });
    const per = {}; Object.keys(classes).forEach(function (c) {
      const T = truths.filter(function (t) { return String(t.class) === c; }); const used = T.map(function () { return false; });
      const Dc = dets.filter(function (d) { return String(d.class) === c; }).sort(function (a, b) { return b.score - a.score; });
      let tp = 0, fp = 0; const pr = [];
      Dc.forEach(function (d) { let bi = -1, bv = th; T.forEach(function (t, k) { if (used[k] || t.image !== d.image) return; const v = evaluation.iou(d.box, t.box); if (v >= bv) { bv = v; bi = k; } });
        if (bi >= 0) { used[bi] = true; tp++; } else fp++; pr.push([T.length ? tp / T.length : 0, tp / (tp + fp)]); });
      if (!T.length) { per[c] = null; return; }
      let ap = 0, prevR = 0; for (let i = 0; i < pr.length; i++) { const r = pr[i][0]; let pmax = 0; for (let j = i; j < pr.length; j++) pmax = Math.max(pmax, pr[j][1]); ap += (r - prevR) * pmax; prevR = r; }
      per[c] = ap; });
    const v = Object.keys(per).map(function (k) { return per[k]; }).filter(function (x) { return x !== null; });
    return { ap: per, map: v.length ? mean(v) : null };
  },
  /** Gradient-boosted regression trees (squared loss, lib/ml.js): fit and predict rows. */
  gbtFit: function (X, y, o) { return ml.gbtFit(X, y, o); },
  gbtPredict: function (model, rows) { return rows.map(function (r) { return ml.predict(model, r); }); }
});

/* ---- IIMS A01, A03, A04: telemetry quality, irrigation pulse, dose by concentration balance ---- */
Object.assign(quality, {
  /**
   * Telemetry quality (A01): deduplicate by event id (or sequence), then flag range, rate-of-change (per second) and
   * staleness. readings [{id|seq, t (ms), value}], {min, max, max_rate, max_age_s, now}.
   */
  telemetryCheck: function (readings, o) {
    o = o || {}; const seen = {}; const out = []; let prev = null;
    readings.slice().sort(function (a, b) { return a.t - b.t; }).forEach(function (r) { const key = r.id !== undefined ? r.id : r.seq !== undefined ? 's' + r.seq : null; if (key !== null && seen[key]) return; if (key !== null) seen[key] = 1;
      const f = []; const v = r.value === null || r.value === undefined || r.value === '' || typeof r.value === 'boolean' ? NaN : Number(r.value); if (!isFinite(v)) f.push('invalid'); if (o.min !== undefined && v < o.min) f.push('below range'); if (o.max !== undefined && v > o.max) f.push('above range');
      if (prev && o.max_rate !== undefined && r.t > prev.t && Math.abs(v - prev.v) / ((r.t - prev.t) / 1000) > o.max_rate) f.push('rate of change');
      out.push({ t: r.t, value: r.value, quality: f.length ? 'bad' : 'good', flags: f }); if (!f.length) prev = { t: r.t, v: v }; });
    const last = out.length ? out[out.length - 1].t : null; const stale = o.max_age_s !== undefined && o.now !== undefined && (last === null || (o.now - last) / 1000 > o.max_age_s);
    return { readings: out, duplicates: readings.length - out.length, bad: out.filter(function (r) { return r.quality === 'bad'; }).length, stale: stale };
  }
});
Object.assign(water, {
  /**
   * Irrigation pulse (A03): depletion since the last pulse from ETc (mm = L/m²) or radiation sum x k (L per MJ),
   * grossed up for the target drain fraction, bounded to [min_l, max_l]; skipped when the substrate is still wetter
   * than the trigger moisture.
   */
  irrigationPulse: function (o) {
    const dep = o.etc_mm !== undefined ? Number(o.etc_mm) : req(o, 'rad_mj_m2') * req(o, 'k_l_per_mj'); const area = req(o, 'area_m2'); const df = num(o.drain_target, 0.25);
    if (!(df >= 0 && df < 1)) throw new Error('drain_target must be in [0, 1)');
    if (o.moisture !== undefined && o.trigger_moisture !== undefined && Number(o.moisture) > Number(o.trigger_moisture)) return { volume_l: 0, depletion_l: dep * area, skipped: 'substrate wetter than trigger' };
    const raw = dep * area / (1 - df); const v = clamp(raw, num(o.min_l, 0), num(o.max_l, Infinity));
    return { volume_l: v, depletion_l: dep * area, unbounded_l: raw, bounded: v !== raw };
  },
  /**
   * Dose by concentration balance (A04): stock volume V_s = V_tank (EC_target - EC_now) / (EC_stock - EC_target),
   * bounded to [0, max_l]; acid ml = V_tank (alkalinity - target alkalinity) / acid strength (meq/ml) when given.
   */
  doseVolume: function (o) {
    const V = req(o, 'tank_l'); const now = req(o, 'ec_now'), tgt = req(o, 'ec_target'), stock = req(o, 'ec_stock');
    const den = stock - tgt; const raw = den > 0 ? Math.max(0, V * (tgt - now) / den) : null; const v = raw === null ? null : Math.min(raw, num(o.max_l, Infinity));
    const acid = o.alkalinity_meq_l !== undefined ? Math.max(0, V * (Number(o.alkalinity_meq_l) - num(o.target_alkalinity_meq_l, 0)) / positive(o, 'acid_meq_per_ml')) : null;
    return { stock_l: v, unbounded_l: raw, bounded: raw !== null && v !== raw, acid_ml: acid === null ? null : Math.min(acid, num(o.max_acid_ml, Infinity)) };
  }
});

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
  ['estimation.kalman', estimation.kalman, ['{x,P,A,B,u,C,Q,R,y}'], G1 + ' 04 / ' + G2 + ' 10'], ['estimation.enkfLinear', function (o) { const lm = linModel(o); return estimation.enkf(Object.assign({}, o, { f: o.A ? lm.f : null, h: lm.h })); }, ['{ensemble[][],A,B,u,C,Q,R,y,seed}'], G1 + ' 04'],
  ['control.mpcLinear', function (o) { const lm = linModel(o); return control.mpc(Object.assign({}, o, { f: lm.f, g: o.C ? lm.h : undefined })); }, ['{A,B,C,x0,r,H,Q,R(Δu),Ru(u),c,uMin,uMax,duMax,xMin,xMax,u0}'], G1 + ' 06 / ' + G2 + ' 12'],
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
 ['evaluation.ridgeFit', evaluation.ridgeFit, ['X[][]', 'y[]', 'lambda'], G2 + ' 14'], ['evaluation.logisticFit', evaluation.logisticFit, ['X[][]', 'y[]', 'lambda'], G2 + ' 14'],
 ['alarm.step', alarmStep, ['prev', '{hit,clear,ack,now}', '{onDelay,offDelay}'], G1 + ' 08 A05'],
 // nonlinear filters with a linear model given as matrices (programmatic callers pass f and h functions)
 ['estimation.ekfLinear', function (o) { return estimation.ekf(Object.assign({}, o, linModel(o))); }, ['{x,P,A,B,u,C,Q,R,y}'], G1 + ' 04 / ' + G2 + ' 10'],
 ['estimation.ukfLinear', function (o) { return estimation.ukf(Object.assign({}, o, linModel(o))); }, ['{x,P,A,B,u,C,Q,R,y,alpha,beta,kappa}'], G2 + ' 10'],
 ['estimation.particleFilterLinear', function (o) { return estimation.particleFilter(Object.assign({}, o, linModel(o))); }, ['{particles[][],weights,A,B,u,C,Q,R,y,seed,resample_threshold}'], G2 + ' 10'],
 ['forecast.persistence', forecast.persistence, ['series', 'h'], G1 + ' 07'], ['forecast.sarima', forecast.sarima, ['series', '{p,d,q,P,D,Q,m,h,constant}'], G2 + ' 2'],
 ['inventory.multiEchelonSim', inventory.multiEchelonSim, ['{stages:[{base_stock,lead_time,hold_cost}],demand[]|{mu,sigma,periods},seed}'], G2 + ' 3'],
 ['supply.lp', supply.lp, ['{c[],A_ub[][],b_ub[],A_eq[][],b_eq[],lb[],ub[]}'], G2 + ' 4'], ['supply.milp', supply.milp, ['{c[],A_ub,b_ub,A_eq,b_eq,lb,ub,integer[],max_nodes}'], G2 + ' 4'],
 ['supply.aggregatePlanMulti', supply.aggregatePlanMulti, ['{items:[{demand[],prod_cost,hold_cost,backlog_cost,I0,lost_penalty}],usage[r][i],capacity[r][t]}'], G2 + ' 4'],
 ['supply.facilityLocation', supply.facilityLocation, ['{fixed[],capacity[],demand[],cost[][]}'], G2 + ' 4'], ['supply.binPacking', supply.binPacking, ['sizes[]', 'capacity', 'max_nodes'], G2 + ' 4'],
 ['supply.vrp', supply.vrp, ['{dist[][]|coords[][],demand[],capacity,max_exact}'], G2 + ' 4'],
 ['finance.weightedAverageCost', finance.weightedAverageCost, ['[{q,c}]'], G2 + ' 5'], ['finance.cogs', finance.cogs, ['[{q,c}]'], G2 + ' 5'],
 ['production.fpy', production.fpy, ['firstPassGood', 'totalEntering'], G2 + ' 6'], ['dynamics.sec', dynamics.sec, ['energy', 'goodProduction'], G2 + ' 11'],
 ['dynamics.rls', dynamics.rlsBatch, ['X[][]', 'y[]', 'lambda', 'delta'], G2 + ' 11'], ['dynamics.identify', dynamics.identify, ['{model:firstOrder|lumpedThermal|tankLevel,u,y[],dt,theta0}'], G2 + ' 11'],
 ['crop.aquacrop', crop.aquacrop, ['{wp_star,tr[],et0[],hi,co2_factor}'], G1 + ' 04'],
 ['twin.hybridFit', twin.hybridFit, ['{X[][],U[][],Xnext[][],A,B,lambda}'], G1 + ' 07'], ['twin.hybridStep', twin.hybridStep, ['{model,x,u,A,B,bounds:{min,max}}'], G1 + ' 07'],
 ['evaluation.brier', evaluation.brier, ['p[]', 'y[]'], G2 + ' 15'], ['evaluation.iou', evaluation.iou, ['[x1,y1,x2,y2]', '[x1,y1,x2,y2]'], G1 + ' 07'],
 ['evaluation.averagePrecision', evaluation.averagePrecision, ['[{image,class,box,score}]', '[{image,class,box}]', 'iou_threshold'], G1 + ' 07'],
 ['evaluation.gbt', function (X, y, o, rows) { const m = evaluation.gbtFit(X, y, o); return { predictions: evaluation.gbtPredict(m, rows || X), split_gain: m.gain, trees: m.trees.length }; }, ['X[][]', 'y[]', '{rounds,lr,depth,minLeaf,subsample,seed}', 'predict_rows[][]'], G1 + ' 07 / ' + G2 + ' 14'],
 ['quality.telemetryCheck', quality.telemetryCheck, ['[{id|seq,t,value}]', '{min,max,max_rate,max_age_s,now}'], G1 + ' 08 A01'],
 ['water.irrigationPulse', water.irrigationPulse, ['{etc_mm|rad_mj_m2,k_l_per_mj,area_m2,drain_target,min_l,max_l,moisture,trigger_moisture}'], G1 + ' 08 A03'],
 ['water.doseVolume', water.doseVolume, ['{tank_l,ec_now,ec_target,ec_stock,max_l,alkalinity_meq_l,target_alkalinity_meq_l,acid_meq_per_ml}'], G1 + ' 08 A04']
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
  anomaly: anomaly, evaluation: evaluation, twin: twin, alarmStep: alarmStep, nelderMead: nelderMead, mat: mat, normInv: normInv, call: call, list: list, round: round
};
