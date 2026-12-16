'use strict';
/**
 * Automation Studio (visual rule editor) and the 2D site map.
 *
 * Site map: every greenhouse drawn to scale on the site plan (greenhouses.site_x_m / site_y_m is the greenhouse's
 * local origin corner in site metres, x along its length, rotated by site_rotation_deg about that corner - the same
 * convention as the irrigation map and the dashboard map), coloured by a live layer; editors drag/rotate houses.
 *
 * Automation Studio: the automation_rules of one greenhouse as a node graph
 *   Sensor (metric) -> Condition (operator, threshold / target tracking, hysteresis, priority, enabled) -> Actuator (type, command)
 * Saving writes plain automation_rules rows, so the live engine (cps/engine.js runAutomation) runs them unchanged.
 * Only the node positions (and unconnected palette nodes) live in this module's own table studio_store.
 * The dry run decides with the engine's own code (cps/control.js decide + commandOf) and sends nothing.
 */
const { Router, HttpError, bad, notFound, forbidden } = require('../lib/http');
const { requirePerm, audit, can } = require('../lib/auth');
const { coerce } = require('../lib/resource');
const db = require('../db');
const control = require('../cps/control');
const engine = require('../cps/engine');

const r = new Router();

/* ------------------------------------------------------------------ store ------------------------------------------------------------------ */

const STORE_DDL = 'CREATE TABLE IF NOT EXISTS studio_store (' +
  'skey VARCHAR(120) NOT NULL PRIMARY KEY, svalue MEDIUMTEXT NULL, updated_by INT UNSIGNED NULL, ' +
  'updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4';
let ensured = null;
/** Create this module's small key/value table once per process (idempotent). */
function ensureStore(query) {
  if (query) return query(STORE_DDL);
  if (!ensured) ensured = db.query(STORE_DDL).catch(function (e) { ensured = null; throw e; });
  return ensured;
}
async function storeGet(key) {
  await ensureStore();
  const row = await db.one('SELECT svalue FROM studio_store WHERE skey=?', [key]);
  if (!row || row.svalue === null) return null;
  try { return JSON.parse(row.svalue); } catch (e) { return null; }
}
async function storeSet(key, value, userId, conn) {
  await ensureStore();
  const q = conn || db;
  await q.query('INSERT INTO studio_store (skey, svalue, updated_by) VALUES (?,?,?) ON DUPLICATE KEY UPDATE svalue=VALUES(svalue), updated_by=VALUES(updated_by)', [key, JSON.stringify(value), userId || null]);
}

/* ---------------------------------------------------------------- geometry ---------------------------------------------------------------- */

const num = function (v) { return v === null || v === undefined || v === '' ? null : Number(v); };
/** Corners of a greenhouse footprint in site metres (origin corner, x along the length, rotated about the origin). */
function corners(g) {
  const a = Number(g.site_rotation_deg || 0) * Math.PI / 180; const c = Math.cos(a), s = Math.sin(a);
  const L = Number(g.length_m), W = Number(g.width_m), ox = Number(g.site_x_m), oy = Number(g.site_y_m);
  return [[0, 0], [L, 0], [L, W], [0, W]].map(function (p) { return [ox + p[0] * c - p[1] * s, oy + p[0] * s + p[1] * c]; });
}
/** True when two convex polygons overlap with more than a 0.05 m interpenetration (separating axis test). */
function overlaps(p, q) {
  const polys = [p, q];
  for (let k = 0; k < 2; k++) {
    const P = polys[k];
    for (let i = 0; i < P.length; i++) {
      const a = P[i], b = P[(i + 1) % P.length]; const nx = -(b[1] - a[1]), ny = b[0] - a[0]; const len = Math.hypot(nx, ny) || 1;
      const proj = function (Q) { const v = Q.map(function (pt) { return (pt[0] * nx + pt[1] * ny) / len; }); return [Math.min.apply(null, v), Math.max.apply(null, v)]; };
      const A = proj(p), B = proj(q);
      if (A[1] <= B[0] + 0.05 || B[1] <= A[0] + 0.05) return false;
    }
  }
  return true;
}
function overlapWarnings(ghs) {
  const placed = ghs.filter(function (g) { return g.site_x_m !== null && g.site_y_m !== null; });
  const out = [];
  for (let i = 0; i < placed.length; i++) for (let j = i + 1; j < placed.length; j++) {
    if (placed[i].site_id !== placed[j].site_id) continue;
    if (overlaps(corners(placed[i]), corners(placed[j]))) out.push({ a: placed[i].id, b: placed[j].id, en: placed[i].code + ' overlaps ' + placed[j].code, zh: placed[i].code + ' 与 ' + placed[j].code + ' 重叠' });
  }
  return out;
}

const COORD_MAX = 100000; // m; DECIMAL(9,2) holds far more, but a site plan beyond 100 km is a typo
function normRot(v) { let a = Number(v) % 360; if (a < 0) a += 360; return Math.round(a * 10) / 10; }
/** Validate one {site_x_m, site_y_m, site_rotation_deg}; x/y both null = unplaced. */
function coords(b, field) {
  const x = coerce('site_x_m', { type: 'number', min: -COORD_MAX, max: COORD_MAX }, b.site_x_m);
  const y = coerce('site_y_m', { type: 'number', min: -COORD_MAX, max: COORD_MAX }, b.site_y_m);
  const rot = coerce('site_rotation_deg', { type: 'number', min: -3600, max: 3600 }, b.site_rotation_deg);
  if ((x === null) !== (y === null)) throw bad('site_x_m and site_y_m must both be set (or both cleared)', { field: field || 'site_x_m' });
  return { site_x_m: x === null ? null : Math.round(x * 100) / 100, site_y_m: y === null ? null : Math.round(y * 100) / 100, site_rotation_deg: rot === null ? 0 : normRot(rot) };
}

