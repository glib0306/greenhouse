'use strict';
/**
 * Harvest management and pest & disease treatment records.
 *
 * Pest & disease treatments (permission domain 'scouting'):
 *   GET  /pest-treatments                 list (filters greenhouse_id, batch_id, pest_code, method, status, from, to)
 *   GET  /pest-treatments/board           active re-entry (REI) and pre-harvest (PHI) intervals per greenhouse
 *   GET  /pest-treatments/efficacy        severity before / after per treatment from the scouting log (?days=14)
 *   GET  /pest-treatments/:id
 *   POST /pest-treatments                 record an application; a product from stock is booked as a consumption
 *   PUT  /pest-treatments/:id             notes / climate at application
 *   PUT  /pest-treatments/:id/efficacy    manual follow-up (severity after, efficacy %)
 *   POST /pest-treatments/:id/cancel      cancel an entry made in error (the stock booking is reversed)
 * Harvest (permission domain 'production'):
 *   GET  /harvest/overview                KPIs, yield per m2 by crop / greenhouse / week, grade distribution
 *   GET  /harvest/board                   growing batches near their expected harvest, with PHI / REI status
 *   GET  /harvest/records                 harvest log;  POST: record a (partial or final) harvest;  DELETE /:id
 *   GET  /harvest/phi-check               ?batch_id=&date= pre-harvest interval check
 *   GET  /harvest/rejections/summary   rejected products (PRM-008) by reason, disposition, crop and week, and the rejection
 *                                     rate against the kg harvested (?from=&to=&greenhouse_id=); records at /product-rejections
 *   GET  /harvest/forecast                yield and harvest-date MODEL ESTIMATES per growing batch (ONNX MLP)
 *
 * Partial harvests (harvest_records) roll up into batches.yield_kg and quality_grade (grade with the most kg); the
 * final harvest completes the batch with the same quality gates as POST /batches/:id/status and sets harvest_date.
 * Harvesting a batch inside the pre-harvest interval of a treatment of its greenhouse / zone / batch is refused
 * unless phi_override_reason is given (audited). phiCheck and completeYield are also used by routes/mes.js.
 */
const { Router, bad, notFound, conflict } = require('../lib/http');
const { requirePerm, audit } = require('../lib/auth');
const { coerce } = require('../lib/resource');
const db = require('../db');
const hm = require('../lib/harvestModel');

const r = new Router();
const METHODS = ['chemical', 'biological', 'cultural', 'mechanical'];
const DOSE_UNITS = ['ml/L', 'g/L', 'L/ha', 'kg/ha', 'ml/m2', 'g/m2', 'units/m2', 'other'];
const GRADES = ['A', 'B', 'C', 'Rejected'];
const DAY = 86400000;

const ymd = function (v) { return v ? (v instanceof Date ? db.formatDate(v) : String(v)).slice(0, 10) : null; };
const stamp = function (v) { return v ? (v instanceof Date ? db.formatDate(v) : String(v)).replace('T', ' ').slice(0, 19) : null; };
const addDays = function (d, n) { const t = new Date(ymd(d) + 'T00:00:00'); t.setDate(t.getDate() + n); return db.formatDate(t).slice(0, 10); };
const daysBetween = function (a, b) { return Math.round((new Date(ymd(b) + 'T00:00:00') - new Date(ymd(a) + 'T00:00:00')) / DAY); };
const round = function (v, d) { if (v === null || v === undefined || !isFinite(v)) return null; const f = Math.pow(10, d === undefined ? 2 : d); return Math.round(Number(v) * f) / f; };
const numOrNull = function (v) { return v === null || v === undefined ? null : Number(v); };
const conflictWith = function (msg, details) { const e = conflict(msg); e.details = details; return e; };
async function nextNoQ(q, table, col, prefix) {
  const row = (await q('SELECT ' + col + ' AS v FROM ' + table + ' WHERE ' + col + ' LIKE ? ORDER BY id DESC LIMIT 1', [prefix + '%']))[0];
  const n = row ? parseInt(String(row.v).slice(prefix.length), 10) + 1 : 1;
  return prefix + String(isNaN(n) ? 1 : n).padStart(4, '0');
}
const ym = function (day) { return String(day).slice(0, 7).replace('-', ''); };

/* ====================================================================== PHI / REI */
/**
 * Pre-harvest interval check of a batch on a date: treatments of its batch, or of its greenhouse without a batch
 * (whole greenhouse, or its zone), applied on or before the date whose PHI ends after it. Also lists re-entry
 * intervals still running now (warning only). { ok, phi: [...], rei: [...], clear_on, message }
 */
async function phiCheck(batchId, date, query) {
  const q = query || db.query;
  const b = (await q('SELECT id, batch_no, greenhouse_id, zone_id FROM batches WHERE id=?', [batchId]))[0];
  if (!b) return null;
  const day = ymd(date) || db.today();
  const rows = await q("SELECT t.id, t.treatment_no, t.pest_code, t.method, t.product_name, t.active_ingredient, t.applied_at, t.phi_days, t.phi_until, t.rei_hours, t.rei_until, t.batch_id, t.zone_id, p.name_en AS pest_name, p.name_zh AS pest_name_zh " +
    "FROM pest_treatments t LEFT JOIN pests p ON p.code=t.pest_code WHERE t.status='applied' AND t.greenhouse_id=? AND (t.batch_id=? OR (t.batch_id IS NULL AND (t.zone_id IS NULL OR ? IS NULL OR t.zone_id=?))) " +
    'AND DATE(t.applied_at) <= ? AND ((t.phi_until IS NOT NULL AND t.phi_until > ?) OR (t.rei_until IS NOT NULL AND t.rei_until > ?)) ORDER BY t.phi_until DESC, t.applied_at DESC',
    [b.greenhouse_id, b.id, b.zone_id, b.zone_id, day, day, db.now()]);
  const map = function (t) { return { id: t.id, treatment_no: t.treatment_no, pest_code: t.pest_code, pest_name: t.pest_name, pest_name_zh: t.pest_name_zh, product: t.product_name, active_ingredient: t.active_ingredient, applied_at: stamp(t.applied_at), phi_days: t.phi_days, phi_until: ymd(t.phi_until), rei_until: stamp(t.rei_until) }; };
  const phi = rows.filter(function (t) { return t.phi_until && ymd(t.phi_until) > day; }).map(map);
  const rei = day === db.today() ? rows.filter(function (t) { return t.rei_until && stamp(t.rei_until) > db.now(); }).map(map) : [];
  const clear = phi.reduce(function (m, t) { return t.phi_until > m ? t.phi_until : m; }, '');
  const message = phi.length ? 'Pre-harvest interval: ' + b.batch_no + ' may not be harvested before ' + clear + ' (' + phi.map(function (t) { return t.treatment_no + ' ' + (t.product || t.pest_code) + ' on ' + t.applied_at.slice(0, 10) + ', PHI ' + t.phi_days + ' d'; }).join('; ') + '). Give phi_override_reason to override.' : null;
  return { batch_id: b.id, batch_no: b.batch_no, date: day, ok: !phi.length, phi: phi, rei: rei, clear_on: clear || null, message: message };
}

/** Apply the PHI check; throws 409 unless a reason is given. Returns the check (with .overridden). */
async function requirePhi(batchId, date, reason) {
  const chk = await phiCheck(batchId, date);
  if (chk && !chk.ok) {
    const why = reason ? String(reason).trim() : '';
    if (why.length < 5) throw conflictWith(chk.message, { phi: chk, field: 'phi_override_reason' });
    chk.overridden = why.slice(0, 255);
  }
  return chk;
}

/* ====================================================================== harvest roll-up */
/** Batch totals from its harvest records: yield = sum, grade = grade with the most kg; harvest_date on the final harvest. */
async function rollup(q, batchId, final) {
  const s = (await q('SELECT COUNT(*) AS n, SUM(quantity_kg) AS kg, MAX(harvested_on) AS last_on FROM harvest_records WHERE batch_id=?', [batchId]))[0];
  if (!Number(s.n)) { await q('UPDATE batches SET yield_kg=NULL WHERE id=? AND status<>\'completed\'', [batchId]); return null; }
  const g = await q('SELECT grade, SUM(quantity_kg) AS kg FROM harvest_records WHERE batch_id=? AND grade IS NOT NULL GROUP BY grade ORDER BY kg DESC, grade', [batchId]);
  const sets = { yield_kg: round(Number(s.kg), 2) };
  if (g.length) sets.quality_grade = g[0].grade;
  if (final) sets.harvest_date = ymd(s.last_on);
  const keys = Object.keys(sets);
  await q('UPDATE batches SET ' + keys.map(function (k) { return k + '=?'; }).join(', ') + ' WHERE id=?', keys.map(function (k) { return sets[k]; }).concat([batchId]));
  return { n: Number(s.n), yield_kg: sets.yield_kg, quality_grade: sets.quality_grade || null, last_on: ymd(s.last_on) };
}

/**
 * Used by POST /batches/:id/status when a batch is completed there: the harvest records stay the single source of
 * the yield. A given yield_kg is the batch total - the part not yet recorded becomes the final harvest record (less
 * than recorded is refused); without yield_kg the recorded total is used. Mutates sets (yield_kg, quality_grade).
 */
