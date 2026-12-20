'use strict';
const crypto = require('crypto');
const { Router, HttpError, bad, notFound } = require('../lib/http');
const { requirePerm, audit, hashPassword, verifyPassword } = require('../lib/auth');
const { coerce } = require('../lib/resource');
const engine = require('../cps/engine');
const heartbeat = require('../cps/heartbeat'); // registers with the engine tick
const db = require('../db');

const r = new Router();       // authenticated
const ingest = new Router();  // device-authenticated (X-Device-Key)

function cmdError(e) { if (e.status) return new HttpError(e.status, e.code || 'command_failed', e.message); return e; }

// ---------------- Climate targets (closed loop: crop & growth stage -> control setpoints) ----------------
/** Each greenhouse's target from the crops growing in it, the active corrections, and the rules that follow it. */
r.get('/climate-targets', requirePerm('climate:read'), async function (req) {
  if (req.query.refresh === '1' || !Object.keys(engine.state.targets || {}).length) await engine.refreshTargets();
  const t = engine.state.targets;
  const rules = await db.query('SELECT id, greenhouse_id, name, metric, operator, threshold, track_target, track_offset, target_subtype, command, enabled FROM automation_rules ORDER BY priority, id');
  const adj = await db.query('SELECT id, greenhouse_id, field, delta, source_code, reason, expires_at FROM climate_adjustments WHERE expires_at > NOW() ORDER BY expires_at');
  const env = engine.state.env;
  return { rows: Object.keys(t).map(function (id) {
    const x = t[id]; const e = env[id] || {};
    return Object.assign({}, x, {
      now: { temperature: e.temperature ? e.temperature.value : null, humidity: e.humidity ? e.humidity.value : null, soil_moisture: e.soil_moisture ? e.soil_moisture.value : null, co2: e.co2 ? e.co2.value : null },
      dli_today: engine.state.derived[id] ? engine.state.derived[id].dli : null, par: engine.state.derived[id] && engine.state.derived[id].par ? engine.state.derived[id].par.value : null,
      inhibit: Object.keys(engine.state.inhibit || {}).filter(function (k) { return k.split(':')[0] === String(id); }).reduce(function (o, k) { o[k.split(':')[1]] = engine.state.inhibit[k]; return o; }, {}),
      rules: rules.filter(function (r) { return String(r.greenhouse_id) === String(id); }).map(function (r) { return Object.assign(r, { effective: Math.round(require('../cps/targets').thresholdOf(r, t) * 10) / 10 }); }),
      corrections: adj.filter(function (a) { return String(a.greenhouse_id) === String(id); })
    });
  }) };
});

// ---------------- Live environment & devices ----------------
r.get('/cps/live', requirePerm('devices:read'), async function () {
  return { at: engine.state.lastTick, env: engine.state.env, greenhouses: Object.keys(engine.state.greenhouses).map(function (k) { const g = engine.state.greenhouses[k]; return { id: g.id, code: g.code, status: g.status, control_mode: g.control_mode, irrigation_mode: g.irrigation_mode }; }) };
});

r.get('/devices-stats', requirePerm('devices:read'), async function () {
  const st = await db.query('SELECT status, COUNT(*) AS n FROM devices GROUP BY status');
  const ty = await db.query('SELECT device_type, COUNT(*) AS n FROM devices GROUP BY device_type ORDER BY n DESC');
  const groups = await db.one('SELECT COUNT(*) AS n FROM zones');
  const s = { total: 0 }; st.forEach(function (x) { s[x.status] = x.n; s.total += x.n; });
  return { by_status: s, by_type: ty, groups: groups.n };
});

r.get('/greenhouses/:id/devices', requirePerm('devices:read'), async function (req) {
  const devs = await db.query('SELECT d.id, d.code, d.name, d.device_type, d.subtype, d.zone_id, d.status, d.state, d.protocol, d.last_seen_at, d.pos_x, d.pos_y, d.pos_z, d.is_critical, z.code AS zone_code FROM devices d LEFT JOIN zones z ON z.id=d.zone_id WHERE d.greenhouse_id=? ORDER BY d.device_type, d.code', [req.params.id]);
  const latest = await db.query('SELECT device_id, metric, value, unit, quality, source, recorded_at FROM sensor_latest WHERE greenhouse_id=?', [req.params.id]);
  devs.forEach(function (d) { d.readings = latest.filter(function (l) { return l.device_id === d.id; }); });
  return { rows: devs };
});

