'use strict';
const assert = require('assert');
const { test } = require('../harness');
const F = require('../../src/lib/formulas');

const near = function (a, b, tol, msg) { assert.ok(a !== null && Math.abs(a - b) <= tol, (msg || '') + ' expected ' + b + ' got ' + a); };

// ---------------------------------------------------------------- Greenhouse IIMS reference (section 11 unit tests)
test('IIMS: VPD at 25 °C / 70 % is 0.95 kPa; leaf VPD and dew point', function () {
  near(F.climate.vpd(25, 70), 0.95, 0.005, 'VPD');
  near(F.climate.svp(25), 3.168, 0.001, 'svp');
  near(F.climate.leafVpd(25, 25, 70), 0.95, 0.005, 'leaf VPD at leaf = air');
  assert.ok(F.climate.leafVpd(15, 25, 70) < 0, 'cold leaf -> condensation potential');
  near(F.climate.dewPoint(25, 70), 19.1, 0.1, 'dew point');
  near(F.climate.dewPoint(20, 100), 20, 1e-9, 'saturated air: dew point = T');
  assert.strictEqual(F.climate.dewPoint(20, 0), null);
});
test('IIMS: DLI 300 umol/m2/s for 16 h = 17.28 mol/m2/d; Beer-Lambert; GDD', function () {
  near(F.crop.dli(300, 16 * 3600), 17.28, 1e-9);
  near(F.crop.ipar(100, 3, 0.7), 100 * (1 - Math.exp(-2.1)), 1e-9);
  assert.strictEqual(F.crop.gdd(30, 20, 10), 15); assert.strictEqual(F.crop.gdd(8, 4, 10), 0); assert.strictEqual(F.crop.gdd(40, 30, 10, 30), 20);
});
test('IIMS: zero-flow closed tank conserves mass; dosing adds exactly M dt', function () {
  const r = F.water.tankMassBalance({ V: 1000, C: 800, dt: 3600 });
  assert.strictEqual(r.mass, r.mass_before); assert.strictEqual(r.C, 800); assert.strictEqual(r.V, 1000);
  const d = F.water.tankMassBalance({ V: 1000, C: 800, M: 10, dt: 60 }); near(d.mass - d.mass_before, 600, 1e-9);
  const q = F.water.tankMassBalance({ V: 1000, C: 800, Qin: 2, Cin: 800, Qout: 2, dt: 100 }); near(q.C, 800, 1e-9, 'equal in/out at the same C');
});
test('IIMS: FAO-56 example 18 (Brussels, 6 July): ET0 = 3.9 mm/d', function () {
  const r = F.water.et0({ tmax: 21.5, tmin: 12.3, ea: 1.409, u2: 2.078, Rn: 13.28, G: 0, altitude: 100 });
  near(r.et0, 3.9, 0.05, 'ET0'); near(r.delta, 0.122, 0.002, 'delta'); near(r.gamma, 0.0666, 0.0005, 'gamma');
  near(F.water.etc(1.15, r.et0), 1.15 * r.et0, 1e-12);
});
test('IIMS: EC to 25 °C, pH, drain fraction, water productivity, root-zone balance', function () {
  near(F.water.ec25(2.2, 20), 2.2 / 0.9, 1e-12); near(F.water.ec25(2.0, 25), 2.0, 1e-12);
  near(F.water.ph(1e-6), 6, 1e-12); assert.strictEqual(F.water.ph(0), null);
  assert.strictEqual(F.water.drainFraction(30, 100), 0.3); assert.strictEqual(F.water.drainFraction(5, 0), null);
  assert.strictEqual(F.water.waterProductivity(50, 2), 25);
  const b = F.water.rootZoneBalance({ S0: 50, fc: 60, steps: [{ I: 5, ETc: 4, D: 1 }, { ETc: 6 }] });
  assert.strictEqual(b.S, 44); assert.strictEqual(b.steps[1].depletion, 16);
});
test('IIMS: light response, Farquhar limitation, RUE and partition', function () {
  near(F.crop.lightResponse(0, { phi: 0.05, Amax: 25, theta: 0.7, Rd: 1 }), -1, 1e-9);
  assert.ok(F.crop.lightResponse(2000, { phi: 0.05, Amax: 25, theta: 0.7 }) < 25);
  near(F.crop.lightResponse(400, { phi: 0.05, Amax: 25, theta: 0 }), 20 * 25 / 45, 1e-9, 'rectangular limit');
  const lo = F.crop.farquhar({ Ci: 150, Vcmax: 60, J: 200 }); assert.strictEqual(lo.limiting, 'rubisco');
  const hi = F.crop.farquhar({ Ci: 800, Vcmax: 60, J: 60 }); assert.strictEqual(hi.limiting, 'electron_transport');
  near(F.crop.rueBiomass({ rue: 3, ipar: 10, fT: 0.5 }), 15, 1e-12);
  const p = F.crop.partition(100, { leaf: 0.3, stem: 0.1, root: 0.1, fruit: 0.5 }, 0.05); near(p.fresh_fruit, 1000, 1e-9);
  assert.throws(function () { F.crop.partition(1, { leaf: 0.5, fruit: 0.4 }); });
  let st = { leaf: 60, stem: 40, root: 15, fruit: 0, trusses: 4 }; for (let d = 0; d < 60; d++) st = F.crop.tomgroStep(st, { par: 400, daylength_h: 14, t: 21, co2: 800 }).state;
  assert.ok(st.fruit > 0 && st.leaf > 60, 'TOMSIM/TOMGRO adapter grows fruit and leaves');
});
test('IIMS: heat, moisture and CO2 balances keep their signs; condensation below dew point', function () {
  const h = F.climate.heatBalance({ T: 20, Tout: 0, C: 1e6, U: 4, A: 1000, Qheat: 0 }); assert.ok(h.dTdt < 0); near(h.terms.envelope, -80000, 1e-9);
  const m = F.climate.moistureBalance({ V: 1000, w: 0.012, wout: 0.004, q: 1, E: 0 }); assert.ok(m.dwdt < 0);
  const c = F.climate.co2Balance({ V: 1000, c: F.climate.co2KgM3(800, 20), cout: F.climate.co2KgM3(420, 20), q: 1 }); assert.ok(c.dcdt < 0);
  near(F.climate.co2Ppm(F.climate.co2KgM3(1000, 20), 20), 1000, 1e-6);
  assert.ok(F.climate.condensation({ Ts: 10, T: 20, RH: 80 }).condensing); assert.ok(!F.climate.condensation({ Ts: 19, T: 20, RH: 50 }).condensing);
});
test('IIMS: PID anti-windup stops integral growth at saturation; bumpless transfer', function () {
  const c = F.control.pid({ kp: 2, ki: 1, outMin: 0, outMax: 10 });
  for (let i = 0; i < 100; i++) c.step(100, 0, 1);
  assert.strictEqual(c.step(100, 0, 1), 10); assert.ok(c.state.i <= 10, 'integral clamped');
  let u = 10; for (let i = 0; i < 3; i++) u = c.step(0, 5, 1); assert.ok(u < 10, 'recovers without windup delay');
  const b = F.control.pid({ kp: 1, ki: 0.5, outMin: 0, outMax: 100 }); b.track(40, 20, 20); near(b.step(20, 20, 1), 40, 1e-9, 'bumpless');
});
test('IIMS: MPC tracks a reference within bounds; lighting schedule picks the cheapest hours', function () {
  const r = F.control.mpc({ x0: [15], r: 20, H: 8, f: function (x, u) { return [x[0] + 0.5 * (u - 0.1 * (x[0] - 10))]; }, uMin: 0, uMax: 5, duMax: 5, Q: 1, R: 0.01 });
  assert.ok(r.u > 0 && r.u <= 5 && r.feasible); assert.ok(Math.abs(r.predicted[7][0] - 20) < 1);
  const l = F.control.lightingSchedule({ deficit_mol: 2.88, lamp_ppfd: 200, lamp_kw: 10, tariff: [1, 1, 0.2, 0.2, 0.2, 0.2, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1] });
  assert.deepStrictEqual(l.hours, [2, 3, 4, 5]); near(l.cost, 8, 1e-9);
  const e = F.control.energyCost([10, 20], 0.5, [0.1, 0.2]); assert.strictEqual(e.energy_kwh, 15); near(e.cost, 2.5, 1e-12);
});
test('IIMS: alarm state machine normal -> pending -> active -> acknowledged -> cleared, with debounce', function () {
  const o = { onDelay: 30, offDelay: 10 };
  let s = F.alarmStep(null, { hit: true, now: 0 }, o); assert.strictEqual(s.state, 'pending');
  const spike = F.alarmStep(s, { hit: false, now: 5000 }, o); assert.strictEqual(spike.state, 'normal'); assert.ok(spike.debounced);
  s = F.alarmStep(s, { hit: true, now: 31000 }, o); assert.strictEqual(s.state, 'active'); assert.ok(s.raised);
  s = F.alarmStep(s, { ack: true, now: 32000 }, o); assert.strictEqual(s.state, 'acknowledged');
  s = F.alarmStep(s, { clear: true, now: 40000 }, o); assert.strictEqual(s.state, 'acknowledged');
  s = F.alarmStep(s, { clear: true, now: 51000 }, o); assert.strictEqual(s.state, 'cleared');
  assert.strictEqual(F.alarmStep(null, { hit: true, now: 0 }, { onDelay: 0 }).state, 'active');
});
test('IIMS: Kalman, EnKF and EKF estimate a constant from noisy readings', function () {
  let st = { x: [0], P: [[100]] }; const ys = [5.1, 4.9, 5.2, 4.8, 5.0, 5.05, 4.95];
  ys.forEach(function (y) { st = F.estimation.kalman({ x: st.x, P: st.P, A: [[1]], C: [[1]], Q: [[1e-6]], R: [[0.04]], y: [y] }); });
  near(st.x[0], 5, 0.05); assert.ok(st.P[0][0] < 0.04);
  let ens = []; for (let i = 0; i < 50; i++) ens.push([i / 10]);
  const e = F.estimation.enkf({ ensemble: ens, h: function (x) { return x; }, R: [[0.01]], y: [3], seed: 3 }); near(e.mean[0], 3, 0.2);
  const k = F.estimation.ekf({ x: [1], P: [[10]], f: function (x) { return x; }, h: function (x) { return [x[0] * x[0]]; }, Q: [[0]], R: [[0.01]], y: [4] }); assert.ok(k.x[0] > 1);
});
test('IIMS: WAPE and the forecast metrics; undefined WAPE is null', function () {
  const m = F.forecast.metrics([100, 200, 300], [110, 190, 330]);
  near(m.mae, 50 / 3, 1e-9); near(m.wape, 100 * 50 / 600, 1e-9); near(m.bias, (-10 + 10 - 30) / 3, 1e-9);
  assert.strictEqual(F.forecast.wape([0, 0], [1, 2]), null);
});