async function completeYield(batchId, sets, userId, phiReason) {
  const s = await db.one('SELECT COUNT(*) AS n, IFNULL(SUM(quantity_kg),0) AS kg FROM harvest_records WHERE batch_id=?', [batchId]);
  const recorded = Number(s.kg);
  if (sets.yield_kg !== undefined && sets.yield_kg !== null) {
    const rest = round(Number(sets.yield_kg) - recorded, 2);
    if (rest < -0.005) throw conflict('Yield ' + sets.yield_kg + ' kg is less than the ' + round(recorded, 2) + ' kg already recorded in partial harvests (Harvest page)');
    if (rest > 0.005) {
      const no = await nextNoQ(db.query, 'harvest_records', 'harvest_no', 'HV-' + ym(sets.harvest_date) + '-');
      await db.query('INSERT INTO harvest_records (harvest_no, batch_id, harvested_on, quantity_kg, grade, is_final, phi_override_reason, notes, created_by) VALUES (?,?,?,?,?,1,?,?,?)',
        [no, batchId, sets.harvest_date, rest, sets.quality_grade || null, phiReason ? String(phiReason).slice(0, 255) : null, Number(s.n) ? 'Final harvest (remainder, recorded at batch completion)' : 'Batch harvest (recorded at batch completion)', userId || null]);
    }
  }
  const t = await rollup(db.query, batchId, false);
  if (t) { sets.yield_kg = t.yield_kg; if (!sets.quality_grade && t.quality_grade) sets.quality_grade = t.quality_grade; }
  return t;
}

/** The completion gates of POST /batches/:id/status (open NCRs, failed inspections, CPS climate). */
async function completionGates(batch, harvestDate, override) {
  const chain = require('../lib/chain');
  const failed = await db.one("SELECT COUNT(*) AS n FROM quality_inspections WHERE batch_id=? AND result='failed'", [batch.id]);
  const openNcr = await db.one("SELECT COUNT(*) AS n FROM ncrs WHERE batch_id=? AND status='open'", [batch.id]);
  if (openNcr.n) throw conflict('Batch has open nonconformance reports - close them before the final harvest');
  if (failed.n && !override) throw conflict('Batch has failed inspections; set override_quality with a reason to approve');
  const climate = await chain.climateCompliance(db.query, batch.id, harvestDate);
  if (climate && climate.status === 'at_risk' && !override) {
    const fin = await db.one("SELECT COUNT(*) AS n FROM quality_inspections WHERE batch_id=? AND inspection_type='final' AND result='passed'", [batch.id]);
    if (!fin.n) throw conflict('Climate compliance was ' + climate.score + '% of growing hours (below ' + climate.thresholds.watch + '%): record a passed final inspection or set override_quality to harvest');
  }
  return climate;
}

/* ====================================================================== treatments */
/** Stock quantity (material unit) from the dose, the spray volume or the area, where the units allow. */
function derivedQty(d, unit) {
  if (d.dose === null || !d.dose_unit) return null;
  let base = null, kind = null; // base in L or kg
  if (d.dose_unit === 'ml/L' && d.water_volume_l) { base = d.dose * d.water_volume_l / 1000; kind = 'L'; }
  else if (d.dose_unit === 'g/L' && d.water_volume_l) { base = d.dose * d.water_volume_l / 1000; kind = 'kg'; }
  else if (d.dose_unit === 'L/ha' && d.area_m2) { base = d.dose * d.area_m2 / 10000; kind = 'L'; }
  else if (d.dose_unit === 'kg/ha' && d.area_m2) { base = d.dose * d.area_m2 / 10000; kind = 'kg'; }
  else if (d.dose_unit === 'ml/m2' && d.area_m2) { base = d.dose * d.area_m2 / 1000; kind = 'L'; }
  else if (d.dose_unit === 'g/m2' && d.area_m2) { base = d.dose * d.area_m2 / 1000; kind = 'kg'; }
  else if (d.dose_unit === 'units/m2' && d.area_m2) { base = d.dose * d.area_m2; kind = 'units'; }
  if (base === null) return null;
  const u = String(unit || '').toLowerCase();
  if (kind === 'L') return u === 'l' ? base : u === 'ml' ? base * 1000 : null;
  if (kind === 'kg') return u === 'kg' ? base : u === 'g' ? base * 1000 : null;
  return ['pcs', 'units', 'unit'].indexOf(u) >= 0 ? base : null;
}

/** Book a product from stock as a consumption (same rules as POST /inventory/transactions; stock never negative). */
async function bookMaterial(q, o) {
  const m = (await q('SELECT id, code, name, unit, current_stock, unit_cost FROM materials WHERE id=? FOR UPDATE', [o.material_id]))[0];
  if (!m) throw bad('Material not found', { field: 'material_id' });
  if (Number(m.current_stock) - o.qty < 0) throw conflictWith('Insufficient stock of ' + m.name + ' (available ' + Number(m.current_stock) + ' ' + m.unit + ', needed ' + round(o.qty, 3) + ')', { field: 'quantity_used' });
  // A named lot that is in stock is used; otherwise the lot that expires first (the name is kept on the record)
  const named = o.lot_no ? (await q('SELECT id FROM stock_balances WHERE material_id=? AND lot_no=? AND qty > 0 LIMIT 1', [m.id, o.lot_no]))[0] : null;
  const ins = await require('../lib/stock').post(q, { material_id: m.id, txn_type: 'consumption', quantity: -o.qty, unit_cost: Number(m.unit_cost), lot_no: o.lot_no || null, from_lot: !!named,
    batch_id: o.batch_id || null, notes: String(o.notes || '').slice(0, 255), user_id: o.user_id || null, allow_short: true });
  return { txn_id: ins.id, material: m };
}

function treatmentBody(b) {
  return {
    scouting_id: coerce('scouting_id', { type: 'int' }, b.scouting_id), greenhouse_id: coerce('greenhouse_id', { type: 'int' }, b.greenhouse_id),
    zone_id: coerce('zone_id', { type: 'int' }, b.zone_id), batch_id: coerce('batch_id', { type: 'int' }, b.batch_id),
    pest_code: coerce('pest_code', { type: 'string', max: 40 }, b.pest_code), method: coerce('method', { type: 'enum', required: true, values: METHODS }, b.method),
    material_id: coerce('material_id', { type: 'int' }, b.material_id), product_name: coerce('product_name', { type: 'string', max: 150 }, b.product_name),
    active_ingredient: coerce('active_ingredient', { type: 'string', max: 150 }, b.active_ingredient),
    dose: coerce('dose', { type: 'number', min: 0 }, b.dose), dose_unit: coerce('dose_unit', { type: 'enum', values: DOSE_UNITS }, b.dose_unit),
    quantity_used: coerce('quantity_used', { type: 'number', min: 0 }, b.quantity_used), water_volume_l: coerce('water_volume_l', { type: 'number', min: 0 }, b.water_volume_l),
    area_m2: coerce('area_m2', { type: 'number', min: 0 }, b.area_m2), applied_at: b.applied_at ? coerce('applied_at', { type: 'datetime' }, b.applied_at) : db.now(),
    operator_id: coerce('operator_id', { type: 'int' }, b.operator_id), rei_hours: coerce('rei_hours', { type: 'int', min: 0 }, b.rei_hours) || 0,
    phi_days: coerce('phi_days', { type: 'int', min: 0 }, b.phi_days) || 0, temp_c: coerce('temp_c', { type: 'number', min: -30, max: 60 }, b.temp_c),
    rh_pct: coerce('rh_pct', { type: 'number', min: 0, max: 100 }, b.rh_pct), weather: coerce('weather', { type: 'string', max: 120 }, b.weather),
    notes: coerce('notes', { type: 'string', max: 255 }, b.notes), lot_no: coerce('lot_no', { type: 'string', max: 60 }, b.lot_no)
  };
}

/**
 * Validate and store one treatment on query function q (a transaction's, or the seed's). d from treatmentBody.
 * Returns { id, treatment_no, rei_until, phi_until, material_txn_id, quantity_used }.
 */
