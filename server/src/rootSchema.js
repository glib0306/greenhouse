'use strict';
/**
 * Climate strategy, water, nutrients and the root zone (SRS 3.3-3.6):
 *   climate_strategies   day/night climate strategy per greenhouse: clock hours, ramp, night temperature and humidity
 *                        offsets, CO2 enrichment by day only (applied on top of the crop target in cps/targets.js)
 *   zones.irrigation_method   drip, sprinkler, misting, ebb-and-flow, NFT, DFT or manual
 *   fert_compositions    nutrient composition of a fertilizer (inventory material): % w/w of each element, density
 *   fert_mixes           stock-solution preparation (FM-YYYY-NNNN): recipe, tank, volume, what went in and from which lot,
 *                        measured EC/pH of the stock. A record only: fertilizer leaves stock when runs dose it.
 *   nutrient_analyses    lab or quick-test analyses (NA-YYYY-NNNN) of supply, drain, substrate, source water or leaves
 *   substrate_types      growing media with water-holding capacity, air-filled porosity, lifespan and cost
 *   growing_beds.substrate_type_id / substrate_installed_on   the medium in a bed and since when
 *   substrate_changes    substrate replacement history per bed
 *   soil_tests           soil analyses (ST-YYYY-NNNN): pH, ECe, organic matter, nutrients, sodium
 *   root_zone_checks     drain-cup and slab checks: supply and drain volume (drain %), EC, pH, moisture
 */
const T = ' ENGINE=InnoDB DEFAULT CHARSET=utf8mb4';

const ELEMENTS = ['n_no3', 'n_nh4', 'p', 'k', 'ca', 'mg', 's', 'fe', 'mn', 'zn', 'b', 'cu', 'mo'];
const ANALYTES = ELEMENTS.concat(['na', 'cl']);
const IRRIGATION_METHODS = ['drip', 'sprinkler', 'misting', 'ebb_flow', 'nft', 'dft', 'manual'];
const SUBSTRATE_KINDS = ['soil', 'cocopeat', 'rockwool', 'peat', 'perlite', 'clay_pebbles', 'hydroponic', 'other'];
const SAMPLE_TYPES = ['supply', 'drain', 'substrate', 'water', 'leaf'];

const elCols = function (list, ddl) { return list.map(function (e) { return e + ' ' + ddl; }).join(', '); };

