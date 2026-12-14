'use strict';
/**
 * Mechanistic crop model (light-use efficiency), complementing the data-driven yield model in lib/ai.js.
 *
 * Daily step for a batch, driven by the greenhouse's daily climate (climate_daily: DLI, mean temperature, mean CO2):
 *   intercepted PAR  I   = DLI x (1 - exp(-k x LAI))                         mol/m2/d   (Beer's law)
 *   gross assimilate G   = LUE x I x f(T) x f(CO2)                           g DM/m2/d
 *   respiration      R   = r25 x DM x 2^((T - 25) / 10)                      g DM/m2/d  (Q10 = 2)
 *   dry matter       DM += max(0, G - R)
 *   leaf area        LAI += SLA x leaf share x (G - R) x (1 - LAI / LAImax)
 *   fresh yield          = DM x harvest index / dry-matter content            kg/m2
 * f(T) is 1 inside the crop's (stage's) temperature range and falls linearly to 0 at 6 C below / 8 C above it;
 * f(CO2) = 1 + 0.35 ln(CO2 / 400), bounded 0.7-1.35 (CO2 fertilisation, saturating).
 *
 * LUE (g DM per mol intercepted PAR) is the parameter that differs most between sites; it is calibrated per crop to
 * the completed batches' harvests (golden-section search on the mean absolute percentage error) and replaces the
 * literature default only if it lowers that error by MARGIN; the result is stored in the model registry (ml_models kind
 * 'cropmodel', algorithm 'lue'). A crop needs at least 3 harvests with climate data. The other parameters are textbook
 * values per crop type.
 */
const db = require('../db');
const ml = require('./ml');

const DAY = 86400000;
const MARGIN = 0.05; // a calibrated LUE must lower the in-sample MAPE by at least 5 % (relative) to replace the default
const ymd = function (v) { return v ? (v instanceof Date ? db.formatDate(v) : String(v)).slice(0, 10) : null; };
const addDays = function (d, n) { const t = new Date(ymd(d) + 'T00:00:00'); t.setDate(t.getDate() + n); return db.formatDate(t).slice(0, 10); };
const daysBetween = function (a, b) { return Math.round((new Date(ymd(b) + 'T00:00:00') - new Date(ymd(a) + 'T00:00:00')) / DAY); };
const num = function (v) { return v === null || v === undefined || v === '' ? null : Number(v); };
const round = function (v, d) { if (v === null || v === undefined || !isFinite(v)) return null; const f = Math.pow(10, d === undefined ? 2 : d); return Math.round(v * f) / f; };

/** Parameters: k extinction, lai0 initial LAI, laimax, sla m2/g, leaf share of growth, hi harvest index, dmc dry-matter content, lue g/mol, r25 respiration /d. */
const BASE = { k: 0.7, lai0: 0.1, laimax: 3.5, sla: 0.025, leaf: 0.45, hi: 0.55, dmc: 0.07, lue: 0.6, r25: 0.012 };
const BY_CODE = {
  'CR-001': { hi: 1, dmc: 0.18, laimax: 3, lai0: 0.05 },          // rice nursery: whole seedling sold
  'CR-002': { hi: 0.6, dmc: 0.055, laimax: 3.5, lue: 0.65 },      // tomato
  'CR-003': { hi: 0.6, dmc: 0.04, laimax: 3.5, lue: 0.65 },       // cucumber
  'CR-004': { hi: 0.85, dmc: 0.05, laimax: 4, sla: 0.035, leaf: 0.7, lue: 0.55 }, // lettuce
  'CR-005': { hi: 0.5, dmc: 0.08, laimax: 3 },                    // pepper
  'CR-006': { hi: 0.45, dmc: 0.1, laimax: 2.5 },                  // strawberry
  'CR-007': { hi: 0.55, dmc: 0.09, laimax: 3 },                   // melon
  'CR-008': { hi: 0.5, dmc: 0.2, laimax: 3 },                     // rose (stems)
  'CR-009': { hi: 0.55, dmc: 0.15, laimax: 3 },                   // chrysanthemum (stems)
  'CR-010': { hi: 1, dmc: 0.08, laimax: 2.5, lai0: 0.05 },        // vegetable seedlings
  'CR-011': { hi: 1, dmc: 0.09, laimax: 2.5, lai0: 0.05 },        // flower seedlings
  'CR-012': { hi: 1, dmc: 0.06, laimax: 2, lai0: 0.2, sla: 0.04, leaf: 0.8 } // microgreens
};
const BY_CATEGORY = { seedlings: { hi: 1, dmc: 0.08, lai0: 0.05 }, flowers: { hi: 0.5, dmc: 0.17 }, fruits: { hi: 0.5, dmc: 0.09 } };
function paramsOf(crop, learned) {
  const p = Object.assign({}, BASE, BY_CATEGORY[crop.category] || {}, BY_CODE[crop.crop_code || crop.code] || {});
  if (learned && learned.lue) p.lue = learned.lue;
  return p;
}