/** History for a greenhouse metric, bucketed. Only real stored readings; buckets without data are omitted. */
r.get('/greenhouses/:id/history', requirePerm('devices:read'), async function (req) {
  const metrics = String(req.query.metrics || 'temperature,humidity,co2').split(',').slice(0, 6);
  const hours = Math.min(Math.max(parseInt(req.query.hours, 10) || 24, 1), 24 * 31);
  const bucket = hours <= 24 ? 900 : hours <= 168 ? 3600 : 6 * 3600;
  const rows = await db.query('SELECT metric, FROM_UNIXTIME(FLOOR(UNIX_TIMESTAMP(recorded_at)/?)*?) AS t, ROUND(AVG(value),2) AS v, MAX(unit) AS unit, MIN(source) AS source FROM sensor_readings WHERE greenhouse_id=? AND metric IN (?) AND quality=\'good\' AND recorded_at >= DATE_SUB(NOW(), INTERVAL ? HOUR) GROUP BY metric, t ORDER BY t', [bucket, bucket, req.params.id, metrics, hours]);
  const out = {}; metrics.forEach(function (m) { out[m] = []; });
  rows.forEach(function (x) { out[x.metric].push({ t: x.t, v: x.v, unit: x.unit, source: x.source }); });
  return { bucket_seconds: bucket, series: out };
});

r.get('/devices/:id/readings', requirePerm('devices:read'), async function (req) {
  const hours = Math.min(parseInt(req.query.hours, 10) || 24, 744);
  return { rows: await db.query('SELECT metric, value, unit, quality, source, recorded_at FROM sensor_readings WHERE device_id=? AND recorded_at >= DATE_SUB(NOW(), INTERVAL ? HOUR) ORDER BY recorded_at DESC LIMIT 2000', [req.params.id, hours]) };
});
r.get('/devices/:id/commands', requirePerm('devices:read'), async function (req) {
  return { rows: await db.query('SELECT dc.*, u.username FROM device_commands dc LEFT JOIN users u ON u.id=dc.requested_by WHERE dc.device_id=? ORDER BY dc.id DESC LIMIT 100', [req.params.id]) };
});

/** Operator command. Authorization: control:operate. Engine enforces mode checks and interlocks. */
r.post('/devices/:id/command', requirePerm('control:operate'), async function (req) {
  const b = req.body || {};
  const command = coerce('command', { type: 'enum', required: true, values: ['on', 'off', 'open', 'close', 'set'] }, b.command);
  try {
    const id = await engine.issueCommand({ deviceId: Number(req.params.id), command: command, value: b.value === undefined ? null : String(b.value), origin: 'manual', userId: req.user.id, reason: coerce('reason', { type: 'string' }, b.reason) });
    await audit(req, 'command', 'devices', req.params.id, { command: command, value: b.value });
    return { ok: true, command_id: id };
  } catch (e) { throw cmdError(e); }
});

/** One read through the device's adapter, without storing anything. Used to check wiring and register maps. */
r.post('/devices/:id/test', requirePerm('devices:write'), async function (req) {
  const d = await db.one('SELECT id, code, name, device_type, subtype, greenhouse_id, zone_id, protocol, address, ip_address, register_map FROM devices WHERE id=?', [req.params.id]);
  if (!d) throw notFound();
  if (d.protocol === 'camera') { // one still image, not stored
    const cam = require('../lib/cameraCapture'); const t1 = Date.now();
    try { const o = cam.validate(d.address, d.register_map); const s = await cam.fetchSnapshot(d.address, o); const sz = cam.imageSize(s.buf, s.mime); return { ok: true, protocol: 'camera', readings: [], ms: s.ms, note: s.mime.replace('image/', '').toUpperCase() + (sz.w ? ' ' + sz.w + '×' + sz.h : '') + ', ' + Math.round(s.buf.length / 1000) + ' kB. Nothing stored; use Capture now to save a photo.', image: 'data:' + s.mime + ';base64,' + s.buf.toString('base64') }; }
    catch (e) { return { ok: false, protocol: 'camera', error: String(e.message || e), ms: Date.now() - t1 }; }
  }
  const adapter = engine.adapters[d.protocol];
  if (!adapter) throw bad('No adapter for protocol ' + d.protocol);
  const t0 = Date.now();
  try {
    const readings = await Promise.race([adapter.read(d), new Promise(function (res, rej) { setTimeout(function () { rej(new Error('No answer within 15 s')); }, 15000); })]);
    return { ok: true, protocol: d.protocol, readings: readings, ms: Date.now() - t0, note: readings === null ? 'Push device: it sends data to /api/ingest, nothing to poll' : undefined };
  } catch (e) {
    return { ok: false, protocol: d.protocol, error: String(e.message || e), ms: Date.now() - t0 };
  }
});

/** IP camera: take one photo now and store it in Crop Vision (analysed unless the camera's analyse option is false). */
r.post('/devices/:id/capture', requirePerm('devices:write'), async function (req) {
  const d = await db.one('SELECT * FROM devices WHERE id=?', [req.params.id]);
  if (!d) throw notFound();
  if (d.protocol !== 'camera') throw bad('Only devices with protocol camera can capture photos');
  let out;
  try { out = await require('../lib/cameraCapture').capture(db, d, req.user.id); }
  catch (e) { throw new HttpError(e.status || 502, 'capture_failed', e.message); }
  await audit(req, 'capture', 'crop_images', out.id, { device_id: d.id });
  return out;
});

