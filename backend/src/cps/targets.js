'use strict';
/**
 * Climate target of each greenhouse, from the crops actually growing in it.
 *
 * For every growing batch the target is its growth stage's range for today (same stage rule as climate compliance in
 * lib/chain.js), else the crop's range. Several batches in one greenhouse: the overlap of their ranges; if they do not
 * overlap, the average and a warning. Nothing growing: the greenhouse's climate profile. Active corrections from
 * climate_adjustments (e.g. lower humidity while grey-mould risk is high) are added (pest corrections on one field do not stack: the strongest counts), then the result is clamped.
 *
 * Automation rules with track_target follow this target (threshold = target field + track_offset), so the control
 * holds the same range the batch is graded against. Irrigation uses the substrate moisture band and water factor.
 * Stored in climate_targets; a change is logged as an event.
 */
const db = require('../db');

const DAY = 86400000;
const ymd = function (v) { return v ? (v instanceof Date ? db.formatDate(v) : String(v)).slice(0, 10) : null; };
const days = function (a, b) { return Math.round((new Date(b + 'T00:00:00').getTime() - new Date(a + 'T00:00:00').getTime()) / DAY); };
const num = function (v) { return v === null || v === undefined || v === '' ? null : Number(v); };
const r1 = function (x) { return x === null ? null : Math.round(x * 10) / 10; };
const clamp = function (x, lo, hi) { return x === null ? null : Math.max(lo, Math.min(hi, x)); };
const FIELDS = ['temp_min', 'temp_max', 'hum_min', 'hum_max'];

async function settingsOf() {
  const o = { 'irrigation.moisture_min': 35, 'irrigation.moisture_max': 50, 'irrigation.stage_scaling': 'true' };
  (await db.query("SELECT skey, svalue FROM settings WHERE skey LIKE 'irrigation.%'")).forEach(function (x) { o[x.skey] = isFinite(Number(x.svalue)) && x.svalue !== '' ? Number(x.svalue) : x.svalue; });
  return o;
}