const TABLES = [
  { name: 'climate_strategies', ddl: "CREATE TABLE IF NOT EXISTS climate_strategies (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, greenhouse_id INT UNSIGNED NOT NULL, enabled TINYINT(1) NOT NULL DEFAULT 1, day_start_h DECIMAL(4,2) NOT NULL DEFAULT 6.00, night_start_h DECIMAL(4,2) NOT NULL DEFAULT 19.00, ramp_min SMALLINT UNSIGNED NOT NULL DEFAULT 60, day_temp_offset DECIMAL(4,1) NOT NULL DEFAULT 0.0, night_temp_offset DECIMAL(4,1) NOT NULL DEFAULT -3.0, night_hum_offset DECIMAL(4,1) NOT NULL DEFAULT 0.0, co2_day_only TINYINT(1) NOT NULL DEFAULT 1, notes VARCHAR(255) NULL, updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, UNIQUE KEY uq_cs_gh (greenhouse_id), CONSTRAINT fk_cs_gh FOREIGN KEY (greenhouse_id) REFERENCES greenhouses(id))" + T },
  { name: 'fert_compositions', ddl: 'CREATE TABLE IF NOT EXISTS fert_compositions (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, material_id INT UNSIGNED NOT NULL, ' + elCols(ELEMENTS, 'DECIMAL(6,3) NOT NULL DEFAULT 0') + ', density_kg_l DECIMAL(5,3) NULL, source VARCHAR(120) NULL, updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, UNIQUE KEY uq_fc_mat (material_id), CONSTRAINT fk_fc_mat FOREIGN KEY (material_id) REFERENCES materials(id) ON DELETE CASCADE)' + T },
  { name: 'fert_mixes', ddl: "CREATE TABLE IF NOT EXISTS fert_mixes (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, mix_no VARCHAR(40) NOT NULL UNIQUE, recipe_id INT UNSIGNED NOT NULL, tank VARCHAR(5) NOT NULL, volume_l DECIMAL(10,1) NOT NULL, mixed_at DATETIME NOT NULL, employee_id INT UNSIGNED NULL, stock_ec DECIMAL(6,2) NULL, stock_ph DECIMAL(4,2) NULL, notes VARCHAR(255) NULL, created_by INT UNSIGNED NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, KEY idx_fm_recipe (recipe_id, mixed_at), CONSTRAINT fk_fm_recipe FOREIGN KEY (recipe_id) REFERENCES fert_recipes(id))" + T },
  { name: 'fert_mix_lines', ddl: "CREATE TABLE IF NOT EXISTS fert_mix_lines (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, mix_id INT UNSIGNED NOT NULL, material_id INT UNSIGNED NOT NULL, quantity DECIMAL(12,3) NOT NULL, unit VARCHAR(12) NOT NULL, lot_no VARCHAR(60) NULL, KEY idx_fml (mix_id), CONSTRAINT fk_fml_mix FOREIGN KEY (mix_id) REFERENCES fert_mixes(id) ON DELETE CASCADE, CONSTRAINT fk_fml_mat FOREIGN KEY (material_id) REFERENCES materials(id))" + T },
  { name: 'nutrient_analyses', ddl: "CREATE TABLE IF NOT EXISTS nutrient_analyses (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, analysis_no VARCHAR(40) NOT NULL UNIQUE, sampled_on DATE NOT NULL, sample_type VARCHAR(12) NOT NULL, greenhouse_id INT UNSIGNED NULL, zone_id INT UNSIGNED NULL, recipe_id INT UNSIGNED NULL, batch_id INT UNSIGNED NULL, lab VARCHAR(120) NULL, ec DECIMAL(6,2) NULL, ph DECIMAL(4,2) NULL, " + elCols(ANALYTES, 'DECIMAL(10,3) NULL') + ", notes VARCHAR(255) NULL, alert_sent TINYINT(1) NOT NULL DEFAULT 0, created_by INT UNSIGNED NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, KEY idx_na (greenhouse_id, sampled_on), CONSTRAINT fk_na_gh FOREIGN KEY (greenhouse_id) REFERENCES greenhouses(id), CONSTRAINT fk_na_recipe FOREIGN KEY (recipe_id) REFERENCES fert_recipes(id) ON DELETE SET NULL)" + T },
  { name: 'substrate_types', ddl: "CREATE TABLE IF NOT EXISTS substrate_types (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, code VARCHAR(40) NOT NULL UNIQUE, name VARCHAR(120) NOT NULL, name_zh VARCHAR(120) NULL, kind VARCHAR(16) NOT NULL DEFAULT 'other', whc_pct DECIMAL(5,1) NULL, afp_pct DECIMAL(5,1) NULL, ph_new DECIMAL(4,2) NULL, ec_new DECIMAL(5,2) NULL, lifespan_days SMALLINT UNSIGNED NULL, unit_cost DECIMAL(10,2) NULL, cost_unit VARCHAR(20) NULL, status VARCHAR(10) NOT NULL DEFAULT 'active', notes VARCHAR(255) NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP)" + T },
  { name: 'substrate_changes', ddl: "CREATE TABLE IF NOT EXISTS substrate_changes (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, bed_id INT UNSIGNED NOT NULL, changed_on DATE NOT NULL, old_type_id INT UNSIGNED NULL, new_type_id INT UNSIGNED NOT NULL, reason VARCHAR(20) NOT NULL DEFAULT 'end_of_life', cost DECIMAL(12,2) NULL, notes VARCHAR(255) NULL, recorded_by INT UNSIGNED NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, KEY idx_sch (bed_id, changed_on), CONSTRAINT fk_sch_bed FOREIGN KEY (bed_id) REFERENCES growing_beds(id), CONSTRAINT fk_sch_new FOREIGN KEY (new_type_id) REFERENCES substrate_types(id))" + T },
  { name: 'soil_tests', ddl: "CREATE TABLE IF NOT EXISTS soil_tests (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, test_no VARCHAR(40) NOT NULL UNIQUE, sampled_on DATE NOT NULL, greenhouse_id INT UNSIGNED NOT NULL, zone_id INT UNSIGNED NULL, bed_id INT UNSIGNED NULL, lab VARCHAR(120) NULL, depth_cm SMALLINT UNSIGNED NULL, texture VARCHAR(40) NULL, ph DECIMAL(4,2) NULL, ec_e DECIMAL(6,2) NULL, om_pct DECIMAL(5,2) NULL, n_mg_kg DECIMAL(8,1) NULL, p_mg_kg DECIMAL(8,1) NULL, k_mg_kg DECIMAL(8,1) NULL, ca_mg_kg DECIMAL(8,1) NULL, mg_mg_kg DECIMAL(8,1) NULL, na_mg_kg DECIMAL(8,1) NULL, cl_mg_kg DECIMAL(8,1) NULL, cec DECIMAL(6,2) NULL, notes VARCHAR(255) NULL, created_by INT UNSIGNED NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, KEY idx_st (greenhouse_id, sampled_on), CONSTRAINT fk_st_gh FOREIGN KEY (greenhouse_id) REFERENCES greenhouses(id), CONSTRAINT fk_st_bed FOREIGN KEY (bed_id) REFERENCES growing_beds(id) ON DELETE SET NULL)" + T },
  { name: 'root_zone_checks', ddl: "CREATE TABLE IF NOT EXISTS root_zone_checks (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, checked_at DATETIME NOT NULL, greenhouse_id INT UNSIGNED NOT NULL, zone_id INT UNSIGNED NULL, bed_id INT UNSIGNED NULL, supply_ml DECIMAL(8,1) NULL, drain_ml DECIMAL(8,1) NULL, supply_ec DECIMAL(5,2) NULL, drain_ec DECIMAL(5,2) NULL, supply_ph DECIMAL(4,2) NULL, drain_ph DECIMAL(4,2) NULL, moisture_pct DECIMAL(5,1) NULL, root_temp_c DECIMAL(4,1) NULL, notes VARCHAR(255) NULL, recorded_by INT UNSIGNED NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, KEY idx_rzc (greenhouse_id, checked_at), CONSTRAINT fk_rzc_gh FOREIGN KEY (greenhouse_id) REFERENCES greenhouses(id), CONSTRAINT fk_rzc_bed FOREIGN KEY (bed_id) REFERENCES growing_beds(id) ON DELETE SET NULL)" + T }
];