function fT(t, lo, hi) {
  if (t === null || lo === null || hi === null) return 1;
  if (t >= lo && t <= hi) return 1;
  if (t < lo) return Math.max(0, 1 - (lo - t) / 6);
  return Math.max(0, 1 - (t - hi) / 8);
}
function fCO2(c) { return c === null || c === undefined || !(c > 0) ? 1 : Math.max(0.7, Math.min(1.35, 1 + 0.35 * Math.log(c / 400))); }

/**
 * Run the model over days [{day, dli, t, co2, lo, hi}] (lo/hi: temperature range that day). Returns the state
 * after the last day and the daily series. Missing inputs must be filled by the caller.
 */
function simulate(p, days, init) {
  let dm = init ? init.dm : 0.5, lai = init ? init.lai : p.lai0; const series = [];
  for (const d of days) {
    const I = Math.max(0, d.dli) * (1 - Math.exp(-p.k * lai));
    const ft = fT(d.t, d.lo, d.hi); const fc = fCO2(d.co2);
    const G = p.lue * I * ft * fc;
    const R = p.r25 * dm * Math.pow(2, ((d.t === null ? 20 : d.t) - 25) / 10);
    const net = Math.max(0, G - R);
    dm += net;
    lai = Math.min(p.laimax, lai + p.sla * p.leaf * net * Math.max(0, 1 - lai / p.laimax));
    series.push({ day: d.day, dli: round(d.dli, 2), par_int: round(I, 2), f_t: round(ft, 2), f_co2: round(fc, 3), gross: round(G, 2), dm: round(dm, 1), lai: round(lai, 2), measured: !!d.measured });
  }
  return { dm: dm, lai: lai, fresh_kg_m2: dm * p.hi / p.dmc / 1000, series: series };
}

/** Daily fresh-weight growth (kg/m2/d) of a canopy at LAI and DM under one day's climate (scenario / optimiser use). */
function dailyGain(p, state, d) {
  const r = simulate(p, [d], state);
  return { kg_m2: Math.max(0, (r.dm - state.dm) * p.hi / p.dmc / 1000), state: { dm: r.dm, lai: r.lai } };
}

async function loadClimate(ghIds, from, to) {
  if (!ghIds.length) return {};
  const rows = await db.query('SELECT greenhouse_id, day, dli, t_mean, co2_mean, hours FROM climate_daily WHERE greenhouse_id IN (?) AND day BETWEEN ? AND ? ORDER BY day', [ghIds, from, to]);
  const by = {}; rows.forEach(function (r) { (by[r.greenhouse_id] = by[r.greenhouse_id] || {})[ymd(r.day)] = r; });
  return by;
}

/**
 * Daily inputs of a batch from start to end: measured days from climate_daily (a day needs >= 12 hours), other days
 * filled with the mean of the measured ones (else the crop's optimum temperature and the stage DLI target).
 */
