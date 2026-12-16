'use strict';
/**
 * Greenhouse climate prediction (SRS 4.2 item 8, 3.13 climate optimization): the next 1-48 hours of temperature,
 * humidity and CO2 of one greenhouse, from its own stored readings only (offline, no weather service).
 *
 * Model ("profile + decaying anomaly"):
 *   profile(h)   mean of the hourly means at hour-of-day h over the last PROFILE_DAYS days;
 *   anomaly      last hourly mean minus profile at that hour;
 *   forecast(t)  profile(hour of t) + anomaly * exp(-k / TAU), k = hours ahead.
 * The greenhouse's own day cycle (heating, venting, lights) dominates indoor climate, which is why the daily profile
 * works; the anomaly term carries today's offset (a cold night, a failed heater) for the first hours.
 *
 * Every call also backtests the same method on the previous BACKTEST_DAYS days (origin at the same hour each day,
 * 24 h ahead) and reports its mean absolute error next to that of persistence (the last value held flat), so the
 * page shows whether the model is better than the trivial forecast for this greenhouse.
 *
 * Crop limits: the strictest temperature / humidity range of the crops growing in the greenhouse; hours predicted
 * outside it are listed as warnings (advice; nothing is switched).
 */
const db = require('../db');

const METRICS = ['temperature', 'humidity', 'co2'];
const PROFILE_DAYS = 14;
const BACKTEST_DAYS = 7;
const TAU = 6; // hours

const pad = function (n) { return (n < 10 ? '0' : '') + n; };
const hourKey = function (t) { return t.getFullYear() + '-' + pad(t.getMonth() + 1) + '-' + pad(t.getDate()) + ' ' + pad(t.getHours()) + ':00:00'; };
const round = function (v, d) { if (v === null || v === undefined || !isFinite(v)) return null; const f = Math.pow(10, d); return Math.round(v * f) / f; };

/** Hourly means { 'YYYY-MM-DD HH:00:00': value } of one metric. */
async function hourlySeries(ghId, metric, fromKey) {
  const rows = await db.query("SELECT DATE_FORMAT(recorded_at, '%Y-%m-%d %H:00:00') AS h, AVG(value) AS v FROM sensor_readings WHERE greenhouse_id=? AND metric=? AND recorded_at >= ? AND quality<>'bad' GROUP BY h ORDER BY h", [ghId, metric, fromKey]);
  const m = {}; rows.forEach(function (r) { m[r.h] = Number(r.v); }); return m;
}

/** Profile by hour of day from the series, using hours in [fromMs, toMs). */
function profileOf(series, fromMs, toMs) {
  const sum = new Array(24).fill(0), n = new Array(24).fill(0);
  Object.keys(series).forEach(function (k) {
    const t = new Date(k.replace(' ', 'T')); const ms = t.getTime();
    if (ms < fromMs || ms >= toMs) return;
    sum[t.getHours()] += series[k]; n[t.getHours()]++;
  });
  const p = sum.map(function (s, h) { return n[h] ? s / n[h] : null; });
  // fill a missing hour from its neighbours
  for (let h = 0; h < 24; h++) if (p[h] === null) { for (let d = 1; d < 12; d++) { const a = p[(h + d) % 24], b = p[(h + 24 - d) % 24]; if (a !== null || b !== null) { p[h] = a !== null && b !== null ? (a + b) / 2 : a !== null ? a : b; break; } } }
  return { values: p, days: Math.max.apply(null, n) };
}

/** Forecast `hours` ahead from origin (a Date at a full hour; the last observed hour is origin - 1 h). */
function forecastFrom(series, originMs, hours) {
  const prof = profileOf(series, originMs - PROFILE_DAYS * 86400000, originMs);
  if (prof.values.every(function (v) { return v === null; })) return null;
  // the last observed hour within 3 h of the origin carries the anomaly
  let anomaly = 0, lastKey = null;
  for (let back = 1; back <= 3; back++) {
    const t = new Date(originMs - back * 3600000); const k = hourKey(t);
    if (series[k] !== undefined && prof.values[t.getHours()] !== null) { anomaly = series[k] - prof.values[t.getHours()]; lastKey = k; break; }
  }
  const out = [];
  for (let k = 0; k < hours; k++) {
    const t = new Date(originMs + k * 3600000);
    const base = prof.values[t.getHours()];
    out.push({ hour: hourKey(t), value: base === null ? null : base + anomaly * Math.exp(-(k + 1) / TAU) });
  }
  return { points: out, anomaly: anomaly, last_observed: lastKey, last_value: lastKey ? series[lastKey] : null, profile_days: prof.days };
}

