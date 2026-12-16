'use strict';
/**
 * Local AI API: yield forecasting, pest & disease risk, crop growth, the scouting log, the model registry
 * (retrain = "re-study", activate/rollback) and the self-learning job. Logic lives in lib/ai.js and lib/ml.js.
 */
const { Router, bad, notFound } = require('../lib/http');
const { requirePerm, audit, can } = require('../lib/auth');
const { mount, coerce } = require('../lib/resource');
const ai = require('../lib/ai');
const engine = require('../cps/engine');
const db = require('../db');

const r = new Router();
const ymd = function (v) { return v ? (v instanceof Date ? db.formatDate(v) : String(v)).slice(0, 10) : null; };
const slim = function (m) { if (!m) return null; const o = ai.parseModel(m); delete o.model; return o; };

r.get('/ai/overview', requirePerm('ai:read'), async function () {
  const models = await db.query("SELECT id, kind, version, algorithm, status, trigger_type, reason, n_train, n_test, metrics, data_from, data_to, demo_data, trained_at, activated_at FROM ml_models WHERE status='active' ORDER BY kind");
  const counts = await db.one("SELECT (SELECT COUNT(*) FROM climate_daily) AS climate_days, (SELECT MIN(day) FROM climate_daily) AS climate_from, (SELECT COUNT(*) FROM scouting_records) AS scouting, " +
    "(SELECT COUNT(*) FROM batches WHERE status='completed' AND yield_kg > 0 AND area_m2 > 0) AS harvests, (SELECT COUNT(*) FROM ml_models) AS versions");
  const events = await db.query("SELECT severity, message_en, message_zh, created_at FROM events WHERE category='ai' ORDER BY id DESC LIMIT 8");
  return { models: models.map(slim), counts: counts, settings: await ai.settingsAi(), events: events, pests: (await ai.loadPests()).map(function (p) { return { code: p.code, en: p.en, zh: p.zh, kind: p.kind }; }) };
});

/* ---------------- Yield ---------------- */
r.get('/ai/yield', requirePerm('ai:read'), async function () {
  const p = await ai.predictYield();
  return { model: slim(p.model), rows: p.rows, live: await ai.yieldLive(p.model) };
});
r.post('/ai/yield/train', requirePerm('ai:write'), async function (req) {
  const b = req.body || {};
  const res = await ai.trainYield({ trigger: 'manual', userId: req.user.id, reason: b.reason ? String(b.reason) : 'manual retraining', forcePromote: !!b.force });
  await audit(req, 'train', 'ml_models', res.id, { kind: 'yield', version: res.version, status: res.status });
  return res;
});

/** Training threads (lib/mlPool.js): size, running, queued, jobs done. */
r.get('/ai/workers', requirePerm('ai:read'), async function () { return require('../lib/mlPool').info(); });

/* ---------------- Model registry ---------------- */
r.get('/ai/models', requirePerm('ai:read'), async function (req) {
  const where = req.query.kind ? (String(req.query.kind) === 'pest' ? " WHERE kind LIKE 'pest:%'" : ' WHERE kind=?') : '';
  const rows = await db.query('SELECT id, kind, version, algorithm, status, trigger_type, reason, n_train, n_test, metrics, data_from, data_to, demo_data, trained_by, trained_at, activated_at FROM ml_models' + where + ' ORDER BY kind, version DESC LIMIT 300', req.query.kind && String(req.query.kind) !== 'pest' ? [String(req.query.kind)] : []);
  return { rows: rows.map(slim) };
});
r.post('/ai/models/:id/activate', requirePerm('ai:write'), async function (req) {
  const m = await db.one('SELECT id, kind, version, status FROM ml_models WHERE id=?', [req.params.id]);
  if (!m) throw notFound();
  await db.transaction(async function (c) {
    await c.query("UPDATE ml_models SET status='retired' WHERE kind=? AND status='active'", [m.kind]);
    await c.query("UPDATE ml_models SET status='active', activated_at=NOW() WHERE id=?", [m.id]);
  });
  await db.query("INSERT INTO events (category, severity, message_en, message_zh) VALUES ('ai', 'info', ?, ?)", ['Model ' + m.kind + ' v' + m.version + ' activated by ' + req.user.username, '模型 ' + m.kind + ' v' + m.version + ' 由 ' + req.user.username + ' 启用']);
  await audit(req, 'activate', 'ml_models', m.id, { kind: m.kind, version: m.version });
  if (m.kind === 'yield') await ai.predictYield();
  return { id: m.id, status: 'active' };
});
r.post('/ai/self-study', requirePerm('ai:write'), async function (req) {
  const res = await ai.selfStudy(true);
  await audit(req, 'self_study', 'ml_models', null, res);
  return res;
});