/**
 * Default layout: put every greenhouse without site coordinates in a tidy row (sorted by code, 12 m apart,
 * unrotated) below whatever is already placed on its site. Idempotent - placed greenhouses are never moved.
 * query(sql, params) -> Promise<rows>. Returns the ids placed. The houses placed here are remembered as a default
 * layout (shown as such on the site map until someone saves a real position).
 */
async function seedDemo(query) {
  query = query || db.query;
  await ensureStore(query);
  const ghs = await query('SELECT id, site_id, code, length_m, width_m, site_x_m, site_y_m, site_rotation_deg FROM greenhouses ORDER BY site_id, code');
  const placedIds = [];
  const bySite = {};
  ghs.forEach(function (g) { (bySite[g.site_id] = bySite[g.site_id] || []).push(g); });
  for (const sid of Object.keys(bySite)) {
    const list = bySite[sid];
    const todo = list.filter(function (g) { return g.site_x_m === null || g.site_y_m === null; });
    if (!todo.length) continue;
    const done = list.filter(function (g) { return g.site_x_m !== null && g.site_y_m !== null; });
    let y0 = 0, x = 0;
    if (done.length) {
      const pts = []; done.forEach(function (g) { Array.prototype.push.apply(pts, corners(g)); });
      y0 = Math.ceil(Math.max.apply(null, pts.map(function (p) { return p[1]; })) + 20);
      x = Math.floor(Math.min.apply(null, pts.map(function (p) { return p[0]; })));
    }
    for (const g of todo) {
      await query('UPDATE greenhouses SET site_x_m=?, site_y_m=?, site_rotation_deg=0 WHERE id=? AND site_x_m IS NULL', [x, y0, g.id]);
      placedIds.push(g.id);
      x += Math.ceil(Number(g.length_m)) + 12;
    }
  }
  if (placedIds.length) {
    const rows = await query("SELECT svalue FROM studio_store WHERE skey='site.default_layout'");
    let prev = []; try { prev = rows[0] ? JSON.parse(rows[0].svalue) || [] : []; } catch (e) { prev = []; }
    const all = prev.concat(placedIds).filter(function (v, i, a) { return a.indexOf(v) === i; });
    await query("INSERT INTO studio_store (skey, svalue) VALUES ('site.default_layout', ?) ON DUPLICATE KEY UPDATE svalue=VALUES(svalue)", [JSON.stringify(all)]);
  }
  return placedIds;
}
async function clearDefaultMark(ids) {
  const prev = (await storeGet('site.default_layout')) || [];
  const next = prev.filter(function (v) { return ids.indexOf(Number(v)) < 0; });
  if (next.length !== prev.length) await storeSet('site.default_layout', next, null);
}

/* ---------------------------------------------------------------- site map ---------------------------------------------------------------- */

const LIVE_METRICS = ['temperature', 'humidity', 'co2', 'light', 'soil_moisture'];

r.get('/site-map', requirePerm('greenhouse:read'), async function (req) {
  const sites = await db.query('SELECT id, code, name, name_zh, location, latitude, longitude, is_local FROM sites ORDER BY is_local DESC, id');
  const ghs = await db.query('SELECT g.id, g.site_id, g.code, g.name, g.name_zh, g.status, g.control_mode, g.irrigation_mode, g.structure_type, g.length_m, g.width_m, g.height_m, g.area_m2, g.site_x_m, g.site_y_m, g.site_rotation_deg, cp.name AS profile_name, ' +
    "(SELECT COUNT(*) FROM alarms a WHERE a.greenhouse_id=g.id AND a.status IN ('active','acknowledged')) AS alarms, " +
    "(SELECT COUNT(*) FROM alarms a WHERE a.greenhouse_id=g.id AND a.status IN ('active','acknowledged') AND a.level='critical') AS critical, " +
    "(SELECT COUNT(*) FROM alarms a WHERE a.greenhouse_id=g.id AND a.status IN ('active','acknowledged') AND a.level='major') AS major, " +
    "(SELECT COUNT(*) FROM devices d WHERE d.greenhouse_id=g.id AND d.status IN ('offline','fault')) AS devices_down, " +
    '(SELECT COUNT(*) FROM devices d WHERE d.greenhouse_id=g.id) AS devices ' +
    'FROM greenhouses g LEFT JOIN climate_profiles cp ON cp.id=g.climate_profile_id ORDER BY g.code');
  const zones = await db.query('SELECT id, greenhouse_id, code, name, zone_type, area_m2 FROM zones ORDER BY greenhouse_id, code');
  const batches = await db.query("SELECT b.id, b.batch_no, b.greenhouse_id, b.zone_id, b.status, b.start_date, b.harvest_date, b.area_m2, c.name_en AS crop_name, c.name_zh AS crop_name_zh, v.name AS variety FROM batches b JOIN crops c ON c.id=b.crop_id LEFT JOIN varieties v ON v.id=b.variety_id WHERE b.status IN ('in_progress','on_hold') ORDER BY b.start_date");
  const def = (await storeGet('site.default_layout')) || [];
  const ymd = function (v) { if (!v) return null; if (v instanceof Date) return db.formatDate(v).slice(0, 10); return String(v).slice(0, 10); };
  ghs.forEach(function (g) {
    ['length_m', 'width_m', 'height_m', 'area_m2', 'site_x_m', 'site_y_m', 'site_rotation_deg'].forEach(function (k) { g[k] = num(g[k]); });
    g.site_rotation_deg = g.site_rotation_deg || 0;
    g.placed = g.site_x_m !== null && g.site_y_m !== null;
    g.default_layout = g.placed && def.indexOf(g.id) >= 0;
    const env = engine.state.env[g.id] || {};
    g.env = {}; LIVE_METRICS.forEach(function (k) { if (env[k]) g.env[k] = { value: env[k].value, unit: env[k].unit, source: env[k].source, at: env[k].at }; });
    g.zones = zones.filter(function (z) { return z.greenhouse_id === g.id; }).map(function (z) { return { id: z.id, code: z.code, name: z.name, zone_type: z.zone_type, area_m2: num(z.area_m2) }; });
    g.batches = batches.filter(function (b) { return b.greenhouse_id === g.id; }).map(function (b) {
      const z = g.zones.filter(function (x) { return x.id === b.zone_id; })[0];
      return { id: b.id, batch_no: b.batch_no, status: b.status, zone_id: b.zone_id, zone_code: z ? z.code : null, crop_name: b.crop_name, crop_name_zh: b.crop_name_zh, variety: b.variety, start_date: ymd(b.start_date), harvest_date: ymd(b.harvest_date), area_m2: num(b.area_m2) };
    });
  });
  return { at: engine.state.lastTick, sites: sites, greenhouses: ghs, overlaps: overlapWarnings(ghs), can_edit: can(req.user, 'greenhouse:write') };
});

