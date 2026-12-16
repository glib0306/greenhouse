'use strict';
/**
 * Energy management (SRS 3.14):
 *   energy_use_hourly    kWh per greenhouse, hour and end use (heating, cooling, lighting, pumping, air handling,
 *                        base load), metered from the actuators that ran (simulated plant) - lib/energyBalance.js
 *   energy_site_hourly   site balance per hour: load, PV, battery charge/discharge and state of charge, grid import
 *                        and export, peak load and peak import, tariff price and cost
 *   solar_systems        PV arrays of a site: kWp, tilt, azimuth, performance ratio, inverter
 *   battery_systems      batteries of a site: capacity, power, minimum state of charge, round-trip efficiency
 * The daily totals in resource_usage (energy_kwh, heating_kwh) stay the basis of the finance and analytics pages.
 */
const balance = require('./lib/energyBalance');
const T = ' ENGINE=InnoDB DEFAULT CHARSET=utf8mb4';

const TABLES = [
  { name: 'energy_use_hourly', ddl: "CREATE TABLE IF NOT EXISTS energy_use_hourly (id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY, greenhouse_id INT UNSIGNED NOT NULL, hour_start DATETIME NOT NULL, end_use VARCHAR(12) NOT NULL, kwh DECIMAL(12,3) NOT NULL DEFAULT 0, source VARCHAR(12) NOT NULL DEFAULT 'measured', UNIQUE KEY uq_euh (greenhouse_id, hour_start, end_use), KEY idx_euh_hour (hour_start), CONSTRAINT fk_euh_gh FOREIGN KEY (greenhouse_id) REFERENCES greenhouses(id) ON DELETE CASCADE)" + T },
  { name: 'energy_site_hourly', ddl: "CREATE TABLE IF NOT EXISTS energy_site_hourly (id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY, site_id INT UNSIGNED NOT NULL, hour_start DATETIME NOT NULL, load_kwh DECIMAL(12,3) NULL, peak_load_kw DECIMAL(10,3) NULL, pv_kwh DECIMAL(12,3) NULL, charge_kwh DECIMAL(12,3) NULL, discharge_kwh DECIMAL(12,3) NULL, import_kwh DECIMAL(12,3) NULL, export_kwh DECIMAL(12,3) NULL, soc_kwh DECIMAL(12,3) NULL, soc_pct DECIMAL(5,1) NULL, peak_import_kw DECIMAL(10,3) NULL, price DECIMAL(8,4) NULL, cost DECIMAL(12,2) NULL, source VARCHAR(12) NOT NULL DEFAULT 'measured', closed TINYINT(1) NOT NULL DEFAULT 0, UNIQUE KEY uq_esh (site_id, hour_start), KEY idx_esh_hour (hour_start), CONSTRAINT fk_esh_site FOREIGN KEY (site_id) REFERENCES sites(id) ON DELETE CASCADE)" + T },
  { name: 'solar_systems', ddl: "CREATE TABLE IF NOT EXISTS solar_systems (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, code VARCHAR(40) NOT NULL UNIQUE, name VARCHAR(120) NOT NULL, site_id INT UNSIGNED NOT NULL, capacity_kwp DECIMAL(10,2) NOT NULL, tilt_deg DECIMAL(4,1) NOT NULL DEFAULT 30, azimuth_deg DECIMAL(5,1) NOT NULL DEFAULT 0, performance_ratio DECIMAL(4,3) NOT NULL DEFAULT 0.800, inverter_kw DECIMAL(10,2) NULL, installed_on DATE NULL, device_id INT UNSIGNED NULL, status VARCHAR(10) NOT NULL DEFAULT 'active', notes VARCHAR(255) NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, CONSTRAINT fk_ss_site FOREIGN KEY (site_id) REFERENCES sites(id))" + T },
  { name: 'battery_systems', ddl: "CREATE TABLE IF NOT EXISTS battery_systems (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, code VARCHAR(40) NOT NULL UNIQUE, name VARCHAR(120) NOT NULL, site_id INT UNSIGNED NOT NULL, capacity_kwh DECIMAL(10,2) NOT NULL, max_power_kw DECIMAL(10,2) NOT NULL, min_soc_pct DECIMAL(4,1) NOT NULL DEFAULT 15, round_trip_eff_pct DECIMAL(4,1) NOT NULL DEFAULT 90, chemistry VARCHAR(20) NULL, warranty_cycles INT NULL, installed_on DATE NULL, device_id INT UNSIGNED NULL, status VARCHAR(10) NOT NULL DEFAULT 'active', notes VARCHAR(255) NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, CONSTRAINT fk_bs_site FOREIGN KEY (site_id) REFERENCES sites(id))" + T }
];
const COLUMNS = [];

