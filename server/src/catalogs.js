'use strict';
/**
 * Business catalogues that live in the database and are edited in Settings / Crops & Varieties:
 *   pests       pest & disease catalogue of the risk model (host crop categories, rule weights, advice)
 *   lookups     editable value lists (crop categories, expense categories)
 *   crops       plant form and growing system (drive the growth view), crop photos (crop_photos)
 *   settings    climate-compliance cut-offs and valid sensor ranges
 * The values below are only the first-install defaults: ensureCatalogs() writes them when a list is still empty
 * (or a key is missing) and never overwrites what an administrator has changed. Called at the end of every
 * migration and by the demo seed after the crops are inserted.
 */
const fs = require('fs');
const path = require('path');

const T = ' ENGINE=InnoDB DEFAULT CHARSET=utf8mb4';
/** Tables (also in database/schema.sql). */
const TABLES = [
  { name: 'pests', ddl: 'CREATE TABLE IF NOT EXISTS pests (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, code VARCHAR(40) NOT NULL, name_en VARCHAR(120) NOT NULL, name_zh VARCHAR(120) NULL, ' +
    "kind VARCHAR(12) NOT NULL DEFAULT 'pest', hosts VARCHAR(255) NOT NULL DEFAULT '', rule TEXT NOT NULL, advice_en VARCHAR(1000) NULL, advice_zh VARCHAR(1000) NULL, " +
    'is_active TINYINT(1) NOT NULL DEFAULT 1, sort_order INT NOT NULL DEFAULT 0, updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE KEY uq_pest_code (code))' + T },
  { name: 'lookups', ddl: 'CREATE TABLE IF NOT EXISTS lookups (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, list VARCHAR(40) NOT NULL, code VARCHAR(40) NOT NULL, name_en VARCHAR(120) NOT NULL, name_zh VARCHAR(120) NULL, ' +
    'sort_order INT NOT NULL DEFAULT 0, is_active TINYINT(1) NOT NULL DEFAULT 1, UNIQUE KEY uq_lookup (list, code))' + T },
  { name: 'crop_photos', ddl: 'CREATE TABLE IF NOT EXISTS crop_photos (crop_id INT UNSIGNED NOT NULL PRIMARY KEY, mime VARCHAR(40) NOT NULL, data MEDIUMTEXT NOT NULL, credit VARCHAR(255) NULL, ' +
    'updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, CONSTRAINT fk_cphoto_crop FOREIGN KEY (crop_id) REFERENCES crops(id) ON DELETE CASCADE)' + T },
  // Closed-loop control: the climate target each greenhouse is controlled to (from the crops growing in it) and
  // temporary corrections (e.g. lower humidity while grey-mould risk is high)
  { name: 'climate_targets', ddl: 'CREATE TABLE IF NOT EXISTS climate_targets (greenhouse_id INT UNSIGNED NOT NULL PRIMARY KEY, temp_min DECIMAL(5,2) NULL, temp_max DECIMAL(5,2) NULL, hum_min DECIMAL(5,2) NULL, hum_max DECIMAL(5,2) NULL, ' +
    'soil_min DECIMAL(5,2) NULL, soil_max DECIMAL(5,2) NULL, dli_target DECIMAL(5,2) NULL, photoperiod_h DECIMAL(4,1) NULL, co2_min INT NULL, co2_max INT NULL, light_max INT NULL, lights_start DECIMAL(4,2) NULL, water_factor DECIMAL(4,2) NULL, crops INT NOT NULL DEFAULT 0, source VARCHAR(12) NOT NULL, detail VARCHAR(500) NULL, updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, ' +
    'CONSTRAINT fk_ct_gh FOREIGN KEY (greenhouse_id) REFERENCES greenhouses(id) ON DELETE CASCADE)' + T },
  { name: 'climate_adjustments', ddl: 'CREATE TABLE IF NOT EXISTS climate_adjustments (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, greenhouse_id INT UNSIGNED NOT NULL, field VARCHAR(12) NOT NULL, delta DECIMAL(5,2) NOT NULL, ' +
    'source_code VARCHAR(40) NOT NULL, reason VARCHAR(255) NULL, expires_at DATETIME NOT NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE KEY uq_cadj (greenhouse_id, field, source_code), ' +
    'CONSTRAINT fk_cadj_gh FOREIGN KEY (greenhouse_id) REFERENCES greenhouses(id) ON DELETE CASCADE)' + T },
  // Scenario analysis and energy-optimiser runs over the greenhouse model (cps/scenario.js, cps/energy.js)
  { name: 'scenario_runs', ddl: "CREATE TABLE IF NOT EXISTS scenario_runs (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, kind VARCHAR(12) NOT NULL DEFAULT 'scenario', name VARCHAR(150) NOT NULL, greenhouse_id INT UNSIGNED NULL, params MEDIUMTEXT NOT NULL, result MEDIUMTEXT NULL, applied TINYINT(1) NOT NULL DEFAULT 0, created_by INT UNSIGNED NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, KEY idx_scn_kind (kind, created_at), CONSTRAINT fk_scn_gh FOREIGN KEY (greenhouse_id) REFERENCES greenhouses(id) ON DELETE CASCADE)" + T },
  // Image-based crop monitoring: photos, hand-labelled masks for training, and the analysis of the vision model
  { name: 'crop_images', ddl: "CREATE TABLE IF NOT EXISTS crop_images (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, greenhouse_id INT UNSIGNED NULL, zone_id INT UNSIGNED NULL, batch_id INT UNSIGNED NULL, taken_at DATETIME NOT NULL, mime VARCHAR(40) NOT NULL, data MEDIUMTEXT NOT NULL, width INT NULL, height INT NULL, source VARCHAR(12) NOT NULL DEFAULT 'upload', label_mask MEDIUMTEXT NULL, labelled_by INT UNSIGNED NULL, use_for_training TINYINT(1) NOT NULL DEFAULT 0, analysis MEDIUMTEXT NULL, model_version INT NULL, canopy_pct DECIMAL(5,1) NULL, symptom_pct DECIMAL(5,1) NULL, top_class VARCHAR(20) NULL, status VARCHAR(12) NOT NULL DEFAULT 'new', scouting_id INT UNSIGNED NULL, notes VARCHAR(255) NULL, created_by INT UNSIGNED NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, KEY idx_ci_gh (greenhouse_id, taken_at), CONSTRAINT fk_ci_gh FOREIGN KEY (greenhouse_id) REFERENCES greenhouses(id) ON DELETE SET NULL, CONSTRAINT fk_ci_batch FOREIGN KEY (batch_id) REFERENCES batches(id) ON DELETE SET NULL)" + T }
];
/** Columns (also in database/schema.sql). */
const COLUMNS = [
  { table: 'crops', column: 'plant_form', ddl: 'VARCHAR(20) NULL' },
  { table: 'crops', column: 'growing_system', ddl: 'VARCHAR(20) NULL' },
  // Per-device override of the valid sensor range: JSON {"metric": [min, max]}
  { table: 'devices', column: 'valid_ranges', ddl: 'TEXT NULL' },
  // A rule can follow the greenhouse's climate target (temp_min/temp_max/hum_min/hum_max + offset) instead of a fixed threshold
  { table: 'automation_rules', column: 'track_target', ddl: 'VARCHAR(12) NULL' },
  { table: 'automation_rules', column: 'track_offset', ddl: 'DECIMAL(6,2) NOT NULL DEFAULT 0' },
  // Substrate moisture band of a crop (volumetric %); drives skipping / lengthening scheduled irrigation
  { table: 'crops', column: 'soil_moisture_min', ddl: 'DECIMAL(5,2) NULL' },
  { table: 'crops', column: 'soil_moisture_max', ddl: 'DECIMAL(5,2) NULL' },
  // Why a scheduled irrigation run was skipped, shortened or lengthened
  { table: 'irrigation_runs', column: 'decision', ddl: 'VARCHAR(255) NULL' },
  // Light and CO2 per crop and growth stage: daily light integral (mol/m2/d), photoperiod (h), CO2 band (ppm)
  { table: 'crops', column: 'dli_target', ddl: 'DECIMAL(5,2) NULL' }, { table: 'crops', column: 'photoperiod_h', ddl: 'DECIMAL(4,1) NULL' },
  { table: 'crops', column: 'co2_min', ddl: 'INT NULL' }, { table: 'crops', column: 'co2_max', ddl: 'INT NULL' },
  { table: 'growth_stages', column: 'dli_target', ddl: 'DECIMAL(5,2) NULL' }, { table: 'growth_stages', column: 'photoperiod_h', ddl: 'DECIMAL(4,1) NULL' },
  { table: 'growth_stages', column: 'co2_min', ddl: 'INT NULL' }, { table: 'growth_stages', column: 'co2_max', ddl: 'INT NULL' },
  { table: 'climate_targets', column: 'dli_target', ddl: 'DECIMAL(5,2) NULL' }, { table: 'climate_targets', column: 'photoperiod_h', ddl: 'DECIMAL(4,1) NULL' },
  { table: 'climate_targets', column: 'co2_min', ddl: 'INT NULL' }, { table: 'climate_targets', column: 'co2_max', ddl: 'INT NULL' },
  { table: 'climate_targets', column: 'light_max', ddl: 'INT NULL' }, { table: 'climate_targets', column: 'lights_start', ddl: 'DECIMAL(4,2) NULL' },
  // Daily mean CO2 (crop model input)
  { table: 'climate_daily', column: 'co2_mean', ddl: 'DECIMAL(7,1) NULL' }
];

