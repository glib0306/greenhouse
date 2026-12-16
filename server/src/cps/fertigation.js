'use strict';
/**
 * Fertigation control (EC / pH), supervisory layer - runs inside the CPS engine tick (engine.hooks).
 *
 * Sensors per greenhouse: supply (injection line) EC and pH, drain EC and pH. Actuators: dosing pumps for stock A,
 * stock B and acid (0-100 % of their maximum rate, simModel DOSING). While an irrigation run with a fertilizer recipe
 * is running (recipe of the plan, or chosen for a manual run):
 *
 *  1. At the start of the run (model-predictive setpoint): the root-zone response model (lib/fertModel.js, ONNX MLP,
 *     trained on a synthetic root-zone simulation) predicts the drain EC after the run for candidate supply EC values
 *     within the recipe's limits (ec_min..ec_max, default target +/- 0.8); the setpoint is the candidate whose predicted
 *     drain EC is closest to target EC + allowed drain margin. Without a model (or with missing inputs) the setpoint
 *     is the recipe target EC (plain PI feedback). The pH setpoint is the recipe target pH.
 *  2. Every tick: feedforward + PI. EC: grams of fertilizer per litre of water = (setpoint - raw water EC) / 1.45
 *     plus a PI trim on the measured supply EC; split between stock A and B by the recipe's A:B volume ratio and the
 *     stock concentrations (grams per litre in each tank). pH: acid meq/L from the raw water alkalinity (carbonate
 *     buffer, minus the fertilizer's own acidity fert.fert_acidity meq per g - from a titration) plus a PI trim on the measured supply pH. Levels are clamped to 0..100 %, slew-limited, anti-windup.
 *  3. Protections (safe stop -> all dosing to 0 and a major alarm), limits configurable (fert.* settings):
 *     - no valid supply EC/pH reading (sensor fault / communication loss);
 *     - supply EC above the recipe's ec_max + fert.ec_cutoff_margin (over-dosing of stock A/B);
 *     - supply pH below the recipe target - fert.ph_low_margin for fert.ph_low_delay_s (over-dosing of acid);
 *     - stock dosed in this run above fert.max_stock_l_run (A+B) or fert.max_acid_l_run, or stock per m3 of water
 *       above fert.max_dose_factor x the recipe's nominal amount (after 200 L of water);
 *     - dosing for longer than fert.max_dosing_min in one run.
 *     A safe stop holds for the rest of the run unless an operator resumes it (resume(): reason required, the cause
 *     must have cleared, at most fert.max_resumes per run, volume and time limits cannot be resumed; audited).
 *     No water flow -> dosing paused (the engine aborts the run after 60 s without flow). Supply EC or pH outside the
 *     recipe tolerance for longer than fert.alarm_delay_s (after fert.settle_s) -> major alarm, cleared when back in
 *     tolerance.
 *  The model-predictive setpoint (step 1) acts on the dosing pumps, so it is off until an administrator switches it
 *  on (fert.mpc = 'true'; SRS 3.13: autonomous actuation needs explicit authorization). The change is kept in the
 *  settings history with who made it.
 *  4. At the end of the run: stock volumes dosed (from the pump levels actually applied), fertilizer consumption per
 *     recipe item booked to inventory (material_transactions 'consumption', labelled simulated), cost, drain values,
 *     and the run logged in fert_runs (also the data for retraining the model).
 *
 * Nothing here is a certified safety function: the dosing unit's own controller must interlock the dosing pumps to
 * water flow and limit EC/pH locally (see docs/).
 */
const db = require('../db');
const engine = require('./engine');
const sim = require('./simModel');
const fertModel = require('../lib/fertModel');

const SETTING_DEFAULTS = { section_area_m2: 250, raw_water_ec: 0.35, raw_water_alk: 2.5, fert_acidity: 0.4, alarm_delay_s: 120, settle_s: 60, mpc: 'false',
  ec_cutoff_margin: 1.5, ph_low_margin: 1.0, ph_low_delay_s: 20, max_stock_l_run: 60, max_acid_l_run: 5, max_dose_factor: 2.5, max_dosing_min: 150, max_resumes: 2 };
/** Valid range of each numeric setting (also used by the settings API). */
const SETTING_RANGES = { section_area_m2: [1, 100000], raw_water_ec: [0, 3], raw_water_alk: [0, 15], fert_acidity: [0, 5], alarm_delay_s: [10, 3600], settle_s: [0, 1800],
  ec_cutoff_margin: [0.2, 3], ph_low_margin: [0.3, 2.5], ph_low_delay_s: [0, 300], max_stock_l_run: [1, 2000], max_acid_l_run: [0.1, 500], max_dose_factor: [1.2, 10], max_dosing_min: [5, 600], max_resumes: [0, 5] };
const RESUMABLE = ['sensor', 'ec_high', 'ph_low'];
const DEVICE_DEFS = [
  { sub: 'ec_supply', type: 'sensor', code: 'ECS', en: 'Supply EC Sensor' },
  { sub: 'ph_supply', type: 'sensor', code: 'PHS', en: 'Supply pH Sensor' },
  { sub: 'ec_drain', type: 'sensor', code: 'ECD', en: 'Drain EC Sensor' },
  { sub: 'ph_drain', type: 'sensor', code: 'PHD', en: 'Drain pH Sensor' },
  { sub: 'dosing_pump_a', type: 'pump', code: 'DPA', en: 'Dosing Pump Stock A' },
  { sub: 'dosing_pump_b', type: 'pump', code: 'DPB', en: 'Dosing Pump Stock B' },
  { sub: 'acid_pump', type: 'pump', code: 'ACP', en: 'Acid Dosing Pump' }
];
const HIST_EVERY_MS = 10000;
const HIST_MAX = 720; // 2 h at 10 s
const CMD_MIN_MS = 4000;
// PI gains: EC in g/L of fertilizer per mS/cm (and per mS/cm*s), pH in meq/L of acid per pH unit (and per pH*s)
const KP_EC = 0.3, KI_EC = 0.02, KP_PH = 0.6, KI_PH = 0.04;
const LAG_MS = 30000; // mixing + sensor lag before the feedback acts