async function saveCoords(req, items) {
  if (!Array.isArray(items) || !items.length) throw bad('items must be a non-empty list');
  if (items.length > 500) throw bad('Too many greenhouses in one save');
  const clean = items.map(function (it, i) {
    const id = coerce('id', { type: 'int', required: true, min: 1 }, it && it.id);
    return Object.assign({ id: id }, coords(it || {}, 'items[' + i + ']'));
  });
  const ids = clean.map(function (c) { return c.id; });
  if (ids.some(function (v, i) { return ids.indexOf(v) !== i; })) throw bad('A greenhouse appears twice');
  const existing = await db.query('SELECT id, site_id, code, length_m, width_m, site_x_m, site_y_m, site_rotation_deg FROM greenhouses');
  const byId = {}; existing.forEach(function (g) { byId[g.id] = g; });
  clean.forEach(function (c) { if (!byId[c.id]) throw notFound('Greenhouse ' + c.id + ' not found'); });
  const changed = [];
  await db.transaction(async function (conn) {
    for (const c of clean) {
      const g = byId[c.id];
      const same = num(g.site_x_m) === c.site_x_m && num(g.site_y_m) === c.site_y_m && normRot(g.site_rotation_deg || 0) === c.site_rotation_deg;
      if (same) continue;
      await conn.query('UPDATE greenhouses SET site_x_m=?, site_y_m=?, site_rotation_deg=? WHERE id=?', [c.site_x_m, c.site_y_m, c.site_rotation_deg, c.id]);
      changed.push({ id: c.id, code: g.code, from: { x: num(g.site_x_m), y: num(g.site_y_m), rot: num(g.site_rotation_deg) }, to: { x: c.site_x_m, y: c.site_y_m, rot: c.site_rotation_deg } });
      Object.assign(g, c);
    }
  });
  for (const ch of changed) await audit(req, 'site_position', 'greenhouses', ch.id, ch);
  if (changed.length) await clearDefaultMark(changed.map(function (c) { return c.id; }));
  return { ok: true, changed: changed.length, overlaps: overlapWarnings(existing.map(function (g) { return Object.assign({}, g, { site_x_m: num(g.site_x_m), site_y_m: num(g.site_y_m) }); })) };
}

/** Save the site position of one greenhouse. */
r.put('/site-map/greenhouses/:id', requirePerm('greenhouse:write'), async function (req) {
  return saveCoords(req, [Object.assign({}, req.body || {}, { id: req.params.id })]);
});
/** Save several positions at once (the edit mode's "Save layout"). Body: {items: [{id, site_x_m, site_y_m, site_rotation_deg}]}. */
r.put('/site-map/layout', requirePerm('greenhouse:write'), async function (req) {
  return saveCoords(req, (req.body || {}).items);
});
/** Place every unplaced greenhouse in a tidy default row. */
r.post('/site-map/auto-place', requirePerm('greenhouse:write'), async function (req) {
  const ids = await seedDemo(db.query);
  if (ids.length) await audit(req, 'site_default_layout', 'greenhouses', null, { placed: ids });
  return { ok: true, placed: ids };
});

/* ------------------------------------------------------------ automation studio ------------------------------------------------------------ */

const RULE_DEF = function () { return require('./resources').defs.automation_rules; };
const SUBTYPES = function () { return RULE_DEF().fields.target_subtype.values; };
const COMMANDS = ['on', 'off', 'open', 'close', 'set'];
/** Commands that make sense for each actuator (vents/curtains open-close or %, the rest on/off or %). */
const OPENABLE = ['roof_vent', 'shade_curtain'];
const OPPOSE = { on: 'off', off: 'on', open: 'close', close: 'open' };
/** Actuator pairs that must never run together (engine interlock rejects the second) - a rule set that asks for both is a conflict. */
const EXCLUSIVE = [['heater', 'cooling_pad']];
const MAX_NODES = 400, MAX_EDGES = 800;

function issue(level, node, code, en, zh) { return { level: level, node: node || null, code: code, en: en, zh: zh }; }
function sensorKey(metric) { return 's:' + metric; }
function actionKey(d) { return 'a:' + d.target_subtype + ':' + d.command + ':' + (d.command === 'set' && d.command_value !== null && d.command_value !== undefined ? String(Number(d.command_value)) : ''); }
const actLabel = function (a) { return a.target_subtype + ' ' + a.command + (a.command === 'set' ? ' ' + a.command_value + ' %' : ''); };

/**
 * Turn an editor graph into automation rule rows and issues. graph: {nodes: [{id, type, x, y, data}], edges: [{from, to}]}.
 * ctx: {ghId, rules (existing rows of the greenhouse), env, target, devices}. Returns {rules, issues, orphans}.
 */