/**
 * Light and CO2 defaults per crop: [DLI mol/m2/d, photoperiod h, CO2 min, CO2 max] (horticultural guidance: e.g. tomato
 * and cucumber 20-30 mol/m2/d with 800-1000 ppm enrichment, lettuce 12-17 mol/m2/d, chrysanthemum short-day 12 h).
 * null CO2: no enrichment. By crop code, else by category. Stage factors scale the DLI: germination needs little light.
 */
const CROP_LIGHT_CO2 = { 'CR-001': [14, 14, null, null], 'CR-002': [22, 16, 800, 1000], 'CR-003': [20, 16, 800, 1000], 'CR-004': [14, 16, 700, 1000], 'CR-005': [20, 16, 800, 1000],
  'CR-006': [17, 14, 700, 900], 'CR-007': [22, 16, 800, 1000], 'CR-008': [18, 16, 700, 1000], 'CR-009': [16, 12, 700, 1000], 'CR-010': [12, 16, 600, 900], 'CR-011': [10, 16, 600, 900], 'CR-012': [8, 16, null, null] };
const CATEGORY_LIGHT_CO2 = { vegetables: [18, 16, 800, 1000], fruits: [18, 16, 800, 1000], flowers: [15, 16, 700, 1000], seedlings: [11, 16, 600, 900], rice: [14, 14, null, null], others: [10, 16, null, null] };
/** Share of the crop's DLI a stage gets, and whether CO2 is enriched, from the stage name. */
function stageLightFactor(name) {
  const n = String(name || '').toLowerCase();
  if (/sow|germin|soak/.test(n)) return [0.3, false];
  if (/seedling|nursery|hardening/.test(n)) return [0.7, true];
  return [1, true];
}


