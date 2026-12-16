'use strict';
/**
 * Greenhouse structure and cultivation records (SRS 3.1, 3.2):
 *   greenhouses.*        construction (covering, frame, year built, gutter height), heating/cooling, plant capacity
 *   zones.x_m..width_m   where a zone lies on the greenhouse floor (metres from the south-west corner)
 *   growing_beds         beds, benches, gutters and channels inside a zone, with size, position, substrate and capacity
 *   planting_records     a batch planted (sown, planted or transplanted) in a bed, until it is removed
 *   crop_activities      pruning, training, pollination, deleafing and the other crop work done on a batch
 *   greenhouse_log       the greenhouse's own history: construction, renovation, repairs, inspections, cleaning, incidents
 *   crops.family         botanical family, and crops.rotation_gap_days: how long the same family should stay out
 *                        of a soil bed before it is grown there again (empty = no rotation rule)
 */
const T = ' ENGINE=InnoDB DEFAULT CHARSET=utf8mb4';

const BED_TYPES = ['bed', 'bench', 'gutter', 'trough', 'nft_channel', 'pot_area', 'other'];
const ACTIVITY_TYPES = ['pruning', 'training', 'pollination', 'deleafing', 'topping', 'thinning', 'staking', 'disbudding', 'spacing', 'other'];
const LOG_TYPES = ['construction', 'renovation', 'repair', 'inspection', 'cleaning', 'disinfection', 'incident', 'other'];
const REMOVAL_REASONS = ['harvested', 'transplanted', 'failed', 'cleared'];

const TABLES = [
  { name: 'growing_beds', ddl: "CREATE TABLE IF NOT EXISTS growing_beds (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, greenhouse_id INT UNSIGNED NOT NULL, zone_id INT UNSIGNED NULL, code VARCHAR(40) NOT NULL, bed_type VARCHAR(16) NOT NULL DEFAULT 'bed', length_m DECIMAL(8,2) NULL, width_m DECIMAL(8,2) NULL, x_m DECIMAL(8,2) NULL, y_m DECIMAL(8,2) NULL, plant_capacity INT UNSIGNED NULL, substrate VARCHAR(60) NULL, status VARCHAR(16) NOT NULL DEFAULT 'active', notes VARCHAR(255) NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE KEY uq_bed (greenhouse_id, code), KEY idx_bed_zone (zone_id), CONSTRAINT fk_bed_gh FOREIGN KEY (greenhouse_id) REFERENCES greenhouses(id), CONSTRAINT fk_bed_zone FOREIGN KEY (zone_id) REFERENCES zones(id) ON DELETE SET NULL)" + T },
  { name: 'planting_records', ddl: "CREATE TABLE IF NOT EXISTS planting_records (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, batch_id INT UNSIGNED NOT NULL, bed_id INT UNSIGNED NOT NULL, method VARCHAR(16) NOT NULL DEFAULT 'planting', planted_on DATE NOT NULL, plants INT UNSIGNED NULL, from_bed_id INT UNSIGNED NULL, removed_on DATE NULL, removal_reason VARCHAR(16) NULL, notes VARCHAR(255) NULL, recorded_by INT UNSIGNED NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, KEY idx_pr_batch (batch_id), KEY idx_pr_bed (bed_id, removed_on), CONSTRAINT fk_pr_batch FOREIGN KEY (batch_id) REFERENCES batches(id), CONSTRAINT fk_pr_bed FOREIGN KEY (bed_id) REFERENCES growing_beds(id))" + T },
  { name: 'crop_activities', ddl: "CREATE TABLE IF NOT EXISTS crop_activities (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, batch_id INT UNSIGNED NOT NULL, bed_id INT UNSIGNED NULL, activity_type VARCHAR(16) NOT NULL, performed_on DATE NOT NULL, plants_count INT UNSIGNED NULL, area_m2 DECIMAL(10,2) NULL, labour_hours DECIMAL(8,2) NULL, employee_id INT UNSIGNED NULL, notes VARCHAR(255) NULL, recorded_by INT UNSIGNED NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, KEY idx_ca_batch (batch_id, performed_on), KEY idx_ca_date (performed_on), CONSTRAINT fk_ca_batch FOREIGN KEY (batch_id) REFERENCES batches(id), CONSTRAINT fk_ca_bed FOREIGN KEY (bed_id) REFERENCES growing_beds(id) ON DELETE SET NULL)" + T },
  { name: 'greenhouse_log', ddl: "CREATE TABLE IF NOT EXISTS greenhouse_log (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, greenhouse_id INT UNSIGNED NOT NULL, entry_date DATE NOT NULL, entry_type VARCHAR(16) NOT NULL DEFAULT 'other', title VARCHAR(160) NOT NULL, description TEXT NULL, cost DECIMAL(12,2) NULL, recorded_by INT UNSIGNED NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, KEY idx_ghl (greenhouse_id, entry_date), CONSTRAINT fk_ghl_gh FOREIGN KEY (greenhouse_id) REFERENCES greenhouses(id))" + T }
];

