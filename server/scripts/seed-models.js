'use strict';
/**
 * DEMO data for the crop and energy models and for crop vision. Runs at the end of `npm run db:seed`, or on its
 * own on an existing database:
 *
 *   npm run db:seed-models          (database from .env or GHN_DB_NAME; model files go to GHN_DATA_DIR/vision)
 *
 * Everything it adds is model output or synthetic and is marked so:
 *   1. crop model     LUE calibrated on the (demo) harvest history          ml_models kind 'cropmodel', demo_data 1
 *   2. scenarios      what-if runs against the baseline                     scenario_runs, names start "DEMO:"
 *   3. optimiser      one energy-optimiser run per greenhouse; applied as a 26 h correction where it lowers the energy
 *                     cost (climate_adjustments source 'energy:opt'), otherwise kept as a preview
 *   4. crop vision    starter model (trained on synthetic images), a labelled synthetic training set, and three
 *                     weeks of synthetic field photos per greenhouse, analysed by the model:
 *                       GH-01 healthy, GH-02 mild chlorosis, GH-03 powdery mildew spreading, GH-04 necrosis
 *                       appearing in the last week
 *                     photos: crop_images.source 'synthetic', notes "SYNTHETIC demo photo ..."
 * The photos are drawn by analytics/vision.py and need Python with OpenCV; without it they are skipped.
 * Each part is skipped when its demo data exists already, so the script can be run again.
 */
const db = require('../src/db');

const DAY = 86400000;
const pad = function (n) { return String(n).padStart(2, '0'); };
const stamp = function (d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':00'; };

const SCENARIOS = [
  { name: 'DEMO: cold snap, outdoor −8 °C', days: 2, outdoor: { temp_delta: -8 } },
  { name: 'DEMO: dull week, half the daylight', days: 3, outdoor: { lux_factor: 0.5 } },
  { name: 'DEMO: heat wave, outdoor +7 °C', days: 2, outdoor: { temp_delta: 7 } },
  { name: 'DEMO: grow lights out of service', days: 2, disable: ['grow_light'] },
  { name: 'DEMO: CO₂ band raised 200 ppm', days: 2, target: { co2_min: 200, co2_max: 200 } },
  { name: 'DEMO: heating setpoint 1 °C lower', days: 2, target: { temp_min: -1 } }
];

// Field photos: symptom kinds (2 chlorosis, 3 necrosis, 4 powdery) and severity 0-1 by day (0 = 20 days ago)
const PHOTO_PLAN = {
  'GH-01': { kinds: [], severity: function () { return 0; }, note: 'healthy crop' },
  'GH-02': { kinds: [2], severity: function (d) { return d % 8 === 0 ? 0.3 : 0.2; }, note: 'mild chlorosis' },
  'GH-03': { kinds: [4], severity: function (d) { return 0.1 + 0.8 * d / 20; }, note: 'powdery mildew spreading' },
  'GH-04': { kinds: [3], severity: function (d) { return d >= 14 ? 0.2 + 0.5 * (d - 14) / 6 : 0; }, note: 'necrosis from the last week' }
};