/** Features the pest rules may weight (computed in lib/ai.js pestFeatures). */
const PEST_FEATS = ['h_botrytis_7d', 'h_downy_7d', 'h_powdery_7d', 'h_hot_dry_7d', 'h_rh95_7d', 't_mean_7d', 'rh_mean_7d', 'gdd10_7d', 'h_cold_7d', 'soil_mean_7d', 'prev', 'host'];

/** Default pest catalogue. rule: logit weights of the rule index (_ = intercept); thresholds follow common IPM guidance. */
const DEFAULT_PESTS = [
  { code: 'BOTRYTIS', en: 'Grey mould (Botrytis)', zh: '灰霉病', kind: 'disease', hosts: ['vegetables', 'fruits', 'flowers', 'seedlings'], rule: { _: -3.0, h_botrytis_7d: 0.045, prev: 1.6, host: 0.6 },
    advice: ['Ventilate and heat briefly at dusk to keep RH below 85 %; remove infected plant parts; avoid overhead watering late in the day.', '傍晚短时通风加温使湿度低于85%；清除病残体；避免傍晚喷淋。'] },
  { code: 'DOWNY', en: 'Downy mildew', zh: '霜霉病', kind: 'disease', hosts: ['vegetables', 'flowers'], rule: { _: -3.2, h_downy_7d: 0.06, h_rh95_7d: 0.03, prev: 1.6, host: 0.5 },
    advice: ['Prevent leaf wetness: raise night temperature 1-2 C, ventilate before sunrise, water in the morning.', '防止叶面结露：夜温提高1-2℃，日出前通风，上午浇水。'] },
  { code: 'POWDERY', en: 'Powdery mildew', zh: '白粉病', kind: 'disease', hosts: ['vegetables', 'fruits', 'flowers'], rule: { _: -3.6, h_powdery_7d: 0.016, h_rh95_7d: -0.02, prev: 1.5, host: 0.5 },
    advice: ['Inspect leaf undersides of cucurbits and peppers; keep air moving; apply sulphur or biological fungicide at first spots.', '检查瓜类、辣椒叶背；加强空气流动；初见病斑时使用硫磺或生物杀菌剂。'] },
  { code: 'DAMPING', en: 'Damping-off (Pythium)', zh: '猝倒病', kind: 'disease', hosts: ['rice', 'seedlings', 'vegetables'], rule: { _: -3.4, soil_mean_7d: 0.05, h_cold_7d: 0.02, h_rh95_7d: 0.02, prev: 1.4, host: 0.4 },
    advice: ['Let substrate dry between waterings, keep root zone above 18 C, use clean trays and media.', '两次浇水间让基质适当变干，根区保持18℃以上，使用洁净穴盘与基质。'] },
  { code: 'APHID', en: 'Aphids', zh: '蚜虫', kind: 'pest', hosts: ['vegetables', 'fruits', 'flowers', 'seedlings'], rule: { _: -2.6, gdd10_7d: 0.02, prev: 1.8, host: 0.5 },
    advice: ['Check yellow sticky traps and growing tips twice a week; release parasitoids (Aphidius) at first colonies.', '每周两次检查黄板和生长点；初见蚜群时释放蚜茧蜂。'] },
  { code: 'WHITEFLY', en: 'Whitefly', zh: '白粉虱', kind: 'pest', hosts: ['vegetables', 'flowers'], rule: { _: -3.4, gdd10_7d: 0.03, prev: 1.8, host: 0.5 },
    advice: ['Yellow sticky traps at canopy height; Encarsia formosa releases; screen vents.', '冠层高度悬挂黄板；释放丽蚜小蜂；通风口加防虫网。'] },
  { code: 'THRIPS', en: 'Thrips', zh: '蓟马', kind: 'pest', hosts: ['vegetables', 'flowers', 'fruits'], rule: { _: -3.3, gdd10_7d: 0.025, h_hot_dry_7d: 0.02, prev: 1.7, host: 0.5 },
    advice: ['Blue sticky traps; predatory mites (Amblyseius) preventively; remove weeds around the greenhouse.', '悬挂蓝板；预防性释放捕食螨；清除温室周边杂草。'] },
  { code: 'SPIDER_MITE', en: 'Spider mites', zh: '红蜘蛛', kind: 'pest', hosts: ['vegetables', 'fruits', 'flowers'], rule: { _: -3.6, h_hot_dry_7d: 0.06, prev: 1.8, host: 0.5 },
    advice: ['Raise humidity in hot spells (fogging), check leaf undersides, release Phytoseiulus at first hotspots.', '高温期增加湿度（喷雾），检查叶背，初见点片时释放智利小植绥螨。'] }
];