async function createTreatment(q, d, userId, demo) {
  if (d.rei_hours > 720) throw bad('Re-entry interval: at most 720 hours', { field: 'rei_hours' });
  if (d.phi_days > 365) throw bad('Pre-harvest interval: at most 365 days', { field: 'phi_days' });
  if (String(d.applied_at) > db.formatDate(new Date(Date.now() + 3600000))) throw bad('Application time cannot be in the future', { field: 'applied_at' });
  let sevBefore = null;
  if (d.scouting_id) {
    const s = (await q('SELECT id, greenhouse_id, zone_id, batch_id, pest_code, severity FROM scouting_records WHERE id=?', [d.scouting_id]))[0];
    if (!s) throw bad('Scouting record not found', { field: 'scouting_id' });
    if (!d.greenhouse_id) d.greenhouse_id = s.greenhouse_id; if (!d.zone_id) d.zone_id = s.zone_id; if (!d.batch_id) d.batch_id = s.batch_id; if (!d.pest_code) d.pest_code = s.pest_code;
    if (d.greenhouse_id !== s.greenhouse_id) throw bad('The scouting record is of another greenhouse', { field: 'greenhouse_id' });
    sevBefore = s.severity;
  }
  if (!d.greenhouse_id) throw bad('greenhouse_id is required', { field: 'greenhouse_id' });
  if (!d.pest_code) throw bad('pest_code is required', { field: 'pest_code' });
  if (!(await q('SELECT id FROM greenhouses WHERE id=?', [d.greenhouse_id]))[0]) throw bad('Unknown greenhouse', { field: 'greenhouse_id' });
  if (!(await q('SELECT id FROM pests WHERE code=?', [d.pest_code]))[0]) throw bad('Unknown pest code: ' + d.pest_code, { field: 'pest_code' });
  if (d.zone_id) { const z = (await q('SELECT greenhouse_id FROM zones WHERE id=?', [d.zone_id]))[0]; if (!z || z.greenhouse_id !== d.greenhouse_id) throw bad('Zone is not in this greenhouse', { field: 'zone_id' }); }
  if (d.batch_id) {
    const bt = (await q('SELECT greenhouse_id, zone_id, area_m2 FROM batches WHERE id=?', [d.batch_id]))[0];
    if (!bt || bt.greenhouse_id !== d.greenhouse_id) throw bad('Batch is not in this greenhouse', { field: 'batch_id' });
    if (!d.zone_id && bt.zone_id) d.zone_id = bt.zone_id;
    if (d.area_m2 === null && bt.area_m2) d.area_m2 = Number(bt.area_m2);
  }
  if (d.operator_id && !(await q('SELECT id FROM employees WHERE id=?', [d.operator_id]))[0]) throw bad('Unknown employee', { field: 'operator_id' });
  let mat = null;
  if (d.material_id) {
    mat = (await q('SELECT id, name, unit, status FROM materials WHERE id=?', [d.material_id]))[0];
    if (!mat) throw bad('Material not found', { field: 'material_id' });
    if (!d.product_name) d.product_name = mat.name;
    if (d.quantity_used === null) d.quantity_used = derivedQty(d, mat.unit);
    if (d.quantity_used === null || !(d.quantity_used > 0)) throw bad('Quantity used (in ' + mat.unit + ') is required for a product from stock - or give dose, unit and spray volume / area so it can be derived', { field: 'quantity_used' });
    d.quantity_used = round(d.quantity_used, 3);
  }
  if ((d.method === 'chemical' || d.method === 'biological') && !d.product_name) throw bad('Product (from stock or by name) is required for a ' + d.method + ' treatment', { field: 'product_name' });
  // Climate at application: the greenhouse's sensors +/- 30 min, when not entered
  let climSrc = d.temp_c !== null || d.rh_pct !== null ? 'manual' : null;
  if (d.temp_c === null && d.rh_pct === null) {
    const cl = await q("SELECT metric, AVG(value) AS v FROM sensor_readings WHERE greenhouse_id=? AND metric IN ('temperature','humidity') AND quality='good' AND recorded_at BETWEEN DATE_SUB(?, INTERVAL 30 MINUTE) AND DATE_ADD(?, INTERVAL 30 MINUTE) GROUP BY metric", [d.greenhouse_id, d.applied_at, d.applied_at]);
    cl.forEach(function (x) { if (x.metric === 'temperature') d.temp_c = round(Number(x.v), 1); else d.rh_pct = round(Number(x.v), 1); });
    if (cl.length) climSrc = 'sensor';
  }
  const no = await nextNoQ(q, 'pest_treatments', 'treatment_no', 'PT-' + ym(d.applied_at) + '-');
  let txn = null;
  if (mat) txn = await bookMaterial(q, { material_id: mat.id, qty: d.quantity_used, lot_no: d.lot_no, batch_id: d.batch_id, notes: 'Pest treatment ' + no + ' (' + d.pest_code + ')', user_id: userId });
  const ins = await q('INSERT INTO pest_treatments (treatment_no, scouting_id, greenhouse_id, zone_id, batch_id, pest_code, method, material_id, product_name, active_ingredient, dose, dose_unit, quantity_used, water_volume_l, area_m2, applied_at, operator_id, rei_hours, phi_days, rei_until, phi_until, temp_c, rh_pct, weather, climate_source, notes, material_txn_id, severity_before, demo, created_by) ' +
    'VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,IF(?>0, DATE_ADD(?, INTERVAL ? HOUR), NULL),IF(?>0, DATE_ADD(DATE(?), INTERVAL ? DAY), NULL),?,?,?,?,?,?,?,?,?)',
    [no, d.scouting_id, d.greenhouse_id, d.zone_id, d.batch_id, d.pest_code, d.method, d.material_id, d.product_name, d.active_ingredient, d.dose, d.dose_unit, d.quantity_used, d.water_volume_l, d.area_m2, d.applied_at, d.operator_id, d.rei_hours, d.phi_days,
      d.rei_hours, d.applied_at, d.rei_hours, d.phi_days, d.applied_at, d.phi_days, d.temp_c, d.rh_pct, d.weather, climSrc, d.notes, txn ? txn.txn_id : null, sevBefore, demo ? 1 : 0, userId || null]);
  const t = (await q('SELECT rei_until, phi_until FROM pest_treatments WHERE id=?', [ins.insertId]))[0];
  if (d.batch_id) await q('INSERT INTO batch_events (batch_id, stage, description, employee_id, occurred_at) VALUES (?,?,?,?,?)', [d.batch_id, 'growing', ('Pest treatment ' + no + ': ' + d.method + ' ' + (d.product_name || '') + ' against ' + d.pest_code + (d.phi_days ? ', PHI ' + d.phi_days + ' d' : '') + (d.rei_hours ? ', REI ' + d.rei_hours + ' h' : '')).slice(0, 255), d.operator_id, d.applied_at]);
  if (d.rei_hours || d.phi_days) {
    await q("INSERT INTO events (greenhouse_id, category, severity, message_en, message_zh) VALUES (?, 'scouting', 'warning', ?, ?)", [d.greenhouse_id,
      ('Treatment ' + no + ' (' + (d.product_name || d.method) + '): ' + (t.rei_until ? 'no entry until ' + stamp(t.rei_until).slice(0, 16) : '') + (t.rei_until && t.phi_until ? ', ' : '') + (t.phi_until ? 'no harvest before ' + ymd(t.phi_until) : '')).slice(0, 255),
      ('施药 ' + no + '：' + (t.rei_until ? stamp(t.rei_until).slice(0, 16) + ' 前禁止进入' : '') + (t.rei_until && t.phi_until ? '，' : '') + (t.phi_until ? ymd(t.phi_until) + ' 前禁止采收' : '')).slice(0, 255)]);
  }
  return { id: ins.insertId, treatment_no: no, rei_until: stamp(t.rei_until), phi_until: ymd(t.phi_until), material_txn_id: txn ? txn.txn_id : null, quantity_used: d.quantity_used, climate_source: climSrc };
}

const T_SELECT = 'SELECT t.*, g.code AS greenhouse_code, z.code AS zone_code, b.batch_no, p.name_en AS pest_name, p.name_zh AS pest_name_zh, p.kind AS pest_kind, m.code AS material_code, m.unit AS material_unit, e.name AS operator_name, sr.round_no AS scouting_round ' +
  'FROM pest_treatments t JOIN greenhouses g ON g.id=t.greenhouse_id LEFT JOIN zones z ON z.id=t.zone_id LEFT JOIN batches b ON b.id=t.batch_id LEFT JOIN pests p ON p.code=t.pest_code ' +
  'LEFT JOIN materials m ON m.id=t.material_id LEFT JOIN employees e ON e.id=t.operator_id LEFT JOIN scouting_records sr ON sr.id=t.scouting_id';
function decorate(t) {
  const now = db.now(), today = db.today();
  t.applied_at = stamp(t.applied_at); t.rei_until = stamp(t.rei_until); t.phi_until = ymd(t.phi_until);
  t.rei_active = t.status === 'applied' && !!t.rei_until && t.rei_until > now;
  t.phi_active = t.status === 'applied' && !!t.phi_until && t.phi_until > today;
  t.rei_hours_left = t.rei_active ? round((new Date(t.rei_until.replace(' ', 'T')) - new Date(now.replace(' ', 'T'))) / 3600000, 1) : 0;
  t.phi_days_left = t.phi_active ? daysBetween(today, t.phi_until) : 0;
  return t;
}

