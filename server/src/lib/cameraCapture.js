'use strict';
/**
 * IP camera capture (SRS 10.1): a device with protocol 'camera' has a snapshot URL (address), e.g.
 *   http://192.168.1.64/ISAPI/Streaming/channels/102/picture   or   http://cam-3.local/snapshot.jpg
 * The server fetches one JPEG/PNG frame over HTTP(S) on the local network and stores it as a Crop Vision photo
 * (crop_images, source 'camera', device_id), where it is analysed like an uploaded photo.
 * Options in register_map (JSON, all optional):
 *   interval_min   capture every N minutes (0 or missing: only on "Capture now")
 *   analyse        run the leaf-symptom model on each frame (default true)
 * Credentials never go in the database (device fields are visible to every user who can see devices): set
 *   GHN_CAMERA_USERNAME / GHN_CAMERA_PASSWORD on the server for cameras that need HTTP Basic authentication.
 *   insecure_tls   accept a self-signed HTTPS certificate (default false)
 *   hours          [from, to] hours of the day to capture in (e.g. [6, 20]: daylight only)
 * Digest authentication and video streams (RTSP, MJPEG) are not supported: use the camera's still-image URL.
 */
const http = require('http');
const https = require('https');
const { URL } = require('url');

const MAX_BYTES = 1000000; // the Crop Vision photo limit; set the camera's snapshot to a sub-stream / 1280x720 or smaller
const TIMEOUT_MS = 10000;
const FAILS_BEFORE_ALARM = 3;

function parseOptions(map) {
  if (!map) return {};
  const o = typeof map === 'string' ? JSON.parse(map) : map;
  if (!o || typeof o !== 'object' || Array.isArray(o)) throw new Error('camera options must be a JSON object');
  return o;
}