/** Generate a per-device API key for HTTP push devices (ESP32). Shown once. */
r.post('/devices/:id/api-key', requirePerm('devices:write'), async function (req) {
  const d = await db.one('SELECT id, code FROM devices WHERE id=?', [req.params.id]);
  if (!d) throw notFound();
  const key = 'ghn_' + d.id + '_' + crypto.randomBytes(24).toString('hex');
  await db.query('UPDATE devices SET api_key_hash=? WHERE id=?', [await hashPassword(key), d.id]);
  await audit(req, 'api_key', 'devices', d.id);
  return { device_id: d.id, api_key: key, note: 'Store this key on the device. It cannot be shown again.' };
});

r.put('/greenhouses/:id/mode', requirePerm('control:mode'), async function (req) {
  const b = req.body || {}; const sets = {};
  if (b.control_mode !== undefined) sets.control_mode = coerce('control_mode', { type: 'enum', values: ['auto', 'manual', 'maintenance'] }, b.control_mode);
  if (b.irrigation_mode !== undefined) sets.irrigation_mode = coerce('irrigation_mode', { type: 'enum', values: ['auto', 'manual', 'schedule'] }, b.irrigation_mode);
  if (b.climate_profile_id !== undefined) sets.climate_profile_id = coerce('climate_profile_id', { type: 'int' }, b.climate_profile_id);
  const keys = Object.keys(sets);
  if (!keys.length) throw bad('Nothing to update');
  const res = await db.query('UPDATE greenhouses SET ' + keys.map(function (k) { return k + '=?'; }).join(', ') + ' WHERE id=?', keys.map(function (k) { return sets[k]; }).concat([req.params.id]));
  if (!res.affectedRows) throw notFound();
  await audit(req, 'mode', 'greenhouses', req.params.id, sets);
  await engine.logEvent(Number(req.params.id), null, 'control', 'info', 'Mode changed: ' + keys.map(function (k) { return k + '=' + sets[k]; }).join(', ') + ' by ' + req.user.username, '模式变更：' + keys.map(function (k) { return k + '=' + sets[k]; }).join('，') + '（' + req.user.username + '）');
  return { ok: true };
});

r.post('/greenhouses/:id/emergency-stop', requirePerm('control:operate'), async function (req) {
  await engine.emergencyStop(Number(req.params.id), req.user.id);
  await audit(req, 'emergency_stop', 'greenhouses', req.params.id);
  return { ok: true };
});

/** Communication log of one device: its last reads, writes and pushes with timing and errors (in memory, lib/commLog.js). */
r.get('/devices/:id/comm-log', requirePerm('devices:read'), async function (req) {
  const d = await db.one('SELECT id, code, name, protocol, status, last_seen_at FROM devices WHERE id=?', [req.params.id]);
  if (!d) throw notFound();
  const q = req.query || {};
  if (q.dir && ['read', 'write', 'push'].indexOf(q.dir) < 0) throw bad('dir must be read, write or push', { field: 'dir' });
  return Object.assign({ device: d }, require('../lib/commLog').get(d.id, { errors: q.errors === '1', dir: q.dir, limit: q.limit }));
});
/** Stored communication history of one device (failures, recoveries, hourly counters): ?days=7&limit=200 */
r.get('/devices/:id/comm-history', requirePerm('devices:read'), async function (req) {
  const d = await db.one('SELECT id, code, name, protocol, status, greenhouse_id FROM devices WHERE id=?', [req.params.id]);
  if (!d) throw notFound();
  return Object.assign({ device: d }, await require('../lib/commLog').history(d.id, { days: req.query.days, limit: req.query.limit }));
});
/** Communication health of all devices over the last hours (?hours=24), worst failure share first. */
r.get('/cps/comm-health', requirePerm('devices:read'), async function (req) {
  return require('../lib/commLog').health(req.query.hours);
});
r.del('/devices/:id/comm-log', requirePerm('devices:write'), async function (req) {
  const d = await db.one('SELECT id FROM devices WHERE id=?', [req.params.id]);
  if (!d) throw notFound();
  require('../lib/commLog').clear(d.id);
  return { ok: true };
});

/** Clocks: the server's time zone, each greenhouse's site time zone and which clock its time-of-day control follows (control.clock). */
/** Server heartbeat to field controllers (cps/heartbeat.js): period, counter and delivery per watchdog device. */
r.get('/cps/heartbeat', requirePerm('greenhouse:read'), async function () {
  return heartbeat.status();
});
r.get('/cps/clock', requirePerm('greenhouse:read'), async function () {
  const sc = require('../lib/siteClock');
  await sc.load(db);
  const ghs = await db.query('SELECT g.id, g.code, s.code AS site_code, s.timezone FROM greenhouses g LEFT JOIN sites s ON s.id=g.site_id ORDER BY g.code');
  return sc.describe(ghs);
});