r.get('/pest-treatments/board', requirePerm('scouting:read'), async function (req) {
  const p = [db.now(), db.today()]; let w = '';
  if (req.query.greenhouse_id) { w = ' AND t.greenhouse_id=?'; p.push(req.query.greenhouse_id); }
  const rows = (await db.query(T_SELECT + " WHERE t.status='applied' AND ((t.rei_until IS NOT NULL AND t.rei_until > ?) OR (t.phi_until IS NOT NULL AND t.phi_until > ?))" + w + ' ORDER BY t.applied_at DESC', p)).map(decorate);
  const ghs = await db.query('SELECT id, code, name, name_zh FROM greenhouses' + (req.query.greenhouse_id ? ' WHERE id=?' : '') + ' ORDER BY code', req.query.greenhouse_id ? [req.query.greenhouse_id] : []);
  const growing = await db.query("SELECT b.id, b.batch_no, b.greenhouse_id, b.zone_id, b.harvest_date, c.name_en AS crop_name, c.name_zh AS crop_name_zh FROM batches b JOIN crops c ON c.id=b.crop_id WHERE b.status IN ('in_progress','on_hold') AND b.start_date <= ?", [db.today()]);
  const affected = function (t) { return growing.filter(function (b) { return b.greenhouse_id === t.greenhouse_id && (t.batch_id ? b.id === t.batch_id : (!t.zone_id || !b.zone_id || b.zone_id === t.zone_id)); }).map(function (b) { return { id: b.id, batch_no: b.batch_no, crop_name: b.crop_name, crop_name_zh: b.crop_name_zh, planned_harvest: ymd(b.harvest_date), planned_inside_phi: !!(t.phi_active && b.harvest_date && ymd(b.harvest_date) < t.phi_until) }; }); };
  rows.forEach(function (t) { t.batches = affected(t); });
  const out = ghs.map(function (g) {
    const mine = rows.filter(function (t) { return t.greenhouse_id === g.id; });
    const rei = mine.filter(function (t) { return t.rei_active; }), phi = mine.filter(function (t) { return t.phi_active; });
    return { id: g.id, code: g.code, name: g.name, name_zh: g.name_zh, rei: rei, phi: phi,
      no_entry_until: rei.reduce(function (m, t) { return t.rei_until > m ? t.rei_until : m; }, '') || null, no_harvest_until: phi.reduce(function (m, t) { return t.phi_until > m ? t.phi_until : m; }, '') || null };
  });
  return { now: db.now(), greenhouses: out, rei_active: rows.filter(function (t) { return t.rei_active; }).length, phi_active: rows.filter(function (t) { return t.phi_active; }).length };
});

/** Efficacy: worst severity of the pest in the greenhouse (zone) in the 7 days up to the application vs the latest scouting 3..N days after. */
async function efficacy(days, id) {
  const rows = (await db.query(T_SELECT + " WHERE t.status='applied'" + (id ? ' AND t.id=?' : '') + ' ORDER BY t.applied_at DESC LIMIT 300', id ? [id] : [])).map(decorate);
  if (!rows.length) return [];
  const minDay = rows.reduce(function (m, t) { return t.applied_at.slice(0, 10) < m ? t.applied_at.slice(0, 10) : m; }, '9999');
  const sc = await db.query('SELECT id, greenhouse_id, zone_id, pest_code, observed_on, severity FROM scouting_records WHERE observed_on >= ? AND greenhouse_id IN (?) AND pest_code IN (?) ORDER BY observed_on',
    [addDays(minDay, -7), Array.from(new Set(rows.map(function (t) { return t.greenhouse_id; }))), Array.from(new Set(rows.map(function (t) { return t.pest_code; })))]);
  const today = db.today();
  const out = [];
  for (const t of rows) {
    const day = t.applied_at.slice(0, 10);
    const same = sc.filter(function (s) { return s.greenhouse_id === t.greenhouse_id && s.pest_code === t.pest_code && (!t.zone_id || !s.zone_id || s.zone_id === t.zone_id); });
    const before = same.filter(function (s) { const o = ymd(s.observed_on); return o >= addDays(day, -7) && o <= day; });
    const after = same.filter(function (s) { const o = ymd(s.observed_on); return o >= addDays(day, 3) && o <= addDays(day, days); });
    let sb = t.severity_before !== null && t.scouting_id ? Number(t.severity_before) : (before.length ? Math.max.apply(null, before.map(function (s) { return s.severity; })) : null);
    let sa = after.length ? after[after.length - 1].severity : null; let src = 'auto';
    let eff = sb !== null && sb > 0 && sa !== null ? round(100 * (sb - sa) / sb, 1) : null;
    if (t.efficacy_source === 'manual') { sa = t.severity_after; eff = t.efficacy_pct !== null ? Number(t.efficacy_pct) : eff; src = 'manual'; if (t.severity_before !== null) sb = t.severity_before; }
    const windowOver = addDays(day, days) < today;
    const verdict = eff !== null ? (eff >= 50 ? 'effective' : eff > 0 ? 'partial' : 'not_effective') : sa !== null ? 'no_baseline' : windowOver ? 'no_follow_up' : 'pending';
    if (src === 'auto' && (sb !== numOrNull(t.severity_before) || sa !== numOrNull(t.severity_after) || eff !== numOrNull(t.efficacy_pct))) {
      await db.query("UPDATE pest_treatments SET severity_before=?, severity_after=?, efficacy_pct=?, efficacy_checked_on=CURDATE(), efficacy_source='auto' WHERE id=? AND (efficacy_source IS NULL OR efficacy_source='auto')", [sb, sa, eff, t.id]);
    }
    out.push({ id: t.id, treatment_no: t.treatment_no, applied_at: t.applied_at, greenhouse_code: t.greenhouse_code, zone_code: t.zone_code, batch_no: t.batch_no, pest_code: t.pest_code, pest_name: t.pest_name, pest_name_zh: t.pest_name_zh,
      method: t.method, product_name: t.product_name, severity_before: sb, severity_after: sa, efficacy_pct: eff, verdict: verdict, source: src, scouting_before: before.length, scouting_after: after.length, follow_up_until: addDays(day, days) });
  }
  return out;
}
/**
 * Disease progression (SRS 3.7 AIH-007): per greenhouse and pest, the scouting curve, AUDPC, weekly rate, trend,
 * zone spread, treatments with incidence before / after, and the photo symptom share (model estimate). lib/diseaseProgress.js
 * ?days=90 (14-365), greenhouse_id, pest_code, include_resolved=0 to hide resolved outbreaks.
 */
r.get('/disease-progression', requirePerm('scouting:read'), async function (req) {
  const dp = require('../lib/diseaseProgress');
  const q = req.query || {};
  const days = Math.max(14, Math.min(365, parseInt(q.days, 10) || 90));
  const today = db.today(); const from = db.formatDate(new Date(Date.now() - days * DAY)).slice(0, 10);
  const w = ['s.observed_on >= ?']; const p = [from];
  if (q.greenhouse_id) { w.push('s.greenhouse_id=?'); p.push(Number(q.greenhouse_id)); }
  if (q.pest_code) { w.push('s.pest_code=?'); p.push(String(q.pest_code).slice(0, 30)); }
  const rows = await db.query('SELECT s.greenhouse_id, g.code AS greenhouse_code, s.zone_id, s.pest_code, p.name_en AS pest_name, p.name_zh AS pest_name_zh, p.kind AS pest_kind, s.observed_on, s.severity, s.incidence_pct ' +
    'FROM scouting_records s JOIN greenhouses g ON g.id=s.greenhouse_id LEFT JOIN pests p ON p.code=s.pest_code WHERE ' + w.join(' AND ') + ' ORDER BY s.observed_on, s.id', p);
  const groups = {};
  rows.forEach(function (r) { const k = r.greenhouse_id + '|' + r.pest_code; (groups[k] = groups[k] || { greenhouse_id: r.greenhouse_id, greenhouse_code: r.greenhouse_code, pest_code: r.pest_code, pest_name: r.pest_name || r.pest_code, pest_name_zh: r.pest_name_zh || r.pest_name || r.pest_code, pest_kind: r.pest_kind, rows: [] }).rows.push(r); });
  const SYMPTOM = { POWDERY: 'powdery', BOTRYTIS: 'necrosis' }; // leaf-symptom classes of the Crop Vision model (lib/vision.js SYMPTOM_PEST)
  const out = [];
  for (const k of Object.keys(groups)) {
    const g = groups[k];
    const series = dp.daily(g.rows);
    const a = dp.assess(series, today);
    if (!a || (q.include_resolved === '0' && a.trend === 'resolved')) continue;
    const tr = await db.query("SELECT id, treatment_no, applied_at, method, product_name, efficacy_pct FROM pest_treatments WHERE greenhouse_id=? AND pest_code=? AND status<>'cancelled' AND applied_at >= ? ORDER BY applied_at", [g.greenhouse_id, g.pest_code, from + ' 00:00:00']);
    const photos = SYMPTOM[g.pest_code] ? await db.query("SELECT DATE_FORMAT(taken_at, '%Y-%m-%d') AS date, ROUND(AVG(symptom_pct),1) AS symptom_pct, COUNT(*) AS n FROM crop_images WHERE greenhouse_id=? AND top_class=? AND symptom_pct IS NOT NULL AND taken_at >= ? GROUP BY date ORDER BY date", [g.greenhouse_id, SYMPTOM[g.pest_code], from + ' 00:00:00']) : [];
    out.push(Object.assign({ greenhouse_id: g.greenhouse_id, greenhouse_code: g.greenhouse_code, pest_code: g.pest_code, pest_name: g.pest_name, pest_name_zh: g.pest_name_zh, pest_kind: g.pest_kind }, a,
      { series: series.map(function (s) { return { date: s.date, severity: s.severity, incidence: s.incidence, zones: s.zones }; }), treatments: dp.aroundTreatments(series, tr),
        photos: photos.map(function (x) { return { date: x.date, symptom_pct: Number(x.symptom_pct), n: Number(x.n) }; }) }));
  }
  const order = { rising: 0, new: 1, unchecked: 2, stable: 3, falling: 4, resolved: 5 };
  out.sort(function (a, b) { return order[a.trend] - order[b.trend] || b.latest.severity - a.latest.severity || (b.relative_audpc || 0) - (a.relative_audpc || 0); });
  const summary = {}; ['rising', 'new', 'unchecked', 'stable', 'falling', 'resolved'].forEach(function (t) { summary[t] = out.filter(function (o) { return o.trend === t; }).length; });
  return { from: from, to: today, days: days, outbreaks: out, summary: summary,
    rules: { rate_days: dp.RATE_DAYS, unchecked_days: dp.UNCHECKED_DAYS, rising_pp_week: dp.RISING_PP_WEEK, min_rate_points: dp.MIN_RATE_POINTS, min_rate_days: dp.MIN_RATE_DAYS },
    note: 'From scouting records (severity 0-4, incidence %). Photo symptom share is a model estimate shown for comparison, not used in the trend.' };
});
r.get('/pest-treatments/efficacy', requirePerm('scouting:read'), async function (req) {
  const days = Math.max(3, Math.min(60, parseInt(req.query.days, 10) || 14));
  const rows = await efficacy(days);
  const by = {};
  rows.filter(function (x) { return x.efficacy_pct !== null; }).forEach(function (x) { const k = x.pest_code + '|' + x.method; (by[k] = by[k] || { pest_code: x.pest_code, pest_name: x.pest_name, pest_name_zh: x.pest_name_zh, method: x.method, n: 0, sum: 0 }); by[k].n++; by[k].sum += x.efficacy_pct; });
  return { days: days, rows: rows, summary: Object.keys(by).map(function (k) { const s = by[k]; return { pest_code: s.pest_code, pest_name: s.pest_name, pest_name_zh: s.pest_name_zh, method: s.method, n: s.n, mean_efficacy: round(s.sum / s.n, 1) }; }) };
});