const COLUMNS = [
  { table: 'greenhouses', column: 'covering_material', ddl: 'VARCHAR(80) NULL' },
  { table: 'greenhouses', column: 'frame_material', ddl: 'VARCHAR(80) NULL' },
  { table: 'greenhouses', column: 'year_built', ddl: 'SMALLINT UNSIGNED NULL' },
  { table: 'greenhouses', column: 'gutter_height_m', ddl: 'DECIMAL(5,2) NULL' },
  { table: 'greenhouses', column: 'heating_system', ddl: 'VARCHAR(120) NULL' },
  { table: 'greenhouses', column: 'cooling_system', ddl: 'VARCHAR(120) NULL' },
  { table: 'greenhouses', column: 'plant_capacity', ddl: 'INT UNSIGNED NULL' },
  { table: 'greenhouses', column: 'structure_notes', ddl: 'VARCHAR(255) NULL' },
  { table: 'zones', column: 'x_m', ddl: 'DECIMAL(8,2) NULL' },
  { table: 'zones', column: 'y_m', ddl: 'DECIMAL(8,2) NULL' },
  { table: 'zones', column: 'length_m', ddl: 'DECIMAL(8,2) NULL' },
  { table: 'zones', column: 'width_m', ddl: 'DECIMAL(8,2) NULL' },
  { table: 'crops', column: 'family', ddl: 'VARCHAR(60) NULL' },
  { table: 'crops', column: 'rotation_gap_days', ddl: 'SMALLINT UNSIGNED NULL' }
];

/** Botanical family of common crops by name, and the families with a soil rotation rule (days). */
const FAMILY_BY_NAME = [
  [/tomato|pepper|chili|chilli|eggplant|aubergine|potato|petunia|physalis/i, 'Solanaceae'], [/cucumber|melon|squash|zucchini|courgette|pumpkin|gourd/i, 'Cucurbitaceae'],
  [/lettuce|chrysanthemum|gerbera|sunflower|endive|chicory|stevia|artichoke/i, 'Asteraceae'], [/strawberry|rose\b|^rose/i, 'Rosaceae'], [/rice|wheat|corn|maize|grass/i, 'Poaceae'],
  [/basil|mint|thyme|oregano|sage|rosemary/i, 'Lamiaceae'], [/cabbage|kale|broccoli|cauliflower|pak choi|bok choy|radish|rocket|arugula|mustard|microgreen/i, 'Brassicaceae'],
  [/bean|pea\b|^pea/i, 'Fabaceae'], [/spinach|chard|beet/i, 'Amaranthaceae'], [/celery|parsley|coriander|dill|carrot|fennel/i, 'Apiaceae'], [/lily|tulip/i, 'Liliaceae']
];
const FAMILY_GAP = { Solanaceae: 365, Cucurbitaceae: 365, Brassicaceae: 365, Fabaceae: 365, Liliaceae: 365, Rosaceae: 365, Asteraceae: 180 };
const familyOf = function (name) { for (const f of FAMILY_BY_NAME) if (f[0].test(String(name || ''))) return f[1]; return null; };
const NEW_CATEGORIES = [['herbs', 'Herbs', '香草'], ['specialty', 'Specialty crops', '特色作物']];