function compile(graph, ctx) {
  const issues = [];
  const nodes = Array.isArray(graph && graph.nodes) ? graph.nodes : [];
  const edges = Array.isArray(graph && graph.edges) ? graph.edges : [];
  if (nodes.length > MAX_NODES) throw bad('Too many nodes (max ' + MAX_NODES + ')');
  if (edges.length > MAX_EDGES) throw bad('Too many connections (max ' + MAX_EDGES + ')');
  const byId = {};
  nodes.forEach(function (n) {
    if (!n || typeof n.id !== 'string' || n.id.length > 80 || ['sensor', 'condition', 'action'].indexOf(n.type) < 0) throw bad('Invalid node ' + JSON.stringify(n && n.id));
    if (byId[n.id]) throw bad('Duplicate node id ' + n.id);
    byId[n.id] = n; n.data = n.data || {};
  });
  const ins = {}, outs = {};
  edges.forEach(function (e) {
    const a = e && byId[e.from], b = e && byId[e.to];
    if (!a || !b) throw bad('A connection refers to a missing node');
    const ok = (a.type === 'sensor' && b.type === 'condition') || (a.type === 'condition' && b.type === 'action');
    if (!ok) { issues.push(issue('error', b.id, 'bad_edge', 'Invalid connection ' + a.type + ' → ' + b.type + ' (Sensor → Condition → Actuator)', '无效连线 ' + a.type + ' → ' + b.type + '（传感器 → 条件 → 执行器）')); return; }
    (outs[a.id] = outs[a.id] || []).push(b.id); (ins[b.id] = ins[b.id] || []).push(a.id);
  });
  const existingIds = {}; (ctx.rules || []).forEach(function (x) { existingIds[x.id] = x; });
  const fields = RULE_DEF().fields;
  const env = ctx.env || {};
  const rules = []; const seenRule = {};

  nodes.filter(function (n) { return n.type === 'sensor'; }).forEach(function (n) {
    if (control.RULE_METRICS.indexOf(n.data.metric) < 0) issues.push(issue('error', n.id, 'unknown_metric', 'Unknown metric "' + n.data.metric + '" - use one of ' + control.RULE_METRICS.join(', '), '未知指标 "' + n.data.metric + '"，可用：' + control.RULE_METRICS.join('、')));
    else if (!env[n.data.metric]) issues.push(issue('warning', n.id, 'no_data', 'No valid live reading for ' + n.data.metric + ' in this greenhouse - its rules hold the actuator in its current state', '本温室暂无 ' + n.data.metric + ' 的有效实时读数，相关规则将保持执行器当前状态'));
    if (!(outs[n.id] || []).length) issues.push(issue('info', n.id, 'orphan', 'Sensor not connected to a condition (kept on the canvas, creates no rule)', '传感器未连接条件（保留在画布上，不生成规则）'));
  });
  nodes.filter(function (n) { return n.type === 'action'; }).forEach(function (n) {
    const d = n.data;
    if (SUBTYPES().indexOf(d.target_subtype) < 0) issues.push(issue('error', n.id, 'unknown_actuator', 'Unknown actuator type "' + d.target_subtype + '"', '未知执行器类型 "' + d.target_subtype + '"'));
    if (COMMANDS.indexOf(d.command) < 0) issues.push(issue('error', n.id, 'bad_command', 'Command must be one of ' + COMMANDS.join(', '), '命令须为 ' + COMMANDS.join('、')));
    if (d.command === 'set') { const v = Number(d.command_value); if (d.command_value === null || d.command_value === undefined || d.command_value === '' || !isFinite(v) || v < 0 || v > 100) issues.push(issue('error', n.id, 'bad_value', 'A "set" command needs a level between 0 and 100 %', '"设定"命令需要 0–100 % 的开度')); }
    if ((d.command === 'open' || d.command === 'close') && OPENABLE.indexOf(d.target_subtype) < 0) issues.push(issue('warning', n.id, 'odd_command', d.target_subtype + ' is normally switched on/off, not opened/closed', d.target_subtype + ' 通常使用开/关，而非打开/关闭'));
    if ((d.command === 'on' || d.command === 'off') && OPENABLE.indexOf(d.target_subtype) >= 0) issues.push(issue('warning', n.id, 'odd_command', d.target_subtype + ' is normally opened/closed or set to a %', d.target_subtype + ' 通常使用打开/关闭或设定开度'));
    if (ctx.devices && SUBTYPES().indexOf(d.target_subtype) >= 0 && !ctx.devices.some(function (x) { return x.subtype === d.target_subtype; })) issues.push(issue('warning', n.id, 'no_device', 'This greenhouse has no ' + d.target_subtype + ' device - the rule would switch nothing', '本温室没有 ' + d.target_subtype + ' 设备，规则不会控制任何设备'));
    if (!(ins[n.id] || []).length) issues.push(issue('info', n.id, 'orphan', 'Actuator not driven by any condition (kept on the canvas, creates no rule)', '执行器未被任何条件驱动（保留在画布上，不生成规则）'));
  });

  nodes.filter(function (n) { return n.type === 'condition'; }).forEach(function (n) {
    const d = n.data; const src = ins[n.id] || [], dst = outs[n.id] || [];
    let bad1 = false;
    const err = function (code, en, zh) { issues.push(issue('error', n.id, code, en, zh)); bad1 = true; };
    if (!src.length) err('no_input', 'Condition has no sensor input', '条件没有传感器输入');
    if (src.length > 1) err('many_inputs', 'A condition takes exactly one sensor', '一个条件只能连接一个传感器');
    if (!dst.length) err('no_output', 'Condition drives no actuator', '条件没有驱动执行器');
    if (dst.length > 1) err('many_outputs', 'A condition drives exactly one actuator - duplicate the condition for a second actuator', '一个条件只能驱动一个执行器，请复制条件以驱动其他执行器');
    if (d.hysteresis === null || d.hysteresis === undefined || d.hysteresis === '') err('no_hysteresis', 'Hysteresis is missing - set the release band (e.g. 0.5 °C)', '缺少回差，请设置释放区间（如 0.5 °C）');
    const sensor = src.length === 1 ? byId[src[0]] : null, act = dst.length === 1 ? byId[dst[0]] : null;
    const body = {
      greenhouse_id: ctx.ghId, name: d.name, metric: sensor ? sensor.data.metric : null, operator: d.operator, threshold: d.threshold,
      hysteresis: d.hysteresis, target_subtype: act ? act.data.target_subtype : null, command: act ? act.data.command : null,
      command_value: act && act.data.command === 'set' ? act.data.command_value : null, enabled: d.enabled === undefined ? 1 : d.enabled,
      priority: d.priority === undefined || d.priority === '' ? 10 : d.priority, track_target: d.track_target || null, track_offset: d.track_offset === undefined || d.track_offset === '' || d.track_offset === null ? 0 : d.track_offset
    };
    const row = {};
    Object.keys(fields).forEach(function (k) {
      if (bad1 && (k === 'metric' || k === 'target_subtype' || k === 'command')) return;
      try { row[k] = coerce(k, fields[k], body[k]); } catch (e) { if (!(e instanceof HttpError)) throw e; issues.push(issue('error', n.id, 'field', e.message, '字段错误：' + e.message)); bad1 = true; }
    });
    if (!bad1) { try { RULE_DEF().beforeSave(row, null, null); } catch (e) { if (!(e instanceof HttpError)) throw e; issues.push(issue('error', n.id, 'field', e.message, '字段错误：' + e.message)); bad1 = true; } }
    if (row.name && row.name.length > 150) { issues.push(issue('error', n.id, 'field', 'name is too long (max 150)', '名称过长（最多 150 字）')); bad1 = true; }
    const rid = d.rule_id === undefined || d.rule_id === null || d.rule_id === '' ? null : Number(d.rule_id);
    if (rid !== null && !existingIds[rid]) { issues.push(issue('error', n.id, 'foreign_rule', 'Rule #' + rid + ' does not belong to this greenhouse (reload the flow)', '规则 #' + rid + ' 不属于本温室（请重新加载）')); bad1 = true; }
    if (rid !== null && seenRule[rid]) { issues.push(issue('error', n.id, 'dup_rule', 'Rule #' + rid + ' appears twice - delete the copy or clear its rule id', '规则 #' + rid + ' 出现两次')); bad1 = true; }
    if (rid !== null) seenRule[rid] = true;
    if (!bad1 && Number(row.hysteresis) === 0) issues.push(issue('warning', n.id, 'zero_hysteresis', 'Hysteresis 0 - the actuator may chatter around the threshold', '回差为 0，执行器可能在阈值附近频繁切换'));
    if (!bad1 && row.track_target && (!ctx.target || ctx.target[row.track_target] === null || ctx.target[row.track_target] === undefined)) issues.push(issue('warning', n.id, 'no_target', 'Follows ' + row.track_target + ' but the greenhouse has no such target now - the fixed threshold ' + row.threshold + ' applies', '跟随 ' + row.track_target + '，但本温室当前无此目标值，使用固定阈值 ' + row.threshold));
    if (!bad1 && !row.enabled) issues.push(issue('info', n.id, 'disabled', 'Disabled - the engine ignores this rule', '已停用，引擎忽略此规则'));
    if (!bad1) rules.push(Object.assign(row, { id: rid, _node: n.id, _order: rules.length }));
  });

  // Rule-set checks per actuator type (engine groups by type: the first active rule by priority wins; released
  // only when every rule driving the type is released).
  const live = rules.filter(function (x) { return x.enabled; });
  const eff = function (x) { return control.thresholdFor(x, ctx.target); };
  const bySub = {};
  live.forEach(function (x) { (bySub[x.target_subtype] = bySub[x.target_subtype] || []).push(x); });
  Object.keys(bySub).forEach(function (st) {
    const list = bySub[st];
    const dirs = {}; list.forEach(function (x) { dirs[x.command === 'set' ? 'set' : (x.command === 'on' || x.command === 'open') ? 'up' : 'down'] = true; });
    if (dirs.up && dirs.down) list.forEach(function (x) { issues.push(issue('warning', x._node, 'conflict', 'Conflicting commands on ' + st + ': some rules switch it on/open, others off/close. The first active rule by priority wins and the release reverses it.', st + ' 存在冲突命令：部分规则开启/打开，部分关闭。按优先级第一个激活的规则生效，释放时反向执行。')); });
    else if (dirs.set && (dirs.up || dirs.down)) list.forEach(function (x) { issues.push(issue('warning', x._node, 'conflict', 'Mixed % and on/off commands on ' + st + ' - use one style per actuator', st + ' 混用了开度和开/关命令，请统一')); });
    const sets = list.filter(function (x) { return x.command === 'set'; }).map(function (x) { return Number(x.command_value); });
    if (sets.filter(function (v, i) { return sets.indexOf(v) === i; }).length > 1) {
      const pr = list.map(function (x) { return x.priority; });
      if (pr.some(function (v, i) { return pr.indexOf(v) !== i; })) list.forEach(function (x) { issues.push(issue('warning', x._node, 'same_priority', 'Different levels on ' + st + ' at equal priority - order by priority so the intended level wins', st + ' 的不同开度规则优先级相同，请调整优先级')); });
    }
    for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
      const a = list[i], b = list[j];
      if (a.metric === b.metric && a.operator === b.operator && eff(a) === eff(b) && a.command === b.command && String(a.command_value) === String(b.command_value)) issues.push(issue('warning', b._node, 'duplicate', 'Duplicates "' + a.name + '"', '与"' + a.name + '"重复'));
    }
  });
  // Mutually exclusive actuators that one band of the same metric would switch on together.
  EXCLUSIVE.forEach(function (pair) {
    (bySub[pair[0]] || []).forEach(function (a) {
      (bySub[pair[1]] || []).forEach(function (b) {
        if (a.metric !== b.metric || OPPOSE[a.command] === undefined || OPPOSE[b.command] === undefined) return;
        if (a.command !== 'on' && a.command !== 'open') return; if (b.command !== 'on' && b.command !== 'open') return;
        const ta = eff(a), tb = eff(b);
        // both active for some value: (a '<' ta and b '>' tb with tb < ta) or (a '>' ta and b '<' tb with ta < tb) or same direction
        const clash = a.operator === b.operator || (a.operator === '<' ? tb < ta : ta < tb);
        if (clash) [a, b].forEach(function (x) { issues.push(issue('warning', x._node, 'interlock', pair[0] + ' and ' + pair[1] + ' can be demanded together by "' + a.name + '" and "' + b.name + '" - the engine interlock will reject one', '"' + a.name + '" 与 "' + b.name + '" 可能同时要求 ' + pair[0] + ' 和 ' + pair[1] + '，联锁将拒绝其一')); });
      });
    });
  });
  return { rules: rules, issues: issues };
}