r.get('/pest-treatments', requirePerm('scouting:read'), async function (req) {
  const where = [], p = [];
  ['greenhouse_id', 'batch_id', 'pest_code', 'method', 'status'].forEach(function (k) { if (req.query[k]) { where.push('t.' + k + '=?'); p.push(req.query[k]); } });
  if (req.query.from) { where.push('t.applied_at >= ?'); p.push(req.query.from); }
  if (req.query.to) { where.push('t.applied_at < DATE_ADD(?, INTERVAL 1 DAY)'); p.push(req.query.to); }
  const limit = Math.max(1, Math.min(500, parseInt(req.query.limit, 10) || 200));
  return { rows: (await db.query(T_SELECT + (where.length ? ' WHERE ' + where.join(' AND ') : '') + ' ORDER BY t.applied_at DESC, t.id DESC LIMIT ' + limit, p)).map(decorate) };
});
r.get('/pest-treatments/:id', requirePerm('scouting:read'), async function (req) {
  const t = await db.one(T_SELECT + ' WHERE t.id=?', [req.params.id]);
  if (!t) throw notFound();
  return decorate(t);
});
r.post('/pest-treatments', requirePerm('scouting:write'), async function (req) {
  const d = treatmentBody(req.body || {});
  const res = await db.transaction(function (c) { return createTreatment(function (s, p) { return c.query(s, p); }, d, req.user.id, false); });
  await audit(req, 'create', 'pest_treatments', res.id, Object.assign({}, d, { treatment_no: res.treatment_no, material_txn_id: res.material_txn_id }));
  return res;
});
r.put('/pest-treatments/:id', requirePerm('scouting:write'), async function (req) {
  const b = req.body || {}; const ex = await db.one('SELECT id FROM pest_treatments WHERE id=?', [req.params.id]);
  if (!ex) throw notFound();
  const sets = {};
  if (b.notes !== undefined) sets.notes = coerce('notes', { type: 'string', max: 255 }, b.notes);
  if (b.weather !== undefined) sets.weather = coerce('weather', { type: 'string', max: 120 }, b.weather);
  if (b.temp_c !== undefined) { sets.temp_c = coerce('temp_c', { type: 'number', min: -30, max: 60 }, b.temp_c); sets.climate_source = 'manual'; }
  if (b.rh_pct !== undefined) { sets.rh_pct = coerce('rh_pct', { type: 'number', min: 0, max: 100 }, b.rh_pct); sets.climate_source = 'manual'; }
  if (b.active_ingredient !== undefined) sets.active_ingredient = coerce('active_ingredient', { type: 'string', max: 150 }, b.active_ingredient);
  const keys = Object.keys(sets); if (!keys.length) throw bad('Nothing to change (product, dose, intervals and stock cannot change: cancel and record again)');
  await db.query('UPDATE pest_treatments SET ' + keys.map(function (k) { return k + '=?'; }).join(', ') + ' WHERE id=?', keys.map(function (k) { return sets[k]; }).concat([ex.id]));
  await audit(req, 'update', 'pest_treatments', ex.id, sets);
  return { ok: true };
});
r.put('/pest-treatments/:id/efficacy', requirePerm('scouting:write'), async function (req) {
  const b = req.body || {}; const ex = await db.one('SELECT id, severity_before FROM pest_treatments WHERE id=?', [req.params.id]);
  if (!ex) throw notFound();
  if (b.auto) { await db.query("UPDATE pest_treatments SET efficacy_source='auto' WHERE id=?", [ex.id]); return (await efficacy(14, ex.id))[0] || { ok: true }; }
  const sb = b.severity_before !== undefined && b.severity_before !== null && b.severity_before !== '' ? coerce('severity_before', { type: 'int', min: 0 }, b.severity_before) : ex.severity_before;
  const sa = coerce('severity_after', { type: 'int', min: 0, required: true }, b.severity_after);
  if (sa > 4 || (sb !== null && sb > 4)) throw bad('Severity is 0-4', { field: 'severity_after' });
  let eff = b.efficacy_pct !== undefined && b.efficacy_pct !== null && b.efficacy_pct !== '' ? coerce('efficacy_pct', { type: 'number', min: -1000, max: 100 }, b.efficacy_pct) : null;
  if (eff === null && sb) eff = round(100 * (sb - sa) / sb, 1);
  await db.query("UPDATE pest_treatments SET severity_before=?, severity_after=?, efficacy_pct=?, efficacy_checked_on=CURDATE(), efficacy_source='manual' WHERE id=?", [sb, sa, eff, ex.id]);
  await audit(req, 'efficacy', 'pest_treatments', ex.id, { severity_before: sb, severity_after: sa, efficacy_pct: eff });
  return { ok: true, efficacy_pct: eff };
});
r.post('/pest-treatments/:id/cancel', requirePerm('scouting:write'), async function (req) {
  const reason = coerce('reason', { type: 'string', max: 200, required: true }, (req.body || {}).reason);
  const res = await db.transaction(async function (c) {
    const t = (await c.query('SELECT * FROM pest_treatments WHERE id=? FOR UPDATE', [req.params.id]))[0];
    if (!t) throw notFound();
    if (t.status !== 'applied') throw conflict('Already cancelled');
    let rev = null;
    if (t.material_txn_id) {
      const mt = (await c.query('SELECT id FROM material_transactions WHERE id=?', [t.material_txn_id]))[0];
      if (mt) rev = (await require('../lib/stock').reverse(c.query.bind(c), mt.id, { notes: 'Reversal: pest treatment ' + t.treatment_no + ' cancelled', user_id: req.user.id })).id;
    }
    await c.query("UPDATE pest_treatments SET status='cancelled', notes=? WHERE id=?", [((t.notes ? t.notes + ' | ' : '') + 'Cancelled: ' + reason).slice(0, 255), t.id]);
    return { ok: true, reversal_txn_id: rev };
  });
  await audit(req, 'cancel', 'pest_treatments', req.params.id, { reason: reason, reversal_txn_id: res.reversal_txn_id });
  return res;
});

/* ====================================================================== harvest */
/** Harvest entries: the records, plus completed batches with a yield but no records (harvested before this module). */
const ENTRIES = '(SELECT hr.batch_id, hr.harvested_on AS day, hr.quantity_kg AS kg, hr.grade, hr.labour_hours, \'record\' AS src FROM harvest_records hr ' +
  'UNION ALL SELECT b0.id, b0.harvest_date, b0.yield_kg, b0.quality_grade, NULL, \'batch\' FROM batches b0 WHERE b0.status=\'completed\' AND b0.yield_kg > 0 AND b0.harvest_date IS NOT NULL AND NOT EXISTS (SELECT 1 FROM harvest_records h0 WHERE h0.batch_id=b0.id)) x';