const COLUMNS = [
  { table: 'zones', column: 'irrigation_method', ddl: 'VARCHAR(16) NULL' },
  { table: 'growing_beds', column: 'substrate_type_id', ddl: 'INT UNSIGNED NULL' },
  { table: 'growing_beds', column: 'substrate_installed_on', ddl: 'DATE NULL' },
  { table: 'climate_targets', column: 'period', ddl: 'VARCHAR(10) NULL' },
  { table: 'climate_targets', column: 'base_key', ddl: 'VARCHAR(200) NULL' }
];

/** Typical compositions (% w/w) of common greenhouse fertilizers, matched by material name. */
const COMPOSITIONS = [
  [/calcium nitrate/i, { n_no3: 14.4, n_nh4: 1.1, ca: 19.0 }, null, 'Typical greenhouse-grade calcium nitrate (15.5-0-0 + 19 Ca)'],
  [/potassium nitrate/i, { n_no3: 13.0, k: 38.2 }, null, 'Potassium nitrate 13-0-46 (38.2 % K)'],
  [/monopotassium phosphate|mono.?potassium|\bmkp\b/i, { p: 22.7, k: 28.7 }, null, 'MKP 0-52-34 (22.7 % P, 28.7 % K)'],
  [/magnesium sul(f|ph)ate/i, { mg: 9.9, s: 13.0 }, null, 'Magnesium sulfate heptahydrate (9.9 % Mg, 13 % S)'],
  [/potassium sul(f|ph)ate/i, { k: 41.5, s: 18.0 }, null, 'Potassium sulfate 0-0-50 (41.5 % K, 18 % S)'],
  [/ammonium nitrate/i, { n_no3: 17.0, n_nh4: 17.0 }, null, 'Ammonium nitrate 34-0-0'],
  [/micronutrient|chelate/i, { fe: 3.8, mn: 1.9, zn: 0.4, cu: 0.2, b: 0.7, mo: 0.13 }, null, 'Typical chelated micronutrient mix; check the product label'],
  [/nitric acid/i, { n_no3: 8.4 }, 1.235, 'Nitric acid 38 % (8.4 % N, 1.235 kg/L)'],
  [/phosphoric acid/i, { p: 26.6 }, 1.58, 'Phosphoric acid 85 % (26.6 % P, 1.58 kg/L)']
];