const S = { inited: false, settings: Object.assign({}, SETTING_DEFAULTS), settingsAt: 0, gh: {}, light: {}, hist: {}, lastHist: {}, lastRun: {} };

function r2(v, d) { const k = Math.pow(10, d === undefined ? 2 : d); return v === null || v === undefined || !isFinite(v) ? null : Math.round(v * k) / k; }
function clamp(x, a, b) { return Math.max(a, Math.min(b, x)); }
function num(v, d) { const n = Number(v); return v === null || v === undefined || v === '' || !isFinite(n) ? d : n; }

/* ---------------- set-up (idempotent) ---------------- */
/**
 * Register the EC/pH sensors and dosing pumps of each greenhouse whose irrigation equipment is simulated (field
 * installations register their own hardware). Codes DEV-<ECS|PHS|ECD|PHD|DPA|DPB|ACP>-1-<greenhouse id>.
 */
async function ensureDevices() {
  const ghs = await db.query("SELECT g.id, g.code, (SELECT z.id FROM zones z WHERE z.greenhouse_id=g.id AND z.zone_type='irrigation' ORDER BY z.id LIMIT 1) AS irr_zone FROM greenhouses g WHERE EXISTS (SELECT 1 FROM devices d WHERE d.greenhouse_id=g.id AND d.subtype='irrigation_pump' AND d.protocol='simulated')");
  let added = 0;
  for (const g of ghs) {
    for (const d of DEVICE_DEFS) {
      const code = 'DEV-' + d.code + '-1-' + String(g.id).padStart(2, '0');
      const has = await db.one('SELECT id FROM devices WHERE code=? OR (greenhouse_id=? AND subtype=?) LIMIT 1', [code, g.id, d.sub]);
      if (has) continue;
      await db.query("INSERT INTO devices (code, name, device_type, subtype, greenhouse_id, zone_id, manufacturer, protocol, status, state, is_critical, install_date) VALUES (?,?,?,?,?,?,'Generic','simulated','online',?,?,CURDATE())",
        [code, d.en, d.type, d.sub, g.id, g.irr_zone || null, d.type === 'pump' ? '0' : null, d.sub === 'ec_supply' || d.sub === 'ph_supply' ? 1 : 0]);
      added++;
    }
  }
  return added;
}

async function init() {
  S.inited = true;
  try { const n = await ensureDevices(); if (n) console.log('[fertigation] registered ' + n + ' simulated EC/pH sensors and dosing pumps'); } catch (e) { console.error('[fertigation] devices:', e.message); }
  try { const r = await fertModel.installStarter(); if (r && r.version) console.log('[fertigation] starter root-zone model registered (synthetic, val MAE drain EC ' + (r.metrics && r.metrics.drain_ec ? r.metrics.drain_ec.mae : '?') + ')'); } catch (e) { console.error('[fertigation] model:', e.message); }
}

async function loadSettings() { // also called by the settings API after a fert.* change
  const rows = await db.query("SELECT skey, svalue FROM settings WHERE skey LIKE 'fert.%'");
  const o = Object.assign({}, SETTING_DEFAULTS);
  rows.forEach(function (r) { const k = r.skey.slice(5); if (k in SETTING_DEFAULTS) o[k] = typeof SETTING_DEFAULTS[k] === 'number' ? num(r.svalue, SETTING_DEFAULTS[k]) : String(r.svalue); });
  Object.keys(SETTING_RANGES).forEach(function (k) { o[k] = clamp(o[k], SETTING_RANGES[k][0], SETTING_RANGES[k][1]); });
  S.settings = o; S.settingsAt = Date.now();
}