/** Sensor fault detection: stuck, spike, noise and peer disagreement over the last 15 minutes (lib/sensorHealth.js). */
r.get('/sensors/health', requirePerm('devices:read'), async function (req) {
  const sh = require('../lib/sensorHealth');
  if (req.query.refresh === '1') sh.evaluate();
  const rep = sh.report(function (gid) { const g = engine.state.greenhouses[gid]; return g ? g.code : null; });
  const devices = Object.keys(engine.state.devices).map(function (k) { return engine.state.devices[k]; }).filter(function (d) { return d.device_type === 'sensor'; });
  rep.devices = { sensors: devices.length, online: devices.filter(function (d) { return d.status === 'online'; }).length, offline: devices.filter(function (d) { return d.status === 'offline'; }).length, fault: devices.filter(function (d) { return d.status === 'fault'; }).length };
  rep.out_of_range = await db.query("SELECT sl.device_id, d.code AS device_code, sl.metric, sl.value, sl.unit, sl.recorded_at FROM sensor_latest sl JOIN devices d ON d.id=sl.device_id WHERE sl.quality='bad' ORDER BY d.code");
  rep.test_faults = Array.from(engine.adapters.simulated.faults.keys()).map(function (id) { return { device_id: id, fault: engine.adapters.simulated.faults.get(id).type }; });
  const types = {}; rep.faults.forEach(function (f) { types[f.type] = (types[f.type] || 0) + 1; });
  rep.summary = { series: rep.series.length, ok: rep.series.filter(function (x) { return x.status === 'ok'; }).length, learning: rep.series.filter(function (x) { return x.status === 'learning'; }).length, faulty_series: rep.series.filter(function (x) { return x.status === 'fault'; }).length, by_type: types, out_of_range: rep.out_of_range.length };
  return rep;
});

// ---------------- Simulation controls (testing disconnection/recovery) ----------------
r.post('/simulation/devices/:id/disconnect', requirePerm('devices:write'), async function (req) {
  engine.adapters.simulated.disconnected.add(Number(req.params.id));
  await audit(req, 'sim_disconnect', 'devices', req.params.id);
  return { ok: true, note: 'Simulated communication loss; device goes offline after 3 failed polls' };
});
r.post('/simulation/devices/:id/reconnect', requirePerm('devices:write'), async function (req) {
  engine.adapters.simulated.disconnected.delete(Number(req.params.id));
  return { ok: true };
});
r.post('/simulation/devices/:id/fault', requirePerm('devices:write'), async function (req) {
  const type = coerce('fault', { type: 'enum', required: true, values: ['none', 'stuck', 'drift', 'spike', 'noise'] }, (req.body || {}).fault);
  const d = await db.one('SELECT id, protocol, device_type FROM devices WHERE id=?', [req.params.id]);
  if (!d) throw notFound('Device not found');
  if (d.protocol !== 'simulated' || d.device_type !== 'sensor') throw bad('Test faults apply to simulated sensors only');
  engine.adapters.simulated.setFault(d.id, type);
  await audit(req, 'sim_fault', 'devices', d.id, { fault: type });
  return { ok: true, fault: type };
});
r.post('/simulation/greenhouses/:id/leak', requirePerm('devices:write'), async function (req) {
  const sim = engine.state.sims[req.params.id]; if (!sim) throw notFound();
  sim.leak = !!(req.body && req.body.on); return { ok: true, leak: sim.leak };
});