/** Default value lists: [code, English, Chinese]. */
const DEFAULT_LOOKUPS = {
  crop_category: [['rice', 'Rice', '水稻'], ['vegetables', 'Vegetables', '蔬菜'], ['fruits', 'Fruits', '水果'], ['flowers', 'Flowers', '花卉'], ['seedlings', 'Seedlings', '育苗'], ['ornamentals', 'Ornamentals', '观赏植物'], ['others', 'Others', '其他']],
  expense_category: [['rent', 'Rent & lease', '租金'], ['utilities', 'Utilities (non-metered)', '公用事业（非计量）'], ['transport', 'Transport', '运输'], ['packaging', 'Packaging', '包装'], ['maintenance', 'Repairs', '维修'],
    ['insurance', 'Insurance', '保险'], ['marketing', 'Marketing', '营销'], ['office', 'Office', '办公'], ['tax_fees', 'Taxes & fees', '税费'], ['other', 'Other', '其他']]
};
const LOOKUP_LISTS = Object.keys(DEFAULT_LOOKUPS);

/** Plant forms and growing systems the growth view can draw. */
const PLANT_FORMS = ['grass', 'seedling', 'flower_seedling', 'microgreen', 'rosette', 'strawberry', 'tomato', 'cucumber', 'melon', 'pepper', 'rose', 'chrysanthemum', 'generic'];
const GROWING_SYSTEMS = ['tray_bench', 'nft', 'trough', 'high_wire', 'slab', 'soil_bed'];
/** First-install form/system of the demo crops (by code). Other crops: generic in a soil bed until edited. */
const CROP_FORM_DEFAULTS = {
  'CR-001': ['grass', 'tray_bench'], 'CR-002': ['tomato', 'high_wire'], 'CR-003': ['cucumber', 'high_wire'], 'CR-004': ['rosette', 'nft'], 'CR-005': ['pepper', 'slab'], 'CR-006': ['strawberry', 'trough'],
  'CR-007': ['melon', 'high_wire'], 'CR-008': ['rose', 'soil_bed'], 'CR-009': ['chrysanthemum', 'soil_bed'], 'CR-010': ['seedling', 'tray_bench'], 'CR-011': ['flower_seedling', 'tray_bench'], 'CR-012': ['microgreen', 'tray_bench']
};
/** Starter photos (database/crop-photos, Wikimedia Commons; sources and licenses in CREDITS.md there). */
const PHOTO_DIR = path.resolve(__dirname, '..', 'database', 'crop-photos');
const PHOTO_CREDITS = {
  'CR-001': 'Undeka 11 · CC BY-SA 4.0', 'CR-002': 'HaJunkiyada · CC BY-SA 4.0', 'CR-003': 'Jason Zhang · CC BY-SA 3.0', 'CR-004': 'Dwight Sipler from Stow, MA, USA · CC BY 2.0',
  'CR-005': 'ALAMIN · CC BY 4.0', 'CR-006': 'unknown · CC BY-SA 2.0', 'CR-007': 'Nubelbariloe · CC BY 4.0', 'CR-008': 'Petro Stelte · CC BY-SA 4.0', 'CR-009': 'Shagil Muzhappilangad · CC BY-SA 4.0',
  'CR-010': 'Apapac at English Wikipedia · Public domain', 'CR-011': 'Z3lvs · CC0', 'CR-012': 'Pannet · CC BY 4.0'
};