/* ---------------- recipes ---------------- */
/** Material quantity per gram (solid) or millilitre (liquid) of recipe amount, from the material's unit. */
function unitFactor(unit) {
  const u = String(unit || '').toLowerCase();
  if (u === 'g' || u === 'ml') return 1;
  if (u === 'kg' || u === 'l') return 0.001;
  if (u === 't') return 0.000001;
  return 0.001;
}
async function loadRecipe(id) {
  const r = await db.one('SELECT * FROM fert_recipes WHERE id=?', [id]);
  if (!r) return null;
  r.items = await db.query('SELECT i.*, m.code AS material_code, m.name AS material_name, m.name_zh AS material_name_zh, m.unit, m.unit_cost, m.current_stock FROM fert_recipe_items i JOIN materials m ON m.id=i.material_id WHERE i.recipe_id=? ORDER BY i.tank, i.sort, i.id', [id]);
  return r;
}
/** Stock concentrations (g/L of tank A and B), nominal dilution, EC at nominal dilution, cost per m3 at target EC. */
function recipeSummary(r, settings) {
  settings = settings || S.settings;
  const sum = function (tank) { return r.items.filter(function (i) { return i.tank === tank; }).reduce(function (s, i) { return s + Number(i.amount_per_l); }, 0); };
  const aG = sum('A'), bG = sum('B');
  const cf = Math.max(1, num(r.conc_factor, 100)); const ab = Math.max(0.05, num(r.ab_ratio, 1));
  const aM3 = 1000 / cf, bM3 = 1000 / cf / ab; // stock L per m3 of water at the nominal dilution
  const rawEc = num(settings.raw_water_ec, 0.35);
  const nominalEc = rawEc + sim.EC_PER_GPL * (aG * aM3 + bG * bM3) / 1000;
  const k = nominalEc > rawEc + 0.01 ? Math.max(0, (Number(r.target_ec) - rawEc) / (nominalEc - rawEc)) : null; // scale to reach target EC
  const aT = k === null ? null : aM3 * k, bT = k === null ? null : bM3 * k;
  const tGpl = k === null ? 0 : (aG * aT + bG * bT) / 1000;
  const acidMeq = Math.max(0, acidFeedforward(num(settings.raw_water_alk, 2.5), Number(r.target_ph)) - num(settings.fert_acidity, 0.4) * tGpl);
  const acidLm3 = acidMeq * 1000 / (num(r.acid_meq_per_ml, 1.5) * 1000); // L of acid stock per m3
  let cost = 0; const perM3 = [];
  r.items.forEach(function (i) {
    const tankL = i.tank === 'A' ? aT : i.tank === 'B' ? bT : acidLm3;
    if (tankL === null) return;
    const qty = Number(i.amount_per_l) * tankL * unitFactor(i.unit);
    cost += qty * Number(i.unit_cost || 0);
    perM3.push({ material_id: i.material_id, material_code: i.material_code, tank: i.tank, qty: r2(qty, 4), unit: i.unit, cost: r2(qty * Number(i.unit_cost || 0), 3) });
  });
  return { stock_a_gpl: r2(aG, 1), stock_b_gpl: r2(bG, 1), nominal_a_l_m3: r2(aM3, 2), nominal_b_l_m3: r2(bM3, 2), nominal_ec: r2(nominalEc, 2), target_a_l_m3: r2(aT, 2), target_b_l_m3: r2(bT, 2),
    acid_l_m3: r2(acidLm3, 3), acid_meq_l: r2(acidMeq, 2), cost_per_m3: r2(cost, 2), per_m3: perM3, raw_water_ec: rawEc, estimate: true };
}
/** Acid (meq/L) that brings water of alkalinity alk (meq/L HCO3-) to pH sp: carbonate buffer, pKa 6.35, 0.3 meq/L free CO2. */
function acidFeedforward(alk, sp) {
  const R = Math.pow(10, sp - 6.35); const resid = R * (alk + 0.3) / (1 + R);
  return Math.max(0, alk - resid);
}

/* ---------------- dosing loop ---------------- */
function envOf(gid) { return engine.state.env[gid] || {}; }
function dosingDevices(gid) {
  const out = {}; engine.DOSING_SUBTYPES.forEach(function (st) { out[st] = engine.devicesOf(gid, st).filter(function (d) { return d.status === 'online'; }); });
  return out;
}
async function setLevel(gid, L, st, u, force) {
  const devs = dosingDevices(gid)[st];
  const val = r2(clamp(u, 0, 1) * 100, 1);
  for (const d of devs) {
    const cur = engine.levelOf(d.state) * 100;
    if (!force && Math.abs(cur - val) < 1 && !(val === 0 && cur > 0)) continue;
    try { await engine.issueCommand({ deviceId: d.id, command: 'set', value: val, origin: 'loop', reason: 'Fertigation loop' + (L && L.runId ? ' run #' + L.runId : '') }); }
    catch (e) { if (L) L.lastError = e.message; }
  }
}
async function allOff(gid, L) { for (const st of engine.DOSING_SUBTYPES) await setLevel(gid, L, st, 0, false); }

/** Model-predictive supply EC setpoint for the run (or the recipe target when the model cannot be used). */
async function planSetpoint(gid, recipe, run) {
  const e = envOf(gid); const target = Number(recipe.target_ec);
  const lo = recipe.ec_min !== null && recipe.ec_min !== undefined ? Number(recipe.ec_min) : Math.max(0.4, target - 0.8);
  const hi = recipe.ec_max !== null && recipe.ec_max !== undefined ? Number(recipe.ec_max) : target + 0.8;
  const goal = target + num(recipe.drain_ec_margin, 0.5);
  const flowPlan = num(run.flow_l_per_min, 20);
  const vol = flowPlan * num(run.planned_duration_min, 10) / Math.max(1, num(S.settings.section_area_m2, 250));
  const base = { sp_ec: target, mode: 'pi', goal_drain_ec: r2(goal), limits: [lo, hi] };
  if (S.settings.mpc === 'false') return Object.assign(base, { why: 'model-predictive setpoint disabled (fert.mpc)' });
  const need = { drain_ec: e.drain_ec, drain_ph: e.drain_ph, soil_moisture: e.soil_moisture, temperature: e.temperature };
  const missing = Object.keys(need).filter(function (k) { return !need[k]; });
  if (missing.length) return Object.assign(base, { why: 'no reading for ' + missing.join(', ') + ' - PI on target EC' });
  const m = await fertModel.active();
  if (!m || !m.sess) return Object.assign(base, { why: 'no root-zone model (' + ((m && m.error) || 'none active') + ') - PI on target EC' });
  const ranges = m.row.model.input_ranges || null;
  const featRow = [target, Number(recipe.target_ph), vol, e.drain_ec.value, e.drain_ph.value, S.light[gid] || 0, e.soil_moisture.value, e.temperature.value];
  const cands = []; for (let v = lo; v <= hi + 1e-9; v += 0.05) cands.push(r2(v, 2));
  const rows = cands.map(function (c) { const row = featRow.slice(); row[0] = c; return fertModel.clampToRanges(row, ranges).row; });
  const outside = fertModel.clampToRanges(featRow, ranges).outside.filter(function (k) { return k !== 'supply_ec'; });
  let pred;
  try { pred = await fertModel.predict(rows); } catch (err) { return Object.assign(base, { why: 'model error: ' + err.message + ' - PI on target EC' }); }
  if (!pred) return Object.assign(base, { why: 'model unavailable - PI on target EC' });
  let best = 0;
  for (let i = 1; i < cands.length; i++) {
    const d = Math.abs(pred[i][0] - goal), db_ = Math.abs(pred[best][0] - goal);
    if (d < db_ - 1e-6 || (Math.abs(d - db_) <= 1e-6 && Math.abs(cands[i] - target) < Math.abs(cands[best] - target))) best = i;
  }
  const features = {}; fertModel.FEATURES.forEach(function (k, j) { features[k] = r2(featRow[j], 3); });
  features.supply_ec = cands[best];
  return { sp_ec: cands[best], mode: 'mpc', goal_drain_ec: r2(goal), limits: [lo, hi], pred_drain_ec: r2(pred[best][0]), pred_drain_ph: r2(pred[best][1]), pred_at_target: r2(pred[cands.indexOf(r2(target, 2))] ? pred[cands.indexOf(r2(target, 2))][0] : null),
    features: features, row: rows[best], model_version: m.row.version, clamped: outside,
    curve: cands.map(function (c, i) { return [c, r2(pred[i][0]), r2(pred[i][1])]; }),
    why: 'model v' + m.row.version + ': supply EC ' + cands[best] + ' -> predicted drain EC ' + r2(pred[best][0]) + ' (goal ' + r2(goal) + ')' + (outside.length ? '; outside training range: ' + outside.join(', ') : '') };
}