r.get('/harvest/rejections/summary', requirePerm('production:read'), async function (req) {
  const from = req.query.from ? coerce('from', { type: 'date' }, req.query.from) : addDays(db.today(), -90);
  const to = req.query.to ? coerce('to', { type: 'date' }, req.query.to) : db.today();
  const gh = req.query.greenhouse_id && req.query.greenhouse_id !== 'all' ? coerce('greenhouse_id', { type: 'int' }, req.query.greenhouse_id) : null;
  const scoped = req.scope ? req.scope : null;
  const ghWhere = function (col, p) { let w = ''; if (gh) { w += ' AND ' + col + '=?'; p.push(gh); } if (scoped) { w += ' AND ' + col + ' IN (?)'; const ids = Array.from(scoped.ids); p.push(ids.length ? ids : [0]); } return w; };
  const p1 = [from, to];
  const rows = await db.query('SELECT t.rejection_no, t.rejected_on, t.quantity_kg, t.recovered_kg, t.reason_code, t.disposition, b.crop_id, c.name_en AS crop_name, c.name_zh AS crop_name_zh FROM product_rejections t JOIN batches b ON b.id=t.batch_id JOIN crops c ON c.id=b.crop_id WHERE t.rejected_on BETWEEN ? AND ?' + ghWhere('b.greenhouse_id', p1), p1);
  const p2 = [from, to];
  const hv = await db.one('SELECT IFNULL(SUM(x.kg),0) AS kg FROM ' + ENTRIES + ' JOIN batches b ON b.id=x.batch_id WHERE x.day BETWEEN ? AND ?' + ghWhere('b.greenhouse_id', p2), p2);
  const sum = function (key, nameOf) { const m = {}; rows.forEach(function (x) { const k = x[key]; const g = (m[k] = m[k] || Object.assign({ key: k, kg: 0, recovered_kg: 0, count: 0 }, nameOf ? nameOf(x) : {})); g.kg += Number(x.quantity_kg); g.recovered_kg += Number(x.recovered_kg || 0); g.count++; });
    return Object.keys(m).map(function (k) { return Object.assign(m[k], { kg: round(m[k].kg, 2), recovered_kg: round(m[k].recovered_kg, 2) }); }).sort(function (a, b) { return b.kg - a.kg; }); };
  const kg = rows.reduce(function (s, x) { return s + Number(x.quantity_kg); }, 0), rec = rows.reduce(function (s, x) { return s + Number(x.recovered_kg || 0); }, 0);
  const harvested = Number(hv.kg);
  const weekOf = function (day) { const t = new Date(ymd(day) + 'T00:00:00'); t.setDate(t.getDate() - (t.getDay() + 6) % 7); return db.formatDate(t).slice(0, 10); };
  const wk = {}; rows.forEach(function (x) { const w = weekOf(x.rejected_on); wk[w] = (wk[w] || 0) + Number(x.quantity_kg); });
  return { from: from, to: to, count: rows.length, rejected_kg: round(kg, 2), recovered_kg: round(rec, 2), lost_kg: round(kg - rec, 2), harvested_kg: round(harvested, 2),
    rejection_pct: harvested > 0 ? round(100 * kg / harvested, 2) : null,
    by_reason: sum('reason_code'), by_disposition: sum('disposition'), by_crop: sum('crop_id', function (x) { return { crop_name: x.crop_name, crop_name_zh: x.crop_name_zh }; }),
    weekly: Object.keys(wk).sort().map(function (w) { return { week: w, kg: round(wk[w], 2) }; }) };
});

r.get('/harvest/overview', requirePerm('production:read'), async function (req) {
  const from = req.query.from ? coerce('from', { type: 'date' }, req.query.from) : addDays(db.today(), -180);
  const to = req.query.to ? coerce('to', { type: 'date' }, req.query.to) : db.today();
  const E = 'SELECT x.*, b.batch_no, b.area_m2, b.crop_id, b.greenhouse_id, c.name_en AS crop_name, c.name_zh AS crop_name_zh, g.code AS greenhouse_code FROM ' + ENTRIES + ' JOIN batches b ON b.id=x.batch_id JOIN crops c ON c.id=b.crop_id JOIN greenhouses g ON g.id=b.greenhouse_id WHERE x.day BETWEEN ? AND ?';
  const rows = await db.query(E, [from, to]);
  const done = await db.query("SELECT b.id, b.yield_kg, b.area_m2, b.harvest_date, b.start_date, b.crop_id, b.greenhouse_id, c.name_en AS crop_name, c.name_zh AS crop_name_zh, g.code AS greenhouse_code FROM batches b JOIN crops c ON c.id=b.crop_id JOIN greenhouses g ON g.id=b.greenhouse_id WHERE b.status='completed' AND b.yield_kg > 0 AND b.area_m2 > 0 AND b.harvest_date BETWEEN ? AND ?", [from, to]);
  const kg = rows.reduce(function (s, x) { return s + Number(x.kg); }, 0);
  const lab = rows.filter(function (x) { return x.labour_hours !== null; });
  const labH = lab.reduce(function (s, x) { return s + Number(x.labour_hours); }, 0), labKg = lab.reduce(function (s, x) { return s + Number(x.kg); }, 0);
  const group = function (key, name) {
    const m = {};
    done.forEach(function (b) { const k = b[key]; (m[k] = m[k] || Object.assign({ key: k, kg: 0, area: 0, batches: 0 }, name(b))); m[k].kg += Number(b.yield_kg); m[k].area += Number(b.area_m2); m[k].batches++; });
    return Object.keys(m).map(function (k) { const g = m[k]; return Object.assign(g, { kg: round(g.kg, 1), area: round(g.area, 1), kg_m2: round(g.kg / g.area, 2) }); }).sort(function (a, b) { return b.kg_m2 - a.kg_m2; });
  };
  const weekOf = function (day) { const t = new Date(ymd(day) + 'T00:00:00'); const dow = (t.getDay() + 6) % 7; t.setDate(t.getDate() - dow); return db.formatDate(t).slice(0, 10); };
  const wk = {};
  rows.forEach(function (x) { const w = weekOf(x.day); (wk[w] = wk[w] || { week: w, kg: 0, batches: {} }); wk[w].kg += Number(x.kg); wk[w].batches[x.batch_id] = Number(x.area_m2) || 0; });
  const weeks = Object.keys(wk).sort().map(function (w) { const o = wk[w]; const area = Object.keys(o.batches).reduce(function (s, k) { return s + o.batches[k]; }, 0); return { week: w, kg: round(o.kg, 1), area_m2: round(area, 1), kg_m2: area ? round(o.kg / area, 2) : null }; });
  const gr = {}; rows.forEach(function (x) { const g = x.grade || 'ungraded'; gr[g] = (gr[g] || 0) + Number(x.kg); });
  const grades = ['A', 'B', 'C', 'Rejected', 'ungraded'].filter(function (g) { return gr[g]; }).map(function (g) { return { grade: g, kg: round(gr[g], 1), pct: kg ? round(100 * gr[g] / kg, 1) : 0 }; });
  const ready = await db.one("SELECT COUNT(*) AS n FROM batches WHERE status IN ('in_progress','on_hold') AND start_date <= CURDATE() AND harvest_date IS NOT NULL AND harvest_date <= DATE_ADD(CURDATE(), INTERVAL 7 DAY)");
  const area = done.reduce(function (s, b) { return s + Number(b.area_m2); }, 0), dkg = done.reduce(function (s, b) { return s + Number(b.yield_kg); }, 0);
  return { from: from, to: to,
    kpis: { harvested_kg: round(kg, 1), harvests: rows.length, from_records: rows.filter(function (x) { return x.src === 'record'; }).length, batches_completed: done.length, kg_m2: area ? round(dkg / area, 2) : null,
      labour_hours: round(labH, 1), kg_per_labour_hour: labH ? round(labKg / labH, 1) : null, grade_a_pct: kg ? round(100 * (gr.A || 0) / kg, 1) : null, ready_7d: Number(ready.n) },
    by_crop: group('crop_id', function (b) { return { name: b.crop_name, name_zh: b.crop_name_zh }; }), by_greenhouse: group('greenhouse_id', function (b) { return { name: b.greenhouse_code, name_zh: b.greenhouse_code }; }),
    by_week: weeks, grades: grades };
});

r.get('/harvest/board', requirePerm('production:read'), async function (req) {
  const horizon = Math.max(1, Math.min(90, parseInt(req.query.days, 10) || 14));
  const today = db.today();
  const rows = await db.query(hm.BATCH_SQL + "WHERE b.status IN ('in_progress','on_hold') AND b.start_date <= ? ORDER BY b.harvest_date IS NULL, b.harvest_date, b.start_date", [today]);
  if (!rows.length) return { horizon: horizon, rows: [] };
  const ids = rows.map(function (b) { return b.id; });
  const fc = await db.query("SELECT f.batch_id, f.predicted_date, f.predicted_kg, f.predicted_kg_m2, f.made_on FROM harvest_forecasts f JOIN ml_models m ON m.id=f.model_id AND m.status='active' WHERE f.batch_id IN (?)", [ids]);
  const hv = await db.query('SELECT batch_id, COUNT(*) AS n, SUM(quantity_kg) AS kg, MAX(harvested_on) AS last_on FROM harvest_records WHERE batch_id IN (?) GROUP BY batch_id', [ids]);
  const F = {}, H = {}; fc.forEach(function (x) { F[x.batch_id] = x; }); hv.forEach(function (x) { H[x.batch_id] = x; });
  const out = [];
  for (const b of rows) {
    const cd = hm.cropDesc(b);
    const planned = ymd(b.harvest_date); const f = F[b.id];
    const expected = planned || (f ? ymd(f.predicted_date) : addDays(b.start_date, Math.round(cd.cycle_mid)));
    const left = daysBetween(today, expected);
    const chk = await phiCheck(b.id, today);
    out.push({ batch_id: b.id, batch_no: b.batch_no, crop_name: b.crop_name, crop_name_zh: b.crop_name_zh, greenhouse_code: b.greenhouse_code, zone_code: b.zone_code, status: b.status, start_date: ymd(b.start_date), area_m2: numOrNull(b.area_m2),
      age_days: daysBetween(b.start_date, today), planned_harvest: planned, expected: expected, expected_source: planned ? 'plan' : f ? 'model' : 'crop cycle', days_left: left, ready: left <= horizon,
      model_date: f ? ymd(f.predicted_date) : null, model_kg: f && f.predicted_kg !== null ? round(Number(f.predicted_kg), 0) : null,
      harvested_kg: H[b.id] ? round(Number(H[b.id].kg), 1) : 0, harvests: H[b.id] ? Number(H[b.id].n) : 0, last_harvest: H[b.id] ? ymd(H[b.id].last_on) : null,
      phi_ok: chk.ok, phi_clear_on: chk.clear_on, phi: chk.phi, rei: chk.rei });
  }
  return { horizon: horizon, rows: out };
});

