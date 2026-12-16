'use strict';
/**
 * Treatment recommendations (SRS AIH-008).
 *
 * The register `treatment_products` holds what the farm may use against each pest or disease: product (optionally a
 * stock material), active ingredient, mode-of-action group (IRAC / FRAC code, "BIO" or "CULT"), label dose, spray
 * volume, re-entry and pre-harvest intervals, maximum applications per crop cycle and minimum interval. It is entered
 * by the agronomist from the product labels; the system does not invent doses.
 *
 * advise() ranks the register entries for one pest in one greenhouse / batch:
 *   - blocked: the pre-harvest interval would run past the batch's expected harvest, the batch has had the maximum
 *     applications, the last application was less than the minimum interval ago, or the stock is short;
 *   - warnings: the same mode-of-action group was used in the greenhouse in the last 21 days (resistance rotation),
 *     no stock material linked;
 *   - evidence: applications of this product against this pest and their mean efficacy (pest_treatments, routes/harvest
 *     efficacy follow-up);
 *   - the quantity needed for the batch (or greenhouse) area from the dose and spray volume.
 * Order: usable first, then non-chemical before chemical at low severity (IPM), then efficacy, then the register order.
 * The result is advice for a person: recording a treatment still goes through POST /pest-treatments.
 */
const db = require('../db');

const T = ' ENGINE=InnoDB DEFAULT CHARSET=utf8mb4';
const TABLE = { name: 'treatment_products', ddl: 'CREATE TABLE IF NOT EXISTS treatment_products (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, pest_code VARCHAR(40) NOT NULL, ' +
  "method VARCHAR(20) NOT NULL DEFAULT 'chemical', material_id INT UNSIGNED NULL, product_name VARCHAR(150) NOT NULL, active_ingredient VARCHAR(150) NULL, moa_group VARCHAR(20) NULL, " +
  'dose DECIMAL(12,3) NULL, dose_unit VARCHAR(20) NULL, water_l_per_100m2 DECIMAL(8,1) NULL, rei_hours INT NOT NULL DEFAULT 0, phi_days INT NOT NULL DEFAULT 0, ' +
  'max_per_cycle INT NULL, min_interval_days INT NULL, crop_categories VARCHAR(200) NULL, notes VARCHAR(255) NULL, is_active TINYINT(1) NOT NULL DEFAULT 1, sort_order INT NOT NULL DEFAULT 0, ' +
  'created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, KEY idx_tp_pest (pest_code, is_active))' + T };

// the same lists as treatment records (routes/harvest.js), so an option can prefill POST /pest-treatments
const METHODS = ['chemical', 'biological', 'cultural', 'mechanical'];
const DOSE_UNITS = ['ml/L', 'g/L', 'L/ha', 'kg/ha', 'ml/m2', 'g/m2', 'units/m2', 'other'];
const ROTATION_DAYS = 21;

const round = function (v, d) { if (v === null || v === undefined || !isFinite(v)) return null; const f = Math.pow(10, d === undefined ? 2 : d); return Math.round(Number(v) * f) / f; };
const ymd = function (v) { return v ? (v instanceof Date ? db.formatDate(v) : String(v)).slice(0, 10) : null; };
const addDays = function (d, n) { const t = new Date(ymd(d) + 'T00:00:00'); t.setDate(t.getDate() + n); return db.formatDate(t).slice(0, 10); };
const daysBetween = function (a, b) { return Math.round((new Date(ymd(b) + 'T00:00:00') - new Date(ymd(a) + 'T00:00:00')) / 86400000); };

/**
 * Product quantity for an area (in the stock unit when it is kg / g / L / mL), or null when the dose unit gives no
 * area basis. Concentrations (g/L, ml/L) need the spray volume per 100 m2.
 */
