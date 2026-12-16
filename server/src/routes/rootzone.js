'use strict';
/**
 * Water, nutrients and the root zone (SRS 3.4-3.6): fertilizer compositions and the nutrient content of recipes,
 * stock-solution preparation, nutrient analyses with deficiency alerts, nutrient- and water-use efficiency, irrigation
 * performance, substrate overview and replacement, soil tests and root-zone (drain) checks.
 * Climate strategies and substrate types are resources (routes/resources.js).
 */
const { Router, bad, notFound, conflict } = require('../lib/http');
const { requirePerm, audit } = require('../lib/auth');
const { coerce } = require('../lib/resource');
const { nextDocNo } = require('../lib/erp');
const schema = require('../rootSchema');
const db = require('../db');
const r = new Router();

const EL = schema.ELEMENTS; const AN = schema.ANALYTES;
const r1 = function (x) { return x === null || x === undefined || isNaN(x) ? null : Math.round(Number(x) * 10) / 10; };
const r2 = function (x) { return x === null || x === undefined || isNaN(x) ? null : Math.round(Number(x) * 100) / 100; };
const d10 = function (v) { if (!v) return null; return v instanceof Date ? db.formatDate(v).slice(0, 10) : String(v).slice(0, 10); };
const addDays = function (s, k) { const d = new Date(s + 'T00:00:00'); d.setDate(d.getDate() + k); return db.formatDate(d).slice(0, 10); };
const ph = function (n) { return new Array(n).fill('?').join(','); };
const LABEL = { n_no3: 'NO₃-N', n_nh4: 'NH₄-N', p: 'P', k: 'K', ca: 'Ca', mg: 'Mg', s: 'S', fe: 'Fe', mn: 'Mn', zn: 'Zn', b: 'B', cu: 'Cu', mo: 'Mo', na: 'Na', cl: 'Cl' };
async function setting(key, def) { const s = await db.one('SELECT svalue FROM settings WHERE skey=?', [key]); return s && s.svalue !== '' && isFinite(Number(s.svalue)) ? Number(s.svalue) : def; }
async function event(gid, severity, en, zh) { await db.query("INSERT INTO events (greenhouse_id, category, severity, message_en, message_zh) VALUES (?, 'fertigation', ?, ?, ?)", [gid || null, severity, en.slice(0, 255), zh ? zh.slice(0, 255) : null]); }

// ------------------------------------------------------------------ fertilizers and recipe nutrient content
/** kg (or L for liquids) of material per unit the recipe item amount is in (g or mL per litre of stock). */
const perUnit = function (unit) { const u = String(unit || '').toLowerCase(); return u === 'g' || u === 'ml' ? 1 : u === 'kg' || u === 'l' ? 0.001 : u === 't' ? 0.000001 : 0.001; };
const isLiquid = function (unit) { const u = String(unit || '').toLowerCase(); return u === 'l' || u === 'ml'; };

r.get('/fertigation/fertilizers', requirePerm('irrigation:read'), async function () {
  const rows = await db.query("SELECT m.id, m.code, m.name, m.name_zh, m.unit, m.current_stock, m.unit_cost, mc.name AS category, f.id AS composition_id, " + EL.map(function (e) { return 'f.' + e; }).join(', ') + ", f.density_kg_l, f.source, (SELECT COUNT(*) FROM fert_recipe_items i WHERE i.material_id=m.id) AS recipes FROM materials m LEFT JOIN material_categories mc ON mc.id=m.category_id LEFT JOIN fert_compositions f ON f.material_id=m.id WHERE f.id IS NOT NULL OR mc.name LIKE '%ertiliz%' OR m.id IN (SELECT material_id FROM fert_recipe_items) ORDER BY m.code");
  rows.forEach(function (x) { EL.forEach(function (e) { x[e] = x[e] === null ? null : Number(x[e]); }); x.n_total = x.composition_id ? r2((x.n_no3 || 0) + (x.n_nh4 || 0)) : null; });
  return { rows: rows, elements: EL };
});

r.put('/fertigation/fertilizers/:id/composition', requirePerm('irrigation:write'), async function (req) {
  const m = await db.one('SELECT id, code, unit FROM materials WHERE id=?', [req.params.id]);
  if (!m) throw notFound('Material not found');
  const b = req.body || {}; const d = {};
  EL.forEach(function (e) { d[e] = coerce(e, { type: 'number', min: 0, max: 100 }, b[e]) || 0; });
  const total = EL.reduce(function (s, e) { return s + d[e]; }, 0);
  if (total > 100) throw bad('The elements add up to more than 100 %', { field: 'n_no3' });
  d.density_kg_l = coerce('density_kg_l', { type: 'number', min: 0.5, max: 3 }, b.density_kg_l);
  if (isLiquid(m.unit) && !d.density_kg_l) throw bad('A liquid needs its density (kg/L)', { field: 'density_kg_l' });
  d.source = coerce('source', { type: 'string', max: 120 }, b.source);
  const cols = Object.keys(d);
  await db.query('INSERT INTO fert_compositions (material_id, ' + cols.join(',') + ') VALUES (?,' + ph(cols.length) + ') ON DUPLICATE KEY UPDATE ' + cols.map(function (c) { return c + '=VALUES(' + c + ')'; }).join(','), [m.id].concat(cols.map(function (c) { return d[c]; })));
  await audit(req, 'composition', 'materials', m.id, d);
  return { ok: true };
});

async function recipeContent(recipeId) {
  const rec = await db.one('SELECT r.*, c.name_en AS crop_name FROM fert_recipes r LEFT JOIN crops c ON c.id=r.crop_id WHERE r.id=?', [recipeId]);
  if (!rec) throw notFound('Recipe not found');
  const items = await db.query('SELECT i.tank, i.amount_per_l, m.id AS material_id, m.code, m.name, m.unit, ' + EL.map(function (e) { return 'f.' + e; }).join(', ') + ', f.density_kg_l, f.id AS comp FROM fert_recipe_items i JOIN materials m ON m.id=i.material_id LEFT JOIN fert_compositions f ON f.material_id=m.id WHERE i.recipe_id=? ORDER BY i.tank, i.sort, i.id', [rec.id]);
  const conc = Number(rec.conc_factor) || 100; const ab = Number(rec.ab_ratio) || 1;
  const stock = { A: {}, B: {}, acid: {} }; const ppm = {}; EL.forEach(function (e) { ppm[e] = 0; stock.A[e] = 0; stock.B[e] = 0; stock.acid[e] = 0; });
  const missing = [];
  items.forEach(function (i) {
    const kg = Number(i.amount_per_l) / 1000 * (isLiquid(i.unit) ? Number(i.density_kg_l || 1) : 1); // amounts are g (mL for liquids) per litre of stock -> kg per litre
    i.kg_per_l_stock = kg;
    if (!i.comp) { missing.push(i.code); return; }
    const t = stock[i.tank] || stock.acid;
    EL.forEach(function (e) { t[e] += kg * Number(i[e] || 0) / 100; }); // kg of element per litre of stock
  });
  const MICRO = ['fe', 'mn', 'zn', 'b', 'cu', 'mo'];
  EL.forEach(function (e) { const v = (stock.A[e] + stock.B[e] * ab) * 1e6 / conc; ppm[e] = MICRO.indexOf(e) >= 0 ? Math.round(v * 1000) / 1000 : r1(v); });
  // Compatibility: calcium in the same concentrated tank as sulfate or phosphate precipitates (gypsum, calcium phosphate)
  const warnings = [];
  ['A', 'B'].forEach(function (tk) {
    const inTank = items.filter(function (i) { return i.tank === tk && i.comp; });
    const ca = inTank.filter(function (i) { return Number(i.ca) >= 1; }); const so4 = inTank.filter(function (i) { return Number(i.s) >= 1; }); const po4 = inTank.filter(function (i) { return Number(i.p) >= 1; });
    if (ca.length && (so4.length || po4.length)) warnings.push({ tank: tk, message: 'Tank ' + tk + ': ' + ca.map(function (i) { return i.code; }).join(', ') + ' with ' + so4.concat(po4).map(function (i) { return i.code; }).join(', ') + ' — calcium precipitates with sulfate/phosphate in concentrated stock; keep them in separate tanks' });
  });
  if (missing.length) warnings.push({ message: 'No composition for ' + missing.join(', ') + ': its nutrients are not counted' });
  const n = (ppm.n_no3 || 0) + (ppm.n_nh4 || 0);
  return { recipe: rec, items: items, ppm: ppm, n_total: r1(n), nh4_share_pct: n ? r1(100 * ppm.n_nh4 / n) : null, k_ca_ratio: ppm.ca ? r2(ppm.k / ppm.ca) : null, stock_kg_per_l: stock, warnings: warnings, note: 'Supply solution from tanks A and B at 1:' + conc + (ab !== 1 ? ' (B × ' + ab + ')' : '') + ', before source water and acid (acid is dosed to pH).' };
}
r.get('/fertigation/recipe-analysis/:id', requirePerm('irrigation:read'), async function (req) {
  const x = await recipeContent(req.params.id);
  delete x.stock_kg_per_l; return x;
});

