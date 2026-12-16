'use strict';
/**
 * Climate target of each greenhouse, from the crops actually growing in it.
 *
 * For every growing batch the target is its growth stage's range for today (same stage rule as climate compliance in
 * lib/chain.js), else the crop's range. Several batches in one greenhouse: the overlap of their ranges; if they do not
 * overlap, the average and a warning. Nothing growing: the greenhouse's climate profile. Active corrections from
 * climate_adjustments (e.g. lower humidity while grey-mould risk is high) are added (pest corrections on one field do not stack: the strongest counts), then the result is clamped.
 *
 * Light and CO2: the stage's daily light integral (DLI, mol/m2/d), photoperiod and CO2 band, else the crop's; several
 * batches: the highest DLI, the shortest photoperiod (short-day crops must not be lit longer), the overlap of the CO2
 * bands. Nothing growing: CO2 from the profile, DLI from the profile's minimum light over the default photoperiod.
 * light_max (shading) is the lowest crop light maximum. lights_start is the hour the lighting window opens.
 *
 * Automation rules with track_target follow this target (threshold = target field + track_offset), so the control
 * holds the same range the batch is graded against. Irrigation uses the substrate moisture band and water factor.
 * Stored in climate_targets; a change is logged as an event.
 */
const db = require('../db');
const siteClock = require('../lib/siteClock');

const DAY = 86400000;
const ymd = function (v) { return v ? (v instanceof Date ? db.formatDate(v) : String(v)).slice(0, 10) : null; };
const days = function (a, b) { return Math.round((new Date(b + 'T00:00:00').getTime() - new Date(a + 'T00:00:00').getTime()) / DAY); };
const num = function (v) { return v === null || v === undefined || v === '' ? null : Number(v); };
const r1 = function (x) { return x === null ? null : Math.round(x * 10) / 10; };
const clamp = function (x, lo, hi) { return x === null ? null : Math.max(lo, Math.min(hi, x)); };
const FIELDS = ['temp_min', 'temp_max', 'hum_min', 'hum_max'];
/** Fields stored in climate_targets (and compared to log a change). */
const STORED = ['temp_min', 'temp_max', 'hum_min', 'hum_max', 'soil_min', 'soil_max', 'dli_target', 'photoperiod_h', 'co2_min', 'co2_max', 'light_max', 'lights_start'];
/** Allowed range of each field after corrections. */
const LIMITS = { dli_target: [0, 60], photoperiod_h: [0, 24], co2_min: [300, 1500], co2_max: [400, 2000], light_max: [5000, 150000], lights_start: [0, 23.99] };

async function settingsOf() {
  const o = { 'irrigation.moisture_min': 35, 'irrigation.moisture_max': 50, 'irrigation.stage_scaling': 'true', 'control.lux_to_ppfd': 0.0185, 'control.lights_start': 6, 'control.photoperiod_h': 16 };
  (await db.query("SELECT skey, svalue FROM settings WHERE skey LIKE 'irrigation.%' OR skey IN ('control.lux_to_ppfd','control.lights_start','control.photoperiod_h')")).forEach(function (x) { o[x.skey] = isFinite(Number(x.svalue)) && x.svalue !== '' ? Number(x.svalue) : x.svalue; });
  return o;
}

/**
 * Day/night strategy (climate_strategies): how far into the night the clock hour h is, 0 = day, 1 = night, with a linear
 * ramp of ramp_min after night_start (cooling down) and after day_start (warming up). Hours wrap round midnight.
 */
function nightWeight(h, s) {
  const dS = Number(s.day_start_h), nS = Number(s.night_start_h), r = Math.max(0, Number(s.ramp_min) || 0) / 60;
  const since = function (x) { return ((h - x) % 24 + 24) % 24; };
  const night = since(nS) < since(dS); // the night started more recently than the day
  if (night) return r ? Math.min(1, since(nS) / r) : 1;
  return r ? Math.max(0, 1 - since(dS) / r) : 0;
}