async function startLoop(gid, run) {
  const recipeId = run.recipe_id || run.plan_recipe;
  const recipe = await loadRecipe(recipeId);
  if (!recipe) return null;
  if (!run.recipe_id) await db.query('UPDATE irrigation_runs SET recipe_id=? WHERE id=?', [recipe.id, run.id]);
  const sum = recipeSummary(recipe);
  const s = engine.state.sims[gid];
  const simulated = dosingDevices(gid).dosing_pump_a.some(function (d) { return d.protocol === 'simulated'; });
  // The simulated stock tanks hold what the recipe prescribes (a real dosing unit has them physically)
  if (s && simulated) { s.stock.a_gpl = sum.stock_a_gpl || sim.DEFAULT_STOCK.a_gpl; s.stock.b_gpl = sum.stock_b_gpl || sim.DEFAULT_STOCK.b_gpl; s.stock.acid_meq_ml = num(recipe.acid_meq_per_ml, 1.5); s.dosedL = { a: 0, b: 0, acid: 0 }; }
  const plan = await planSetpoint(gid, recipe, run);
  const L = { runId: run.id, zoneId: run.zone_id, recipe: recipe, summary: sum, sp_ec: plan.sp_ec, sp_ph: Number(recipe.target_ph), plan: plan, mode: plan.mode, iEc: 0, iPh: 0, u: { dosing_pump_a: 0, dosing_pump_b: 0, acid_pump: 0 },
    startedAt: Date.now(), flowAt: null, outEcSince: null, outPhSince: null, lowPhSince: null, safe: null, safeKind: null, resumes: [], waterL: 0, dosingS: 0, status: 'starting', dosed: { a: 0, b: 0, acid: 0 }, sumEc: 0, sumPh: 0, n: 0, lastCmd: 0, source: simulated ? 'simulated' : 'measured' };
  S.gh[gid] = L;
  await db.query("INSERT INTO fert_runs (run_id, recipe_id, greenhouse_id, mode, sp_ec, sp_ph, features, pred_drain_ec, pred_drain_ph, status, source, started_at) VALUES (?,?,?,?,?,?,?,?,?,'running',?,?) ON DUPLICATE KEY UPDATE mode=VALUES(mode), sp_ec=VALUES(sp_ec), sp_ph=VALUES(sp_ph), features=VALUES(features), pred_drain_ec=VALUES(pred_drain_ec), pred_drain_ph=VALUES(pred_drain_ph)",
    [run.id, recipe.id, gid, plan.mode, plan.sp_ec, L.sp_ph, plan.row ? JSON.stringify({ row: plan.row, named: plan.features, model_version: plan.model_version }) : JSON.stringify({ row: null, why: plan.why }), plan.pred_drain_ec || null, plan.pred_drain_ph || null, L.source, db.now()]);
  // Main fertigation (injector) pump on, if there is one online
  for (const f of engine.devicesOf(gid, 'fertigation_pump')) if (f.status === 'online' && engine.levelOf(f.state) === 0) await engine.issueCommand({ deviceId: f.id, command: 'on', origin: 'schedule', reason: 'Fertigation run #' + run.id + ' (recipe ' + recipe.code + ')' }).catch(function () {});
  const gh = engine.state.greenhouses[gid];
  await engine.logEvent(gid, null, 'irrigation', 'info', (gh ? gh.code + ': ' : '') + 'fertigation run #' + run.id + ' recipe ' + recipe.code + ' - EC setpoint ' + plan.sp_ec + ' (' + plan.mode + '), pH ' + L.sp_ph + '. ' + plan.why,
    (gh ? gh.code + '：' : '') + '施肥灌溉 #' + run.id + ' 配方 ' + recipe.code + ' - EC 设定 ' + plan.sp_ec + '（' + (plan.mode === 'mpc' ? '模型预测' : 'PI') + '），pH ' + L.sp_ph);
  S.light[gid] = 0;
  return L;
}

async function safeStop(gid, L, reason, reasonZh, kind) {
  if (L.safe) return;
  L.safe = reason; L.safeKind = kind || 'other'; L.status = 'safe_stop'; L.safeAt = db.now();
  await allOff(gid, L);
  const gh = engine.state.greenhouses[gid];
  await engine.raiseAlarm('fert:safe:' + gid, { greenhouse_id: gid, level: 'major', message_en: (gh ? gh.code + ': ' : '') + 'fertigation dosing stopped - ' + reason, message_zh: (gh ? gh.code + '：' : '') + '施肥加药已安全停止 - ' + (reasonZh || reason) });
  await db.query('UPDATE fert_runs SET safe_stop=? WHERE run_id=?', [reason.slice(0, 200), L.runId]);
}