// ------------------------------------------------------------------ stock-solution preparation
r.get('/fertigation/mixes', requirePerm('irrigation:read'), async function (req) {
  const w = []; const p = [];
  if (req.query.recipe_id) { w.push('x.recipe_id=?'); p.push(Number(req.query.recipe_id)); }
  return { rows: await db.query('SELECT x.*, r.code AS recipe_code, r.name AS recipe_name, e.name AS employee_name, (SELECT COUNT(*) FROM fert_mix_lines l WHERE l.mix_id=x.id) AS line_count FROM fert_mixes x JOIN fert_recipes r ON r.id=x.recipe_id LEFT JOIN employees e ON e.id=x.employee_id' + (w.length ? ' WHERE ' + w.join(' AND ') : '') + ' ORDER BY x.mixed_at DESC, x.id DESC LIMIT 300', p) };
});
r.get('/fertigation/mixes/:id', requirePerm('irrigation:read'), async function (req) {
  const x = await db.one('SELECT x.*, r.code AS recipe_code, r.name AS recipe_name, r.conc_factor, e.name AS employee_name FROM fert_mixes x JOIN fert_recipes r ON r.id=x.recipe_id LEFT JOIN employees e ON e.id=x.employee_id WHERE x.id=?', [req.params.id]);
  if (!x) throw notFound();
  x.lines = await db.query('SELECT l.*, m.code, m.name FROM fert_mix_lines l JOIN materials m ON m.id=l.material_id WHERE l.mix_id=? ORDER BY l.id', [x.id]);
  return x;
});
/** What goes into a tank of this recipe: each item's amount for the volume (kg or L), with the lots in stock (first expiry first). */
r.get('/fertigation/mix-plan', requirePerm('irrigation:read'), async function (req) {
  const recipeId = coerce('recipe_id', { type: 'int', required: true }, req.query.recipe_id);
  const tank = coerce('tank', { type: 'enum', required: true, values: ['A', 'B', 'acid'] }, req.query.tank);
  const vol = coerce('volume_l', { type: 'number', required: true, min: 1, max: 100000 }, req.query.volume_l);
  const items = await db.query('SELECT i.material_id, i.amount_per_l, m.code, m.name, m.unit, m.current_stock FROM fert_recipe_items i JOIN materials m ON m.id=i.material_id WHERE i.recipe_id=? AND i.tank=? ORDER BY i.sort, i.id', [recipeId, tank]);
  for (const i of items) {
    i.quantity = Math.round(Number(i.amount_per_l) * vol * perUnit(i.unit) * 1000) / 1000;
    i.lots = (await db.query("SELECT lot_no, SUM(qty) AS qty, expiry_date FROM stock_balances WHERE material_id=? AND qty > 0 GROUP BY lot_no, expiry_date ORDER BY expiry_date IS NULL, expiry_date LIMIT 5", [i.material_id])).map(function (l) { l.expiry_date = d10(l.expiry_date); l.qty = Number(l.qty); l.expired = !!(l.expiry_date && l.expiry_date < db.today()); return l; });
    i.short = Number(i.current_stock) < i.quantity;
  }
  return { rows: items };
});
r.post('/fertigation/mixes', requirePerm('irrigation:write'), async function (req) {
  const b = req.body || {};
  const recipeId = coerce('recipe_id', { type: 'int', required: true }, b.recipe_id);
  const rec = await db.one('SELECT id, code, status FROM fert_recipes WHERE id=?', [recipeId]);
  if (!rec) throw bad('Unknown recipe', { field: 'recipe_id' });
  const tank = coerce('tank', { type: 'enum', required: true, values: ['A', 'B', 'acid'] }, b.tank);
  const vol = coerce('volume_l', { type: 'number', required: true, min: 1, max: 100000 }, b.volume_l);
  const at = coerce('mixed_at', { type: 'datetime' }, b.mixed_at) || db.now();
  if (at > db.now()) throw bad('The time cannot be in the future', { field: 'mixed_at' });
  const items = await db.query('SELECT i.material_id, i.amount_per_l, m.unit FROM fert_recipe_items i JOIN materials m ON m.id=i.material_id WHERE i.recipe_id=? AND i.tank=?', [recipeId, tank]);
  if (!items.length) throw bad('Recipe ' + rec.code + ' has nothing in tank ' + tank, { field: 'tank' });
  const lots = {}; (Array.isArray(b.lines) ? b.lines : []).forEach(function (l) { if (l && l.material_id) lots[Number(l.material_id)] = { lot: l.lot_no ? String(l.lot_no).slice(0, 60) : null, qty: l.quantity === undefined || l.quantity === null || l.quantity === '' ? null : Number(l.quantity) }; });
  const yr = String(at).slice(0, 4);
  const id = await db.transaction(async function (c) {
    const no = await nextDocNo(c.query.bind(c), 'fert_mixes', 'mix_no', 'FM-' + yr + '-');
    const ins = await c.query('INSERT INTO fert_mixes (mix_no, recipe_id, tank, volume_l, mixed_at, employee_id, stock_ec, stock_ph, notes, created_by) VALUES (?,?,?,?,?,?,?,?,?,?)',
      [no, recipeId, tank, vol, at, coerce('employee_id', { type: 'int' }, b.employee_id), coerce('stock_ec', { type: 'number', min: 0, max: 500 }, b.stock_ec), coerce('stock_ph', { type: 'number', min: 0, max: 14 }, b.stock_ph), coerce('notes', { type: 'string', max: 255 }, b.notes), req.user.id]);
    for (const i of items) {
      const want = Math.round(Number(i.amount_per_l) * vol * perUnit(i.unit) * 1000) / 1000; const l = lots[i.material_id] || {};
      if (l.qty !== null && l.qty !== undefined && !(l.qty >= 0)) throw bad('Quantities cannot be negative', { field: 'lines' });
      await c.query('INSERT INTO fert_mix_lines (mix_id, material_id, quantity, unit, lot_no) VALUES (?,?,?,?,?)', [ins.insertId, i.material_id, l.qty === null || l.qty === undefined ? want : l.qty, i.unit, l.lot || null]);
    }
    return { id: ins.insertId, no: no };
  });
  await audit(req, 'create', 'fert_mixes', id.id, { recipe: rec.code, tank: tank, volume_l: vol });
  return { id: id.id, mix_no: id.no };
});