// ---------------------------------------------------------------- Eagle ERP/MES/CPS reference (worked examples)
test('Eagle 2: moving average of 100, 120, 110 is 110; SES, Holt, Holt-Winters, Croston, ARIMA', function () {
  assert.strictEqual(F.forecast.movingAverage([100, 120, 110], 3), 110); assert.strictEqual(F.forecast.movingAverage([1], 3), null);
  near(F.forecast.ses([10, 10, 10], 0.3).next, 10, 1e-12);
  const h = F.forecast.holt([1, 2, 3, 4, 5], 0.8, 0.8, 2); near(h.forecast[1], 7, 0.05);
  const season = []; for (let i = 0; i < 24; i++) season.push(10 + [0, 5, -5, 0][i % 4]);
  const hw = F.forecast.holtWinters(season, 4, 0.3, 0.1, 0.3, 4); near(hw.forecast[1], 15, 0.5);
  near(F.forecast.croston([0, 0, 6, 0, 0, 6], 0.1), 2, 0.01);
  const ar = []; let v = 0; const r = F.anomaly && require('../../src/lib/ml').rng(5); for (let i = 0; i < 300; i++) { v = 0.7 * v + (r() - 0.5); ar.push(v + 10); }
  const fit = F.forecast.arima(ar, 1, 0, 0, 3); near(fit.coef.ar[0], 0.7, 0.1, 'AR(1) coefficient');
  const trend = []; for (let i = 0; i < 40; i++) trend.push(5 + 2 * i); const fd = F.forecast.arima(trend, 0, 1, 0, 2); near(fd.forecast[0], 85, 1e-6); near(fd.forecast[1], 87, 1e-6);
  assert.ok(F.forecast.arima(ar, 1, 0, 1, 2).forecast.length === 2);
});
test('Eagle 3: EOQ ~ 566; safety stock rounds up to 30; reorder point 230', function () {
  near(F.inventory.eoq(12000, 40, 3), 565.69, 0.01); assert.strictEqual(Math.round(F.inventory.eoq(12000, 40, 3)), 566);
  const ss = F.inventory.safetyStock({ z: 1.645, sigma: 8, L: 5, round_up: true }); assert.strictEqual(ss, 30);
  assert.strictEqual(F.inventory.reorderPoint(40, 5, ss), 230);
  near(F.inventory.safetyStock({ service_level: 0.95, sigma: 8, L: 5 }), 1.6449 * 8 * Math.sqrt(5), 0.01);
  near(F.inventory.safetyStock({ z: 2, sigma: 10, L: 4, mu: 50, sigma_L: 1 }), 2 * Math.sqrt(400 + 2500), 1e-9);
  assert.strictEqual(F.inventory.inventoryPosition(100, 50, 20), 130);
  near(F.inventory.totalCost(565.685, 12000, 40, 3), 2 * Math.sqrt(12000 * 40 * 3 / 2), 0.01);
  near(F.normInv(0.95), 1.644854, 1e-5);
});
test('Eagle 3: MRP netting with lead-time offset, multi-level explosion, ABC/XYZ, newsvendor, Wagner-Whitin', function () {
  const m = F.inventory.mrp({ gross: [0, 50, 30, 80], on_hand: 60, scheduled: [0, 0, 20, 0], lead_time: 1 });
  assert.deepStrictEqual(m.rows.map(function (r) { return r.net; }), [0, 0, 0, 80]);
  assert.deepStrictEqual(m.rows.map(function (r) { return r.planned_release; }), [0, 0, 80, 0]);
  assert.ok(m.rows.every(function (r) { return r.projected >= 0; }));
  const ex = F.inventory.mrpExplode({ items: { bike: { lead_time: 1 }, wheel: { on_hand: 10, lead_time: 1 } }, bom: [{ parent: 'bike', child: 'wheel', qty: 2 }], demand: { bike: [0, 0, 10] } });
  assert.strictEqual(ex.low_level_codes.wheel, 1); assert.strictEqual(ex.plans.wheel.rows[1].gross, 20); assert.strictEqual(ex.plans.wheel.rows[1].net, 10);
  assert.throws(function () { F.inventory.mrpExplode({ items: {}, bom: [{ parent: 'a', child: 'b', qty: 1 }, { parent: 'b', child: 'a', qty: 1 }], demand: { a: [1] } }); }, /cycle/);
  const abc = F.inventory.abc([{ id: 1, value: 700 }, { id: 2, value: 200 }, { id: 3, value: 60 }, { id: 4, value: 40 }]);
  assert.deepStrictEqual(abc.map(function (x) { return x.class; }), ['A', 'B', 'C', 'C']);
  assert.deepStrictEqual(F.inventory.xyz([{ id: 1, series: [10, 10, 11] }, { id: 2, series: [0, 30, 0, 2] }]).map(function (x) { return x.class; }), ['X', 'Z']);
  const nv = F.inventory.newsvendor({ cu: 3, co: 1, mu: 100, sigma: 20 }); near(nv.critical_fractile, 0.75, 1e-12); near(nv.q, 100 + 0.6745 * 20, 0.01);
  const ww = F.inventory.wagnerWhitin([20, 50, 10, 50, 50], 100, 1); near(ww.cost, 320, 1e-9); assert.strictEqual(ww.lots.reduce(function (a, b) { return a + b; }, 0), 180);
});
test('Eagle 4: transportation optimum and explicit shortage; aggregate plan; supplier score; Dijkstra', function () {
  const t = F.supply.transportation({ supply: [20, 30], demand: [10, 25, 15], cost: [[8, 6, 10], [9, 12, 13]] });
  assert.ok(t.feasible); near(t.cost, 6 * 20 + 9 * 10 + 12 * 5 + 13 * 15, 1e-9, 'optimum by enumeration');
  const s = F.supply.transportation({ supply: [10], demand: [8, 8], cost: [[1, 2]], shortage_penalty: 100 });
  assert.ok(!s.feasible); assert.strictEqual(s.shortage[0] + s.shortage[1], 6);
  const ap = F.supply.aggregatePlan({ demand: [100, 100, 300], capacity_hours: 200, hours_per_unit: 1, prod_cost: 10, hold_cost: 2, backlog_cost: 5 });
  assert.deepStrictEqual(ap.production, [100, 200, 200]); assert.deepStrictEqual(ap.inventory.slice(0, 2), [0, 100]); near(ap.cost, 5000 + 200, 1e-9);
  const bl = F.supply.aggregatePlan({ demand: [300, 100], capacity_hours: 200, prod_cost: 10, hold_cost: 2, backlog_cost: 5 }); assert.deepStrictEqual(bl.backlog.slice(0, 1), [100]);
  const sc = F.supply.supplierScore({ suppliers: [{ id: 'A', price: 10, quality: 0.9 }, { id: 'B', price: 8, quality: 0.8 }], weights: { price: 0.5, quality: 0.5 }, criteria: { price: 'lower' } });
  near(sc[0].score, 0.5, 1e-12);
  const sp = F.supply.shortestPath([{ from: 'a', to: 'b', cost: 1 }, { from: 'b', to: 'c', cost: 1 }, { from: 'a', to: 'c', cost: 5 }], 'a', 'c');
  assert.strictEqual(sp.cost, 2); assert.deepStrictEqual(sp.path, ['a', 'b', 'c']);
});
test('Eagle 5: margins, break-even, working capital, NPV/IRR/ROI, journal invariant', function () {
  near(F.finance.grossMarginPct(1000, 600), 40, 1e-12); assert.strictEqual(F.finance.grossMarginPct(0, 0), null);
  assert.deepStrictEqual(F.finance.contributionMargin(10, 6), { unit: 4, ratio: 0.4 });
  assert.strictEqual(F.finance.breakEven(1000, 10, 6).units, 250); assert.strictEqual(F.finance.breakEven(1000, 6, 6), null);
  near(F.finance.inventoryTurnover(1200, 200), 6, 1e-12); near(F.finance.dio(200, 1200, 365), 60.83, 0.01);
  near(F.finance.ccc(60, 45, 30), 75, 1e-12); assert.strictEqual(F.finance.ccc(null, 45, 30), null); assert.strictEqual(F.finance.dso(10, 0, 365), null);
  near(F.finance.npv(0.1, [-1000, 500, 500, 500]), 243.43, 0.01); near(F.finance.irr([-1000, 500, 500, 500]), 0.2338, 0.0005);
  assert.strictEqual(F.finance.roi(1500, 1000), 50); near(F.finance.payback([-1000, 400, 400, 400]), 2.5, 1e-9);
  assert.ok(F.finance.journalBalanced([{ debit: 100 }, { credit: 60 }, { credit: 40 }]).balanced); assert.ok(!F.finance.journalBalanced([{ debit: 100 }, { credit: 99 }]).balanced);
});
test('Eagle 6: OEE example A 87.50 %, P 92.86 %, Q 97.44 %, OEE 79.17 %; Little, takt, RTY', function () {
  const o = F.production.oee({ ppt: 480, rt: 420, ict: 0.5, total: 780, good: 760 });
  near(o.availability * 100, 87.50, 0.005); near(o.performance * 100, 92.86, 0.005); near(o.quality * 100, 97.44, 0.005); near(o.oee * 100, 79.17, 0.005);
  assert.strictEqual(F.production.oee({ ppt: 0, rt: 0, ict: 1, total: 0, good: 0 }).oee, null);
  assert.strictEqual(F.production.littlesLaw({ throughput: 5, cycle_time: 4 }).wip, 20); assert.strictEqual(F.production.littlesLaw({ wip: 20, throughput: 5 }).cycle_time, 4);
  assert.strictEqual(F.production.takt(480, 240), 2); near(F.production.rty([0.9, 0.95, 0.98]), 0.8379, 1e-4);
});
test('Eagle 7: dispatch rules, critical ratio, tardiness; job shop schedule passes the independent check', function () {
  const jobs = [{ id: 'a', arrival: 0, p: 5, due: 20 }, { id: 'b', arrival: 1, p: 2, due: 6 }, { id: 'c', arrival: 2, p: 3, due: 9 }];
  assert.deepStrictEqual(F.scheduling.dispatch(jobs, 'SPT').map(function (j) { return j.id; }), ['b', 'c', 'a']);
  assert.deepStrictEqual(F.scheduling.dispatch(jobs, 'EDD').map(function (j) { return j.id; }), ['b', 'c', 'a']);
  assert.strictEqual(F.scheduling.criticalRatio(10, 4, 3), 2); assert.strictEqual(F.scheduling.criticalRatio(10, 4, 0), null);
  const ev = F.scheduling.evaluateSequence(F.scheduling.dispatch(jobs, 'FIFO')); assert.strictEqual(ev.makespan, 10); assert.strictEqual(ev.total_tardiness, 1 + 1);
  const js = F.scheduling.jobShop({ jobs: [{ id: 'J1', due: 10, ops: [{ machine: 'M1', p: 3 }, { machine: 'M2', p: 2 }] }, { id: 'J2', due: 8, ops: [{ machine: 'M2', p: 2 }, { machine: 'M1', p: 4 }] }, { id: 'J3', due: 12, ops: [{ machines: ['M1', 'M3'], p: 2 }] }], blocked: { M1: [[3, 4]] }, restarts: 20 });
  assert.deepStrictEqual(js.conflicts, []); assert.strictEqual(js.ops.length, 5); assert.ok(js.makespan >= 7);
});
test('Eagle 8: Cp 1.67 and Cpk 1.33; X-bar limits; DPMO; genealogy BFS with cycle protection', function () {
  near(F.quality.cp(10.10, 9.90, 0.02), 1.67, 0.005); near(F.quality.cpk(10.10, 9.90, 10.02, 0.02), 1.33, 0.005);
  const l = F.quality.xbarLimits(10, 0.2, 4); near(l.ucl, 10.3, 1e-12); near(l.lcl, 9.7, 1e-12);
  near(F.quality.stdev([2, 4, 4, 4, 5, 5, 7, 9]), 2.138, 0.001); assert.strictEqual(F.quality.dpmo(5, 1000, 10), 500);
  assert.ok(F.quality.spcSignals([10, 10.5, 9], l).some(function (s) { return s.rule === 'beyond_3_sigma'; }));
  const g = F.quality.genealogy([{ from: 'seed1', to: 'batch1' }, { from: 'batch1', to: 'lot1' }, { from: 'lot1', to: 'ship1' }, { from: 'ship1', to: 'seed1' }], 'seed1', 'down');
  assert.deepStrictEqual(g.lots.map(function (x) { return x.lot; }), ['batch1', 'lot1', 'ship1']); assert.ok(g.cycle_detected);
  assert.deepStrictEqual(F.quality.genealogy([{ from: 's', to: 'b' }], 'b', 'up').lots.map(function (x) { return x.lot; }), ['s']);
});
test('Eagle 9: MTBF, MTTR, availability, Weibull survival/hazard and fit, expected cost, RUL', function () {
  assert.strictEqual(F.reliability.mtbf(1000, 4), 250); assert.strictEqual(F.reliability.mtbf(1000, 0), null);
  assert.strictEqual(F.reliability.mttr(20, 4), 5); near(F.reliability.availability(250, 5), 250 / 255, 1e-12);
  near(F.reliability.weibullR(100, 1, 100), Math.exp(-1), 1e-12); near(F.reliability.weibullHazard(50, 1, 100), 0.01, 1e-12);
  assert.ok(F.reliability.weibullHazard(200, 2, 100) > F.reliability.weibullHazard(100, 2, 100));
  const r = require('../../src/lib/ml').rng(11); const data = []; for (let i = 0; i < 400; i++) data.push({ t: 1000 * Math.pow(-Math.log(1 - r()), 1 / 2.5), failed: true });
  const fit = F.reliability.weibullFit(data); near(fit.beta, 2.5, 0.3); near(fit.eta, 1000, 60); assert.ok(/wear-out/.test(fit.trend));
  assert.strictEqual(F.reliability.expectedFailureCost(0.1, 5000), 500);
  const rul = F.reliability.rulLinear([{ t: 0, value: 1 }, { t: 10, value: 2 }, { t: 20, value: 3 }], 5); near(rul.rul, 20, 1e-6);
});
test('Eagle 10: RMS, DFT = FFT, dominant frequency, EMA residual, state space', function () {
  near(F.signal.rms([3, -3, 3, -3]), 3, 1e-12);
  const x = []; for (let n = 0; n < 64; n++) x.push(Math.sin(2 * Math.PI * 5 * n / 64)); near(F.signal.dominantFrequency(x, 64), 5, 1e-9);
  const d = F.signal.dft(x.slice(0, 16)), f = F.signal.fft(x.slice(0, 16)); d.forEach(function (v, k) { near(v.mag, f[k].mag, 1e-9); });
  const e = F.signal.ema([0, 10, 10], 0.5); assert.deepStrictEqual(e.smoothed, [0, 5, 7.5]); assert.deepStrictEqual(e.residual, [0, 5, 2.5]);
  const ss = F.signal.stateSpace({ A: [[1]], B: [[1]], C: [[2]], x0: [0], u: [1, 1, 1] }); assert.deepStrictEqual(ss.y.map(function (y) { return y[0]; }), [0, 2, 4]);
});
test('Eagle 11: dynamics, three-phase power, energy and system identification', function () {
  let s = { x: 1, v: 0 }; for (let i = 0; i < 20000; i++) s = F.dynamics.msd({ m: 1, b: 0.5, k: 4, x: s.x, v: s.v, dt: 0.001 }); assert.ok(Math.abs(s.x) < 0.02, 'damped');
  const th = F.dynamics.lumpedThermal({ C: 1000, R: 0.5, P: 100, T: 20, Tamb: 20, dt: 1 }); assert.strictEqual(th.steady_T, 70); assert.strictEqual(th.tau_s, 500);
  assert.strictEqual(F.dynamics.tankLevel({ A: 2, h: 0.01, qin: 0, qout: 1, dt: 1 }).h, 0);
  near(F.dynamics.threePhase(400, 10, 0.9).P, Math.sqrt(3) * 400 * 10 * 0.9, 1e-9);
  assert.strictEqual(F.dynamics.energyKwh([1000, 1000], 1800), 1); assert.strictEqual(F.dynamics.efficiency(90, 0), null);
  const u = [], y = [0]; for (let t = 0; t < 200; t++) { u.push(Math.sin(t / 3)); if (t) y.push(0.8 * y[t - 1] + 0.5 * u[t - 1]); }
  const a = F.dynamics.arx(u, y, 1, 1); near(a.a[0], 0.8, 1e-4); near(a.b[0], 0.5, 1e-4);
  const r = F.dynamics.rls(2, 1); for (let t = 1; t < 200; t++) r.update([y[t - 1], u[t - 1]], y[t]); near(r.state.theta[0], 0.8, 1e-3);
});
test('Eagle 13: z-score, Mahalanobis, autoencoder and isolation forest flag an outlier; DES obeys Little', function () {
  assert.strictEqual(F.anomaly.zScore(13, 10, 1), 3); assert.strictEqual(F.anomaly.zScore(1, 1, 0), null);
  near(F.anomaly.mahalanobis([2, 0], [0, 0], [[4, 0], [0, 1]]), 1, 1e-12);
  const r = require('../../src/lib/ml').rng(2); const X = []; for (let i = 0; i < 300; i++) { const a = r() * 10; X.push([a, 2 * a + (r() - 0.5) * 0.2, r()]); }
  const ae = F.anomaly.autoencoderFit(X, 2); assert.ok(F.anomaly.autoencoderScore(ae, [5, -10, 0.5]) > ae.threshold);
  const iso = F.anomaly.isolationForestFit(X, { seed: 4 }); assert.ok(F.anomaly.isolationForestScore(iso, [50, -40, 5]) > F.anomaly.isolationForestScore(iso, X[0]));
  const sim = F.anomaly.des({ arrival_rate: 0.8, stations: [{ servers: 1, service: { dist: 'exp', mean: 1 } }], horizon: 20000, warmup: 1000, replications: 3, seed: 9 });
  near(sim.wip, sim.throughput * sim.cycle_time, 0.05 * sim.wip, 'Little'); near(sim.wip, 4, 0.8, 'M/M/1 L = rho/(1-rho)'); near(sim.utilisation[0], 0.8, 0.03);
});
test('Eagle 15: precision, recall, F1, accuracy (undefined -> null); PSI', function () {
  const c = F.evaluation.classification({ tp: 8, fp: 2, fn: 4, tn: 86 }); near(c.precision, 0.8, 1e-12); near(c.recall, 8 / 12, 1e-12); near(c.f1, 2 * 0.8 * (8 / 12) / (0.8 + 8 / 12), 1e-12); near(c.accuracy, 0.94, 1e-12);
  assert.strictEqual(F.evaluation.classification({ tp: 0, fp: 0, fn: 3, tn: 5 }).precision, null);
  assert.strictEqual(F.evaluation.psi([0.5, 0.5], [0.5, 0.5]), 0); near(F.evaluation.psi([0.5, 0.5], [0.4, 0.6]), 0.1 * Math.log(1.2) - 0.1 * Math.log(0.8), 1e-12);
  const ref = [], cur = []; for (let i = 0; i < 1000; i++) { ref.push(i % 100); cur.push((i % 100) + 40); }
  assert.strictEqual(F.evaluation.psiSamples(ref, cur).level, 'significant shift');
  near(F.evaluation.logistic(0, [1], [0]), 0.5, 1e-12);
});
test('catalog: every listed formula is callable by name', function () {
  const l = F.list(); assert.ok(l.length > 120); assert.strictEqual(F.call('climate.vpd', [25, 70]).toFixed(2), '0.95');
  assert.strictEqual(F.call('production.oee', [{ ppt: 480, rt: 420, ict: 0.5, total: 780, good: 760 }]).oee.toFixed(4), '0.7917');
  assert.throws(function () { F.call('nope.nothing', []); });
});