/** Compute the targets of every greenhouse (no side effects). */
async function compute() {
  const today = db.today(); const s = await settingsOf();
  const ghs = await db.query('SELECT g.id, g.code, cp.code AS profile_code, cp.temp_min, cp.temp_max, cp.hum_min, cp.hum_max FROM greenhouses g LEFT JOIN climate_profiles cp ON cp.id=g.climate_profile_id ORDER BY g.code');
  const batches = await db.query("SELECT b.id, b.batch_no, b.greenhouse_id, b.start_date, b.harvest_date, c.id AS crop_id, c.code AS crop_code, c.name_en AS crop_name, c.temp_min, c.temp_max, c.hum_min, c.hum_max, " +
    "c.soil_moisture_min, c.soil_moisture_max, c.cycle_days_min, c.cycle_days_max FROM batches b JOIN crops c ON c.id=b.crop_id WHERE b.status IN ('in_progress','on_hold') AND b.start_date <= ?", [today]);
  const stages = batches.length ? await db.query('SELECT crop_id, name, day_start, day_end, temp_min, temp_max, hum_min, hum_max FROM growth_stages WHERE crop_id IN (?) ORDER BY crop_id, seq', [Array.from(new Set(batches.map(function (b) { return b.crop_id; })))]) : [];
  const adj = await db.query("SELECT greenhouse_id, field, SUM(CASE WHEN source_code LIKE 'pest:%' THEN 0 ELSE delta END) + COALESCE(MIN(CASE WHEN source_code LIKE 'pest:%' AND delta < 0 THEN delta END), 0) + COALESCE(MAX(CASE WHEN source_code LIKE 'pest:%' AND delta > 0 THEN delta END), 0) AS delta, GROUP_CONCAT(reason SEPARATOR '; ') AS reason FROM climate_adjustments WHERE expires_at > NOW() GROUP BY greenhouse_id, field");
  const out = {};
  for (const g of ghs) {
    const mine = batches.filter(function (b) { return b.greenhouse_id === g.id; });
    const t = { greenhouse_id: g.id, code: g.code, temp_min: null, temp_max: null, hum_min: null, hum_max: null, soil_min: null, soil_max: null, water_factor: null, crops: mine.length, source: 'none', detail: '', conflict: false, adjustments: [] };
    const parts = [];
    if (mine.length) {
      const ranges = mine.map(function (b) {
        const day = days(ymd(b.start_date), today);
        const st = stages.filter(function (x) { return x.crop_id === b.crop_id && day >= x.day_start && day <= x.day_end; })[0];
        const pick = function (f) { return num(st && st[f] !== null ? st[f] : b[f]); };
        const cycle = (num(b.cycle_days_min) || 30) / 2 + (num(b.cycle_days_max) || num(b.cycle_days_min) || 30) / 2;
        // Water need grows with the canopy: half at sowing, full from ~40 % of the cycle
        const wf = 0.5 + 0.5 * Math.min(1, day / Math.max(1, 0.4 * cycle));
        parts.push(b.crop_name + (st ? ' · ' + st.name : '') + ' (' + b.batch_no + ', day ' + day + ')');
        return { temp_min: pick('temp_min'), temp_max: pick('temp_max'), hum_min: pick('hum_min'), hum_max: pick('hum_max'), soil_min: num(b.soil_moisture_min), soil_max: num(b.soil_moisture_max), wf: wf };
      });
      const lo = function (f) { const v = ranges.map(function (x) { return x[f]; }).filter(function (x) { return x !== null; }); return v.length ? Math.max.apply(null, v) : null; };
      const hi = function (f) { const v = ranges.map(function (x) { return x[f]; }).filter(function (x) { return x !== null; }); return v.length ? Math.min.apply(null, v) : null; };
      const avg = function (f) { const v = ranges.map(function (x) { return x[f]; }).filter(function (x) { return x !== null; }); return v.length ? v.reduce(function (a, x) { return a + x; }, 0) / v.length : null; };
      t.temp_min = lo('temp_min'); t.temp_max = hi('temp_max'); t.hum_min = lo('hum_min'); t.hum_max = hi('hum_max');
      if (t.temp_min !== null && t.temp_max !== null && t.temp_min >= t.temp_max) { t.conflict = true; t.temp_min = avg('temp_min'); t.temp_max = avg('temp_max'); }
      if (t.hum_min !== null && t.hum_max !== null && t.hum_min >= t.hum_max) { t.conflict = true; t.hum_min = avg('hum_min'); t.hum_max = avg('hum_max'); }
      t.soil_min = lo('soil_min'); t.soil_max = hi('soil_max');
      if (t.soil_min !== null && t.soil_max !== null && t.soil_min >= t.soil_max) { t.conflict = true; t.soil_min = avg('soil_min'); t.soil_max = avg('soil_max'); }
      t.water_factor = s['irrigation.stage_scaling'] === 'false' ? 1 : Math.max.apply(null, ranges.map(function (x) { return x.wf; }));
      t.source = 'crop';
    }
    // Fields no growing crop defines come from the greenhouse's climate profile
    let fromProfile = false;
    FIELDS.forEach(function (f) { if (t[f] === null && num(g[f]) !== null) { t[f] = num(g[f]); fromProfile = true; } });
    if (t.source === 'none' && fromProfile) t.source = 'profile';
    if (t.soil_min === null) t.soil_min = Number(s['irrigation.moisture_min']);
    if (t.soil_max === null) t.soil_max = Number(s['irrigation.moisture_max']);
    // Corrections (pest & disease actions)
    adj.filter(function (a) { return a.greenhouse_id === g.id; }).forEach(function (a) {
      if (t[a.field] === null || t[a.field] === undefined) return;
      const d = Math.max(-15, Math.min(15, Number(a.delta)));
      t[a.field] += d; t.adjustments.push({ field: a.field, delta: d, reason: a.reason });
    });
    t.temp_min = r1(clamp(t.temp_min, 2, 40)); t.temp_max = r1(clamp(t.temp_max, 5, 45));
    t.hum_min = r1(clamp(t.hum_min, 20, 95)); t.hum_max = r1(clamp(t.hum_max, 40, 98));
    if (t.hum_min !== null && t.hum_max !== null && t.hum_max < t.hum_min + 5) t.hum_max = Math.min(98, t.hum_min + 5);
    if (t.temp_min !== null && t.temp_max !== null && t.temp_max < t.temp_min + 1) t.temp_max = t.temp_min + 1;
    t.water_factor = t.water_factor === null ? null : Math.round(t.water_factor * 100) / 100;
    t.detail = (t.source === 'crop' ? parts.join('; ') : t.source === 'profile' ? 'Nothing growing: climate profile ' + g.profile_code : 'Nothing growing, no climate profile') +
      (t.conflict ? ' — crop ranges do not overlap, using their average' : '') + (t.adjustments.length ? ' | ' + t.adjustments.map(function (a) { return a.reason; }).join('; ') : '');
    out[g.id] = t;
  }
  return out;
}

