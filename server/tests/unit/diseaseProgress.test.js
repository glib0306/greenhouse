'use strict';
const assert = require('assert');
const { test } = require('../harness');
const dp = require('../../src/lib/diseaseProgress');

const obs = function (list) { return list.map(function (x) { return { observed_on: x[0], severity: x[1], incidence_pct: x[2], zone_id: x[3] === undefined ? 1 : x[3] }; }); };

test('disease progress: AUDPC by trapezoids, least-squares slope', function () {
  assert.strictEqual(dp.audpc([[0, 0], [7, 10], [14, 20]]), 35 + 105);
  assert.strictEqual(dp.audpc([[0, 10], [5, null], [10, 10]]), 100); // a missing value is skipped
  assert.strictEqual(dp.slope([[0, 0], [7, 7], [14, 14]]), 1);
  assert.strictEqual(dp.slope([[3, 5]]), null);
});
test('disease progress: one point per scouting day (highest severity, mean incidence, zones affected)', function () {
  const s = dp.daily(obs([['2026-11-01', 1, 10, 1], ['2026-11-01', 3, 30, 2], ['2026-11-01', 0, 0, 3], ['2026-11-08', 2, null, 1]]));
  assert.strictEqual(s.length, 2);
  assert.deepStrictEqual([s[0].severity, s[0].incidence, s[0].zones], [3, 13.3, 2]);
  assert.deepStrictEqual([s[1].severity, s[1].incidence, s[1].zones], [2, null, 1]);
});
test('disease progress: rising, falling, stable, resolved and unchecked', function () {
  const at = function (rows, today) { return dp.assess(dp.daily(obs(rows)), today); };
  const rising = at([['2026-11-01', 1, 5], ['2026-11-08', 2, 12], ['2026-11-15', 3, 22]], '2026-11-16');
  assert.strictEqual(rising.trend, 'rising'); assert.strictEqual(rising.incidence_per_week, 8.5); assert.strictEqual(rising.first_seen, '2026-11-01');
  assert.strictEqual(rising.audpc_incidence, 7 * (5 + 12) / 2 + 7 * (12 + 22) / 2); assert.strictEqual(rising.relative_audpc, Math.round(1000 * 178.5 / (100 * 14)) / 1000);
  assert.strictEqual(at([['2026-11-01', 3, 30], ['2026-11-08', 2, 20], ['2026-11-15', 1, 8]], '2026-11-16').trend, 'falling');
  assert.strictEqual(at([['2026-11-01', 2, 15], ['2026-11-08', 2, 15.5], ['2026-11-15', 2, 15]], '2026-11-16').trend, 'stable');
  assert.strictEqual(at([['2026-11-01', 2, 15], ['2026-11-08', 0, 0]], '2026-11-09').trend, 'resolved');
  const old = at([['2026-10-01', 2, 15], ['2026-10-08', 2, 16]], '2026-11-01');
  assert.strictEqual(old.trend, 'unchecked'); assert.strictEqual(old.days_since_check, 24);
  assert.strictEqual(at([['2026-11-01', 0, 0], ['2026-11-08', 0, 0]], '2026-11-09'), null); // never found: no outbreak
});
test('disease progress: incidence before and 3-14 days after each treatment', function () {
  const s = dp.daily(obs([['2026-11-01', 2, 20], ['2026-11-04', 3, 25], ['2026-11-06', 3, 26], ['2026-11-12', 1, 8]]));
  const t = dp.aroundTreatments(s, [{ treatment_no: 'T1', applied_at: '2026-11-05 09:00:00' }, { treatment_no: 'T2', applied_at: '2026-11-13 09:00:00' }]);
  assert.strictEqual(t[0].before.date, '2026-11-04'); assert.strictEqual(t[0].after.date, '2026-11-12'); assert.strictEqual(t[0].change_pp, -17);
  assert.strictEqual(t[1].after, null); assert.strictEqual(t[1].change_pp, null);
});
test('disease progress: a clean check ends an episode; the latest episode is assessed, earlier ones counted', function () {
  const s = dp.daily(obs([['2026-10-01', 4, 40], ['2026-10-08', 0, 0], ['2026-11-01', 1, 5], ['2026-11-08', 2, 12], ['2026-11-15', 3, 20]]));
  const a = dp.assess(s, '2026-11-16');
  assert.strictEqual(a.first_seen, '2026-11-01'); assert.strictEqual(a.episodes, 2); assert.strictEqual(a.earlier_episodes, 1);
  assert.strictEqual(a.peak.severity, 3); assert.strictEqual(a.duration_days, 14); assert.strictEqual(a.checks, 3);
  // curve from the clean check of 8 Oct to 15 Nov: trapezoids 24 days (0 -> 5), 7 days (5 -> 12) and 7 days (12 -> 20)
  assert.strictEqual(a.audpc_incidence, 24 * 2.5 + 7 * 8.5 + 7 * 16);
  assert.strictEqual(a.trend, 'rising');
});
test('disease progress: too few checks for a weekly rate -> trend "new", no rate', function () {
  const s = dp.daily(obs([['2026-11-01', 0, 0], ['2026-11-03', 3, 30]]));
  const a = dp.assess(s, '2026-11-03');
  assert.strictEqual(a.trend, 'new'); assert.strictEqual(a.incidence_per_week, null); assert.strictEqual(a.severity_per_week, null);
});
