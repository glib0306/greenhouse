'use strict';
/**
 * Fertilizer recipes and fertigation control (EC/pH).
 *
 * Recipes (MES): targets, limits, A:B ratio, concentration factor, acid and the items of stock tanks A / B / acid with
 * their inventory materials; recipe cost per m3; link of irrigation plans to a recipe.
 * Fertigation (CPS): live supply / drain EC and pH, setpoints, dosing rates and history from the dosing controller
 * (cps/fertigation.js, loaded here so it registers with the engine), logged runs, manual runs with a recipe, and the
 * root-zone response model (ONNX, synthetic training data) with its card.
 */
const { Router, bad, notFound, conflict } = require('../lib/http');
const { requirePerm, audit } = require('../lib/auth');
const { coerce } = require('../lib/resource');
const db = require('../db');
const engine = require('../cps/engine');
const ctl = require('../cps/fertigation'); // registers the dosing loop with the CPS engine
const fertModel = require('../lib/fertModel');

const r = new Router();
const TANKS = ['A', 'B', 'acid'];

const RECIPE_FIELDS = {
  code: { type: 'string', required: true, max: 40 }, name: { type: 'string', required: true, max: 120 }, name_zh: { type: 'string', max: 120 },
  crop_id: { type: 'int' }, stage: { type: 'string', max: 60 },
  target_ec: { type: 'number', required: true, min: 0.2, max: 8 }, target_ph: { type: 'number', required: true, min: 3.5, max: 8.5 },
  ec_tol: { type: 'number', min: 0.05, max: 2 }, ph_tol: { type: 'number', min: 0.05, max: 2 }, drain_ec_margin: { type: 'number', min: 0, max: 4 },
  ec_min: { type: 'number', min: 0.1, max: 8 }, ec_max: { type: 'number', min: 0.2, max: 9 },
  ab_ratio: { type: 'number', min: 0.1, max: 10 }, conc_factor: { type: 'int', min: 1 }, acid_type: { type: 'string', max: 60 }, acid_meq_per_ml: { type: 'number', min: 0.01, max: 20 },
  status: { type: 'enum', values: ['active', 'inactive'] }, notes: { type: 'string', max: 500 }
};

function pickRecipe(b, isCreate) {
  const out = {};
  Object.keys(RECIPE_FIELDS).forEach(function (k) {
    if (b[k] === undefined) { if (isCreate && RECIPE_FIELDS[k].required) throw bad(k + ' is required', { field: k }); return; }
    out[k] = coerce(k, RECIPE_FIELDS[k], b[k]);
  });
  if (out.conc_factor !== undefined && out.conc_factor !== null && out.conc_factor > 500) throw bad('conc_factor must be <= 500', { field: 'conc_factor' });
  return out;
}
function checkLimits(x) {
  const lo = x.ec_min, hi = x.ec_max, t = Number(x.target_ec);
  if (lo !== null && lo !== undefined && hi !== null && hi !== undefined && Number(lo) >= Number(hi)) throw bad('ec_min must be below ec_max', { field: 'ec_min' });
  if (lo !== null && lo !== undefined && Number(lo) > t) throw bad('ec_min must not exceed the target EC', { field: 'ec_min' });
  if (hi !== null && hi !== undefined && Number(hi) < t) throw bad('ec_max must not be below the target EC', { field: 'ec_max' });
}
function pickItems(items) {
  if (!Array.isArray(items)) throw bad('items must be a list');
  if (items.length > 40) throw bad('At most 40 items');
  return items.map(function (it, i) {
    const tank = coerce('items[' + i + '].tank', { type: 'enum', required: true, values: TANKS }, it.tank);
    return { tank: tank, material_id: coerce('items[' + i + '].material_id', { type: 'int', required: true }, it.material_id), amount_per_l: coerce('items[' + i + '].amount_per_l', { type: 'number', required: true, min: 0.001, max: 2000 }, it.amount_per_l), sort: i };
  });
}
async function saveItems(c, recipeId, items) {
  const ids = items.map(function (i) { return i.material_id; });
  if (ids.length) {
    const found = await c.query('SELECT id FROM materials WHERE id IN (' + ids.map(function () { return '?'; }).join(',') + ')', ids);
    if (found.length !== new Set(ids).size) throw bad('Unknown material in items');
  }
  await c.query('DELETE FROM fert_recipe_items WHERE recipe_id=?', [recipeId]);
  for (const it of items) await c.query('INSERT INTO fert_recipe_items (recipe_id, tank, material_id, amount_per_l, sort) VALUES (?,?,?,?,?)', [recipeId, it.tank, it.material_id, it.amount_per_l, it.sort]);
}

