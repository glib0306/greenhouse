'use strict';
/**
 * GreenHouse CPS engine (supervisory layer).
 *
 * IMPORTANT: this engine is SUPERVISORY. Critical climate, irrigation and safety control must run
 * locally on PLCs / edge controllers (see firmware/ and docs/). If this server stops, field
 * controllers keep their last safe behaviour. Nothing here is a certified safety function.
 *
 * Each tick: poll devices -> validate -> store -> derived climate (VPD, leaf VPD, dew point) -> evaluate alarms (debounced
 * state machine) -> daily light integral -> automatic control (auto
 * mode; rule evaluation in control.js, shared with the offline model) -> irrigation scheduling & protections
 * -> resource accounting -> publish live state.
 */
const db = require('../db');
const config = require('../config');
const sse = require('../lib/sse');
const sensorHealth = require('../lib/sensorHealth');
const meterAccounting = require('../lib/meterAccounting');
const siteClock = require('../lib/siteClock');
const commLog = require('../lib/commLog');
const { GreenhouseSim, VALID_RANGE, normalizeOutdoor } = require('./simModel');
const targets = require('./targets');
const control = require('./control');
const F = require('../lib/formulas');
const cache = require('../lib/cache');
const { createAdapters } = require('./adapters');

const ACTUATOR_SUBTYPES = ['ventilation_fan', 'circulation_fan', 'heater', 'cooling_pad', 'roof_vent', 'side_window', 'shade_curtain', 'grow_light', 'dehumidifier', 'mist_system', 'co2_doser', 'irrigation_pump', 'fertigation_pump', 'valve', 'dosing_pump_a', 'dosing_pump_b', 'acid_pump'];
// Fertigation dosing pumps (stock A, stock B, acid): set 0-100 % by the EC/pH controller (cps/fertigation.js)
const DOSING_SUBTYPES = ['dosing_pump_a', 'dosing_pump_b', 'acid_pump'];
const HISTORY_EVERY_MS = 60000;
const FAILS_BEFORE_OFFLINE = 3;

const state = {
  started: false, lastTick: null, tickCount: 0,
  greenhouses: {}, devices: {}, sims: {},
  env: {},            // ghId -> { metric: {value, unit, quality, source, at} }
  fails: {},          // deviceId -> consecutive failures
  lastHistory: 0, lastMinute: 0, lastHealth: Date.now(),
  lastAutoSwitch: {}, minDwellMs: 300000, // greenhouse:actuator type -> time of the last automatic switch
  targets: {}, lastTargets: 0, // ghId -> climate target from the growing crops (targets.js), refreshed every 5 min
  ctl: Object.assign({}, control.DEFAULTS), // light / CO2 control options (settings control.*)
  dli: {},            // ghId -> { day, mol } daily light integral received today (from the light sensors)
  derived: {},        // ghId -> derived control metrics (par, dli_lag with the light plan)
  inhibit: {},        // 'ghId:subtype' -> why a rule group is held off (e.g. CO2 dosing while vents are open)
  runWater: {},       // runId -> liters accumulated
  noFlowSince: {},    // runId -> ms
  outdoor: null,
  byType: {},         // 'ghId:subtype' -> [device]  (rebuilt with the topology)
  openAlarms: new Map(), // alarm_key -> last value written (reloaded every tick; avoids per-tick no-op UPDATEs)
  inflight: {},       // deviceId -> true while a field read is outstanding
  tickMs: null, tickQueries: null,
  lastPoll: {} // device id -> ms of its last read start (poll_interval_s)
};
/** Extension points: tick(dtSec) after irrigation supervision each tick; runStopped(run, status) after a run ended (fertigation controller). */
const hooks = { tick: [], runStopped: [] };
const sims = state.sims;
const adapters = createAdapters(function (ghId) { return sims[ghId]; });

function levelOf(stateStr) {
  if (stateStr === null || stateStr === undefined) return 0;
  const s = String(stateStr).toLowerCase();
  if (s === 'on' || s === 'open' || s === 'running') return 1;
  if (s === 'off' || s === 'close' || s === 'closed') return 0;
  const n = parseFloat(s); return isFinite(n) ? Math.max(0, Math.min(1, n / 100)) : 0;
}

async function loadSettings() {
  const row = await db.one("SELECT svalue FROM settings WHERE skey='sim.outdoor'");
  // Lenient: a damaged value falls back field by field to the defaults instead of breaking the simulator.
  state.outdoor = normalizeOutdoor(row ? row.svalue : {}, false);
  const dw = await db.one("SELECT svalue FROM settings WHERE skey='control.min_dwell_s'");
  const v = dw ? Number(dw.svalue) : NaN;
  state.minDwellMs = (isFinite(v) && v >= 0 ? Math.min(v, 3600) : 300) * 1000;
  state.ctl = control.optionsFrom(await db.query("SELECT skey, svalue FROM settings WHERE skey LIKE 'control.%'"));
}

/** Today's DLI per greenhouse from the hourly mean light stored today (after a restart). */
async function restoreDli() {
  await siteClock.load(db).catch(function () {});
  // hourly means of the last 26 h (server clock), kept when the hour falls on the greenhouse's own today (site clock)
  const base = new Date(); base.setMinutes(0, 0, 0); base.setHours(base.getHours() - 26);
  const rows = await db.query("SELECT greenhouse_id AS g, DATE_FORMAT(recorded_at, '%Y-%m-%d %H:00:00') AS hk, AVG(value) AS v FROM sensor_readings WHERE metric='light' AND quality='good' AND greenhouse_id IS NOT NULL AND recorded_at >= ? GROUP BY greenhouse_id, hk", [db.formatDate(base)]);
  const out = {}; const days = {}; const now = new Date();
  rows.forEach(function (r) {
    const start = new Date(String(r.hk).replace(' ', 'T')); const end = new Date(start.getTime() + 3600000);
    const day = siteClock.today(r.g, now); if (siteClock.today(r.g, start) !== day) return;
    const span = Math.max(0, Math.min(end.getTime(), now.getTime()) - start.getTime()) / 1000;
    out[r.g] = (out[r.g] || 0) + Number(r.v) * state.ctl.lux_to_ppfd * span / 1e6; days[r.g] = day;
  });
  Object.keys(out).forEach(function (g) { state.dli[g] = { day: days[g], mol: out[g] }; });
}

/** Add this tick's light to the daily light integral (mol/m2) and derive the control metrics. */
function updateLight(dtSec) {
  const base = new Date();
  Object.keys(state.greenhouses).forEach(function (gid) {
    const now = siteClock.at(gid, base); const today = siteClock.ymd(now);
    const d = state.dli[gid] = state.dli[gid] && state.dli[gid].day === today ? state.dli[gid] : { day: today, mol: 0 };
    const e = state.env[gid] || {};
    const ppfd = e.par && !e.par.derived ? e.par.value : e.light ? e.light.value * state.ctl.lux_to_ppfd : null; // measured PAR first
    if (ppfd !== null) d.mol += ppfd * dtSec / 1e6;
    const x = control.withDerived(e, state.targets[gid], d.mol, now, state.ctl);
    state.derived[gid] = { par: x.par || null, dli: Math.round(d.mol * 100) / 100, dli_lag: x.dli_lag || null };
    if (state.env[gid]) { if (x.par) state.env[gid].par = x.par; if (x.dli_lag) state.env[gid].dli_lag = { value: x.dli_lag.value, unit: x.dli_lag.unit, derived: true }; }
  });
}

/**
 * Valid sensor ranges: the device's own override (devices.valid_ranges), else the site setting cps.valid_ranges,
 * else the built-in default. Cached; reloaded after either is saved.
 */