/** Graph for the stored rules of a greenhouse, with saved positions and unconnected palette nodes. */
function buildGraph(rules, layout) {
  layout = layout || {}; const pos = layout.positions || {}; const extras = Array.isArray(layout.extras) ? layout.extras : [];
  const nodes = [], edges = []; const have = {};
  const order = rules.slice().sort(function (a, b) { return (a.metric < b.metric ? -1 : a.metric > b.metric ? 1 : 0) || a.priority - b.priority || a.id - b.id; });
  const rowY = {}; let row = 0;
  order.forEach(function (x) {
    const s = sensorKey(x.metric), c = 'c:' + x.id, a = actionKey(x);
    rowY[c] = 30 + row * 118; row++;
    if (!have[s]) { have[s] = { id: s, type: 'sensor', data: { metric: x.metric }, ys: [] }; nodes.push(have[s]); }
    if (!have[a]) { have[a] = { id: a, type: 'action', data: { target_subtype: x.target_subtype, command: x.command, command_value: x.command === 'set' ? x.command_value : null }, ys: [] }; nodes.push(have[a]); }
    have[s].ys.push(rowY[c]); have[a].ys.push(rowY[c]);
    const cn = { id: c, type: 'condition', data: { rule_id: x.id, name: x.name, operator: x.operator, threshold: Number(x.threshold), hysteresis: x.hysteresis === null ? null : Number(x.hysteresis), priority: x.priority, enabled: x.enabled ? 1 : 0, track_target: x.track_target || null, track_offset: Number(x.track_offset || 0) } };
    nodes.push(cn); have[c] = cn;
    edges.push({ from: s, to: c }); edges.push({ from: c, to: a });
  });
  extras.forEach(function (e) {
    if (!e || have[e.id] || (e.type !== 'sensor' && e.type !== 'action')) return;
    const n = { id: e.id, type: e.type, data: e.data || {}, ys: [] }; nodes.push(n); have[e.id] = n;
  });
  // default positions: sensors | conditions | actuators; saved positions win
  const used = { sensor: [], action: [] };
  nodes.forEach(function (n) {
    const p = pos[n.id];
    if (n.type === 'condition') { n.x = p ? p[0] : 300; n.y = p ? p[1] : rowY[n.id]; }
    else {
      let y = n.ys.length ? n.ys.reduce(function (s, v) { return s + v; }, 0) / n.ys.length : 30 + (row + used[n.type].length) * 118;
      if (!p) { while (used[n.type].some(function (u) { return Math.abs(u - y) < 90; })) y += 92; used[n.type].push(y); }
      n.x = p ? p[0] : (n.type === 'sensor' ? 20 : 600); n.y = p ? p[1] : y;
    }
    n.x = Math.round(n.x); n.y = Math.round(n.y);
    delete n.ys;
  });
  return { nodes: nodes, edges: edges };
}