/** Physically plausible range per metric; readings outside are stored with quality 'bad' and raise a minor alarm. */
const DEFAULT_VALID_RANGES = {
  temperature: [-40, 70], humidity: [0, 100], co2: [0, 10000], light: [0, 200000], soil_moisture: [0, 100], root_temperature: [-20, 60], tank_level: [0, 100], nutrient_a_level: [0, 100],
  nutrient_b_level: [0, 100], water_flow: [0, 1000], irrigation_pressure: [0, 16], power: [0, 5000], water_temperature: [-5, 60], snow_load: [0, 20], outdoor_temperature: [-50, 60],
  supply_ec: [0, 10], supply_ph: [2, 12], drain_ec: [0, 15], drain_ph: [2, 12],
  solar_radiation: [0, 1500], outdoor_radiation: [0, 1500], par: [0, 3000], air_pressure: [800, 1100], pressure_diff: [-500, 500], air_speed: [0, 20],
  wind_speed: [0, 75], wind_direction: [0, 360], rain: [0, 300], leaf_wetness: [0, 100], leaf_temperature: [-20, 60], drain_flow: [0, 1000]
};
const DEFAULT_SETTINGS = {
  'cps.climate_good_pct': '90', 'cps.climate_watch_pct': '75', 'cps.valid_ranges': JSON.stringify(DEFAULT_VALID_RANGES),
  // Irrigation: substrate moisture band when the crop sets none; skip runs in a greenhouse with nothing growing
  'irrigation.moisture_min': '35', 'irrigation.moisture_max': '50', 'irrigation.skip_empty': 'true', 'irrigation.stage_scaling': 'true',
  // Pest & disease risk at or above this % creates a scouting task; humidity-driven diseases also lower the humidity target
  'ai.action_risk_pct': '40', 'ai.disease_hum_delta': '5',
  // ... but only when an administrator has authorized the AI to change climate targets (SRS 3.13)
  'ai.risk_auto_adjust': 'false',
  // Supply: plan production for short lines when an order is confirmed; draft purchase orders for production shortfalls
  'erp.auto_plan_production': 'true', 'erp.auto_purchase_drafts': 'true',
  // Minimum time an automatically switched actuator stays in its new state (anti-short-cycling)
  'control.min_dwell_s': '300',
  // Light & CO2 control: lux -> PPFD factor, hour the lighting window opens, default photoperiod, CO2 dosing needs this much light
  'control.lux_to_ppfd': '0.0185', 'control.lights_start': '6', 'control.photoperiod_h': '16', 'control.co2_min_lux': '5000', 'control.co2_vent_inhibit': '0.25',
  // Alarm debounce (pending state) and EC temperature compensation (only for sensors that report raw, uncompensated EC)
  'control.alarm_on_delay_s': '0', 'control.alarm_off_delay_s': '0', 'control.ec_temp_comp': 'false', 'control.ec_alpha': '0.02',
  // Energy: time-of-use tariff (currency/kWh by hour band), CO2 gas, value of produce, optimiser
  'energy.tariff': JSON.stringify([{ from: 0, to: 7, price: 0.35 }, { from: 7, to: 10, price: 0.7 }, { from: 10, to: 15, price: 1.05 }, { from: 15, to: 18, price: 0.7 }, { from: 18, to: 21, price: 1.05 }, { from: 21, to: 23, price: 0.7 }, { from: 23, to: 24, price: 0.35 }]),
  'energy.co2_price_kg': '1.2', 'energy.co2_kg_h': '1.5', 'energy.produce_value_kg': '6', 'energy.auto_apply': 'false', 'energy.max_dli_cut_pct': '15', 'energy.optimise_hour': '22',
  // Image-based crop monitoring: share of canopy with symptoms that creates a scouting suggestion
  'vision.alert_pct': '3',
  // Inventory policy (EOQ, safety stock, reorder point): cycle service level, cost per order, yearly holding cost as a share of unit cost, lead time without receipts
  'inventory.service_level': '0.95', 'inventory.order_cost': '50', 'inventory.holding_rate': '0.25', 'inventory.default_lead_days': '7'
};