let ranges = null;
async function loadRanges() {
  const g = Object.assign({}, VALID_RANGE); const dev = {};
  const s = await db.one("SELECT svalue FROM settings WHERE skey='cps.valid_ranges'");
  if (s && s.svalue) { try { Object.assign(g, JSON.parse(s.svalue)); } catch (e) { /* invalid JSON is refused on save */ } }
  (await db.query('SELECT id, valid_ranges FROM devices WHERE valid_ranges IS NOT NULL')).forEach(function (d) { try { dev[d.id] = JSON.parse(d.valid_ranges); } catch (e) { /* ignored */ } });
  ranges = { site: g, dev: dev };
  return ranges;
}
function invalidateRanges() { ranges = null; }
function rangeOf(rg, deviceId, metric) { const o = rg.dev[deviceId]; return (o && o[metric]) || rg.site[metric]; }

async function refreshTopology() {
  const ghs = await db.query('SELECT g.*, cp.temp_min, cp.temp_max, cp.hum_min, cp.hum_max, cp.co2_min, cp.co2_max, cp.light_min, cp.light_max, cp.frost_protect_temp FROM greenhouses g LEFT JOIN climate_profiles cp ON cp.id=g.climate_profile_id');
  const gmap = {};
  ghs.forEach(function (g) { gmap[g.id] = g; if (!sims[g.id]) sims[g.id] = new GreenhouseSim(g, state.outdoor); sims[g.id].outdoor = state.outdoor; });
  state.greenhouses = gmap;
  const devs = await db.query('SELECT id, code, name, device_type, subtype, greenhouse_id, zone_id, protocol, address, ip_address, register_map, status, state, last_seen_at, is_critical, poll_interval_s FROM devices');
  const dmap = {}; const byType = {};
  devs.forEach(function (d) { dmap[d.id] = d; (byType[d.greenhouse_id + ':' + d.subtype] = byType[d.greenhouse_id + ':' + d.subtype] || []).push(d); });
  state.devices = dmap; state.byType = byType;
}

async function loadOpenAlarms() {
  const rows = await db.query("SELECT alarm_key, value FROM alarms WHERE status IN ('active','acknowledged')");
  const m = new Map(); rows.forEach(function (r) { m.set(r.alarm_key, r.value); });
  state.openAlarms = m;
}

function actuatorLevels(ghId) {
  const act = {};
  Object.keys(state.devices).forEach(function (id) {
    const d = state.devices[id];
    if (d.greenhouse_id !== ghId || ACTUATOR_SUBTYPES.indexOf(d.subtype) < 0 || d.status !== 'online') return;
    act[d.subtype] = Math.max(act[d.subtype] || 0, levelOf(d.state));
  });
  return act;
}

/** Cut a message to the 255-character event column (a long target explanation must not make the insert fail). */
function fit255(s) { s = s === null || s === undefined ? s : String(s); return s && s.length > 255 ? s.slice(0, 254) + '…' : s; }
async function logEvent(ghId, deviceId, category, severity, en, zh) {
  en = fit255(en); zh = fit255(zh);
  await db.query('INSERT INTO events (greenhouse_id, device_id, category, severity, message_en, message_zh) VALUES (?,?,?,?,?,?)', [ghId || null, deviceId || null, category, severity, en, zh || null]);
  sse.publish('event', { greenhouse_id: ghId, category: category, severity: severity, message_en: en, message_zh: zh });
}

/**
 * Open alarms are mirrored in state.openAlarms (reloaded every tick), so a persisting condition costs no query
 * unless its value changes, and clearing a key that is not open costs nothing. If the cache is stale (an alarm
 * was cleared through the API since the last reload), the UPDATE affects no row and a new alarm is raised.
 */
async function raiseAlarm(key, o) {
  const value = o.value === undefined ? null : o.value;
  if (state.openAlarms.has(key)) {
    if (state.openAlarms.get(key) === value) return;
    const u = await db.query("UPDATE alarms SET value=? WHERE alarm_key=? AND status IN ('active','acknowledged')", [value, key]);
    if (u.affectedRows) { state.openAlarms.set(key, value); return; }
  } else {
    const existing = await db.one("SELECT id FROM alarms WHERE alarm_key=? AND status IN ('active','acknowledged')", [key]);
    if (existing) { await db.query('UPDATE alarms SET value=? WHERE id=?', [value, existing.id]); state.openAlarms.set(key, value); return; }
  }
  const r = await db.query('INSERT INTO alarms (rule_id, alarm_key, greenhouse_id, device_id, level, metric, value, message_en, message_zh, status, raised_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
    [o.rule_id || null, key, o.greenhouse_id || null, o.device_id || null, o.level, o.metric || null, value, o.message_en, o.message_zh || null, 'active', db.now()]);
  state.openAlarms.set(key, value);
  sse.publish('alarm', { id: r.insertId, level: o.level, message_en: o.message_en, message_zh: o.message_zh, greenhouse_id: o.greenhouse_id });
}
async function clearAlarm(key, ghId, en, zh) {
  if (!state.openAlarms.has(key)) return;
  state.openAlarms.delete(key);
  const r = await db.query("UPDATE alarms SET status='cleared', cleared_at=? WHERE alarm_key=? AND status IN ('active','acknowledged')", [db.now(), key]);
  if (r.affectedRows && en) await logEvent(ghId, null, 'alarm', 'success', en, zh);
  if (r.affectedRows) sse.publish('alarm', { cleared: key });
}

/**
 * Write buffer for one poll pass: current values, history rows and last-seen device ids are collected and
 * written with three statements instead of 2-3 per reading. Reads that finish after the pass was flushed
 * (slow field devices) and HTTP ingest write immediately.
 */
function newBatch() { return { latest: [], hist: [], seen: [], flushed: false }; }
function rowsSql(n, cols) { const one = '(' + new Array(cols + 1).join('?,').slice(0, -1) + ')'; return new Array(n + 1).join(one + ',').slice(0, -1); }
const CHUNK = 400; // rows per statement, well below max_allowed_packet
async function insertRows(prefix, suffix, rows, cols) {
  for (let i = 0; i < rows.length; i += CHUNK) {
    const part = rows.slice(i, i + CHUNK);
    await db.query(prefix + rowsSql(part.length, cols) + suffix, [].concat.apply([], part));
  }
}
async function flushBatch(b) {
  b.flushed = true;
  const at = db.now();
  if (b.latest.length) await insertRows('INSERT INTO sensor_latest (device_id, metric, greenhouse_id, value, unit, quality, source, recorded_at) VALUES ', ' ON DUPLICATE KEY UPDATE value=VALUES(value), unit=VALUES(unit), quality=VALUES(quality), source=VALUES(source), recorded_at=VALUES(recorded_at), greenhouse_id=VALUES(greenhouse_id)', b.latest, 8);
  if (b.hist.length) await insertRows('INSERT INTO sensor_readings (device_id, greenhouse_id, metric, value, unit, quality, source, recorded_at) VALUES ', '', b.hist, 8);
  if (b.seen.length) await db.query("UPDATE devices SET last_seen_at=?, status=IF(status='maintenance','maintenance','online') WHERE id IN (" + b.seen.map(function () { return '?'; }).join(',') + ')', [at].concat(b.seen));
}

/** Validate & persist readings for a device (used by polling and by HTTP ingest). */
/**
 * EC temperature compensation (control.ec_temp_comp, for sensors that report raw EC): EC25 = EC_T / [1 + a (T - 25)],
 * T = the greenhouse's water temperature (drain: root-zone temperature when there is no water sensor). No temperature:
 * the reading is stored as measured.
 */