const SUBSTRATES = [
  ['SOIL', 'Greenhouse soil', '温室土壤', 'soil', null, null, null, null, null, null, null, 'Native soil; rotation and soil tests apply'],
  ['COCO-SLAB', 'Coco coir slab 100 × 20 × 10 cm', '椰糠条 100×20×10', 'cocopeat', 60, 20, 5.8, 0.5, 730, 18, 'slab', 'Buffered coir; usually two seasons'],
  ['ROCKWOOL', 'Rockwool slab 100 × 15 × 7.5 cm', '岩棉条 100×15×7.5', 'rockwool', 80, 12, 6.0, 0.2, 365, 22, 'slab', 'One season; steam or replace'],
  ['PEAT-MIX', 'Peat-based propagation mix', '泥炭育苗基质', 'peat', 60, 18, 5.6, 0.8, 120, 120, 'm³', 'Trays and pots; single use'],
  ['PERLITE', 'Perlite 2-5 mm', '珍珠岩 2-5 mm', 'perlite', 35, 40, 7.0, 0.1, 1095, 90, 'm³', 'Inert; can be reused after cleaning'],
  ['LECA', 'Expanded clay pebbles', '陶粒', 'clay_pebbles', 25, 45, 7.0, 0.1, 1825, 300, 'm³', 'Reusable; wash and disinfect'],
  ['NFT', 'Hydroponic channel (no medium)', '水培管道（无基质）', 'hydroponic', null, null, null, null, null, null, null, 'NFT/DFT: roots in recirculating solution']
];

const mapSubstrate = function (text) {
  const s = String(text || '');
  if (/coco|coir|椰/i.test(s)) return 'COCO-SLAB'; if (/rockwool|岩棉/i.test(s)) return 'ROCKWOOL'; if (/tray|bench|peat|泥炭/i.test(s)) return 'PEAT-MIX';
  if (/perlite/i.test(s)) return 'PERLITE'; if (/clay|leca/i.test(s)) return 'LECA'; if (/nft|dft|hydro/i.test(s)) return 'NFT'; if (/soil|土/i.test(s)) return 'SOIL'; return null;
};

/** Existing databases: substrate catalogue, beds linked to it, compositions of known fertilizers. */
async function ensureData(query) {
  const made = [];
  if (!Number((await query('SELECT COUNT(*) AS n FROM substrate_types'))[0].n)) {
    for (const s of SUBSTRATES) await query('INSERT INTO substrate_types (code, name, name_zh, kind, whc_pct, afp_pct, ph_new, ec_new, lifespan_days, unit_cost, cost_unit, notes) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)', s);
    made.push('substrate_types ' + SUBSTRATES.length);
  }
  const types = {}; (await query('SELECT id, code FROM substrate_types')).forEach(function (t) { types[t.code] = t.id; });
  const beds = await query('SELECT id, substrate, created_at FROM growing_beds WHERE substrate_type_id IS NULL AND substrate IS NOT NULL');
  let b = 0;
  for (const bed of beds) { const c = mapSubstrate(bed.substrate); if (!c || !types[c]) continue; await query('UPDATE growing_beds SET substrate_type_id=?, substrate_installed_on=IFNULL(substrate_installed_on, DATE(created_at)) WHERE id=?', [types[c], bed.id]); b++; }
  if (b) made.push('beds linked to substrate types: ' + b);
  const mats = await query('SELECT m.id, m.name FROM materials m LEFT JOIN fert_compositions f ON f.material_id=m.id WHERE f.id IS NULL');
  let f = 0;
  for (const m of mats) {
    const c = COMPOSITIONS.filter(function (x) { return x[0].test(m.name); })[0]; if (!c) continue;
    const cols = Object.keys(c[1]);
    await query('INSERT INTO fert_compositions (material_id, ' + cols.join(',') + ', density_kg_l, source) VALUES (?,' + cols.map(function () { return '?'; }).join(',') + ',?,?)', [m.id].concat(cols.map(function (k) { return c[1][k]; }), [c[2], c[3]]));
    f++;
  }
  if (f) made.push('fertilizer compositions ' + f);
  return made;
}