// ---------------- Recipes ----------------
r.get('/fertigation/meta', requirePerm('irrigation:read'), async function () {
  const [crops, stages, materials] = await Promise.all([
    db.query("SELECT id, code, name_en, name_zh FROM crops WHERE status='active' OR status IS NULL ORDER BY code"),
    db.query('SELECT id, crop_id, seq, name, name_zh FROM growth_stages ORDER BY crop_id, seq'),
    db.query("SELECT m.id, m.code, m.name, m.name_zh, m.unit, m.current_stock, m.unit_cost, mc.code AS category FROM materials m JOIN material_categories mc ON mc.id=m.category_id WHERE m.status='active' ORDER BY mc.code='FERT' DESC, mc.code='CHEM' DESC, m.code")
  ]);
  return { crops: crops, stages: stages, materials: materials, tanks: TANKS, settings: ctl.state.settings };
});

r.get('/fertigation/recipes', requirePerm('irrigation:read'), async function (req) {
  const where = []; const p = [];
  if (req.query.status && req.query.status !== 'all') { where.push('fr.status=?'); p.push(req.query.status); }
  if (req.query.crop_id) { where.push('fr.crop_id=?'); p.push(req.query.crop_id); }
  const rows = await db.query('SELECT fr.*, c.name_en AS crop_name, c.name_zh AS crop_name_zh, (SELECT COUNT(*) FROM irrigation_plans ip WHERE ip.recipe_id=fr.id) AS plans, (SELECT COUNT(*) FROM fert_runs fu WHERE fu.recipe_id=fr.id) AS runs FROM fert_recipes fr LEFT JOIN crops c ON c.id=fr.crop_id' + (where.length ? ' WHERE ' + where.join(' AND ') : '') + ' ORDER BY fr.status, fr.code', p);
  for (const x of rows) { const full = await ctl.loadRecipe(x.id); x.items = full.items; x.summary = ctl.recipeSummary(full); }
  return { rows: rows };
});

r.get('/fertigation/recipes/:id', requirePerm('irrigation:read'), async function (req) {
  const x = await ctl.loadRecipe(req.params.id);
  if (!x) throw notFound('Recipe not found');
  x.summary = ctl.recipeSummary(x);
  x.plans = await db.query('SELECT p.id, p.greenhouse_id, g.code AS greenhouse_code, z.code AS zone_code, p.start_time, p.duration_min, p.flow_l_per_min, p.enabled FROM irrigation_plans p JOIN greenhouses g ON g.id=p.greenhouse_id JOIN zones z ON z.id=p.zone_id WHERE p.recipe_id=? ORDER BY g.code, p.start_time', [x.id]);
  x.runs = await db.query('SELECT fu.*, g.code AS greenhouse_code FROM fert_runs fu JOIN greenhouses g ON g.id=fu.greenhouse_id WHERE fu.recipe_id=? ORDER BY fu.started_at DESC LIMIT 20', [x.id]);
  return x;
});