/** Parse and check a {metric: [min, max]} map; throws Error with a readable message. */
function parseRanges(text, what) {
  let o;
  try { o = typeof text === 'string' ? JSON.parse(text) : text; } catch (e) { throw new Error(what + ' must be JSON like {"temperature": [-40, 70]}'); }
  if (!o || typeof o !== 'object' || Array.isArray(o)) throw new Error(what + ' must be an object {"metric": [min, max]}');
  Object.keys(o).forEach(function (k) {
    const r = o[k];
    if (!/^[a-z0-9_]{1,40}$/.test(k)) throw new Error(what + ': invalid metric name "' + k + '"');
    if (!Array.isArray(r) || r.length !== 2 || typeof r[0] !== 'number' || typeof r[1] !== 'number' || !isFinite(r[0]) || !isFinite(r[1]) || r[0] >= r[1]) throw new Error(what + ': ' + k + ' needs [min, max] numbers with min < max');
  });
  return o;
}

function pestRow(p, i) {
  return [p.code, p.en, p.zh, p.kind, p.hosts.join(','), JSON.stringify(p.rule), p.advice[0], p.advice[1], (i + 1) * 10];
}

/**
 * Write the defaults where nothing is stored yet. query(sql, params) -> rows. Returns a list of what was added.
 * opts.photoDir: where the starter photos are (default database/crop-photos).
 */
