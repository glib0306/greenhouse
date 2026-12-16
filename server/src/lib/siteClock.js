'use strict';
/**
 * Site clocks. Each site has an IANA time zone (sites.timezone). With the setting control.clock = 'site' the
 * time-of-day control (lighting window, day/night strategy, daily light integral, irrigation schedules) of a
 * greenhouse follows the clock of its site; with 'server' (default) it follows the server clock, as before.
 * at(gid, now) returns a Date whose local getters (getHours, getDate ...) give the site's wall-clock time, so the
 * control code keeps working with local getters.
 */
const SERVER_TZ = (function () { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch (e) { return 'UTC'; } })();
const fmtCache = {};

function valid(tz) {
  if (!tz || typeof tz !== 'string' || tz.length > 64) return false;
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch (e) { return false; }
}

function parts(tz, date) {
  const f = fmtCache[tz] || (fmtCache[tz] = new Intl.DateTimeFormat('en-US', { timeZone: tz, hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }));
  const o = {};
  f.formatToParts(date).forEach(function (p) { if (p.type !== 'literal') o[p.type] = Number(p.value); });
  if (o.hour === 24) o.hour = 0;
  return o;
}

/** Minutes the zone is ahead of UTC at that instant. */
function offsetMin(tz, date) {
  const p = parts(tz, date);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return Math.round((asUtc - Math.floor(date.getTime() / 1000) * 1000) / 60000);
}

/** A Date whose local getters show the wall-clock time of tz at the instant `date`. */
function wall(tz, date) {
  date = date || new Date();
  if (!valid(tz)) return date;
  const shift = offsetMin(tz, date) + date.getTimezoneOffset();
  return shift ? new Date(date.getTime() + shift * 60000) : date;
}

const pad = function (n) { return String(n).padStart(2, '0'); };
function ymd(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
function hms(d) { return pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds()); }

const state = { mode: 'server', zones: {}, sites: {} };

/** Load the mode and the time zone of every greenhouse (called with the target refresh). */
async function load(db) {
  const m = await db.one("SELECT svalue FROM settings WHERE skey='control.clock'").catch(function () { return null; });
  state.mode = m && m.svalue === 'site' ? 'site' : 'server';
  const rows = await db.query('SELECT g.id, s.timezone FROM greenhouses g LEFT JOIN sites s ON s.id=g.site_id').catch(function () { return []; });
  const z = {};
  rows.forEach(function (r) { if (valid(r.timezone)) z[r.id] = r.timezone; });
  state.zones = z;
  return state;
}

function zoneOf(gid) { return state.mode === 'site' && state.zones[gid] ? state.zones[gid] : null; }
/** The clock a greenhouse's control runs on, as a Date with shifted local getters. */
function at(gid, now) { now = now || new Date(); const tz = zoneOf(gid); return tz ? wall(tz, now) : now; }
function today(gid, now) { return ymd(at(gid, now)); }
function mode() { return state.mode; }

/** Overview for the UI: every greenhouse's clock and whether it differs from the server's. */
function describe(greenhouses, now) {
  now = now || new Date();
  const so = -now.getTimezoneOffset();
  return {
    mode: state.mode, server_tz: SERVER_TZ, server_time: ymd(now) + ' ' + hms(now), server_offset_min: so,
    greenhouses: greenhouses.map(function (g) {
      const tz = valid(g.timezone) ? g.timezone : null;
      const w = tz ? wall(tz, now) : now; const off = tz ? offsetMin(tz, now) : so;
      return { id: g.id, code: g.code, site_code: g.site_code || null, timezone: tz, site_time: ymd(w) + ' ' + hms(w), offset_min: off, differs: tz ? off !== so : false, control_clock: state.mode === 'site' && tz ? 'site' : 'server' };
    })
  };
}

module.exports = { SERVER_TZ: SERVER_TZ, valid: valid, offsetMin: offsetMin, wall: wall, ymd: ymd, hms: hms, load: load, at: at, today: today, zoneOf: zoneOf, mode: mode, describe: describe, _state: state };