function batchDays(b, climate, stages, end) {
  const start = ymd(b.start_date); const n = Math.max(0, daysBetween(start, end));
  const cl = climate[b.greenhouse_id] || {};
  const known = Object.keys(cl).filter(function (d) { return d >= start && d <= end && Number(cl[d].hours) >= 12 && cl[d].dli !== null && cl[d].t_mean !== null; }).map(function (d) { return cl[d]; });
  const fillT = known.length ? ml.mean(known.map(function (x) { return Number(x.t_mean); })) : ((num(b.temp_min) || 18) + (num(b.temp_max) || 26)) / 2;
  const fillCo2 = known.filter(function (x) { return x.co2_mean !== null; }).length ? ml.mean(known.filter(function (x) { return x.co2_mean !== null; }).map(function (x) { return Number(x.co2_mean); })) : null;
  const days = [];
  for (let k = 0; k <= n; k++) {
    const day = addDays(start, k); const x = cl[day];
    const st = stages.filter(function (s) { return s.crop_id === b.crop_id && k >= s.day_start && k <= s.day_end; })[0];
    const lo = num(st && st.temp_min !== null ? st.temp_min : b.temp_min), hi = num(st && st.temp_max !== null ? st.temp_max : b.temp_max);
    const fillDli = known.length ? ml.mean(known.map(function (y) { return Number(y.dli); })) : (num(st && st.dli_target) || num(b.dli_target) || 12);
    const ok = x && Number(x.hours) >= 12 && x.dli !== null && x.t_mean !== null;
    days.push({ day: day, dli: ok ? Number(x.dli) : fillDli, t: ok ? Number(x.t_mean) : fillT, co2: ok && x.co2_mean !== null ? Number(x.co2_mean) : fillCo2, lo: lo, hi: hi, measured: !!ok });
  }
  return days;
}

const SQL = 'SELECT b.id, b.batch_no, b.greenhouse_id, b.start_date, b.harvest_date, b.area_m2, b.yield_kg, b.status, c.id AS crop_id, c.code AS crop_code, c.name_en AS crop_name, c.name_zh AS crop_name_zh, ' +
  'c.category, c.temp_min, c.temp_max, c.dli_target, c.cycle_days_min, c.cycle_days_max, g.code AS greenhouse_code FROM batches b JOIN crops c ON c.id=b.crop_id JOIN greenhouses g ON g.id=b.greenhouse_id ';

async function stagesOf(cropIds) {
  return cropIds.length ? db.query('SELECT crop_id, seq, name, day_start, day_end, temp_min, temp_max, dli_target FROM growth_stages WHERE crop_id IN (?) ORDER BY crop_id, seq', [cropIds]) : [];
}
async function activeModel() {
  const r = await db.one("SELECT id, version, model, metrics, trained_at, demo_data FROM ml_models WHERE kind='cropmodel' AND status='active' ORDER BY id DESC LIMIT 1");
  if (!r) return null;
  try { return { id: r.id, version: r.version, crops: JSON.parse(r.model).crops || {}, metrics: r.metrics ? JSON.parse(r.metrics) : null, trained_at: r.trained_at, demo_data: !!r.demo_data }; } catch (e) { return null; }
}

/** Golden-section minimisation of f on [a, b]. */
function golden(f, a, b, iters) {
  const g = (Math.sqrt(5) - 1) / 2; let c = b - g * (b - a), d = a + g * (b - a), fc = f(c), fd = f(d);
  for (let i = 0; i < (iters || 40); i++) {
    if (fc < fd) { b = d; d = c; fd = fc; c = b - g * (b - a); fc = f(c); } else { a = c; c = d; fc = fd; d = a + g * (b - a); fd = f(d); }
  }
  return (a + b) / 2;
}