async function ensureCatalogs(query, opts) {
  opts = opts || {}; const added = [];
  // Material categories added after the first release (an installed database keeps its own list otherwise)
  if (Number((await query('SELECT COUNT(*) AS n FROM material_categories'))[0].n)) {
    for (const c of MATERIAL_CATEGORIES_LATER) {
      const r = await query('INSERT IGNORE INTO material_categories (code, name, name_zh) VALUES (?,?,?)', c);
      if (r && r.affectedRows) added.push('material category ' + c[0]);
    }
  }
  // Pests
  if (!Number((await query('SELECT COUNT(*) AS n FROM pests'))[0].n)) {
    for (let i = 0; i < DEFAULT_PESTS.length; i++) await query('INSERT INTO pests (code, name_en, name_zh, kind, hosts, rule, advice_en, advice_zh, sort_order) VALUES (?,?,?,?,?,?,?,?,?)', pestRow(DEFAULT_PESTS[i], i));
    added.push('pests: ' + DEFAULT_PESTS.length + ' defaults');
  }
  // Value lists: defaults, plus any code already used in the data (so existing records stay valid)
  const used = {
    crop_category: (await query('SELECT DISTINCT category AS c FROM crops')).map(function (r) { return r.c; }),
    expense_category: (await query('SELECT DISTINCT category AS c FROM expenses')).map(function (r) { return r.c; })
  };
  for (const list of LOOKUP_LISTS) {
    if (Number((await query('SELECT COUNT(*) AS n FROM lookups WHERE list=?', [list]))[0].n)) continue;
    const rows = DEFAULT_LOOKUPS[list].slice(); const have = rows.map(function (r) { return r[0]; });
    used[list].forEach(function (c) { if (c && have.indexOf(c) < 0) { rows.push([c, c.charAt(0).toUpperCase() + c.slice(1).replace(/_/g, ' '), null]); have.push(c); } });
    for (let i = 0; i < rows.length; i++) await query('INSERT INTO lookups (list, code, name_en, name_zh, sort_order) VALUES (?,?,?,?,?)', [list, rows[i][0], rows[i][1], rows[i][2], (i + 1) * 10]);
    added.push('lookups.' + list + ': ' + rows.length);
  }
  // Plant form / growing system of crops that have none yet
  const blank = await query('SELECT id, code FROM crops WHERE plant_form IS NULL OR growing_system IS NULL');
  for (const c of blank) {
    const f = CROP_FORM_DEFAULTS[c.code] || ['generic', 'soil_bed'];
    await query('UPDATE crops SET plant_form=IFNULL(plant_form, ?), growing_system=IFNULL(growing_system, ?) WHERE id=?', [f[0], f[1], c.id]);
  }
  if (blank.length) added.push('crops.plant_form/growing_system: ' + blank.length);
  // Starter photos: loaded once (a photo an administrator removed is not brought back)
  const crops = await query('SELECT id, code FROM crops');
  const flag = await query("SELECT svalue FROM settings WHERE skey='catalog.photos_loaded'");
  if (crops.length && !flag.length) {
    const dir = opts.photoDir || PHOTO_DIR; let n = 0;
    for (const c of crops) {
      const f = path.join(dir, c.code + '.jpg');
      if (!PHOTO_CREDITS[c.code] || !fs.existsSync(f)) continue;
      if ((await query('SELECT crop_id FROM crop_photos WHERE crop_id=?', [c.id])).length) continue;
      await query('INSERT INTO crop_photos (crop_id, mime, data, credit) VALUES (?,?,?,?)', [c.id, 'image/jpeg', fs.readFileSync(f).toString('base64'), PHOTO_CREDITS[c.code] + ' (Wikimedia Commons)']); n++;
    }
    await query("INSERT INTO settings (skey, svalue) VALUES ('catalog.photos_loaded', 'true')");
    if (n) added.push('crop_photos: ' + n);
  }
  // Climate rules follow the crop: fixed temperature / humidity rules become offsets from the greenhouse target (once)
  const rules = await query("SELECT id, greenhouse_id, metric, operator, threshold FROM automation_rules WHERE metric IN ('temperature','humidity') AND track_target IS NULL");
  const tracked = await query("SELECT svalue FROM settings WHERE skey='control.rules_tracking'");
  if (rules.length && !tracked.length) {
    const base = {};
    rules.forEach(function (r) { const k = r.greenhouse_id + r.metric + r.operator; const v = Number(r.threshold); base[k] = base[k] === undefined ? v : r.operator === '>' ? Math.min(base[k], v) : Math.max(base[k], v); });
    for (const r of rules) {
      const field = (r.metric === 'temperature' ? 'temp_' : 'hum_') + (r.operator === '>' ? 'max' : 'min');
      await query('UPDATE automation_rules SET track_target=?, track_offset=? WHERE id=?', [field, Math.round((Number(r.threshold) - base[r.greenhouse_id + r.metric + r.operator]) * 100) / 100, r.id]);
    }
    await query("INSERT INTO settings (skey, svalue) VALUES ('control.rules_tracking', 'true')");
    added.push('automation_rules tracking: ' + rules.length);
  }
  // Light and CO2 per crop and stage (once; fills only what is empty)
  const lightFlag = await query("SELECT svalue FROM settings WHERE skey='control.stage_light_co2'");
  const cropsLc = await query('SELECT id, code, category, dli_target, photoperiod_h, co2_min, co2_max FROM crops');
  // (only once stages exist: the seed adds them after its first catalogue pass)
  if (cropsLc.length && !lightFlag.length && Number((await query('SELECT COUNT(*) AS n FROM growth_stages'))[0].n)) {
    let nc = 0, ns = 0;
    for (const c of cropsLc) {
      const d = CROP_LIGHT_CO2[c.code] || CATEGORY_LIGHT_CO2[c.category] || CATEGORY_LIGHT_CO2.others;
      if (c.dli_target === null && c.photoperiod_h === null && c.co2_min === null && c.co2_max === null) { await query('UPDATE crops SET dli_target=?, photoperiod_h=?, co2_min=?, co2_max=? WHERE id=?', [d[0], d[1], d[2], d[3], c.id]); nc++; }
      for (const st of await query('SELECT id, name FROM growth_stages WHERE crop_id=? AND dli_target IS NULL AND photoperiod_h IS NULL AND co2_min IS NULL AND co2_max IS NULL', [c.id])) {
        const f = stageLightFactor(st.name);
        await query('UPDATE growth_stages SET dli_target=?, photoperiod_h=?, co2_min=?, co2_max=? WHERE id=?', [Math.round(d[0] * f[0] * 10) / 10, d[1], f[1] ? d[2] : null, f[1] ? d[3] : null, st.id]); ns++;
      }
    }
    await query("INSERT INTO settings (skey, svalue) VALUES ('control.stage_light_co2', 'true')");
    added.push('light/CO2 targets: ' + nc + ' crops, ' + ns + ' stages');
  }
  // Closed loop: cooling pad and shade curtain rules follow the temperature target; grow lights follow the DLI schedule;
  // CO2 dosing follows the stage's CO2 minimum (once per site; a greenhouse gets a rule only for actuators it has)
  const loopFlag = await query("SELECT svalue FROM settings WHERE skey='control.rules_light_cooling'");
  if (!loopFlag.length && Number((await query('SELECT COUNT(*) AS n FROM automation_rules'))[0].n)) {
    let n = 0;
    for (const g of await query('SELECT id FROM greenhouses')) {
      const has = function (st) { return query('SELECT COUNT(*) AS n FROM devices WHERE greenhouse_id=? AND subtype=?', [g.id, st]).then(function (r) { return Number(r[0].n) > 0; }); };
      const ruled = function (st) { return query('SELECT COUNT(*) AS n FROM automation_rules WHERE greenhouse_id=? AND target_subtype=?', [g.id, st]).then(function (r) { return Number(r[0].n) > 0; }); };
      const add = async function (o) { await query('INSERT INTO automation_rules (greenhouse_id, name, metric, operator, threshold, hysteresis, target_subtype, command, command_value, enabled, priority, track_target, track_offset) VALUES (?,?,?,?,?,?,?,?,?,1,?,?,?)', [g.id, o.name, o.metric, o.op, o.th, o.hy, o.st, o.cmd, o.val || null, o.prio || 10, o.track || null, o.off || 0]); n++; };
      if (await has('cooling_pad') && !(await ruled('cooling_pad'))) await add({ name: 'Temp > target max +2 → cooling pad', metric: 'temperature', op: '>', th: 29, hy: 1.5, st: 'cooling_pad', cmd: 'on', track: 'temp_max', off: 2 });
      if (await has('shade_curtain') && !(await ruled('shade_curtain'))) {
        await add({ name: 'Temp > target max +1 → shade 70 %', metric: 'temperature', op: '>', th: 28, hy: 1, st: 'shade_curtain', cmd: 'set', val: '70', prio: 5, track: 'temp_max', off: 1 });
        await add({ name: 'Light > crop max → shade 50 %', metric: 'light', op: '>', th: 50000, hy: 8000, st: 'shade_curtain', cmd: 'set', val: '50', prio: 6, track: 'light_max', off: 0 });
      }
      // Grow lights: from a fixed lux threshold to the DLI schedule
      const gl = await query("SELECT id FROM automation_rules WHERE greenhouse_id=? AND target_subtype='grow_light' AND metric='light'", [g.id]);
      for (const r of gl) { await query("UPDATE automation_rules SET name='DLI behind schedule → grow lights', metric='dli_lag', operator='>', threshold=0, hysteresis=0.3, track_target=NULL, track_offset=0 WHERE id=?", [r.id]); n++; }
      if (!gl.length && await has('grow_light') && !(await ruled('grow_light'))) await add({ name: 'DLI behind schedule → grow lights', metric: 'dli_lag', op: '>', th: 0, hy: 0.3, st: 'grow_light', cmd: 'on' });
      // CO2: follow the stage's minimum
      const cr = await query("SELECT id, threshold FROM automation_rules WHERE greenhouse_id=? AND target_subtype='co2_doser' AND metric='co2' AND operator='<' AND track_target IS NULL", [g.id]);
      for (const r of cr) { await query("UPDATE automation_rules SET name='CO₂ < stage minimum → CO₂ dosing', track_target='co2_min', track_offset=0 WHERE id=?", [r.id]); n++; }
    }
    await query("INSERT INTO settings (skey, svalue) VALUES ('control.rules_light_cooling', 'true')");
    added.push('automation_rules light/cooling/CO2: ' + n);
  }
  // Settings
  for (const k of Object.keys(DEFAULT_SETTINGS)) {
    const r = await query('INSERT IGNORE INTO settings (skey, svalue) VALUES (?,?)', [k, DEFAULT_SETTINGS[k]]);
    if (r && r.affectedRows) added.push('settings.' + k);
  }
  return added;
}