// ------------------------------------------------------------------ nutrient analyses
/** General leaf sufficiency ranges (% of dry matter) for greenhouse vegetables. */
const LEAF = { n_no3: null, k: [3.0, 6.0], p: [0.3, 0.7], ca: [1.0, 4.0], mg: [0.3, 0.8], s: [0.3, 1.0] };
async function evaluate(a, targetCache) {
  const flags = [];
  if (a.sample_type === 'leaf') {
    Object.keys(LEAF).forEach(function (e) { const rg = LEAF[e]; if (!rg || a[e] === null) return; const v = Number(a[e]); if (v < rg[0]) flags.push({ el: e, level: 'low', value: v, ref: rg[0], message: LABEL[e] + ' ' + v + ' % below ' + rg[0] + ' %' }); else if (v > rg[1]) flags.push({ el: e, level: 'high', value: v, ref: rg[1], message: LABEL[e] + ' ' + v + ' % above ' + rg[1] + ' %' }); });
    return { flags: flags, basis: 'leaf sufficiency ranges (% DM)' };
  }
  if (a.sample_type === 'water') {
    if (a.na !== null && Number(a.na) > 50) flags.push({ el: 'na', level: 'high', value: Number(a.na), ref: 50, message: 'Na ' + a.na + ' mg/L above 50' });
    if (a.cl !== null && Number(a.cl) > 70) flags.push({ el: 'cl', level: 'high', value: Number(a.cl), ref: 70, message: 'Cl ' + a.cl + ' mg/L above 70' });
    if (a.ec !== null && Number(a.ec) > 0.8) flags.push({ el: 'ec', level: 'high', value: Number(a.ec), ref: 0.8, message: 'Source water EC ' + a.ec + ' mS/cm above 0.8' });
    return { flags: flags, basis: 'source-water limits' };
  }
  if (!a.recipe_id) return { flags: flags, basis: 'no recipe to compare with' };
  if (!targetCache[a.recipe_id]) { try { targetCache[a.recipe_id] = (await recipeContent(a.recipe_id)).ppm; } catch (e) { targetCache[a.recipe_id] = {}; } }
  const t = targetCache[a.recipe_id];
  const lo = a.sample_type === 'supply' ? 0.8 : 0.6, hi = a.sample_type === 'supply' ? 1.3 : 2.0;
  ['n_no3', 'p', 'k', 'ca', 'mg', 's', 'fe', 'mn', 'zn', 'b'].forEach(function (e) {
    if (a[e] === null || a[e] === undefined || !t[e]) return;
    const v = Number(a[e]); const pct = Math.round(100 * v / t[e]);
    if (v < lo * t[e]) flags.push({ el: e, level: 'low', value: v, ref: t[e], pct: pct, message: LABEL[e] + ' ' + v + ' mg/L is ' + pct + ' % of the recipe ' + t[e] });
    else if (v > hi * t[e]) flags.push({ el: e, level: 'high', value: v, ref: t[e], pct: pct, message: LABEL[e] + ' ' + v + ' mg/L is ' + pct + ' % of the recipe ' + t[e] });
  });
  if (a.sample_type === 'drain' && a.na !== null && Number(a.na) > 100) flags.push({ el: 'na', level: 'high', value: Number(a.na), ref: 100, message: 'Na ' + a.na + ' mg/L in the drain: flush or refresh the recirculated water' });
  return { flags: flags, targets: t, basis: a.sample_type + ' vs recipe (' + Math.round(lo * 100) + '–' + Math.round(hi * 100) + ' %)' };
}
const NA_SELECT = 'SELECT a.*, g.code AS greenhouse_code, z.code AS zone_code, r.code AS recipe_code, b.batch_no FROM nutrient_analyses a LEFT JOIN greenhouses g ON g.id=a.greenhouse_id LEFT JOIN zones z ON z.id=a.zone_id LEFT JOIN fert_recipes r ON r.id=a.recipe_id LEFT JOIN batches b ON b.id=a.batch_id';
r.get('/nutrient-analyses', requirePerm('irrigation:read'), async function (req) {
  const w = []; const p = [];
  if (req.query.greenhouse_id) { w.push('a.greenhouse_id=?'); p.push(Number(req.query.greenhouse_id)); }
  if (req.query.sample_type) { w.push('a.sample_type=?'); p.push(coerce('sample_type', { type: 'enum', values: schema.SAMPLE_TYPES }, req.query.sample_type)); }
  const rows = await db.query(NA_SELECT + (w.length ? ' WHERE ' + w.join(' AND ') : '') + ' ORDER BY a.sampled_on DESC, a.id DESC LIMIT 300', p);
  const cache = {};
  for (const a of rows) { const ev = await evaluate(a, cache); a.flags = ev.flags; a.basis = ev.basis; }
  return { rows: rows, analytes: AN, labels: LABEL };
});
r.get('/nutrient-analyses/:id', requirePerm('irrigation:read'), async function (req) {
  const a = await db.one(NA_SELECT + ' WHERE a.id=?', [req.params.id]); if (!a) throw notFound();
  Object.assign(a, await evaluate(a, {}));
  return a;
});
function analysisBody(b, partial) {
  const d = {}; const set = function (k, spec) { if (!partial || b[k] !== undefined) d[k] = coerce(k, spec, b[k]); };
  set('sampled_on', { type: 'date', required: !partial }); set('sample_type', { type: 'enum', required: !partial, values: schema.SAMPLE_TYPES });
  set('greenhouse_id', { type: 'int' }); set('zone_id', { type: 'int' }); set('recipe_id', { type: 'int' }); set('batch_id', { type: 'int' }); set('lab', { type: 'string', max: 120 });
  set('ec', { type: 'number', min: 0, max: 50 }); set('ph', { type: 'number', min: 0, max: 14 }); set('notes', { type: 'string', max: 255 });
  AN.forEach(function (e) { set(e, { type: 'number', min: 0, max: 100000 }); });
  if (d.sampled_on && d.sampled_on > db.today()) throw bad('The sample date cannot be in the future', { field: 'sampled_on' });
  return d;
}
async function alertAnalysis(id) {
  const a = await db.one(NA_SELECT + ' WHERE a.id=?', [id]);
  const ev = await evaluate(a, {}); const low = ev.flags.filter(function (f) { return f.level === 'low'; }); const high = ev.flags.filter(function (f) { return f.level === 'high'; });
  if ((low.length || high.length) && !a.alert_sent) {
    const where = (a.greenhouse_code || '') + (a.zone_code ? '/' + a.zone_code : '');
    if (low.length) await event(a.greenhouse_id, 'warning', 'Nutrient deficiency risk ' + where + ' (' + a.sample_type + ' ' + a.analysis_no + '): ' + low.map(function (f) { return f.message; }).join('; '), '营养缺乏风险 ' + where + '（' + a.analysis_no + '）：' + low.map(function (f) { return LABEL[f.el]; }).join('、') + ' 偏低');
    if (high.length) await event(a.greenhouse_id, 'info', 'Nutrient excess ' + where + ' (' + a.sample_type + ' ' + a.analysis_no + '): ' + high.map(function (f) { return f.message; }).join('; '), '营养过量 ' + where + '（' + a.analysis_no + '）：' + high.map(function (f) { return LABEL[f.el] || f.el; }).join('、') + ' 偏高');
    await db.query('UPDATE nutrient_analyses SET alert_sent=1 WHERE id=?', [id]);
  }
  return ev;
}
r.post('/nutrient-analyses', requirePerm('irrigation:write'), async function (req) {
  const d = analysisBody(req.body || {}, false); d.created_by = req.user.id;
  if (d.sample_type !== 'water' && d.sample_type !== 'leaf' && !d.greenhouse_id) throw bad('Choose the greenhouse the sample comes from', { field: 'greenhouse_id' });
  d.analysis_no = await nextDocNo(db.query, 'nutrient_analyses', 'analysis_no', 'NA-' + d.sampled_on.slice(0, 4) + '-');
  const cols = Object.keys(d);
  const ins = await db.query('INSERT INTO nutrient_analyses (' + cols.join(',') + ') VALUES (' + ph(cols.length) + ')', cols.map(function (k) { return d[k]; }));
  const ev = await alertAnalysis(ins.insertId);
  await audit(req, 'create', 'nutrient_analyses', ins.insertId, { analysis_no: d.analysis_no });
  return { id: ins.insertId, analysis_no: d.analysis_no, flags: ev.flags };
});
r.put('/nutrient-analyses/:id', requirePerm('irrigation:write'), async function (req) {
  const a = await db.one('SELECT id FROM nutrient_analyses WHERE id=?', [req.params.id]); if (!a) throw notFound();
  const d = analysisBody(req.body || {}, true); delete d.sample_type; const cols = Object.keys(d);
  if (cols.length) await db.query('UPDATE nutrient_analyses SET ' + cols.map(function (c) { return c + '=?'; }).join(',') + ', alert_sent=0 WHERE id=?', cols.map(function (c) { return d[c]; }).concat([a.id]));
  const ev = await alertAnalysis(a.id);
  await audit(req, 'update', 'nutrient_analyses', a.id, d);
  return { ok: true, flags: ev.flags };
});
r.del('/nutrient-analyses/:id', requirePerm('irrigation:write'), async function (req) {
  const a = await db.one('SELECT id FROM nutrient_analyses WHERE id=?', [req.params.id]); if (!a) throw notFound();
  await db.query('DELETE FROM nutrient_analyses WHERE id=?', [a.id]); await audit(req, 'delete', 'nutrient_analyses', a.id, null);
  return { ok: true };
});