async function toleranceAlarm(gid, L, key, metric, value, sp, tol, settled, nowMs) {
  const gh = engine.state.greenhouses[gid]; const akey = 'fert:' + key + ':' + gid; const sinceKey = key === 'ec' ? 'outEcSince' : 'outPhSince';
  const out = settled && Math.abs(value - sp) > tol;
  if (out) {
    L[sinceKey] = L[sinceKey] || nowMs;
    if (nowMs - L[sinceKey] > S.settings.alarm_delay_s * 1000) {
      await engine.raiseAlarm(akey, { greenhouse_id: gid, level: 'major', metric: metric, value: r2(value), message_en: (gh ? gh.code + ': ' : '') + 'supply ' + key.toUpperCase() + ' ' + r2(value) + ' outside setpoint ' + sp + ' ± ' + tol + ' for more than ' + S.settings.alarm_delay_s + ' s',
        message_zh: (gh ? gh.code + '：' : '') + '供液 ' + key.toUpperCase() + ' ' + r2(value) + ' 超出设定 ' + sp + ' ± ' + tol + ' 超过 ' + S.settings.alarm_delay_s + ' 秒' });
    }
  } else {
    L[sinceKey] = null;
    await engine.clearAlarm(akey, gid, (gh ? gh.code + ': ' : '') + 'supply ' + key.toUpperCase() + ' back within tolerance', (gh ? gh.code + '：' : '') + '供液 ' + key.toUpperCase() + ' 已恢复到容差内');
  }
}

async function controlStep(gid, L, dt) {
  const e = envOf(gid); const st = S.settings; const r = L.recipe; const nowMs = Date.now();
  // Applied dosing (from the device levels actually set) -> stock volumes
  const flow = e.water_flow ? e.water_flow.value : null;
  const lv = {}; engine.DOSING_SUBTYPES.forEach(function (k) { lv[k] = dosingDevices(gid)[k].reduce(function (m, d) { return Math.max(m, engine.levelOf(d.state)); }, 0); });
  if (flow !== null && flow >= 1) {
    L.dosed.a += lv.dosing_pump_a * sim.DOSING.a_lph * dt / 3600; L.dosed.b += lv.dosing_pump_b * sim.DOSING.b_lph * dt / 3600; L.dosed.acid += lv.acid_pump * sim.DOSING.acid_lph * dt / 3600;
    L.waterL += flow * dt / 60;
    if (lv.dosing_pump_a || lv.dosing_pump_b || lv.acid_pump) L.dosingS += dt;
  }
  if (L.safe) { if (lv.dosing_pump_a || lv.dosing_pump_b || lv.acid_pump) await allOff(gid, L); return; }
  const lim = limitsOf(L);
  const ec = e.supply_ec, ph = e.supply_ph;
  if (!ec || !ph) return safeStop(gid, L, 'no valid supply ' + (!ec ? 'EC' : 'pH') + ' reading (sensor fault or communication loss)', '供液' + (!ec ? 'EC' : 'pH') + '无有效读数（传感器故障或通信中断）', 'sensor');
  if (ec.value > lim.ec_cutoff) return safeStop(gid, L, 'supply EC ' + ec.value + ' above limit ' + lim.ec_cutoff + ' (over-dosing protection)', '供液EC ' + ec.value + ' 超过上限 ' + lim.ec_cutoff + '（防过量加药）', 'ec_high');
  if (ph.value < lim.ph_low) {
    L.lowPhSince = L.lowPhSince || nowMs;
    if (nowMs - L.lowPhSince >= st.ph_low_delay_s * 1000) return safeStop(gid, L, 'supply pH ' + ph.value + ' below limit ' + lim.ph_low + ' (acid over-dosing protection)', '供液pH ' + ph.value + ' 低于下限 ' + lim.ph_low + '（防酸过量）', 'ph_low');
  } else L.lowPhSince = null;
  const stockL = L.dosed.a + L.dosed.b;
  if (stockL > st.max_stock_l_run) return safeStop(gid, L, 'stock A+B dosed ' + r2(stockL, 1) + ' L above the limit of ' + st.max_stock_l_run + ' L per run', '本次加药 A+B ' + r2(stockL, 1) + ' L 超过每次上限 ' + st.max_stock_l_run + ' L', 'volume');
  if (L.dosed.acid > st.max_acid_l_run) return safeStop(gid, L, 'acid dosed ' + r2(L.dosed.acid, 2) + ' L above the limit of ' + st.max_acid_l_run + ' L per run', '本次加酸 ' + r2(L.dosed.acid, 2) + ' L 超过每次上限 ' + st.max_acid_l_run + ' L', 'volume');
  if (L.waterL >= 200 && lim.stock_l_m3 && stockL / (L.waterL / 1000) > lim.stock_l_m3) return safeStop(gid, L, 'stock A+B ' + r2(stockL / (L.waterL / 1000), 1) + ' L/m3 of water above ' + lim.stock_l_m3 + ' L/m3 (' + st.max_dose_factor + ' x the recipe)', '每立方米水加药 ' + r2(stockL / (L.waterL / 1000), 1) + ' L 超过 ' + lim.stock_l_m3 + ' L（配方的 ' + st.max_dose_factor + ' 倍）', 'volume');
  if (L.dosingS > st.max_dosing_min * 60) return safeStop(gid, L, 'dosing for more than ' + st.max_dosing_min + ' min in one run', '单次加药超过 ' + st.max_dosing_min + ' 分钟', 'time');
  if (flow === null || flow < 1) { // no water: never inject into a standing line
    L.status = 'waiting_flow'; L.flowAt = null; L.u = { dosing_pump_a: 0, dosing_pump_b: 0, acid_pump: 0 };
    if (lv.dosing_pump_a || lv.dosing_pump_b || lv.acid_pump) await allOff(gid, L);
    return;
  }
  L.flowAt = L.flowAt || nowMs; L.status = 'dosing';
  const settled = nowMs - L.flowAt > st.settle_s * 1000;
  // Integrate only once the mixed solution has reached the supply sensors (transport + sensor lag); before that the
  // feedforward alone doses, so the integrators do not wind up on the start-up transient.
  const integrate = nowMs - L.flowAt > LAG_MS;
  const wLph = flow * 60;
  // EC: feedforward grams/L + PI trim
  const eEc = L.sp_ec - ec.value;
  const ff = Math.max(0, L.sp_ec - st.raw_water_ec) / sim.EC_PER_GPL;
  let gpl = ff + (integrate ? KP_EC * eEc : 0) + L.iEc;
  const sum = L.summary; const aG = sum.stock_a_gpl || sim.DEFAULT_STOCK.a_gpl, bG = sum.stock_b_gpl || sim.DEFAULT_STOCK.b_gpl; const ab = Math.max(0.05, num(r.ab_ratio, 1));
  let qb = Math.max(0, gpl) * wLph / (ab * aG + bG); let qa = ab * qb;
  let ua = qa / sim.DOSING.a_lph, ub = qb / sim.DOSING.b_lph;
  const satEc = ua > 1 || ub > 1 || gpl < 0;
  if (integrate && (!satEc || (gpl < 0 ? eEc > 0 : eEc < 0))) L.iEc = clamp(L.iEc + KI_EC * eEc * dt, -ff, 3); // anti-windup
  const sc = Math.max(ua, ub, 1); ua = clamp(ua / sc, 0, 1); ub = clamp(ub / sc, 0, 1); // keep the A:B ratio when saturated
  // pH: feedforward acid from the raw water alkalinity + PI trim (reverse acting: pH above setpoint -> more acid)
  const ePh = ph.value - L.sp_ph;
  const ffAcid = Math.max(0, acidFeedforward(st.raw_water_alk, L.sp_ph) - st.fert_acidity * Math.max(0, gpl));
  const meq = ffAcid + (integrate ? KP_PH * ePh : 0) + L.iPh;
  let uacid = Math.max(0, meq) * wLph / (num(r.acid_meq_per_ml, 1.5) * 1000) / sim.DOSING.acid_lph;
  const satPh = uacid > 1 || meq < 0;
  if (integrate && (!satPh || (meq < 0 ? ePh > 0 : ePh < 0))) L.iPh = clamp(L.iPh + KI_PH * ePh * dt, -ffAcid - 1, 4);
  uacid = clamp(uacid, 0, 1);
  // Slew limit 10 %-points per update
  const next = { dosing_pump_a: ua, dosing_pump_b: ub, acid_pump: uacid };
  Object.keys(next).forEach(function (k) { next[k] = clamp(next[k], L.u[k] - 0.1, L.u[k] + 0.1); });
  L.u = next;
  if (nowMs - L.lastCmd >= CMD_MIN_MS) { L.lastCmd = nowMs; for (const k of Object.keys(next)) await setLevel(gid, L, k, next[k], false); }
  if (settled) { L.sumEc += ec.value; L.sumPh += ph.value; L.n++; }
  await toleranceAlarm(gid, L, 'ec', 'supply_ec', ec.value, L.sp_ec, Number(r.ec_tol), settled, nowMs);
  await toleranceAlarm(gid, L, 'ph', 'supply_ph', ph.value, L.sp_ph, Number(r.ph_tol), settled, nowMs);
}