// ---------------- Alarms & events ----------------
r.get('/alarms', requirePerm('alarms:read'), async function (req) {
  const where = []; const p = [];
  const status = req.query.status || 'open';
  if (status === 'open') where.push("a.status IN ('active','acknowledged')"); else if (status !== 'all') { where.push('a.status=?'); p.push(status); }
  if (req.query.level && req.query.level !== 'all') { where.push('a.level=?'); p.push(req.query.level); }
  if (req.query.greenhouse_id && req.query.greenhouse_id !== 'all') { where.push('a.greenhouse_id=?'); p.push(req.query.greenhouse_id); }
  if (req.query.from) { where.push('a.raised_at >= ?'); p.push(coerce('from', { type: 'date' }, req.query.from) + ' 00:00:00'); }
  if (req.query.to) { where.push('a.raised_at <= ?'); p.push(coerce('to', { type: 'date' }, req.query.to) + ' 23:59:59'); }
  const rows = await db.query("SELECT a.*, g.code AS greenhouse_code, d.code AS device_code, d.name AS device_name, u.username AS acknowledged_by_name FROM alarms a LEFT JOIN greenhouses g ON g.id=a.greenhouse_id LEFT JOIN devices d ON d.id=a.device_id LEFT JOIN users u ON u.id=a.acknowledged_by" + (where.length ? ' WHERE ' + where.join(' AND ') : '') + " ORDER BY FIELD(a.level,'critical','major','minor'), a.raised_at DESC LIMIT 500", p);
  return { rows: rows };
});
r.get('/alarms/stats', requirePerm('alarms:read'), async function (req) {
  const open = await db.query("SELECT level, COUNT(*) AS n FROM alarms WHERE status IN ('active','acknowledged') GROUP BY level");
  const lv = { critical: 0, major: 0, minor: 0 }; open.forEach(function (x) { lv[x.level] = x.n; });
  const ev = await db.one('SELECT COUNT(*) AS n FROM events WHERE created_at >= CURDATE()');
  const al = await db.one('SELECT COUNT(*) AS n FROM alarms WHERE raised_at >= CURDATE()');
  const cleared = await db.one("SELECT COUNT(*) AS n FROM alarms WHERE status='cleared' AND cleared_at >= CURDATE()");
  const trend = await db.query("SELECT DATE(raised_at) AS d, level, COUNT(*) AS n FROM alarms WHERE raised_at >= DATE_SUB(CURDATE(), INTERVAL 6 DAY) GROUP BY d, level ORDER BY d");
  return { open: lv, events_today: ev.n + al.n, cleared_today: cleared.n, trend: trend };
});
r.post('/alarms/:id/ack', requirePerm('alarms:ack'), async function (req) {
  const res = await db.query("UPDATE alarms SET status='acknowledged', acknowledged_at=?, acknowledged_by=? WHERE id=? AND status='active'", [db.now(), req.user.id, req.params.id]);
  if (!res.affectedRows) throw bad('Alarm is not active');
  await audit(req, 'ack', 'alarms', req.params.id);
  return { ok: true };
});
/** Manual clear is allowed only when the triggering condition is no longer present (engine re-raises otherwise). */
r.post('/alarms/:id/clear', requirePerm('alarms:ack'), async function (req) {
  const res = await db.query("UPDATE alarms SET status='cleared', cleared_at=? WHERE id=? AND status IN ('active','acknowledged')", [db.now(), req.params.id]);
  if (!res.affectedRows) throw bad('Alarm is not open');
  await audit(req, 'clear', 'alarms', req.params.id);
  return { ok: true };
});
r.get('/events', requirePerm('alarms:read'), async function (req) {
  const limit = Math.min(parseInt(req.query.limit, 10) || 50, 500);
  const where = []; const p = [];
  if (req.query.category && req.query.category !== 'all') { where.push('e.category=?'); p.push(req.query.category); }
  if (req.query.greenhouse_id && req.query.greenhouse_id !== 'all') { where.push('e.greenhouse_id=?'); p.push(req.query.greenhouse_id); }
  return { rows: await db.query('SELECT e.*, g.code AS greenhouse_code FROM events e LEFT JOIN greenhouses g ON g.id=e.greenhouse_id' + (where.length ? ' WHERE ' + where.join(' AND ') : '') + ' ORDER BY e.id DESC LIMIT ' + limit, p) };
});

// ---------------- Climate ----------------
r.get('/climate/:ghId', requirePerm('climate:read'), async function (req) {
  const gh = await db.one('SELECT g.*, cp.code AS profile_code, cp.name AS profile_name, cp.temp_min, cp.temp_max, cp.hum_min, cp.hum_max, cp.co2_min, cp.co2_max, cp.light_min, cp.light_max, cp.frost_protect_temp, cp.is_verified FROM greenhouses g LEFT JOIN climate_profiles cp ON cp.id=g.climate_profile_id WHERE g.id=?', [req.params.ghId]);
  if (!gh) throw notFound();
  const actuators = await db.query("SELECT id, code, name, subtype, status, state, protocol FROM devices WHERE greenhouse_id=? AND subtype IN ('ventilation_fan','circulation_fan','heater','cooling_pad','roof_vent','side_window','shade_curtain','grow_light','dehumidifier','co2_doser','mist_system') ORDER BY FIELD(subtype,'ventilation_fan','roof_vent','side_window','shade_curtain','heater','cooling_pad','mist_system','grow_light','dehumidifier','co2_doser','circulation_fan'), code", [gh.id]);
  const rules = await db.query('SELECT * FROM automation_rules WHERE greenhouse_id=? ORDER BY priority, id', [gh.id]);
  const env = engine.state.env[gh.id] || {};
  // Climate physics derived from the measured temperature and humidity (lib/formulas.js) - labelled as derived
  const F = require('../lib/formulas');
  let vpd = null, dew = null, leafVpd = null;
  if (env.temperature && env.humidity) {
    const T = env.temperature.value, RH = Math.min(100, Math.max(0, env.humidity.value)); const src = env.temperature.source; // saturated above 100 %
    vpd = { value: Math.round(F.climate.vpd(T, RH) * 100) / 100, unit: 'kPa', source: src, derived: true };
    const td = F.climate.dewPoint(T, RH); if (td !== null) dew = { value: Math.round(td * 10) / 10, unit: '°C', margin: Math.round(((env.leaf_temperature ? env.leaf_temperature.value : T) - td) * 10) / 10, source: src, derived: true };
    if (env.leaf_temperature) leafVpd = { value: Math.round(F.climate.leafVpd(env.leaf_temperature.value, T, RH) * 100) / 100, unit: 'kPa', source: src, derived: true };
  }
  return { greenhouse: gh, env: env, vpd: vpd, dew_point: dew, leaf_vpd: leafVpd, actuators: actuators, rules: rules };
});