/* ---------------- Pest & disease ---------------- */
r.get('/ai/pest-risk', requirePerm('ai:read'), async function (req) {
  return ai.pestRisk(req.query.greenhouse_id ? Number(req.query.greenhouse_id) : null);
});
r.post('/ai/pests/train', requirePerm('ai:write'), async function (req) {
  const res = await ai.trainPests({ trigger: 'manual', userId: req.user.id, reason: 'manual retraining', forcePromote: !!(req.body && req.body.force) });
  await audit(req, 'train', 'ml_models', null, { kind: 'pest', results: res.map(function (x) { return x.pest + ':' + x.status; }) });
  return { results: res };
});

/** Humidity corrections the current disease risk calls for (nothing is changed). */
r.get('/ai/pest-actions/suggestions', requirePerm('ai:read'), async function () {
  return ai.pestActions({ dryRun: true });
});
/** A person applies one suggested humidity correction (48 h); used while ai.risk_auto_adjust is off. */
r.post('/ai/pest-actions/apply', requirePerm('control:operate'), async function (req) {
  const b = req.body || {};
  const gid = Number(b.greenhouse_id); const pest = String(b.pest || '');
  if (!Number.isInteger(gid) || gid <= 0 || !pest) throw bad('greenhouse_id and pest are required');
  const res = await ai.pestActions({ apply: { greenhouse_id: gid, pest: pest } });
  if (!res.corrections.length && !(await db.one("SELECT id FROM climate_adjustments WHERE greenhouse_id=? AND field='hum_max' AND source_code=? AND expires_at > NOW()", [gid, 'pest:' + pest]))) throw bad('No humidity correction applies to this greenhouse and pest now (risk below the trigger, no host crop, or not humidity-driven)');
  await audit(req, 'apply_pest_correction', 'greenhouses', gid, { pest: pest, corrections: res.corrections });
  return res;
});
/** Act on the current pest & disease risk now (also runs hourly): scouting tasks and humidity corrections. */
r.post('/ai/pest-actions', requirePerm('ai:write'), async function (req) {
  const res = await ai.pestActions();
  await audit(req, 'run', 'pest_actions', null, { tasks: res.tasks.length, corrections: res.corrections.length });
  return res;
});

/* ---------------- Growth ---------------- */
r.get('/ai/growth', requirePerm('ai:read'), async function (req) {
  return { rows: await ai.growth(req.query.batch_id ? Number(req.query.batch_id) : null) };
});

