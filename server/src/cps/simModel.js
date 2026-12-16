'use strict';
/**
 * Lumped-parameter greenhouse physics simulator used when no physical hardware is connected.
 * Every value it produces is tagged source='simulated' end-to-end. Outdoor climate parameters
 * come from settings (seeded with a cold-temperate monsoon profile) - nothing is hardcoded per site.
 */
function gauss() { let u = 0, v = 0; while (!u) u = Math.random(); while (!v) v = Math.random(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); }
function clamp(x, a, b) { return Math.max(a, Math.min(b, x)); }
function dayOfYear(d) { return Math.floor((d - new Date(d.getFullYear(), 0, 0)) / 86400000); }

/** Power draw (kW) of actuators when on - used for simulated energy metering. */
/** Actuator subtype -> end use for energy metering (energy_use_hourly); the 2 kW controller load is 'base'. */
const END_USE = { heater: 'heating', cooling_pad: 'cooling', ventilation_fan: 'cooling', grow_light: 'lighting', irrigation_pump: 'pumping', fertigation_pump: 'pumping', dosing_pump_a: 'pumping', dosing_pump_b: 'pumping', acid_pump: 'pumping', circulation_fan: 'air', dehumidifier: 'air', mist_system: 'cooling', co2_doser: 'air', roof_vent: 'air', shade_curtain: 'air', side_window: 'air' };
const POWER_KW = { heater: 45, ventilation_fan: 1.5, circulation_fan: 0.8, cooling_pad: 3, grow_light: 20, dehumidifier: 4, mist_system: 1.5, co2_doser: 0.2, irrigation_pump: 5.5, fertigation_pump: 1.1, dosing_pump_a: 0.1, dosing_pump_b: 0.1, acid_pump: 0.1, roof_vent: 0.3, shade_curtain: 0.3, side_window: 0.3 };

/*
 * Fertigation (EC/pH) physics - see also analytics/fertigation.py, which trains the root-zone response model on the
 * same equations (synthetic). Dosing pumps inject stock A, B and acid into the irrigation water in proportion to their
 * level (0..1 of the maximum rate). Supply EC = raw water EC + EC_PER_GPL x grams of fertilizer salt per litre;
 * supply pH from the carbonate buffer of the raw water (alkalinity, meq/L) neutralised by acid and by the
 * fertilizer's own acidity. The supply sensors sit after the mixer (first-order lag); the drain sensors read the run's
 * drain tray (volume-weighted) once it has drained, otherwise the slab pore water.
 */
const DOSING = { a_lph: 60, b_lph: 60, acid_lph: 5 };       // maximum rate of each dosing pump (L of stock per hour)
const EC_PER_GPL = 1.45;          // mS/cm per g/L of dissolved fertilizer salts (rule of thumb)
const FERT_ACID_PER_GPL = 0.4;    // meq/L of acidity per g/L of fertilizer (MKP, ammonium)
const ROOT = { SLAB_L: 12, FC: 0.45, ETA: 0.7, UPTAKE_C: 0.6, T_PER_MOL: 0.12, ALK_PER_L: 0.06, PH_BUF: 0.10, PH_EQ: 6.2, MIN_DRAIN: 0.02, SECTION_AREA_M2: 250, LUX_TO_MOL: 0.0185e-6 };
const DEFAULT_STOCK = { raw_ec: 0.35, raw_alk: 2.5, a_gpl: 75, b_gpl: 75, acid_meq_ml: 1.5 };
/** pH of water with alkalinity alk (meq/L) after adding acid (meq/L): carbonate buffer, then free strong acid. */
function carbonatePh(alk, acid) {
  const x = (alk - acid) / 0.02; const resid = x > 30 ? alk - acid : 0.02 * Math.log(1 + Math.exp(x)); // smooth max(alk-acid, 0)
  const co2 = 0.3 + Math.min(alk, Math.max(0, acid));
  const phC = 6.35 + Math.log10(Math.max(resid, 1e-4) / co2);
  const h = Math.max(acid - alk, 0) / 1000;
  return clamp(-Math.log10(Math.pow(10, -phC) + h), 2.5, 9.5);
}

/** Outdoor model: defaults, and the allowed range of each number. */
const DEFAULT_OUTDOOR = { mean: 8.5, amplitude: 16, coldest_doy: 15, diurnal: 5, humidity: 65, daylen_amp: 2.7, lux_winter: 35000, lux_summer: 85000, snow: true };
const OUTDOOR_RANGES = { mean: [-30, 40], amplitude: [0, 40], coldest_doy: [1, 366], diurnal: [0, 25], humidity: [5, 100], daylen_amp: [0, 12], lux_winter: [0, 150000], lux_summer: [0, 150000] };