async function flowContext(ghId) {
  const gh = await db.one('SELECT id, code, name, name_zh, control_mode, status FROM greenhouses WHERE id=?', [ghId]);
  if (!gh) throw notFound('Greenhouse not found');
  const rules = await db.query('SELECT * FROM automation_rules WHERE greenhouse_id=? ORDER BY priority, id', [gh.id]);
  const devices = await db.query('SELECT id, code, name, subtype, status, state, protocol FROM devices WHERE greenhouse_id=? AND subtype IN (?) ORDER BY subtype, code', [gh.id, SUBTYPES()]);
  if (!Object.keys(engine.state.targets || {}).length) { try { await engine.refreshTargets(); } catch (e) { /* targets optional */ } }
  return { gh: gh, ghId: gh.id, rules: rules, devices: devices, env: engine.state.env[gh.id] || {}, target: (engine.state.targets || {})[gh.id] || null };
}

function catalog() {
  return { metrics: control.RULE_METRICS, subtypes: SUBTYPES(), commands: COMMANDS, trackable: control.TRACKABLE, openable: OPENABLE };
}
function targetSummary(t) {
  if (!t) return null;
  const out = {}; Object.keys(control.TRACKABLE).concat(['dli_target', 'photoperiod_h']).forEach(function (k) { if (t[k] !== undefined && t[k] !== null) out[k] = Number(t[k]); });
  return out;
}
function liveEnv(env) {
  const out = {}; Object.keys(env || {}).forEach(function (k) { const m = env[k]; out[k] = { value: m.value, unit: m.unit, source: m.derived ? 'derived' : m.source, at: m.at || null, what_if: !!m.what_if }; });
  return out;
}