/* ---------------- Site map (dashboard) ---------------- */
r.get('/ai/site', requirePerm('production:read'), async function (req) {
  const site = await db.one('SELECT s.id, s.code, s.name, s.name_zh, s.location, s.latitude, s.longitude FROM sites s ORDER BY s.is_local DESC, s.id LIMIT 1');
  const ghs = await db.query("SELECT g.id, g.code, g.name, g.name_zh, g.status, g.control_mode, g.irrigation_mode, g.length_m, g.width_m, g.area_m2, g.site_x_m, g.site_y_m, g.site_rotation_deg, " +
    "(SELECT COUNT(*) FROM alarms a WHERE a.greenhouse_id=g.id AND a.status IN ('active','acknowledged')) AS alarms, " +
    "(SELECT COUNT(*) FROM alarms a WHERE a.greenhouse_id=g.id AND a.status IN ('active','acknowledged') AND a.level='critical') AS critical, " +
    "(SELECT COUNT(*) FROM irrigation_runs r WHERE r.greenhouse_id=g.id AND r.run_date=CURDATE() AND r.status='running') AS irrigating, " +
    "(SELECT COUNT(*) FROM devices d WHERE d.greenhouse_id=g.id AND d.status IN ('offline','fault')) AS devices_down " +
    'FROM greenhouses g' + (site ? ' WHERE g.site_id=?' : '') + ' ORDER BY g.code', site ? [site.id] : []);
  const batches = await db.query("SELECT b.id, b.batch_no, b.greenhouse_id, b.start_date, b.harvest_date, c.name_en AS crop_name, c.name_zh AS crop_name_zh, z.code AS zone_code FROM batches b JOIN crops c ON c.id=b.crop_id LEFT JOIN zones z ON z.id=b.zone_id WHERE b.status IN ('in_progress','on_hold') ORDER BY b.start_date");
  const risk = can(req.user, 'ai:read') ? await ai.pestRisk(null) : null;
  ghs.forEach(function (g) {
    const env = engine.state.env[g.id] || {};
    g.env = {}; ['temperature', 'humidity', 'co2', 'soil_moisture'].forEach(function (k) { if (env[k]) g.env[k] = { value: env[k].value, unit: env[k].unit, source: env[k].source }; });
    g.batches = batches.filter(function (b) { return b.greenhouse_id === g.id; }).map(function (b) { return { id: b.id, batch_no: b.batch_no, crop_name: b.crop_name, crop_name_zh: b.crop_name_zh, zone_code: b.zone_code, start_date: ymd(b.start_date), harvest_date: ymd(b.harvest_date) }; });
    const gr = risk && risk.greenhouses.filter(function (x) { return x.id === g.id; })[0];
    g.top_risk = gr && gr.pests[0] ? { code: gr.pests[0].code, en: gr.pests[0].en, zh: gr.pests[0].zh, risk: gr.pests[0].risk, level: gr.pests[0].level } : null;
  });
  return { site: site, greenhouses: ghs };
});

/* ---------------- Climate prediction (lib/climateForecast.js) ---------------- */
/** Next hours of temperature, humidity and CO2 of a greenhouse with a backtest against persistence: ?greenhouse_id=&hours=24 */
r.get('/ai/climate-forecast', requirePerm('ai:read'), async function (req) {
  let gid = req.query.greenhouse_id ? coerce('greenhouse_id', { type: 'int' }, req.query.greenhouse_id) : null;
  if (!gid) { const ids = req.scope ? Array.from(req.scope.ids) : null; const g = await db.one('SELECT id FROM greenhouses' + (ids ? ' WHERE id IN (?)' : '') + ' ORDER BY code LIMIT 1', ids ? [ids.length ? ids : [0]] : []); if (!g) throw notFound('No greenhouse'); gid = g.id; }
  const res = await require('../lib/climateForecast').forecast(gid, req.query.hours ? coerce('hours', { type: 'int', min: 1, max: 48 }, req.query.hours) : 24);
  if (!res) throw notFound();
  return res;
});

/** Production cost prediction for growing batches (lib/costForecast.js): ?greenhouse_id= */
r.get('/ai/cost-forecast', requirePerm('analytics:read'), async function (req) {
  const gid = req.query.greenhouse_id && req.query.greenhouse_id !== 'all' ? coerce('greenhouse_id', { type: 'int' }, req.query.greenhouse_id) : null;
  return require('../lib/costForecast').predict({ greenhouse_id: gid, ids: null });
});

