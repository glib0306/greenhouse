'use strict';
const assert = require('assert');
const { test } = require('../harness');
const F = require('../../src/lib/formulas');

// Each new formula is checked against an independent reference: brute force, enumeration, dynamic programming,
// a known optimum, an equivalent exact method, or recovery of the parameters that generated the data.
test('remaining formulas of both references match independent references', function () {
let pass = 0, fail = 0; const msgs = []; const ok = (c, m) => { if (c) pass++; else { fail++; msgs.push(m); } };
const near = (a, b, t, m) => ok(a !== null && a !== undefined && Math.abs(a - b) <= t, m + ' expected ' + b + ' got ' + a);
let seed = 11; const R = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; }; const RI = (n) => Math.floor(R() * n);
const M = F.mat;

// --- Kalman Joseph form equals the short form at the optimal gain; UKF on a linear model equals the Kalman filter
{ const o = { x: [1, 0], P: [[2, 0.3], [0.3, 1]], A: [[1, 0.1], [0, 1]], B: [[0], [0.1]], u: [1], C: [[1, 0]], Q: [[0.01, 0], [0, 0.02]], R: [[0.5]], y: [1.4] };
  const k = F.estimation.kalman(o); const Pp = M.add(M.mul(M.mul(o.A, o.P), M.T(o.A)), o.Q); const short = M.mul(M.sub(M.eye(2), M.mul(k.K, o.C)), Pp);
  near(k.P[0][1], short[0][1], 1e-12, 'Joseph = short form'); near(k.P[1][1], short[1][1], 1e-12, 'Joseph = short form 2');
  const u = F.call('estimation.ukfLinear', [o]); near(u.x[0], k.x[0], 1e-9, 'UKF = KF x0'); near(u.x[1], k.x[1], 1e-9, 'UKF = KF x1'); near(u.P[0][0], k.P[0][0], 1e-9, 'UKF = KF P');
  const e = F.call('estimation.ekfLinear', [o]); near(e.x[0], k.x[0], 1e-6, 'EKF = KF on linear');
  // particle filter: many particles from N(x, P) approach the Kalman posterior mean
  const L = [[Math.sqrt(2), 0], [0.3 / Math.sqrt(2), Math.sqrt(1 - 0.045)]]; const parts = []; const r = () => { let a = 0, b = 0; while (!a) a = R(); while (!b) b = R(); return Math.sqrt(-2 * Math.log(a)) * Math.cos(2 * Math.PI * b); };
  for (let i = 0; i < 20000; i++) { const z = [r(), r()]; parts.push([1 + L[0][0] * z[0], 0 + L[1][0] * z[0] + L[1][1] * z[1]]); }
  const pf = F.call('estimation.particleFilterLinear', [Object.assign({}, o, { particles: parts, seed: 3 })]); near(pf.mean[0], k.x[0], 0.03, 'PF mean ~ KF'); near(pf.mean[1], k.x[1], 0.03, 'PF mean ~ KF 2');
  // nonlinear UKF vs EKF sanity: y = x^2 observation
  const nl = { x: [2], P: [[0.1]], f: (x) => [x[0]], h: (x) => [x[0] * x[0]], Q: [[0]], R: [[0.1]], y: [4.4] };
  const uk = F.estimation.ukf(nl), ek = F.estimation.ekf(nl); ok(uk.x[0] > 2 && ek.x[0] > 2 && Math.abs(uk.x[0] - ek.x[0]) < 0.05, 'UKF/EKF nonlinear agree ' + uk.x + ' ' + ek.x); }

// --- SARIMA
{ const y = []; for (let t = 0; t < 48; t++) y.push(10 + 5 * Math.sin(2 * Math.PI * t / 12) + t * 0.1);
  const s = F.forecast.sarima(y, { D: 1, m: 12, h: 12 }); const sn = F.forecast.seasonalNaive(y, 12, 12); ok(s.forecast.every((v, i) => Math.abs(v - sn[i]) < 1e-9), 'SARIMA(0,0,0)(0,1,0)12 = seasonal naive');
  // simulate (1,0,0)(1,0,0)_4 with phi .5, Phi .4 and recover
  const n = 3000, e = [], w = []; for (let t = 0; t < n; t++) { let a = 0, b = 0; while (!a) a = R(); while (!b) b = R(); e.push(Math.sqrt(-2 * Math.log(a)) * Math.cos(2 * Math.PI * b)); }
  for (let t = 0; t < n; t++) w.push((t >= 1 ? 0.5 * w[t - 1] : 0) + (t >= 4 ? 0.4 * w[t - 4] : 0) - (t >= 5 ? 0.2 * w[t - 5] : 0) + e[t]);
  const f = F.forecast.sarima(w, { p: 1, P: 1, m: 4, constant: false }); near(f.coef.ar[0], 0.5, 0.05, 'SARIMA phi'); near(f.coef.sar[0], 0.4, 0.05, 'SARIMA Phi'); near(f.sigma2, 1, 0.08, 'SARIMA sigma2');
  // MA part: (0,0,1)(0,0,1)_4, theta .6, Theta .5
  const v = []; for (let t = 0; t < n; t++) v.push(e[t] + (t >= 1 ? 0.6 * e[t - 1] : 0) + (t >= 4 ? 0.5 * e[t - 4] : 0) + (t >= 5 ? 0.3 * e[t - 5] : 0));
  const g = F.forecast.sarima(v, { q: 1, Q: 1, m: 4, constant: false }); near(g.coef.ma[0], 0.6, 0.06, 'SARIMA theta'); near(g.coef.sma[0], 0.5, 0.06, 'SARIMA Theta');
  ok(JSON.stringify(F.forecast.persistence([1, 2, 7], 3)) === '[7,7,7]', 'persistence'); }

// --- LP vs vertex enumeration (3 variables, random constraints, bounded box)
{ let agree = 0; const N = 120;
  for (let k = 0; k < N; k++) {
    const c = [RI(11) - 5, RI(11) - 5, RI(11) - 5]; const A = [], b = []; for (let i = 0; i < 3; i++) { A.push([RI(7) - 2, RI(7) - 2, RI(7) - 2]); b.push(RI(20) - 4); }
    const ub = [6, 6, 6]; const r = F.supply.lp({ c: c, A_ub: A, b_ub: b, ub: ub });
    // brute force on a fine grid is not exact; instead enumerate vertices: choose 3 of the 9 constraints (3 rows, 3 ub, 3 x>=0)
    const rows = A.map((a, i) => [a, b[i]]).concat([[[1, 0, 0], 6], [[0, 1, 0], 6], [[0, 0, 1], 6], [[-1, 0, 0], 0], [[0, -1, 0], 0], [[0, 0, -1], 0]]);
    let best = Infinity; for (let i = 0; i < 9; i++) for (let j = i + 1; j < 9; j++) for (let l = j + 1; l < 9; l++) {
      const Mx = [rows[i][0], rows[j][0], rows[l][0]]; const inv = M.inv(Mx); if (!inv) continue; const x = M.flat(M.mul(inv, M.col([rows[i][1], rows[j][1], rows[l][1]])));
      if (rows.every((rw) => rw[0][0] * x[0] + rw[0][1] * x[1] + rw[0][2] * x[2] <= rw[1] + 1e-7)) best = Math.min(best, c[0] * x[0] + c[1] * x[1] + c[2] * x[2]); }
    if (best === Infinity ? r.status === 'infeasible' : (r.status === 'optimal' && Math.abs(r.objective - best) < 1e-6)) agree++; else 0;
  }
  ok(agree === N, 'LP vs vertex enumeration ' + agree + '/' + N);
  ok(F.supply.lp({ c: [-1, 0], A_ub: [[0, 1]], b_ub: [1] }).status === 'unbounded', 'LP unbounded');
  ok(F.supply.lp({ c: [1], A_eq: [[1]], b_eq: [-2] }).status === 'infeasible', 'LP infeasible'); }

// --- MILP: 0/1 knapsack vs dynamic programming
{ let agree = 0; for (let k = 0; k < 40; k++) {
    const n = 7, w = [], v = []; for (let i = 0; i < n; i++) { w.push(1 + RI(9)); v.push(1 + RI(20)); } const cap = 5 + RI(20);
    const dp = new Array(cap + 1).fill(0); for (let i = 0; i < n; i++) for (let c = cap; c >= w[i]; c--) dp[c] = Math.max(dp[c], dp[c - w[i]] + v[i]);
    const r = F.supply.milp({ c: v.map((x) => -x), A_ub: [w], b_ub: [cap], ub: new Array(n).fill(1), integer: [0, 1, 2, 3, 4, 5, 6] });
    if (r.status === 'optimal' && Math.abs(-r.objective - dp[cap]) < 1e-6) agree++; }
  ok(agree === 40, 'MILP knapsack vs DP ' + agree + '/40'); }

// --- multi-item aggregate plan: one item equals the single-item exact plan; shared capacity respected
{ let agree = 0; for (let k = 0; k < 150; k++) {
    const o = { demand: [RI(7), RI(7), RI(7), RI(7)], capacity_hours: RI(6), hours_per_unit: 1, prod_cost: RI(4), hold_cost: RI(4), backlog_cost: RI(5), I0: RI(5), lost_penalty: 50 + RI(100) };
    const a = F.supply.aggregatePlan(o).cost; const b = F.supply.aggregatePlanMulti({ items: [{ demand: o.demand, prod_cost: o.prod_cost, hold_cost: o.hold_cost, backlog_cost: o.backlog_cost, I0: o.I0, lost_penalty: o.lost_penalty }], usage: [[1]], capacity: [o.capacity_hours] }).cost;
    if (Math.abs(a - b) < 1e-6) agree++; else 0; }
  ok(agree === 150, 'aggregatePlanMulti(1 item) = min-cost-flow plan ' + agree + '/150');
  const m = F.supply.aggregatePlanMulti({ items: [{ demand: [10, 10, 10], prod_cost: 1, hold_cost: 1, backlog_cost: 5, lost_penalty: 100 }, { demand: [5, 15, 5], prod_cost: 2, hold_cost: 1, backlog_cost: 5, lost_penalty: 100 }], usage: [[1, 2]], capacity: [[40, 40, 40]] });
  ok(m.status === 'optimal' && m.resource_use[0].every((h) => h <= 40 + 1e-9), 'shared capacity respected ' + JSON.stringify(m.resource_use)); }

// --- facility location vs enumeration of open sets (transportation LP for each)
{ let agree = 0; for (let k = 0; k < 25; k++) {
    const m = 3, n = 4; const f = [], u = [], d = [], C = []; for (let i = 0; i < m; i++) { f.push(10 + RI(40)); u.push(5 + RI(15)); C.push([]); for (let j = 0; j < n; j++) C[i].push(1 + RI(9)); } for (let j = 0; j < n; j++) d.push(1 + RI(6));
    let best = Infinity; for (let s = 1; s < 1 << m; s++) { const open = []; for (let i = 0; i < m; i++) if (s & (1 << i)) open.push(i); if (open.reduce((a, i) => a + u[i], 0) < d.reduce((a, b) => a + b, 0)) continue;
      const t = F.supply.transportation({ supply: open.map((i) => u[i]), demand: d, cost: open.map((i) => C[i]) }); if (t.feasible) best = Math.min(best, t.cost + open.reduce((a, i) => a + f[i], 0)); }
    const r = F.supply.facilityLocation({ fixed: f, capacity: u, demand: d, cost: C });
    if (best === Infinity ? r.status === 'infeasible' : Math.abs(r.cost - best) < 1e-6) agree++; else 0; }
  ok(agree === 25, 'facility location vs enumeration ' + agree + '/25'); }

// --- bin packing vs brute force
{ let agree = 0; for (let k = 0; k < 60; k++) {
    const n = 7, cap = 10, s = []; for (let i = 0; i < n; i++) s.push(1 + RI(9));
    let best = n; const asg = new Array(n).fill(0);
    (function rec(i, used) { if (used >= best) return; if (i === n) { best = used; return; } for (let b = 0; b <= used && b < n; b++) { const load = s.reduce((a, v, j) => a + (j < i && asg[j] === b ? v : 0), 0); if (load + s[i] <= cap) { asg[i] = b; rec(i + 1, Math.max(used, b + 1)); } } })(0, 0);
    const r = F.supply.binPacking(s, cap); const valid = r.bins.every((b) => b.reduce((a, i) => a + s[i], 0) <= cap) && r.bins.reduce((a, b) => a + b.length, 0) === n;
    if (valid && r.count === best && r.optimal) agree++; else 0; }
  ok(agree === 60, 'bin packing vs brute force ' + agree + '/60'); }

// --- VRP exact vs brute force (5 customers); heuristic is feasible on 14
{ let agree = 0; const perms = (a) => a.length <= 1 ? [a] : a.flatMap((x, i) => perms(a.slice(0, i).concat(a.slice(i + 1))).map((p) => [x].concat(p)));
  for (let k = 0; k < 15; k++) {
    const pts = [[0, 0]]; for (let i = 0; i < 5; i++) pts.push([RI(20) - 10, RI(20) - 10]); const q = [0].concat([1, 2, 3, 4, 5].map(() => 1 + RI(4))); const Q = 7;
    const D = pts.map((a) => pts.map((b) => Math.hypot(a[0] - b[0], a[1] - b[1])));
    let best = Infinity; perms([1, 2, 3, 4, 5]).forEach((p) => { for (let mask = 0; mask < 16; mask++) { // split points between consecutive customers
      let cost = 0, load = 0, prev = 0, okk = true; p.forEach((c, i) => { if (i > 0 && (mask & (1 << (i - 1)))) { cost += D[prev][0]; prev = 0; load = 0; } load += q[c]; if (load > Q) okk = false; cost += D[prev][c]; prev = c; }); cost += D[prev][0]; if (okk) best = Math.min(best, cost); } });
    const r = F.supply.vrp({ dist: D, demand: q, capacity: Q }); if (Math.abs(r.cost - best) < 1e-6 && r.loads.every((l) => l <= Q)) agree++; else 0; }
  ok(agree === 15, 'VRP exact vs brute force ' + agree + '/15');
  const pts = [[0, 0]]; for (let i = 0; i < 14; i++) pts.push([RI(40), RI(40)]); const q = [0].concat(new Array(14).fill(0).map(() => 1 + RI(5)));
  const h = F.supply.vrp({ coords: pts, demand: q, capacity: 15 }); const all = h.routes.flat().sort((a, b) => a - b);
  ok(h.method.indexOf('heuristic') === 0 && all.length === 14 && all.every((v, i) => v === i + 1) && h.loads.every((l) => l <= 15), 'VRP heuristic feasible'); }

// --- job shop: FT06 (known optimum 55); changeovers are respected and costed
{ const ft = [[[2, 1], [0, 3], [1, 6], [3, 7], [5, 3], [4, 6]], [[1, 8], [2, 5], [4, 10], [5, 10], [0, 10], [3, 4]], [[2, 5], [3, 4], [5, 8], [0, 9], [1, 1], [4, 7]],
    [[1, 5], [0, 5], [2, 5], [3, 3], [4, 8], [5, 9]], [[2, 9], [1, 3], [4, 5], [5, 4], [0, 3], [3, 1]], [[1, 3], [3, 3], [5, 9], [0, 10], [4, 4], [2, 1]]];
  const jobs = ft.map((ops, i) => ({ id: 'J' + i, ops: ops.map((x) => ({ machine: 'M' + x[0], p: x[1] })) }));
  const t0 = Date.now(); const r = F.scheduling.jobShop({ jobs: jobs, weights: { makespan: 1, tardiness: 0, setup: 0 }, sa_iters: 60000 }); const ms = Date.now() - t0;
  ok(r.conflicts.length === 0, 'FT06 valid'); void ms; ok(r.makespan <= 58, 'FT06 within 5 % of optimum: ' + r.makespan);
  const setup = { M0: [[0, 4, 4], [4, 0, 4], [4, 4, 0]] }; const sj = [0, 1, 2].map((i) => ({ id: 'S' + i, ops: [{ machine: 'M0', p: 3 }] }));
  const sr = F.scheduling.jobShop({ jobs: sj, setup: setup, weights: { makespan: 1, tardiness: 0, setup: 1 } });
  ok(sr.conflicts.length === 0 && Math.abs(sr.makespan - (9 + 8)) < 1e-9 && sr.setup_cost === 8, 'changeovers counted: makespan ' + sr.makespan + ' setup ' + sr.setup_cost);
  const bad = sr.ops.map((x) => Object.assign({}, x)); bad[1].start = bad[0].end; bad[1].end = bad[1].start + 3; ok(F.scheduling.validate(bad, sj, {}, { setup: setup }).length > 0, 'validator catches a missing changeover'); }

// --- identification, RLS, hybrid twin
{ const u = [], y = [10]; for (let k = 0; k < 200; k++) u.push(k % 50 < 25 ? 1000 : 0); const C = 5e4, Rr = 0.02, Ta = 10;
  for (let k = 1; k < 200; k++) y.push(y[k - 1] + 10 / C * (u[k - 1] - (y[k - 1] - Ta) / Rr));
  const id = F.dynamics.identify({ model: 'lumpedThermal', u: u.map((p) => [p, Ta]), y: y, dt: 10, theta0: [1e4, 0.1] }); near(id.theta[0] / C, 1, 1e-3, 'identify C'); near(id.theta[1] / Rr, 1, 1e-3, 'identify R');
  const X = [], yy = []; for (let k = 0; k < 50; k++) { const a = R(), b = R(); X.push([1, a, b]); yy.push(2 + 3 * a - b); } const rl = F.dynamics.rlsBatch(X, yy, 1, 1e8);
  near(rl.theta[0], 2, 1e-4, 'RLS a0'); near(rl.theta[1], 3, 1e-4, 'RLS a1'); near(rl.theta[2], -1, 1e-4, 'RLS a2');
  const Xs = [], Us = [], Xn = []; for (let k = 0; k < 300; k++) { const x = [R() * 30], uu = [R()]; Xs.push(x); Us.push(uu); Xn.push([0.9 * x[0] + 2 * uu[0] + 0.05 * x[0]]); }
  const tw = F.twin.hybridFit({ X: Xs, U: Us, Xnext: Xn, A: [[0.9]], B: [[2]], lambda: 1e-6 }); ok(tw.residual_rms_hybrid[0] < 0.01 * tw.residual_rms_physics[0], 'hybrid twin learns the residual ' + JSON.stringify(tw));
  const st = F.twin.hybridStep({ model: tw, x: [30], u: [1], A: [[0.9]], B: [[2]], bounds: { max: [25] } }); ok(st.x[0] === 25, 'hybrid step clamped'); }

// --- small formulas
near(F.evaluation.brier([0.9, 0.2, 0.6], [1, 0, 0]), (0.01 + 0.04 + 0.36) / 3, 1e-12, 'Brier');
near(F.evaluation.iou([0, 0, 2, 2], [1, 1, 3, 3]), 1 / 7, 1e-12, 'IoU');
{ const ap = F.evaluation.averagePrecision([{ image: 1, class: 'a', box: [0, 0, 2, 2], score: 0.9 }, { image: 1, class: 'a', box: [5, 5, 6, 6], score: 0.8 }, { image: 2, class: 'a', box: [0, 0, 1, 1], score: 0.7 }],
    [{ image: 1, class: 'a', box: [0, 0, 2, 2] }, { image: 2, class: 'a', box: [0, 0, 1, 1] }]); near(ap.ap.a, 0.5 * 1 + 0.5 * (2 / 3), 1e-12, 'AP all-point'); }
near(F.finance.weightedAverageCost([{ q: 100, c: 2 }, { q: 50, c: 3.5 }]), 2.5, 1e-12, 'WAC'); ok(F.finance.weightedAverageCost([{ q: 0, c: 1 }]) === null, 'WAC empty null');
near(F.finance.cogs([{ q: 10, c: 2.5 }, { q: 4, c: 3 }]), 37, 1e-12, 'COGS'); near(F.production.fpy(760, 780), 760 / 780, 1e-12, 'FPY'); ok(F.production.fpy(1, 0) === null, 'FPY null');
near(F.dynamics.sec(500, 250), 2, 1e-12, 'SEC'); ok(F.dynamics.sec(5, 0) === null, 'SEC null');
{ const a = F.crop.aquacrop({ wp_star: 17, tr: [2, 3, 0], et0: [4, 5, 0], hi: 0.5 }); near(a.biomass, 17 * (0.5 + 0.6), 1e-12, 'AquaCrop B'); near(a.yield, 0.5 * 17 * 1.1, 1e-12, 'AquaCrop Y'); }
{ const d = F.water.doseVolume({ tank_l: 1000, ec_now: 1.0, ec_target: 2.0, ec_stock: 101 }); near(d.stock_l, 1000 / 99, 1e-12, 'dose volume');
  // check by mixing: (1000*1 + 10*101) / 1010 = 2
  near((1000 * 1 + d.stock_l * 101) / (1000 + d.stock_l), 2, 1e-12, 'dose mixes to target'); }
{ const p = F.water.irrigationPulse({ etc_mm: 2, area_m2: 100, drain_target: 0.2, max_l: 200 }); near(p.unbounded_l, 250, 1e-12, 'pulse'); ok(p.volume_l === 200 && p.bounded, 'pulse bounded'); }
{ const tc = F.quality.telemetryCheck([{ id: 1, t: 0, value: 20 }, { id: 1, t: 0, value: 20 }, { id: 2, t: 1000, value: 50 }, { id: 3, t: 2000, value: 21 }, { id: 4, t: 3000, value: 99 }], { min: 0, max: 60, max_rate: 5, max_age_s: 10, now: 20000 });
  ok(tc.duplicates === 1 && tc.readings[1].flags.indexOf('rate of change') >= 0 && tc.readings[3].flags.indexOf('above range') >= 0 && tc.stale, 'telemetry check ' + JSON.stringify(tc)); }
{ const hi = F.inventory.multiEchelonSim({ stages: [{ base_stock: 100, lead_time: 1 }, { base_stock: 100, lead_time: 2 }], demand: new Array(50).fill(5) }); near(hi.fill_rate, 1, 1e-12, 'multi-echelon ample stock');
  const lo = F.inventory.multiEchelonSim({ stages: [{ base_stock: 0, lead_time: 1 }, { base_stock: 0, lead_time: 1 }], demand: new Array(50).fill(5) }); ok(lo.fill_rate < 0.1, 'multi-echelon no stock ' + lo.fill_rate);
  const mid = F.inventory.multiEchelonSim({ stages: [{ base_stock: 10, lead_time: 1 }, { base_stock: 15, lead_time: 2 }], demand: new Array(200).fill(5) }); near(mid.fill_rate, 1, 0.02, 'multi-echelon base stock covers lead-time demand'); }
{ const X = [], y = []; for (let i = 0; i < 300; i++) { const a = R() * 4, b = R(); X.push([a, b]); y.push(Math.sin(a) + b); } const g = F.call('evaluation.gbt', [X, y, { rounds: 300, lr: 0.1, depth: 3 }]);
  const mse = g.predictions.reduce((s, p, i) => s + (p - y[i]) * (p - y[i]), 0) / y.length; ok(mse < 0.01, 'GBT fits ' + mse); }
assert.strictEqual(fail, 0, msgs.join('; ')); assert.ok(pass > 50);
});