/**
 * Check an outdoor model (object or JSON text). strict: throw on any problem (used when saving);
 * otherwise a bad or missing field falls back to its default (used when loading, so a damaged
 * setting can never stop the simulator or turn its readings into NaN).
 */
function normalizeOutdoor(input, strict) {
  let o = input;
  if (typeof o === 'string') { try { o = JSON.parse(o); } catch (e) { if (strict) throw new Error('Outdoor model must be valid JSON'); o = {}; } }
  if (!o || typeof o !== 'object' || Array.isArray(o)) { if (strict) throw new Error('Outdoor model must be a JSON object'); o = {}; }
  if (strict) Object.keys(o).forEach(function (k) { if (!(k in DEFAULT_OUTDOOR)) throw new Error('Outdoor model: unknown field "' + k + '"'); });
  const out = {};
  Object.keys(OUTDOOR_RANGES).forEach(function (k) {
    const r = OUTDOOR_RANGES[k]; const raw = o[k];
    const v = raw === undefined || raw === null || raw === '' ? NaN : Number(raw);
    if (isFinite(v) && v >= r[0] && v <= r[1]) out[k] = v;
    else if (strict) throw new Error('Outdoor model: ' + k + (raw === undefined ? ' is missing' : ' must be a number from ' + r[0] + ' to ' + r[1]));
    else out[k] = DEFAULT_OUTDOOR[k];
  });
  if (out.lux_summer < out.lux_winter) { if (strict) throw new Error('Outdoor model: lux_summer must not be below lux_winter'); out.lux_summer = out.lux_winter; }
  const snow = o.snow;
  if (snow === true || snow === false) out.snow = snow;
  else if (snow === 'true' || snow === 'false') out.snow = snow === 'true';
  else if (strict) throw new Error('Outdoor model: snow must be true or false');
  else out.snow = DEFAULT_OUTDOOR.snow;
  out.coldest_doy = Math.round(out.coldest_doy);
  return out;
}

