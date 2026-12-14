'use strict';
/**
 * Training data for the harvest model (analytics/harvest.py): batches SIMULATED with the mechanistic LUE crop model
 * (backend/src/lib/cropModel.js) over varied crops, start dates and greenhouse climates, plus the completed harvests
 * of the database (demo data in a demo install). Writes a CSV: one row per batch, feature columns f_<name> (built by
 * lib/harvestModel.featureRow, the same function used at inference), targets y_kg_m2 and y_days, and source
 * ('sim' or 'db').
 *
 *   GHN_DB_NAME=ghn_wc node backend/scripts/harvest-sim.js --out FILE.csv [--runs 160] [--seed 7]
 *
 * Simulated climate (daily, ~40 deg N, e.g. Liaoning): outdoor DLI 27 +/- 17 mol/m2/d over the year with cloudy-day
 * noise, greenhouse transmission 0.55-0.75 and optional supplementary lighting; mean temperature = crop optimum +
 * a per-run control offset (N(0, 2.5) C; a quarter of the runs are poorly controlled: N(0, 5) C and a 4-9 C day/night swing), summer overheating and winter under-heating scaled by per-run cooling /
 * heating capacity, daily noise; CO2 400-1000 ppm (lower in summer, vents open). Compliance = share of hours (a
 * sinusoidal day/night swing of 2-5 C (poor control 4-9 C) around the daily mean) inside the stage temperature range +/- 2 C, as the CPS
 * compliance counts hours.
 * Harvest date (the crop model has no phenology, so the simulation adds a thermal-time rule): daily development
 * = min(1.3, max(0, T - Tb) / (Topt - Tb)) x (0.75 + 0.25 min(1.2, DLI / DLI target)), Tb = crop minimum - 10 C;
 * harvest when the sum reaches the crop's nominal cycle (mid of cycle_days_min..max), clamped to
 * 0.7 x min .. 1.4 x max days. Yield = crop-model fresh weight at that day, with the LUE varied +/-15 % per run
 * (site differences the inputs do not show); where the crop model has a calibrated LUE for the crop it is the centre.
 */
const fs = require('fs');
const path = require('path');
const db = require('../src/db');
const cm = require('../src/lib/cropModel');
const hm = require('../src/lib/harvestModel');

