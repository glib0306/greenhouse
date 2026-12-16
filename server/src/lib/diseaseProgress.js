'use strict';
/**
 * Disease progression (SRS 3.7 AIH-007): how a pest or disease develops in a greenhouse over time, from the
 * scouting records (severity 0-4 and incidence %), with the treatments applied and the leaf-symptom share
 * measured on photos (a model estimate, kept apart from the scouting values).
 *
 * Per outbreak (greenhouse x pest) in the period:
 *   series        one point per scouting day: highest severity, mean incidence, zones affected
 *   episode       the metrics below describe the latest episode (a run of days on which it was found); earlier
 *                 episodes in the period, ended by a check that found nothing, are counted
 *   AUDPC         area under the disease progress curve (trapezoid), in %-days (incidence) and severity-days;
 *                 relative AUDPC = AUDPC / (maximum x duration), 0-1, comparable between outbreaks of different length
 *   rate          least-squares slope of incidence (percentage points per week) and of severity (per week) over the
 *                 last RATE_DAYS days
 *   trend         new (fewer than 3 checks over 7 days in the episode: too early for a rate) | rising | stable | falling | resolved (last check found nothing after it was found) | unchecked (no
 *                 scouting for UNCHECKED_DAYS days while it was present)
 *   treatments    each application with the incidence just before (up to 7 days) and after (3-14 days)
 */
const RATE_DAYS = 21;
const UNCHECKED_DAYS = 14;
const RISING_PP_WEEK = 2;     // incidence points per week
const RISING_SEV_WEEK = 0.5;  // severity classes per week
const MIN_RATE_POINTS = 3;
const MIN_RATE_DAYS = 7;

const DAY = 86400000;
function dayNo(d) { const s = typeof d === 'string' ? d.slice(0, 10) : new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); return Math.round(Date.parse(s + 'T00:00:00Z') / DAY); }
const r1 = function (v) { return v === null || v === undefined || !isFinite(v) ? null : Math.round(v * 10) / 10; };
const r3 = function (v) { return v === null || v === undefined || !isFinite(v) ? null : Math.round(v * 1000) / 1000; };

/** Trapezoid area under the points [x (days), y]; points sorted by x; null y skipped. */
function audpc(points) {
  const p = points.filter(function (q) { return q[1] !== null && q[1] !== undefined && isFinite(q[1]); });
  let a = 0;
  for (let i = 1; i < p.length; i++) a += (p[i][1] + p[i - 1][1]) / 2 * (p[i][0] - p[i - 1][0]);
  return a;
}

/** Least-squares slope dy/dx of the points (x in days), or null with fewer than 2 distinct x. */
function slope(points) {
  const p = points.filter(function (q) { return q[1] !== null && q[1] !== undefined && isFinite(q[1]); });
  if (p.length < 2) return null;
  const n = p.length; const mx = p.reduce(function (s, q) { return s + q[0]; }, 0) / n; const my = p.reduce(function (s, q) { return s + q[1]; }, 0) / n;
  let sxx = 0, sxy = 0; p.forEach(function (q) { sxx += (q[0] - mx) * (q[0] - mx); sxy += (q[0] - mx) * (q[1] - my); });
  return sxx ? sxy / sxx : null;
}

/** Scouting rows of one outbreak -> one point per day. rows: { observed_on, severity, incidence_pct, zone_id }. */
function daily(rows) {
  const by = {};
  rows.forEach(function (r) {
    const k = String(typeof r.observed_on === 'string' ? r.observed_on : dayNo(r.observed_on)).slice(0, 10);
    const d = by[k] || (by[k] = { date: typeof r.observed_on === 'string' ? r.observed_on.slice(0, 10) : new Date(dayNo(r.observed_on) * DAY).toISOString().slice(0, 10), sev: 0, inc: [], zones: {}, records: 0 });
    d.sev = Math.max(d.sev, Number(r.severity) || 0); d.records++;
    if (r.incidence_pct !== null && r.incidence_pct !== undefined && r.incidence_pct !== '') d.inc.push(Number(r.incidence_pct));
    if (Number(r.severity) > 0) d.zones[r.zone_id === null || r.zone_id === undefined ? '-' : r.zone_id] = 1;
  });
  return Object.keys(by).map(function (k) { const d = by[k]; return { date: d.date, x: dayNo(d.date), severity: d.sev, incidence: d.inc.length ? r1(d.inc.reduce(function (a, b) { return a + b; }, 0) / d.inc.length) : null, zones: Object.keys(d.zones).length, records: d.records }; })
    .sort(function (a, b) { return a.x - b.x; });
}

/**
 * Metrics and trend of the latest episode. series from daily(); today: 'YYYY-MM-DD'.
 * An episode is a run of scouting days on which the pest was found; a day on which it was not found (severity 0)
 * ends it. The curve of the episode starts at the clean check before it (if any) and ends at the clean check after it.
 */