// Second independent review: each case is the reviewer's counter-example, with the answer worked by hand.
test('second-review fixes give the hand-worked answers', function () {
  const thr = (f, m) => assert.throws(f, undefined, m);
  // POQ covers the largest cumulative shortfall in its window: 15 + 3 + 18 - 2 + 7 = 41, and nothing more in P3.
  assert.deepStrictEqual(F.inventory.mrp({ gross: [15, 3, 18, 0, 0], scheduled: [0, 0, 2, 5, 0], safety_stock: 7, lot: 'POQ', periods: 4 }).rows.map(r => r.planned_receipt), [41, 0, 0, 0, 0]);
  // a past-due parent release still needs its components, in period 1: 2 x (100 + 15)
  const ex = F.inventory.mrpExplode({ items: { A: { lead_time: 2 }, C: {} }, bom: [{ parent: 'A', child: 'C', qty: 2 }], demand: { A: [100, 0, 15, 0] } });
  assert.strictEqual(ex.plans.C.rows[0].gross, 230);
  assert.strictEqual(F.inventory.newsvendor({ cu: 3, co: 1, demands: [50, 10, 40, 20, 30] }).q, 40); // smallest d with ECDF >= 0.75
  thr(() => F.inventory.safetyStock({ service_level: 1, sigma: 5, L: 4 }), 'service level 1'); thr(() => F.inventory.safetyStock({ z: 1.65, sigma: 5, L: -1 }), 'L < 0');
  thr(() => F.inventory.mrp({ gross: [1], yield: 0 }), 'yield 0');
  // LP with negative and free lower bounds
  assert.deepStrictEqual(F.supply.lp({ c: [1], lb: [-5], ub: [10] }).x, [-5]);
  const fr = F.supply.lp({ c: [1, 1], A_ub: [[-1, 0], [0, -1]], b_ub: [3, -2], lb: ['-inf', 0] }); assert.ok(Math.abs(fr.objective + 1) < 1e-9, 'free variable');
  assert.deepStrictEqual(F.supply.lp({ c: [-1], lb: ['-inf'], ub: [4] }).x, [4]); assert.strictEqual(F.supply.lp({ c: [1], lb: [2], ub: [1] }).status, 'infeasible');
  assert.deepStrictEqual(F.supply.milp({ c: [1], lb: [-5.5], ub: [3], integer: [0] }).x, [-5]);
  // MPC: a matrix weight is a quadratic form; diagonal matrix = vector weights, off-diagonal terms count
  const f = (x, u) => [0.9 * x[0] + 0.5 * u[0], 0.8 * x[1] + 0.3 * u[1]]; const base = { f: f, x0: [0, 0], r: [1, 1], H: 4, uMin: -3, uMax: 3, u0: [0, 0] };
  const dv = F.control.mpc(Object.assign({}, base, { Q: [2, 1], R: [0.1, 0.2] })), dm = F.control.mpc(Object.assign({}, base, { Q: [[2, 0], [0, 1]], R: [[0.1, 0], [0, 0.2]] }));
  assert.ok(Math.abs(dv.cost - dm.cost) < 1e-9, 'diagonal matrix = vector');
  const off = F.control.mpc(Object.assign({}, base, { Q: [[2, 1.2], [1.2, 1]], R: [[0.1, 0], [0, 0.2]] })); assert.ok(Math.abs(off.cost - dm.cost) > 1e-6, 'off-diagonal Q changes the cost');
  // ridge / logistic: the (1/n)-scaled objective of the reference
  assert.strictEqual(F.evaluation.ridgeFit([[1], [2], [3], [4]], [2, 4, 6, 8], 0.5).alpha, 2); assert.strictEqual(F.evaluation.logisticFit([[1], [2], [3], [4]], [0, 0, 1, 1], 0.25).l2, 2);
  // edge cases
  assert.strictEqual(F.reliability.weibullR(10, 0, 5), null); assert.strictEqual(F.reliability.weibullHazard(10, 2, -1), null); assert.strictEqual(F.reliability.conditionalFailure(10, -1, 2, 50), null);
  assert.strictEqual(F.finance.payback([0, 0]), null); assert.strictEqual(F.finance.payback([100, -50]), 0); assert.ok(Math.abs(F.finance.payback([-100, 50, 60]) - (1 + 50 / 60)) < 1e-12);
  assert.strictEqual(F.dynamics.msd({ m: 0, x: 0, v: 0, dt: 1 }), null); assert.strictEqual(F.dynamics.lumpedThermal({ T: 20, Tamb: 10, R: 0, C: 1 }), null); assert.strictEqual(F.dynamics.tankLevel({ h: 1, A: 0 }), null);
  thr(() => F.forecast.ses([1, 2], 0), 'ses alpha 0'); thr(() => F.signal.ema([1, 2], 1.5), 'ema alpha 1.5');
  // transportation: default shortage penalty is dearer than any real route even with costs above 1e6
  const tp = F.supply.transportation({ supply: [10, 10], demand: [10], cost: [[5e6], [1]] }); assert.deepStrictEqual(tp.x, [[0], [10]]);
  const tp2 = F.supply.transportation({ supply: [10], demand: [10], cost: [[5e6]] }); assert.ok(tp2.feasible, 'a dear route still beats a shortage');
  // strict alarm sequence: active -> condition clears -> stays active until acknowledged -> cleared
  const o = { requireAck: true }; let s = F.alarmStep(null, { hit: true, now: 0 }, o); assert.strictEqual(s.state, 'active');
  s = F.alarmStep(s, { clear: true, now: 1000 }, o); assert.ok(s.state === 'active' && s.returned_to_normal, 'returned to normal, still active');
  s = F.alarmStep(s, { ack: true, now: 2000 }, o); assert.strictEqual(s.state, 'cleared');
  let d = F.alarmStep(F.alarmStep(null, { hit: true, now: 0 }), { clear: true, now: 1000 }); assert.strictEqual(d.state, 'cleared'); // default keeps auto-clear
});
