'use strict';
/**
 * Energy from measured meters (SRS 3.14): turns readings of real power meters and PV inverters into the same energy
 * tables the simulator fills, so consumption, end-use split, peak demand, cost allocation and the site balance work
 * on a field installation.
 *
 * Metrics (from any adapter, source 'measured'):
 *   energy_kwh      cumulative import counter of a meter (kWh). Preferred: the increase since the last reading is
 *                   booked; a counter that goes back (meter reset or replaced) books nothing for that step.
 *   power           instantaneous load (kW). Integrated over time (trapezoid) when the device sends no counter;
 *                   gaps over 10 minutes are not bridged. Also gives the site's instantaneous load for the peak.
 *   pv_energy_kwh / pv_power   the same for a PV inverter: booked as measured generation of the site's hour.
 *   drain_volume / drain_flow   drain meter (tipping bucket or flow meter in the drain gutter): cumulative litres or
 *                   L/min, booked per greenhouse and day as resource_usage 'drain_l' (the measured drain % of the
 *                   root-zone overview = drain_l / irrigation water of the day).
 * End use: register_map "end_use" of the meter (heating, cooling, lighting, pumping, air, base); a meter without one
 * counts as 'base' (not allocated). Heating meters also add to the greenhouse's heating_kwh.
 * Greenhouses with simulated devices keep the simulator's figures, so a demo greenhouse is never counted twice.
 */
const END_USES = ['heating', 'cooling', 'lighting', 'pumping', 'air', 'base'];
const MAX_GAP_MS = 10 * 60000;
const MAX_STEP_KWH = 5000; // a larger counter jump is treated as a reset / configuration error

const S = { dev: {}, pending: {}, pv: {}, power: {}, drain: {} };

function endUseOf(d) {
  let m = null; try { m = d.register_map ? (typeof d.register_map === 'string' ? JSON.parse(d.register_map) : d.register_map) : null; } catch (e) { m = null; }
  const u = m && m.end_use ? String(m.end_use) : 'base';
  return END_USES.indexOf(u) >= 0 ? u : 'base';
}
function hourOf(ms) { const d = new Date(ms); const p = function (v) { return String(v).padStart(2, '0'); }; return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':00:00'; }
function dateOf(ms) { return hourOf(ms).slice(0, 10); }

function book(gid, use, kwh, ms) {
  if (!(kwh > 0)) return;
  const k = gid + '|' + hourOf(ms) + '|' + use;
  S.pending[k] = (S.pending[k] || 0) + kwh;
}
function bookDrain(gid, l, ms) {
  if (!(l > 0)) return;
  const k = gid + '|' + dateOf(ms);
  S.drain[k] = (S.drain[k] || 0) + l;
}
function bookPv(gid, kwh, ms) {
  if (!(kwh > 0)) return;
  const k = gid + '|' + hourOf(ms);
  S.pv[k] = (S.pv[k] || 0) + kwh;
}

/**
 * Readings of one device (engine.acceptReadings, measured only). nowMs for tests.
 */
function onReadings(d, readings, nowMs) {
  if (!d || !d.greenhouse_id) return;
  const t = nowMs || Date.now();
  const st = S.dev[d.id] = S.dev[d.id] || { counter: null, counterAt: null, power: null, powerAt: null, pvCounter: null, pvPower: null, pvAt: null, hasCounter: false, hasPvCounter: false };
  const use = endUseOf(d);
  const by = {}; readings.forEach(function (r) { if (typeof r.value === 'number' && isFinite(r.value)) by[r.metric] = r.value; });
  if (by.energy_kwh !== undefined) {
    st.hasCounter = true;
    if (st.counter !== null && t - st.counterAt <= 24 * 3600000) { const step = by.energy_kwh - st.counter; if (step > 0 && step < MAX_STEP_KWH) book(d.greenhouse_id, use, step, t); }
    st.counter = by.energy_kwh; st.counterAt = t;
  }
  if (by.power !== undefined) {
    if (!st.hasCounter && st.power !== null && t - st.powerAt <= MAX_GAP_MS && t > st.powerAt) book(d.greenhouse_id, use, Math.max(0, (st.power + by.power) / 2) * (t - st.powerAt) / 3600000, t);
    st.power = by.power; st.powerAt = t;
    S.power[d.id] = { gid: d.greenhouse_id, kw: Math.max(0, by.power), at: t };
  }
  if (by.drain_volume !== undefined) {
    st.hasDrainCounter = true;
    if (st.drainCounter !== undefined && st.drainCounter !== null) { const step = by.drain_volume - st.drainCounter; if (step > 0 && step < 100000) bookDrain(d.greenhouse_id, step, t); }
    st.drainCounter = by.drain_volume;
  }
  if (by.drain_flow !== undefined) {
    if (!st.hasDrainCounter && st.drainFlow !== undefined && st.drainFlow !== null && t - st.drainAt <= MAX_GAP_MS && t > st.drainAt) bookDrain(d.greenhouse_id, Math.max(0, (st.drainFlow + by.drain_flow) / 2) * (t - st.drainAt) / 60000, t);
    st.drainFlow = by.drain_flow; st.drainAt = t;
  }
  if (by.pv_energy_kwh !== undefined) {
    st.hasPvCounter = true;
    if (st.pvCounter !== null) { const step = by.pv_energy_kwh - st.pvCounter; if (step > 0 && step < MAX_STEP_KWH) bookPv(d.greenhouse_id, step, t); }
    st.pvCounter = by.pv_energy_kwh;
  }
  if (by.pv_power !== undefined) {
    if (!st.hasPvCounter && st.pvPower !== null && t - st.pvAt <= MAX_GAP_MS && t > st.pvAt) bookPv(d.greenhouse_id, Math.max(0, (st.pvPower + by.pv_power) / 2) * (t - st.pvAt) / 3600000, t);
    st.pvPower = by.pv_power; st.pvAt = t;
  }
}