r.post('/fertigation/recipes', requirePerm('irrigation:write'), async function (req) {
  const b = req.body || {};
  const x = pickRecipe(b, true); checkLimits(x);
  const items = pickItems(b.items || []);
  if (await db.one('SELECT id FROM fert_recipes WHERE code=?', [x.code])) throw conflict('Recipe code already exists');
  const id = await db.transaction(async function (c) {
    const cols = Object.keys(x).concat(['created_by']); const vals = cols.map(function (k) { return k === 'created_by' ? req.user.id : x[k]; });
    const ins = await c.query('INSERT INTO fert_recipes (' + cols.join(',') + ') VALUES (' + cols.map(function () { return '?'; }).join(',') + ')', vals);
    await saveItems(c, ins.insertId, items);
    return ins.insertId;
  });
  await audit(req, 'create', 'fert_recipes', id, { code: x.code, items: items.length });
  return { id: id };
});

r.put('/fertigation/recipes/:id', requirePerm('irrigation:write'), async function (req) {
  const b = req.body || {};
  const cur = await db.one('SELECT * FROM fert_recipes WHERE id=?', [req.params.id]);
  if (!cur) throw notFound('Recipe not found');
  const x = pickRecipe(b, false); checkLimits(Object.assign({}, cur, x));
  if (x.code && x.code !== cur.code && await db.one('SELECT id FROM fert_recipes WHERE code=? AND id<>?', [x.code, cur.id])) throw conflict('Recipe code already exists');
  const items = b.items !== undefined ? pickItems(b.items) : null;
  await db.transaction(async function (c) {
    const keys = Object.keys(x);
    if (keys.length) await c.query('UPDATE fert_recipes SET ' + keys.map(function (k) { return k + '=?'; }).join(', ') + ' WHERE id=?', keys.map(function (k) { return x[k]; }).concat([cur.id]));
    if (items) await saveItems(c, cur.id, items);
  });
  await audit(req, 'update', 'fert_recipes', cur.id, { fields: Object.keys(x), items: items ? items.length : undefined });
  return { ok: true };
});

r.del('/fertigation/recipes/:id', requirePerm('irrigation:write'), async function (req) {
  const cur = await db.one('SELECT id, code FROM fert_recipes WHERE id=?', [req.params.id]);
  if (!cur) throw notFound('Recipe not found');
  const used = await db.one('SELECT COUNT(*) AS n FROM irrigation_plans WHERE recipe_id=?', [cur.id]);
  if (Number(used.n)) throw conflict('Recipe is linked to ' + used.n + ' irrigation plan(s) - unlink them or set the recipe inactive');
  const running = await db.one("SELECT id FROM irrigation_runs WHERE recipe_id=? AND status='running'", [cur.id]);
  if (running) throw conflict('Recipe is dosing run #' + running.id);
  await db.query('DELETE FROM fert_recipes WHERE id=?', [cur.id]);
  await audit(req, 'delete', 'fert_recipes', cur.id, { code: cur.code });
  return { ok: true };
});

/** Link an irrigation plan to a recipe (null: plain nutrient A/B volumes of the plan). */
r.put('/fertigation/plans/:id/recipe', requirePerm('irrigation:write'), async function (req) {
  const plan = await db.one('SELECT id, recipe_id FROM irrigation_plans WHERE id=?', [req.params.id]);
  if (!plan) throw notFound('Plan not found');
  const rid = coerce('recipe_id', { type: 'int' }, (req.body || {}).recipe_id);
  if (rid !== null) { const rc = await db.one('SELECT id, status FROM fert_recipes WHERE id=?', [rid]); if (!rc) throw bad('Unknown recipe'); if (rc.status !== 'active') throw bad('Recipe is inactive'); }
  await db.query('UPDATE irrigation_plans SET recipe_id=? WHERE id=?', [rid, plan.id]);
  await audit(req, 'link_recipe', 'irrigation_plans', plan.id, { from: plan.recipe_id, to: rid });
  return { ok: true };
});