function quantityFor(p, areaM2, stockUnit) {
  const dose = Number(p.dose); const a = Number(areaM2);
  if (!(dose > 0) || !(a > 0) || !p.dose_unit) return null;
  let amount = null, unit = null; // grams or millilitres of product
  const water = Number(p.water_l_per_100m2);
  if (p.dose_unit === 'g/L' || p.dose_unit === 'ml/L') { if (!(water > 0)) return null; amount = dose * water * a / 100; unit = p.dose_unit === 'g/L' ? 'g' : 'mL'; }
  else if (p.dose_unit === 'kg/ha') { amount = dose * 1000 * a / 10000; unit = 'g'; }
  else if (p.dose_unit === 'L/ha') { amount = dose * 1000 * a / 10000; unit = 'mL'; }
  else if (p.dose_unit === 'g/m2') { amount = dose * a; unit = 'g'; }
  else if (p.dose_unit === 'ml/m2') { amount = dose * a; unit = 'mL'; }
  else if (p.dose_unit === 'units/m2') return { qty: Math.ceil(dose * a), unit: 'units', water_l: null };
  else return null;
  const su = String(stockUnit || '').toLowerCase();
  let qty = amount, u = unit;
  if (unit === 'g' && su === 'kg') { qty = amount / 1000; u = 'kg'; } else if (unit === 'mL' && su === 'l') { qty = amount / 1000; u = 'L'; }
  return { qty: round(qty, 3), unit: u, water_l: water > 0 && (p.dose_unit === 'g/L' || p.dose_unit === 'ml/L') ? round(water * a / 100, 0) : null };
}

/** Expected harvest of a batch: the planned date, the active model forecast, else start + mean crop cycle. */
async function expectedHarvest(b) {
  if (b.harvest_date) return { date: ymd(b.harvest_date), source: 'plan' };
  const f = await db.one("SELECT f.predicted_date FROM harvest_forecasts f JOIN ml_models m ON m.id=f.model_id AND m.status='active' WHERE f.batch_id=? ORDER BY f.id DESC LIMIT 1", [b.id]);
  if (f && f.predicted_date) return { date: ymd(f.predicted_date), source: 'model' };
  const mid = (Number(b.cycle_days_min) + Number(b.cycle_days_max)) / 2;
  return mid > 0 ? { date: addDays(b.start_date, Math.round(mid)), source: 'crop cycle' } : null;
}

/**
 * o: { pest (code, required), greenhouse_id?, batch_id?, severity? (0-5), date? }
 */