/** Calibrate LUE per crop on completed harvests (>= 3 with >= 50 % measured climate days). */
async function calibrate(opts) {
  opts = opts || {};
  const rows = await db.query(SQL + "WHERE b.status='completed' AND b.yield_kg > 0 AND b.area_m2 > 0 AND b.harvest_date IS NOT NULL AND b.harvest_date >= DATE_SUB(CURDATE(), INTERVAL 800 DAY)");
  const climate = await loadClimate(Array.from(new Set(rows.map(function (b) { return b.greenhouse_id; }))), rows.length ? ymd(rows.reduce(function (m, b) { return ymd(b.start_date) < m ? ymd(b.start_date) : m; }, '9999')) : db.today(), db.today());
  const stages = await stagesOf(Array.from(new Set(rows.map(function (b) { return b.crop_id; }))));
  const by = {};
  rows.forEach(function (b) {
    const days = batchDays(b, climate, stages, ymd(b.harvest_date));
    const measured = days.filter(function (d) { return d.measured; }).length;
    if (days.length < 3 || measured < days.length * 0.5) return;
    (by[b.crop_id] = by[b.crop_id] || { crop: b, items: [] }).items.push({ days: days, obs: Number(b.yield_kg) / Number(b.area_m2), batch_no: b.batch_no });
  });
  const crops = {}; const errs = [];
  Object.keys(by).forEach(function (cid) {
    const g = by[cid]; if (g.items.length < 3) return;
    const p0 = paramsOf(g.crop);
    // Minimise the error that is reported (mean absolute percentage error), then keep the calibrated LUE only if it
    // beats the literature value by the promotion margin - the same champion / challenger rule as the learned models.
    const errsOf = function (lue) { const p = Object.assign({}, p0, { lue: lue }); return g.items.map(function (it) { const y = simulate(p, it.days).fresh_kg_m2; return { abs: Math.abs(y - it.obs), pct: Math.abs(y - it.obs) / it.obs }; }); };
    const mape = function (es) { return ml.mean(es.map(function (x) { return x.pct; })); };
    const lue = golden(function (v) { return mape(errsOf(v)); }, 0.05, 4, 45);
    const e = errsOf(lue), e0 = errsOf(p0.lue);
    const better = mape(e) < (1 - MARGIN) * mape(e0);
    const use = better ? e : e0;
    crops[cid] = { code: g.crop.crop_code, name: g.crop.crop_name, lue: better ? round(lue, 4) : null, lue_fitted: round(lue, 4), lue_default: p0.lue, calibrated: better, n: g.items.length,
      mae: round(ml.mean(use.map(function (x) { return x.abs; })), 3), mape: round(100 * mape(use), 1), mape_fitted: round(100 * mape(e), 1), mape_default: round(100 * mape(e0), 1) };
    use.forEach(function (x) { errs.push(x.pct); });
  });
  if (!Object.keys(crops).length) return { skipped: 'no crop has 3 completed harvests with at least 50 % measured climate days; the literature LUE stays in use', harvests: rows.length, usable: Object.keys(by).reduce(function (s, k) { return s + by[k].items.length; }, 0) };
  const vr = await db.one("SELECT MAX(version) AS v FROM ml_models WHERE kind='cropmodel'"); const version = (vr && vr.v ? Number(vr.v) : 0) + 1;
  const demo = await db.one("SELECT svalue FROM settings WHERE skey='system.demo_data'");
  const metrics = { crops: Object.keys(crops).length, test: { mape: errs.length ? round(100 * ml.mean(errs), 1) : null }, note: 'in-sample: one parameter (LUE) per crop' };
  const n = Object.keys(crops).reduce(function (s, k) { return s + crops[k].n; }, 0);
  const ins = await db.query("INSERT INTO ml_models (kind, version, algorithm, status, trigger_type, reason, n_train, n_test, metrics, model, data_from, data_to, demo_data, trained_by, trained_at, activated_at) VALUES ('cropmodel',?,'lue','active',?,?,?,0,?,?,?,?,?,?,NOW(),NOW())",
    [version, opts.trigger || 'manual', (opts.reason || 'LUE calibration').slice(0, 255), n, JSON.stringify(metrics), JSON.stringify({ crops: crops, base: BASE }), rows.length ? ymd(rows[0].start_date) : null, db.today(), demo && demo.svalue === 'true' ? 1 : 0, opts.userId || null]);
  await db.query("UPDATE ml_models SET status='retired' WHERE kind='cropmodel' AND status='active' AND id<>?", [ins.insertId]);
  return { id: ins.insertId, version: version, crops: crops, metrics: metrics };
}

/**
 * Crop model of the growing batches: dry matter and LAI to date from the measured climate, and the fresh yield at
 * the planned harvest (remaining days at the mean of the last 14 days). Compared with the data-driven yield model.
 */