// ---------------- Fertigation control ----------------
/** Live EC/pH, setpoints, dosing, controller state, 24 h sensor history, recent runs, open alarms, model card. */
r.get('/fertigation/live/:ghId', requirePerm('irrigation:read'), async function (req) {
  const gid = Number(req.params.ghId);
  if (!Number.isInteger(gid) || gid <= 0) throw notFound('Greenhouse not found');
  const gh = await db.one('SELECT id, code, name, name_zh, irrigation_mode FROM greenhouses WHERE id=?', [gid]);
  if (!gh) throw notFound('Greenhouse not found');
  const hours = Math.min(72, Math.max(1, Number(req.query.hours) || 24));
  const [hist, runs, alarms, devices, plans] = await Promise.all([
    db.query("SELECT DATE_FORMAT(recorded_at, '%Y-%m-%d %H:%i') AS t, metric, ROUND(AVG(value),3) AS v, MIN(source) AS source FROM sensor_readings WHERE greenhouse_id=? AND metric IN ('supply_ec','supply_ph','drain_ec','drain_ph') AND quality='good' AND recorded_at >= DATE_SUB(NOW(), INTERVAL ? HOUR) GROUP BY t, metric ORDER BY t", [gid, hours]),
    db.query('SELECT fu.*, fr.code AS recipe_code, r.zone_id, z.code AS zone_code, r.status AS run_status, r.abort_reason FROM fert_runs fu LEFT JOIN fert_recipes fr ON fr.id=fu.recipe_id JOIN irrigation_runs r ON r.id=fu.run_id JOIN zones z ON z.id=r.zone_id WHERE fu.greenhouse_id=? ORDER BY fu.started_at DESC LIMIT 20', [gid]),
    db.query("SELECT id, alarm_key, level, message_en, message_zh, value, status, raised_at FROM alarms WHERE greenhouse_id=? AND alarm_key LIKE 'fert:%' AND status IN ('active','acknowledged') ORDER BY raised_at DESC", [gid]),
    db.query("SELECT id, code, name, subtype, status, state, protocol FROM devices WHERE greenhouse_id=? AND subtype IN ('ec_supply','ph_supply','ec_drain','ph_drain','dosing_pump_a','dosing_pump_b','acid_pump','fertigation_pump') ORDER BY FIELD(subtype,'ec_supply','ph_supply','ec_drain','ph_drain','dosing_pump_a','dosing_pump_b','acid_pump','fertigation_pump')", [gid]),
    db.query('SELECT p.id, z.code AS zone_code, p.start_time, p.duration_min, p.recipe_id, fr.code AS recipe_code FROM irrigation_plans p JOIN zones z ON z.id=p.zone_id LEFT JOIN fert_recipes fr ON fr.id=p.recipe_id WHERE p.greenhouse_id=? ORDER BY p.start_time', [gid])
  ]);
  const m = await fertModel.active();
  const lv = ctl.live(gid);
  // No run in progress: preview the setpoint the controller would choose now for the next linked plan (same function, current root zone)
  let preview = null;
  if (!lv.loop) {
    const now = db.now().slice(11, 19);
    const linked = plans.filter(function (p) { return p.recipe_id; });
    const next = linked.filter(function (p) { return String(p.start_time) > now; })[0] || linked[0];
    if (next) {
      try {
        const recipe = await ctl.loadRecipe(next.recipe_id);
        const pl = await db.one('SELECT flow_l_per_min FROM irrigation_plans WHERE id=?', [next.id]);
        if (recipe) preview = { plan_id: next.id, zone_code: next.zone_code, start_time: next.start_time, recipe_code: next.recipe_code, plan: await ctl.planSetpoint(gid, recipe, { flow_l_per_min: pl ? pl.flow_l_per_min : 20, planned_duration_min: next.duration_min }) };
      } catch (e) { preview = { error: e.message }; }
    }
  }
  return Object.assign({ greenhouse: gh, readings: hist, runs: runs, alarms: alarms, devices: devices, plans: plans, preview: preview, model: m ? { id: m.id, loaded: !!m.sess, error: m.error, row: m.row } : null }, lv);
});

