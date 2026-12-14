'use strict';
/**
 * DEMO history for the local AI (two years before the 60-day sensor history): daily greenhouse climate,
 * harvested batches with yields, and weekly scouting rounds. All of it is SYNTHETIC and marked as such
 * (climate_daily.source = 'simulated', batch numbers BH-..., settings system.demo_data = true, models demo_data = 1).
 *
 * The generating rules below are what the models can learn on this data - nothing more. Metrics measured on it
 * show that training, validation and self-learning work; they are not agronomic evidence. Replace the demo data
 * with real harvests and scouting before relying on predictions.
 *
 *   climate   seasonal outdoor curve (cold-temperate), heated greenhouse, day-to-day weather (AR(1)), sunny/cloudy days
 *   yield     kg/m2 = crop base x variety factor x temperature-optimum curve x light x (humidity, heat, cold, pest penalties) x noise
 *   pests     P(found) = logistic(weather hours over the past 7 days + found last round + host crop present)
 */
const db = require('../src/db');
const ai = require('../src/lib/ai');

const DAY = 86400000;
const pad = function (n) { return String(n).padStart(2, '0'); };
const dstr = function (off) { const d = new Date(Date.now() + off * DAY); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); };
const doyOf = function (s) { return (new Date(s + 'T00:00:00') - new Date(s.slice(0, 4) + '-01-01T00:00:00')) / DAY; };
const sig = function (v) { return 1 / (1 + Math.exp(-v)); };