/** Compute the targets of every greenhouse (no side effects). opts.at: Date to evaluate the day/night strategy at. */
async function compute(opts) {
  const at = opts && opts.at ? opts.at : new Date();
  const strat = {}; (await db.query('SELECT * FROM climate_strategies WHERE enabled=1').catch(function () { return []; })).forEach(function (x) { strat[x.greenhouse_id] = x; });
  const today = db.today(); const s = await settingsOf();
  const ghs = await db.query('SELECT g.id, g.code, cp.code AS profile_code, cp.temp_min, cp.temp_max, cp.hum_min, cp.hum_max, cp.co2_min, cp.co2_max, cp.light_min, cp.light_max FROM greenhouses g LEFT JOIN climate_profiles cp ON cp.id=g.climate_profile_id ORDER BY g.code');
  const batches = await db.query("SELECT b.id, b.batch_no, b.greenhouse_id, b.start_date, b.harvest_date, c.id AS crop_id, c.code AS crop_code, c.name_en AS crop_name, c.temp_min, c.temp_max, c.hum_min, c.hum_max, " +
    "c.soil_moisture_min, c.soil_moisture_max, c.cycle_days_min, c.cycle_days_max, c.light_max, c.dli_target, c.photoperiod_h, c.co2_min, c.co2_max FROM batches b JOIN crops c ON c.id=b.crop_id WHERE b.status IN ('in_progress','on_hold') AND b.start_date <= ?", [today]);
  const stages = batches.length ? await db.query('SELECT crop_id, name, day_start, day_end, temp_min, temp_max, hum_min, hum_max, dli_target, photoperiod_h, co2_min, co2_max FROM growth_stages WHERE crop_id IN (?) ORDER BY crop_id, seq', [Array.from(new Set(batches.map(function (b) { return b.crop_id; })))]) : [];
  const adj = await db.query("SELECT greenhouse_id, field, SUM(CASE WHEN source_code LIKE 'pest:%' THEN 0 ELSE delta END) + COALESCE(MIN(CASE WHEN source_code LIKE 'pest:%' AND delta < 0 THEN delta END), 0) + COALESCE(MAX(CASE WHEN source_code LIKE 'pest:%' AND delta > 0 THEN delta END), 0) AS delta, GROUP_CONCAT(reason SEPARATOR '; ') AS reason FROM climate_adjustments WHERE expires_at > NOW() GROUP BY greenhouse_id, field");
  const out = {};
  for (const g of ghs) {
    const mine = batches.filter(function (b) { return b.greenhouse_id === g.id; });
    const t = { greenhouse_id: g.id, code: g.code, temp_min: null, temp_max: null, hum_min: null, hum_max: null, soil_min: null, soil_max: null, water_factor: null, dli_target: null, photoperiod_h: null, co2_min: null, co2_max: null, light_max: null, lights_start: null, crops: mine.length, source: 'none', detail: '', conflict: false, adjustments: [] };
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
        return { temp_min: pick('temp_min'), temp_max: pick('temp_max'), hum_min: pick('hum_min'), hum_max: pick('hum_max'), soil_min: num(b.soil_moisture_min), soil_max: num(b.soil_moisture_max), wf: wf,
          dli: pick('dli_target'), pp: pick('photoperiod_h'), co2_min: pick('co2_min'), co2_max: pick('co2_max'), light_max: num(b.light_max) };
      });
      const lo = function (f) { const v = ranges.map(function (x) { return x[f]; }).filter(function (x) { return x !== null; }); return v.length ? Math.max.apply(null, v) : null; };
      const hi = function (f) { const v = ranges.map(function (x) { return x[f]; }).filter(function (x) { return x !== null; }); return v.length ? Math.min.apply(null, v) : null; };
      const avg = function (f) { const v = ranges.map(function (x) { return x[f]; }).filter(function (x) { return x !== null; }); return v.length ? v.reduce(function (a, x) { return a + x; }, 0) / v.length : null; };
      t.temp_min = lo('temp_min'); t.temp_max = hi('temp_max'); t.hum_min = lo('hum_min'); t.hum_max = hi('hum_max');
      if (t.temp_min !== null && t.temp_max !== null && t.temp_min >= t.temp_max) { t.conflict = true; t.temp_min = avg('temp_min'); t.temp_max = avg('temp_max'); }
      if (t.hum_min !== null && t.hum_max !== null && t.hum_min >= t.hum_max) { t.conflict = true; t.hum_min = avg('hum_min'); t.hum_max = avg('hum_max'); }
      t.soil_min = lo('soil_min'); t.soil_max = hi('soil_max');
      if (t.soil_min !== null && t.soil_max !== null && t.soil_min >= t.soil_max) { t.conflict = true; t.soil_min = avg('soil_min'); t.soil_max = avg('soil_max'); }
      t.dli_target = hi('dli') === null ? null : Math.max.apply(null, ranges.map(function (x) { return x.dli; }).filter(function (x) { return x !== null; }));
      t.photoperiod_h = hi('pp'); t.light_max = hi('light_max');
      t.co2_min = lo('co2_min'); t.co2_max = hi('co2_max');
      if (t.co2_min !== null && t.co2_max !== null && t.co2_min >= t.co2_max) { t.conflict = true; t.co2_min = avg('co2_min'); t.co2_max = avg('co2_max'); }
      t.water_factor = s['irrigation.stage_scaling'] === 'false' ? 1 : Math.max.apply(null, ranges.map(function (x) { return x.wf; }));
      t.source = 'crop';
    }
    // Fields no growing crop defines come from the greenhouse's climate profile
    let fromProfile = false;
    FIELDS.forEach(function (f) { if (t[f] === null && num(g[f]) !== null) { t[f] = num(g[f]); fromProfile = true; } });
    if (t.co2_min === null && num(g.co2_min) !== null) t.co2_min = num(g.co2_min);
    if (t.co2_max === null && num(g.co2_max) !== null) t.co2_max = num(g.co2_max);
    if (t.light_max === null && num(g.light_max) !== null) t.light_max = num(g.light_max);
    if (t.photoperiod_h === null) t.photoperiod_h = Number(s['control.photoperiod_h']) || 16;
    // No crop DLI: the profile's minimum light held over the photoperiod
    if (t.dli_target === null && num(g.light_min) !== null) t.dli_target = num(g.light_min) * Number(s['control.lux_to_ppfd']) * t.photoperiod_h * 3600 / 1e6;
    t.lights_start = isFinite(Number(s['control.lights_start'])) ? Number(s['control.lights_start']) : 6;
    if (t.source === 'none' && fromProfile) t.source = 'profile';
    if (t.soil_min === null) t.soil_min = Number(s['irrigation.moisture_min']);
    if (t.soil_max === null) t.soil_max = Number(s['irrigation.moisture_max']);
    // Corrections (pest & disease actions)
    adj.filter(function (a) { return a.greenhouse_id === g.id; }).forEach(function (a) {
      if (t[a.field] === null || t[a.field] === undefined) return;
      const lim = a.field === 'co2_min' || a.field === 'co2_max' ? 600 : a.field === 'light_max' ? 50000 : 15;
      const d = Math.max(-lim, Math.min(lim, Number(a.delta)));
      t[a.field] += d; t.adjustments.push({ field: a.field, delta: d, reason: a.reason });
    });
    // Day/night strategy on top of the crop target; base_key is the target before it, so a day/night switch is not logged as a target change
    t.base_key = [t.temp_min, t.temp_max, t.hum_min, t.hum_max, t.co2_min, t.co2_max].map(function (x) { return x === null ? '' : Math.round(x * 10) / 10; }).join('|');
    t.period = null; t.night_weight = null;
    const cs = strat[g.id];
    if (cs) {
      const sat = opts && opts.at ? at : siteClock.at(g.id, at); const w = nightWeight(sat.getHours() + sat.getMinutes() / 60, cs); t.night_weight = Math.round(w * 100) / 100;
      t.period = w >= 0.995 ? 'night' : w <= 0.005 ? 'day' : 'transition';
      const off = Number(cs.day_temp_offset) * (1 - w) + Number(cs.night_temp_offset) * w;
      if (t.temp_min !== null) t.temp_min += off; if (t.temp_max !== null) t.temp_max += off;
      if (t.hum_max !== null) t.hum_max += Number(cs.night_hum_offset) * w;
      if (Number(cs.co2_day_only) && w >= 0.5 && t.co2_min !== null) t.co2_min = 400; // no CO2 enrichment at night
      t.strategy = { period: t.period, weight: t.night_weight, temp_offset: Math.round(off * 10) / 10 };
    }
    t.temp_min = r1(clamp(t.temp_min, 2, 40)); t.temp_max = r1(clamp(t.temp_max, 5, 45));
    t.hum_min = r1(clamp(t.hum_min, 20, 95)); t.hum_max = r1(clamp(t.hum_max, 40, 98));
    if (t.hum_min !== null && t.hum_max !== null && t.hum_max < t.hum_min + 5) t.hum_max = Math.min(98, t.hum_min + 5);
    if (t.temp_min !== null && t.temp_max !== null && t.temp_max < t.temp_min + 1) t.temp_max = t.temp_min + 1;
    t.water_factor = t.water_factor === null ? null : Math.round(t.water_factor * 100) / 100;
    if (t.lights_start !== null) t.lights_start = ((t.lights_start % 24) + 24) % 24; // a shifted window wraps round midnight
    Object.keys(LIMITS).forEach(function (f) { if (t[f] !== null) t[f] = Math.round(clamp(t[f], LIMITS[f][0], LIMITS[f][1]) * 100) / 100; });
    if (t.co2_min !== null && t.co2_max !== null && t.co2_max < t.co2_min + 50) t.co2_max = t.co2_min + 50;
    ['co2_min', 'co2_max', 'light_max'].forEach(function (f) { if (t[f] !== null) t[f] = Math.round(t[f]); });
    t.detail = (t.source === 'crop' ? parts.join('; ') : t.source === 'profile' ? 'Nothing growing: climate profile ' + g.profile_code : 'Nothing growing, no climate profile') +
      (t.conflict ? ' — crop ranges do not overlap, using their average' : '') + (t.adjustments.length ? ' | ' + t.adjustments.map(function (a) { return a.reason; }).join('; ') : '') +
      (t.strategy && t.strategy.period !== 'day' ? ' | ' + t.strategy.period + ' strategy ' + (t.strategy.temp_offset > 0 ? '+' : '') + t.strategy.temp_offset + ' °C' : '');
    out[g.id] = t;
  }
  return out;
}

