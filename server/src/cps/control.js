'use strict';
/**
 * Rule evaluation shared by the live engine (engine.js runAutomation) and the offline greenhouse model
 * (scenario.js: scenario analysis and the energy optimiser), so both decide in exactly the same way.
 *
 * Rules are grouped per actuator type: any active rule wins; the actuator is released only when every rule
 * driving it is outside its hysteresis band. A rule's threshold is fixed or follows a field of the greenhouse's
 * climate target (targets.js) plus an offset.
 *
 * Besides the sensor metrics a rule can use two derived metrics, computed here from the climate target:
 *   dli_lag   mol/m2 the crop's daily light integral is behind its schedule. Inside the photoperiod the schedule
 *             grows linearly from 0 to the stage's DLI target; outside it the value is -1, so grow lights are
 *             released at night (short-day crops such as chrysanthemum are not lit past their photoperiod).
 *   par       photosynthetically active photon flux (umol/m2/s) from the light sensor (lux x conversion factor).
 * CO2 dosing is inhibited while the vents are open (the gas would leave the house) and in low light (no uptake).
 */

const VENTS = ['ventilation_fan', 'roof_vent', 'side_window'];
const REVERSE = { on: 'off', off: 'on', open: 'close', close: 'open' };
/** Climate-target fields a rule may follow, and the metric each one belongs to. */
const TRACKABLE = { temp_min: 'temperature', temp_max: 'temperature', hum_min: 'humidity', hum_max: 'humidity', co2_min: 'co2', co2_max: 'co2', light_max: 'light' };
/** Metrics a rule may use (sensor metrics + derived). */
const RULE_METRICS = ['temperature', 'humidity', 'co2', 'light', 'soil_moisture', 'dli_lag', 'par', 'solar_radiation', 'outdoor_radiation', 'wind_speed', 'rain', 'leaf_wetness', 'leaf_temperature', 'air_speed', 'air_pressure', 'pressure_diff',
  // derived by the engine from measured values (lib/formulas.js): air VPD, leaf VPD (with a leaf sensor), dew point, and the
  // margin between the coldest measured surface (leaf, else air) and the dew point (<= 0: condensation)
  'vpd', 'leaf_vpd', 'dew_point', 'dew_margin'];

const DEFAULTS = { lux_to_ppfd: 0.0185, lights_start: 6, co2_min_lux: 5000, vent_inhibit: 0.25, photoperiod_h: 16,
  // alarm debounce (s): a rule condition must hold alarm_on_delay_s before the alarm is raised and its clear condition
  // alarm_off_delay_s before it clears; EC temperature compensation for sensors that report uncompensated EC
  alarm_on_delay_s: 0, alarm_off_delay_s: 0, ec_temp_comp: 0, ec_alpha: 0.02 };

/** Threshold of a rule for one greenhouse target t: the tracked field plus its offset, else the fixed threshold. */
function thresholdFor(rule, t) {
  if (rule.track_target && t && t[rule.track_target] !== null && t[rule.track_target] !== undefined) return Number(t[rule.track_target]) + Number(rule.track_offset || 0);
  return Number(rule.threshold);
}

/**
 * Light schedule of a greenhouse. t: climate target (dli_target, photoperiod_h, lights_start); dli: mol/m2 received
 * today; now: Date. Returns null when the target has no DLI.
 */
function lightPlan(t, dli, now, o) {
  o = o || DEFAULTS;
  if (!t || t.dli_target === null || t.dli_target === undefined || !(Number(t.dli_target) > 0)) return null;
  const target = Number(t.dli_target);
  const pp = Math.max(1, Math.min(24, Number(t.photoperiod_h) || o.photoperiod_h || 16));
  const start = ((Number(t.lights_start !== undefined && t.lights_start !== null ? t.lights_start : o.lights_start) % 24) + 24) % 24;
  const h = now.getHours() + now.getMinutes() / 60 + now.getSeconds() / 3600;
  let el = h - start; if (el < 0) el += 24;
  const inWindow = el < pp;
  const expected = inWindow ? target * el / pp : target;
  return { target: target, photoperiod_h: pp, lights_start: start, in_window: inWindow, expected: Math.round(expected * 100) / 100, achieved: Math.round(dli * 100) / 100, lag: inWindow ? Math.round((expected - dli) * 1000) / 1000 : -1 };
}

