'use strict';
/**
 * Site energy balance (SRS 3.14), one row per site and hour in energy_site_hourly:
 *   load      sum of the greenhouses' metered end-use energy in that hour (energy_use_hourly)
 *   pv        solar generation measured by the site's PV inverters (pv_measured, lib/meterAccounting.js) when there is
 *             an inverter feed for the hour; otherwise modelled from the site's active PV systems: clear-sky irradiance
 *             on the panel plane from the sun position (latitude, longitude, tilt, azimuth) x performance ratio x a
 *             cloud factor per day (source 'simulated'), like the rest of the demo plant.
 *   battery   charged from PV surplus and, if allowed, from the grid in the cheapest tariff band up to 90 % (only as far
 *             as the peak limit leaves headroom); discharged to shave the part of the peak above the site limit, and in the
 *             most expensive band to cover the load; never below its minimum state of charge.
 *   grid      import = load - pv - discharge + grid charge; export = PV surplus the battery cannot take
 *   cost      import x hourly tariff price - export x export price
 * Hours are closed once the hour is over (closeHours), so the battery state carries from one hour to the next.
 * peak_load_kw is the highest instantaneous site load seen in the hour (sampled each minute by the control engine);
 * peak_import_kw = peak load less the hour's average PV and battery output (an estimate for the demand charge).
 */
const scenario = require('../cps/scenario');

/** Actuator subtype -> end use. Everything not listed is 'air' (air handling, screens and vents); the controller base load is 'base'. */
const { END_USE } = require('../cps/simModel');
const END_USES = ['heating', 'cooling', 'lighting', 'pumping', 'air', 'base'];
const BASE_KW = 2;
const RAD = Math.PI / 180;

const pad = function (v) { return String(v).padStart(2, '0'); };
const fmtHour = function (d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':00:00'; };
const parseHour = function (s) { const x = String(s instanceof Date ? fmtHour(s) : s); return new Date(Number(x.slice(0, 4)), Number(x.slice(5, 7)) - 1, Number(x.slice(8, 10)), Number(x.slice(11, 13)) || 0); };
const dayOfYear = function (d) { return Math.floor((d - new Date(d.getFullYear(), 0, 0)) / 864e5); };
const r3 = function (x) { return Math.round(x * 1000) / 1000; };

/** Cloud factor 0.3..1.0 for a site and day: deterministic, so a day keeps its weather when hours are recomputed. */
function cloudFactor(siteId, dateStr) {
  let h = 2166136261; const s = siteId + ':' + dateStr;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
  const u = (h % 10000) / 10000;
  return 0.3 + 0.7 * Math.pow(u, 0.6);
}

/** Plane-of-array irradiance (W/m2) under a clear sky at the middle of the hour starting at `start` (local time). */
function clearSkyPoa(lat, lon, tilt, azimuth, start) {
  const mid = new Date(start.getTime() + 30 * 60000);
  const doy = dayOfYear(mid);
  const decl = 23.44 * Math.sin(2 * Math.PI * (284 + doy) / 365) * RAD;
  // the app treats the server clock as the greenhouse's local time, so take the site's standard meridian from its longitude
  const tz = Math.round(lon / 15);
  const solarTime = mid.getHours() + mid.getMinutes() / 60 + (lon - 15 * tz) / 15;
  const ha = 15 * (solarTime - 12) * RAD; const la = lat * RAD;
  const sinEl = Math.sin(la) * Math.sin(decl) + Math.cos(la) * Math.cos(decl) * Math.cos(ha);
  if (sinEl <= 0.02) return 0;
  const el = Math.asin(sinEl);
  const sunAz = Math.atan2(Math.sin(ha), Math.cos(ha) * Math.sin(la) - Math.tan(decl) * Math.cos(la)); // from south, + west
  const am = 1 / sinEl;
  const dni = 1353 * Math.pow(0.7, Math.pow(am, 0.678));
  const t = tilt * RAD; const pa = azimuth * RAD;
  const cosInc = Math.sin(el) * Math.cos(t) + Math.cos(el) * Math.sin(t) * Math.cos(sunAz - pa);
  const diffuse = 0.1 * dni;
  return Math.max(0, dni * Math.max(0, cosInc) + diffuse * (1 + Math.cos(t)) / 2);
}