function compensateEc(d, rd) {
  if (!state.ctl.ec_temp_comp || (rd.metric !== 'supply_ec' && rd.metric !== 'drain_ec')) return rd;
  const e = state.env[d.greenhouse_id] || {}; const t = e.water_temperature || (rd.metric === 'drain_ec' ? e.root_temperature : null);
  const v = t ? F.water.ec25(rd.value, t.value, state.ctl.ec_alpha) : null;
  return v === null ? rd : Object.assign({}, rd, { value: v });
}

async function acceptReadings(d, readings, source, history, batch) {
  if (source === 'measured') meterAccounting.onReadings(d, readings); // energy from real meters (lib/meterAccounting.js)
  const b = newBatch();
  const at = db.now();
  const rg = ranges || await loadRanges();
  for (const rd0 of readings) {
    const rd = typeof rd0.value === 'number' ? compensateEc(d, rd0) : rd0;
    if (typeof rd.value !== 'number' || !isFinite(rd.value)) continue;
    const range = rangeOf(rg, d.id, rd.metric);
    const quality = range && (rd.value < range[0] || rd.value > range[1]) ? 'bad' : 'good';
    const value = Math.round(rd.value * 1000) / 1000;
    b.latest.push([d.id, rd.metric, d.greenhouse_id, value, rd.unit, quality, source, at]);
    if (history) b.hist.push([d.id, d.greenhouse_id, rd.metric, value, rd.unit, quality, source, at]);
    if (quality === 'good') sensorHealth.observe(d, rd.metric, value, rd.unit); // stuck / spike / noise / peer checks (lib/sensorHealth.js)
    if (quality === 'bad') await raiseAlarm('quality:' + d.id + ':' + rd.metric, { greenhouse_id: d.greenhouse_id, device_id: d.id, level: 'minor', metric: rd.metric, value: value, message_en: d.code + ': implausible ' + rd.metric + ' reading (' + value + ')', message_zh: d.code + '：' + rd.metric + ' 读数异常 (' + value + ')' });
    else await clearAlarm('quality:' + d.id + ':' + rd.metric);
  }
  b.seen.push(d.id);
  // Decide only now (after the awaits above) whether the poll pass is still collecting.
  if (batch && !batch.flushed) { Array.prototype.push.apply(batch.latest, b.latest); Array.prototype.push.apply(batch.hist, b.hist); batch.seen.push(d.id); }
  else await flushBatch(b);
}

async function markDeviceOk(d) {
  state.fails[d.id] = 0;
  if (d.status === 'offline' || d.status === 'fault') {
    await db.query("UPDATE devices SET status='online', last_seen_at=? WHERE id=?", [db.now(), d.id]);
    d.status = 'online';
    await clearAlarm('comm:' + d.id, d.greenhouse_id, d.code + ': communication restored', d.code + '：通信已恢复');
  }
}
async function markDeviceFail(d, err) {
  state.fails[d.id] = (state.fails[d.id] || 0) + 1;
  if (state.fails[d.id] === FAILS_BEFORE_OFFLINE && d.status !== 'offline') {
    await db.query("UPDATE devices SET status='offline' WHERE id=?", [d.id]);
    d.status = 'offline';
    await db.query('DELETE FROM sensor_latest WHERE device_id=?', [d.id]); // never present stale data as live
    await raiseAlarm('comm:' + d.id, { greenhouse_id: d.greenhouse_id, device_id: d.id, level: d.is_critical ? 'critical' : 'major', message_en: d.code + ' (' + d.name + '): communication lost - ' + err.message, message_zh: d.code + '（' + d.name + '）：通信中断' });
    await logEvent(d.greenhouse_id, d.id, 'device', 'warning', d.code + ' went offline', d.code + ' 离线');
  }
}

const FIELD_READ_DEADLINE_MS = 8000;
function withDeadline(p, ms) {
  let timer;
  return Promise.race([p, new Promise(function (res, rej) { timer = setTimeout(function () { rej(new Error('no answer within ' + ms / 1000 + ' s')); }, ms); })])
    .then(function (v) { clearTimeout(timer); return v; }, function (e) { clearTimeout(timer); throw e; });
}

async function pollOne(d, history, batch) {
  const adapter = adapters[d.protocol];
  const t0 = process.hrtime();
  const took = function () { const t = process.hrtime(t0); return t[0] * 1000 + t[1] / 1e6; };
  try {
    if (d.protocol === 'simulated' && !config.simulator) throw new Error('simulator disabled (GHN_SIMULATOR=off)');
    let readings;
    try { readings = d.protocol === 'simulated' ? await adapter.read(d) : await withDeadline(adapter.read(d), FIELD_READ_DEADLINE_MS); }
    catch (e) { commLog.record(d.id, { dir: 'read', ok: false, ms: took(), protocol: d.protocol, error: (e && e.message) || String(e) }); throw e; }
    commLog.record(d.id, { dir: 'read', ok: true, ms: took(), protocol: d.protocol, detail: readings && readings.length ? commLog.summarize(readings) : 'no readings' });
    await markDeviceOk(d);
    if (readings && readings.length) await acceptReadings(d, readings, d.protocol === 'simulated' ? 'simulated' : 'measured', history, batch);
    else if (d.protocol === 'simulated') { if (batch && !batch.flushed) batch.seen.push(d.id); else await db.query('UPDATE devices SET last_seen_at=? WHERE id=?', [db.now(), d.id]); }
  } catch (e) { await markDeviceFail(d, e instanceof Error ? e : new Error(String((e && e.message) || e))); }
}

/**
 * How long a tick waits for field reads before it aggregates and evaluates rules. Responsive devices answer
 * well within it, so their values are used in the same tick; a slow or unreachable device keeps running in the
 * background (bounded by FIELD_READ_DEADLINE_MS), writes its result when it arrives and is not polled again
 * while its read is outstanding. One dead PLC therefore no longer stretches the supervisory cycle.
 */
const FIELD_GRACE_MS = 1500;

/**
 * Simulated devices are read in sequence (instant). Field devices (Modbus, MQTT, OPC UA) are read concurrently
 * with a deadline; RS485 buses queue their own requests.
 */
async function pollDevices(history) {
  const batch = newBatch();
  const field = [];
  for (const k of Object.keys(state.devices)) {
    const d = state.devices[k];
    if (d.status === 'maintenance' || !adapters[d.protocol]) continue;
    if (d.protocol === 'http') { // push devices: offline after 60 s of silence
      if (d.status === 'online' && d.last_seen_at && Date.now() - new Date(String(d.last_seen_at).replace(' ', 'T')).getTime() > 60000) { state.fails[d.id] = FAILS_BEFORE_OFFLINE - 1; await markDeviceFail(d, new Error('no data for 60 s')); }
      continue;
    }
    // poll_interval_s: read this device only every n seconds (slow meters, battery or metered links); empty = every tick
    const every = Number(d.poll_interval_s) * 1000;
    if (every > config.tickMs && state.lastPoll[d.id] && Date.now() - state.lastPoll[d.id] < every - config.tickMs / 2) continue;
    state.lastPoll[d.id] = Date.now();
    if (d.protocol === 'simulated') { await pollOne(d, history, batch); continue; }
    if (state.inflight[d.id]) continue; // previous read still outstanding
    state.inflight[d.id] = true;
    field.push(pollOne(d, history, batch).then(function () { delete state.inflight[d.id]; }, function () { delete state.inflight[d.id]; }));
  }
  if (field.length) {
    let timer;
    await Promise.race([Promise.all(field), new Promise(function (r) { timer = setTimeout(r, FIELD_GRACE_MS); })]);
    clearTimeout(timer);
  }
  await flushBatch(batch);
}