/** Mean absolute error of the model and of persistence over the previous days, 24 h ahead. */
function backtest(series, nowOriginMs) {
  let em = 0, ep = 0, n = 0; const perDay = [];
  for (let d = 1; d <= BACKTEST_DAYS; d++) {
    const origin = nowOriginMs - d * 86400000;
    const f = forecastFrom(series, origin, 24);
    if (!f || f.last_value === null) continue;
    let dm = 0, dp = 0, dn = 0;
    f.points.forEach(function (p) {
      const a = series[p.hour]; if (a === undefined || p.value === null) return;
      dm += Math.abs(p.value - a); dp += Math.abs(f.last_value - a); dn++;
    });
    if (dn >= 12) { em += dm; ep += dp; n += dn; perDay.push({ origin: hourKey(new Date(origin)), mae: dm / dn, mae_persistence: dp / dn, hours: dn }); }
  }
  return n ? { days: perDay.length, hours: n, mae: em / n, mae_persistence: ep / n } : null;
}

/** Strictest limits of the crops growing in the greenhouse. */
async function cropLimits(ghId) {
  const rows = await db.query("SELECT c.code, c.name_en, c.temp_min, c.temp_max, c.hum_min, c.hum_max FROM batches b JOIN crops c ON c.id=b.crop_id WHERE b.greenhouse_id=? AND b.status IN ('in_progress','on_hold') GROUP BY c.id", [ghId]);
  if (!rows.length) return null;
  const pick = function (k, f) { const v = rows.map(function (r) { return r[k]; }).filter(function (x) { return x !== null; }).map(Number); return v.length ? f.apply(null, v) : null; };
  return { crops: rows.map(function (r) { return r.name_en; }), temperature: [pick('temp_min', Math.max), pick('temp_max', Math.min)], humidity: [pick('hum_min', Math.max), pick('hum_max', Math.min)] };
}

async function forecast(ghId, hours) {
  hours = Math.max(1, Math.min(48, Number(hours) || 24));
  const gh = await db.one('SELECT id, code, name FROM greenhouses WHERE id=?', [ghId]);
  if (!gh) return null;
  const now = new Date(); const origin = new Date(now.getFullYear(), now.getMonth(), now.getDate(), now.getHours() + 1).getTime();
  const fromKey = hourKey(new Date(origin - (PROFILE_DAYS + BACKTEST_DAYS + 1) * 86400000));
  const limits = await cropLimits(ghId);
  const out = { greenhouse: gh, greenhouse_id: gh.id, hours: hours, method: 'profile + decaying anomaly', profile_days: PROFILE_DAYS, tau_h: TAU, limits: limits, metrics: {}, warnings: [] };
  for (const m of METRICS) {
    const s = await hourlySeries(ghId, m, fromKey);
    if (Object.keys(s).length < 48) { out.metrics[m] = null; continue; }
    const f = forecastFrom(s, origin, hours);
    if (!f) { out.metrics[m] = null; continue; }
    const bt = backtest(s, origin);
    const d = m === 'co2' ? 0 : 1;
    const recent = Object.keys(s).filter(function (k) { return new Date(k.replace(' ', 'T')).getTime() >= origin - 24 * 3600000; }).map(function (k) { return { hour: k, value: round(s[k], d) }; });
    out.metrics[m] = { points: f.points.map(function (p) { return { hour: p.hour, value: round(p.value, d) }; }), recent: recent, last_observed: f.last_observed, last_value: round(f.last_value, d), anomaly: round(f.anomaly, 2),
      backtest: bt ? { days: bt.days, hours: bt.hours, mae: round(bt.mae, 2), mae_persistence: round(bt.mae_persistence, 2), skill_pct: bt.mae_persistence > 0 ? round(100 * (1 - bt.mae / bt.mae_persistence), 0) : null } : null };
    const lim = limits && limits[m];
    if (lim && (lim[0] !== null || lim[1] !== null)) {
      const lo = f.points.filter(function (p) { return lim[0] !== null && p.value !== null && p.value < lim[0]; }), hi = f.points.filter(function (p) { return lim[1] !== null && p.value !== null && p.value > lim[1]; });
      if (lo.length) out.warnings.push({ metric: m, kind: 'low', first: lo[0].hour, hours: lo.length, extreme: round(Math.min.apply(null, lo.map(function (p) { return p.value; })), d), limit: lim[0] });
      if (hi.length) out.warnings.push({ metric: m, kind: 'high', first: hi[0].hour, hours: hi.length, extreme: round(Math.max.apply(null, hi.map(function (p) { return p.value; })), d), limit: lim[1] });
    }
  }
  return out;
}

module.exports = { forecast: forecast, forecastFrom: forecastFrom, backtest: backtest, profileOf: profileOf, hourKey: hourKey, METRICS: METRICS };