r.get('/studio/flows/:ghId', requirePerm('climate:read'), async function (req) {
  const ctx = await flowContext(req.params.ghId);
  const layout = await storeGet('flow.' + ctx.ghId);
  const graph = buildGraph(ctx.rules, layout);
  const issues = compile(JSON.parse(JSON.stringify(graph)), ctx).issues;
  return {
    greenhouse: ctx.gh, nodes: graph.nodes, edges: graph.edges, issues: issues, live: liveEnv(ctx.env), target: targetSummary(ctx.target), devices: ctx.devices, catalog: catalog(),
    can_edit: can(req.user, 'climate:write'), can_delete: can(req.user, 'climate:delete'), at: engine.state.lastTick
  };
});

/** Validate a draft without saving. */
r.post('/studio/flows/:ghId/validate', requirePerm('climate:read'), async function (req) {
  const ctx = await flowContext(req.params.ghId);
  const c = compile(req.body || {}, ctx);
  return { issues: c.issues, rules: c.rules.length };
});

const RULE_COLS = ['name', 'metric', 'operator', 'threshold', 'hysteresis', 'target_subtype', 'command', 'command_value', 'enabled', 'priority', 'track_target', 'track_offset'];
function sameRule(a, b) {
  return RULE_COLS.every(function (k) {
    const x = a[k], y = b[k];
    if (x === null || x === undefined || y === null || y === undefined) return (x === null || x === undefined) === (y === null || y === undefined);
    if (typeof x === 'number' || typeof y === 'number') return Number(x) === Number(y);
    return String(x) === String(y);
  });
}

/** Save the flow: errors block; rules are inserted / updated / deleted to match the graph; positions stored. */
r.put('/studio/flows/:ghId', requirePerm('climate:write'), async function (req) {
  const ctx = await flowContext(req.params.ghId);
  const body = req.body || {};
  const c = compile(body, ctx);
  const errors = c.issues.filter(function (x) { return x.level === 'error'; });
  if (errors.length) throw bad(errors.length + ' error(s) in the flow - fix them before saving', { issues: c.issues });
  const keep = {}; c.rules.forEach(function (x) { if (x.id) keep[x.id] = true; });
  const del = ctx.rules.filter(function (x) { return !keep[x.id]; });
  if (del.length && !can(req.user, 'climate:delete')) throw forbidden('Missing permission: climate:delete (the flow removes ' + del.length + ' rule(s))');
  const existing = {}; ctx.rules.forEach(function (x) { existing[x.id] = x; });
  const done = { created: [], updated: [], deleted: del.map(function (x) { return x.id; }) };
  const nodeRule = {};
  await db.transaction(async function (conn) {
    for (const x of c.rules) {
      const data = {}; RULE_COLS.forEach(function (k) { data[k] = x[k]; }); data.greenhouse_id = ctx.ghId;
      if (x.id) {
        nodeRule[x._node] = x.id;
        if (sameRule(existing[x.id], data)) continue;
        await conn.query('UPDATE automation_rules SET ' + RULE_COLS.map(function (k) { return db.escapeId(k) + '=?'; }).join(', ') + ' WHERE id=? AND greenhouse_id=?', RULE_COLS.map(function (k) { return data[k]; }).concat([x.id, ctx.ghId]));
        done.updated.push({ id: x.id, data: data });
      } else {
        const cols = Object.keys(data);
        const ins = await conn.query('INSERT INTO automation_rules (' + cols.map(db.escapeId).join(',') + ') VALUES (' + cols.map(function () { return '?'; }).join(',') + ')', cols.map(function (k) { return data[k]; }));
        nodeRule[x._node] = ins.insertId; done.created.push({ id: ins.insertId, data: data });
      }
    }
    if (del.length) await conn.query('DELETE FROM automation_rules WHERE greenhouse_id=? AND id IN (?)', [ctx.ghId, del.map(function (x) { return x.id; })]);
  });
  // layout: canonical node keys (sensor by metric, condition by rule id, actuator by type+command)
  const positions = {}; const extras = []; const ins = {}, outs = {};
  (body.edges || []).forEach(function (e) { outs[e.from] = true; ins[e.to] = true; });
  (body.nodes || []).forEach(function (n) {
    const x = Math.round(Number(n.x)), y = Math.round(Number(n.y)); if (!isFinite(x) || !isFinite(y)) return;
    let key;
    if (n.type === 'condition') { if (!nodeRule[n.id]) return; key = 'c:' + nodeRule[n.id]; }
    else if (n.type === 'sensor') key = sensorKey(n.data.metric);
    else key = actionKey(n.data);
    if (positions[key]) return;
    positions[key] = [Math.max(-5000, Math.min(20000, x)), Math.max(-5000, Math.min(20000, y))];
    const connected = n.type === 'sensor' ? outs[n.id] : ins[n.id];
    if (n.type !== 'condition' && !connected) extras.push({ id: key, type: n.type, data: n.type === 'sensor' ? { metric: n.data.metric } : { target_subtype: n.data.target_subtype, command: n.data.command, command_value: n.data.command === 'set' ? n.data.command_value : null } });
  });
  await storeSet('flow.' + ctx.ghId, { positions: positions, extras: extras }, req.user.id);
  for (const x of done.created) await audit(req, 'create', 'automation_rules', x.id, Object.assign({ via: 'automation_studio' }, x.data));
  for (const x of done.updated) await audit(req, 'update', 'automation_rules', x.id, Object.assign({ via: 'automation_studio' }, x.data));
  for (const id of done.deleted) await audit(req, 'delete', 'automation_rules', id, { via: 'automation_studio' });
  await audit(req, 'studio_save', 'automation_flow', ctx.ghId, { created: done.created.map(function (x) { return x.id; }), updated: done.updated.map(function (x) { return x.id; }), deleted: done.deleted });
  const fresh = await flowContext(ctx.ghId);
  const graph = buildGraph(fresh.rules, await storeGet('flow.' + ctx.ghId));
  return { ok: true, created: done.created.length, updated: done.updated.length, deleted: done.deleted.length, nodes: graph.nodes, edges: graph.edges, issues: compile(JSON.parse(JSON.stringify(graph)), fresh).issues };
});