/** Lay out a greenhouse's zones that have floor area and no position: side by side along its length, full width. */
async function layoutZones(query, gh) {
  const width = Number(gh.width_m); if (!(width > 0)) return 0;
  const zs = await query("SELECT id, area_m2, length_m FROM zones WHERE greenhouse_id=? AND area_m2 > 0 ORDER BY (zone_type='production') DESC, code", [gh.id]);
  if (!zs.length || zs.some(function (z) { return z.length_m !== null; })) return 0;
  let x = 0;
  for (const z of zs) {
    const len = Math.round(Number(z.area_m2) / width * 100) / 100;
    await query('UPDATE zones SET x_m=?, y_m=0, length_m=?, width_m=? WHERE id=?', [x, len, width, z.id]);
    x += len;
  }
  return zs.length;
}

/** Existing databases: crop families and rotation gaps from the crop names, new crop categories, zone positions. */
async function ensureData(query) {
  const made = [];
  const crops = await query('SELECT id, name_en FROM crops WHERE family IS NULL');
  let n = 0;
  for (const c of crops) {
    const f = familyOf(c.name_en); if (!f) continue;
    await query('UPDATE crops SET family=?, rotation_gap_days=IFNULL(rotation_gap_days, ?) WHERE id=?', [f, FAMILY_GAP[f] || null, c.id]); n++;
  }
  if (n) made.push('crops.family for ' + n);
  if (Number((await query("SELECT COUNT(*) AS n FROM lookups WHERE list='crop_category'"))[0].n)) {
    const max = Number((await query("SELECT IFNULL(MAX(sort_order),0) AS m FROM lookups WHERE list='crop_category'"))[0].m);
    let k = 0;
    for (const c of NEW_CATEGORIES) {
      if ((await query("SELECT id FROM lookups WHERE list='crop_category' AND code=?", [c[0]])).length) continue;
      k++; await query("INSERT INTO lookups (list, code, name_en, name_zh, sort_order) VALUES ('crop_category',?,?,?,?)", [c[0], c[1], c[2], max + k * 10]);
    }
    if (k) made.push('lookups.crop_category +' + k);
  }
  let z = 0;
  for (const gh of await query('SELECT id, width_m FROM greenhouses')) z += await layoutZones(query, gh);
  if (z) made.push('zone layout for ' + z + ' zone(s)');
  return made;
}

/** Beds across a zone: rows running the zone's width, one every pitch metres, with a margin for the paths. */
function bedGeometry(zone, opts) {
  const o = opts || {};
  const pitch = Number(o.pitch_m) || 3, bw = Number(o.bed_width_m) || 1.2, margin = o.margin_m === undefined ? 1.5 : Number(o.margin_m);
  const zl = Number(zone.length_m), zw = Number(zone.width_m);
  if (!(zl > 0 && zw > 0)) return [];
  const n = Math.max(0, Math.floor((zl - (pitch - bw)) / pitch));
  const out = []; const start = Number(zone.x_m) + (zl - (n * pitch - (pitch - bw))) / 2;
  for (let i = 0; i < n; i++) out.push({ x_m: Math.round((start + i * pitch) * 100) / 100, y_m: Number(zone.y_m) + margin, width_m: bw, length_m: Math.round((zw - 2 * margin) * 100) / 100 });
  return out;
}