async function aggregateEnv() {
  const rows = await db.query("SELECT sl.greenhouse_id, sl.metric, AVG(sl.value) AS value, MAX(sl.unit) AS unit, MIN(sl.source) AS source, MAX(sl.recorded_at) AS at, COUNT(*) AS n FROM sensor_latest sl JOIN devices d ON d.id=sl.device_id WHERE sl.quality='good' AND d.status='online' AND sl.recorded_at > DATE_SUB(NOW(), INTERVAL 2 MINUTE) GROUP BY sl.greenhouse_id, sl.metric");
  const env = {};
  rows.forEach(function (r) { (env[r.greenhouse_id] = env[r.greenhouse_id] || {})[r.metric] = { value: Math.round(r.value * 100) / 100, unit: r.unit, source: r.source, at: r.at, sensors: r.n }; });
  state.env = env;
}

/**
 * Climate physics derived from the measured greenhouse means (lib/formulas.js, Greenhouse IIMS 02): air VPD, dew point,
 * leaf VPD with a leaf-temperature sensor, and dew_margin = coldest measured surface (leaf, else air) - dew point.
 * Marked derived; available to alarm and automation rules like any metric.
 */
function deriveClimate() {
  Object.keys(state.env).forEach(function (gid) {
    const e = state.env[gid]; const T = e && e.temperature, RH = e && e.humidity; if (!T || !RH) return;
    const rh = Math.min(100, Math.max(0, RH.value)); // sensor noise just above 100 % means saturated air
    const mk = function (v, unit) { return { value: Math.round(v * 100) / 100, unit: unit, source: T.source, at: T.at, derived: true }; };
    e.vpd = mk(F.climate.vpd(T.value, rh), 'kPa');
    const td = F.climate.dewPoint(T.value, rh); if (td === null) return;
    e.dew_point = mk(td, '°C');
    const surface = e.leaf_temperature ? e.leaf_temperature.value : T.value; e.dew_margin = mk(surface - td, '°C');
    if (e.leaf_temperature) e.leaf_vpd = mk(F.climate.leafVpd(e.leaf_temperature.value, T.value, rh), 'kPa');
  });
}

/**
 * Alarm rules run through the alarm state machine (Greenhouse IIMS A05, lib/formulas.alarmStep):
 * normal -> pending (condition held for control.alarm_on_delay_s) -> active -> acknowledged (operator) -> cleared (clear
 * condition, outside the 2 % hysteresis band, held for control.alarm_off_delay_s). A spike shorter than the on-delay is
 * debounced and never raises an alarm. With both delays 0 (default) alarms are raised and cleared on the same tick.
 */
const alarmSm = {}; // alarm key -> state machine state
function alarmStates() { return Object.keys(alarmSm).map(function (k) { return Object.assign({ key: k }, alarmSm[k]); }); }
async function evaluateAlarmRules() {
  const rules = await cache.memo('cps.alarm_rules', 60000, function () { return db.query('SELECT * FROM alarm_rules WHERE enabled=1'); });
  const opts = { onDelay: state.ctl.alarm_on_delay_s || 0, offDelay: state.ctl.alarm_off_delay_s || 0 }; const nowMs = Date.now(); const seen = {};
  for (const r of rules) {
    const ghIds = r.greenhouse_id ? [r.greenhouse_id] : Object.keys(state.greenhouses).map(Number);
    for (const gid of ghIds) {
      const m = state.env[gid] && state.env[gid][r.metric];
      const key = 'rule:' + r.id + ':gh:' + gid;
      const gh = state.greenhouses[gid];
      if (!m) continue; // no valid data -> handled by communication alarms, never guessed
      seen[key] = true;
      const hit = r.operator === '>' ? m.value > r.threshold : m.value < r.threshold;
      const band = Math.abs(r.threshold) * 0.02;
      const clear = r.operator === '>' ? m.value < r.threshold - band : m.value > r.threshold + band;
      // keep the machine in step with the alarm table (raised before a restart, or cleared through the API)
      const open = state.openAlarms.has(key); let sm = alarmSm[key] || { state: open ? 'active' : 'normal', since: null, clearSince: null };
      if (open && sm.state !== 'active' && sm.state !== 'acknowledged') sm = { state: 'active', since: nowMs, clearSince: null };
      if (!open && (sm.state === 'active' || sm.state === 'acknowledged')) sm = { state: 'normal', since: null, clearSince: null };
      const nx = alarmSm[key] = F.alarmStep(sm, { hit: hit, clear: clear, now: nowMs }, opts);
      if (nx.state === 'normal') delete alarmSm[key];
      if (hit && (nx.state === 'active' || nx.state === 'acknowledged')) await raiseAlarm(key, { rule_id: r.id, greenhouse_id: gid, level: r.level, metric: r.metric, value: m.value, message_en: (gh ? gh.code + ': ' : '') + r.message_en + ' (' + m.value + ' ' + m.unit + ')', message_zh: (gh ? gh.code + '：' : '') + (r.message_zh || r.message_en) + '（' + m.value + ' ' + m.unit + '）' });
      else if (nx.cleared) {
        delete alarmSm[key];
        await clearAlarm(key, gid, (gh ? gh.code + ' - ' : '') + 'Alarm cleared (' + r.metric + ')', (gh ? gh.code + ' - ' : '') + '报警已清除（' + r.metric + '）');
      }
    }
  }
  // a pending condition whose rule was removed or lost its data is dropped (never raised from stale data)
  Object.keys(alarmSm).forEach(function (k) { if (!seen[k] && alarmSm[k].state === 'pending') delete alarmSm[k]; });
}

function devicesOf(ghId, subtype, zoneId) {
  const list = state.byType[ghId + ':' + subtype] || [];
  return zoneId === undefined ? list.slice() : list.filter(function (d) { return d.zone_id === zoneId; });
}

/**
 * Issue a command to an actuator with authorization, mode checks and interlocks.
 * origin: manual | auto | schedule | safety. Returns the device_commands row id.
 */