/* ---------------- Treatment recommendations (AIH-008, lib/treatmentAdvice.js) ---------------- */
const ta = require('../lib/treatmentAdvice');
mount(r, '/treatment-products', {
  table: 'treatment_products', perm: 'scouting', search: ['t.product_name', 't.active_ingredient', 't.moa_group'], filters: { pest_code: 't.pest_code', method: 't.method' }, order: 't.pest_code, t.sort_order, t.id',
  select: 'SELECT t.*, p.name_en AS pest_name, p.name_zh AS pest_name_zh, m.code AS material_code, m.name AS material_name, m.current_stock, m.unit AS stock_unit FROM treatment_products t LEFT JOIN pests p ON p.code=t.pest_code LEFT JOIN materials m ON m.id=t.material_id',
  fields: { pest_code: { type: 'string', max: 40, required: true }, method: { type: 'enum', values: ta.METHODS, required: true }, material_id: { type: 'int' }, product_name: { type: 'string', max: 150, required: true },
    active_ingredient: { type: 'string', max: 150 }, moa_group: { type: 'string', max: 20 }, dose: { type: 'number', min: 0, max: 100000 }, dose_unit: { type: 'enum', values: ta.DOSE_UNITS },
    water_l_per_100m2: { type: 'number', min: 0, max: 10000 }, rei_hours: { type: 'int', min: 0, max: 720 }, phi_days: { type: 'int', min: 0, max: 365 }, max_per_cycle: { type: 'int', min: 1, max: 50 },
    min_interval_days: { type: 'int', min: 0, max: 365 }, crop_categories: { type: 'string', max: 200 }, notes: { type: 'string', max: 255 }, is_active: { type: 'bool' }, sort_order: { type: 'int' } },
  beforeSave: async function (d, req, ex) {
    const v = function (k) { return d[k] !== undefined ? d[k] : ex ? ex[k] : null; };
    if (d.pest_code !== undefined && !(await db.one('SELECT id FROM pests WHERE code=?', [d.pest_code]))) throw bad('Unknown pest or disease code', { field: 'pest_code' });
    if (v('dose') !== null && v('dose') !== '' && !v('dose_unit')) throw bad('Give the unit of the dose', { field: 'dose_unit' });
    if ((v('dose_unit') === 'g/L' || v('dose_unit') === 'ml/L') && !(Number(v('water_l_per_100m2')) > 0)) throw bad('A concentration needs the spray volume per 100 m²', { field: 'water_l_per_100m2' });
    if (v('method') === 'chemical' && v('moa_group') && /^(BIO|CULT)$/i.test(String(v('moa_group')))) throw bad('A chemical product needs its IRAC / FRAC group, not ' + v('moa_group'), { field: 'moa_group' });
    if (d.material_id && !(await db.one('SELECT id FROM materials WHERE id=?', [d.material_id]))) throw bad('Unknown material', { field: 'material_id' });
  }
});
/** Ranked treatment options for a pest in a greenhouse / batch: ?pest=&greenhouse_id=&batch_id=&severity=0-4 */
r.get('/ai/treatment-advice', requirePerm('scouting:read'), async function (req) {
  if (!req.query.pest) { // overview: which pests have register entries
    const rows = await db.query('SELECT p.code, p.name_en, p.name_zh, p.kind, COUNT(t.id) AS options, SUM(t.method<>"chemical") AS non_chemical FROM pests p LEFT JOIN treatment_products t ON t.pest_code=p.code AND t.is_active=1 WHERE p.is_active=1 GROUP BY p.id ORDER BY p.sort_order, p.code');
    return { pests: rows.map(function (x) { return { code: x.code, name_en: x.name_en, name_zh: x.name_zh, kind: x.kind, options: Number(x.options), non_chemical: Number(x.non_chemical || 0) }; }) };
  }
  const res = await ta.advise({ pest: String(req.query.pest), greenhouse_id: req.query.greenhouse_id ? coerce('greenhouse_id', { type: 'int' }, req.query.greenhouse_id) : null,
    batch_id: req.query.batch_id ? coerce('batch_id', { type: 'int' }, req.query.batch_id) : null, severity: req.query.severity !== undefined && req.query.severity !== '' ? coerce('severity', { type: 'int', min: 0, max: 4 }, req.query.severity) : null });
  if (!res) throw notFound('Unknown pest or disease code');
  return res;
});