r.get('/fertigation/runs', requirePerm('irrigation:read'), async function (req) {
  const p = []; let w = '';
  if (req.query.greenhouse_id) { w = ' WHERE fu.greenhouse_id=?'; p.push(Number(req.query.greenhouse_id)); }
  return { rows: await db.query('SELECT fu.*, fr.code AS recipe_code, g.code AS greenhouse_code, z.code AS zone_code FROM fert_runs fu LEFT JOIN fert_recipes fr ON fr.id=fu.recipe_id JOIN greenhouses g ON g.id=fu.greenhouse_id JOIN irrigation_runs r ON r.id=fu.run_id JOIN zones z ON z.id=r.zone_id' + w + ' ORDER BY fu.started_at DESC LIMIT 200', p) };
});

/** Manual irrigation run dosed with a recipe (the plain manual run is POST /irrigation/runs). */
r.post('/fertigation/runs', requirePerm('control:operate'), async function (req) {
  const b = req.body || {};
  const zoneId = coerce('zone_id', { type: 'int', required: true }, b.zone_id);
  const dur = coerce('duration_min', { type: 'int', required: true, min: 1 }, b.duration_min);
  const rid = coerce('recipe_id', { type: 'int', required: true }, b.recipe_id);
  if (dur > 120) throw bad('Manual runs are limited to 120 minutes');
  const rc = await db.one('SELECT id, status FROM fert_recipes WHERE id=?', [rid]);
  if (!rc) throw bad('Unknown recipe'); if (rc.status !== 'active') throw bad('Recipe is inactive');
  const zone = await db.one('SELECT z.* FROM zones z WHERE z.id=?', [zoneId]);
  if (!zone) throw notFound('Zone not found');
  const busy = await db.one("SELECT id FROM irrigation_runs WHERE zone_id=? AND status='running'", [zoneId]);
  if (busy) throw bad('Zone is already irrigating (run #' + busy.id + ')');
  const ghBusy = await db.one("SELECT r.id FROM irrigation_runs r LEFT JOIN irrigation_plans p ON p.id=r.plan_id WHERE r.greenhouse_id=? AND r.status='running' AND (r.recipe_id IS NOT NULL OR p.recipe_id IS NOT NULL)", [zone.greenhouse_id]);
  if (ghBusy) throw bad('The dosing unit of this greenhouse is busy with run #' + ghBusy.id);
  const ins = await db.query("INSERT INTO irrigation_runs (greenhouse_id, zone_id, run_date, trigger_type, planned_duration_min, started_at, status, source, recipe_id, decision) VALUES (?,?,?,?,?,?,'running','simulated',?,?)", [zone.greenhouse_id, zoneId, require('../lib/siteClock').today(zone.greenhouse_id), 'manual', dur, db.now(), rid, 'manual fertigation run']);
  const run = { id: ins.insertId, greenhouse_id: zone.greenhouse_id, zone_id: zoneId, planned_duration_min: dur, nutrient_a_l: 0, nutrient_b_l: 0 };
  try { await engine.startRun(run); }
  catch (e) { await engine.stopRun(run, 'aborted', e.message); const err = bad(e.message); err.status = e.status || 409; throw err; }
  await audit(req, 'start_fertigation', 'zones', zoneId, { duration_min: dur, recipe_id: rid, run_id: ins.insertId });
  return { id: ins.insertId };
});

/** Operator override after a dosing safe stop (cps/fertigation.js resume(): reason, cause cleared, limited per run). */
r.post('/fertigation/live/:ghId/resume', requirePerm('control:operate'), async function (req) {
  const gid = Number(req.params.ghId);
  if (!Number.isInteger(gid) || gid <= 0) throw notFound('Greenhouse not found');
  const reason = String((req.body && req.body.reason) || '').trim();
  if (reason.length < 5) throw bad('A reason of at least 5 characters is required to resume dosing', { field: 'reason' });
  let res;
  try { res = await ctl.resume(gid, req.user.username || String(req.user.id), reason); }
  catch (e) { if (e.status === 409) throw conflict(e.message); throw e; }
  await audit(req, 'resume_dosing', 'fert_runs', res.run_id, { reason: reason, stop: res.stop, resumes: res.resumes });
  return res;
});