async function advise(o) {
  const today = o.date || db.today();
  const pest = await db.one('SELECT code, name_en, name_zh, kind, advice_en, advice_zh FROM pests WHERE code=?', [o.pest]);
  if (!pest) return null;
  let batch = null;
  if (o.batch_id) {
    batch = await db.one("SELECT b.id, b.batch_no, b.greenhouse_id, b.start_date, b.harvest_date, b.area_m2, b.status, c.category, c.name_en AS crop_name, c.name_zh AS crop_name_zh, c.cycle_days_min, c.cycle_days_max FROM batches b JOIN crops c ON c.id=b.crop_id WHERE b.id=?", [o.batch_id]);
  }
  const ghId = o.greenhouse_id || (batch ? batch.greenhouse_id : null);
  const gh = ghId ? await db.one('SELECT id, code, name, area_m2 FROM greenhouses WHERE id=?', [ghId]) : null;
  const area = batch && Number(batch.area_m2) > 0 ? Number(batch.area_m2) : gh && Number(gh.area_m2) > 0 ? Number(gh.area_m2) : null;
  const harvest = batch && ['in_progress', 'on_hold'].indexOf(batch.status) >= 0 ? await expectedHarvest(batch) : null;
  const daysToHarvest = harvest ? daysBetween(today, harvest.date) : null;

  const prods = await db.query('SELECT p.*, m.code AS material_code, m.name AS material_name, m.current_stock, m.unit AS stock_unit, m.status AS material_status FROM treatment_products p LEFT JOIN materials m ON m.id=p.material_id WHERE p.pest_code=? AND p.is_active=1 ORDER BY p.sort_order, p.id', [o.pest]);
  // history: efficacy of each product against this pest (any greenhouse); recent use in this greenhouse / batch
  const hist = await db.query("SELECT material_id, product_name, active_ingredient, applied_at, greenhouse_id, batch_id, efficacy_pct FROM pest_treatments WHERE status<>'cancelled' AND (pest_code=? OR (greenhouse_id=? AND applied_at >= ?)) ORDER BY applied_at DESC LIMIT 2000",
    [o.pest, ghId || 0, addDays(today, -365) + ' 00:00:00']);
  const same = function (p, h) { return (p.material_id && h.material_id && Number(p.material_id) === Number(h.material_id)) || (h.product_name && String(h.product_name).toLowerCase() === String(p.product_name).toLowerCase()); };
  // mode-of-action groups used in this greenhouse in the rotation window, matched through the register
  const allProds = await db.query('SELECT material_id, product_name, moa_group FROM treatment_products WHERE moa_group IS NOT NULL');
  const moaOf = function (h) { const m = allProds.filter(function (p) { return same(p, h); })[0]; return m ? m.moa_group : null; };
  const recentGh = hist.filter(function (h) { return ghId && Number(h.greenhouse_id) === Number(ghId) && daysBetween(ymd(h.applied_at), today) <= ROTATION_DAYS; });

  const sev = o.severity === undefined || o.severity === null || o.severity === '' ? null : Number(o.severity);
  const out = prods.filter(function (p) {
    if (!p.crop_categories || !batch) return true;
    return String(p.crop_categories).split(',').map(function (s) { return s.trim(); }).indexOf(batch.category) >= 0;
  }).map(function (p) {
    const uses = hist.filter(function (h) { return same(p, h) && true; });
    const effs = uses.filter(function (h) { return h.efficacy_pct !== null; }).map(function (h) { return Number(h.efficacy_pct); });
    const inBatch = batch ? uses.filter(function (h) { return Number(h.batch_id) === Number(batch.id); }) : [];
    const lastHere = uses.filter(function (h) { return ghId && Number(h.greenhouse_id) === Number(ghId); })[0];
    const blocked = [], warnings = [];
    if (daysToHarvest !== null && Number(p.phi_days) > 0 && Number(p.phi_days) > daysToHarvest) {
      blocked.push({ code: 'phi', en: 'Pre-harvest interval ' + p.phi_days + ' d is longer than the ' + Math.max(0, daysToHarvest) + ' d to the expected harvest (' + harvest.date + ', ' + harvest.source + ')', zh: '安全间隔期 ' + p.phi_days + ' 天长于距预计采收（' + harvest.date + '）的 ' + Math.max(0, daysToHarvest) + ' 天' });
    }
    if (p.max_per_cycle && inBatch.length >= Number(p.max_per_cycle)) blocked.push({ code: 'max_per_cycle', en: 'Already applied ' + inBatch.length + ' times to this batch (label maximum ' + p.max_per_cycle + ')', zh: '本批次已施用 ' + inBatch.length + ' 次（标签上限 ' + p.max_per_cycle + ' 次）' });
    if (p.min_interval_days && lastHere && daysBetween(ymd(lastHere.applied_at), today) < Number(p.min_interval_days)) blocked.push({ code: 'interval', en: 'Last applied here ' + ymd(lastHere.applied_at) + '; minimum interval ' + p.min_interval_days + ' d', zh: '本温室上次施用于 ' + ymd(lastHere.applied_at) + '；最短间隔 ' + p.min_interval_days + ' 天' });
    const need = area ? quantityFor(p, area, p.stock_unit) : null;
    let stock = null;
    if (p.material_id) {
      stock = { material_id: p.material_id, code: p.material_code, name: p.material_name, on_hand: Number(p.current_stock), unit: p.stock_unit };
      if (p.material_status !== 'active') blocked.push({ code: 'inactive', en: 'Stock material ' + p.material_code + ' is inactive', zh: '库存物料 ' + p.material_code + ' 已停用' });
      else if (need && need.unit === p.stock_unit && Number(p.current_stock) < need.qty) blocked.push({ code: 'stock', en: 'Needs ' + need.qty + ' ' + need.unit + ', ' + Number(p.current_stock) + ' in stock', zh: '需要 ' + need.qty + ' ' + need.unit + '，库存 ' + Number(p.current_stock) });
      else if (Number(p.current_stock) <= 0) blocked.push({ code: 'stock', en: 'Out of stock', zh: '无库存' });
    } else if (p.method === 'chemical') warnings.push({ code: 'no_material', en: 'Not linked to a stock material: the application will not be booked out of stock', zh: '未关联库存物料：施用不会自动出库' });
    if (p.moa_group && ['BIO', 'CULT'].indexOf(String(p.moa_group).toUpperCase()) < 0) {
      const hit = recentGh.filter(function (h) { return moaOf(h) === p.moa_group; })[0];
      if (hit) warnings.push({ code: 'rotation', en: 'Mode-of-action group ' + p.moa_group + ' was used here on ' + ymd(hit.applied_at) + ': rotate to another group to slow resistance', zh: '作用机理组 ' + p.moa_group + ' 已于 ' + ymd(hit.applied_at) + ' 在本温室使用：请轮换其他组以延缓抗性' });
    }
    return {
      id: p.id, method: p.method, product_name: p.product_name, active_ingredient: p.active_ingredient, moa_group: p.moa_group,
      dose: p.dose === null ? null : Number(p.dose), dose_unit: p.dose_unit, water_l_per_100m2: p.water_l_per_100m2 === null ? null : Number(p.water_l_per_100m2),
      rei_hours: Number(p.rei_hours), phi_days: Number(p.phi_days), max_per_cycle: p.max_per_cycle, min_interval_days: p.min_interval_days, notes: p.notes,
      area_m2: area, need: need, stock: stock,
      evidence: { uses: uses.length, rated: effs.length, mean_efficacy_pct: effs.length ? round(effs.reduce(function (s, x) { return s + x; }, 0) / effs.length, 1) : null, batch_applications: inBatch.length, last_here: lastHere ? ymd(lastHere.applied_at) : null },
      usable: blocked.length === 0, blocked: blocked, warnings: warnings,
      prefill: { pest_code: o.pest, greenhouse_id: ghId, batch_id: batch ? batch.id : null, method: p.method, material_id: p.material_id, product_name: p.material_id ? null : p.product_name, active_ingredient: p.active_ingredient, dose: p.dose === null ? null : Number(p.dose), dose_unit: p.dose_unit, quantity_used: need && stock && need.unit === stock.unit ? need.qty : null, water_volume_l: need ? need.water_l : null, area_m2: area, rei_hours: Number(p.rei_hours), phi_days: Number(p.phi_days) }
    };
  });
  const lowSeverity = sev !== null && sev <= 2;
  out.sort(function (a, b) {
    if (a.usable !== b.usable) return a.usable ? -1 : 1;
    if (lowSeverity) { const ca = a.method === 'chemical' ? 1 : 0, cb = b.method === 'chemical' ? 1 : 0; if (ca !== cb) return ca - cb; }
    const ea = a.evidence.mean_efficacy_pct === null ? -1 : a.evidence.mean_efficacy_pct, eb = b.evidence.mean_efficacy_pct === null ? -1 : b.evidence.mean_efficacy_pct;
    if (ea !== eb) return eb - ea;
    return 0;
  });
  out.forEach(function (x, i) { x.rank = i + 1; });
  return {
    pest: { code: pest.code, name_en: pest.name_en, name_zh: pest.name_zh, kind: pest.kind, advice_en: pest.advice_en, advice_zh: pest.advice_zh },
    greenhouse_id: ghId || null, // lets the site scope (lib/scope.js) refuse a batch of another site
    greenhouse: gh ? { id: gh.id, code: gh.code } : null,
    batch: batch ? { id: batch.id, batch_no: batch.batch_no, crop_name: batch.crop_name, crop_name_zh: batch.crop_name_zh, category: batch.category, expected_harvest: harvest ? harvest.date : null, expected_source: harvest ? harvest.source : null, days_to_harvest: daysToHarvest } : null,
    severity: sev, ipm_first: lowSeverity, rotation_days: ROTATION_DAYS,
    options: out, register_empty: prods.length === 0
  };
}