// ---------------- Irrigation ----------------
const MAP_SUBTYPES = ['irrigation_pump', 'fertigation_pump', 'dosing_pump_a', 'dosing_pump_b', 'acid_pump', 'ec_supply', 'ph_supply', 'ec_drain', 'ph_drain', 'valve', 'water_level', 'nutrient_level_a', 'nutrient_level_b', 'flow', 'pressure', 'soil_moisture'];
/** Irrigation map data: the site layout, this greenhouse's zones with today's irrigation and its hydraulic devices. */
async function irrigationMap(gid) {
  const td = require('../lib/siteClock').today(gid);
  const site = await db.query("SELECT g.id, g.code, g.name, g.name_zh, g.length_m, g.width_m, g.height_m, g.site_x_m, g.site_y_m, g.site_rotation_deg, g.irrigation_mode, " +
    "(SELECT COUNT(*) FROM irrigation_runs r WHERE r.greenhouse_id=g.id AND r.run_date='" + td + "' AND r.status='running') AS running, " +
    "(SELECT IFNULL(SUM(r.water_l),0) FROM irrigation_runs r WHERE r.greenhouse_id=g.id AND r.run_date='" + td + "') AS water_l " +
    'FROM greenhouses g WHERE g.site_id=(SELECT site_id FROM greenhouses WHERE id=?) ORDER BY g.code', [gid]);
  const zones = await db.query('SELECT id, code, name, zone_type, area_m2 FROM zones WHERE greenhouse_id=? ORDER BY code', [gid]);
  const runs = await db.query("SELECT zone_id, COUNT(*) AS runs, IFNULL(SUM(water_l),0) AS water_l, IFNULL(SUM(nutrient_a_l+nutrient_b_l),0) AS nutrient_l, SUM(status='running') AS running, SUM(status='completed') AS completed, SUM(status='aborted') AS aborted FROM irrigation_runs WHERE greenhouse_id=? AND run_date='" + td + "' AND status IN ('running','completed','aborted') GROUP BY zone_id", [gid]);
  const devices = await db.query('SELECT d.id, d.code, d.name, d.device_type, d.subtype, d.status, d.state, d.pos_x, d.pos_y, d.pos_z, z.code AS zone_code FROM devices d LEFT JOIN zones z ON z.id=d.zone_id WHERE d.greenhouse_id=? AND d.subtype IN (?) ORDER BY d.code', [gid, MAP_SUBTYPES]);
  const latest = devices.length ? await db.query('SELECT device_id, metric, value, unit, quality, source FROM sensor_latest WHERE device_id IN (?)', [devices.map(function (d) { return d.id; })]) : [];
  devices.forEach(function (d) { d.readings = latest.filter(function (l) { return l.device_id === d.id; }); });
  zones.forEach(function (z) {
    const r = runs.filter(function (x) { return x.zone_id === z.id; })[0];
    z.runs = r ? Number(r.runs) : 0; z.water_l = r ? Number(r.water_l) : 0; z.nutrient_l = r ? Number(r.nutrient_l) : 0;
    z.status = !r ? 'idle' : Number(r.running) ? 'running' : Number(r.aborted) ? 'aborted' : 'completed';
  });
  return { site: site, zones: zones, devices: devices };
}