/** kWh produced in the hour starting at `start` by the PV systems of a site. */
function pvKwh(site, systems, start) {
  if (!systems.length || site.latitude === null || site.latitude === undefined) return 0;
  const day = fmtHour(start).slice(0, 10); const cloud = cloudFactor(site.id, day);
  return systems.reduce(function (s, p) {
    const g = clearSkyPoa(Number(site.latitude), Number(site.longitude || 0), Number(p.tilt_deg || 0), Number(p.azimuth_deg || 0), start);
    return s + Number(p.capacity_kwp) * g / 1000 * Number(p.performance_ratio || 0.8) * cloud;
  }, 0);
}

async function settingsMap(query) {
  const rows = await query("SELECT skey, svalue FROM settings WHERE skey LIKE 'energy.%' OR skey LIKE 'cost.%' OR skey='carbon.kg_per_kwh'");
  const s = {}; rows.forEach(function (r) { s[r.skey] = r.svalue; }); return s;
}
function prices(s) {
  try { return scenario.hourlyPrices(s['energy.tariff']); } catch (e) { const f = Number(s['cost.electricity_per_kwh'] || 0.65); return new Array(24).fill(f); }
}

/**
 * Close every finished hour of every site that has metered load and no closed balance yet (oldest first, at most
 * `limit` hours per site and call). opts.peakFactor(siteId, hour) gives a peak estimate when no live sample exists
 * (seeded history). opts.logEvent(siteId, severity, en, zh) is called when the import peak passes the site limit.
 */
