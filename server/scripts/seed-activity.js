'use strict';
/**
 * DEMO activity on top of seed-modules: history the new pages need to show something on a demo install.
 *   - pest treatments of the last weeks in every greenhouse, with scouting before and follow-up scouting after
 *     (so efficacy can be measured), and one current treatment each in GH-01 and GH-04 (active REI / PHI)
 *   - harvest-model hindcasts of recently completed batches (estimate vs actual)
 * Everything is marked DEMO (treatments demo=1 and notes, scouting round DEMO-*, hindcast flag). Idempotent.
 * Called by seed-modules.js; only runs where settings system.demo_data = 'true'.
 */
const db = require('../src/db');

const SEV_AFTER = { chemical: [0.35, 0.15], biological: [0.6, 0.45], mechanical: [0.75, 0.6], cultural: [0.8, 0.7] }; // share of the before-severity left after ~4 and ~8 days
const addDays = function (d, n) { const t = new Date(String(d).slice(0, 10) + 'T00:00:00'); t.setDate(t.getDate() + n); return db.formatDate(t).slice(0, 10); };

async function scout(q, t, day, sev, label) {
  const ex = await q('SELECT id FROM scouting_records WHERE greenhouse_id=? AND pest_code=? AND observed_on=? AND round_no LIKE ?', [t.greenhouse_id, t.pest_code, day, 'DEMO-%']);
  if (ex.length) return 0;
  await q('INSERT INTO scouting_records (round_no, greenhouse_id, zone_id, batch_id, observed_on, pest_code, severity, incidence_pct, notes, scout_id) VALUES (?,?,?,?,?,?,?,?,?,?)',
    ['DEMO-' + day.replace(/-/g, ''), t.greenhouse_id, t.zone_id, t.batch_id, day, t.pest_code, sev, Math.round(sev * 7.5 * 10) / 10, 'DEMO: ' + label, t.operator_id || null]);
  return 1;
}

async function pests(q) {
  const out = { treatments: 0, scouting: 0 };
  const hv = require('../src/routes/harvest');
  const today = db.today();
  const op = (await q("SELECT id FROM employees WHERE status='active' ORDER BY id LIMIT 1 OFFSET 2"))[0];
  const growing = await q("SELECT b.id, b.greenhouse_id, b.zone_id, g.code FROM batches b JOIN greenhouses g ON g.id=b.greenhouse_id WHERE b.status='in_progress' ORDER BY b.start_date DESC");
  const gh = await q('SELECT id, code FROM greenhouses ORDER BY code');
  const batchOf = function (gid) { return growing.filter(function (b) { return b.greenhouse_id === gid; })[0] || null; };
  const base = function (g, pest, method, daysAgo, hhmm, extra) {
    const b = batchOf(g.id);
    return Object.assign({ scouting_id: null, greenhouse_id: g.id, zone_id: b ? b.zone_id : null, batch_id: b ? b.id : null, pest_code: pest, method: method, material_id: null, product_name: null, active_ingredient: null,
      dose: null, dose_unit: null, quantity_used: null, water_volume_l: null, area_m2: null, operator_id: op ? op.id : null, rei_hours: 0, phi_days: 0, temp_c: null, rh_pct: null, weather: null, lot_no: null,
      applied_at: addDays(today, -daysAgo) + ' ' + hhmm + ':00', notes: 'DEMO history' }, extra || {});
  };
  if (!Number((await q("SELECT COUNT(*) AS n FROM pest_treatments WHERE notes LIKE 'DEMO history%'"))[0].n) && gh.length) {
    const G = function (i) { return gh[i % gh.length]; };
    const list = [
      base(G(0), 'DAMPING', 'chemical', 41, '08:00', { product_name: 'Hymexazol 30% SL', active_ingredient: 'hymexazol', dose: 1, dose_unit: 'mL/L', water_volume_l: 200, rei_hours: 12, phi_days: 7, notes: 'DEMO history: drench after damping-off in trays' }),
      base(G(1), 'APHID', 'biological', 34, '07:30', { product_name: 'Aphidius colemani (mummies)', dose: 0.5, dose_unit: 'units/m2', notes: 'DEMO history: parasitoid release' }),
      base(G(2), 'BOTRYTIS', 'cultural', 27, '09:00', { product_name: 'Leaf removal and night ventilation', notes: 'DEMO history: sanitation and humidity control' }),
      base(G(3), 'THRIPS', 'chemical', 22, '17:30', { product_name: 'Spinosad 25 g/L SC', active_ingredient: 'spinosad', dose: 0.5, dose_unit: 'mL/L', water_volume_l: 180, rei_hours: 4, phi_days: 3, notes: 'DEMO history: evening spray' }),
      base(G(0), 'SPIDER_MITE', 'biological', 18, '08:15', { product_name: 'Phytoseiulus persimilis', dose: 10, dose_unit: 'units/m2', notes: 'DEMO history: predatory mite release' }),
      base(G(3), 'DOWNY', 'chemical', 12, '08:00', { product_name: 'Dimethomorph 50% WP', active_ingredient: 'dimethomorph', dose: 1, dose_unit: 'g/L', water_volume_l: 160, rei_hours: 12, phi_days: 5, notes: 'DEMO history: downy mildew in lettuce' }),
      // current: restrictions visible on the REI / PHI board (they expire on their own)
      base(G(0), 'APHID', 'chemical', 0, db.now().slice(11, 16), { product_name: 'Pyrethrins 0.5% EC', active_ingredient: 'pyrethrins', dose: 1.5, dose_unit: 'mL/L', water_volume_l: 120, rei_hours: 12, phi_days: 1, notes: 'DEMO history: current spot treatment' }),
      base(G(3), 'POWDERY', 'chemical', 0, db.now().slice(11, 16), { product_name: 'Sulphur 80% WG', active_ingredient: 'sulphur', dose: 2, dose_unit: 'g/L', water_volume_l: 150, rei_hours: 24, phi_days: 2, notes: 'DEMO history: current treatment' })
    ];
    for (const d of list) {
      if (d.applied_at > db.now()) d.applied_at = db.now();
      await hv.createTreatment(q, d, null, true); out.treatments++;
    }
  }
  // Scouting around every applied demo treatment: before (day of application) and follow-ups after 4 and 8 days
  const ts = await q("SELECT id, greenhouse_id, zone_id, batch_id, pest_code, method, operator_id, applied_at FROM pest_treatments WHERE demo=1 AND status='applied'");
  for (const t of ts) {
    const day = String(t.applied_at).slice(0, 10);
    const before = 2 + (t.id % 3); // 2..4
    out.scouting += await scout(q, t, day, before, 'scouting at treatment');
    const f = SEV_AFTER[t.method] || [0.7, 0.6];
    const d4 = addDays(day, 4), d8 = addDays(day, 8);
    if (d4 <= today) out.scouting += await scout(q, t, d4, Math.round(before * f[0]), 'follow-up scouting');
    if (d8 <= today) out.scouting += await scout(q, t, d8, Math.round(before * f[1]), 'follow-up scouting');
  }
  return out;
}

async function seedActivity() {
  const demo = (await db.query("SELECT svalue FROM settings WHERE skey='system.demo_data'"))[0];
  if (!demo || demo.svalue !== 'true') return { skipped: 'not a demo installation' };
  const q = function (sql, params) { return db.query(sql, params); };
  const out = { pests: await pests(q) };
  await require('../src/lib/harvestModel').ensure();
  out.hindcast = await require('../src/lib/harvestModel').hindcast({ days: 180 });
  return out;
}

module.exports = seedActivity;