/** Throws a readable error for a bad snapshot URL or options. */
function validate(address, map) {
  let u;
  try { u = new URL(String(address || '')); } catch (e) { throw new Error('address must be the camera\'s snapshot URL, e.g. http://192.168.1.64/snapshot.jpg'); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('snapshot URL must start with http:// or https:// (RTSP video streams are not supported)');
  if (u.username || u.password) throw new Error('no user name or password in the URL; set GHN_CAMERA_USERNAME / GHN_CAMERA_PASSWORD on the server');
  const o = parseOptions(map);
  const known = ['interval_min', 'analyse', 'insecure_tls', 'hours'];
  Object.keys(o).forEach(function (k) { if (known.indexOf(k) < 0) throw new Error('unknown camera option ' + k + ' (allowed: ' + known.join(', ') + ')'); });
  if (o.interval_min !== undefined && !(Number.isInteger(o.interval_min) && o.interval_min >= 0 && o.interval_min <= 1440)) throw new Error('interval_min must be a whole number of minutes from 0 to 1440');
  if (o.interval_min > 0 && o.interval_min < 5) throw new Error('interval_min below 5 minutes would fill the database with photos; use 5 or more');
  if (o.hours !== undefined && !(Array.isArray(o.hours) && o.hours.length === 2 && o.hours.every(function (h) { return Number.isInteger(h) && h >= 0 && h <= 24; }) && o.hours[0] < o.hours[1])) throw new Error('hours must be [from, to] with 0 <= from < to <= 24');
  ['analyse', 'insecure_tls'].forEach(function (k) { if (o[k] !== undefined && typeof o[k] !== 'boolean') throw new Error(k + ' must be true or false'); });
  return o;
}

/** Fetch one still image. Resolves { buf, mime, ms }; rejects with a readable message. */
function fetchSnapshot(address, opts) {
  opts = opts || {};
  return new Promise(function (resolve, reject) {
    let u; try { u = new URL(address); } catch (e) { return reject(new Error('invalid snapshot URL')); }
    const lib = u.protocol === 'https:' ? https : http;
    const headers = { 'User-Agent': 'greenhouse-iims-camera/1', Accept: 'image/jpeg, image/png' };
    const user = process.env.GHN_CAMERA_USERNAME || ''; const pass = process.env.GHN_CAMERA_PASSWORD || '';
    if (user) headers.Authorization = 'Basic ' + Buffer.from(user + ':' + pass).toString('base64');
    const t0 = Date.now(); let done = false;
    const fail = function (msg) { if (!done) { done = true; reject(new Error(msg)); } };
    const req = lib.request({ protocol: u.protocol, hostname: u.hostname, port: u.port || undefined, path: u.pathname + u.search, method: 'GET', headers: headers, rejectUnauthorized: !opts.insecure_tls, timeout: opts.timeoutMs || TIMEOUT_MS }, function (res) {
      if (res.statusCode === 401) { res.resume(); return fail('camera refused the login (HTTP 401' + (user ? '' : '; set GHN_CAMERA_USERNAME / GHN_CAMERA_PASSWORD on the server') + ')' + (/digest/i.test(String(res.headers['www-authenticate'] || '')) ? '; it asks for Digest authentication, which is not supported - enable Basic authentication on the camera' : '')); }
      if (res.statusCode !== 200) { res.resume(); return fail('camera answered HTTP ' + res.statusCode + (res.statusCode >= 300 && res.statusCode < 400 ? ' (redirect; use the final snapshot URL)' : '')); }
      const chunks = []; let n = 0;
      res.on('data', function (c) { n += c.length; if (n > (opts.maxBytes || MAX_BYTES)) { req.destroy(); return fail('image larger than ' + Math.round((opts.maxBytes || MAX_BYTES) / 1000) + ' kB; choose a smaller snapshot resolution (e.g. the sub-stream)'); } chunks.push(c); });
      res.on('end', function () {
        if (done) return;
        const buf = Buffer.concat(chunks);
        const png = buf.slice(0, 8).toString('hex') === '89504e470d0a1a0a'; const jpg = buf[0] === 0xff && buf[1] === 0xd8;
        if (!png && !jpg) return fail('the URL did not return a JPEG or PNG image (got ' + (res.headers['content-type'] || 'unknown type') + ', ' + buf.length + ' bytes)');
        done = true; resolve({ buf: buf, mime: png ? 'image/png' : 'image/jpeg', ms: Date.now() - t0 });
      });
      res.on('error', function (e) { fail(e.message); });
    });
    req.on('timeout', function () { req.destroy(); fail('no answer within ' + (opts.timeoutMs || TIMEOUT_MS) / 1000 + ' s'); });
    req.on('error', function (e) { fail(e.code === 'ECONNREFUSED' ? 'connection refused by ' + u.host : e.code === 'ENOTFOUND' ? 'camera host ' + u.hostname + ' not found' : e.message); });
    req.end();
  });
}

function imageSize(buf, mime) {
  if (mime === 'image/png') return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
  // JPEG: walk the markers to the first SOFn frame header
  let i = 2;
  while (i + 9 < buf.length) {
    if (buf[i] !== 0xff) { i++; continue; }
    const m = buf[i + 1];
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { w: buf.readUInt16BE(i + 7), h: buf.readUInt16BE(i + 5) };
    if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue; }
    i += 2 + buf.readUInt16BE(i + 2);
  }
  return { w: null, h: null };
}

const fails = {}; // device id -> consecutive failures
const lastAt = {}; // device id -> ms of the last capture attempt by the scheduler

/**
 * Capture one frame from a camera device and store it. by: user id (null for the scheduler).
 * Returns { id, ms, bytes, width, height, analysis, analysis_error }.
 */