// ------------------------------------------------------------------ nutrient- and water-use efficiency
/** Per greenhouse in the period: nutrients applied by dosed runs (stock litres × recipe content), water, yield harvested, and the ratios. */
r.get('/fertigation/efficiency', requirePerm('irrigation:read'), async function (req) {
  const to = coerce('to', { type: 'date' }, req.query.to) || db.today();
  const from = coerce('from', { type: 'date' }, req.query.from) || addDays(to, -90);
  if (from > to) throw bad('from is after to', { field: 'from' });
  const ghs = await db.query('SELECT id, code, name, area_m2 FROM greenhouses ORDER BY code');
  const runs = await db.query("SELECT f.greenhouse_id, f.recipe_id, SUM(f.stock_a_l) AS a, SUM(f.stock_b_l) AS b, COUNT(*) AS n FROM fert_runs f WHERE f.status IN ('completed','aborted') AND f.recipe_id IS NOT NULL AND f.started_at BETWEEN ? AND ? GROUP BY f.greenhouse_id, f.recipe_id", [from, to + ' 23:59:59']);
  const water = await db.query("SELECT greenhouse_id, SUM(water_l) AS w, SUM(nutrient_a_l) AS a, COUNT(*) AS n, SUM(recipe_id IS NULL AND nutrient_a_l > 0) AS plain FROM irrigation_runs WHERE status IN ('completed','aborted') AND run_date BETWEEN ? AND ? GROUP BY greenhouse_id", [from, to]);
  const yields = await db.query('SELECT b.greenhouse_id, SUM(h.quantity_kg) AS kg FROM harvest_records h JOIN batches b ON b.id=h.batch_id WHERE h.harvested_on BETWEEN ? AND ? GROUP BY b.greenhouse_id', [from, to]);
  const cache = {};
  for (const x of runs) if (!cache[x.recipe_id]) cache[x.recipe_id] = (await recipeContent(x.recipe_id)).stock_kg_per_l;
  const rows = ghs.map(function (g) {
    const kg = {}; ['n', 'p', 'k', 'ca', 'mg'].forEach(function (e) { kg[e] = 0; });
    let dosed = 0;
    runs.filter(function (x) { return x.greenhouse_id === g.id; }).forEach(function (x) {
      const s = cache[x.recipe_id]; dosed += Number(x.n);
      const add = function (e, v) { kg[e] += v; };
      add('n', Number(x.a) * (s.A.n_no3 + s.A.n_nh4) + Number(x.b) * (s.B.n_no3 + s.B.n_nh4));
      ['p', 'k', 'ca', 'mg'].forEach(function (e) { add(e, Number(x.a) * s.A[e] + Number(x.b) * s.B[e]); });
    });
    const w = water.filter(function (x) { return x.greenhouse_id === g.id; })[0] || {}; const y = yields.filter(function (x) { return x.greenhouse_id === g.id; })[0] || {};
    const yk = Number(y.kg || 0); const wl = Number(w.w || 0);
    return {
      greenhouse_id: g.id, code: g.code, name: g.name, runs: Number(w.n || 0), dosed_runs: dosed, plain_runs: Number(w.plain || 0),
      water_m3: r2(wl / 1000), water_l_m2: g.area_m2 ? r1(wl / Number(g.area_m2)) : null, yield_kg: r1(yk),
      n_kg: r2(kg.n), p_kg: r2(kg.p), k_kg: r2(kg.k), ca_kg: r2(kg.ca), mg_kg: r2(kg.mg),
      yield_per_kg_n: kg.n > 0 && yk ? r1(yk / kg.n) : null, g_n_per_kg: kg.n > 0 && yk ? r2(kg.n * 1000 / yk) : null, water_l_per_kg: wl && yk ? r1(wl / yk) : null
    };
  });
  return { from: from, to: to, rows: rows, note: 'Nutrients from runs dosed with a recipe (stock litres × recipe content; acid not counted). Runs with plain A/B volumes and no recipe add water but no nutrients. Yield is the harvest recorded in the period, so short periods compare crops at different stages.' };
});