async function issueCommand(o) {
  const d = state.devices[o.deviceId] || await db.one('SELECT * FROM devices WHERE id=?', [o.deviceId]);
  if (!d) throw Object.assign(new Error('Device not found'), { status: 404 });
  const reject = async function (reason) {
    await db.query('INSERT INTO device_commands (device_id, command, value, origin, requested_by, status, reason, completed_at) VALUES (?,?,?,?,?,?,?,?)', [d.id, o.command, o.value || null, o.origin, o.userId || null, 'rejected', reason, db.now()]);
    const e = new Error(reason); e.status = 409; e.code = 'command_rejected'; throw e;
  };
  if (ACTUATOR_SUBTYPES.indexOf(d.subtype) < 0) await reject('Device is not a controllable actuator');
  if (d.status !== 'online') await reject('Device is ' + d.status + '; command not sent');
  const gh = state.greenhouses[d.greenhouse_id];
  if (o.origin === 'manual' && gh && gh.control_mode === 'auto' && ['irrigation_pump', 'fertigation_pump', 'valve'].concat(DOSING_SUBTYPES).indexOf(d.subtype) < 0) await reject('Greenhouse is in Automatic mode - switch to Manual or Maintenance mode for manual control');
  if (o.origin === 'auto' && gh && gh.control_mode !== 'auto') await reject('Automatic control suspended (mode: ' + gh.control_mode + ')');
  const turningOn = o.command === 'on' || o.command === 'open' || (o.command === 'set' && Number(o.value) > 0);
  if (o.command === 'set' && (!isFinite(Number(o.value)) || Number(o.value) < 0 || Number(o.value) > 100)) await reject('Set value must be 0-100');
  // Interlocks
  if (turningOn && o.origin !== 'safety') {
    if (d.subtype === 'heater' && devicesOf(d.greenhouse_id, 'cooling_pad').some(function (x) { return levelOf(x.state) > 0; })) await reject('Interlock: cooling pad is running - heater blocked');
    if (d.subtype === 'cooling_pad' && devicesOf(d.greenhouse_id, 'heater').some(function (x) { return levelOf(x.state) > 0; })) await reject('Interlock: heater is running - cooling pad blocked');
    if (d.subtype === 'irrigation_pump') {
      const tank = state.env[d.greenhouse_id] && state.env[d.greenhouse_id].tank_level;
      if (!tank) await reject('Interlock: no valid water-tank level reading - pump blocked (dry-run protection)');
      if (tank.value < 10) await reject('Interlock: water tank below 10% - pump blocked (dry-run protection)');
    }
    if (DOSING_SUBTYPES.indexOf(d.subtype) >= 0 && !devicesOf(d.greenhouse_id, 'irrigation_pump').some(function (x) { return levelOf(x.state) > 0; })) await reject('Interlock: irrigation pump must be running before dosing');
    if (d.subtype === 'fertigation_pump' && !devicesOf(d.greenhouse_id, 'irrigation_pump').some(function (x) { return levelOf(x.state) > 0; })) await reject('Interlock: irrigation pump must be running before fertigation');
  }
  const newState = o.command === 'set' ? String(Number(o.value)) : (o.command === 'open' ? 'open' : o.command === 'close' ? 'closed' : o.command);
  const ins = await db.query('INSERT INTO device_commands (device_id, command, value, origin, requested_by, status, reason) VALUES (?,?,?,?,?,?,?)', [d.id, o.command, o.value || null, o.origin, o.userId || null, 'sent', o.reason || null]);
  const w0 = process.hrtime();
  const wms = function () { const t = process.hrtime(w0); return t[0] * 1000 + t[1] / 1e6; };
  const what = o.command + (o.value !== undefined && o.value !== null && o.value !== '' ? ' ' + o.value : '') + ' (' + o.origin + ')';
  try {
    const adapter = adapters[d.protocol];
    if (!adapter) throw new Error('no adapter for protocol ' + d.protocol);
    await withDeadline(adapter.write(d, o.command, o.value), FIELD_READ_DEADLINE_MS);
    commLog.record(d.id, { dir: 'write', ok: true, ms: wms(), protocol: d.protocol, detail: what });
  } catch (raw) {
    const e = raw instanceof Error ? raw : new Error(String((raw && raw.message) || raw));
    commLog.record(d.id, { dir: 'write', ok: false, ms: wms(), protocol: d.protocol, detail: what, error: e.message });
    await db.query("UPDATE device_commands SET status='failed', reason=?, completed_at=? WHERE id=?", [e.message.slice(0, 250), db.now(), ins.insertId]);
    const err = new Error('Command failed: ' + e.message); err.status = 502; throw err;
  }
  await db.query("UPDATE device_commands SET status='acknowledged', completed_at=? WHERE id=?", [db.now(), ins.insertId]);
  await db.query('UPDATE devices SET state=? WHERE id=?', [newState, d.id]);
  if (state.devices[d.id]) state.devices[d.id].state = newState;
  if (o.origin !== 'loop') sse.publish('device', { id: d.id, state: newState }); // loop setpoints reach clients with the tick
  // origin 'loop': continuous setpoint of a closed loop (fertigation dosing) - recorded in device_commands, no event per change
  if (o.origin !== 'auto' && o.origin !== 'loop') await logEvent(d.greenhouse_id, d.id, 'control', 'info', d.code + ' ' + o.command + (o.value ? ' ' + o.value : '') + ' (' + o.origin + ')', d.code + ' ' + o.command + (o.value ? ' ' + o.value : '') + '（' + o.origin + '）');
  return ins.insertId;
}

async function runAutomation() {
  // Rules are re-read only after a write through the API (cache generation) or after 60 s
  const rules = await cache.memo('cps.automation_rules', 60000, function () { return db.query('SELECT * FROM automation_rules WHERE enabled=1 ORDER BY priority, id'); });
  // Per greenhouse in automatic mode, group the rules by actuator type and decide (control.js, shared with the
  // offline greenhouse model): any active rule wins; the actuator is released only when every rule driving it is
  // released (outside its hysteresis band). No valid measurement -> keep the current state (field controller owns fallback).
  const byGh = {};
  rules.forEach(function (r) { const gh = state.greenhouses[r.greenhouse_id]; if (gh && gh.control_mode === 'auto') (byGh[r.greenhouse_id] = byGh[r.greenhouse_id] || []).push(r); });
  const groups = {}; state.inhibit = {};
  Object.keys(byGh).forEach(function (gid) {
    const dec = control.decide(byGh[gid], state.env[gid] || {}, state.targets[gid], actuatorLevels(Number(gid)), state.ctl);
    Object.keys(dec).forEach(function (st) { groups[gid + ':' + st] = dec[st]; if (dec[st].inhibit) state.inhibit[gid + ':' + st] = dec[st].inhibit; });
  });
  const now = Date.now();
  for (const key of Object.keys(groups)) {
    const g = groups[key];
    if (!g.active && !g.allReleased) continue;
    // Anti-short-cycling: an actuator the rules switched stays in that state for at least control.min_dwell_s.
    // Without it, a rule whose actuator moves its own measurement (grow lights on an indoor light sensor)
    // switches every tick. Manual commands and interlocks are not delayed.
    if (state.lastAutoSwitch[key] && now - state.lastAutoSwitch[key] < state.minDwellMs) continue;
    const c = control.commandOf(g); const r = c.rule; const cmd = c.cmd; const val = c.value; const target = c.state;
    for (const d of devicesOf(r.greenhouse_id, r.target_subtype)) {
      if (d.status !== 'online' || String(d.state) === target) continue;
      state.lastAutoSwitch[key] = now;
      try { await issueCommand({ deviceId: d.id, command: cmd, value: val, origin: 'auto', reason: 'Rule #' + r.id + ': ' + r.name + (r.track_target ? ' (target ' + r.track_target + ' → ' + Math.round(targets.thresholdOf(r, state.targets) * 10) / 10 + ')' : '') + (g.inhibit ? ' — held off: ' + g.inhibit : '') }); }
      catch (e) { /* rejection is recorded in device_commands */ }
    }
  }
}

// ---------------- Irrigation ----------------
function hhmm(now) { return String(now.getHours()).padStart(2, '0') + ':' + String(now.getMinutes()).padStart(2, '0') + ':' + String(now.getSeconds()).padStart(2, '0'); }

