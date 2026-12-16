'use strict';
/**
 * Server heartbeat to field controllers (SRS 6.5, 11.2 criterion 6): the greenhouse must stay safe when this server
 * fails, so the PLCs and edge controllers that act on its commands need a sign that it is alive.
 *
 * Every control.heartbeat_s seconds (default 10, 0 = off) the server writes a rolling counter 1..1000 to every
 * device of subtype 'watchdog' (a holding register, coil, MQTT topic, OPC UA node or serial line, through the
 * device's own adapter and register_map.write, like any actuator). The controller's own program watches the value:
 * when it stops changing for longer than the controller's timeout (recommended 3 x the period), it must ignore
 * server commands and fall back to its local safe program. Edge controllers on the HTTP pull model get the same
 * counter with every /api/ingest/commands poll and must apply the same rule.
 *
 * Writes are not logged as commands (one every few seconds); they appear in the device's communication log.
 * After 3 failed writes in a row a major alarm watchdog:<device id> is raised; it clears on the next success.
 * Nothing here makes the controller safe by itself: the fallback must be programmed and tested in the controller.
 */
const db = require('../db');
const engine = require('./engine');
const commLog = require('../lib/commLog');

const FAILS_ALARM = 3;
const WRITE_DEADLINE_MS = 4000;
const S = { seq: 0, lastAt: 0, lastIso: null, period: 10, settingsAt: 0, devices: {} };

async function loadSetting() {
  S.settingsAt = Date.now();
  const r = await db.one("SELECT svalue FROM settings WHERE skey='control.heartbeat_s'");
  const v = r ? Number(r.svalue) : 10;
  S.period = isFinite(v) && v >= 0 ? Math.min(300, v) : 10;
}

function watchdogs() {
  return Object.keys(engine.state.devices).map(function (k) { return engine.state.devices[k]; })
    .filter(function (d) { return d && d.subtype === 'watchdog' && d.status !== 'maintenance' && d.status !== 'disabled'; });
}

function deadline(p, ms) {
  let t; return Promise.race([p, new Promise(function (_, rej) { t = setTimeout(function () { rej(new Error('no answer within ' + ms + ' ms')); }, ms); })]).then(function (v) { clearTimeout(t); return v; }, function (e) { clearTimeout(t); throw e; });
}

async function writeOne(d, seq) {
  const e = S.devices[d.id] = S.devices[d.id] || { device_id: d.id, code: d.code, fails: 0, last_ok_at: null, last_error: null, last_seq: null, alarmed: false };
  e.code = d.code; e.protocol = d.protocol;
  if (d.protocol === 'http') { e.pull = true; return; } // HTTP edge: counter delivered with the command poll
  const t0 = process.hrtime();
  const ms = function () { const t = process.hrtime(t0); return t[0] * 1000 + t[1] / 1e6; };
  try {
    const adapter = engine.adapters[d.protocol];
    if (!adapter) throw new Error('no adapter for protocol ' + d.protocol);
    await deadline(adapter.write(d, 'set', seq), WRITE_DEADLINE_MS);
    commLog.record(d.id, { dir: 'write', ok: true, ms: ms(), protocol: d.protocol, detail: 'heartbeat ' + seq });
    e.fails = 0; e.last_ok_at = db.now(); e.last_seq = seq; e.last_error = null;
    if (e.alarmed) { e.alarmed = false; await engine.clearAlarm('watchdog:' + d.id, d.greenhouse_id, d.code + ': server heartbeat delivered again', d.code + '：服务器心跳已恢复'); }
  } catch (err) {
    const m = (err && err.message) || String(err);
    commLog.record(d.id, { dir: 'write', ok: false, ms: ms(), protocol: d.protocol, detail: 'heartbeat ' + seq, error: m });
    e.fails++; e.last_error = m;
    if (e.fails >= FAILS_ALARM && !e.alarmed) {
      e.alarmed = true;
      await engine.raiseAlarm('watchdog:' + d.id, { greenhouse_id: d.greenhouse_id || null, level: 'major',
        message_en: d.code + ': server heartbeat not delivered ' + e.fails + ' times (' + m.slice(0, 120) + ') - the controller should be running its local safe program',
        message_zh: d.code + '：服务器心跳连续 ' + e.fails + ' 次未送达 - 控制器应已切换到本地安全程序' });
    }
  }
}

/** Engine tick hook. */
async function tick() {
  if (Date.now() - S.settingsAt > 60000) await loadSetting();
  if (!S.period) return;
  const now = Date.now();
  if (now - S.lastAt < S.period * 1000) return;
  S.lastAt = now; S.lastIso = db.now();
  S.seq = S.seq % 1000 + 1;
  const seq = S.seq;
  await Promise.all(watchdogs().map(function (d) { return writeOne(d, seq).catch(function (e) { console.error('[heartbeat]', d.code, e.message); }); }));
}
engine.hooks.tick.push(tick);

/** For edge controllers polling /api/ingest/commands. */
function current() { return { seq: S.seq, at: S.lastIso, period_s: S.period, timeout_s: S.period ? S.period * 3 : null }; }

function status() {
  const list = watchdogs();
  return { period_s: S.period, enabled: S.period > 0, seq: S.seq, last_at: S.lastIso, recommended_timeout_s: S.period ? S.period * 3 : null,
    devices: list.map(function (d) { const e = S.devices[d.id] || {}; return { device_id: d.id, code: d.code, name: d.name, greenhouse_id: d.greenhouse_id, protocol: d.protocol, status: d.status, pull: d.protocol === 'http', last_ok_at: e.last_ok_at || null, last_seq: e.last_seq || null, fails: e.fails || 0, last_error: e.last_error || null }; }) };
}

module.exports = { tick: tick, status: status, current: current, loadSetting: loadSetting, _state: S };