// ------------------------------------------------------------------ irrigation performance
/** Per zone: runs, planned against delivered water, abnormal runs (more than ±tolerance from plan), water per m² and per kg. */
r.get('/irrigation-performance', requirePerm('irrigation:read'), async function (req) {
  const to = coerce('to', { type: 'date' }, req.query.to) || db.today();
  const from = coerce('from', { type: 'date' }, req.query.from) || addDays(to, -30);
  if (from > to) throw bad('from is after to', { field: 'from' });
  const tol = await setting('irrigation.deviation_pct', 25);
  const p = [from, to]; let gw = '';
  if (req.query.greenhouse_id) { gw = ' AND r.greenhouse_id=?'; p.push(Number(req.query.greenhouse_id)); }
  const runs = await db.query("SELECT r.id, r.greenhouse_id, r.zone_id, r.run_date, r.started_at, r.status, r.water_l, r.planned_duration_min, r.trigger_type, r.abort_reason, r.decision, pl.flow_l_per_min, g.code AS greenhouse_code, z.code AS zone_code, z.area_m2, z.irrigation_method FROM irrigation_runs r JOIN greenhouses g ON g.id=r.greenhouse_id LEFT JOIN zones z ON z.id=r.zone_id LEFT JOIN irrigation_plans pl ON pl.id=r.plan_id WHERE r.run_date BETWEEN ? AND ?" + gw + ' ORDER BY r.run_date, r.id', p);
  const yields = await db.query('SELECT b.zone_id, SUM(h.quantity_kg) AS kg FROM harvest_records h JOIN batches b ON b.id=h.batch_id WHERE h.harvested_on BETWEEN ? AND ? AND b.zone_id IS NOT NULL GROUP BY b.zone_id', [from, to]);
  const days = Math.max(1, Math.round((new Date(to) - new Date(from)) / 864e5) + 1);
  const by = {}; const abnormal = [];
  runs.forEach(function (x) {
    const k = x.greenhouse_id + ':' + (x.zone_id || 0);
    const z = by[k] = by[k] || { greenhouse_id: x.greenhouse_id, zone_id: x.zone_id, greenhouse_code: x.greenhouse_code, zone_code: x.zone_code, irrigation_method: x.irrigation_method, area_m2: x.area_m2 ? Number(x.area_m2) : null, runs: 0, completed: 0, aborted: 0, skipped: 0, manual: 0, water_l: 0, planned_l: 0, abnormal: 0 };
    z.runs++; if (x.status === 'completed') z.completed++; else if (x.status === 'aborted') z.aborted++; else if (x.status === 'skipped') z.skipped++;
    if (x.trigger_type === 'manual') z.manual++;
    if (x.status === 'skipped' || x.status === 'running') return;
    const planned = Number(x.planned_duration_min || 0) * Number(x.flow_l_per_min || 20); const got = Number(x.water_l || 0);
    z.water_l += got; z.planned_l += planned;
    if (planned > 0 && x.status === 'completed') {
      const dev = Math.round(100 * (got - planned) / planned);
      if (Math.abs(dev) > tol) { z.abnormal++; abnormal.push({ id: x.id, run_date: d10(x.run_date), started_at: x.started_at, greenhouse_code: x.greenhouse_code, zone_code: x.zone_code, planned_l: r1(planned), water_l: r1(got), deviation_pct: dev, hint: dev > 0 ? 'More water than planned: check for a stuck valve, burst line or wrong flow setting' : 'Less water than planned: check for blocked drippers, filters or low pressure' }); }
    }
    if (x.status === 'aborted') abnormal.push({ id: x.id, run_date: d10(x.run_date), started_at: x.started_at, greenhouse_code: x.greenhouse_code, zone_code: x.zone_code, planned_l: r1(planned), water_l: r1(got), deviation_pct: planned ? Math.round(100 * (got - planned) / planned) : null, hint: 'Aborted: ' + (x.abort_reason || 'no reason recorded') });
  });
  const rows = Object.keys(by).map(function (k) {
    const z = by[k]; const y = yields.filter(function (x) { return x.zone_id === z.zone_id; })[0];
    return Object.assign(z, { water_l: r1(z.water_l), planned_l: r1(z.planned_l), delivered_pct: z.planned_l ? r1(100 * z.water_l / z.planned_l) : null, l_per_m2_day: z.area_m2 ? r2(z.water_l / z.area_m2 / days) : null, yield_kg: y ? r1(y.kg) : null, l_per_kg: y && Number(y.kg) ? r1(z.water_l / Number(y.kg)) : null, completion_pct: z.runs - z.skipped ? r1(100 * z.completed / (z.runs - z.skipped)) : null });
  }).sort(function (a, b) { return (a.greenhouse_code + (a.zone_code || '')).localeCompare(b.greenhouse_code + (b.zone_code || '')); });
  const daily = {}; runs.forEach(function (x) { if (x.status === 'skipped') return; const d = d10(x.run_date); daily[d] = (daily[d] || 0) + Number(x.water_l || 0); });
  return { from: from, to: to, days: days, tolerance_pct: tol, rows: rows, abnormal: abnormal.sort(function (a, b) { return a.run_date < b.run_date ? 1 : -1; }).slice(0, 200), daily: Object.keys(daily).sort().map(function (d) { return { date: d, water_l: r1(daily[d]) }; }) };
});