// ---------------- Root-zone model ----------------
r.get('/fertigation/model', requirePerm('irrigation:read'), async function () {
  const m = await fertModel.active();
  const versions = await db.query("SELECT id, version, algorithm, status, trigger_type, reason, n_train, n_test, demo_data, trained_at, activated_at FROM ml_models WHERE kind='fertigation' ORDER BY version DESC");
  return { active: m ? { id: m.id, loaded: !!m.sess, error: m.error, row: m.row } : null, versions: versions, features: fertModel.FEATURES };
});
/** What-if: drain EC / pH predicted for given inputs (model output, synthetic training data). */
r.post('/fertigation/model/predict', requirePerm('irrigation:read'), async function (req) {
  const b = req.body || {};
  const row = fertModel.FEATURES.map(function (k) { return coerce(k, { type: 'number', required: true }, b[k]); });
  const m = await fertModel.active();
  if (!m || !m.sess) throw conflict('No fertigation model can be run: ' + ((m && m.error) || 'none active'));
  const c = fertModel.clampToRanges(row, m.row.model.input_ranges);
  const y = await fertModel.predict([row]);
  return { drain_ec: Math.round(y[0][0] * 100) / 100, drain_ph: Math.round(y[0][1] * 100) / 100, outside_training_range: c.outside, model_version: m.row.version, synthetic: true };
});
r.post('/fertigation/model/retrain', requirePerm('irrigation:write'), async function (req) {
  const res = await fertModel.retrain({ userId: req.user.id, force: !!(req.body && req.body.force) });
  await audit(req, 'train', 'ml_models', res.id, { kind: 'fertigation', version: res.version, status: res.status });
  return res;
});

// ---------------- Demo data ----------------
/**
 * Idempotent demo: fertilizer materials (with a labelled opening stock), three DEMO recipes (tomato fruiting, cucumber
 * vegetative, lettuce) and links of the irrigation plans whose zone grows that crop. query: (sql, params) -> rows.
 */