/** Safety limits of a loop, from its recipe and the fert.* settings. */
function limitsOf(L) {
  const st = S.settings; const r = L.recipe; const sum = L.summary || {};
  const ecMax = r.ec_max !== null && r.ec_max !== undefined ? Number(r.ec_max) : Number(r.target_ec) + 0.8;
  const nominal = (Number(sum.target_a_l_m3) || 0) + (Number(sum.target_b_l_m3) || 0);
  return { ec_cutoff: r2(ecMax + st.ec_cutoff_margin), ph_low: r2(Number(r.target_ph) - st.ph_low_margin), max_stock_l_run: st.max_stock_l_run, max_acid_l_run: st.max_acid_l_run,
    stock_l_m3: nominal > 0 ? r2(nominal * st.max_dose_factor, 1) : null, max_dosing_min: st.max_dosing_min, max_resumes: st.max_resumes };
}

/**
 * Operator override after a safe stop: dosing resumes on the same run. Allowed only for a stop caused by a sensor
 * reading or the EC/pH limits, once the cause has cleared (valid readings, EC below the cut-off, pH above the low
 * limit), and at most fert.max_resumes times per run. Volume and time limits end the run's dosing for good.
 * Returns the loop state; throws { status, message } otherwise.
 */
async function resume(gid, by, reason) {
  const L = S.gh[gid];
  const fail = function (m) { const e = new Error(m); e.status = 409; return e; };
  if (!L) throw fail('No fertigation run in progress');
  if (!L.safe) throw fail('Dosing is not in a safe stop');
  if (RESUMABLE.indexOf(L.safeKind) < 0) throw fail('A ' + (L.safeKind === 'time' ? 'dosing-time' : 'dose-volume') + ' limit cannot be overridden: start a new run after checking the dosing unit');
  if (L.resumes.length >= S.settings.max_resumes) throw fail('This run was already resumed ' + L.resumes.length + ' time(s) (limit fert.max_resumes = ' + S.settings.max_resumes + ')');
  const e = envOf(gid); const lim = limitsOf(L);
  if (!e.supply_ec || !e.supply_ph) throw fail('No valid supply EC/pH reading yet: the cause of the stop has not cleared');
  if (e.supply_ec.value > lim.ec_cutoff) throw fail('Supply EC ' + e.supply_ec.value + ' is still above ' + lim.ec_cutoff);
  if (e.supply_ph.value < lim.ph_low) throw fail('Supply pH ' + e.supply_ph.value + ' is still below ' + lim.ph_low);
  const entry = { at: db.now(), by: by, reason: String(reason).slice(0, 200), stop: L.safe };
  L.resumes.push(entry);
  L.safe = null; L.safeKind = null; L.status = 'starting'; L.flowAt = null; L.lowPhSince = null; L.outEcSince = null; L.outPhSince = null; L.iEc = 0; L.iPh = 0;
  L.u = { dosing_pump_a: 0, dosing_pump_b: 0, acid_pump: 0 };
  await engine.clearAlarm('fert:safe:' + gid);
  await db.query('UPDATE fert_runs SET resumes=?, overrides=? WHERE run_id=?', [L.resumes.length, JSON.stringify(L.resumes).slice(0, 2000), L.runId]);
  const gh = engine.state.greenhouses[gid];
  await engine.logEvent(gid, null, 'irrigation', 'warning', (gh ? gh.code + ': ' : '') + 'fertigation run #' + L.runId + ' dosing resumed by an operator after safe stop (' + entry.stop + '): ' + entry.reason,
    (gh ? gh.code + '：' : '') + '施肥灌溉 #' + L.runId + ' 安全停止后由操作员恢复加药：' + entry.reason);
  return { run_id: L.runId, resumes: L.resumes.length, max_resumes: S.settings.max_resumes, stop: entry.stop };
}