/* ---------------- Scouting log ---------------- */
mount(r, '/scouting-records', {
  table: 'scouting_records', perm: 'scouting', filters: { greenhouse_id: 't.greenhouse_id', pest_code: 't.pest_code', round_no: 't.round_no', batch_id: 't.batch_id' }, order: 't.observed_on DESC, t.round_no DESC, t.pest_code',
  search: ['t.round_no', 't.notes', 't.pest_code'],
  select: 'SELECT t.*, g.code AS greenhouse_code, z.code AS zone_code, b.batch_no, u.username AS scout_name FROM scouting_records t JOIN greenhouses g ON g.id=t.greenhouse_id LEFT JOIN zones z ON z.id=t.zone_id LEFT JOIN batches b ON b.id=t.batch_id LEFT JOIN users u ON u.id=t.scout_id',
  fields: { greenhouse_id: { type: 'int', required: true }, zone_id: { type: 'int' }, batch_id: { type: 'int' }, observed_on: { type: 'date', required: true }, pest_code: { type: 'string', max: 40, required: true },
    severity: { type: 'int', min: 0, max: 4 }, incidence_pct: { type: 'number', min: 0, max: 100 }, trap_count: { type: 'int', min: 0 }, notes: { type: 'string', max: 255 }, action_taken: { type: 'string', max: 255 } },
  beforeSave: async function (d, req, ex) {
    if (!ex) { d.scout_id = req.user.id; d.round_no = 'SC-' + String(d.observed_on).replace(/-/g, '') + '-' + req.user.id; }
    if (d.observed_on && String(d.observed_on) > db.today()) throw bad('Observation date cannot be in the future', { field: 'observed_on' });
    if (d.pest_code !== undefined && (!ex || d.pest_code !== ex.pest_code) && !(await ai.loadPests()).some(function (p) { return p.code === d.pest_code; })) throw bad('Unknown or inactive pest code: ' + d.pest_code, { field: 'pest_code' });
  }
});
r.get('/scouting/catalog', requirePerm('scouting:read'), async function () {
  return { rows: (await ai.loadPests()).map(function (p) { return { code: p.code, en: p.en, zh: p.zh, kind: p.kind, advice: p.advice }; }) };
});
/** One scouting round: every listed pest is recorded, also "not found" (severity 0) - the models learn from both. */
r.post('/scouting/rounds', requirePerm('scouting:write'), async function (req) {
  const b = req.body || {};
  const gh = coerce('greenhouse_id', { type: 'int', required: true }, b.greenhouse_id);
  const zone = coerce('zone_id', { type: 'int' }, b.zone_id); const batch = coerce('batch_id', { type: 'int' }, b.batch_id);
  const day = coerce('observed_on', { type: 'date', required: true }, b.observed_on);
  if (day > db.today()) throw bad('Observation date cannot be in the future', { field: 'observed_on' });
  if (!(await db.one('SELECT id FROM greenhouses WHERE id=?', [gh]))) throw bad('Unknown greenhouse', { field: 'greenhouse_id' });
  const obs = Array.isArray(b.observations) ? b.observations : [];
  if (!obs.length) throw bad('Record at least one pest or disease');
  const seen = {}; const PEST_BY = {}; (await ai.loadPests()).forEach(function (p) { PEST_BY[p.code] = p; });
  const rows = obs.map(function (o) {
    const code = String(o.pest_code || ''); if (!PEST_BY[code]) throw bad('Unknown or inactive pest code: ' + code);
    if (seen[code]) throw bad('Pest listed twice: ' + code); seen[code] = 1;
    return [code, coerce('severity', { type: 'int', min: 0, max: 4, required: true }, o.severity), coerce('incidence_pct', { type: 'number', min: 0, max: 100 }, o.incidence_pct), coerce('trap_count', { type: 'int', min: 0 }, o.trap_count),
      o.notes ? String(o.notes).slice(0, 255) : null, o.action_taken ? String(o.action_taken).slice(0, 255) : null];
  });
  const prefix = 'SC-' + day.replace(/-/g, '') + '-';
  const last = await db.one('SELECT round_no FROM scouting_records WHERE round_no LIKE ? ORDER BY round_no DESC LIMIT 1', [prefix + '%']);
  const n = last ? (parseInt(String(last.round_no).slice(prefix.length), 10) || 0) + 1 : 1;
  const round = prefix + String(n).padStart(2, '0');
  await db.transaction(async function (c) {
    for (const x of rows) await c.query('INSERT INTO scouting_records (round_no, greenhouse_id, zone_id, batch_id, observed_on, pest_code, severity, incidence_pct, trap_count, notes, action_taken, scout_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)', [round, gh, zone, batch, day].concat(x, [req.user.id]));
  });
  const found = rows.filter(function (x) { return x[1] >= 2; });
  if (found.length) await db.query("INSERT INTO events (greenhouse_id, category, severity, message_en, message_zh) VALUES (?, 'scouting', 'warning', ?, ?)", [gh, 'Scouting ' + round + ': ' + found.map(function (x) { return PEST_BY[x[0]].en + ' severity ' + x[1]; }).join(', '), '巡查 ' + round + '：' + found.map(function (x) { return PEST_BY[x[0]].zh + ' 严重度 ' + x[1]; }).join('，')]);
  await audit(req, 'create', 'scouting_records', null, { round_no: round, observations: rows.length });
  return { round_no: round, observations: rows.length };
});