r.get('/harvest/phi-check', requirePerm('production:read'), async function (req) {
  const id = coerce('batch_id', { type: 'int', required: true }, req.query.batch_id);
  const chk = await phiCheck(id, req.query.date ? coerce('date', { type: 'date' }, req.query.date) : db.today());
  if (!chk) throw notFound('Batch not found');
  return chk;
});

const HR_SELECT = 'SELECT hr.*, b.batch_no, b.area_m2, b.status AS batch_status, c.name_en AS crop_name, c.name_zh AS crop_name_zh, g.code AS greenhouse_code, z.code AS zone_code, e.name AS employee_name ' +
  'FROM harvest_records hr JOIN batches b ON b.id=hr.batch_id JOIN crops c ON c.id=b.crop_id JOIN greenhouses g ON g.id=b.greenhouse_id LEFT JOIN zones z ON z.id=b.zone_id LEFT JOIN employees e ON e.id=hr.employee_id';
r.get('/harvest/records', requirePerm('production:read'), async function (req) {
  const where = [], p = [];
  if (req.query.batch_id) { where.push('hr.batch_id=?'); p.push(req.query.batch_id); }
  if (req.query.greenhouse_id) { where.push('b.greenhouse_id=?'); p.push(req.query.greenhouse_id); }
  if (req.query.from) { where.push('hr.harvested_on >= ?'); p.push(req.query.from); }
  if (req.query.to) { where.push('hr.harvested_on <= ?'); p.push(req.query.to); }
  const limit = Math.max(1, Math.min(1000, parseInt(req.query.limit, 10) || 300));
  const rows = await db.query(HR_SELECT + (where.length ? ' WHERE ' + where.join(' AND ') : '') + ' ORDER BY hr.harvested_on DESC, hr.id DESC LIMIT ' + limit, p);
  rows.forEach(function (x) { x.harvested_on = ymd(x.harvested_on); x.kg_per_labour_hour = x.labour_hours > 0 ? round(Number(x.quantity_kg) / Number(x.labour_hours), 1) : null; });
  return { rows: rows };
});

r.post('/harvest/records', requirePerm('production:write'), async function (req) {
  const b = req.body || {};
  const batchId = coerce('batch_id', { type: 'int', required: true }, b.batch_id);
  const day = b.harvested_on ? coerce('harvested_on', { type: 'date' }, b.harvested_on) : db.today();
  const qty = coerce('quantity_kg', { type: 'number', required: true, min: 0 }, b.quantity_kg);
  const grade = coerce('grade', { type: 'enum', values: GRADES }, b.grade);
  const d = { employee_id: coerce('employee_id', { type: 'int' }, b.employee_id), crew_size: coerce('crew_size', { type: 'int', min: 1 }, b.crew_size), labour_hours: coerce('labour_hours', { type: 'number', min: 0 }, b.labour_hours),
    destination: coerce('destination', { type: 'string', max: 150 }, b.destination), notes: coerce('notes', { type: 'string', max: 255 }, b.notes) };
  const final = b.final === true || b.final === 1 || b.final === '1' || b.final === 'true';
  const override = !!(b.override_quality === true || b.override_quality === 1 || b.override_quality === '1' || b.override_quality === 'true');
  const batch = await db.one('SELECT * FROM batches WHERE id=?', [batchId]);
  if (!batch) throw bad('Batch not found', { field: 'batch_id' });
  if (batch.status === 'completed') throw conflict('Batch ' + batch.batch_no + ' is completed; its harvest is closed');
  if (day > db.today()) throw bad('Harvest date cannot be in the future', { field: 'harvested_on' });
  if (day < ymd(batch.start_date)) throw bad('Harvest date is before the batch start (' + ymd(batch.start_date) + ')', { field: 'harvested_on' });
  if (!(qty > 0) && !final) throw bad('Quantity must be positive', { field: 'quantity_kg' });
  if (d.employee_id && !(await db.one('SELECT id FROM employees WHERE id=?', [d.employee_id]))) throw bad('Unknown employee', { field: 'employee_id' });
  const phi = await requirePhi(batchId, day, b.phi_override_reason);
  const climate = final ? await completionGates(batch, day, override) : null;
  const no = await nextNoQ(db.query, 'harvest_records', 'harvest_no', 'HV-' + ym(day) + '-');
  const ins = await db.query('INSERT INTO harvest_records (harvest_no, batch_id, harvested_on, quantity_kg, grade, employee_id, crew_size, labour_hours, destination, is_final, phi_override_reason, notes, created_by) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
    [no, batchId, day, qty, grade, d.employee_id, d.crew_size, d.labour_hours, d.destination, final ? 1 : 0, phi && phi.overridden ? phi.overridden : null, d.notes, req.user.id]);
  const tot = await rollup(db.query, batchId, final);
  await db.query('INSERT INTO batch_events (batch_id, stage, description, employee_id, occurred_at) VALUES (?,?,?,?,?)', [batchId, 'harvest', (no + ': ' + (final ? 'final ' : 'partial ') + 'harvest ' + qty + ' kg' + (grade ? ' grade ' + grade : '') + (d.destination ? ' -> ' + d.destination : '') + (phi && phi.overridden ? ' (PHI overridden)' : '')).slice(0, 255), d.employee_id, day + ' ' + db.now().slice(11)]);
  if (phi && phi.overridden) {
    await db.query("INSERT INTO events (greenhouse_id, category, severity, message_en, message_zh) VALUES (?, 'scouting', 'warning', ?, ?)", [batch.greenhouse_id, ('PHI overridden: ' + batch.batch_no + ' harvested ' + day + ' inside the pre-harvest interval (' + phi.phi.map(function (t) { return t.treatment_no; }).join(', ') + '): ' + phi.overridden).slice(0, 255), ('安全间隔期被覆盖：' + batch.batch_no + ' 于 ' + day + ' 采收（' + phi.phi.map(function (t) { return t.treatment_no; }).join('，') + '）：' + phi.overridden).slice(0, 255)]);
    await audit(req, 'phi_override', 'batches', batchId, { harvest_no: no, date: day, treatments: phi.phi.map(function (t) { return t.treatment_no; }), reason: phi.overridden });
  }
  if (final) {
    const chain = require('../lib/chain');
    await db.query("UPDATE batches SET status='completed', harvest_date=? WHERE id=?", [tot.last_on, batchId]);
    await require('../cropSchema').closePlantings(db.query, batchId, tot.last_on);
    if (climate && climate.score !== null) {
      await chain.storeClimate(db.query, batchId, climate);
      await db.query('INSERT INTO batch_events (batch_id, stage, description, occurred_at) VALUES (?,?,?,?)', [batchId, 'climate', 'CPS climate compliance ' + climate.score + '% (' + climate.status + '), ' + climate.alarms.total + ' alarms', db.now()]);
    }
    await require('../lib/ai').resolveBatch(batchId);
    await hm.resolve(batchId);
    try { require('../cps/engine').requestTargets(); } catch (e) { /* engine not loaded */ }
    chain.clearGrowingCache();
  }
  await audit(req, 'create', 'harvest_records', ins.insertId, { harvest_no: no, batch_id: batchId, quantity_kg: qty, grade: grade, final: final, override_quality: override || undefined });
  return { id: ins.insertId, harvest_no: no, batch: tot, completed: final, phi: phi, rei_warning: phi && phi.rei.length ? phi.rei : null };
});

r.del('/harvest/records/:id', requirePerm('production:write'), async function (req) {
  const h = await db.one('SELECT hr.id, hr.harvest_no, hr.batch_id, b.status FROM harvest_records hr JOIN batches b ON b.id=hr.batch_id WHERE hr.id=?', [req.params.id]);
  if (!h) throw notFound();
  if (h.status === 'completed') throw conflict('The batch is completed; its harvest records are closed');
  await db.query('DELETE FROM harvest_records WHERE id=?', [h.id]);
  const tot = await rollup(db.query, h.batch_id, false);
  await audit(req, 'delete', 'harvest_records', h.id, { harvest_no: h.harvest_no, batch_id: h.batch_id });
  return { ok: true, batch: tot };
});

/* ---------------- forecast (harvest model, ONNX) ---------------- */
// The forecast runs the network for every growing batch (about 2 s on the demo data), and the executive dashboard
// asks for it too. The answer is shared for 60 s per batch filter and model; any write through the API (a harvest, a
// batch change) invalidates it (lib/cache.js), so only new sensor-derived features can lag by up to a minute.
r.get('/harvest/forecast', requirePerm('production:read'), async function (req) {
  const batchId = req.query.batch_id ? coerce('batch_id', { type: 'int' }, req.query.batch_id) : null;
  const c0 = hm.card();
  return require('../lib/cache').memo('harvest:forecast:' + (batchId || 'all') + ':' + (c0 ? c0.trained_at || c0.name : 'none'), 60000, function () { return forecastBody(batchId); });
});
async function forecastBody(batchId) {
  const f = await hm.forecastGrowing({ batchId: batchId });
  const card = hm.card();
  return Object.assign(f, { accuracy: await hm.accuracy(), card: card ? { name: card.name, trained_on: card.trained_on, trained_at: card.trained_at, validation: card.validation, algorithm: card.algorithm, metrics: card.metrics, simulation: card.simulation, n_sim: card.n_sim, n_db: card.n_db } : null });
}

