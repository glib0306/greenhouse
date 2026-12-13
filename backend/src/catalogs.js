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
    'soil_min DECIMAL(5,2) NULL, soil_max DECIMAL(5,2) NULL, water_factor DECIMAL(4,2) NULL, crops INT NOT NULL DEFAULT 0, source VARCHAR(12) NOT NULL, detail VARCHAR(500) NULL, updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, ' +
    'CONSTRAINT fk_ct_gh FOREIGN KEY (greenhouse_id) REFERENCES greenhouses(id) ON DELETE CASCADE)' + T },
  { name: 'climate_adjustments', ddl: 'CREATE TABLE IF NOT EXISTS climate_adjustments (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, greenhouse_id INT UNSIGNED NOT NULL, field VARCHAR(12) NOT NULL, delta DECIMAL(5,2) NOT NULL, ' +
    'source_code VARCHAR(40) NOT NULL, reason VARCHAR(255) NULL, expires_at DATETIME NOT NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE KEY uq_cadj (greenhouse_id, field, source_code), ' +
    'CONSTRAINT fk_cadj_gh FOREIGN KEY (greenhouse_id) REFERENCES greenhouses(id) ON DELETE CASCADE)' + T }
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
  { table: 'irrigation_runs', column: 'decision', ddl: 'VARCHAR(255) NULL' }
];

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
const PHOTO_DIR = path.resolve(__dirname, '..', '..', 'database', 'crop-photos');
const PHOTO_CREDITS = {
  'CR-001': 'Undeka 11 · CC BY-SA 4.0', 'CR-002': 'HaJunkiyada · CC BY-SA 4.0', 'CR-003': 'Jason Zhang · CC BY-SA 3.0', 'CR-004': 'Dwight Sipler from Stow, MA, USA · CC BY 2.0',
  'CR-005': 'ALAMIN · CC BY 4.0', 'CR-006': 'unknown · CC BY-SA 2.0', 'CR-007': 'Nubelbariloe · CC BY 4.0', 'CR-008': 'Petro Stelte · CC BY-SA 4.0', 'CR-009': 'Shagil Muzhappilangad · CC BY-SA 4.0',
  'CR-010': 'Apapac at English Wikipedia · Public domain', 'CR-011': 'Z3lvs · CC0', 'CR-012': 'Pannet · CC BY 4.0'
};

/** Physically plausible range per metric; readings outside are stored with quality 'bad' and raise a minor alarm. */
const DEFAULT_VALID_RANGES = {
  temperature: [-40, 70], humidity: [0, 100], co2: [0, 10000], light: [0, 200000], soil_moisture: [0, 100], root_temperature: [-20, 60], tank_level: [0, 100], nutrient_a_level: [0, 100],
  nutrient_b_level: [0, 100], water_flow: [0, 1000], irrigation_pressure: [0, 16], power: [0, 5000], water_temperature: [-5, 60], snow_load: [0, 20], outdoor_temperature: [-50, 60]
};
const DEFAULT_SETTINGS = {
  'cps.climate_good_pct': '90', 'cps.climate_watch_pct': '75', 'cps.valid_ranges': JSON.stringify(DEFAULT_VALID_RANGES),
  // Irrigation: substrate moisture band when the crop sets none; skip runs in a greenhouse with nothing growing
  'irrigation.moisture_min': '35', 'irrigation.moisture_max': '50', 'irrigation.skip_empty': 'true', 'irrigation.stage_scaling': 'true',
  // Pest & disease risk at or above this % creates a scouting task; humidity-driven diseases also lower the humidity target
  'ai.action_risk_pct': '40', 'ai.disease_hum_delta': '5',
  // Supply: plan production for short lines when an order is confirmed; draft purchase orders for production shortfalls
  'erp.auto_plan_production': 'true', 'erp.auto_purchase_drafts': 'true',
  // Minimum time an automatically switched actuator stays in its new state (anti-short-cycling)
  'control.min_dwell_s': '300'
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
  // Settings
  for (const k of Object.keys(DEFAULT_SETTINGS)) {
    const r = await query('INSERT IGNORE INTO settings (skey, svalue) VALUES (?,?)', [k, DEFAULT_SETTINGS[k]]);
    if (r && r.affectedRows) added.push('settings.' + k);
  }
  return added;
}

module.exports = {
  TABLES: TABLES, COLUMNS: COLUMNS, PEST_FEATS: PEST_FEATS, DEFAULT_PESTS: DEFAULT_PESTS, DEFAULT_LOOKUPS: DEFAULT_LOOKUPS, LOOKUP_LISTS: LOOKUP_LISTS,
  PLANT_FORMS: PLANT_FORMS, GROWING_SYSTEMS: GROWING_SYSTEMS, CROP_FORM_DEFAULTS: CROP_FORM_DEFAULTS, DEFAULT_VALID_RANGES: DEFAULT_VALID_RANGES, DEFAULT_SETTINGS: DEFAULT_SETTINGS,
  parseRanges: parseRanges, ensureCatalogs: ensureCatalogs
};