function record(gid, L) {
  const nowMs = Date.now();
  if (S.lastHist[gid] && nowMs - S.lastHist[gid] < HIST_EVERY_MS) return;
  S.lastHist[gid] = nowMs;
  const e = envOf(gid); const v = function (m) { return e[m] ? e[m].value : null; };
  const lv = {}; engine.DOSING_SUBTYPES.forEach(function (k) { lv[k] = dosingDevices(gid)[k].reduce(function (m, d) { return Math.max(m, engine.levelOf(d.state)); }, 0); });
  const h = S.hist[gid] = S.hist[gid] || [];
  h.push({ t: db.now(), supply_ec: v('supply_ec'), supply_ph: v('supply_ph'), drain_ec: v('drain_ec'), drain_ph: v('drain_ph'), flow: v('water_flow'), sp_ec: L ? L.sp_ec : null, sp_ph: L ? L.sp_ph : null,
    a: r2(lv.dosing_pump_a * 100, 1), b: r2(lv.dosing_pump_b * 100, 1), acid: r2(lv.acid_pump * 100, 1), run_id: L ? L.runId : null });
  if (h.length > HIST_MAX) h.splice(0, h.length - HIST_MAX);
}

/** Engine tick hook. */
async function tick(dt) {
  if (!S.inited) await init();
  if (Date.now() - S.settingsAt > 60000) await loadSettings();
  const running = await db.query("SELECT r.id, r.greenhouse_id, r.zone_id, r.plan_id, r.recipe_id, r.planned_duration_min, p.recipe_id AS plan_recipe, p.flow_l_per_min FROM irrigation_runs r LEFT JOIN irrigation_plans p ON p.id=r.plan_id WHERE r.status='running' AND (r.recipe_id IS NOT NULL OR p.recipe_id IS NOT NULL) ORDER BY r.id");
  for (const gid of Object.keys(engine.state.greenhouses).map(Number)) {
    const run = running.filter(function (x) { return x.greenhouse_id === gid; })[0];
    let L = S.gh[gid];
    if (!run) {
      // Light sum since the last run (model input); dosing must be off outside recipe runs
      const e = envOf(gid);
      if (e.light) S.light[gid] = (S.light[gid] || 0) + e.light.value * engine.state.ctl.lux_to_ppfd * dt / 1e6;
      if (L) delete S.gh[gid];
      const lvOn = engine.DOSING_SUBTYPES.some(function (k) { return dosingDevices(gid)[k].some(function (d) { return engine.levelOf(d.state) > 0; }); });
      if (lvOn) await allOff(gid, null);
      if (envOf(gid).supply_ec || envOf(gid).drain_ec) record(gid, null);
      continue;
    }
    if (!L || L.runId !== run.id) { try { L = await startLoop(gid, run); } catch (e) { console.error('[fertigation] start:', e.message); L = null; } }
    if (!L) continue;
    await controlStep(gid, L, dt);
    record(gid, L);
  }
}