// ------------------------------------------------------------------ substrate and root zone
const RZ_SELECT = 'SELECT c.*, g.code AS greenhouse_code, z.code AS zone_code, b.code AS bed_code, u.username AS recorded_by_name FROM root_zone_checks c JOIN greenhouses g ON g.id=c.greenhouse_id LEFT JOIN zones z ON z.id=c.zone_id LEFT JOIN growing_beds b ON b.id=c.bed_id LEFT JOIN users u ON u.id=c.recorded_by';
async function rzLimits() { return { drain_min: await setting('substrate.drain_min_pct', 20), drain_max: await setting('substrate.drain_max_pct', 40), ec_rise: await setting('substrate.drain_ec_rise', 1.0), ph_drift: await setting('substrate.drain_ph_drift', 0.8) }; }
function rzFlags(c, lim) {
  const f = [];
  c.drain_pct = c.supply_ml && c.drain_ml !== null ? r1(100 * Number(c.drain_ml) / Number(c.supply_ml)) : null;
  c.ec_rise = c.supply_ec !== null && c.drain_ec !== null ? r2(Number(c.drain_ec) - Number(c.supply_ec)) : null;
  if (c.drain_pct !== null && c.drain_pct < lim.drain_min) f.push({ key: 'drain_low', message: 'Drain ' + c.drain_pct + ' % below ' + lim.drain_min + ' %: salts build up — water longer or more often' });
  if (c.drain_pct !== null && c.drain_pct > lim.drain_max) f.push({ key: 'drain_high', message: 'Drain ' + c.drain_pct + ' % above ' + lim.drain_max + ' %: water and nutrients wasted' });
  if (c.ec_rise !== null && c.ec_rise > lim.ec_rise) f.push({ key: 'salinity', message: 'Drain EC ' + c.drain_ec + ' is ' + c.ec_rise + ' above supply: salinity rising in the root zone' });
  if (c.supply_ph !== null && c.drain_ph !== null && Math.abs(Number(c.drain_ph) - Number(c.supply_ph)) > lim.ph_drift) f.push({ key: 'ph_drift', message: 'Drain pH ' + c.drain_ph + ' drifts from supply ' + c.supply_ph });
  if (c.root_temp_c !== null && (Number(c.root_temp_c) < 15 || Number(c.root_temp_c) > 26)) f.push({ key: 'root_temp', message: 'Root-zone temperature ' + c.root_temp_c + ' °C outside 15–26 °C' });
  c.flags = f; return c;
}
r.get('/root-zone-checks', requirePerm('irrigation:read'), async function (req) {
  const w = []; const p = [];
  if (req.query.greenhouse_id) { w.push('c.greenhouse_id=?'); p.push(Number(req.query.greenhouse_id)); }
  if (req.query.zone_id) { w.push('c.zone_id=?'); p.push(Number(req.query.zone_id)); }
  const lim = await rzLimits();
  const rows = (await db.query(RZ_SELECT + (w.length ? ' WHERE ' + w.join(' AND ') : '') + ' ORDER BY c.checked_at DESC, c.id DESC LIMIT 400', p)).map(function (c) { return rzFlags(c, lim); });
  return { rows: rows, limits: lim };
});
r.post('/root-zone-checks', requirePerm('irrigation:write'), async function (req) {
  const b = req.body || {};
  const d = {
    checked_at: coerce('checked_at', { type: 'datetime' }, b.checked_at) || db.now(), greenhouse_id: coerce('greenhouse_id', { type: 'int', required: true }, b.greenhouse_id),
    zone_id: coerce('zone_id', { type: 'int' }, b.zone_id), bed_id: coerce('bed_id', { type: 'int' }, b.bed_id),
    supply_ml: coerce('supply_ml', { type: 'number', min: 0, max: 100000 }, b.supply_ml), drain_ml: coerce('drain_ml', { type: 'number', min: 0, max: 100000 }, b.drain_ml),
    supply_ec: coerce('supply_ec', { type: 'number', min: 0, max: 20 }, b.supply_ec), drain_ec: coerce('drain_ec', { type: 'number', min: 0, max: 30 }, b.drain_ec),
    supply_ph: coerce('supply_ph', { type: 'number', min: 0, max: 14 }, b.supply_ph), drain_ph: coerce('drain_ph', { type: 'number', min: 0, max: 14 }, b.drain_ph),
    moisture_pct: coerce('moisture_pct', { type: 'number', min: 0, max: 100 }, b.moisture_pct), root_temp_c: coerce('root_temp_c', { type: 'number', min: -5, max: 50 }, b.root_temp_c),
    notes: coerce('notes', { type: 'string', max: 255 }, b.notes), recorded_by: req.user.id
  };
  if (d.checked_at > db.now()) throw bad('The time cannot be in the future', { field: 'checked_at' });
  if (d.drain_ml !== null && d.supply_ml === null) throw bad('Enter the supply volume with the drain volume', { field: 'supply_ml' });
  if (d.drain_ml !== null && d.supply_ml !== null && d.drain_ml > d.supply_ml) throw bad('The drain cannot exceed the supply', { field: 'drain_ml' });
  if (d.zone_id) { const z = await db.one('SELECT greenhouse_id FROM zones WHERE id=?', [d.zone_id]); if (!z || z.greenhouse_id !== d.greenhouse_id) throw bad('The zone is not in this greenhouse', { field: 'zone_id' }); }
  if (d.bed_id) { const bd = await db.one('SELECT greenhouse_id, zone_id FROM growing_beds WHERE id=?', [d.bed_id]); if (!bd || bd.greenhouse_id !== d.greenhouse_id) throw bad('The bed is not in this greenhouse', { field: 'bed_id' }); if (!d.zone_id) d.zone_id = bd.zone_id; }
  const cols = Object.keys(d);
  const ins = await db.query('INSERT INTO root_zone_checks (' + cols.join(',') + ') VALUES (' + ph(cols.length) + ')', cols.map(function (k) { return d[k]; }));
  const c = rzFlags(await db.one(RZ_SELECT + ' WHERE c.id=?', [ins.insertId]), await rzLimits());
  const salt = c.flags.filter(function (f) { return f.key === 'salinity' || f.key === 'drain_low'; });
  if (salt.length) await event(d.greenhouse_id, 'warning', 'Root zone ' + c.greenhouse_code + (c.zone_code ? '/' + c.zone_code : '') + ': ' + salt.map(function (f) { return f.message; }).join('; '), '根区 ' + c.greenhouse_code + (c.zone_code ? '/' + c.zone_code : '') + '：盐分累积风险（回液 EC 偏高或回液率偏低）');
  await audit(req, 'create', 'root_zone_checks', ins.insertId, d);
  return { id: ins.insertId, drain_pct: c.drain_pct, ec_rise: c.ec_rise, flags: c.flags };
});
r.del('/root-zone-checks/:id', requirePerm('irrigation:write'), async function (req) {
  const c = await db.one('SELECT id FROM root_zone_checks WHERE id=?', [req.params.id]); if (!c) throw notFound();
  await db.query('DELETE FROM root_zone_checks WHERE id=?', [c.id]); await audit(req, 'delete', 'root_zone_checks', c.id, null);
  return { ok: true };
});