async function startRun(run) {
  const pumps = devicesOf(run.greenhouse_id, 'irrigation_pump');
  const valves = devicesOf(run.greenhouse_id, 'valve', run.zone_id);
  if (!pumps.length || !valves.length) throw new Error('Zone has no registered pump/valve');
  for (const v of valves) await issueCommand({ deviceId: v.id, command: 'open', origin: 'schedule', reason: 'Irrigation run #' + run.id });
  for (const p of pumps) if (levelOf(p.state) === 0) await issueCommand({ deviceId: p.id, command: 'on', origin: 'schedule', reason: 'Irrigation run #' + run.id });
  if (Number(run.nutrient_a_l) > 0 || Number(run.nutrient_b_l) > 0) for (const f of devicesOf(run.greenhouse_id, 'fertigation_pump')) await issueCommand({ deviceId: f.id, command: 'on', origin: 'schedule', reason: 'Fertigation run #' + run.id });
}
async function stopRun(run, status, reason) {
  const others = await db.query("SELECT id FROM irrigation_runs WHERE greenhouse_id=? AND status='running' AND id<>?", [run.greenhouse_id, run.id]);
  for (const v of devicesOf(run.greenhouse_id, 'valve', run.zone_id)) if (levelOf(v.state) > 0) await issueCommand({ deviceId: v.id, command: 'close', origin: status === 'aborted' ? 'safety' : 'schedule', reason: 'Run #' + run.id + ' ' + status }).catch(function () {});
  if (!others.length) {
    for (const f of devicesOf(run.greenhouse_id, 'fertigation_pump')) if (levelOf(f.state) > 0) await issueCommand({ deviceId: f.id, command: 'off', origin: 'safety', reason: 'Run #' + run.id + ' ' + status }).catch(function () {});
    for (const st of DOSING_SUBTYPES) for (const f of devicesOf(run.greenhouse_id, st)) if (levelOf(f.state) > 0) await issueCommand({ deviceId: f.id, command: 'set', value: 0, origin: 'safety', reason: 'Run #' + run.id + ' ' + status }).catch(function () {});
    for (const p of devicesOf(run.greenhouse_id, 'irrigation_pump')) if (levelOf(p.state) > 0) await issueCommand({ deviceId: p.id, command: 'off', origin: 'safety', reason: 'Run #' + run.id + ' ' + status }).catch(function () {});
  }
  const water = Math.round((state.runWater[run.id] || 0) * 10) / 10;
  const frac = Math.min(1, water / Math.max(1, run.planned_duration_min * 20));
  await db.query('UPDATE irrigation_runs SET status=?, ended_at=?, water_l=?, nutrient_a_l=?, nutrient_b_l=?, abort_reason=? WHERE id=?', [status, db.now(), water, Math.round(Number(run.plan_a || 0) * frac * 100) / 100, Math.round(Number(run.plan_b || 0) * frac * 100) / 100, reason || null, run.id]);
  delete state.runWater[run.id]; delete state.noFlowSince[run.id];
  const gh = state.greenhouses[run.greenhouse_id];
  if (status === 'aborted') {
    await raiseAlarm('irrigation:' + run.id, { greenhouse_id: run.greenhouse_id, level: 'major', message_en: (gh ? gh.code : '') + ': irrigation run aborted - ' + reason, message_zh: (gh ? gh.code : '') + '：灌溉中止 - ' + reason });
  } else await logEvent(run.greenhouse_id, null, 'irrigation', 'success', (gh ? gh.code : '') + ': irrigation cycle completed (' + water + ' L)', (gh ? gh.code : '') + '：灌溉完成（' + water + ' L）');
  sse.publish('irrigation', { id: run.id, status: status });
  for (const h of hooks.runStopped) { try { await h(run, status, water); } catch (e) { console.error('[cps] run hook:', e.message); } }
}

/**
 * Decide a scheduled run from the greenhouse target (targets.js) and the measured substrate moisture:
 * skip when nothing grows (setting irrigation.skip_empty) or the substrate is already at the top of the crop's band;
 * otherwise scale the planned minutes by the crop's water factor (young crop = less) and add 25 % when below the band.
 * No moisture reading: run as planned (scaled by the water factor).
 */
function irrigationDecision(p, t, env, skipEmpty) {
  const m = env.soil_moisture ? Number(env.soil_moisture.value) : null;
  if (t && t.crops === 0 && skipEmpty) return { skip: true, reason: 'no crop growing in the greenhouse', reason_zh: '温室内无在种作物' };
  if (t && m !== null && t.soil_max !== null && m >= t.soil_max) return { skip: true, reason: 'substrate moisture ' + Math.round(m) + ' % >= ' + t.soil_max + ' % (top of the band)', reason_zh: '基质湿度 ' + Math.round(m) + '% ≥ ' + t.soil_max + '%（已达上限）' };
  let k = t && t.water_factor ? Number(t.water_factor) : 1; const why = []; const whyZh = [];
  if (k !== 1) { why.push('crop water factor ' + k); whyZh.push('作物需水系数 ' + k); }
  if (t && m !== null && t.soil_min !== null && m < t.soil_min) { k *= 1.25; why.push('substrate dry (' + Math.round(m) + ' % < ' + t.soil_min + ' %) +25 %'); whyZh.push('基质偏干（' + Math.round(m) + '% < ' + t.soil_min + '%）+25%'); }
  if (m === null) { why.push('no moisture reading'); whyZh.push('无湿度读数'); }
  const minutes = Math.max(3, Math.round(p.duration_min * k));
  return { skip: false, minutes: minutes, reason: (why.join(', ') || 'as planned') + ' -> ' + minutes + ' of ' + p.duration_min + ' min', reason_zh: (whyZh.join('，') || '按计划') + ' → ' + minutes + '/' + p.duration_min + ' 分钟' };
}

/** Ask for new targets on the next tick (cheap; call after batch, crop, stage, profile or setting changes). */
function requestTargets() { state.lastTargets = 0; }
/** Recompute the climate targets now (after a batch, crop or setting change). */
async function refreshTargets() { state.targets = await targets.refresh(logEvent); state.lastTargets = Date.now(); return state.targets; }

/** Scheduled plans due now on their site clock; run_date is the site's date. */
async function dueOnSiteClock(now) {
  const plans = await db.query("SELECT p.* FROM irrigation_plans p JOIN greenhouses g ON g.id=p.greenhouse_id WHERE p.enabled=1 AND g.irrigation_mode IN ('auto','schedule')");
  const due = plans.filter(function (p) {
    const w = siteClock.at(p.greenhouse_id, now); const t = hhmm(w);
    const st = String(p.start_time).slice(0, 8); const s = st.split(':').map(Number); const endS = s[0] * 3600 + s[1] * 60 + (s[2] || 0) + Number(p.duration_min) * 60;
    const nowS = w.getHours() * 3600 + w.getMinutes() * 60 + w.getSeconds();
    p.run_date = siteClock.ymd(w);
    return st <= t && nowS < endS;
  });
  if (!due.length) return due;
  const done = await db.query('SELECT plan_id, run_date FROM irrigation_runs WHERE plan_id IN (?) AND run_date >= ?', [due.map(function (p) { return p.id; }), db.formatDate(new Date(now.getTime() - 2 * 86400000)).slice(0, 10)]);
  const key = {}; done.forEach(function (r) { key[r.plan_id + '|' + (typeof r.run_date === 'string' ? r.run_date.slice(0, 10) : db.formatDate(r.run_date).slice(0, 10))] = 1; });
  return due.filter(function (p) { return !key[p.id + '|' + p.run_date]; });
}

