'use strict';
/**
 * Sensor fault detection (SRS IOT-011 "Detect sensor failures"), beyond offline and out-of-range.
 * The CPS engine passes every reading here (observe). For each sensor and metric the last 15 minutes are kept
 * in memory, and once a minute (evaluate) each series is checked for:
 *   stuck   the same exact value for at least 8 minutes and 20 readings, on a metric that always moves a little
 *   spike   a jump between two readings larger than a real greenhouse can change in that time
 *   noise   the typical change between readings is far larger than normal (loose wire, failing element)
 *   peer    the 10-minute mean disagrees with the other sensors of the same metric in the same greenhouse
 * Out-of-range values are flagged by the engine already (quality 'bad', valid ranges in Settings); offline
 * devices by the communication watchdog. A fault opens a minor alarm 'sensorfault:<device>:<metric>' that
 * clears on its own when the series is healthy again. Limits are engineering defaults, tuned on the
 * simulator; they are documented in RULES and returned by GET /sensors/health.
 */
const WINDOW_MS = 15 * 60000;
const RECENT_MS = 10 * 60000;
const MIN_SAMPLES = 12;

/** step: largest believable change between two readings up to 60 s apart; noise: median change between readings;
 *  peer: allowed difference of the 10-minute means between sensors of one greenhouse. null = test not used. */
const RULES = {
  temperature: { stuck: true, step: 2, noise: 0.6, peer: 2 },
  humidity: { stuck: true, step: 8, noise: 2.5, peer: 8 },
  co2: { stuck: true, step: 150, noise: 40, peer: 120 },
  soil_moisture: { stuck: true, step: 8, noise: 2, peer: null },          // zones are irrigated separately
  root_temperature: { stuck: true, step: 1.5, noise: 0.5, peer: 2 },
  outdoor_temperature: { stuck: true, step: 3, noise: 1, peer: null },
  drain_ec: { stuck: false, step: 1.5, noise: 0.4, peer: null },
  drain_ph: { stuck: false, step: 1, noise: 0.3, peer: null },
  snow_load: { stuck: false, step: 20, noise: 5, peer: null }
};
const FAULT_CODE = { stuck: 1, spike: 2, noise: 3, peer: 4 };

const series = new Map(); // 'deviceId|metric' -> { device_id, metric, gid, code, unit, s: [[t, v]], since: {type: ms} }
const state = { evaluatedAt: null, faults: [] };

function observe(d, metric, value, unit, tMs) {
  if (!RULES[metric] || typeof value !== 'number' || !isFinite(value)) return;
  const k = d.id + '|' + metric;
  let x = series.get(k);
  if (!x) { x = { device_id: d.id, metric: metric, gid: d.greenhouse_id, code: d.code, unit: unit, s: [], since: {} }; series.set(k, x); }
  x.gid = d.greenhouse_id; x.code = d.code; x.unit = unit;
  const t = tMs || Date.now();
  x.s.push([t, value]);
  while (x.s.length && x.s[0][0] < t - WINDOW_MS) x.s.shift();
}
function forget(deviceId) { series.forEach(function (x, k) { if (x.device_id === deviceId) series.delete(k); }); }