r.get('/irrigation/:ghId', requirePerm('irrigation:read'), async function (req) {
  const gid = req.params.ghId;
  const gh = await db.one('SELECT id, code, irrigation_mode, area_m2 FROM greenhouses WHERE id=?', [gid]);
  if (!gh) throw notFound();
  const td = require('../lib/siteClock').today(gh.id); // the greenhouse's today (site clock when control.clock = site)
  const today = await db.one("SELECT COUNT(*) AS cycles, IFNULL(SUM(TIMESTAMPDIFF(MINUTE, started_at, IFNULL(ended_at, NOW()))),0) AS minutes, IFNULL(SUM(water_l),0) AS water, IFNULL(SUM(nutrient_a_l+nutrient_b_l),0) AS nutrient, SUM(status='completed') AS completed, SUM(status='aborted') AS aborted FROM irrigation_runs WHERE greenhouse_id=? AND run_date='" + td + "' AND status IN ('completed','running','aborted')", [gid]);
  const area = await db.one("SELECT IFNULL(SUM(z.area_m2),0) AS a FROM zones z WHERE z.greenhouse_id=? AND z.id IN (SELECT zone_id FROM irrigation_runs WHERE greenhouse_id=? AND run_date='" + td + "')", [gid, gid]);
  const plans = await db.query("SELECT p.*, z.code AS zone_code, r.id AS run_id, r.status AS run_status, r.water_l, r.abort_reason, r.decision, r.planned_duration_min AS run_minutes FROM irrigation_plans p JOIN zones z ON z.id=p.zone_id LEFT JOIN irrigation_runs r ON r.plan_id=p.id AND r.run_date='" + td + "' WHERE p.greenhouse_id=? ORDER BY p.start_time", [gid]);
  const manualRuns = await db.query("SELECT r.*, z.code AS zone_code FROM irrigation_runs r JOIN zones z ON z.id=r.zone_id WHERE r.greenhouse_id=? AND r.run_date='" + td + "' AND r.plan_id IS NULL ORDER BY r.id", [gid]);
  const system = await db.query("SELECT d.id, d.code, d.name, d.subtype, d.status, d.state, z.code AS zone_code FROM devices d LEFT JOIN zones z ON z.id=d.zone_id WHERE d.greenhouse_id=? AND d.subtype IN ('irrigation_pump','valve','fertigation_pump') ORDER BY FIELD(d.subtype,'irrigation_pump','valve','fertigation_pump'), d.code", [gid]);
  const trend = await db.query("SELECT usage_date AS d, resource, amount, source FROM resource_usage WHERE greenhouse_id=? AND resource IN ('water_l','nutrient_l') AND usage_date >= DATE_SUB('" + td + "', INTERVAL 6 DAY) ORDER BY usage_date", [gid]);
  const env = engine.state.env[gid] || {};
  const zones = await db.query("SELECT id, code, name, area_m2 FROM zones WHERE greenhouse_id=? AND zone_type IN ('production','nursery','irrigation') ORDER BY code", [gid]);
  const map = await irrigationMap(gid);
  return { map: map, greenhouse: gh, today: { cycles: today.cycles, minutes: Number(today.minutes), water_l: Number(today.water), nutrient_l: Number(today.nutrient), completed: Number(today.completed || 0), aborted: Number(today.aborted || 0), area_m2: Number(area.a), efficiency: today.cycles ? Math.round(1000 * Number(today.completed || 0) / today.cycles) / 10 : null }, plans: plans, manual_runs: manualRuns, system: system, tanks: { water: env.tank_level || null, nutrient_a: env.nutrient_a_level || null, nutrient_b: env.nutrient_b_level || null, flow: env.water_flow || null, pressure: env.irrigation_pressure || null }, trend: trend, zones: zones };
});

r.post('/irrigation/runs', requirePerm('control:operate'), async function (req) {
  const b = req.body || {};
  const zoneId = coerce('zone_id', { type: 'int', required: true }, b.zone_id);
  const dur = coerce('duration_min', { type: 'int', required: true, min: 1 }, b.duration_min);
  if (dur > 120) throw bad('Manual runs are limited to 120 minutes');
  const zone = await db.one('SELECT z.*, g.irrigation_mode FROM zones z JOIN greenhouses g ON g.id=z.greenhouse_id WHERE z.id=?', [zoneId]);
  if (!zone) throw notFound('Zone not found');
  const busy = await db.one("SELECT id FROM irrigation_runs WHERE zone_id=? AND status='running'", [zoneId]);
  if (busy) throw bad('Zone is already irrigating (run #' + busy.id + ')');
  const ins = await db.query("INSERT INTO irrigation_runs (greenhouse_id, zone_id, run_date, trigger_type, planned_duration_min, started_at, status, source) VALUES (?,?,?,?,?,?,'running','simulated')", [zone.greenhouse_id, zoneId, require('../lib/siteClock').today(zone.greenhouse_id), 'manual', dur, db.now()]);
  const run = { id: ins.insertId, greenhouse_id: zone.greenhouse_id, zone_id: zoneId, planned_duration_min: dur, nutrient_a_l: 0, nutrient_b_l: 0 };
  try { await engine.startRun(run); }
  catch (e) { await engine.stopRun(run, 'aborted', e.message); throw cmdError(Object.assign(e, { status: e.status || 409 })); }
  await audit(req, 'start_irrigation', 'zones', zoneId, { duration_min: dur });
  return { id: ins.insertId };
});
r.post('/irrigation/runs/:id/stop', requirePerm('control:operate'), async function (req) {
  const run = await db.one("SELECT r.*, p.nutrient_a_l AS plan_a, p.nutrient_b_l AS plan_b FROM irrigation_runs r LEFT JOIN irrigation_plans p ON p.id=r.plan_id WHERE r.id=? AND r.status='running'", [req.params.id]);
  if (!run) throw bad('Run is not running');
  await engine.stopRun(run, 'aborted', 'Stopped by ' + req.user.username);
  await audit(req, 'stop_irrigation', 'irrigation_runs', run.id);
  return { ok: true };
});