async function irrigationTick(dtSec) {
  const now = new Date(); const today = db.today(); const t = hhmm(now);
  // 1) Start due scheduled runs (control.clock 'site': each plan's start time and run date on its site's clock)
  const due = siteClock.mode() === 'site' ? await dueOnSiteClock(now) : await db.query("SELECT p.* FROM irrigation_plans p JOIN greenhouses g ON g.id=p.greenhouse_id WHERE p.enabled=1 AND g.irrigation_mode IN ('auto','schedule') AND p.start_time <= ? AND ADDTIME(p.start_time, SEC_TO_TIME(p.duration_min*60)) > ? AND NOT EXISTS (SELECT 1 FROM irrigation_runs r WHERE r.plan_id=p.id AND r.run_date=?)", [t, t, today]);
  const skipEmpty = due.length ? ((await db.one("SELECT svalue FROM settings WHERE skey='irrigation.skip_empty'")) || { svalue: 'true' }).svalue !== 'false' : true;
  for (const p of due) {
    const runDate = p.run_date || today;
    const d = irrigationDecision(p, state.targets[p.greenhouse_id], state.env[p.greenhouse_id] || {}, skipEmpty);
    const gh = state.greenhouses[p.greenhouse_id]; const code = gh ? gh.code : '';
    if (d.skip) {
      await db.query("INSERT INTO irrigation_runs (plan_id, greenhouse_id, zone_id, run_date, trigger_type, planned_duration_min, status, decision, source) VALUES (?,?,?,?,'schedule',0,'skipped',?,?)", [p.id, p.greenhouse_id, p.zone_id, runDate, d.reason, 'simulated']);
      await logEvent(p.greenhouse_id, null, 'irrigation', 'info', code + ': scheduled irrigation (plan #' + p.id + ') skipped - ' + d.reason, code + '：计划灌溉（#' + p.id + '）已跳过 - ' + d.reason_zh);
      continue;
    }
    const k = d.minutes / Math.max(1, p.duration_min);
    const ins = await db.query("INSERT INTO irrigation_runs (plan_id, greenhouse_id, zone_id, run_date, trigger_type, planned_duration_min, started_at, nutrient_a_l, nutrient_b_l, status, decision, source) VALUES (?,?,?,?,?,?,?,?,?,'running',?,?)", [p.id, p.greenhouse_id, p.zone_id, runDate, 'schedule', d.minutes, db.now(), 0, 0, d.reason, 'simulated']);
    const run = { id: ins.insertId, greenhouse_id: p.greenhouse_id, zone_id: p.zone_id, nutrient_a_l: Number(p.nutrient_a_l) * k, nutrient_b_l: Number(p.nutrient_b_l) * k, planned_duration_min: d.minutes, plan_a: Number(p.nutrient_a_l) * k, plan_b: Number(p.nutrient_b_l) * k };
    try { await startRun(run); await logEvent(p.greenhouse_id, null, 'irrigation', 'info', code + ': irrigation started (plan #' + p.id + ', ' + d.minutes + ' min) - ' + d.reason, code + '：灌溉开始（计划 #' + p.id + '，' + d.minutes + ' 分钟）- ' + d.reason_zh); }
    catch (e) { await stopRun(run, 'aborted', e.message); }
  }
  // 2) Supervise running runs
  const running = await db.query("SELECT r.*, p.nutrient_a_l AS plan_a, p.nutrient_b_l AS plan_b, TIMESTAMPDIFF(SECOND, r.started_at, NOW()) AS elapsed FROM irrigation_runs r LEFT JOIN irrigation_plans p ON p.id=r.plan_id WHERE r.status='running'");
  for (const r of running) {
    const env = state.env[r.greenhouse_id] || {};
    const flow = env.water_flow ? env.water_flow.value : null;
    if (flow !== null) state.runWater[r.id] = (state.runWater[r.id] || 0) + flow * dtSec / 60;
    if (r.elapsed >= r.planned_duration_min * 60) { await stopRun(r, 'completed'); continue; }
    // Substrate is wet enough: finish early instead of running to waste
    const tg = state.targets[r.greenhouse_id];
    if (tg && tg.soil_max !== null && env.soil_moisture && r.elapsed >= 120 && env.soil_moisture.value >= tg.soil_max + 5) {
      await db.query('UPDATE irrigation_runs SET decision=CONCAT(IFNULL(decision,""), ?) WHERE id=?', ['; stopped early at ' + Math.round(env.soil_moisture.value) + ' % moisture', r.id]);
      await stopRun(r, 'completed'); continue;
    }
    if (r.elapsed >= r.planned_duration_min * 60 + 600) { await stopRun(r, 'aborted', 'Irrigation timeout'); continue; }
    if (env.tank_level && env.tank_level.value < 10) { await stopRun(r, 'aborted', 'Water tank low - dry-run protection'); continue; }
    if (env.irrigation_pressure && env.irrigation_pressure.value > 3.5) { await stopRun(r, 'aborted', 'Over-pressure (' + env.irrigation_pressure.value + ' bar)'); continue; }
    if (!env.tank_level) { await stopRun(r, 'aborted', 'Tank level sensor unavailable'); continue; }
    if (flow === null || flow < 1) {
      state.noFlowSince[r.id] = state.noFlowSince[r.id] || Date.now();
      if (Date.now() - state.noFlowSince[r.id] > 60000) { await stopRun(r, 'aborted', 'No flow detected for 60 s (pump/valve/sensor failure)'); continue; }
    } else delete state.noFlowSince[r.id];
  }
  // 3) Leak detection: flow while nothing is irrigating
  for (const gid of Object.keys(state.greenhouses)) {
    const env = state.env[gid] || {};
    const isRunning = running.some(function (r) { return String(r.greenhouse_id) === gid && r.status === 'running'; });
    const key = 'leak:' + gid;
    if (env.water_flow && env.water_flow.value > 1 && !isRunning) await raiseAlarm(key, { greenhouse_id: Number(gid), level: 'major', metric: 'water_flow', value: env.water_flow.value, message_en: state.greenhouses[gid].code + ': water flow with no active irrigation - possible leak', message_zh: state.greenhouses[gid].code + '：无灌溉时检测到水流 - 可能泄漏' });
    else if (env.water_flow && env.water_flow.value <= 0.2) await clearAlarm(key);
  }
}

/** Emergency stop for irrigation in a greenhouse: closes valves, stops pumps, aborts runs. Allowed in every mode. */
async function emergencyStop(ghId, userId) {
  const runs = await db.query("SELECT r.*, p.nutrient_a_l AS plan_a, p.nutrient_b_l AS plan_b FROM irrigation_runs r LEFT JOIN irrigation_plans p ON p.id=r.plan_id WHERE r.greenhouse_id=? AND r.status='running'", [ghId]);
  for (const r of runs) await stopRun(r, 'aborted', 'Emergency stop by operator');
  for (const st of DOSING_SUBTYPES.concat(['fertigation_pump', 'irrigation_pump', 'valve'])) for (const d of devicesOf(ghId, st)) if (d.status === 'online' && levelOf(d.state) > 0) await issueCommand({ deviceId: d.id, command: st === 'valve' ? 'close' : DOSING_SUBTYPES.indexOf(st) >= 0 ? 'set' : 'off', value: DOSING_SUBTYPES.indexOf(st) >= 0 ? 0 : undefined, origin: 'safety', userId: userId, reason: 'Emergency stop' }).catch(function () {});
  await logEvent(ghId, null, 'safety', 'warning', 'Irrigation emergency stop executed', '灌溉紧急停止已执行');
}