module.exports = async function seedAi(o) {
  const ins = o.ins, bulk = o.bulk, rand = o.rand;
  const gauss = function () { let u = 0, v = 0; while (u === 0) u = rand(); while (v === 0) v = rand(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };
  const HIST = 730, SENSOR_START = -60;

  // 1. Daily climate from the stored (simulated) sensor history of the last 60 days
  const n = await ai.rollupClimate(dstr(-62), dstr(0));
  const ghs = await db.query('SELECT id, code FROM greenhouses ORDER BY code');
  const OFF = { 'GH-01': [0, 0], 'GH-02': [0.6, -1], 'GH-03': [-0.4, 3], 'GH-04': [0.3, 1] };

  // 2. Synthetic daily climate for two years (hourly values -> the same daily statistics as the roll-up)
  const truth = {}; const cdRows = [];
  for (const g of ghs) {
    const off = OFF[g.code] || [0, 0]; let anom = 0; truth[g.id] = {};
    for (let k = -HIST; k <= -1; k++) {
      const day = dstr(k); const doy = doyOf(day);
      const To = 9 - 15 * Math.cos(2 * Math.PI * (doy - 15) / 365);
      anom = 0.7 * anom + gauss() * 2.2; const sunny = Math.max(0, Math.min(1, 0.55 + 0.35 * gauss()));
      let Tm = 18.5 + 0.28 * To + off[0] + 0.35 * anom + 0.6 * gauss() + 1.2 * (sunny - 0.5);
      if (rand() < 0.012) Tm -= 5; // heater fault / cold night
      const amp = 2.5 + 3 * sunny;
      const RHm = Math.max(45, Math.min(96, 79 - 0.7 * (Tm - 20) + (To < 5 ? 6 : 0) + (sunny < 0.3 ? 8 : 0) + off[1] + 2.5 * gauss()));
      const dl = 12 + 3 * Math.sin(2 * Math.PI * (doy - 80) / 365); const rise = 12 - dl / 2;
      const peak = (40000 + 30000 * Math.sin(2 * Math.PI * (doy - 80) / 365)) * (0.3 + 0.7 * sunny);
      const soil = 30 + 4 * gauss() + 0.4 * (RHm - 75);
      const hours = [];
      for (let h = 0; h < 24; h++) {
        const t = Tm + amp * Math.sin(2 * Math.PI * (h - 9) / 24);
        const rh = Math.max(30, Math.min(99.5, RHm - 1.8 * (t - Tm) + gauss()));
        let lx = h >= rise && h <= rise + dl ? peak * Math.sin(Math.PI * (h - rise) / dl) : 0;
        if (h >= 6 && h < 20 && lx < 12000) lx = 12000; // supplementary lighting
        hours.push({ t: t, rh: rh, light: lx, soil: soil });
      }
      const st = ai.dayStats(hours); truth[g.id][day] = st;
      if (k < SENSOR_START - 1) cdRows.push([g.id, day].concat(['hours', 't_mean', 't_min', 't_max', 'rh_mean', 'rh_max', 'light_mean', 'dli', 'soil_mean', 'gdd4', 'gdd10', 'h_rh90', 'h_rh95', 'h_botrytis', 'h_downy', 'h_powdery', 'h_hot_dry', 'h_hot', 'h_cold'].map(function (c) { return st[c]; }), ['simulated']));
    }
  }
  await bulk('climate_daily', ['greenhouse_id', 'day', 'hours', 't_mean', 't_min', 't_max', 'rh_mean', 'rh_max', 'light_mean', 'dli', 'soil_mean', 'gdd4', 'gdd10', 'h_rh90', 'h_rh95', 'h_botrytis', 'h_downy', 'h_powdery', 'h_hot_dry', 'h_hot', 'h_cold', 'source'], cdRows);
  // Last 60 days: the stored roll-up from sensor history is what the models see; keep it as truth too.
  const recent = await db.query('SELECT * FROM climate_daily WHERE day >= ?', [dstr(SENSOR_START - 1)]);
  recent.forEach(function (r) { const d = r.day instanceof Date ? db.formatDate(r.day).slice(0, 10) : String(r.day).slice(0, 10); if (truth[r.greenhouse_id]) truth[r.greenhouse_id][d] = r; });

  // 3. Harvest history: consecutive nursery batches per zone
  const crops = await db.query("SELECT id, code, category, temp_min, temp_max, hum_min, hum_max FROM crops WHERE code IN ('CR-001','CR-002','CR-003','CR-004','CR-005')");
  const cropBy = {}; crops.forEach(function (c) { cropBy[c.code] = c; });
  const vars = await db.query('SELECT id, code, crop_id FROM varieties'); const zones = await db.query("SELECT id, greenhouse_id, code, area_m2 FROM zones WHERE zone_type IN ('production','nursery') ORDER BY greenhouse_id, code");
  const CYCLE = { 'CR-001': [25, 32], 'CR-002': [30, 40], 'CR-003': [22, 30], 'CR-004': [28, 35], 'CR-005': [40, 50] };
  const BASE = { 'CR-001': 4.0, 'CR-002': 4.3, 'CR-003': 4.1, 'CR-004': 4.0, 'CR-005': 3.9 };
  const TOPT = { 'CR-001': 23, 'CR-002': 22, 'CR-003': 25, 'CR-004': 18, 'CR-005': 24 };
  const vf = {}; vars.forEach(function (x, i) { vf[x.id] = 0.92 + ((i * 37) % 17) / 100; });
  const plan = [];
  for (const z of zones) {
    let k = -HIST + Math.floor(rand() * 10);
    while (true) {
      const doy = doyOf(dstr(k)); const spring = doy >= 40 && doy <= 140;
      const code = spring && rand() < 0.75 ? 'CR-001' : ['CR-002', 'CR-003', 'CR-004', 'CR-005', 'CR-004', 'CR-002'][Math.floor(rand() * 6)];
      const len = CYCLE[code][0] + Math.floor(rand() * (CYCLE[code][1] - CYCLE[code][0] + 1));
      if (k + len > SENSOR_START - 2) break;
      const cv = vars.filter(function (x) { return x.crop_id === cropBy[code].id; });
      plan.push({ z: z, code: code, crop: cropBy[code], variety: cv.length ? cv[Math.floor(rand() * cv.length)] : null, start: k, end: k + len, area: Math.round(Number(z.area_m2) * (0.5 + 0.4 * rand())) });
      k += len + 3 + Math.floor(rand() * 5);
    }
  }
  const hostAt = function (gid, day, hosts) { return plan.some(function (p) { return p.z.greenhouse_id === gid && dstr(p.start) <= day && dstr(p.end) >= day && hosts.indexOf(p.crop.category) >= 0; }); };

  // 4. Weekly scouting rounds (all catalogue pests; "not found" is recorded too)
  const scout = await db.one("SELECT id FROM users WHERE username='agronomist'");
  const TRUTH = {
    BOTRYTIS: function (f) { return -3.6 + 0.05 * f.h_botrytis_7d + 0.03 * Math.max(0, f.rh_mean_7d - 85) * 3; },
    DOWNY: function (f) { return -3.8 + 0.07 * f.h_downy_7d + 0.03 * f.h_rh95_7d; },
    POWDERY: function (f) { return -3.4 + 0.035 * f.h_powdery_7d - 0.03 * f.h_rh95_7d + (f.t_mean_7d >= 22 && f.t_mean_7d <= 26 ? 0.6 : 0); },
    DAMPING: function (f) { return -4.0 + 0.09 * Math.max(0, f.soil_mean_7d - 34) + 0.03 * f.h_cold_7d; },
    APHID: function (f, doy) { return -3.0 + 0.03 * f.gdd10_7d + 0.8 * Math.max(0, Math.sin(2 * Math.PI * (doy - 60) / 182)); },
    WHITEFLY: function (f) { return -4.0 + 0.04 * f.gdd10_7d; },
    THRIPS: function (f) { return -3.8 + 0.03 * f.gdd10_7d + 0.03 * f.h_hot_dry_7d; },
    SPIDER_MITE: function (f) { return -4.2 + 0.08 * f.h_hot_dry_7d + 0.25 * Math.max(0, f.t_mean_7d - 25); }
  };
  const PESTS = (await ai.loadPests()).filter(function (p) { return TRUTH[p.code]; });
  const sc = []; const pressure = {}; // greenhouse|day -> max severity of the round
  for (let gi = 0; gi < ghs.length; gi++) {
    const g = ghs[gi]; const rows = Object.keys(truth[g.id]).sort().map(function (d) { const r = truth[g.id][d]; return Object.assign({}, r, { day: d }); });
    const last = {};
    for (let k = -HIST + 7 + gi; k <= -1; k += 7) {
      const day = dstr(k); const doy = doyOf(day); let mx = 0; const round = 'SC-' + day.replace(/-/g, '') + '-' + pad(gi + 1);
      for (const p of PESTS) {
        const prev = last[p.code] || 0; const host = hostAt(g.id, day, p.hosts);
        const f = ai.pestFeatures(rows, day, prev, host);
        let pr = sig(TRUTH[p.code](f, doy) + 2.0 * prev / 4); if (!host) pr *= 0.25;
        const found = rand() < pr; const sev = found ? Math.min(4, 1 + Math.floor(pr * 3 * rand() + rand() * 1.2)) : 0;
        last[p.code] = sev; if (sev > mx) mx = sev;
        sc.push([round, g.id, day, p.code, sev, sev ? Math.round((sev * 8 + rand() * 6) * 10) / 10 : 0, p.kind === 'pest' ? Math.round(sev * 12 + rand() * (sev ? 10 : 3)) : null, scout ? scout.id : null]);
      }
      pressure[g.id + '|' + day] = mx;
    }
  }
  await bulk('scouting_records', ['round_no', 'greenhouse_id', 'observed_on', 'pest_code', 'severity', 'incidence_pct', 'trap_count', 'scout_id'], sc);

  // 5. Yields from the generating rule, then the batches
  const brows = []; let seq = 0;
  for (const p of plan) {
    const days = []; for (let k = p.start; k <= p.end; k++) { const s = truth[p.z.greenhouse_id][dstr(k)]; if (s) days.push(s); }
    const avg = function (key) { return days.reduce(function (a, s) { return a + (Number(s[key]) || 0); }, 0) / Math.max(1, days.length); };
    const t = avg('t_mean'), dli = avg('dli'), rh90 = avg('h_rh90'), hot = avg('h_hot'), cold = avg('h_cold');
    let sev = 0, ns = 0; Object.keys(pressure).forEach(function (key) { const sp = key.split('|'); if (Number(sp[0]) === p.z.greenhouse_id && sp[1] >= dstr(p.start) && sp[1] <= dstr(p.end)) { sev += pressure[key]; ns++; } });
    const pest = ns ? sev / ns : 0;
    const ypa = BASE[p.code] * (p.variety ? vf[p.variety.id] : 1) * Math.exp(-Math.pow((t - TOPT[p.code]) / 7, 2)) * (0.7 + 0.3 * Math.min(1, dli / 14)) *
      (1 - 0.012 * rh90) * (1 - 0.03 * hot) * (1 - 0.02 * cold) * (1 - 0.05 * pest) * (1 + 0.05 * gauss());
    const c = p.crop; const ok = days.filter(function (s) { return Number(s.t_mean) >= Number(c.temp_min) - 2 && Number(s.t_mean) <= Number(c.temp_max) + 2 && Number(s.rh_mean) >= Number(c.hum_min) - 5 && Number(s.rh_mean) <= Number(c.hum_max) + 5; }).length;
    const score = days.length ? Math.round(1000 * ok / days.length) / 10 : null;
    const start = dstr(p.start); seq++;
    brows.push(['BH-' + start.replace(/-/g, '').slice(0, 6) + '-' + String(seq).padStart(4, '0'), c.id, p.variety ? p.variety.id : null, p.z.greenhouse_id, p.z.id, start, dstr(p.end), Math.round(p.area / 0.16), 'trays', p.area,
      Math.round(p.area * Math.max(0.2, ypa) * 10) / 10, ypa >= 0.9 * BASE[p.code] ? 'A' : ypa >= 0.75 * BASE[p.code] ? 'B' : 'C', 'completed', score, score === null ? null : score >= 90 ? 'good' : score >= 75 ? 'watch' : 'at_risk']);
  }
  await bulk('batches', ['batch_no', 'crop_id', 'variety_id', 'greenhouse_id', 'zone_id', 'start_date', 'harvest_date', 'quantity', 'unit', 'area_m2', 'yield_kg', 'quality_grade', 'status', 'climate_score', 'climate_status'], brows);

  // 6. First models, trained exactly as the self-learning job would
  const y = await ai.trainYield({ trigger: 'seed', reason: 'initial model from demo history' });
  const pr = await ai.trainPests({ trigger: 'seed', reason: 'initial models from demo scouting log' });
  console.log('[seed] local AI: ' + n + ' days rolled up from sensors, ' + cdRows.length + ' demo climate days, ' + brows.length + ' demo harvests, ' + sc.length + ' scouting observations');
  console.log('[seed] yield model v' + y.version + ' ' + y.algorithm + ' MAE ' + y.metrics.test.mae + ' kg/m2 (baseline ' + y.metrics.baseline_mae + '), R2 ' + y.metrics.test.r2);
  pr.forEach(function (r) { console.log('[seed] pest model ' + r.pest + ': ' + r.status + (r.auc !== undefined ? ' AUC ' + r.auc + ' Brier ' + r.brier + ' vs ' + r.compared_with.name + ' ' + r.compared_with.brier : ' - ' + r.reason)); });
};