// ---------------- Maintenance ----------------
r.get('/maintenance/stats', requirePerm('maintenance:read'), async function () {
  const dev = await db.query('SELECT status, COUNT(*) AS n FROM devices GROUP BY status');
  const s = { total: 0 }; dev.forEach(function (x) { s[x.status] = x.n; s.total += x.n; });
  const needs = await db.one("SELECT COUNT(DISTINCT device_id) AS n FROM pm_plans WHERE enabled=1 AND next_due <= DATE_ADD(CURDATE(), INTERVAL 7 DAY)");
  const open = await db.one("SELECT COUNT(*) AS n FROM maintenance_orders WHERE status IN ('open','in_progress')");
  const done = await db.one("SELECT COUNT(*) AS n, IFNULL(SUM(cost),0) AS cost, IFNULL(SUM(downtime_hours),0) AS downtime FROM maintenance_orders WHERE status='completed' AND completed_at >= ?", [db.today().slice(0, 8) + '01']);
  const schedule = await db.query("SELECT p.id, p.next_due, p.task, d.code AS device_code, d.name AS device_name FROM pm_plans p JOIN devices d ON d.id=p.device_id WHERE p.enabled=1 AND p.next_due <= DATE_ADD(CURDATE(), INTERVAL 7 DAY) ORDER BY p.next_due LIMIT 10");
  const recent = await db.query("SELECT m.*, d.code AS device_code, d.name AS device_name FROM maintenance_orders m JOIN devices d ON d.id=m.device_id ORDER BY m.id DESC LIMIT 6");
  const byCat = await db.query("SELECT CASE WHEN subtype IN ('ventilation_fan','circulation_fan','heater','cooling_pad','roof_vent','side_window','shade_curtain','dehumidifier','co2_doser','mist_system') THEN 'climate' WHEN subtype IN ('irrigation_pump','fertigation_pump','dosing_pump_a','dosing_pump_b','acid_pump','ec_supply','ph_supply','ec_drain','ph_drain','valve','flow','pressure','water_level','nutrient_level_a','nutrient_level_b') THEN 'irrigation' WHEN subtype IN ('grow_light') THEN 'lighting' WHEN device_type IN ('sensor','controller') THEN 'sensors' ELSE 'other' END AS cat, COUNT(*) AS n, SUM(status='online') AS ok FROM devices GROUP BY cat");
  const trend = await db.query("SELECT DATE(created_at) AS d, mtype, COUNT(*) AS n FROM maintenance_orders WHERE created_at >= DATE_SUB(CURDATE(), INTERVAL 29 DAY) GROUP BY d, mtype ORDER BY d");
  const needsService = Number(needs.n);
  return { assets: s.total, running: s.online || 0, needs_service: needsService, out_of_service: (s.fault || 0) + (s.offline || 0), in_maintenance: s.maintenance || 0, open_work_orders: open.n, completed_this_month: done.n, cost_this_month: Number(done.cost), downtime_this_month: Number(done.downtime), schedule: schedule, recent: recent, by_category: byCat.map(function (x) { return { category: x.cat, total: x.n, online: Number(x.ok), rate: x.n ? Math.round(1000 * Number(x.ok) / x.n) / 10 : 0 }; }), trend: trend };
});
r.post('/pm-plans/:id/complete', requirePerm('maintenance:write'), async function (req) {
  const p = await db.one('SELECT * FROM pm_plans WHERE id=?', [req.params.id]);
  if (!p) throw notFound();
  const days = p.interval_days || 30;
  await db.query('UPDATE pm_plans SET last_done=CURDATE(), next_due=DATE_ADD(CURDATE(), INTERVAL ? DAY) WHERE id=?', [days, p.id]);
  await audit(req, 'pm_complete', 'pm_plans', p.id);
  return { ok: true };
});

// ---------------- Device ingest (ESP32 / edge HTTP push) ----------------
async function deviceAuth(req) {
  const key = String(req.headers['x-device-key'] || '');
  const m = /^ghn_(\d+)_[0-9a-f]{48}$/.exec(key);
  if (!m) throw new HttpError(401, 'unauthorized', 'Device key required');
  const d = await db.one('SELECT * FROM devices WHERE id=?', [m[1]]);
  if (!d || !d.api_key_hash || !(await verifyPassword(key, d.api_key_hash))) throw new HttpError(401, 'unauthorized', 'Invalid device key');
  req.device = d;
}
/** Body: { readings: [{metric, value, unit}], states?: {deviceCode: state} }  */
ingest.post('/ingest', deviceAuth, async function (req) {
  const b = req.body || {};
  if (!Array.isArray(b.readings)) throw bad('readings[] is required');
  const readings = b.readings.slice(0, 50).map(function (x) { return { metric: String(x.metric || '').slice(0, 30), value: Number(x.value), unit: String(x.unit || '').slice(0, 16) }; }).filter(function (x) { return x.metric && isFinite(x.value); });
  await engine.acceptReadings(req.device, readings, 'measured', true);
  require('../lib/commLog').record(req.device.id, { dir: 'push', ok: true, protocol: 'http', detail: readings.length ? require('../lib/commLog').summarize(readings) : 'no readings' });
  return { ok: true, accepted: readings.length };
});
/** Edge controllers poll for pending commands (pull model keeps field networks outbound-only). */
ingest.get('/ingest/commands', deviceAuth, async function (req) {
  // heartbeat: the controller falls back to its local safe program when seq stops changing for timeout_s (cps/heartbeat.js)
  return { rows: await db.query("SELECT id, command, value, created_at FROM device_commands WHERE device_id=? AND status='sent' ORDER BY id", [req.device.id]), heartbeat: heartbeat.current() };
});

module.exports = { router: r, ingest: ingest };