class GreenhouseSim {
  constructor(gh, outdoor) {
    this.gh = gh; this.outdoor = normalizeOutdoor(outdoor || {}, false);
    const o = this.outside(new Date());
    this.s = { temperature: Math.max(o.temp + 15, 16), humidity: 70, co2: 450, light: 0, soil_moisture: 35, root_temperature: 18, tank_level: 72, nutrient_a_level: 65, nutrient_b_level: 68, water_flow: 0, irrigation_pressure: 0, power: 2, water_temperature: 14, snow_load: 0, supply_ec: 0.35, supply_ph: 7.0, drain_ec: 2.8, drain_ph: 6.3 };
    this.act = {}; // subtype -> number (0..1) aggregated across devices
    this.energyKwh = 0; this.heatingKwh = 0; this.waterL = 0; this.nutrientL = 0; this.useKwh = {};
    this.leak = false;
    this.stock = Object.assign({}, DEFAULT_STOCK); // stock-tank contents (the fertigation controller sets them from the active recipe)
    this.rz = { ec: 2.8, ph: 6.3, W: 4.2, irrigating: false, dSum: 0, dEc: 0, dPh: 0 }; // root zone (slab) of a representative drip section
    this.dosedL = { a: 0, b: 0, acid: 0 };   // stock volumes injected (L), read and reset by the controller
    this.noise = 1; // measurement / process noise; 0 = deterministic (scenario analysis and the energy optimiser)
  }
  outside(now) {
    const p = this.outdoor;
    const doy = dayOfYear(now);
    const h = now.getHours() + now.getMinutes() / 60;
    const seasonal = p.mean - p.amplitude * Math.cos(2 * Math.PI * (doy - p.coldest_doy) / 365);
    const temp = seasonal + p.diurnal * Math.sin(2 * Math.PI * (h - 8) / 24);
    const dayLen = 12 + p.daylen_amp * -Math.cos(2 * Math.PI * (doy - p.coldest_doy) / 365);
    const sunrise = 12 - dayLen / 2, sunset = 12 + dayLen / 2;
    const peak = p.lux_winter + (p.lux_summer - p.lux_winter) * (0.5 - 0.5 * Math.cos(2 * Math.PI * (doy - p.coldest_doy) / 365));
    const light = h > sunrise && h < sunset ? peak * Math.sin(Math.PI * (h - sunrise) / dayLen) : 0;
    return { temp: temp, humidity: p.humidity, light: Math.max(0, light), co2: 420 };
  }
  /** Advance the model by dt seconds. `act` maps subtype -> level 0..1. */
  step(dt, act, now) {
    this.act = act; const s = this.s; const o = this.outside(now); const n = this.noise;
    const a = function (k) { return act[k] || 0; };
    const vent = clamp(a('ventilation_fan') * 0.7 + a('roof_vent') * 0.5 + a('side_window') * 0.3, 0, 1.2);
    // Light
    const lightIn = o.light * 0.7 * (1 - 0.8 * a('shade_curtain')) + a('grow_light') * 15000;
    s.light = Math.max(0, lightIn * (1 + 0.01 * n * gauss()));
    s.solar_radiation = Math.round(s.light / 120); s.par = Math.round(s.light * 0.0185); // for simulated pyranometer / PAR sensors
    // Temperature
    const loss = (o.temp - s.temperature) / 5400;
    const solar = (lightIn / 1000) * 0.00045 * (1 - 0.5 * a('shade_curtain'));
    const heat = a('heater') * 0.012;
    // evaporative cooling: pad wall, and high-pressure misting / fogging (works best in dry air)
    const cool = a('cooling_pad') * 0.006 * Math.max(0, s.temperature - 12) / 15 + a('mist_system') * 0.004 * Math.max(0, s.temperature - 12) / 15 * Math.max(0, 100 - s.humidity) / 50;
    const ventLoss = vent * (o.temp - s.temperature) / 900;
    s.temperature += dt * (loss + solar + heat - cool + ventLoss) + 0.01 * n * gauss();
    // Humidity
    const transp = 0.0025 * (0.3 + s.light / 30000) * (s.temperature > 5 ? 1 : 0.2);
    s.humidity += dt * (transp + a('cooling_pad') * 0.006 + (a('irrigation_pump') ? 0.002 : 0) - vent * (s.humidity - o.humidity) / 700 - a('dehumidifier') * 0.008 + a('mist_system') * 0.01 * Math.max(0, 98 - s.humidity) / 40) + 0.05 * n * gauss();
    s.humidity = clamp(s.humidity, 15, 99.5);
    // CO2
    s.co2 += dt * (-(s.light / 40000) * 0.06 + 0.01 + a('co2_doser') * 0.6 - vent * (s.co2 - o.co2) / 600) + 0.8 * n * gauss();
    s.co2 = clamp(s.co2, 250, 3000);
    // Root zone / soil
    const irrigating = a('irrigation_pump') > 0 && a('valve') > 0 && s.tank_level > 2;
    s.soil_moisture += dt * (-0.0007 * (s.temperature / 20) + (irrigating ? 0.02 : 0)) + 0.02 * n * gauss();
    s.soil_moisture = clamp(s.soil_moisture, 5, 60);
    s.root_temperature += dt * (s.temperature - 3 - s.root_temperature) / 3600;
    s.water_temperature += dt * ((o.temp + s.temperature) / 2 - s.water_temperature) / 7200;
    // Water & fertigation
    const flow = irrigating ? 20 * (0.97 + 0.03 * (n ? Math.random() : 0.5)) : (this.leak ? 3 : 0);
    s.water_flow = flow;
    s.irrigation_pressure = irrigating ? 2.2 + 0.05 * n * gauss() : (a('irrigation_pump') ? 3.6 : 0);
    const tankLiters = 20000;
    s.tank_level -= dt * (flow / 60) / tankLiters * 100;
    if (s.tank_level < 40) s.tank_level += dt * (40 / 60) / tankLiters * 100; // float-valve refill
    s.tank_level = clamp(s.tank_level, 0, 100);
    this.waterL += dt * flow / 60;
    if (a('fertigation_pump') && irrigating) {
      const dose = dt * 0.03 / 60; // L/s per tank
      s.nutrient_a_level = clamp(s.nutrient_a_level - dose / 500 * 100, 0, 100);
      s.nutrient_b_level = clamp(s.nutrient_b_level - dose / 500 * 100, 0, 100);
      this.nutrientL += dose * 2;
    }
    this.stepFert(dt, a, irrigating, flow, n);
    // Energy
    let kw = 2; const use = this.useKwh || (this.useKwh = {});
    use.base = (use.base || 0) + 2 * dt / 3600;
    Object.keys(POWER_KW).forEach(function (k) { const p = (act[k] || 0) * POWER_KW[k]; kw += p; if (p) { const u = END_USE[k] || 'air'; use[u] = (use[u] || 0) + p * dt / 3600; } });
    s.power = kw * (1 + 0.01 * n * gauss());
    this.energyKwh += kw * dt / 3600;
    this.heatingKwh += a('heater') * POWER_KW.heater * dt / 3600;
    s.snow_load = o.temp < 0 && this.outdoor.snow ? clamp(s.snow_load + dt * 0.00001, 0, 3) : Math.max(0, s.snow_load - dt * 0.00005);
    s.outdoor_temperature = o.temp;
    // A model state that is no longer a number would stay broken for good: put it back to a safe value.
    const self = this;
    Object.keys(s).forEach(function (k) { if (!isFinite(s[k])) s[k] = self.safeValue(k, o); });
  }
  /** EC/pH of the supply line and the root zone (see the comment at DOSING). */
  stepFert(dt, a, irrigating, flow, n) {
    const s = this.s; const st = this.stock; const rz = this.rz;
    if (irrigating && flow > 0) {
      const wLph = flow * 60;
      const qa = a('dosing_pump_a') * DOSING.a_lph, qb = a('dosing_pump_b') * DOSING.b_lph, qacid = a('acid_pump') * DOSING.acid_lph;
      const gpl = (qa * st.a_gpl + qb * st.b_gpl) / wLph;
      const ecMix = st.raw_ec + EC_PER_GPL * gpl;
      const phMix = carbonatePh(st.raw_alk, qacid * 1000 * st.acid_meq_ml / wLph + FERT_ACID_PER_GPL * gpl);
      const k = Math.min(1, dt / 15);
      s.supply_ec += (ecMix - s.supply_ec) * k + 0.005 * n * gauss();
      s.supply_ph += (phMix - s.supply_ph) * k + 0.01 * n * gauss();
      this.dosedL.a += qa * dt / 3600; this.dosedL.b += qb * dt / 3600; this.dosedL.acid += qacid * dt / 3600;
      s.nutrient_a_level = clamp(s.nutrient_a_level - qa * dt / 3600 / 500 * 100, 0, 100);
      s.nutrient_b_level = clamp(s.nutrient_b_level - qb * dt / 3600 / 500 * 100, 0, 100);
      this.nutrientL += (qa + qb) * dt / 3600;
      if (!rz.irrigating) { rz.irrigating = true; rz.W = clamp(s.soil_moisture, 5, 60) / 100 * ROOT.SLAB_L; rz.dSum = 0; rz.dEc = 0; rz.dPh = 0; }
      this.rootAdd(flow / 60 * dt / ROOT.SECTION_AREA_M2, ecMix, phMix);
    } else {
      rz.irrigating = false;
      // Transpiration between runs concentrates the slab (ions taken up below the slab concentration) and raises pH
      rz.W = clamp(s.soil_moisture, 5, 60) / 100 * ROOT.SLAB_L;
      const dT = ROOT.T_PER_MOL * s.light * ROOT.LUX_TO_MOL * dt * Math.max(0.3, 1 + 0.03 * (s.temperature - 20));
      if (dT > 0) { rz.ec = rz.ec * (rz.W + (1 - ROOT.UPTAKE_C) * dT) / rz.W; rz.ph += ROOT.ALK_PER_L * dT + ROOT.PH_BUF * dT * (ROOT.PH_EQ - rz.ph); }
    }
    const drained = rz.dSum > ROOT.MIN_DRAIN;
    const tEc = drained ? rz.dEc / rz.dSum : rz.ec; const tPh = drained ? rz.dPh / rz.dSum : rz.ph;
    const kd = Math.min(1, dt / 30);
    s.drain_ec += (tEc - s.drain_ec) * kd + 0.005 * n * gauss();
    s.drain_ph += (tPh - s.drain_ph) * kd + 0.005 * n * gauss();
  }
  /** Add dv L/m2 of supply solution to the slab: mixing below field capacity, bypass + drainage above it. */
  rootAdd(dv, sec, sph) {
    const rz = this.rz; const wfc = ROOT.FC * ROOT.SLAB_L;
    const over = rz.W + dv - wfc;
    if (over <= 0) { rz.ec = (rz.ec * rz.W + sec * dv) / (rz.W + dv); rz.ph = (rz.ph * rz.W + sph * dv) / (rz.W + dv); rz.W += dv; return; }
    const b = Math.min(over, (1 - ROOT.ETA) * dv); const m = dv - b;
    rz.ec = (rz.ec * rz.W + sec * m) / (rz.W + m); rz.ph = (rz.ph * rz.W + sph * m) / (rz.W + m); rz.W += m;
    const d = Math.max(0, rz.W - wfc); rz.W -= d;
    rz.dSum += b + d; rz.dEc += sec * b + rz.ec * d; rz.dPh += sph * b + rz.ph * d;
  }
  safeValue(k, o) {
    const d = { temperature: Math.max(o.temp + 15, 16), humidity: 70, co2: 450, light: 0, soil_moisture: 35, root_temperature: 18, tank_level: 72, nutrient_a_level: 65, nutrient_b_level: 68, water_flow: 0, irrigation_pressure: 0, power: 2, water_temperature: 14, snow_load: 0, outdoor_temperature: o.temp, supply_ec: 0.35, supply_ph: 7.0, drain_ec: 2.8, drain_ph: 6.3 };
    return isFinite(d[k]) ? d[k] : 0;
  }
}