/** Demo data: day/night strategies, irrigation methods, 60 days of irrigation and dosing history, analyses, soil tests, drain checks, substrate history. */
async function seedDemo(query, opts) {
  const o = opts || {}; const uid = o.userId || null;
  if (Number((await query('SELECT COUNT(*) AS n FROM climate_strategies'))[0].n)) return 'already seeded';
  const pad = function (v) { return String(v).padStart(2, '0'); };
  const day = function (k) { const d = new Date(); d.setDate(d.getDate() + k); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); };
  // today at hour h, or an hour ago when h is still ahead (demo records must not lie in the future)
  const todayNotAfter = function (h) { const d = new Date(); const t = new Date(d.getFullYear(), d.getMonth(), d.getDate(), h); const at = t.getTime() < d.getTime() - 3600000 ? t : new Date(Math.max(new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(), d.getTime() - 3600000)); return day(0) + ' ' + pad(at.getHours()) + ':' + pad(at.getMinutes()) + ':00'; };
  let seed = 7; const rnd = function () { seed = (seed * 9301 + 49297) % 233280; return seed / 233280; };
  const ghs = await query('SELECT id, code FROM greenhouses ORDER BY code');
  for (const g of ghs) await query('INSERT INTO climate_strategies (greenhouse_id, enabled, day_start_h, night_start_h, ramp_min, night_temp_offset, night_hum_offset, co2_day_only, notes) VALUES (?,?,?,?,?,?,?,?,?)', [g.id, 1, 6, 19, 60, g.code === 'GH-03' ? -2 : -3, 3, 1, 'Default demo strategy: cooler nights, CO2 by day']);
  // Irrigation methods: production zones drip (lettuce greenhouse NFT), nursery ebb-and-flow
  const crops = {}; (await query("SELECT DISTINCT greenhouse_id, crop_label FROM irrigation_plans")).forEach(function (p) { crops[p.greenhouse_id] = p.crop_label; });
  for (const z of await query("SELECT id, greenhouse_id, zone_type FROM zones WHERE zone_type IN ('production','nursery')")) await query('UPDATE zones SET irrigation_method=? WHERE id=? AND irrigation_method IS NULL', [z.zone_type === 'nursery' ? 'ebb_flow' : /lettuce/i.test(crops[z.greenhouse_id] || '') ? 'nft' : 'drip', z.id]);
  // 60 days of irrigation history for every plan; dosing (fert_runs) with the plan's recipe, else the recipe of its crop
  const recipes = await query('SELECT r.id, r.code, r.target_ec, r.target_ph, r.drain_ec_margin, c.name_en AS crop FROM fert_recipes r LEFT JOIN crops c ON c.id=r.crop_id');
  const plans = await query('SELECT * FROM irrigation_plans WHERE enabled=1');
  let runs = 0, fr = 0;
  for (let k = 60; k >= 1; k--) {
    const d = day(-k);
    for (const p of plans) {
      const rec = p.recipe_id ? recipes.filter(function (r) { return r.id === p.recipe_id; })[0] : recipes.filter(function (r) { return r.crop && String(p.crop_label).toLowerCase().indexOf(r.crop.toLowerCase()) >= 0; })[0];
      const start = d + ' ' + String(p.start_time).slice(0, 8);
      let status = 'completed', reason = null, f = 0.92 + rnd() * 0.12;
      if (k === 23 && p.id === plans[0].id) { f = 1.65; } // a stuck valve: much more water than planned
      if (k === 9 && p.id === plans[plans.length - 1].id) { status = 'aborted'; reason = 'Low irrigation pressure'; f = 0.35; }
      if (rnd() < 0.04 && status === 'completed') { await query("INSERT INTO irrigation_runs (plan_id, greenhouse_id, zone_id, run_date, trigger_type, planned_duration_min, status, decision, source, recipe_id) VALUES (?,?,?,?,'schedule',0,'skipped','Substrate moisture above band','simulated',?)", [p.id, p.greenhouse_id, p.zone_id, d, rec ? rec.id : null]); continue; }
      const dur = Number(p.duration_min); const water = Math.round(Number(p.flow_l_per_min) * dur * f * 10) / 10;
      const ended = new Date(start.replace(' ', 'T')); ended.setMinutes(ended.getMinutes() + Math.round(dur * Math.min(1, f)));
      const endS = ended.getFullYear() + '-' + pad(ended.getMonth() + 1) + '-' + pad(ended.getDate()) + ' ' + pad(ended.getHours()) + ':' + pad(ended.getMinutes()) + ':00';
      const a = Math.round(water / 100 * 100) / 100; // 1:100 stock dosing
      const ins = await query("INSERT INTO irrigation_runs (plan_id, greenhouse_id, zone_id, run_date, trigger_type, planned_duration_min, started_at, ended_at, water_l, nutrient_a_l, nutrient_b_l, status, abort_reason, decision, source, recipe_id) VALUES (?,?,?,?,'schedule',?,?,?,?,?,?,?,?,?,'simulated',?)",
        [p.id, p.greenhouse_id, p.zone_id, d, dur, start, endS, water, rec ? a : Number(p.nutrient_a_l || 0), rec ? a : Number(p.nutrient_b_l || 0), status, reason, 'Scheduled run', rec ? rec.id : null]);
      runs++;
      if (rec) {
        const ec = Number(rec.target_ec) + (rnd() - 0.5) * 0.2; const drainEc = ec + 0.3 + rnd() * (k < 15 && p.greenhouse_id === ghs[1].id ? 1.4 : 0.6);
        await query("INSERT INTO fert_runs (run_id, recipe_id, greenhouse_id, mode, sp_ec, sp_ph, supply_ec_avg, supply_ph_avg, drain_ec_end, drain_ph_end, water_l, stock_a_l, stock_b_l, acid_l, cost, booked, status, source, started_at, ended_at) VALUES (?,?,?,'pi',?,?,?,?,?,?,?,?,?,?,?,1,?,'simulated',?,?)",
          [ins.insertId, rec.id, p.greenhouse_id, rec.target_ec, rec.target_ph, Math.round(ec * 100) / 100, Math.round((Number(rec.target_ph) + (rnd() - 0.5) * 0.2) * 100) / 100, Math.round(drainEc * 100) / 100, Math.round((Number(rec.target_ph) + 0.3 + rnd() * 0.3) * 100) / 100, water, a, a, Math.round(water / 4000 * 1000) / 1000, Math.round(water * 0.012 * 100) / 100, status, start, endS]);
        fr++;
      }
    }
  }
  // Stock-solution preparation, nutrient analyses, root-zone checks, soil tests, substrate history
  const emp = (await query("SELECT id FROM employees WHERE status='active' ORDER BY id LIMIT 2")).map(function (r) { return r.id; });
  let mixes = 0, an = 0, rz = 0, st = 0, sc = 0;
  const yr = String(new Date().getFullYear());
  for (const r of recipes) {
    const items = await query('SELECT i.tank, i.material_id, i.amount_per_l, m.unit FROM fert_recipe_items i JOIN materials m ON m.id=i.material_id WHERE i.recipe_id=?', [r.id]);
    for (const k of [-40, -20, -5]) for (const tank of ['A', 'B']) {
      const vol = 1000; mixes++;
      const mx = await query('INSERT INTO fert_mixes (mix_no, recipe_id, tank, volume_l, mixed_at, employee_id, stock_ec, stock_ph, notes, created_by) VALUES (?,?,?,?,?,?,?,?,?,?)', ['FM-' + yr + '-' + String(mixes).padStart(4, '0'), r.id, tank, vol, day(k) + ' 07:30:00', emp[0] || null, null, null, 'Tank ' + tank + ' refilled', uid]);
      for (const it of items.filter(function (i) { return i.tank === tank; })) await query('INSERT INTO fert_mix_lines (mix_id, material_id, quantity, unit, lot_no) VALUES (?,?,?,?,?)', [mx.insertId, it.material_id, Math.round(Number(it.amount_per_l) * vol / 1000 * 1000) / 1000, it.unit, null]);
    }
  }
  const ghOf = function (crop) { const p = plans.filter(function (x) { return String(x.crop_label).toLowerCase().indexOf(crop.toLowerCase()) >= 0; })[0]; return p ? p.greenhouse_id : ghs[0].id; };
  const analyses = [
    [-30, 'supply', 'Tomato', { n_no3: 196, n_nh4: 12, p: 46, k: 300, ca: 175, mg: 48, s: 62, fe: 1.1, mn: 0.55, zn: 0.12, b: 0.22, cu: 0.05, mo: 0.04, na: 18, cl: 25 }, 2.95, 5.8],
    [-30, 'drain', 'Tomato', { n_no3: 230, n_nh4: 2, p: 38, k: 320, ca: 240, mg: 70, s: 95, fe: 0.9, mn: 0.3, zn: 0.15, b: 0.35, cu: 0.05, mo: 0.03, na: 45, cl: 60 }, 3.6, 6.3],
    [-6, 'drain', 'Tomato', { n_no3: 210, n_nh4: 1, p: 14, k: 150, ca: 260, mg: 75, s: 110, fe: 0.6, mn: 0.15, zn: 0.12, b: 0.4, cu: 0.04, mo: 0.03, na: 80, cl: 110 }, 4.4, 6.6],
    [-12, 'supply', 'Cucumber', { n_no3: 180, n_nh4: 10, p: 40, k: 250, ca: 160, mg: 42, s: 55, fe: 1.0, mn: 0.5, zn: 0.1, b: 0.2, cu: 0.05, mo: 0.03, na: 15, cl: 22 }, 2.45, 5.9],
    [-12, 'water', 'Cucumber', { n_no3: 2, p: 0, k: 3, ca: 38, mg: 9, s: 12, na: 14, cl: 20 }, 0.35, 7.4]
  ];
  for (const a of analyses) {
    an++; const gh = ghOf(a[2]); const rec = recipes.filter(function (r) { return r.crop && r.crop.toLowerCase() === a[2].toLowerCase(); })[0];
    const cols = Object.keys(a[3]);
    await query('INSERT INTO nutrient_analyses (analysis_no, sampled_on, sample_type, greenhouse_id, recipe_id, lab, ec, ph, ' + cols.join(',') + ', alert_sent, created_by) VALUES (?,?,?,?,?,?,?,?,' + cols.map(function () { return '?'; }).join(',') + ',1,?)',
      ['NA-' + yr + '-' + String(an).padStart(4, '0'), day(a[0]), a[1], gh, a[1] === 'water' ? null : rec ? rec.id : null, 'Provincial agri-lab'].concat([a[4], a[5]], cols.map(function (k) { return a[3][k]; }), [uid]));
  }
  for (const g of ghs) {
    const zs = await query("SELECT id FROM zones WHERE greenhouse_id=? AND zone_type='production' ORDER BY code", [g.id]);
    for (let k = 14; k >= 0; k -= 2) for (const z of zs) {
      const bed = (await query('SELECT id FROM growing_beds WHERE zone_id=? ORDER BY code LIMIT 1', [z.id]))[0];
      const sup = 200; const salty = g.id === ghs[1].id && k <= 6; const drain = salty ? 30 + rnd() * 20 : 55 + rnd() * 30;
      const sec = 2.6 + rnd() * 0.4; const dec = sec + (salty ? 1.6 + rnd() * 0.5 : 0.3 + rnd() * 0.6);
      await query('INSERT INTO root_zone_checks (checked_at, greenhouse_id, zone_id, bed_id, supply_ml, drain_ml, supply_ec, drain_ec, supply_ph, drain_ph, moisture_pct, root_temp_c, notes, recorded_by) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
        [k === 0 ? todayNotAfter(15) : day(-k) + ' 15:00:00', g.id, z.id, bed ? bed.id : null, sup, Math.round(drain), Math.round(sec * 100) / 100, Math.round(dec * 100) / 100, 5.8, Math.round((6.1 + rnd() * 0.5) * 100) / 100, Math.round(55 + rnd() * 12), Math.round((19 + rnd() * 3) * 10) / 10, salty ? 'Drain EC rising' : null, uid]);
      rz++;
    }
    const soilBed = (await query("SELECT b.id, b.zone_id FROM growing_beds b WHERE b.greenhouse_id=? AND b.substrate LIKE '%soil%' ORDER BY b.code LIMIT 1", [g.id]))[0];
    if (soilBed) for (const k of [-300, -40]) {
      st++;
      await query('INSERT INTO soil_tests (test_no, sampled_on, greenhouse_id, zone_id, bed_id, lab, depth_cm, texture, ph, ec_e, om_pct, n_mg_kg, p_mg_kg, k_mg_kg, ca_mg_kg, mg_mg_kg, na_mg_kg, cl_mg_kg, cec, created_by) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
        ['ST-' + yr + '-' + String(st).padStart(4, '0'), day(k), g.id, soilBed.zone_id, soilBed.id, 'Provincial agri-lab', 20, 'Silty loam', k === -40 && g.id === ghs[0].id ? 7.9 : Math.round((6.3 + rnd() * 0.9) * 10) / 10, k === -40 && g.id === ghs[0].id ? 4.6 : Math.round((0.9 + rnd() * 1.0) * 10) / 10, Math.round((2.1 + rnd() * 1.4) * 10) / 10, Math.round(35 + rnd() * 25), Math.round(40 + rnd() * 50), Math.round(180 + rnd() * 120), Math.round(1500 + rnd() * 600), Math.round(170 + rnd() * 80), k === -40 && g.id === ghs[0].id ? 260 : 90, 120, 14.5, uid]);
    }
  }
  // Substrate history: coir slabs in one greenhouse installed two seasons ago (replacement due), one bed replaced
  const coco = (await query("SELECT id FROM substrate_types WHERE code='COCO-SLAB'"))[0];
  const rock = (await query("SELECT id FROM substrate_types WHERE code='ROCKWOOL'"))[0];
  if (coco) {
    await query("UPDATE growing_beds SET substrate_installed_on=? WHERE substrate_type_id=? AND greenhouse_id=?", [day(-745), coco.id, ghs[0].id]);
    await query("UPDATE growing_beds SET substrate_installed_on=? WHERE substrate_type_id=? AND greenhouse_id<>?", [day(-250), coco.id, ghs[0].id]);
    const one = (await query('SELECT id FROM growing_beds WHERE substrate_type_id=? AND greenhouse_id=? ORDER BY code DESC LIMIT 1', [coco.id, ghs[0].id]))[0];
    if (one && rock) {
      await query("INSERT INTO substrate_changes (bed_id, changed_on, old_type_id, new_type_id, reason, cost, notes, recorded_by) VALUES (?,?,?,?,'disease',?,?,?)", [one.id, day(-90), rock.id, coco.id, 660, 'Pythium in rockwool; replaced with coir', uid]);
      await query('UPDATE growing_beds SET substrate_installed_on=? WHERE id=?', [day(-90), one.id]); sc++;
    }
  }
  return { strategies: ghs.length, irrigation_runs: runs, fert_runs: fr, mixes: mixes, analyses: an, root_zone_checks: rz, soil_tests: st, substrate_changes: sc };
}

module.exports = { TABLES, COLUMNS, ELEMENTS, ANALYTES, IRRIGATION_METHODS, SUBSTRATE_KINDS, SAMPLE_TYPES, COMPOSITIONS, mapSubstrate, ensureData, seedDemo };