async function growing(batchId) {
  const rows = await db.query(SQL + "WHERE b.status IN ('in_progress','on_hold') AND b.start_date <= ?" + (batchId ? ' AND b.id=?' : '') + ' ORDER BY b.start_date', batchId ? [db.today(), batchId] : [db.today()]);
  if (!rows.length) return { model: await activeModel(), rows: [] };
  const today = db.today(); const m = await activeModel();
  const climate = await loadClimate(Array.from(new Set(rows.map(function (b) { return b.greenhouse_id; }))), rows.reduce(function (a, b) { return ymd(b.start_date) < a ? ymd(b.start_date) : a; }, today), today);
  const stages = await stagesOf(Array.from(new Set(rows.map(function (b) { return b.crop_id; }))));
  const ml1 = await db.query("SELECT p.batch_id, p.predicted FROM ml_predictions p JOIN ml_models mm ON mm.id=p.model_id WHERE p.kind='yield' AND mm.status='active' AND p.batch_id IN (?) ORDER BY p.id", [rows.map(function (b) { return b.id; })]);
  const dd = {}; ml1.forEach(function (x) { dd[x.batch_id] = Number(x.predicted); });
  const out = rows.map(function (b) {
    const learned = m && m.crops[b.crop_id]; const p = paramsOf(b, learned);
    const days = batchDays(b, climate, stages, today);
    const now = simulate(p, days);
    const planned = b.harvest_date ? ymd(b.harvest_date) : addDays(ymd(b.start_date), Math.round(((num(b.cycle_days_min) || 30) + (num(b.cycle_days_max) || 40)) / 2));
    const last = days.slice(-14);
    const proj = [];
    for (let k = 1; k <= Math.max(0, daysBetween(today, planned)); k++) {
      const dayIdx = days.length - 1 + k; const day = addDays(today, k);
      const st = stages.filter(function (s) { return s.crop_id === b.crop_id && dayIdx >= s.day_start && dayIdx <= s.day_end; })[0];
      proj.push({ day: day, dli: ml.mean(last.map(function (x) { return x.dli; })), t: ml.mean(last.map(function (x) { return x.t; })), co2: last[0] && last[0].co2 !== null ? ml.mean(last.filter(function (x) { return x.co2 !== null; }).map(function (x) { return x.co2; })) : null,
        lo: num(st && st.temp_min !== null ? st.temp_min : b.temp_min), hi: num(st && st.temp_max !== null ? st.temp_max : b.temp_max), measured: false });
    }
    const end = simulate(p, proj, { dm: now.dm, lai: now.lai });
    const measured = days.filter(function (d) { return d.measured; });
    const stress = { f_t: round(ml.mean(now.series.map(function (x) { return x.f_t; })), 2), f_co2: round(ml.mean(now.series.map(function (x) { return x.f_co2; })), 3), dli: round(ml.mean(days.map(function (x) { return x.dli; })), 1) };
    return { batch_id: b.id, batch_no: b.batch_no, crop_id: b.crop_id, crop_code: b.crop_code, crop_name: b.crop_name, crop_name_zh: b.crop_name_zh, greenhouse_id: b.greenhouse_id, greenhouse_code: b.greenhouse_code,
      area_m2: num(b.area_m2), days: days.length - 1, measured_days: measured.length, lue: round(p.lue, 3), lue_source: learned && learned.lue ? 'calibrated' : 'default',
      dm_g_m2: round(now.dm, 1), lai: round(now.lai, 2), fresh_now_kg_m2: round(now.fresh_kg_m2, 2), planned_harvest: planned,
      predicted_kg_m2: round(end.fresh_kg_m2, 2), predicted_kg: num(b.area_m2) ? round(end.fresh_kg_m2 * Number(b.area_m2), 1) : null,
      data_model_kg_m2: dd[b.id] !== undefined ? round(dd[b.id], 2) : null, stress: stress, series: now.series.slice(-60), state: { dm: now.dm, lai: now.lai }, params: p };
  });
  return { model: m ? { version: m.version, metrics: m.metrics, crops: m.crops, trained_at: m.trained_at, demo_data: m.demo_data } : null, rows: out };
}

module.exports = { BASE: BASE, paramsOf: paramsOf, fT: fT, fCO2: fCO2, simulate: simulate, dailyGain: dailyGain, calibrate: calibrate, growing: growing, golden: golden };