/** Demo data for a seeded database: construction details, beds in every growing zone, plantings for the batches, crop work and greenhouse history. */
async function seedDemo(query, opts) {
  const o = opts || {}; const uid = o.userId || null;
  if (Number((await query('SELECT COUNT(*) AS n FROM growing_beds'))[0].n)) return 'already seeded';
  const pad = function (v) { return String(v).padStart(2, '0'); };
  const day = function (d0, k) { const d = d0 ? new Date(String(d0).slice(0, 10) + 'T00:00:00') : new Date(); d.setDate(d.getDate() + (k || 0)); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); };
  const ds = function (v) { if (!v) return null; if (v instanceof Date) return v.getFullYear() + '-' + pad(v.getMonth() + 1) + '-' + pad(v.getDate()); return String(v).slice(0, 10); };
  const today = day(null, 0);
  const ghs = await query('SELECT id, code, width_m, length_m FROM greenhouses ORDER BY code');
  let beds = 0, plantings = 0, acts = 0, logs = 0;
  for (let gi = 0; gi < ghs.length; gi++) {
    const gh = ghs[gi]; const year = 2018 + gi;
    await query('UPDATE greenhouses SET covering_material=IFNULL(covering_material,?), frame_material=IFNULL(frame_material,?), year_built=IFNULL(year_built,?), gutter_height_m=IFNULL(gutter_height_m,?), heating_system=IFNULL(heating_system,?), cooling_system=IFNULL(cooling_system,?), plant_capacity=IFNULL(plant_capacity,?) WHERE id=?',
      [gi % 2 ? 'Diffuse glass 4 mm' : 'Float glass 4 mm', 'Galvanised steel (Venlo)', year, 4.5, 'Hot-water pipe rail, gas boiler', 'Roof vents, pad-and-fan, shade screen', 24000, gh.id]);
    await layoutZones(query, gh);
    const zones = await query("SELECT * FROM zones WHERE greenhouse_id=? AND zone_type IN ('production','nursery') AND length_m IS NOT NULL ORDER BY code", [gh.id]);
    const zoneBeds = {};
    for (const z of zones) {
      const nursery = z.zone_type === 'nursery'; const soil = z.code === 'Z1';
      const geo = bedGeometry(z, nursery ? { pitch_m: 2.4, bed_width_m: 1.6 } : {});
      zoneBeds[z.id] = [];
      for (let i = 0; i < geo.length; i++) {
        const g = geo[i]; const code = z.code + '-' + (nursery ? 'T' : 'B') + pad(i + 1);
        const cap = nursery ? null : Math.round(g.length_m * 2 / 0.5);
        const ins = await query('INSERT INTO growing_beds (greenhouse_id, zone_id, code, bed_type, length_m, width_m, x_m, y_m, plant_capacity, substrate, status) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
          [gh.id, z.id, code, nursery ? 'bench' : soil ? 'bed' : 'gutter', g.length_m, g.width_m, g.x_m, g.y_m, cap, nursery ? 'Trays on bench' : soil ? 'Soil' : 'Coco coir slabs', gi === 0 && z.code === 'Z2' && i === geo.length - 1 ? 'out_of_service' : 'active']);
        zoneBeds[z.id].push({ id: ins.insertId, free: '0000-00-00', area: Number(z.area_m2) / geo.length, cap: cap, ok: !(gi === 0 && z.code === 'Z2' && i === geo.length - 1) });
        beds++;
      }
    }
    // Plantings: each batch takes the beds of its zone that are free on its start date (about its gross area's worth)
    const batches = await query('SELECT id, zone_id, start_date, harvest_date, status, area_m2, quantity FROM batches WHERE greenhouse_id=? AND zone_id IS NOT NULL ORDER BY start_date, id', [gh.id]);
    for (const b of batches) {
      const list = zoneBeds[b.zone_id]; if (!list || !list.length) continue;
      const start = ds(b.start_date); const end = b.status === 'completed' ? (ds(b.harvest_date) || start) : null;
      if (end && end < start) continue;
      const want = Math.max(1, Math.min(list.length, Math.ceil((Number(b.area_m2) || list[0].area) / list[0].area)));
      const free = list.filter(function (x) { return x.ok && x.free <= start; }).slice(0, want);
      for (const bed of free) {
        await query('INSERT INTO planting_records (batch_id, bed_id, method, planted_on, plants, removed_on, removal_reason, recorded_by) VALUES (?,?,?,?,?,?,?,?)',
          [b.id, bed.id, 'planting', start, bed.cap, end, end ? 'harvested' : null, uid]);
        bed.free = end ? day(end, 1) : '9999-12-31'; plantings++;
      }
    }
    // Greenhouse history
    const L = [
      [year + '-03-15', 'construction', 'Greenhouse built and handed over', 'Venlo glasshouse ' + Number(gh.length_m) + ' × ' + Number(gh.width_m) + ' m, gutter 4.5 m; heating and irrigation commissioned.', null],
      [day(today, -400 + gi * 7), 'inspection', 'Annual structural inspection', 'Gutters, glazing clips and roof-vent racks checked; two clips replaced.', 1200],
      [day(today, -210 + gi * 5), 'repair', gi % 2 ? 'Shade screen motor replaced' : 'Hail damage: 6 roof panes replaced', gi % 2 ? 'Screen drive motor burnt out; replaced and limit switches re-set.' : 'Hailstorm broke six roof panes over zone Z2; replaced the same week, crop under the panes covered.', gi % 2 ? 3800 : 5400],
      [day(today, -120 + gi * 3), 'disinfection', 'Between-crop clean-out and disinfection', 'Crop debris removed, floor and gutters washed, hydrogen peroxide disinfection of benches and drippers.', 900],
      [day(today, -30 + gi), 'cleaning', 'Roof washed for winter light', 'Roof glass washed with acid cleaner to remove summer whitewash.', 2600]
    ];
    if (gi === 0) L.push([day(today, -75), 'renovation', 'LED interlighting added in zone Z1', 'Two rows of LED interlighting per bed hung in Z1 for winter production.', 48000], [day(today, -12), 'incident', 'Boiler stop overnight', 'Gas boiler tripped at 02:10; minimum 11.8 °C reached before restart at 04:30. No visible crop damage.', null]);
    for (const e of L) { await query('INSERT INTO greenhouse_log (greenhouse_id, entry_date, entry_type, title, description, cost, recorded_by) VALUES (?,?,?,?,?,?,?)', [gh.id, e[0], e[1], e[2], e[3], e[4], uid]); logs++; }
  }
  // Crop work on the batches growing now (and a few finished ones), every 8-12 days
  const emp = (await query("SELECT id FROM employees WHERE status='active' ORDER BY id LIMIT 3")).map(function (r) { return r.id; });
  const work = await query("SELECT b.id, b.start_date, b.harvest_date, b.status, c.name_en FROM batches b JOIN crops c ON c.id=b.crop_id WHERE b.zone_id IS NOT NULL AND (b.status<>'completed' OR b.harvest_date >= ?) ORDER BY b.start_date DESC LIMIT 12", [day(today, -120)]);
  for (let wi = 0; wi < work.length; wi++) {
    const b = work[wi]; const name = String(b.name_en);
    const seq = /tomato/i.test(name) ? ['pruning', 'training', 'pollination', 'deleafing'] : /cucumber|melon/i.test(name) ? ['training', 'pruning', 'deleafing'] : /pepper/i.test(name) ? ['pruning', 'staking', 'training'] : /rose|chrysanthemum/i.test(name) ? ['disbudding', 'pruning'] : ['thinning', 'spacing'];
    const s = ds(b.start_date); const e = b.status === 'completed' ? ds(b.harvest_date) : today;
    const bed = (await query('SELECT bed_id FROM planting_records WHERE batch_id=? ORDER BY id LIMIT 1', [b.id]))[0];
    let k = 0;
    for (let d = day(s, 10); d <= e && k < 6; d = day(d, 8 + (k % 3) * 2), k++) {
      const t = seq[k % seq.length];
      await query('INSERT INTO crop_activities (batch_id, bed_id, activity_type, performed_on, plants_count, labour_hours, employee_id, notes, recorded_by) VALUES (?,?,?,?,?,?,?,?,?)',
        [b.id, bed ? bed.bed_id : null, t, d, 400 + (k * 37) % 300, 2 + (k % 4), emp.length ? emp[(wi + k) % emp.length] : null, t === 'pollination' ? 'Bumblebee hive checked, flowers visited' : null, uid]);
      acts++;
    }
  }
  return { beds: beds, plantings: plantings, activities: acts, log_entries: logs };
}

/** A completed batch leaves its beds: open plantings end on the harvest date (not before they started). */
async function closePlantings(query, batchId, date) {
  const res = await query("UPDATE planting_records SET removed_on=GREATEST(planted_on, ?), removal_reason='harvested' WHERE batch_id=? AND removed_on IS NULL", [date, batchId]);
  return res && res.affectedRows ? res.affectedRows : 0;
}

module.exports = { closePlantings, TABLES, COLUMNS, BED_TYPES, ACTIVITY_TYPES, LOG_TYPES, REMOVAL_REASONS, FAMILY_GAP, familyOf, bedGeometry, layoutZones, ensureData, seedDemo };