async function capture(db, d, by) {
  const commLog = require('./commLog');
  const o = validate(d.address, d.register_map);
  let shot;
  try { shot = await fetchSnapshot(d.address, o); }
  catch (e) {
    commLog.record(d.id, { dir: 'read', ok: false, protocol: 'camera', error: e.message });
    fails[d.id] = (fails[d.id] || 0) + 1;
    if (fails[d.id] === FAILS_BEFORE_ALARM) {
      await db.query("UPDATE devices SET status='offline' WHERE id=? AND status<>'maintenance'", [d.id]);
      await require('../cps/engine').raiseAlarm('camera:' + d.id, { greenhouse_id: d.greenhouse_id, device_id: d.id, level: 'minor', message_en: d.code + ' (' + d.name + '): camera not reachable - ' + e.message, message_zh: d.code + '（' + d.name + '）：摄像头无法访问 - ' + e.message }).catch(function () {});
    }
    throw e;
  }
  const sz = imageSize(shot.buf, shot.mime);
  const ins = await db.query("INSERT INTO crop_images (greenhouse_id, zone_id, taken_at, mime, data, width, height, source, notes, created_by, device_id) VALUES (?,?,?,?,?,?,?,'camera',?,?,?)",
    [d.greenhouse_id || null, d.zone_id || null, db.now(), shot.mime, shot.buf.toString('base64'), sz.w, sz.h, ('IP camera ' + d.code).slice(0, 255), by || null, d.id]);
  commLog.record(d.id, { dir: 'read', ok: true, ms: shot.ms, protocol: 'camera', detail: shot.mime.replace('image/', '').toUpperCase() + ' ' + (sz.w ? sz.w + '×' + sz.h + ', ' : '') + Math.round(shot.buf.length / 1000) + ' kB -> photo #' + ins.insertId });
  const wasDown = (fails[d.id] || 0) >= FAILS_BEFORE_ALARM; fails[d.id] = 0;
  await db.query("UPDATE devices SET last_seen_at=?, status=IF(status='maintenance','maintenance','online') WHERE id=?", [db.now(), d.id]);
  if (wasDown) await require('../cps/engine').clearAlarm('camera:' + d.id, d.greenhouse_id, d.code + ': camera reachable again', d.code + '：摄像头已恢复').catch(function () {});
  let analysis = null, error = null;
  if (o.analyse !== false) { try { analysis = await require('./vision').analyse(ins.insertId); } catch (e) { error = e.message; } }
  return { id: ins.insertId, ms: shot.ms, bytes: shot.buf.length, mime: shot.mime, width: sz.w, height: sz.h, analysis: analysis ? { canopy_pct: analysis.canopy_pct, symptom_pct: analysis.symptom_pct, top_class: analysis.top_class } : null, analysis_error: error };
}

/** Scheduler (every minute from the server): capture from cameras whose interval has passed. */
let busy = false;
async function tick(db, nowMs) {
  if (busy) return 0;
  busy = true;
  let n = 0;
  try {
    nowMs = nowMs || Date.now();
    const cams = await db.query("SELECT d.*, (SELECT MAX(taken_at) FROM crop_images i WHERE i.device_id=d.id) AS last_taken FROM devices d WHERE d.protocol='camera' AND d.status<>'maintenance'");
    for (const d of cams) {
      let o; try { o = validate(d.address, d.register_map); } catch (e) { continue; }
      const every = Number(o.interval_min) || 0; if (!every) continue;
      const hr = require('./siteClock').at(d.greenhouse_id, new Date(nowMs)).getHours();
      if (o.hours && !(hr >= o.hours[0] && hr < o.hours[1])) continue;
      const last = Math.max(lastAt[d.id] || 0, d.last_taken ? new Date(String(d.last_taken).replace(' ', 'T')).getTime() : 0);
      if (nowMs - last < every * 60000 - 30000) continue;
      lastAt[d.id] = nowMs;
      try { await capture(db, d, null); n++; } catch (e) { /* recorded in the communication log; alarm after 3 failures */ }
    }
  } finally { busy = false; }
  return n;
}

module.exports = { validate: validate, fetchSnapshot: fetchSnapshot, imageSize: imageSize, capture: capture, tick: tick, MAX_BYTES: MAX_BYTES };