function assess(series, today) {
  const t = dayNo(today);
  let end = -1; for (let i = series.length - 1; i >= 0; i--) if (series[i].severity > 0) { end = i; break; }
  if (end < 0) return null;
  let start = end; while (start > 0 && series[start - 1].severity > 0) start--;
  let episodes = 0; series.forEach(function (p, i) { if (p.severity > 0 && (i === 0 || series[i - 1].severity === 0)) episodes++; });
  const ep = series.slice(Math.max(0, start - 1), Math.min(series.length, end + 2)); // with the clean checks around it
  const found = series.slice(start, end + 1);
  const first = found[0], last = series[series.length - 1];
  const from = ep[0].x, span = Math.max(1, ep[ep.length - 1].x - from);
  const fromFirst = ep;
  const aInc = audpc(fromFirst.map(function (p) { return [p.x, p.incidence]; }));
  const aSev = audpc(fromFirst.map(function (p) { return [p.x, p.severity]; }));
  const recent = ep.filter(function (p) { return p.x >= last.x - RATE_DAYS; });
  // a rate needs MIN_RATE_POINTS checks over MIN_RATE_DAYS days; two checks a day apart would give a meaningless weekly rate
  const rateOk = recent.length >= MIN_RATE_POINTS && recent[recent.length - 1].x - recent[0].x >= MIN_RATE_DAYS;
  const incW = rateOk ? slope(recent.map(function (p) { return [p.x, p.incidence]; })) : null, sevW = rateOk ? slope(recent.map(function (p) { return [p.x, p.severity]; })) : null;
  const peak = found.reduce(function (m, p) { return p.severity > m.severity || (p.severity === m.severity && (p.incidence || 0) > (m.incidence || 0)) ? p : m; }, found[0]);
  const since = t - last.x;
  let trend;
  if (last.severity === 0) trend = 'resolved';
  else if (since > UNCHECKED_DAYS) trend = 'unchecked';
  else if (!rateOk) trend = 'new';
  else if ((incW !== null && incW * 7 >= RISING_PP_WEEK) || (sevW !== null && sevW * 7 >= RISING_SEV_WEEK)) trend = 'rising';
  else if ((incW !== null && incW * 7 <= -RISING_PP_WEEK) || (sevW !== null && sevW * 7 <= -RISING_SEV_WEEK)) trend = 'falling';
  else trend = 'stable';
  const hasInc = fromFirst.some(function (p) { return p.incidence !== null; });
  return {
    first_seen: first.date, last_checked: last.date, days_since_check: since, duration_days: last.x - first.x, episodes: episodes, earlier_episodes: episodes - 1,
    latest: { severity: last.severity, incidence: last.incidence, zones: last.zones }, peak: { date: peak.date, severity: peak.severity, incidence: peak.incidence },
    zones_first: first.zones, zones_latest: last.zones,
    audpc_incidence: hasInc ? r1(aInc) : null, audpc_severity: r1(aSev),
    relative_audpc: hasInc ? r3(aInc / (100 * span)) : r3(aSev / (4 * span)),
    incidence_per_week: incW === null ? null : r1(incW * 7), severity_per_week: sevW === null ? null : Math.round(sevW * 7 * 100) / 100,
    trend: trend, checks: found.length
  };
}

/** Incidence just before (<= 7 days) and after (3-14 days) each treatment. */
function aroundTreatments(series, treatments) {
  return treatments.map(function (tr) {
    const x = dayNo(tr.applied_at);
    const before = series.filter(function (p) { return p.x <= x && p.x >= x - 7; }).pop() || null;
    const after = series.filter(function (p) { return p.x >= x + 3 && p.x <= x + 14; })[0] || null;
    const val = function (p) { return p ? (p.incidence !== null ? p.incidence : null) : null; };
    const b = val(before), a = val(after);
    return Object.assign({}, tr, { date: typeof tr.applied_at === 'string' ? tr.applied_at.slice(0, 10) : new Date(dayNo(tr.applied_at) * DAY).toISOString().slice(0, 10),
      before: before ? { date: before.date, severity: before.severity, incidence: before.incidence } : null, after: after ? { date: after.date, severity: after.severity, incidence: after.incidence } : null,
      change_pp: b !== null && a !== null ? r1(a - b) : null });
  });
}

module.exports = { audpc: audpc, slope: slope, daily: daily, assess: assess, aroundTreatments: aroundTreatments, dayNo: dayNo, RATE_DAYS: RATE_DAYS, UNCHECKED_DAYS: UNCHECKED_DAYS, RISING_PP_WEEK: RISING_PP_WEEK, MIN_RATE_POINTS: MIN_RATE_POINTS, MIN_RATE_DAYS: MIN_RATE_DAYS };