/** Actuator levels 0..1 by type of a greenhouse's online actuators (same as the engine's actuatorLevels). */
function levelsOf(ghId) {
  const act = {}; const devs = engine.state.devices || {};
  Object.keys(devs).forEach(function (id) {
    const d = devs[id];
    if (d.greenhouse_id !== ghId || engine.ACTUATOR_SUBTYPES.indexOf(d.subtype) < 0 || d.status !== 'online') return;
    act[d.subtype] = Math.max(act[d.subtype] || 0, engine.levelOf(d.state));
  });
  return act;
}

/**
 * Dry run: evaluate the draft (or, without nodes, the saved rules) against the live values, optionally with
 * what-if overrides {metric: value}, using the engine's decide/commandOf. Sends no command.
 */
r.post('/studio/flows/:ghId/dry-run', requirePerm('climate:read'), async function (req) {
  const ctx = await flowContext(req.params.ghId);
  const body = req.body || {};
  const graph = Array.isArray(body.nodes) ? body : buildGraph(ctx.rules, await storeGet('flow.' + ctx.ghId));
  const c = compile(JSON.parse(JSON.stringify({ nodes: graph.nodes, edges: graph.edges })), ctx);
  const ov = {};
  Object.keys(body.overrides || {}).forEach(function (k) {
    const v = body.overrides[k]; if (v === null || v === undefined || v === '') return;
    if (control.RULE_METRICS.indexOf(k) < 0) throw bad('Unknown what-if metric ' + k, { field: k });
    const n = Number(v); if (!isFinite(n)) throw bad('What-if value for ' + k + ' must be a number', { field: k });
    ov[k] = n;
  });
  // sensor values (live), what-if overrides, then the derived metrics recomputed like the engine does
  const live = ctx.env; const base = {};
  Object.keys(live).forEach(function (k) { if (!live[k].derived) base[k] = { value: live[k].value, unit: live[k].unit, source: live[k].source }; });
  Object.keys(ov).forEach(function (k) { if (k !== 'par' && k !== 'dli_lag') base[k] = { value: ov[k], unit: base[k] ? base[k].unit : null, source: 'what-if', what_if: true }; });
  const dli = engine.state.derived[ctx.ghId] ? engine.state.derived[ctx.ghId].dli || 0 : 0;
  const env = control.withDerived(base, ctx.target, dli, require('../lib/siteClock').at(ctx.ghId), engine.state.ctl);
  ['par', 'dli_lag'].forEach(function (k) { if (ov[k] !== undefined) env[k] = { value: ov[k], unit: env[k] ? env[k].unit : null, source: 'what-if', what_if: true }; else if (env[k]) env[k] = { value: env[k].value, unit: env[k].unit, source: 'derived' }; });

  const ordered = c.rules.filter(function (x) { return x.enabled; }).sort(function (a, b) {
    return a.priority - b.priority || (a.id && b.id ? a.id - b.id : a.id ? -1 : b.id ? 1 : a._order - b._order);
  });
  const levels = levelsOf(ctx.ghId);
  const dec = control.decide(ordered, env, ctx.target, levels, engine.state.ctl);
  const now = Date.now(); const auto = ctx.gh.control_mode === 'auto';
  const groups = Object.keys(dec).map(function (st) {
    const g = dec[st]; const act = g.active || g.allReleased;
    const cmd = act ? control.commandOf(g) : null;
    const devs = ctx.devices.filter(function (d) { return d.subtype === st; });
    const key = ctx.ghId + ':' + st; const last = engine.state.lastAutoSwitch[key];
    const dwell = last ? Math.max(0, Math.ceil((engine.state.minDwellMs - (now - last)) / 1000)) : 0;
    const devOut = devs.map(function (d) { return { id: d.id, code: d.code, status: d.status, state: d.state, would_change: !!cmd && d.status === 'online' && String(d.state) !== cmd.state }; });
    const change = devOut.some(function (d) { return d.would_change; });
    let note = null;
    if (!act) note = 'hold';
    else if (!devs.length) note = 'no_device';
    else if (!change) note = 'already';
    else if (!auto) note = 'not_auto';
    else if (dwell > 0) note = 'dwell';
    return {
      subtype: st, decision: g.active ? 'activate' : g.allReleased ? 'release' : 'hold', inhibit: g.inhibit || null,
      rule_node: cmd ? cmd.rule._node : g.rule._node, rule_id: cmd ? cmd.rule.id : g.rule.id, rule_name: cmd ? cmd.rule.name : g.rule.name,
      cmd: cmd ? cmd.cmd : null, value: cmd ? cmd.value : null, state: cmd ? cmd.state : null, level: cmd ? cmd.level : levels[st] || 0,
      devices: devOut, would_switch: change && auto && dwell === 0, dwell_s: dwell, note: note
    };
  });
  const rules = c.rules.map(function (x) {
    const m = env[x.metric]; const th = control.thresholdFor(x, ctx.target); const hy = Number(x.hysteresis) || 0;
    let state = 'no_data';
    if (m) { const on = x.operator === '>' ? m.value > th : m.value < th; const rel = x.operator === '>' ? m.value < th - hy : m.value > th + hy; state = on ? 'active' : rel ? 'released' : 'band'; }
    return { node: x._node, rule_id: x.id, name: x.name, enabled: !!x.enabled, metric: x.metric, value: m ? m.value : null, what_if: !!(m && m.what_if), operator: x.operator, threshold: Math.round(th * 100) / 100, hysteresis: hy, state: x.enabled ? state : 'disabled', target_subtype: x.target_subtype };
  });
  return { at: engine.state.lastTick, control_mode: ctx.gh.control_mode, env: liveEnv(env), overrides: ov, rules: rules, groups: groups, issues: c.issues, sent: false };
});

module.exports = { router: r, seedDemo: seedDemo, compile: compile, buildGraph: buildGraph };