async function seedModels(opts) {
  opts = opts || {};
  const log = opts.log || function (s) { console.log('[seed] ' + s); };
  const cropModel = require('../src/lib/cropModel');
  const scenario = require('../src/cps/scenario');
  const energy = require('../src/cps/energy');
  const vision = require('../src/lib/vision');
  const admin = await db.one("SELECT u.id FROM users u JOIN roles r ON r.id=u.role_id WHERE r.code='admin' AND u.is_active=1 ORDER BY u.id LIMIT 1");
  const uid = admin ? admin.id : null;

  // 1. Crop model calibration
  const cm = await db.one("SELECT COUNT(*) AS n FROM ml_models WHERE kind='cropmodel'");
  if (!Number(cm.n)) {
    const r = await cropModel.calibrate({ trigger: 'seed', reason: 'LUE calibration on the demo harvest history' });
    log(r.skipped ? 'crop model: ' + r.skipped : 'crop model v' + r.version + ' (in-sample MAPE ' + r.metrics.test.mape + ' %): ' +
      Object.keys(r.crops).map(function (k) { const c = r.crops[k]; return c.code + ' LUE ' + c.lue + ' g/mol (' + c.n + ' harvests)'; }).join(', '));
  } else log('crop model: already calibrated');

  // 2. What-if scenarios on the greenhouses with growing crops
  const sc = await db.one("SELECT COUNT(*) AS n FROM scenario_runs WHERE kind='scenario' AND name LIKE 'DEMO%'");
  const growing = (await db.query("SELECT DISTINCT greenhouse_id AS id FROM batches WHERE status='in_progress' AND greenhouse_id IS NOT NULL ORDER BY greenhouse_id")).map(function (x) { return x.id; });
  const ghIds = growing.length ? growing : (await db.query('SELECT id FROM greenhouses ORDER BY id')).map(function (x) { return x.id; });
  if (!Number(sc.n) && ghIds.length) {
    const start = new Date(); start.setHours(24, 0, 0, 0);
    for (let i = 0; i < SCENARIOS.length; i++) {
      const s = SCENARIOS[i];
      const ctx = await scenario.context(ghIds[i % ghIds.length]);
      const inp = { start: start, days: s.days, outdoor: Object.assign({ temp_delta: 0, lux_factor: 1, humidity: null }, s.outdoor || {}), target: s.target || {}, disable: s.disable || [], tariff: null };
      const res = scenario.compare(ctx, inp);
      await scenario.save(ctx, s.name + ' (' + ctx.gh.code + ')', inp, res, uid);
      const d = res.summary.delta;
      log('scenario ' + ctx.gh.code + ' "' + s.name + '": energy ' + (d.energy_kwh >= 0 ? '+' : '') + d.energy_kwh + ' kWh, cost ' + (d.total_cost >= 0 ? '+' : '') + d.total_cost + ', temp. compliance ' + (d.temp_pct >= 0 ? '+' : '') + d.temp_pct + ' pts');
    }
  } else log('scenarios: ' + (Number(sc.n) ? 'demo scenarios exist' : 'no greenhouse'));

  // 3. Energy optimiser previews (not applied)
  for (const id of ghIds) {
    const has = await db.one("SELECT COUNT(*) AS n FROM scenario_runs WHERE kind='optimiser' AND greenhouse_id=? AND created_at >= CURDATE() AND applied=1", [id]);
    if (Number(has.n)) continue;
    let r = await energy.optimise(id, { apply: false, userId: uid });
    // Where the best setting lowers the energy cost, apply it (26 h correction, like the nightly auto-apply run)
    const shift = !r.skipped && Object.keys(r.best.delta || {}).some(function (k) { return Number(r.best.delta[k]); });
    if (!r.skipped && r.savings.cost > 0 && shift) r = await energy.optimise(id, { apply: true, userId: uid });
    log('optimiser ' + (r.code || id) + (r.applied ? ' (applied for 26 h)' : '') + ': ' + (r.skipped ? r.skipped :'net gain ' + r.savings.objective + ' per day, energy cost change ' + (r.savings.cost > 0 ? '−' : '+') + Math.abs(r.savings.cost) + ' (' + r.candidates + ' candidates' + (r.applied ? ')' : ', preview)')));
  }

  // 4. Crop vision
  const st = await vision.installStarter(uid);
  log('vision model: ' + (st.skipped ? st.skipped : 'starter model registered (synthetic, mIoU ' + st.miou + ')'));
  if (!(await vision.pythonInfo())) { log('vision photos: Python with OpenCV not found - synthetic photos skipped'); return; }
  const tr = await db.one("SELECT COUNT(*) AS n FROM crop_images WHERE source='synthetic' AND use_for_training=1");
  if (!Number(tr.n)) { const r = await vision.synthesize(40, uid); log('vision training set: ' + r.created + ' labelled synthetic images'); }
  const fp = await db.one("SELECT COUNT(*) AS n FROM crop_images WHERE notes LIKE 'SYNTHETIC demo photo%'");
  if (Number(fp.n)) { log('vision photos: demo photos exist'); return; }
  const ghs = await db.query('SELECT id, code FROM greenhouses ORDER BY code');
  let made = 0, alerts = 0;
  for (let d = 0; d <= 20; d += 4) {
    for (let gi = 0; gi < ghs.length; gi++) {
      const g = ghs[gi]; const plan = PHOTO_PLAN[g.code]; if (!plan) continue;
      const b = await db.one("SELECT id, batch_no FROM batches WHERE greenhouse_id=? AND status='in_progress' ORDER BY start_date LIMIT 1", [g.id]);
      const at = new Date(Date.now() - (20 - d) * DAY); at.setHours(9, 15 + gi * 10, 0, 0);
      const sev = plan.severity(d); const kinds = sev > 0 ? plan.kinds : [];
      const r = await vision.addSynthetic({ greenhouse_id: g.id, batch_id: b ? b.id : null, taken_at: stamp(at), kinds: kinds, severity: sev, seed: 1000 + d * 10 + gi,
        notes: 'SYNTHETIC demo photo - ' + g.code + ', ' + plan.note + (b ? ', batch ' + b.batch_no : ''), userId: uid });
      made++; if (r.analysis && r.analysis.suggestion) alerts++;
    }
  }
  log('vision photos: ' + made + ' synthetic field photos over 3 weeks, analysed' + (alerts ? ', ' + alerts + ' above the alert level' : ''));
}

module.exports = seedModels;

if (require.main === module) {
  seedModels().then(function () { process.exit(0); }).catch(function (e) { console.error('[seed] FAILED: ' + (e.stack || e.message)); process.exit(1); });
}