const median = function (a) { if (!a.length) return null; const s = a.slice().sort(function (p, q) { return p - q; }); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const r3 = function (v) { return v === null || v === undefined ? null : Math.round(v * 1000) / 1000; };

/** Check one series on its own (stuck, spike, noise). */
function checkSeries(x, now) {
  const rule = RULES[x.metric]; const s = x.s.filter(function (p) { return p[0] >= now - WINDOW_MS; });
  const out = { n: s.length, faults: [] };
  if (s.length < MIN_SAMPLES) { out.learning = true; return out; }
  const vals = s.map(function (p) { return p[1]; });
  const recent = s.filter(function (p) { return p[0] >= now - RECENT_MS; }).map(function (p) { return p[1]; });
  out.mean = recent.length ? recent.reduce(function (a, b) { return a + b; }, 0) / recent.length : null;
  out.last = vals[vals.length - 1];
  // stuck: identical value across the tail of the window
  if (rule.stuck) {
    let i = s.length - 1; while (i > 0 && s[i - 1][1] === s[s.length - 1][1]) i--;
    const span = s[s.length - 1][0] - s[i][0], count = s.length - i;
    if (count >= 20 && span >= 8 * 60000) out.faults.push({ type: 'stuck', value: s[s.length - 1][1], minutes: Math.round(span / 60000), readings: count });
  }
  // differences between consecutive readings up to 60 s apart
  const diffs = [];
  for (let j = 1; j < s.length; j++) if (s[j][0] - s[j - 1][0] <= 60000) diffs.push(Math.abs(s[j][1] - s[j - 1][1]));
  if (diffs.length >= MIN_SAMPLES - 1) {
    const md = median(diffs);
    out.median_step = r3(md);
    if (rule.noise !== null && md > rule.noise) out.faults.push({ type: 'noise', median_step: r3(md), limit: rule.noise });
    else if (rule.step !== null) {
      const big = diffs.filter(function (v) { return v > rule.step; });
      if (big.length) out.faults.push({ type: 'spike', jumps: big.length, max_step: r3(Math.max.apply(null, big)), limit: rule.step });
    }
  }
  return out;
}

const NAMES = { temperature: ['temperature', '温度'], humidity: ['humidity', '湿度'], co2: ['CO2', 'CO₂'], soil_moisture: ['soil moisture', '土壤湿度'], root_temperature: ['root-zone temperature', '根区温度'], outdoor_temperature: ['outdoor temperature', '室外温度'], drain_ec: ['drain EC', '回液 EC'], drain_ph: ['drain pH', '回液 pH'], snow_load: ['snow load', '雪荷载'] };
function message(x, f) {
  const n = NAMES[x.metric] || [x.metric, x.metric];
  if (f.type === 'stuck') return [x.code + ': ' + n[0] + ' stuck at ' + f.value + ' ' + x.unit + ' for ' + f.minutes + ' min (' + f.readings + ' identical readings)', x.code + '：' + n[1] + ' 读数卡在 ' + f.value + ' ' + x.unit + ' 已 ' + f.minutes + ' 分钟（' + f.readings + ' 次相同读数）'];
  if (f.type === 'spike') return [x.code + ': ' + n[0] + ' jumped ' + f.max_step + ' ' + x.unit + ' between readings (' + f.jumps + ' jump' + (f.jumps === 1 ? '' : 's') + ' above ' + f.limit + ')', x.code + '：' + n[1] + ' 相邻读数跳变 ' + f.max_step + ' ' + x.unit + '（' + f.jumps + ' 次超过 ' + f.limit + '）'];
  if (f.type === 'noise') return [x.code + ': ' + n[0] + ' is noisy, typical change ' + f.median_step + ' ' + x.unit + ' per reading (normal up to ' + f.limit + ')', x.code + '：' + n[1] + ' 读数噪声大，典型变化 ' + f.median_step + ' ' + x.unit + '/次（正常不超过 ' + f.limit + '）'];
  return [x.code + ': ' + n[0] + ' differs from ' + f.peer_code + ' by ' + f.diff + ' ' + x.unit + ' (10-min means, allowed ' + f.limit + ')', x.code + '：' + n[1] + ' 与 ' + f.peer_code + ' 相差 ' + f.diff + ' ' + x.unit + '（10 分钟均值，允许 ' + f.limit + '）'];
}
const ADVICE = {
  stuck: ['Check the sensor cable and transmitter; a frozen value usually means a hung transmitter or a gateway repeating its last value.', '检查传感器线缆与变送器；读数冻结通常是变送器死机或网关重复上次数值。'],
  spike: ['Check connectors and shielding; single wild readings point to interference or a loose contact.', '检查接头与屏蔽；个别异常跳变多为干扰或接触不良。'],
  noise: ['Check wiring, grounding and the sensing element; replace the sensor if the noise stays.', '检查接线、接地与敏感元件；噪声持续时更换传感器。'],
  peer: ['Compare both sensors with a handheld reference and recalibrate the one that is off.', '用手持标准仪表比对两只传感器，校准偏差的一只。']
};

/** Evaluate every series; returns the fault list (also kept for GET /sensors/health). */
function evaluate(now) {
  now = now || Date.now();
  const res = [];
  const groups = {};
  series.forEach(function (x, k) {
    if (!x.s.length || x.s[x.s.length - 1][0] < now - WINDOW_MS) { series.delete(k); return; }
    const c = checkSeries(x, now); c.x = x; res.push(c);
    if (RULES[x.metric].peer !== null && c.mean !== undefined && c.mean !== null && !c.faults.some(function (f) { return f.type === 'stuck' || f.type === 'noise'; })) (groups[x.gid + '|' + x.metric] = groups[x.gid + '|' + x.metric] || []).push(c);
  });
  // peer comparison: each sensor against the median of the others in its greenhouse
  Object.keys(groups).forEach(function (g) {
    const list = groups[g]; if (list.length < 2) return;
    list.forEach(function (c) {
      const others = list.filter(function (o) { return o !== c; });
      const ref = median(others.map(function (o) { return o.mean; }));
      const lim = RULES[c.x.metric].peer, diff = c.mean - ref;
      if (Math.abs(diff) > lim) {
        const nearest = others.slice().sort(function (a, b) { return Math.abs(a.mean - ref) - Math.abs(b.mean - ref); })[0];
        c.faults.push({ type: 'peer', diff: r3(diff), limit: lim, peer_code: others.length === 1 ? nearest.x.code : others.length + ' others', peers: others.length });
      }
    });
  });
  const faults = [];
  res.forEach(function (c) {
    const x = c.x; const types = c.faults.map(function (f) { return f.type; });
    Object.keys(x.since).forEach(function (t) { if (types.indexOf(t) < 0) delete x.since[t]; });
    c.faults.forEach(function (f) {
      if (!x.since[f.type]) x.since[f.type] = now;
      const m = message(x, f);
      f.since = new Date(x.since[f.type]).toISOString(); f.message_en = m[0]; f.message_zh = m[1]; f.advice_en = ADVICE[f.type][0]; f.advice_zh = ADVICE[f.type][1];
      faults.push(Object.assign({ device_id: x.device_id, device_code: x.code, greenhouse_id: x.gid, metric: x.metric, unit: x.unit }, f));
    });
  });
  state.evaluatedAt = new Date(now).toISOString(); state.faults = faults; state.results = res;
  return faults;
}

/** Open or clear the alarms for the current faults (raiseAlarm/clearAlarm of the CPS engine). */
async function syncAlarms(engine) {
  const open = new Set();
  for (const f of state.faults) {
    const key = 'sensorfault:' + f.device_id + ':' + f.metric;
    if (open.has(key)) continue; open.add(key);
    await engine.raiseAlarm(key, { greenhouse_id: f.greenhouse_id, device_id: f.device_id, level: 'minor', metric: f.metric, value: FAULT_CODE[f.type], message_en: ('Sensor fault: ' + f.message_en).slice(0, 255), message_zh: ('传感器故障：' + f.message_zh).slice(0, 255) });
  }
  const stale = [];
  // a series without enough readings yet (after a restart) keeps its alarm until it can be judged again
  const learning = new Set(); (state.results || []).forEach(function (c) { if (c.learning) learning.add('sensorfault:' + c.x.device_id + ':' + c.x.metric); });
  const judged = function (k) { const p = k.split(':'); return series.has(p[1] + '|' + p[2]) ? !learning.has(k) : process.uptime() > WINDOW_MS / 1000; };
  engine.state.openAlarms.forEach(function (v, k) { if (k.indexOf('sensorfault:') === 0 && !open.has(k) && judged(k)) stale.push(k); });
  for (const k of stale) await engine.clearAlarm(k);
}

/** Per-series view for the API. */
function report(lookup) {
  const rows = (state.results || []).map(function (c) {
    const x = c.x; const g = lookup ? lookup(x.gid) : null;
    return { device_id: x.device_id, device_code: x.code, greenhouse_id: x.gid, greenhouse_code: g, metric: x.metric, unit: x.unit, readings: c.n, last: c.last === undefined ? null : r3(c.last), mean_10min: c.mean === undefined ? null : r3(c.mean), median_step: c.median_step === undefined ? null : c.median_step,
      status: c.learning ? 'learning' : c.faults.length ? 'fault' : 'ok', faults: c.faults.map(function (f) { return f.type; }) };
  });
  rows.sort(function (a, b) { return (a.status === 'fault' ? 0 : a.status === 'learning' ? 2 : 1) - (b.status === 'fault' ? 0 : b.status === 'learning' ? 2 : 1) || String(a.device_code).localeCompare(String(b.device_code)) || a.metric.localeCompare(b.metric); });
  return { evaluated_at: state.evaluatedAt, window_min: WINDOW_MS / 60000, faults: state.faults, series: rows, rules: RULES };
}

module.exports = { observe: observe, forget: forget, evaluate: evaluate, syncAlarms: syncAlarms, report: report, checkSeries: checkSeries, RULES: RULES, _series: series };