/* ---------------- demo data ---------------- */
/**
 * DEMO treatments and harvest records (idempotent: each part only while it has no demo rows). Called by the seed.
 * Treatments: a fungicide from stock 2 days ago (PHI 7 d -> harvest blocked for 5 more days), a biological control
 * 9 days ago, sticky traps 5 days ago and a contact spray 3 hours ago (REI 12 h still running). Harvests: the
 * completed batches' totals backfilled as one record each, and two partial harvests of up to two growing vegetable /
 * fruit batches past half their minimum cycle (dated before the demo spray). All rows demo=1 with notes starting "DEMO".
 */
async function seedDemo(query) {
  const q = query || db.query;
  const today = db.today(); const out = { treatments: 0, harvests: 0 };
  const at = function (daysAgo, hhmm) { return addDays(today, -daysAgo) + ' ' + hhmm + ':00'; };
  const growing = await q("SELECT b.id, b.batch_no, b.greenhouse_id, b.zone_id, b.start_date, b.area_m2, c.code, c.category, c.cycle_days_min FROM batches b JOIN crops c ON c.id=b.crop_id WHERE b.status IN ('in_progress','on_hold') AND b.start_date <= ? AND b.start_date >= ? ORDER BY b.start_date", [today, addDays(today, -200)]);
  const emp = async function (code) { const e = (await q('SELECT id FROM employees WHERE code=?', [code]))[0]; return e ? e.id : null; };
  const hasT = (await q('SELECT COUNT(*) AS n FROM pest_treatments WHERE demo=1'))[0];
  if (!Number(hasT.n) && growing.length) {
    const op = await emp('E003');
    const fung = (await q("SELECT id, unit, current_stock FROM materials WHERE name LIKE '%Hymexazol%' OR code='MT-0016' ORDER BY id LIMIT 1"))[0];
    const pick = function (i) { return growing[Math.min(i, growing.length - 1)]; };
    const b0 = pick(0), b1 = pick(1), b2 = pick(2);
    const base = function (b) { return { scouting_id: null, greenhouse_id: b.greenhouse_id, zone_id: b.zone_id, batch_id: b.id, material_id: null, product_name: null, active_ingredient: null, dose: null, dose_unit: null, quantity_used: null, water_volume_l: null, area_m2: null, operator_id: op, rei_hours: 0, phi_days: 0, temp_c: null, rh_pct: null, weather: null, notes: null, lot_no: null }; };
    const list = [
      Object.assign(base(b0), { pest_code: b0.code === 'CR-001' || b0.category === 'seedlings' ? 'DAMPING' : 'BOTRYTIS', method: 'chemical', material_id: fung && Number(fung.current_stock) >= 0.1 ? fung.id : null, product_name: fung ? null : 'Hymexazol 30% SL', active_ingredient: 'hymexazol', dose: 0.5, dose_unit: 'g/L', water_volume_l: 200, applied_at: at(2, '08:30'), rei_hours: 24, phi_days: 7, weather: 'overcast, still', notes: 'DEMO: soil drench after damping-off found in scouting' }),
      Object.assign(base(b1), { pest_code: 'WHITEFLY', method: 'biological', product_name: 'Encarsia formosa (parasitoid wasp cards)', dose: 5, dose_unit: 'units/m2', applied_at: at(9, '07:45'), notes: 'DEMO: biological control release' }),
      Object.assign(base(b2), { batch_id: null, pest_code: 'APHID', method: 'mechanical', product_name: 'Yellow sticky traps', dose: 1, dose_unit: 'units/m2', applied_at: at(5, '10:00'), notes: 'DEMO: traps hung over the whole greenhouse' }),
      Object.assign(base(b1), { pest_code: 'POWDERY', method: 'chemical', product_name: 'Potassium bicarbonate 85% SP', active_ingredient: 'potassium bicarbonate', dose: 3, dose_unit: 'g/L', water_volume_l: 150, applied_at: db.formatDate(new Date(Date.now() - 3 * 3600000)).slice(0, 16) + ':00', rei_hours: 12, phi_days: 1, weather: 'sunny, vents closed', notes: 'DEMO: contact spray, re-entry interval running' })
    ];
    for (const d of list) { await createTreatment(q, d, null, true); out.treatments++; }
  }
  const hasH = (await q('SELECT COUNT(*) AS n FROM harvest_records WHERE demo=1'))[0];
  if (!Number(hasH.n)) {
    const picker = await emp('E007');
    const pickers = []; for (const c of ['E007', 'E002', 'E003']) { const id = await emp(c); if (id) pickers.push(id); }
    const done = await q("SELECT b.id, b.harvest_date, b.yield_kg, b.quality_grade, b.dispatch_destination FROM batches b WHERE b.status='completed' AND b.yield_kg > 0 AND b.harvest_date IS NOT NULL AND NOT EXISTS (SELECT 1 FROM harvest_records h WHERE h.batch_id=b.id) ORDER BY b.harvest_date");
    for (const b of done) {
      const no = await nextNoQ(q, 'harvest_records', 'harvest_no', 'HV-' + ym(ymd(b.harvest_date)) + '-');
      // crew hours at a demo picking rate of 30-48 kg per person-hour, crews of up to 8 h each
      const hours = round(Number(b.yield_kg) / (30 + (b.id % 7) * 3), 1); const crew = Math.max(1, Math.ceil(hours / 8));
      await q('INSERT INTO harvest_records (harvest_no, batch_id, harvested_on, quantity_kg, grade, employee_id, crew_size, labour_hours, destination, is_final, notes, demo) VALUES (?,?,?,?,?,?,?,?,?,1,?,1)',
        [no, b.id, ymd(b.harvest_date), Number(b.yield_kg), b.quality_grade, pickers.length ? pickers[b.id % pickers.length] : picker, crew, hours, b.dispatch_destination, 'DEMO: batch total backfilled as one harvest record']);
      out.harvests++;
    }
    // only batches old enough to bear a crop (half the minimum cycle, at least 8 days)
    const veg = growing.filter(function (b) { return (b.category === 'vegetables' || b.category === 'fruits') && daysBetween(b.start_date, today) >= Math.max(8, 0.5 * (Number(b.cycle_days_min) || 0)) && Number(b.area_m2) > 0; }).slice(0, 2);
    for (const b of veg) {
      const parts = [[6, 'A', 0.12], [3, 'B', 0.08]];
      for (const p of parts) {
        const day = addDays(today, -p[0]);
        const no = await nextNoQ(q, 'harvest_records', 'harvest_no', 'HV-' + ym(day) + '-');
        await q('INSERT INTO harvest_records (harvest_no, batch_id, harvested_on, quantity_kg, grade, employee_id, crew_size, labour_hours, destination, is_final, notes, demo) VALUES (?,?,?,?,?,?,?,?,?,0,?,1)',
          [no, b.id, day, round(Number(b.area_m2) * p[2], 0), p[1], picker, 3, 6, 'Cold store 1', 'DEMO: partial harvest']);
        out.harvests++;
      }
      await rollup(q, b.id, false);
    }
  }
  // PRM-008 demo: rejected product against recent harvest records (2-6 % of the kg, typical reasons)
  const hasR = (await q("SELECT COUNT(*) AS n FROM product_rejections WHERE notes LIKE 'DEMO:%'"))[0];
  if (!Number(hasR.n)) {
    const hv = await q('SELECT id, batch_id, harvested_on, quantity_kg FROM harvest_records WHERE harvested_on >= ? AND quantity_kg > 20 ORDER BY harvested_on DESC, id DESC LIMIT 8', [addDays(today, -80)]);
    const plan = [['mechanical_damage', 'discard'], ['size_out_of_spec', 'downgrade'], ['pest_damage', 'compost'], ['cracking', 'downgrade'], ['decay', 'compost'], ['colour_defect', 'rework'], ['disease', 'discard'], ['shape_defect', 'animal_feed']];
    out.rejections = 0;
    for (let i = 0; i < hv.length; i++) {
      const h = hv[i]; const day = ymd(h.harvested_on); const kg = round(Number(h.quantity_kg) * (0.02 + (i % 5) * 0.01), 1);
      const rec = plan[i][1] === 'downgrade' || plan[i][1] === 'rework' ? round(kg * 0.6, 1) : null;
      const no = await nextNoQ(q, 'product_rejections', 'rejection_no', 'RJ-' + ym(day) + '-');
      await q('INSERT INTO product_rejections (rejection_no, batch_id, harvest_id, rejected_on, quantity_kg, reason_code, disposition, recovered_kg, notes) VALUES (?,?,?,?,?,?,?,?,?)',
        [no, h.batch_id, h.id, day, kg, plan[i][0], plan[i][1], rec, 'DEMO: grading line reject']);
      out.rejections++;
    }
  }
  return out;
}

module.exports = { router: r, phiCheck: phiCheck, requirePhi: requirePhi, completeYield: completeYield, rollup: rollup, seedDemo: seedDemo, createTreatment: createTreatment };