const fmt = function (t) {
  const a = [];
  if (t.temp_min !== null || t.temp_max !== null) a.push((t.temp_min === null ? '…' : t.temp_min) + '–' + (t.temp_max === null ? '…' : t.temp_max) + ' °C');
  if (t.hum_max !== null) a.push('RH ≤ ' + t.hum_max + ' %');
  if (t.dli_target !== null) a.push('DLI ' + t.dli_target + ' mol/m²/d' + (t.photoperiod_h !== null ? ' in ' + t.photoperiod_h + ' h' : ''));
  if (t.co2_min !== null) a.push('CO₂ ≥ ' + t.co2_min + ' ppm');
  return a.join(', ') || 'none';
};

/** Compute, store in climate_targets and log changes. Returns the map greenhouse_id -> target. */
async function refresh(logEvent) {
  await siteClock.load(db);
  const now = await compute();
  const prev = {}; (await db.query('SELECT * FROM climate_targets')).forEach(function (x) { prev[x.greenhouse_id] = x; });
  for (const id of Object.keys(now)) {
    const t = now[id]; const p = prev[id];
    const changed = !p || p.source !== t.source || STORED.some(function (f) { return num(p[f]) !== t[f]; });
    const logIt = changed && (!p || p.source !== t.source || (p.base_key || '') !== t.base_key || STORED.some(function (f) { return ['temp_min', 'temp_max', 'hum_max', 'co2_min'].indexOf(f) < 0 && num(p[f]) !== t[f]; }));
    const cols = STORED.concat(['water_factor', 'crops', 'source', 'detail', 'period', 'base_key']);
    await db.query('INSERT INTO climate_targets (greenhouse_id, ' + cols.join(', ') + ', updated_at) VALUES (?,' + cols.map(function () { return '?'; }).join(',') + ',NOW()) ' +
      'ON DUPLICATE KEY UPDATE ' + cols.map(function (c) { return c + '=VALUES(' + c + ')'; }).join(', ') + (changed ? ', updated_at=NOW()' : ''),
      [t.greenhouse_id].concat(STORED.map(function (f) { return t[f]; }), [t.water_factor, t.crops, t.source, t.detail.slice(0, 500), t.period, t.base_key]));
    if (logIt && logEvent) await logEvent(t.greenhouse_id, null, 'climate', t.conflict ? 'warning' : 'info', t.code + ' control target ' + fmt(t) + ' — ' + t.detail.slice(0, 200), t.code + ' 控制目标 ' + fmt(t) + (t.conflict ? '（作物范围不重叠，取平均）' : ''));
  }
  return now;
}

/** Threshold a rule acts on: the tracked target field plus its offset, else its fixed threshold. */
function thresholdOf(rule, targets) { return require('./control').thresholdFor(rule, targets && targets[rule.greenhouse_id]); }

module.exports = { nightWeight: nightWeight, compute: compute, refresh: refresh, thresholdOf: thresholdOf, FIELDS: FIELDS, STORED: STORED };