/** Engine hook after a run ended: totals, consumption booked to inventory, fert_runs row, alarms cleared. */
async function runStopped(run, status, water) {
  const gid = Number(run.greenhouse_id); const L = S.gh[gid];
  if (!L || L.runId !== run.id) return;
  delete S.gh[gid];
  S.lastRun[gid] = { run_id: run.id, recipe: L.recipe.code, status: status, at: db.now() };
  S.light[gid] = 0;
  await allOff(gid, null);
  const e = envOf(gid);
  const dosed = { a: r2(L.dosed.a, 3), b: r2(L.dosed.b, 3), acid: r2(L.dosed.acid, 3) };
  // Consumption per recipe item: amount per litre of its tank x litres of that tank dosed
  const lines = [];
  L.recipe.items.forEach(function (i) {
    const tankL = i.tank === 'A' ? dosed.a : i.tank === 'B' ? dosed.b : dosed.acid;
    const qty = Number(i.amount_per_l) * tankL * unitFactor(i.unit);
    if (qty > 0.0005) lines.push({ material_id: i.material_id, code: i.material_code, unit: i.unit, qty: qty, unit_cost: Number(i.unit_cost || 0) });
  });
  const batch = await db.one("SELECT id FROM batches WHERE zone_id=? AND status='in_progress' ORDER BY start_date DESC, id DESC LIMIT 1", [run.zone_id]);
  let cost = 0; const short = [];
  const booked = await db.one('SELECT booked FROM fert_runs WHERE run_id=?', [run.id]);
  if (lines.length && !(booked && booked.booked)) {
    await db.transaction(async function (c) {
      for (const ln of lines) {
        const m = (await c.query('SELECT id, current_stock, unit_cost FROM materials WHERE id=? FOR UPDATE', [ln.material_id]))[0];
        if (!m) continue;
        const q = Math.round(Math.min(Number(m.current_stock), ln.qty) * 1000) / 1000;
        if (q < ln.qty - 0.0005) short.push(ln.code);
        cost += ln.qty * Number(m.unit_cost);
        if (q <= 0) continue;
        await require('../lib/stock').post(c.query.bind(c), { material_id: ln.material_id, txn_type: 'consumption', quantity: -q, unit_cost: Number(m.unit_cost), batch_id: batch ? batch.id : null, allow_short: true,
          notes: 'Fertigation run #' + run.id + ', recipe ' + L.recipe.code + ' (' + L.source + ' dosing' + (q < ln.qty - 0.0005 ? ', short ' + r2(ln.qty - q, 3) + ' ' + ln.unit : '') + ')' });
      }
      await c.query('UPDATE fert_runs SET booked=1 WHERE run_id=?', [run.id]);
    });
  }
  await db.query('UPDATE irrigation_runs SET nutrient_a_l=?, nutrient_b_l=? WHERE id=?', [r2(dosed.a), r2(dosed.b), run.id]);
  await db.query('UPDATE fert_runs SET supply_ec_avg=?, supply_ph_avg=?, drain_ec_end=?, drain_ph_end=?, water_l=?, stock_a_l=?, stock_b_l=?, acid_l=?, cost=?, status=?, ended_at=? WHERE run_id=?',
    [L.n ? r2(L.sumEc / L.n) : null, L.n ? r2(L.sumPh / L.n) : null, e.drain_ec ? r2(e.drain_ec.value) : null, e.drain_ph ? r2(e.drain_ph.value) : null, water || 0, dosed.a, dosed.b, dosed.acid, r2(cost), status, db.now(), run.id]);
  for (const k of ['ec', 'ph', 'safe']) await engine.clearAlarm('fert:' + k + ':' + gid);
  const gh = engine.state.greenhouses[gid];
  if (short.length) await engine.raiseAlarm('fert:stock:' + gid, { greenhouse_id: gid, level: 'minor', message_en: (gh ? gh.code + ': ' : '') + 'fertilizer stock too low to book run #' + run.id + ': ' + short.join(', '), message_zh: (gh ? gh.code + '：' : '') + '肥料库存不足，无法完整记账 #' + run.id + '：' + short.join('、') });
  // Drain EC far above the recipe's allowed margin: the slab is salting up (leach / lower supply EC)
  const lim = Number(L.recipe.target_ec) + num(L.recipe.drain_ec_margin, 0.5) + 1.0;
  if (e.drain_ec && e.drain_ec.value > lim) await engine.raiseAlarm('fert:drain:' + gid, { greenhouse_id: gid, level: 'minor', metric: 'drain_ec', value: r2(e.drain_ec.value), message_en: (gh ? gh.code + ': ' : '') + 'drain EC ' + r2(e.drain_ec.value) + ' above ' + r2(lim) + ' - consider a leaching run', message_zh: (gh ? gh.code + '：' : '') + '回液EC ' + r2(e.drain_ec.value) + ' 高于 ' + r2(lim) + ' - 建议淋洗' });
  else await engine.clearAlarm('fert:drain:' + gid);
}

engine.hooks.tick.push(tick);
engine.hooks.runStopped.push(runStopped);

/** Live state for the API. */
function live(gid) {
  const L = S.gh[gid]; const e = envOf(gid);
  const v = function (m) { return e[m] ? { value: e[m].value, unit: e[m].unit, source: e[m].source } : null; };
  const lv = {}; engine.DOSING_SUBTYPES.forEach(function (k) { const ds = dosingDevices(gid)[k]; lv[k] = ds.length ? r2(ds.reduce(function (m, d) { return Math.max(m, engine.levelOf(d.state)); }, 0) * 100, 1) : null; });
  return {
    sensors: { supply_ec: v('supply_ec'), supply_ph: v('supply_ph'), drain_ec: v('drain_ec'), drain_ph: v('drain_ph'), water_flow: v('water_flow') },
    dosing: lv, max_rate_lph: sim.DOSING, light_mol_since_run: r2(S.light[gid] || 0, 2), last_run: S.lastRun[gid] || null,
    loop: L ? { run_id: L.runId, zone_id: L.zoneId, recipe_id: L.recipe.id, recipe_code: L.recipe.code, recipe_name: L.recipe.name, sp_ec: L.sp_ec, sp_ph: L.sp_ph, mode: L.mode, status: L.status, safe_stop: L.safe,
      safe_kind: L.safeKind, safe_at: L.safeAt || null, can_resume: !!L.safe && RESUMABLE.indexOf(L.safeKind) >= 0 && L.resumes.length < S.settings.max_resumes, resumes: L.resumes,
      limits: limitsOf(L), water_l: r2(L.waterL, 1), dosing_min: r2(L.dosingS / 60, 1),
      plan: L.plan, dosed_l: { a: r2(L.dosed.a, 3), b: r2(L.dosed.b, 3), acid: r2(L.dosed.acid, 3) }, i_ec: r2(L.iEc, 3), i_ph: r2(L.iPh, 3), last_error: L.lastError || null, source: L.source } : null,
    history: S.hist[gid] || [], settings: S.settings
  };
}

module.exports = { loadSettings: loadSettings, resume: resume, limitsOf: limitsOf, SETTING_RANGES: SETTING_RANGES, tick: tick, runStopped: runStopped, live: live, loadRecipe: loadRecipe, recipeSummary: recipeSummary, ensureDevices: ensureDevices, init: init, planSetpoint: planSetpoint, acidFeedforward: acidFeedforward, unitFactor: unitFactor, SETTING_DEFAULTS: SETTING_DEFAULTS, state: S };