/** Demo register: label-style entries for the default pests (doses are typical label values, for the demo only). */
async function seedDemo() {
  const n = await db.one('SELECT COUNT(*) AS n FROM treatment_products');
  if (Number(n.n)) return 0;
  const mat = async function (code) { const m = await db.one('SELECT id FROM materials WHERE code=?', [code]); return m ? m.id : null; };
  const hym = await mat('MT-0016');
  const rows = [
    ['DAMPING', 'chemical', hym, 'Hymexazol 30% SL', 'hymexazol', 'FRAC 32', 1, 'g/L', 50, 12, 7, 2, 10, 'rice,seedlings,vegetables', 'Drench the trays; keep the medium on the dry side afterwards'],
    ['DAMPING', 'biological', null, 'Trichoderma harzianum WP', 'Trichoderma harzianum T-22', 'BIO', 0.5, 'g/L', 50, 0, 0, null, 14, null, 'Preventive drench at sowing'],
    ['BOTRYTIS', 'cultural', null, 'Lower humidity and remove infected tissue', null, 'CULT', null, null, null, 0, 0, null, null, null, 'Keep RH below 85 %, ventilate at dawn, bag and remove debris'],
    ['BOTRYTIS', 'chemical', null, 'Fenhexamid 50% WG', 'fenhexamid', 'FRAC 17', 1, 'g/L', 100, 12, 1, 3, 7, 'vegetables,fruits,flowers', null],
    ['BOTRYTIS', 'chemical', null, 'Boscalid 50% WG', 'boscalid', 'FRAC 7', 0.8, 'g/L', 100, 12, 3, 2, 10, 'vegetables,fruits', null],
    ['POWDERY', 'chemical', null, 'Potassium bicarbonate 85% SP', 'potassium bicarbonate', 'FRAC NC', 3, 'g/L', 100, 4, 1, null, 7, null, 'Contact action: cover both leaf surfaces'],
    ['POWDERY', 'chemical', null, 'Sulphur 80% WG', 'sulphur', 'FRAC M2', 2, 'g/L', 100, 24, 3, 6, 7, 'vegetables,fruits,flowers', 'Not above 30 °C; not within 14 d of an oil spray'],
    ['DOWNY', 'chemical', null, 'Mandipropamid 23.4% SC', 'mandipropamid', 'FRAC 40', 0.6, 'ml/L', 100, 12, 3, 3, 7, 'vegetables,fruits', null],
    ['APHID', 'biological', null, 'Aphidius colemani (parasitoid)', 'Aphidius colemani', 'BIO', 0.5, 'units/m2', null, 0, 0, null, 7, null, 'Weekly releases while aphids are present'],
    ['APHID', 'mechanical', null, 'Yellow sticky traps', null, 'CULT', 0.04, 'units/m2', null, 0, 0, null, null, null, 'Monitoring and mass trapping of winged aphids'],
    ['APHID', 'chemical', null, 'Flonicamid 50% WG', 'flonicamid', 'IRAC 29', 0.15, 'g/L', 100, 12, 3, 2, 14, null, null],
    ['WHITEFLY', 'biological', null, 'Encarsia formosa (parasitoid wasp cards)', 'Encarsia formosa', 'BIO', 3, 'units/m2', null, 0, 0, null, 7, null, null],
    ['WHITEFLY', 'chemical', null, 'Pyriproxyfen 10% EC', 'pyriproxyfen', 'IRAC 7C', 0.5, 'ml/L', 100, 12, 7, 2, 14, 'vegetables,fruits,flowers', null],
    ['THRIPS', 'biological', null, 'Amblyseius cucumeris (predatory mite)', 'Neoseiulus cucumeris', 'BIO', 50, 'units/m2', null, 0, 0, null, 14, null, null],
    ['THRIPS', 'chemical', null, 'Spinosad 2.5% SC', 'spinosad', 'IRAC 5', 1.5, 'ml/L', 100, 4, 3, 3, 7, null, 'Toxic to bees for 3 h after spraying'],
    ['SPIDER_MITE', 'biological', null, 'Phytoseiulus persimilis (predatory mite)', 'Phytoseiulus persimilis', 'BIO', 10, 'units/m2', null, 0, 0, null, 14, null, 'Release at hot spots'],
    ['SPIDER_MITE', 'chemical', null, 'Abamectin 1.8% EC', 'abamectin', 'IRAC 6', 0.5, 'ml/L', 100, 12, 7, 2, 14, null, null]
  ];
  let i = 0;
  for (const r of rows) {
    await db.query('INSERT INTO treatment_products (pest_code, method, material_id, product_name, active_ingredient, moa_group, dose, dose_unit, water_l_per_100m2, rei_hours, phi_days, max_per_cycle, min_interval_days, crop_categories, notes, sort_order) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      r.concat([++i * 10]));
  }
  return rows.length;
}

module.exports = { TABLE: TABLE, METHODS: METHODS, DOSE_UNITS: DOSE_UNITS, advise: advise, quantityFor: quantityFor, seedDemo: seedDemo };