const DEFAULT_SETTINGS = { 'energy.export_price': '0.30', 'energy.peak_limit_kw': '200', 'energy.demand_charge_per_kw': '32', 'energy.battery_grid_charge': 'true', 'energy.hdd_base_c': '18' };

async function ensureData(query) {
  const made = [];
  for (const k of Object.keys(DEFAULT_SETTINGS)) { const r = await query('INSERT IGNORE INTO settings (skey, svalue) VALUES (?,?)', [k, DEFAULT_SETTINGS[k]]); if (r.affectedRows) made.push('setting ' + k); }
  return made;
}

/**
 * Demo history: each greenhouse's daily energy_kwh and heating_kwh (resource_usage) spread over the hours and end uses
 * (heating weighted to the night, lights in the winter supplement window, cooling at midday, pumps when the
 * irrigation runs ran, 2 kW base load), a 150 kWp PV array and a 215 kWh battery on the main site, and the closed
 * site balance for every past hour.
 */
async function seedDemo(query) {
  if (Number((await query('SELECT COUNT(*) AS n FROM solar_systems'))[0].n)) return 'already seeded';
  const site = (await query('SELECT id FROM sites WHERE latitude IS NOT NULL ORDER BY id LIMIT 1'))[0];
  if (!site) return 'no site with a location';
  await query("INSERT INTO solar_systems (code, name, site_id, capacity_kwp, tilt_deg, azimuth_deg, performance_ratio, inverter_kw, installed_on, notes) VALUES ('PV-01', 'Packhouse roof PV', ?, 150, 30, 0, 0.80, 125, DATE_SUB(CURDATE(), INTERVAL 400 DAY), 'Demo array; generation is modelled from the sun position and a daily cloud factor')", [site.id]);
  await query("INSERT INTO battery_systems (code, name, site_id, capacity_kwh, max_power_kw, min_soc_pct, round_trip_eff_pct, chemistry, warranty_cycles, installed_on, notes) VALUES ('BESS-01', 'Container battery', ?, 215, 100, 15, 90, 'LFP', 6000, DATE_SUB(CURDATE(), INTERVAL 400 DAY), 'Demo battery; dispatch follows the tariff and the peak limit')", [site.id]);
  const pad = function (v) { return String(v).padStart(2, '0'); };
  const ds = function (v) { return v instanceof Date ? v.getFullYear() + '-' + pad(v.getMonth() + 1) + '-' + pad(v.getDate()) : String(v).slice(0, 10); };
  const now = new Date(); const today = ds(now);
  const ghs = await query('SELECT g.id, (SELECT COUNT(*) FROM devices d WHERE d.greenhouse_id=g.id AND d.subtype=\'grow_light\') AS lights FROM greenhouses g WHERE g.site_id=?', [site.id]);
  const usage = await query("SELECT greenhouse_id, usage_date, resource, amount FROM resource_usage WHERE resource IN ('energy_kwh','heating_kwh') AND usage_date < ?", [today]);
  const pumps = await query("SELECT greenhouse_id, run_date, HOUR(started_at) AS h, SUM(water_l) AS w FROM irrigation_runs WHERE status IN ('completed','aborted') AND started_at IS NOT NULL AND run_date < ? GROUP BY greenhouse_id, run_date, HOUR(started_at)", [today]);
  const byDay = {}; usage.forEach(function (u) { const k = u.greenhouse_id + '|' + ds(u.usage_date); (byDay[k] = byDay[k] || {})[u.resource] = Number(u.amount); });
  const pumpKwh = {}; pumps.forEach(function (p) { const k = p.greenhouse_id + '|' + ds(p.run_date); (pumpKwh[k] = pumpKwh[k] || new Array(24).fill(0))[p.h] += Number(p.w) / 20 / 60 * 6.6; }); // 20 L/min, pump + fertigation pump 6.6 kW
  const W = {
    heating: Array.from({ length: 24 }, function (_, h) { return 1 + 0.8 * Math.cos(2 * Math.PI * (h - 3) / 24); }),
    lighting: Array.from({ length: 24 }, function (_, h) { return h < 6 || h >= 17 ? 1 : 0; }),
    cooling: Array.from({ length: 24 }, function (_, h) { return h >= 10 && h <= 15 ? Math.sin(Math.PI * (h - 9.5) / 7) : 0; }),
    air: Array.from({ length: 24 }, function (_, h) { return h >= 7 && h <= 19 ? 1 : 0.3; })
  };
  const norm = function (w) { const s = w.reduce(function (a, x) { return a + x; }, 0); return w.map(function (x) { return x / s; }); };
  Object.keys(W).forEach(function (k) { W[k] = norm(W[k]); });
  let rows = 0;
  for (const g of ghs) {
    const days = Object.keys(byDay).filter(function (k) { return Number(k.split('|')[0]) === g.id; }).map(function (k) { return k.split('|')[1]; }).sort();
    for (const d of days) {
      const u = byDay[g.id + '|' + d]; const total = u.energy_kwh || 0; const heat = Math.min(u.heating_kwh || 0, total);
      const pump = pumpKwh[g.id + '|' + d] || new Array(24).fill(0);
      let base = new Array(24).fill(balance.BASE_KW); let pumpT = pump.reduce(function (a, x) { return a + x; }, 0);
      let rest = total - heat - 48 - pumpT;
      if (rest < 0) { const f = Math.max(0, total - heat) / Math.max(48 + pumpT, 1e-9); base = base.map(function (x) { return x * f; }); for (let h = 0; h < 24; h++) pump[h] *= f; rest = 0; }
      const share = g.lights ? { lighting: 0.55, cooling: 0.1, air: 0.35 } : { lighting: 0, cooling: 0.2, air: 0.8 };
      const vals = [];
      for (let h = 0; h < 24; h++) {
        const hour = d + ' ' + pad(h) + ':00:00';
        const e = { heating: heat * W.heating[h], lighting: rest * share.lighting * W.lighting[h], cooling: rest * share.cooling * W.cooling[h], air: rest * share.air * W.air[h], pumping: pump[h], base: base[h] };
        Object.keys(e).forEach(function (k) { if (e[k] > 0.0005) vals.push([g.id, hour, k, Math.round(e[k] * 1000) / 1000]); });
      }
      for (let i = 0; i < vals.length; i += 200) {
        const chunk = vals.slice(i, i + 200);
        await query("INSERT INTO energy_use_hourly (greenhouse_id, hour_start, end_use, kwh, source) VALUES " + chunk.map(function () { return "(?,?,?,?,'simulated')"; }).join(',') + ' ON DUPLICATE KEY UPDATE kwh=VALUES(kwh)', [].concat.apply([], chunk));
      }
      rows += vals.length;
    }
  }
  // peaks: hourly average x 1.10-1.45, a little higher in the cold early morning when heaters start together
  const pf = function (siteId, hour) { let x = 0; for (let i = 0; i < hour.length; i++) x = (x * 31 + hour.charCodeAt(i)) % 9973; const h = Number(hour.slice(11, 13)); return 1.1 + 0.25 * (x / 9973) + (h >= 4 && h <= 7 ? 0.1 : 0); };
  const closed = await balance.closeHours(query, { peakFactor: pf, from: '2000-01-01 00:00:00' });
  return { end_use_rows: rows, site_hours: closed, solar_systems: 1, batteries: 1 };
}

module.exports = { TABLES: TABLES, COLUMNS: COLUMNS, DEFAULT_SETTINGS: DEFAULT_SETTINGS, ensureData: ensureData, seedDemo: seedDemo };