/* ---------------- Pest & disease catalogue (Settings) ---------------- */
const catalogs = require('../catalogs');
function pestBody(b, ex) {
  const o = {};
  if (!ex || b.code !== undefined) { o.code = String(b.code || '').trim().toUpperCase(); if (!/^[A-Z0-9_]{2,40}$/.test(o.code)) throw bad('Code: 2-40 letters, digits or _', { field: 'code' }); }
  if (!ex || b.name_en !== undefined) { o.name_en = String(b.name_en || '').trim().slice(0, 120); if (!o.name_en) throw bad('Name (EN) is required', { field: 'name_en' }); }
  if (b.name_zh !== undefined) o.name_zh = String(b.name_zh || '').trim().slice(0, 120) || null;
  if (!ex || b.kind !== undefined) { o.kind = String(b.kind || 'pest'); if (['pest', 'disease'].indexOf(o.kind) < 0) throw bad('Kind must be pest or disease', { field: 'kind' }); }
  if (!ex || b.hosts !== undefined) o.hosts = (Array.isArray(b.hosts) ? b.hosts : String(b.hosts || '').split(',')).map(function (x) { return String(x).trim(); }).filter(Boolean).join(',').slice(0, 255);
  if (!ex || b.rule !== undefined) {
    let rule = b.rule; if (typeof rule === 'string') { try { rule = JSON.parse(rule); } catch (e) { throw bad('Rule must be JSON, e.g. {"_": -3, "h_botrytis_7d": 0.045}', { field: 'rule' }); } }
    if (!rule || typeof rule !== 'object' || Array.isArray(rule)) throw bad('Rule must be an object of weights', { field: 'rule' });
    Object.keys(rule).forEach(function (k) {
      if (k !== '_' && catalogs.PEST_FEATS.indexOf(k) < 0) throw bad('Unknown rule feature: ' + k + ' (allowed: _, ' + catalogs.PEST_FEATS.join(', ') + ')', { field: 'rule' });
      if (typeof rule[k] !== 'number' || !isFinite(rule[k]) || Math.abs(rule[k]) > 50) throw bad('Rule weight of ' + k + ' must be a number between -50 and 50', { field: 'rule' });
    });
    if (typeof rule._ !== 'number') throw bad('Rule needs an intercept "_"', { field: 'rule' });
    o.rule = JSON.stringify(rule);
  }
  if (b.advice_en !== undefined) o.advice_en = String(b.advice_en || '').slice(0, 1000) || null;
  if (b.advice_zh !== undefined) o.advice_zh = String(b.advice_zh || '').slice(0, 1000) || null;
  if (b.is_active !== undefined) o.is_active = b.is_active === true || b.is_active === 1 || b.is_active === '1' || b.is_active === 'true' ? 1 : 0;
  if (b.sort_order !== undefined) { o.sort_order = parseInt(b.sort_order, 10); if (!isFinite(o.sort_order)) throw bad('Sort order must be a whole number', { field: 'sort_order' }); }
  return o;
}
async function checkHosts(hosts) {
  if (!hosts) return;
  const ok = (await db.query("SELECT code FROM lookups WHERE list='crop_category'")).map(function (x) { return x.code; });
  hosts.split(',').forEach(function (h) { if (ok.indexOf(h) < 0) throw bad('Unknown crop category in hosts: ' + h, { field: 'hosts' }); });
}
r.get('/pests', requirePerm('scouting:read'), async function () {
  return { rows: (await ai.loadPests(true)).map(function (p) { return { id: p.id, code: p.code, name_en: p.en, name_zh: p.zh, kind: p.kind, hosts: p.hosts, rule: p.rule, advice_en: p.advice[0], advice_zh: p.advice[1], is_active: p.active, sort_order: p.sort_order }; }),
    features: catalogs.PEST_FEATS.map(function (k) { return { code: k, label: ai.P_LABEL[k] }; }) };
});
r.post('/pests', requirePerm('settings:write'), async function (req) {
  const o = pestBody(req.body || {}, null); await checkHosts(o.hosts);
  if (o.sort_order === undefined) o.sort_order = Number((await db.one('SELECT IFNULL(MAX(sort_order), 0) + 10 AS n FROM pests')).n);
  const k = Object.keys(o);
  const ins = await db.query('INSERT INTO pests (' + k.join(',') + ') VALUES (' + k.map(function () { return '?'; }).join(',') + ')', k.map(function (x) { return o[x]; }));
  ai.invalidatePests(); await audit(req, 'create', 'pests', ins.insertId, o);
  return { id: ins.insertId };
});
r.put('/pests/:id', requirePerm('settings:write'), async function (req) {
  const ex = await db.one('SELECT * FROM pests WHERE id=?', [req.params.id]); if (!ex) throw notFound();
  const o = pestBody(req.body || {}, ex); if (o.hosts !== undefined) await checkHosts(o.hosts);
  if (o.code && o.code !== ex.code && (await db.one('SELECT COUNT(*) AS n FROM scouting_records WHERE pest_code=?', [ex.code])).n) throw bad('The code is used in the scouting log and cannot change; deactivate this entry and add a new one', { field: 'code' });
  const k = Object.keys(o); if (!k.length) return { ok: true };
  await db.query('UPDATE pests SET ' + k.map(function (x) { return x + '=?'; }).join(', ') + ', updated_at=NOW() WHERE id=?', k.map(function (x) { return o[x]; }).concat([ex.id]));
  ai.invalidatePests(); await audit(req, 'update', 'pests', ex.id, o);
  return { ok: true };
});
/** Delete only an entry never used in scouting; otherwise deactivate it (the log and the models keep the code). */
r.del('/pests/:id', requirePerm('settings:write'), async function (req) {
  const ex = await db.one('SELECT id, code FROM pests WHERE id=?', [req.params.id]); if (!ex) throw notFound();
  if ((await db.one('SELECT COUNT(*) AS n FROM scouting_records WHERE pest_code=?', [ex.code])).n) throw bad('Used in the scouting log: deactivate it instead');
  await db.query('DELETE FROM pests WHERE id=?', [ex.id]); ai.invalidatePests(); await audit(req, 'delete', 'pests', ex.id, { code: ex.code });
  return { ok: true };
});

module.exports = { router: r };