async function closeHours(query, opts) {
  const o = opts || {};
  const now = new Date(); const cur = fmtHour(now);
  const st = await settingsMap(query); const price = prices(st);
  const maxPrice = Math.max.apply(null, price); const minPrice = Math.min.apply(null, price);
  const exportPrice = Number(st['energy.export_price'] || 0);
  const limit = Number(st['energy.peak_limit_kw'] || 0);
  const gridCharge = String(st['energy.battery_grid_charge']) === 'true';
  const sites = await query('SELECT id, code, latitude, longitude FROM sites ORDER BY id');
  let closed = 0;
  for (const site of sites) {
    const pv = await query("SELECT * FROM solar_systems WHERE site_id=? AND status='active'", [site.id]);
    const bat = await query("SELECT * FROM battery_systems WHERE site_id=? AND status='active' ORDER BY id", [site.id]);
    const cap = bat.reduce(function (s, b) { return s + Number(b.capacity_kwh); }, 0);
    const pmax = bat.reduce(function (s, b) { return s + Number(b.max_power_kw); }, 0);
    const minSoc = cap ? bat.reduce(function (s, b) { return s + Number(b.capacity_kwh) * Number(b.min_soc_pct) / 100; }, 0) : 0;
    const eff = bat.length ? Math.sqrt(bat.reduce(function (s, b) { return s + Number(b.round_trip_eff_pct) * Number(b.capacity_kwh); }, 0) / Math.max(cap, 1e-9) / 100) : 1; // one-way
    const last = (await query('SELECT hour_start, soc_kwh FROM energy_site_hourly WHERE site_id=? AND closed=1 ORDER BY hour_start DESC LIMIT 1', [site.id]))[0];
    let soc = last && last.soc_kwh !== null ? Math.min(Number(last.soc_kwh), cap) : cap * 0.5;
    const since = last ? fmtHour(parseHour(last.hour_start)) : (o.from || '2000-01-01 00:00:00');
    const hours = await query('SELECT u.hour_start, SUM(u.kwh) AS kwh FROM energy_use_hourly u JOIN greenhouses g ON g.id=u.greenhouse_id WHERE g.site_id=? AND u.hour_start > ? AND u.hour_start < ? GROUP BY u.hour_start ORDER BY u.hour_start LIMIT ' + (o.limit || 3000), [site.id, since, cur]);
    if (!hours.length) continue;
    const open = {}; const pvMeas = {}; (await query('SELECT hour_start, peak_load_kw, pv_measured FROM energy_site_hourly WHERE site_id=? AND closed=0 AND hour_start > ?', [site.id, since])).forEach(function (r) { const k = fmtHour(parseHour(r.hour_start)); open[k] = r.peak_load_kw === null ? null : Number(r.peak_load_kw); if (r.pv_measured !== null && r.pv_measured !== undefined) pvMeas[k] = Number(r.pv_measured); });
    for (const h of hours) {
      const start = parseHour(h.hour_start); const key = fmtHour(start); const hr = start.getHours();
      const load = Number(h.kwh); const gen = pvMeas[key] !== undefined ? pvMeas[key] : pvKwh(site, pv, start); const p = price[hr];
      const peak = open[key] !== undefined && open[key] !== null ? Math.max(open[key], load) : load * (o.peakFactor ? o.peakFactor(site.id, key) : 1.15);
      let charge = 0, discharge = 0, imp = 0, exp = 0;
      if (gen >= load) {
        const room = cap ? Math.max(0, (cap * 0.95 - soc) / eff) : 0;
        charge = Math.min(gen - load, pmax, room); soc += charge * eff; exp = gen - load - charge;
      } else {
        const deficit = load - gen;
        // peak shaving: the hour's peak exceeds the limit by (peak - gen - limit); the average discharge that removes it
        const shave = limit > 0 ? Math.max(0, peak - gen - limit) : 0;
        const want = Math.max(shave, p >= maxPrice ? deficit : 0);
        if (cap && want > 0) {
          const avail = Math.max(0, (soc - minSoc) * eff);
          discharge = Math.min(want, deficit, pmax, avail); soc -= discharge / eff;
        }
        imp = deficit - discharge;
      }
      if (cap && gridCharge && p <= minPrice && soc < cap * 0.9) {
        const headroom = limit > 0 ? Math.max(0, limit - (peak - gen - discharge)) : pmax;
        const gc = Math.min(pmax - charge, headroom, (cap * 0.9 - soc) / eff);
        if (gc > 0) { charge += gc; imp += gc; soc += gc * eff; }
      }
      const peakAdj = peak + (charge > 0 && gen < load ? charge : 0);
      const peakImport = Math.max(0, peakAdj - gen - discharge);
      const cost = imp * p - exp * exportPrice;
      await query('INSERT INTO energy_site_hourly (site_id, hour_start, load_kwh, peak_load_kw, pv_kwh, charge_kwh, discharge_kwh, import_kwh, export_kwh, soc_kwh, soc_pct, peak_import_kw, price, cost, source, closed) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1) ' +
        'ON DUPLICATE KEY UPDATE load_kwh=VALUES(load_kwh), peak_load_kw=VALUES(peak_load_kw), pv_kwh=VALUES(pv_kwh), charge_kwh=VALUES(charge_kwh), discharge_kwh=VALUES(discharge_kwh), import_kwh=VALUES(import_kwh), export_kwh=VALUES(export_kwh), soc_kwh=VALUES(soc_kwh), soc_pct=VALUES(soc_pct), peak_import_kw=VALUES(peak_import_kw), price=VALUES(price), cost=VALUES(cost), source=VALUES(source), closed=1',
      [site.id, key, r3(load), r3(peak), r3(gen), r3(charge), r3(discharge), r3(imp), r3(exp), cap ? r3(soc) : null, cap ? Math.round(1000 * soc / cap) / 10 : null, r3(peakImport), p, Math.round(cost * 100) / 100, o.source || 'simulated']);
      closed++;
      if (o.logEvent && limit > 0 && peakImport > limit) await o.logEvent(site.id, 'warning', 'Peak demand ' + Math.round(peakImport) + ' kW at site ' + site.code + ' (' + key.slice(0, 13) + ':00) above the ' + limit + ' kW limit', '场区 ' + site.code + ' 需量 ' + Math.round(peakImport) + ' kW 超过上限 ' + limit + ' kW');
      if (o.logEvent && cap && soc <= minSoc + 0.01 * cap && discharge > 0) await o.logEvent(site.id, 'info', 'Battery at site ' + site.code + ' reached its minimum state of charge', '场区 ' + site.code + ' 储能电池已降至最低荷电状态');
    }
  }
  return closed;
}

module.exports = { END_USE: END_USE, END_USES: END_USES, BASE_KW: BASE_KW, closeHours: closeHours, pvKwh: pvKwh, clearSkyPoa: clearSkyPoa, cloudFactor: cloudFactor, settingsMap: settingsMap, prices: prices, fmtHour: fmtHour, parseHour: parseHour };