async function seedDemo(query) {
  const one = async function (sql, p) { const x = await query(sql, p); return x[0] || null; };
  const cat = await one("SELECT id FROM material_categories WHERE code='FERT'");
  if (!cat) return { skipped: 'no FERT material category' };
  const MATS = [
    ['FERT-CN', 'Calcium Nitrate', '硝酸钙', 'kg', 4.2, 400], ['FERT-KN', 'Potassium Nitrate', '硝酸钾', 'kg', 7.5, 300], ['FERT-MKP', 'Monopotassium Phosphate', '磷酸二氢钾', 'kg', 11, 200],
    ['FERT-MGS', 'Magnesium Sulfate', '硫酸镁', 'kg', 2.8, 300], ['FERT-MIC', 'Micronutrient Chelate Mix', '螯合微量元素', 'kg', 45, 40], ['FERT-HNO3', 'Nitric Acid 38%', '硝酸 38%', 'L', 6.5, 200]
  ];
  const mid = {};
  for (const m of MATS) {
    let row = await one('SELECT id FROM materials WHERE code=?', [m[0]]);
    if (!row) {
      const ins = await query("INSERT INTO materials (code, name, name_zh, category_id, unit, current_stock, min_stock, unit_cost, storage_location, status) VALUES (?,?,?,?,?,?,?,?,'Fertilizer store','active')", [m[0], m[1], m[2], cat.id, m[3], m[5], Math.round(m[5] / 10), m[4]]);
      await query("INSERT INTO material_transactions (material_id, txn_type, quantity, unit_cost, notes) VALUES (?, 'receipt', ?, ?, 'DEMO opening stock (fertigation demo data)')", [ins.insertId, m[5], m[4]]);
      row = { id: ins.insertId };
    }
    mid[m[0]] = row.id;
  }
  const crop = async function (code) { const c = await one('SELECT id FROM crops WHERE code=?', [code]); return c ? c.id : null; };
  const RECIPES = [
    { code: 'DEMO-TOM-FRUIT', name: 'DEMO Tomato fruiting (substrate)', name_zh: '演示 番茄结果期（基质）', crop: 'CR-002', stage: 'Fruiting', ec: 3.0, ph: 5.8, margin: 0.8, lo: 2.2, hi: 3.8,
      items: [['A', 'FERT-CN', 90], ['A', 'FERT-KN', 30], ['A', 'FERT-MIC', 3], ['B', 'FERT-KN', 30], ['B', 'FERT-MKP', 20], ['B', 'FERT-MGS', 50], ['acid', 'FERT-HNO3', 200]] },
    { code: 'DEMO-CUC-VEG', name: 'DEMO Cucumber vegetative (substrate)', name_zh: '演示 黄瓜营养生长期（基质）', crop: 'CR-003', stage: 'Vegetative', ec: 2.5, ph: 5.8, margin: 0.6, lo: 1.8, hi: 3.2,
      items: [['A', 'FERT-CN', 80], ['A', 'FERT-KN', 20], ['A', 'FERT-MIC', 3], ['B', 'FERT-KN', 30], ['B', 'FERT-MKP', 15], ['B', 'FERT-MGS', 40], ['acid', 'FERT-HNO3', 200]] },
    { code: 'DEMO-LET', name: 'DEMO Lettuce (all stages)', name_zh: '演示 生菜（全生育期）', crop: 'CR-004', stage: null, ec: 1.6, ph: 6.0, margin: 0.4, lo: 1.0, hi: 2.2,
      items: [['A', 'FERT-CN', 60], ['A', 'FERT-KN', 20], ['A', 'FERT-MIC', 2], ['B', 'FERT-KN', 20], ['B', 'FERT-MKP', 15], ['B', 'FERT-MGS', 30], ['acid', 'FERT-HNO3', 200]] }
  ];
  const out = { recipes: 0, linked: 0 };
  for (const x of RECIPES) {
    let row = await one('SELECT id FROM fert_recipes WHERE code=?', [x.code]);
    if (!row) {
      const ins = await query("INSERT INTO fert_recipes (code, name, name_zh, crop_id, stage, target_ec, target_ph, ec_tol, ph_tol, drain_ec_margin, ec_min, ec_max, ab_ratio, conc_factor, acid_type, acid_meq_per_ml, status, demo, notes) VALUES (?,?,?,?,?,?,?,0.3,0.3,?,?,?,1,100,'Nitric acid 38% diluted to 20% (1.5 meq/mL)',1.5,'active',1,'DEMO recipe - typical textbook composition per litre of 100x stock, not an agronomic recommendation')",
        [x.code, x.name, x.name_zh, await crop(x.crop), x.stage, x.ec, x.ph, x.margin, x.lo, x.hi]);
      let i = 0;
      for (const it of x.items) await query('INSERT INTO fert_recipe_items (recipe_id, tank, material_id, amount_per_l, sort) VALUES (?,?,?,?,?)', [ins.insertId, it[0], mid[it[1]], it[2], i++]);
      row = { id: ins.insertId }; out.recipes++;
    }
    // Link plans whose zone grows the crop (in-progress batch) and that have no recipe yet
    const cid = await crop(x.crop);
    if (cid) {
      const u = await query("UPDATE irrigation_plans p SET p.recipe_id=? WHERE p.recipe_id IS NULL AND EXISTS (SELECT 1 FROM batches b WHERE b.zone_id=p.zone_id AND b.crop_id=? AND b.status='in_progress')", [row.id, cid]);
      out.linked += u.affectedRows || 0;
    }
  }
  return out;
}

module.exports = { router: r, seedDemo: seedDemo };