/** Site load now (kW) from meters read in the last 2 minutes, per greenhouse id. */
function loadNow(nowMs) {
  const t = nowMs || Date.now(); const out = {};
  Object.keys(S.power).forEach(function (id) { const p = S.power[id]; if (t - p.at <= 120000) out[p.gid] = (out[p.gid] || 0) + p.kw; });
  return out;
}

/**
 * Write what was booked since the last call (engine.accountResources, once a minute). skip(gid) -> true for
 * greenhouses whose energy comes from the simulator. query(sql, params). siteOf(gid) -> site id.
 */
async function flush(query, skip, siteOf) {
  const pend = S.pending; const pv = S.pv; const drain = S.drain; S.pending = {}; S.pv = {}; S.drain = {};
  let n = 0;
  for (const k of Object.keys(pend)) {
    const parts = k.split('|'); const gid = Number(parts[0]); const hour = parts[1]; const use = parts[2]; const kwh = Math.round(pend[k] * 1000) / 1000;
    if (skip(gid) || !(kwh > 0)) continue;
    await query("INSERT INTO energy_use_hourly (greenhouse_id, hour_start, end_use, kwh, source) VALUES (?,?,?,?,'measured') ON DUPLICATE KEY UPDATE kwh = kwh + VALUES(kwh), source='measured'", [gid, hour, use, kwh]);
    await query("INSERT INTO resource_usage (greenhouse_id, usage_date, resource, amount, unit, source) VALUES (?,?,'energy_kwh',?,'kWh','measured') ON DUPLICATE KEY UPDATE amount = amount + VALUES(amount)", [gid, hour.slice(0, 10), kwh]);
    if (use === 'heating') await query("INSERT INTO resource_usage (greenhouse_id, usage_date, resource, amount, unit, source) VALUES (?,?,'heating_kwh',?,'kWh','measured') ON DUPLICATE KEY UPDATE amount = amount + VALUES(amount)", [gid, hour.slice(0, 10), kwh]);
    n++;
  }
  for (const k of Object.keys(drain)) {
    const parts = k.split('|'); const gid = Number(parts[0]); const l = Math.round(drain[k] * 10) / 10;
    if (skip(gid) || !(l > 0)) continue;
    await query("INSERT INTO resource_usage (greenhouse_id, usage_date, resource, amount, unit, source) VALUES (?,?,'drain_l',?,'L','measured') ON DUPLICATE KEY UPDATE amount = amount + VALUES(amount)", [gid, parts[1], l]);
    n++;
  }
  const pvSite = {};
  for (const k of Object.keys(pv)) {
    const parts = k.split('|'); const gid = Number(parts[0]); const site = siteOf(gid);
    if (!site || skip(gid)) continue;
    const sk = site + '|' + parts[1]; pvSite[sk] = (pvSite[sk] || 0) + pv[k];
  }
  for (const sk of Object.keys(pvSite)) {
    const parts = sk.split('|');
    await query("INSERT INTO energy_site_hourly (site_id, hour_start, pv_measured, source, closed) VALUES (?,?,?,'measured',0) ON DUPLICATE KEY UPDATE pv_measured = COALESCE(pv_measured, 0) + VALUES(pv_measured)", [Number(parts[0]), parts[1], Math.round(pvSite[sk] * 1000) / 1000]);
    n++;
  }
  return n;
}

module.exports = { onReadings: onReadings, flush: flush, loadNow: loadNow, endUseOf: endUseOf, END_USES: END_USES, _state: S, _reset: function () { S.dev = {}; S.pending = {}; S.pv = {}; S.power = {}; S.drain = {}; }, dateOf: dateOf };