/** CRM-004 / inventory: categories that a database installed before them gets on the next migration. */
const MATERIAL_CATEGORIES_LATER = [['PLANT', 'Seedlings & Planting Material', '种苗与繁殖材料'], ['IRRIG', 'Irrigation Materials', '灌溉材料']];

/** PRM-008: reasons a harvested product is rejected, and what happens to it. */
const REJECTION_REASONS = ['pest_damage', 'disease', 'mechanical_damage', 'size_out_of_spec', 'shape_defect', 'colour_defect', 'overripe', 'underripe', 'cracking', 'sunscald', 'residue_over_mrl', 'contamination', 'decay', 'other'];
const REJECTION_DISPOSITIONS = ['discard', 'compost', 'animal_feed', 'downgrade', 'rework', 'returned'];

module.exports = {
  REJECTION_REASONS: REJECTION_REASONS, REJECTION_DISPOSITIONS: REJECTION_DISPOSITIONS,
  TABLES: TABLES, COLUMNS: COLUMNS, PEST_FEATS: PEST_FEATS, DEFAULT_PESTS: DEFAULT_PESTS, DEFAULT_LOOKUPS: DEFAULT_LOOKUPS, LOOKUP_LISTS: LOOKUP_LISTS,
  PLANT_FORMS: PLANT_FORMS, GROWING_SYSTEMS: GROWING_SYSTEMS, CROP_FORM_DEFAULTS: CROP_FORM_DEFAULTS, DEFAULT_VALID_RANGES: DEFAULT_VALID_RANGES, DEFAULT_SETTINGS: DEFAULT_SETTINGS,
  parseRanges: parseRanges, ensureCatalogs: ensureCatalogs, CROP_LIGHT_CO2: CROP_LIGHT_CO2, CATEGORY_LIGHT_CO2: CATEGORY_LIGHT_CO2, stageLightFactor: stageLightFactor
};