/** Soil test flags: pH, salinity (ECe), organic matter, sodium, P and K. */
function soilFlags(t) {
  const f = []; const n = function (k) { return t[k] === null || t[k] === undefined ? null : Number(t[k]); };
  if (n('ph') !== null && n('ph') < 5.5) f.push({ key: 'acid', message: 'pH ' + t.ph + ': acidic, consider liming' });
  if (n('ph') !== null && n('ph') > 7.8) f.push({ key: 'alkaline', message: 'pH ' + t.ph + ': alkaline, iron and manganese less available' });
  if (n('ec_e') !== null && n('ec_e') >= 4) f.push({ key: 'saline', level: 'high', message: 'ECe ' + t.ec_e + ' dS/m: saline, leach before planting' });
  else if (n('ec_e') !== null && n('ec_e') >= 2) f.push({ key: 'slightly_saline', message: 'ECe ' + t.ec_e + ' dS/m: slightly saline, sensitive crops affected' });
  if (n('om_pct') !== null && n('om_pct') < 2) f.push({ key: 'low_om', message: 'Organic matter ' + t.om_pct + ' % is low' });
  if (n('na_mg_kg') !== null && n('na_mg_kg') > 230) f.push({ key: 'sodium', message: 'Na ' + t.na_mg_kg + ' mg/kg high: structure and salinity risk' });
  if (n('p_mg_kg') !== null && n('p_mg_kg') < 15) f.push({ key: 'low_p', message: 'P ' + t.p_mg_kg + ' mg/kg low' });
  if (n('k_mg_kg') !== null && n('k_mg_kg') < 100) f.push({ key: 'low_k', message: 'K ' + t.k_mg_kg + ' mg/kg low' });
  t.flags = f; return t;
}
const ST_SELECT = 'SELECT t.*, g.code AS greenhouse_code, z.code AS zone_code, b.code AS bed_code FROM soil_tests t JOIN greenhouses g ON g.id=t.greenhouse_id LEFT JOIN zones z ON z.id=t.zone_id LEFT JOIN growing_beds b ON b.id=t.bed_id';
const ST_NUM = ['depth_cm', 'ph', 'ec_e', 'om_pct', 'n_mg_kg', 'p_mg_kg', 'k_mg_kg', 'ca_mg_kg', 'mg_mg_kg', 'na_mg_kg', 'cl_mg_kg', 'cec'];
r.get('/soil-tests', requirePerm('irrigation:read'), async function (req) {
  const w = []; const p = [];
  if (req.query.greenhouse_id) { w.push('t.greenhouse_id=?'); p.push(Number(req.query.greenhouse_id)); }
  return { rows: (await db.query(ST_SELECT + (w.length ? ' WHERE ' + w.join(' AND ') : '') + ' ORDER BY t.sampled_on DESC, t.id DESC LIMIT 300', p)).map(soilFlags) };
});
r.get('/soil-tests/:id', requirePerm('irrigation:read'), async function (req) { const t = await db.one(ST_SELECT + ' WHERE t.id=?', [req.params.id]); if (!t) throw notFound(); return soilFlags(t); });
function soilBody(b, partial) {
  const d = {}; const set = function (k, spec) { if (!partial || b[k] !== undefined) d[k] = coerce(k, spec, b[k]); };
  set('sampled_on', { type: 'date', required: !partial }); set('greenhouse_id', { type: 'int', required: !partial }); set('zone_id', { type: 'int' }); set('bed_id', { type: 'int' });
  set('lab', { type: 'string', max: 120 }); set('texture', { type: 'string', max: 40 }); set('notes', { type: 'string', max: 255 });
  ST_NUM.forEach(function (k) { set(k, { type: 'number', min: 0, max: k === 'ph' ? 14 : 100000 }); });
  if (d.sampled_on && d.sampled_on > db.today()) throw bad('The sample date cannot be in the future', { field: 'sampled_on' });
  return d;
}
r.post('/soil-tests', requirePerm('irrigation:write'), async function (req) {
  const d = soilBody(req.body || {}, false); d.created_by = req.user.id;
  if (d.bed_id) { const bd = await db.one('SELECT greenhouse_id, zone_id FROM growing_beds WHERE id=?', [d.bed_id]); if (!bd || bd.greenhouse_id !== d.greenhouse_id) throw bad('The bed is not in this greenhouse', { field: 'bed_id' }); if (!d.zone_id) d.zone_id = bd.zone_id; }
  d.test_no = await nextDocNo(db.query, 'soil_tests', 'test_no', 'ST-' + d.sampled_on.slice(0, 4) + '-');
  const cols = Object.keys(d);
  const ins = await db.query('INSERT INTO soil_tests (' + cols.join(',') + ') VALUES (' + ph(cols.length) + ')', cols.map(function (k) { return d[k]; }));
  const t = soilFlags(await db.one(ST_SELECT + ' WHERE t.id=?', [ins.insertId]));
  if (t.flags.some(function (f) { return f.key === 'saline' || f.key === 'sodium'; })) await event(d.greenhouse_id, 'warning', 'Soil test ' + t.test_no + ' ' + t.greenhouse_code + (t.bed_code ? '/' + t.bed_code : '') + ': ' + t.flags.map(function (f) { return f.message; }).join('; '), '土壤检测 ' + t.test_no + '：盐分或钠含量偏高');
  await audit(req, 'create', 'soil_tests', ins.insertId, { test_no: d.test_no });
  return { id: ins.insertId, test_no: d.test_no, flags: t.flags };
});
r.put('/soil-tests/:id', requirePerm('irrigation:write'), async function (req) {
  const t = await db.one('SELECT id FROM soil_tests WHERE id=?', [req.params.id]); if (!t) throw notFound();
  const d = soilBody(req.body || {}, true); const cols = Object.keys(d);
  if (cols.length) await db.query('UPDATE soil_tests SET ' + cols.map(function (c) { return c + '=?'; }).join(',') + ' WHERE id=?', cols.map(function (c) { return d[c]; }).concat([t.id]));
  await audit(req, 'update', 'soil_tests', t.id, d);
  return { ok: true };
});
r.del('/soil-tests/:id', requirePerm('irrigation:write'), async function (req) {
  const t = await db.one('SELECT id FROM soil_tests WHERE id=?', [req.params.id]); if (!t) throw notFound();
  await db.query('DELETE FROM soil_tests WHERE id=?', [t.id]); await audit(req, 'delete', 'soil_tests', t.id, null);
  return { ok: true };
});

/** Replace the substrate of one or more beds (records the history and sets the beds' medium and install date). */
r.post('/substrate/changes', requirePerm('greenhouse:write'), async function (req) {
  const b = req.body || {};
  const ids = Array.isArray(b.bed_ids) ? b.bed_ids.map(Number).filter(function (x) { return x > 0; }) : [];
  if (!ids.length) throw bad('Choose at least one bed', { field: 'bed_ids' });
  const on = coerce('changed_on', { type: 'date' }, b.changed_on) || db.today();
  if (on > db.today()) throw bad('The date cannot be in the future', { field: 'changed_on' });
  const nt = await db.one("SELECT * FROM substrate_types WHERE id=? AND status='active'", [coerce('new_type_id', { type: 'int', required: true }, b.new_type_id)]);
  if (!nt) throw bad('Unknown or inactive substrate', { field: 'new_type_id' });
  const reason = coerce('reason', { type: 'enum', values: ['end_of_life', 'disease', 'crop_change', 'damage', 'trial', 'other'] }, b.reason) || 'end_of_life';
  const cost = coerce('cost', { type: 'number', min: 0 }, b.cost); const notes = coerce('notes', { type: 'string', max: 255 }, b.notes);
  await db.transaction(async function (c) {
    const beds = await c.query('SELECT * FROM growing_beds WHERE id IN (' + ph(ids.length) + ') FOR UPDATE', ids);
    if (beds.length !== ids.length) throw bad('Unknown bed in the list', { field: 'bed_ids' });
    const busy = await c.query('SELECT gb.code FROM planting_records pr JOIN growing_beds gb ON gb.id=pr.bed_id WHERE pr.bed_id IN (' + ph(ids.length) + ') AND pr.removed_on IS NULL', ids);
    if (busy.length) throw conflict('Bed ' + busy.map(function (x) { return x.code; }).join(', ') + ' still has a crop; end the planting first');
    for (const bd of beds) {
      await c.query('INSERT INTO substrate_changes (bed_id, changed_on, old_type_id, new_type_id, reason, cost, notes, recorded_by) VALUES (?,?,?,?,?,?,?,?)', [bd.id, on, bd.substrate_type_id, nt.id, reason, cost === null ? null : Math.round(cost / beds.length * 100) / 100, notes, req.user.id]);
      await c.query('UPDATE growing_beds SET substrate_type_id=?, substrate=?, substrate_installed_on=? WHERE id=?', [nt.id, nt.name.slice(0, 60), on, bd.id]);
    }
  });
  await audit(req, 'substrate_change', 'growing_beds', null, { beds: ids, new_type: nt.code, reason: reason });
  return { ok: true, beds: ids.length };
});
r.get('/substrate/changes', requirePerm('greenhouse:read'), async function (req) {
  const w = []; const p = [];
  if (req.query.greenhouse_id) { w.push('b.greenhouse_id=?'); p.push(Number(req.query.greenhouse_id)); }
  if (req.query.bed_id) { w.push('s.bed_id=?'); p.push(Number(req.query.bed_id)); }
  return { rows: await db.query('SELECT s.*, b.code AS bed_code, g.code AS greenhouse_code, ot.name AS old_type, nt.name AS new_type, u.username AS recorded_by_name FROM substrate_changes s JOIN growing_beds b ON b.id=s.bed_id JOIN greenhouses g ON g.id=b.greenhouse_id LEFT JOIN substrate_types ot ON ot.id=s.old_type_id JOIN substrate_types nt ON nt.id=s.new_type_id LEFT JOIN users u ON u.id=s.recorded_by' + (w.length ? ' WHERE ' + w.join(' AND ') : '') + ' ORDER BY s.changed_on DESC, s.id DESC LIMIT 300', p) };
});