/** Which metrics a sensor subtype reports. */
const SENSOR_METRICS = {
  temp_humidity: [['temperature', '°C'], ['humidity', '%']],
  co2: [['co2', 'ppm']],
  light: [['light', 'lx']],
  soil_moisture: [['soil_moisture', '%']],
  root_temp: [['root_temperature', '°C']],
  water_level: [['tank_level', '%']],
  nutrient_level_a: [['nutrient_a_level', '%']],
  nutrient_level_b: [['nutrient_b_level', '%']],
  flow: [['water_flow', 'L/min']],
  pressure: [['irrigation_pressure', 'bar']],
  power_meter: [['power', 'kW']],
  water_temp: [['water_temperature', '°C']],
  snow_load: [['snow_load', 'kPa']],
  weather_station: [['outdoor_temperature', '°C']],
  // radiation: a pyranometer (W/m2, global radiation, ~1 W/m2 per 120 lx of daylight) and a quantum PAR sensor
  pyranometer: [['solar_radiation', 'W/m2']],
  par_sensor: [['par', 'umol/m2/s']],
  // Fertigation: supply (injection line) and drain EC / pH
  ec_supply: [['supply_ec', 'mS/cm']],
  ph_supply: [['supply_ph', 'pH']],
  ec_drain: [['drain_ec', 'mS/cm']],
  ph_drain: [['drain_ph', 'pH']]
};
/** Plausible physical ranges; values outside are flagged quality='bad'. */
const VALID_RANGE = {
  temperature: [-40, 70], humidity: [0, 100], co2: [0, 10000], light: [0, 200000], soil_moisture: [0, 100], root_temperature: [-20, 60],
  tank_level: [0, 100], nutrient_a_level: [0, 100], nutrient_b_level: [0, 100], water_flow: [0, 1000], irrigation_pressure: [0, 16],
  power: [0, 5000], water_temperature: [-5, 60], snow_load: [0, 20], outdoor_temperature: [-50, 60],
  solar_radiation: [0, 1500], outdoor_radiation: [0, 1500], par: [0, 3000], air_pressure: [800, 1100], pressure_diff: [-500, 500], air_speed: [0, 20],
  wind_speed: [0, 75], wind_direction: [0, 360], rain: [0, 300], leaf_wetness: [0, 100], leaf_temperature: [-20, 60], drain_flow: [0, 1000], drain_volume: [0, 1e9],
  energy_kwh: [0, 1e12], pv_power: [0, 100000], pv_energy_kwh: [0, 1e12],
  supply_ec: [0, 10], supply_ph: [2, 12], drain_ec: [0, 15], drain_ph: [2, 12]
};

module.exports = { END_USE: END_USE, DEFAULT_OUTDOOR: DEFAULT_OUTDOOR, OUTDOOR_RANGES: OUTDOOR_RANGES, normalizeOutdoor: normalizeOutdoor, GreenhouseSim: GreenhouseSim, SENSOR_METRICS: SENSOR_METRICS, VALID_RANGE: VALID_RANGE, POWER_KW: POWER_KW,
  DOSING: DOSING, EC_PER_GPL: EC_PER_GPL, FERT_ACID_PER_GPL: FERT_ACID_PER_GPL, ROOT: ROOT, DEFAULT_STOCK: DEFAULT_STOCK, carbonatePh: carbonatePh };