const arg = function (n, d) { const i = process.argv.indexOf(n); return i > 0 && i + 1 < process.argv.length ? process.argv[i + 1] : d; };
const OUT = path.resolve(arg('--out', path.join(require('os').tmpdir(), 'ghn-harvest-train.csv')));
const RUNS = parseInt(arg('--runs', '160'), 10);
let seed = parseInt(arg('--seed', '7'), 10);
const rnd = function () { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
const gauss = function () { let u = 0, v = 0; while (u === 0) u = rnd(); while (v === 0) v = rnd(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };
const U = function (a, b) { return a + (b - a) * rnd(); };
const ymd = function (d) { return (d instanceof Date ? db.formatDate(d) : String(d)).slice(0, 10); };

function simulateRun(crop, stages, learned) {
  const cd = hm.cropDesc(crop);
  const start = new Date(2024, 0, 1); start.setDate(1 + Math.floor(rnd() * 730));
  const area = Math.pow(10, U(1.7, 3.5));
  const tau = U(0.55, 0.75), lights = rnd() < 0.3 ? U(3, 8) : 0, poor = rnd() < 0.25, offset = (poor ? 5 : 2.5) * gauss(), cool = U(0, 1), heat = U(0, 1);
  const co2base = U(400, 1000), swing = poor ? U(4, 9) : U(2, 5), lueF = 1 + 0.15 * (2 * rnd() - 1);
  const p = cm.paramsOf(crop, learned); p.lue *= lueF;
  const Tb = cd.t_min - 10; const maxDays = Math.round(1.4 * cd.cycle_max), minDays = Math.max(3, Math.round(0.7 * cd.cycle_min));
  const days = []; let dev = 0, harvestDay = maxDays;
  for (let k = 0; k <= maxDays; k++) {
    const d = new Date(start.getTime()); d.setDate(d.getDate() + k);
    const doy = Math.floor((d - new Date(d.getFullYear(), 0, 0)) / 86400000);
    const season = Math.sin(2 * Math.PI * (doy - 80) / 365);
    const outDli = Math.max(3, (27 + 17 * season) * Math.min(1.6, Math.max(0.25, Math.exp(0.35 * gauss()))));
    const dli = outDli * tau + (outDli * tau < cd.dli_target ? Math.min(lights, cd.dli_target - outDli * tau) : 0);
    const t = cd.t_opt + offset + Math.max(0, season) * 6 * cool + Math.min(0, season) * 4 * heat + 1.2 * gauss();
    const co2 = Math.max(380, co2base - Math.max(0, season) * (co2base - 420) * 0.8 + 40 * gauss());
    const st = stages.filter(function (s) { return k >= s.day_start && k <= s.day_end; })[0];
    const lo = st && st.temp_min !== null ? Number(st.temp_min) : cd.t_min, hi = st && st.temp_max !== null ? Number(st.temp_max) : cd.t_max;
    days.push({ day: ymd(d), dli: dli, t: t, co2: co2, lo: lo, hi: hi });
    dev += Math.min(1.3, Math.max(0, t - Tb) / Math.max(1, cd.t_opt - Tb)) * (0.75 + 0.25 * Math.min(1.2, dli / cd.dli_target));
    if (k >= minDays && dev >= cd.cycle_mid) { harvestDay = k; break; }
  }
  const grown = days.slice(0, harvestDay + 1);
  const y = cm.simulate(p, grown).fresh_kg_m2;
  let inH = 0, allH = 0;
  grown.forEach(function (d) { for (let h = 0; h < 24; h++) { const v = d.t + swing * Math.sin(2 * Math.PI * (h - 9) / 24); allH++; if (v >= d.lo - 2 && v <= d.hi + 2) inH++; } });
  const clim = hm.climateSummary(grown);
  return { f: hm.featureRow(crop, ymd(start), area, clim, 100 * inH / allH), kg_m2: y, days: harvestDay };
}

async function main() {
  const crops = await db.query('SELECT id, code, name_en, category, cycle_days_min, cycle_days_max, temp_min, temp_max, dli_target FROM crops WHERE code IN (?) ORDER BY code', [hm.CROP_CODES]);
  const stages = await db.query('SELECT crop_id, seq, day_start, day_end, temp_min, temp_max FROM growth_stages ORDER BY crop_id, seq');
  // LUE calibrated on this site's harvests by the crop model (ml_models kind 'cropmodel'), where there is one
  const cmr = await db.one("SELECT model FROM ml_models WHERE kind='cropmodel' AND status='active' ORDER BY id DESC LIMIT 1");
  let learned = {}; try { learned = cmr ? JSON.parse(cmr.model).crops || {} : {}; } catch (e) { learned = {}; }
  const rows = [];
  crops.forEach(function (c) {
    const st = stages.filter(function (s) { return s.crop_id === c.id; });
    for (let i = 0; i < RUNS; i++) { const r = simulateRun(c, st, learned[c.id]); rows.push({ source: 'sim', crop: c.code, f: r.f, kg_m2: r.kg_m2, days: r.days }); }
  });
  const nSim = rows.length;
  // Completed harvests in the database (demo data in a demo install): features as at inference
  const done = await db.query(hm.BATCH_SQL + "WHERE b.status='completed' AND b.yield_kg > 0 AND b.area_m2 > 0 AND b.harvest_date IS NOT NULL ORDER BY b.harvest_date");
  for (const b of done) {
    const cl = await hm.batchClimate(b, ymd(b.harvest_date), { cps: true });
    const days = Math.round((new Date(ymd(b.harvest_date)) - new Date(ymd(b.start_date))) / 86400000);
    rows.push({ source: 'db', crop: b.code, batch_no: b.batch_no, f: hm.featureRow(b, b.start_date, b.area_m2, cl.summary, cl.compliance), kg_m2: Number(b.yield_kg) / Number(b.area_m2), days: days });
  }
  const demo = await db.one("SELECT svalue FROM settings WHERE skey='system.demo_data'");
  const head = ['source', 'crop', 'batch_no'].concat(hm.FEATURES.map(function (n) { return 'f_' + n; }), ['y_kg_m2', 'y_days']);
  const lines = [head.join(',')].concat(rows.map(function (r) {
    return [r.source, r.crop, r.batch_no || ''].concat(hm.FEATURES.map(function (n) { return +Number(r.f[n]).toFixed(5); }), [+r.kg_m2.toFixed(4), r.days]).join(',');
  }));
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, lines.join('\n') + '\n');
  const meta = { out: OUT, simulated: nSim, db_harvests: rows.length - nSim, db_is_demo: !!(demo && demo.svalue === 'true'), crops: crops.length, calibrated_lue: Object.keys(learned).length, database: require('../src/config').db.database };
  fs.writeFileSync(OUT.replace(/\.csv$/, '') + '.meta.json', JSON.stringify(meta, null, 1));
  console.log(JSON.stringify(meta));
}

main().then(function () { process.exit(0); }).catch(function (e) { console.error(e); process.exit(1); });