/** Root zone of a greenhouse: per zone the media in its beds and their age, latest drain check, latest soil test, live root-zone sensors. */
r.get('/substrate/overview', requirePerm('irrigation:read'), async function (req) {
  const gid = coerce('greenhouse_id', { type: 'int', required: true }, req.query.greenhouse_id);
  const g = await db.one('SELECT id, code, name FROM greenhouses WHERE id=?', [gid]); if (!g) throw notFound('Greenhouse not found');
  const today = db.today(); const lim = await rzLimits();
  const zones = await db.query("SELECT id, code, name, zone_type, area_m2, irrigation_method FROM zones WHERE greenhouse_id=? AND zone_type IN ('production','nursery') ORDER BY code", [gid]);
  const beds = await db.query('SELECT b.id, b.code, b.zone_id, b.status, b.substrate, b.substrate_installed_on, (SELECT bt.batch_no FROM planting_records pr JOIN batches bt ON bt.id=pr.batch_id WHERE pr.bed_id=b.id AND pr.removed_on IS NULL LIMIT 1) AS current_batch_no, t.id AS type_id, t.code AS type_code, t.name AS type_name, t.kind, t.whc_pct, t.afp_pct, t.lifespan_days FROM growing_beds b LEFT JOIN substrate_types t ON t.id=b.substrate_type_id WHERE b.greenhouse_id=? ORDER BY b.code', [gid]);
  const checks = (await db.query(RZ_SELECT + ' WHERE c.greenhouse_id=? AND c.checked_at >= ? ORDER BY c.checked_at DESC', [gid, addDays(today, -30)])).map(function (c) { return rzFlags(c, lim); });
  const tests = (await db.query(ST_SELECT + ' WHERE t.greenhouse_id=? ORDER BY t.sampled_on DESC', [gid])).map(soilFlags);
  const metrics = ['soil_moisture', 'root_temperature', 'supply_ec', 'drain_ec', 'supply_ph', 'drain_ph'];
  const live = await db.query('SELECT s.metric, s.value, s.unit, s.recorded_at, s.source FROM sensor_readings s JOIN (SELECT metric, MAX(id) AS id FROM sensor_readings WHERE greenhouse_id=? AND metric IN (' + ph(metrics.length) + ') AND recorded_at >= DATE_SUB(NOW(), INTERVAL 1 DAY) GROUP BY metric) m ON m.id=s.id', [gid].concat(metrics));
  const liveMap = live.reduce(function (o, l) { o[l.metric] = { value: Math.round(Number(l.value) * 100) / 100, unit: l.unit, at: l.recorded_at, source: l.source }; return o; }, {});
  const out = zones.map(function (z) {
    const zb = beds.filter(function (b) { return b.zone_id === z.id; });
    const media = {}; let due = 0; let soon = 0;
    zb.forEach(function (b) {
      b.age_days = b.substrate_installed_on ? Math.round((new Date(today) - new Date(d10(b.substrate_installed_on))) / 864e5) : null;
      b.due = b.lifespan_days && b.age_days !== null ? b.age_days >= Number(b.lifespan_days) : false; if (b.due) due++;
      b.due_soon = !b.due && b.lifespan_days && b.age_days !== null ? b.age_days >= Number(b.lifespan_days) - 60 : false; if (b.due_soon) soon++;
      const k = b.type_name || b.substrate || '—'; media[k] = (media[k] || 0) + 1;
    });
    const zc = checks.filter(function (c) { return c.zone_id === z.id; });
    const avg = function (k) { const v = zc.slice(0, 5).map(function (c) { return c[k]; }).filter(function (x) { return x !== null && x !== undefined; }).map(Number); return v.length ? v.reduce(function (a, x) { return a + x; }, 0) / v.length : null; };
    return {
      zone_id: z.id, code: z.code, name: z.name, zone_type: z.zone_type, area_m2: z.area_m2, irrigation_method: z.irrigation_method, beds: zb.length,
      media: Object.keys(media).map(function (k) { return { name: k, beds: media[k] }; }), replacement_due: due, replacement_soon: soon,
      oldest_days: zb.reduce(function (m, b) { return b.age_days !== null && b.age_days > m ? b.age_days : m; }, 0) || null,
      lifespan_days: zb.reduce(function (m, b) { return b.lifespan_days ? Math.max(m, Number(b.lifespan_days)) : m; }, 0) || null,
      last_check: zc[0] || null, checks_30d: zc.length, drain_pct_avg: r1(avg('drain_pct')), ec_rise_avg: r2(avg('ec_rise')),
      trend: zc.slice(0, 10).reverse().map(function (c) { return { at: c.checked_at, drain_pct: c.drain_pct, drain_ec: c.drain_ec === null ? null : Number(c.drain_ec), supply_ec: c.supply_ec === null ? null : Number(c.supply_ec) }; }),
      last_soil_test: tests.filter(function (t) { return t.zone_id === z.id; })[0] || null,
      live: liveMap
    };
  });
  // measured drain % per day from drain meters (resource_usage 'drain_l', lib/meterAccounting.js) vs irrigation water
  const dm = await db.query("SELECT DATE_FORMAT(u.usage_date, '%Y-%m-%d') AS day, u.amount AS drain_l, (SELECT SUM(r.water_l) FROM irrigation_runs r WHERE r.greenhouse_id=u.greenhouse_id AND r.run_date=u.usage_date AND r.status IN ('completed','aborted','running')) AS water_l FROM resource_usage u WHERE u.greenhouse_id=? AND u.resource='drain_l' AND u.usage_date >= ? ORDER BY u.usage_date", [gid, addDays(today, -14)]);
  const drainMeter = dm.map(function (x) { const w = Number(x.water_l || 0); return { day: x.day, drain_l: r1(Number(x.drain_l)), water_l: r1(w), drain_pct: w > 0 ? r1(100 * Number(x.drain_l) / w) : null, flag: w > 0 ? (100 * Number(x.drain_l) / w < lim.drain_min ? 'low' : 100 * Number(x.drain_l) / w > lim.drain_max ? 'high' : 'ok') : null }; });
  return { greenhouse: g, limits: lim, zones: out, drain_meter: drainMeter, beds: beds, due: beds.filter(function (b) { return b.due || b.due_soon; }).map(function (b) { return { id: b.id, code: b.code, zone_id: b.zone_id, type: b.type_name, age_days: b.age_days, lifespan_days: b.lifespan_days, overdue: b.due }; }) };
});

module.exports = { router: r, recipeContent: recipeContent };