/** Sensor env + the derived metrics (dli_lag, par). env: {metric: {value}}. Returns a new object. */
function withDerived(env, t, dli, now, o) {
  o = o || DEFAULTS;
  const out = Object.assign({}, env);
  // a quantum (PAR) sensor wins over the lux conversion
  const measuredPar = env.par && !env.par.derived;
  if (!measuredPar && env.light) out.par = { value: Math.round(env.light.value * o.lux_to_ppfd), unit: 'umol/m2/s', derived: true };
  const lp = lightPlan(t, dli || 0, now, o);
  // A light sensor but no DLI target: no lighting requirement, the grow lights are released.
  if (env.light || measuredPar) out.dli_lag = lp ? { value: lp.lag, unit: 'mol/m2', derived: true, plan: lp } : { value: -1, unit: 'mol/m2', derived: true, plan: null };
  return out;
}

/**
 * Decide the actuators of one greenhouse. rules: its enabled automation rules (priority order); env: metrics incl.
 * derived; t: its climate target; levels: current actuator levels 0..1 by type. Returns
 * {subtype: {active: rule|null, allReleased, rule, inhibit}} — act when active or allReleased, hold otherwise.
 */
function decide(rules, env, t, levels, o) {
  o = o || DEFAULTS; levels = levels || {};
  const groups = {};
  for (const r of rules) {
    const g = groups[r.target_subtype] = groups[r.target_subtype] || { active: null, allReleased: true, rule: r, inhibit: null };
    const m = env[r.metric];
    if (!m) { g.allReleased = false; continue; } // no valid measurement -> keep the current state
    const th = thresholdFor(r, t);
    const hy = Number(r.hysteresis) || 0;
    const active = r.operator === '>' ? m.value > th : m.value < th;
    const released = r.operator === '>' ? m.value < th - hy : m.value > th + hy;
    if (active && !g.active) g.active = r;
    if (!released) g.allReleased = false;
  }
  const co2 = groups.co2_doser;
  if (co2 && co2.active) {
    const vent = Math.max.apply(null, VENTS.map(function (k) { return levels[k] || 0; }));
    const lux = env.light ? env.light.value : null;
    if (vent > o.vent_inhibit) co2.inhibit = 'vents open (' + Math.round(vent * 100) + ' %)';
    else if (lux !== null && lux < o.co2_min_lux) co2.inhibit = 'low light (' + Math.round(lux) + ' lx < ' + o.co2_min_lux + ')';
    if (co2.inhibit) { co2.active = null; co2.allReleased = true; }
  }
  return groups;
}

/** The command a decided group sends: {active, cmd, value, state (device state string), level 0..1}. */
function commandOf(g) {
  const r = g.active || g.rule; const active = !!g.active;
  const cmd = active ? r.command : (r.command === 'set' ? 'set' : REVERSE[r.command]);
  const val = r.command === 'set' ? (active ? r.command_value : '0') : null;
  const state = cmd === 'set' ? String(Number(val)) : (cmd === 'open' ? 'open' : cmd === 'close' ? 'closed' : cmd);
  const level = cmd === 'set' ? Math.max(0, Math.min(1, Number(val) / 100)) : (cmd === 'on' || cmd === 'open' ? 1 : 0);
  return { active: active, rule: r, cmd: cmd, value: val, state: state, level: level };
}

/** Load the control options from the settings rows (control.*). */
function optionsFrom(rows) {
  const o = Object.assign({}, DEFAULTS);
  const map = { 'control.lux_to_ppfd': 'lux_to_ppfd', 'control.lights_start': 'lights_start', 'control.co2_min_lux': 'co2_min_lux', 'control.co2_vent_inhibit': 'vent_inhibit', 'control.photoperiod_h': 'photoperiod_h',
    'control.alarm_on_delay_s': 'alarm_on_delay_s', 'control.alarm_off_delay_s': 'alarm_off_delay_s', 'control.ec_temp_comp': 'ec_temp_comp', 'control.ec_alpha': 'ec_alpha' };
  (rows || []).forEach(function (x) { const k = map[x.skey]; const v = x.svalue === 'true' ? 1 : x.svalue === 'false' ? 0 : Number(x.svalue); if (k && x.svalue !== '' && x.svalue !== null && isFinite(v)) o[k] = v; });
  if (!(o.lux_to_ppfd > 0 && o.lux_to_ppfd < 0.1)) o.lux_to_ppfd = DEFAULTS.lux_to_ppfd;
  return o;
}

module.exports = { VENTS: VENTS, REVERSE: REVERSE, TRACKABLE: TRACKABLE, RULE_METRICS: RULE_METRICS, DEFAULTS: DEFAULTS, thresholdFor: thresholdFor, lightPlan: lightPlan, withDerived: withDerived, decide: decide, commandOf: commandOf, optionsFrom: optionsFrom };
