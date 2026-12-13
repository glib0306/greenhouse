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
const POWER_KW = { heater: 45, ventilation_fan: 1.5, circulation_fan: 0.8, cooling_pad: 3, grow_light: 20, dehumidifier: 4, co2_doser: 0.2, irrigation_pump: 5.5, fertigation_pump: 1.1, roof_vent: 0.3, shade_curtain: 0.3, side_window: 0.3 };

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
    this.s = { temperature: Math.max(o.temp + 15, 16), humidity: 70, co2: 450, light: 0, soil_moisture: 35, root_temperature: 18, tank_level: 72, nutrient_a_level: 65, nutrient_b_level: 68, water_flow: 0, irrigation_pressure: 0, power: 2, water_temperature: 14, snow_load: 0 };
    this.act = {}; // subtype -> number (0..1) aggregated across devices
    this.energyKwh = 0; this.heatingKwh = 0; this.waterL = 0; this.nutrientL = 0;
    this.leak = false;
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
    // Temperature
    const loss = (o.temp - s.temperature) / 5400;
    const solar = (lightIn / 1000) * 0.00045 * (1 - 0.5 * a('shade_curtain'));
    const heat = a('heater') * 0.012;
    const cool = a('cooling_pad') * 0.006 * Math.max(0, s.temperature - 12) / 15;
    const ventLoss = vent * (o.temp - s.temperature) / 900;
    s.temperature += dt * (loss + solar + heat - cool + ventLoss) + 0.01 * n * gauss();
    // Humidity
    const transp = 0.0025 * (0.3 + s.light / 30000) * (s.temperature > 5 ? 1 : 0.2);
    s.humidity += dt * (transp + a('cooling_pad') * 0.006 + (a('irrigation_pump') ? 0.002 : 0) - vent * (s.humidity - o.humidity) / 700 - a('dehumidifier') * 0.008) + 0.05 * n * gauss();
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
    // Energy
    let kw = 2;
    Object.keys(POWER_KW).forEach(function (k) { kw += (act[k] || 0) * POWER_KW[k]; });
    s.power = kw * (1 + 0.01 * n * gauss());
    this.energyKwh += kw * dt / 3600;
    this.heatingKwh += a('heater') * POWER_KW.heater * dt / 3600;
    s.snow_load = o.temp < 0 && this.outdoor.snow ? clamp(s.snow_load + dt * 0.00001, 0, 3) : Math.max(0, s.snow_load - dt * 0.00005);
    s.outdoor_temperature = o.temp;
    // A model state that is no longer a number would stay broken for good: put it back to a safe value.
    const self = this;
    Object.keys(s).forEach(function (k) { if (!isFinite(s[k])) s[k] = self.safeValue(k, o); });
  }
  safeValue(k, o) {
    const d = { temperature: Math.max(o.temp + 15, 16), humidity: 70, co2: 450, light: 0, soil_moisture: 35, root_temperature: 18, tank_level: 72, nutrient_a_level: 65, nutrient_b_level: 68, water_flow: 0, irrigation_pressure: 0, power: 2, water_temperature: 14, snow_load: 0, outdoor_temperature: o.temp };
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
  weather_station: [['outdoor_temperature', '°C']]
};
/** Plausible physical ranges; values outside are flagged quality='bad'. */
const VALID_RANGE = {
  temperature: [-40, 70], humidity: [0, 100], co2: [0, 10000], light: [0, 200000], soil_moisture: [0, 100], root_temperature: [-20, 60],
  tank_level: [0, 100], nutrient_a_level: [0, 100], nutrient_b_level: [0, 100], water_flow: [0, 1000], irrigation_pressure: [0, 16],
  power: [0, 5000], water_temperature: [-5, 60], snow_load: [0, 20], outdoor_temperature: [-50, 60]
};

module.exports = { DEFAULT_OUTDOOR: DEFAULT_OUTDOOR, OUTDOOR_RANGES: OUTDOOR_RANGES, normalizeOutdoor: normalizeOutdoor, GreenhouseSim: GreenhouseSim, SENSOR_METRICS: SENSOR_METRICS, VALID_RANGE: VALID_RANGE, POWER_KW: POWER_KW };