async function accountResources(dtSec) {
  const date = db.today(); const sitePower = {};
  for (const gid of Object.keys(sims)) {
    const s = sims[gid];
    const hasSimDevices = Object.keys(state.devices).some(function (k) { const d = state.devices[k]; return String(d.greenhouse_id) === gid && d.protocol === 'simulated'; });
    if (!hasSimDevices) continue;
    const add = { energy_kwh: [s.energyKwh, 'kWh'], heating_kwh: [s.heatingKwh, 'kWh'], water_l: [s.waterL, 'L'], nutrient_l: [s.nutrientL, 'L'] };
    for (const k of Object.keys(add)) if (add[k][0] > 0) await db.query("INSERT INTO resource_usage (greenhouse_id, usage_date, resource, amount, unit, source) VALUES (?,?,?,?,?,'simulated') ON DUPLICATE KEY UPDATE amount = amount + VALUES(amount)", [gid, date, k, add[k][0], add[k][1]]);
    // energy by end use for the hour (energy_use_hourly) and the site's instantaneous load for its peak (energy_site_hourly)
    const hour = db.now().slice(0, 13) + ':00:00'; const use = s.useKwh || {};
    for (const u of Object.keys(use)) if (use[u] > 0) await db.query("INSERT INTO energy_use_hourly (greenhouse_id, hour_start, end_use, kwh, source) VALUES (?,?,?,?,'simulated') ON DUPLICATE KEY UPDATE kwh = kwh + VALUES(kwh)", [gid, hour, u, Math.round(use[u] * 1000) / 1000]).catch(function () {});
    const site = state.greenhouses[gid] ? state.greenhouses[gid].site_id : null;
    if (site) sitePower[site] = (sitePower[site] || 0) + Number(s.s.power || 0);
    s.energyKwh = 0; s.heatingKwh = 0; s.waterL = 0; s.nutrientL = 0; s.useKwh = {};
  }
  // measured meters and PV inverters of greenhouses without simulated devices
  const simGh = function (gid) { return Object.keys(state.devices).some(function (k) { const d = state.devices[k]; return Number(d.greenhouse_id) === Number(gid) && d.protocol === 'simulated'; }); };
  const siteOf = function (gid) { return state.greenhouses[gid] ? state.greenhouses[gid].site_id : null; };
  try { await meterAccounting.flush(db.query, simGh, siteOf); } catch (e) { console.error('[energy] meter accounting:', e.message); }
  const measuredLoad = meterAccounting.loadNow();
  Object.keys(measuredLoad).forEach(function (gid) { const site = siteOf(gid); if (site && !simGh(gid)) sitePower[site] = (sitePower[site] || 0) + measuredLoad[gid]; });
  const hourNow = db.now().slice(0, 13) + ':00:00';
  for (const site of Object.keys(sitePower)) await db.query("INSERT INTO energy_site_hourly (site_id, hour_start, peak_load_kw, source, closed) VALUES (?,?,?,'simulated',0) ON DUPLICATE KEY UPDATE peak_load_kw = GREATEST(COALESCE(peak_load_kw, 0), VALUES(peak_load_kw))", [site, hourNow, Math.round(sitePower[site] * 1000) / 1000]).catch(function () {});
  // close the hours that are over: site balance with PV, battery, grid and cost
  try { await require('../lib/energyBalance').closeHours(db.query, { limit: 48, logEvent: function (siteId, sev, en, zh) { return logEvent(null, null, 'energy', sev, en, zh); } }); } catch (e) { /* the balance is retried next minute */ }
  // operating hours for running actuators
  await db.query("UPDATE devices SET operating_hours = operating_hours + ? WHERE status='online' AND (state IN ('on','open','running') OR (state REGEXP '^[0-9.]+$' AND state+0 > 0))", [dtSec / 3600]);
}

async function updateGreenhouseStatus() {
  const rows = await db.query("SELECT greenhouse_id, MAX(CASE level WHEN 'critical' THEN 3 WHEN 'major' THEN 2 ELSE 1 END) AS sev FROM alarms WHERE status IN ('active','acknowledged') AND greenhouse_id IS NOT NULL GROUP BY greenhouse_id");
  const sev = {}; rows.forEach(function (r) { sev[r.greenhouse_id] = r.sev; });
  for (const gid of Object.keys(state.greenhouses)) {
    const online = Object.keys(state.devices).some(function (k) { const d = state.devices[k]; return String(d.greenhouse_id) === gid && d.device_type === 'sensor' && d.status === 'online'; });
    const st = !online ? 'offline' : sev[gid] >= 2 ? 'alarm' : sev[gid] === 1 ? 'warning' : 'normal';
    if (state.greenhouses[gid].status !== st) { await db.query('UPDATE greenhouses SET status=? WHERE id=?', [st, gid]); state.greenhouses[gid].status = st; }
  }
}

let lastTickAt = Date.now();
let busy = false;
async function tick() {
  if (busy) return; busy = true;
  const nowMs = Date.now(); const dt = Math.min(60, (nowMs - lastTickAt) / 1000); lastTickAt = nowMs;
  try {
    await refreshTopology();
    await loadOpenAlarms();
    const now = new Date();
    Object.keys(sims).forEach(function (gid) { sims[gid].step(dt, actuatorLevels(Number(gid)), now); });
    const history = nowMs - state.lastHistory >= HISTORY_EVERY_MS;
    if (history) state.lastHistory = nowMs;
    await pollDevices(history);
    await aggregateEnv();
    deriveClimate();
    await evaluateAlarmRules();
    updateLight(dt);
    if (nowMs - state.lastTargets >= 300000) { try { await refreshTargets(); } catch (e) { console.error('[cps] targets:', e.message); state.lastTargets = nowMs; } }
    await runAutomation();
    await irrigationTick(dt);
    for (const h of hooks.tick) { try { await h(dt); } catch (e) { console.error('[cps] tick hook:', e.message); } }
    if (nowMs - state.lastMinute >= 60000) { const span = state.lastMinute ? (nowMs - state.lastMinute) / 1000 : 60; state.lastMinute = nowMs; await accountResources(span); }
    await updateGreenhouseStatus();
    if (nowMs - (state.lastCameras || 0) >= 60000) { state.lastCameras = nowMs; require('../lib/cameraCapture').tick(db).catch(function (e) { console.error('[cps] cameras:', e.message); }); } // scheduled IP camera photos, in the background
    if (nowMs - state.lastHealth >= 60000) { state.lastHealth = nowMs; sensorHealth.evaluate(nowMs); await sensorHealth.syncAlarms(module.exports); }
    state.lastTick = db.now(); state.tickCount++; state.tickMs = Date.now() - nowMs;
    sse.publish('tick', { at: state.lastTick, env: state.env, devices: Object.keys(state.devices).map(function (k) { const d = state.devices[k]; return { id: d.id, status: d.status, state: d.state }; }) });
  } catch (e) {
    console.error('[cps] tick failed:', e.message);
  } finally { busy = false; }
}

function warmUp(sim, t) {
  const lo = t && t.temp_min !== null && t.temp_min !== undefined ? Number(t.temp_min) : 18;
  const hi = t && t.temp_max !== null && t.temp_max !== undefined ? Number(t.temp_max) : 26;
  const hmax = t && t.hum_max !== null && t.hum_max !== undefined ? Number(t.hum_max) : 85;
  sim.s.temperature = (lo + hi) / 2; sim.s.humidity = Math.min(hmax - 5, 75);
  for (let i = 0; i < 120; i++) {
    const T = sim.s.temperature;
    const act = { heater: T < lo + 1 ? 1 : 0, ventilation_fan: T > hi - 1 ? 1 : 0, roof_vent: T > hi ? 1 : 0, dehumidifier: sim.s.humidity > hmax ? 1 : 0, circulation_fan: 1 };
    sim.step(30, act, new Date(Date.now() - (120 - i) * 30000));
  }
}

async function start() {
  if (state.started) return;
  state.started = true;
  await loadSettings();
  await refreshTopology();
  await loadOpenAlarms();
  try { await refreshTargets(); } catch (e) { console.error('[cps] targets:', e.message); }
  try { await restoreDli(); } catch (e) { console.error('[cps] DLI:', e.message); }
  // Warm the simulation so the first readings are not cold-start artefacts. The actuator states left in the
  // database from the last session are not under control yet, so a simple thermostat holds each greenhouse in
  // its climate target meanwhile (otherwise e.g. a heater left "on" heats a closed house for an hour).
  Object.keys(sims).forEach(function (gid) { warmUp(sims[gid], state.targets[gid]); });
  setInterval(tick, config.tickMs);
  tick();
  console.log('[cps] engine started, tick ' + config.tickMs + ' ms, simulator ' + (config.simulator ? 'on' : 'off'));
}

module.exports = { warmUp: warmUp,
  start: start, tick: tick, state: state, issueCommand: issueCommand, emergencyStop: emergencyStop, acceptReadings: acceptReadings,
  startRun: startRun, stopRun: stopRun, adapters: adapters, levelOf: levelOf, loadSettings: loadSettings, refreshTargets: refreshTargets, requestTargets: requestTargets, irrigationDecision: irrigationDecision, invalidateRanges: invalidateRanges, loadRanges: loadRanges, logEvent: logEvent, ACTUATOR_SUBTYPES: ACTUATOR_SUBTYPES,
  hooks: hooks, DOSING_SUBTYPES: DOSING_SUBTYPES, raiseAlarm: raiseAlarm, clearAlarm: clearAlarm, devicesOf: devicesOf, alarmStates: alarmStates, deriveClimate: deriveClimate
};