// ---------------------------------------------------------------- correctness review fixes (both references)
test('aggregate plan keeps every balance equation: I0 is always used, shortfall is backlog until the horizon end', function () {
  const a = F.supply.aggregatePlan({ demand: [0, 5, 1], capacity_hours: 5, hours_per_unit: 1, prod_cost: 1, hold_cost: 2, backlog_cost: 3, I0: 1 });
  assert.strictEqual(a.initial_used, 1); assert.strictEqual(a.cost, 7); assert.deepStrictEqual(a.inventory, [1, 0, 0]);
  const b = F.supply.aggregatePlan({ demand: [5, 5, 6], capacity_hours: 2, hours_per_unit: 1, prod_cost: 1, hold_cost: 2, backlog_cost: 4, I0: 2, lost_penalty: 1000 });
  assert.deepStrictEqual(b.lost, [0, 0, 8]); assert.deepStrictEqual(b.backlog, [1, 4, 8]); assert.strictEqual(b.cost, 8058);
  // brute force over integer plans: N_t = N_t-1 + p_t - d_t, cost Σ cp p + ch I + cb B + pen B_T
  let seed = 7; const R = function (n) { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  for (let i = 0; i < 60; i++) {
    const o = { demand: [R(7), R(7), R(7), R(7)], capacity_hours: R(6), hours_per_unit: 1, prod_cost: R(4), hold_cost: R(4), backlog_cost: R(5), I0: R(5), lost_penalty: 50 + R(100) };
    let best = Infinity; (function rec(t, N, c) { if (t === 4) { best = Math.min(best, c + o.lost_penalty * Math.max(0, -N)); return; } for (let p = 0; p <= o.capacity_hours; p++) { const n = N + p - o.demand[t]; rec(t + 1, n, c + o.prod_cost * p + o.hold_cost * Math.max(n, 0) + o.backlog_cost * Math.max(-n, 0)); } })(0, o.I0, 0);
    assert.strictEqual(F.supply.aggregatePlan(o).cost, best, JSON.stringify(o));
  }
});
test('MPC: R weights the change in command (references), Ru the command itself; output map y = Cx', function () {
  const f = function (x, u) { return [x[0] + u]; };
  near(F.control.mpc({ f: f, x0: [0], r: 1, H: 5, Q: 1, R: 1, u0: 0, uMin: -5, uMax: 5, iters: 200 }).u, 0.480, 0.002);
  near(F.control.mpc({ f: f, x0: [0], r: 1, H: 5, Q: 1, Ru: 1, u0: 0, uMin: -5, uMax: 5, iters: 200 }).u, 0.618, 0.002);
  const y = F.call('control.mpcLinear', [{ A: [[1, 0], [0, 1]], B: [[1], [0]], C: [[2, 0]], x0: [0, 0], r: 2, H: 4, Q: 1, R: 0.001, u0: 0, uMin: -5, uMax: 5 }]);
  near(y.predicted[3][0], 1, 0.01, 'tracks y = 2 x1 = 2');
});
test('POQ counts every scheduled receipt in its window; undefined results are null, never NaN or Infinity', function () {
  assert.strictEqual(F.inventory.mrp({ gross: [10, 40, 10, 0, 30, 40], scheduled: [0, 0, 25, 0, 0, 0], on_hand: 20, lot: 'POQ', periods: 3, lead_time: 0 }).rows[1].planned_receipt, 30);
  assert.strictEqual(F.inventory.newsvendor({ cu: 1, co: 0, mu: 100, sigma: 20 }).q, null);
  assert.strictEqual(F.quality.pChart(0.1, 0), null); assert.strictEqual(F.quality.xbarLimits(10, 1, 0), null);
  assert.strictEqual(F.finance.npv(-1, [-100, 50]), null); assert.strictEqual(F.quality.cp(10.1, 9.9, -0.02), null);
  assert.strictEqual(F.reliability.conditionalFailure(1000, 10, 3, 10), 1); near(F.reliability.conditionalFailure(0, 30, 1, 100), 1 - Math.exp(-0.3), 1e-12);
  assert.strictEqual(F.climate.heatBalance({ T: 20, Tout: 10, C: 0, U: 5, A: 100 }).dTdt, null);
  assert.strictEqual(F.climate.moistureBalance({ V: 0, w: 0.01, wout: 0.005, q: 1 }).dwdt, null);
  assert.strictEqual(F.climate.co2Balance({ V: 0, c: 0.001, cout: 0.0007, q: 1 }).dcdt, null);
  assert.deepStrictEqual(F.control.pidSeries({ kp: 1, dt: 0, series: [[1, 0], [1, 0.5]] }), [0, 0]);
});
test('condensation flux is positive exactly when the surface is below the dew point', function () {
  const td = F.climate.dewPoint(25, 70);
  [td - 0.05, td - 0.5, td - 5].forEach(function (Ts) { const c = F.climate.condensation({ Ts: Ts, T: 25, RH: 70 }); assert.ok(c.condensing && c.flux_kg_s > 0, 'Ts ' + Ts); });
  const above = F.climate.condensation({ Ts: td + 0.05, T: 25, RH: 70 }); assert.ok(!above.condensing && above.flux_kg_s === 0);
});