const fmt = function (t) {
  const a = [];
  if (t.temp_min !== null || t.temp_max !== null) a.push((t.temp_min === null ? '…' : t.temp_min) + '–' + (t.temp_max === null ? '…' : t.temp_max) + ' °C');
  if (t.hum_max !== null) a.push('RH ≤ ' + t.hum_max + ' %');
  return a.join(', ') || 'none';
};

/** Compute, store in climate_targets and log changes. Returns the map greenhouse_id -> target. */
async function refresh(logEvent) {
  const now = await compute();
  const prev = {}; (await db.query('SELECT * FROM climate_targets')).forEach(function (x) { prev[x.greenhouse_id] = x; });
  for (const id of Object.keys(now)) {
    const t = now[id]; const p = prev[id];
    const changed = !p || p.source !== t.source || ['temp_min', 'temp_max', 'hum_min', 'hum_max', 'soil_min', 'soil_max'].some(function (f) { return num(p[f]) !== t[f]; });
    await db.query('INSERT INTO climate_targets (greenhouse_id, temp_min, temp_max, hum_min, hum_max, soil_min, soil_max, water_factor, crops, source, detail, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,NOW()) ' +
      'ON DUPLICATE KEY UPDATE temp_min=VALUES(temp_min), temp_max=VALUES(temp_max), hum_min=VALUES(hum_min), hum_max=VALUES(hum_max), soil_min=VALUES(soil_min), soil_max=VALUES(soil_max), water_factor=VALUES(water_factor), crops=VALUES(crops), source=VALUES(source), detail=VALUES(detail)' + (changed ? ', updated_at=NOW()' : ''),
      [t.greenhouse_id, t.temp_min, t.temp_max, t.hum_min, t.hum_max, t.soil_min, t.soil_max, t.water_factor, t.crops, t.source, t.detail.slice(0, 500)]);
    if (changed && logEvent) await logEvent(t.greenhouse_id, null, 'climate', t.conflict ? 'warning' : 'info', t.code + ' control target ' + fmt(t) + ' — ' + t.detail.slice(0, 200), t.code + ' 控制目标 ' + fmt(t) + (t.conflict ? '（作物范围不重叠，取平均）' : ''));
  }
  return now;
}

/** Threshold a rule acts on: the tracked target field plus its offset, else its fixed threshold. */
function thresholdOf(rule, targets) {
  const t = targets && targets[rule.greenhouse_id];
  if (rule.track_target && t && t[rule.track_target] !== null && t[rule.track_target] !== undefined) return Number(t[rule.track_target]) + Number(rule.track_offset || 0);
  return Number(rule.threshold);
}

module.exports = { compute: compute, refresh: refresh, thresholdOf: thresholdOf, FIELDS: FIELDS };
