'use strict';
const BRAND = require('../brand');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn, execFile } = require('child_process');
const { Router, bad, notFound, conflict } = require('../lib/http');
const { requirePerm, audit } = require('../lib/auth');
const config = require('../config');
const engine = require('../cps/engine');
const sse = require('../lib/sse');
const db = require('../db');

const r = new Router();
const startedAt = Date.now();
[config.backupDir, config.reportDir].forEach(function (d) { fs.mkdirSync(d, { recursive: true }); });

// ---------------- Settings & system ----------------
const SETTING_KEYS = /^(system\.name|system\.timezone|system\.date_format|backup\.auto|backup\.time|backup\.encrypt|retention\.days|notify\.alarm|notify\.email|notify\.system_log|auth\.face_login|cost\.[a-z_]+|budget\.[a-z_]+|carbon\.[a-z_]+|erp\.[a-z_]+|cps\.climate_tolerance_(?:temp|hum)|cps\.climate_(?:good|watch)_pct|cps\.valid_ranges|ai\.(?:allow_unsigned_models|count_max_mape|measure_max_mape|diagnosis_min_validation|diagnosis_min_accuracy|diagnosis_uncertain_p|auto_retrain|min_new_batches|min_new_scouting|promote_margin|drift_factor|action_risk_pct|disease_hum_delta|risk_auto_adjust)|fert\.(?:section_area_m2|raw_water_ec|raw_water_alk|fert_acidity|alarm_delay_s|settle_s|mpc|ec_cutoff_margin|ph_low_margin|ph_low_delay_s|max_stock_l_run|max_acid_l_run|max_dose_factor|max_dosing_min|max_resumes)|irrigation\.(?:moisture_min|moisture_max|skip_empty|stage_scaling|deviation_pct)|control\.(?:clock|heartbeat_s|min_dwell_s|lux_to_ppfd|lights_start|photoperiod_h|co2_min_lux|co2_vent_inhibit|alarm_on_delay_s|alarm_off_delay_s|ec_temp_comp|ec_alpha)|energy\.(?:tariff|co2_price_kg|co2_kg_h|produce_value_kg|auto_apply|max_dli_cut_pct|optimise_hour|export_price|peak_limit_kw|demand_charge_per_kw|battery_grid_charge|hdd_base_c)|substrate\.(?:drain_min_pct|drain_max_pct|drain_ec_rise|drain_ph_drift)|vision\.alert_pct|inventory\.(?:costing|service_level|order_cost|holding_rate|default_lead_days)|sim\.outdoor)$/;
/** On/off settings (stored as 'true' / 'false'). */
const BOOL_KEYS = ['control.ec_temp_comp', 'backup.encrypt', 'ai.allow_unsigned_models', 'energy.auto_apply', 'energy.battery_grid_charge', 'ai.auto_retrain', 'auth.face_login', 'erp.auto_plan_production', 'erp.auto_purchase_drafts', 'irrigation.skip_empty', 'irrigation.stage_scaling', 'ai.risk_auto_adjust', 'fert.mpc'];

r.get('/settings', requirePerm('settings:read'), async function () {
  const rows = await db.query('SELECT skey, svalue FROM settings ORDER BY skey');
  const o = {}; rows.forEach(function (x) { o[x.skey] = x.svalue; }); return o;
});
/**
 * Validate and save settings. Every save is a numbered change set with the old and new value of each
 * key (settings_changes, settings_history), so it can be undone later. Values that did not change are not recorded.
 */
async function applySettings(req, b, meta) {
  meta = meta || {};
  // a rollback may remove a key the undone change had added, so its built-in default applies again
  const removals = meta.action === 'rollback' ? Object.keys(b).filter(function (k) { return b[k] === null; }) : [];
  removals.forEach(function (k) { delete b[k]; });
  const keys = Object.keys(b);
  if (!keys.length && !removals.length) throw bad('No settings to save');
  keys.forEach(function (k) { if (!SETTING_KEYS.test(k) && !(meta.action === 'rollback' && /^plan\.[a-z_]+$/.test(k))) throw bad('Setting not allowed: ' + k); if (String(b[k]).length > 4000) throw bad('Value too long: ' + k); });
  if (b['sim.outdoor'] !== undefined) { try { b['sim.outdoor'] = JSON.stringify(require('../cps/simModel').normalizeOutdoor(b['sim.outdoor'], true)); } catch (e) { throw bad(e.message); } }
  if (b['retention.days'] !== undefined && !(Number(b['retention.days']) >= 30)) throw bad('retention.days must be >= 30');
  if (b['cps.valid_ranges'] !== undefined) { try { b['cps.valid_ranges'] = JSON.stringify(require('../catalogs').parseRanges(String(b['cps.valid_ranges']), 'cps.valid_ranges')); } catch (e) { throw bad(e.message); } }
  keys.forEach(function (k) { if (BOOL_KEYS.indexOf(k) >= 0 && ['true', 'false'].indexOf(String(b[k])) < 0) throw bad(k + ' must be true or false'); });
  if (b['irrigation.moisture_min'] !== undefined || b['irrigation.moisture_max'] !== undefined) {
    const cur = {}; (await db.query("SELECT skey, svalue FROM settings WHERE skey IN ('irrigation.moisture_min','irrigation.moisture_max')")).forEach(function (x) { cur[x.skey] = Number(x.svalue); });
    const lo = Number(b['irrigation.moisture_min'] !== undefined ? b['irrigation.moisture_min'] : cur['irrigation.moisture_min']), hi = Number(b['irrigation.moisture_max'] !== undefined ? b['irrigation.moisture_max'] : cur['irrigation.moisture_max']);
    if (!(lo >= 0 && hi <= 100 && lo < hi)) throw bad('Irrigation moisture band needs 0 <= min < max <= 100 %');
  }
  keys.forEach(function (k) { if (BOOL_KEYS.indexOf(k) < 0 && k !== 'cps.valid_ranges' && (/^(erp|cps|irrigation)\./.test(k) || /^ai\./.test(k)) &&(String(b[k]).trim() === '' || !(Number(b[k]) >= 0))) throw bad(k + ' must be a number >= 0'); });
  if (b['energy.tariff'] !== undefined) { try { require('../cps/scenario').hourlyPrices(String(b['energy.tariff'])); b['energy.tariff'] = JSON.stringify(JSON.parse(String(b['energy.tariff']))); } catch (e) { throw bad(e.message); } }
  const RANGES = { 'control.alarm_on_delay_s': [0, 3600], 'control.alarm_off_delay_s': [0, 3600], 'control.ec_alpha': [0, 0.05], 'inventory.service_level': [0.5, 0.9999], 'inventory.order_cost': [0, 1000000], 'inventory.holding_rate': [0, 5], 'inventory.default_lead_days': [0, 365], 'energy.export_price': [0, 100], 'energy.peak_limit_kw': [0, 100000], 'energy.demand_charge_per_kw': [0, 10000], 'energy.hdd_base_c': [0, 30], 'substrate.drain_min_pct': [0, 100], 'substrate.drain_max_pct': [0, 100], 'substrate.drain_ec_rise': [0, 10], 'substrate.drain_ph_drift': [0, 5], 'irrigation.deviation_pct': [1, 200], 'control.lux_to_ppfd': [0.005, 0.05], 'control.lights_start': [0, 23], 'control.photoperiod_h': [1, 24], 'control.co2_min_lux': [0, 100000], 'control.co2_vent_inhibit': [0, 1], 'energy.co2_price_kg': [0, 1000], 'energy.co2_kg_h': [0, 100], 'energy.produce_value_kg': [0, 100000], 'energy.max_dli_cut_pct': [0, 50], 'energy.optimise_hour': [0, 23], 'vision.alert_pct': [0, 100] };
  const FR = require('../cps/fertigation').SETTING_RANGES; Object.keys(FR).forEach(function (k) { RANGES['fert.' + k] = FR[k]; });
  Object.keys(RANGES).forEach(function (k) { if (b[k] === undefined) return; const v = Number(b[k]); if (String(b[k]).trim() === '' || !(v >= RANGES[k][0] && v <= RANGES[k][1])) throw bad(k + ' must be a number from ' + RANGES[k][0] + ' to ' + RANGES[k][1]); });
  if (b['control.heartbeat_s'] !== undefined && !(String(b['control.heartbeat_s']).trim() !== '' && Number(b['control.heartbeat_s']) >= 0 && Number(b['control.heartbeat_s']) <= 300)) throw bad('control.heartbeat_s must be a number of seconds from 0 to 300');
  if (b['control.min_dwell_s'] !== undefined && !(String(b['control.min_dwell_s']).trim() !== '' && Number(b['control.min_dwell_s']) >= 0 && Number(b['control.min_dwell_s']) <= 3600)) throw bad('control.min_dwell_s must be a number of seconds from 0 to 3600');
  if (b['cps.climate_good_pct'] !== undefined || b['cps.climate_watch_pct'] !== undefined) {
    const cut = await require('../lib/chain').climateThresholds(db.query);
    const good = b['cps.climate_good_pct'] !== undefined ? Number(b['cps.climate_good_pct']) : cut.good, watch = b['cps.climate_watch_pct'] !== undefined ? Number(b['cps.climate_watch_pct']) : cut.watch;
    if (good > 100 || watch >= good) throw bad('Climate compliance cut-offs need 0 <= watch < good <= 100 %');
  }
  if (b['inventory.costing'] !== undefined && ['average', 'last'].indexOf(String(b['inventory.costing'])) < 0) throw bad('inventory.costing must be average or last');
  if (b['control.clock'] !== undefined && ['server', 'site'].indexOf(String(b['control.clock'])) < 0) throw bad('control.clock must be server or site');
  if (b['system.timezone'] !== undefined && !require('../lib/siteClock').valid(String(b['system.timezone']))) throw bad('system.timezone must be an IANA time zone such as Asia/Shanghai');
  if (b['ai.auto_retrain'] !== undefined && ['true', 'false'].indexOf(String(b['ai.auto_retrain'])) < 0) throw bad('ai.auto_retrain must be true or false');
  if (b['auth.face_login'] !== undefined && ['true', 'false'].indexOf(String(b['auth.face_login'])) < 0) throw bad('auth.face_login must be true or false');
  const toSave = Object.assign({}, b); removals.forEach(function (k) { toSave[k] = null; });
  const saved = await require('../lib/settingsHistory').save(req, toSave, meta);
  const changeId = saved.change_id, changed = saved.changed;
  if (b['sim.outdoor'] !== undefined || keys.concat(removals).some(function (k) { return k.indexOf('control.') === 0; })) await engine.loadSettings();
  if (b['cps.valid_ranges'] !== undefined) engine.invalidateRanges();
  if (keys.concat(removals).some(function (k) { return k.indexOf('fert.') === 0; })) await require('../cps/fertigation').loadSettings();
  if (keys.concat(removals).indexOf('control.heartbeat_s') >= 0) await require('../cps/heartbeat').loadSetting();
  if (keys.concat(removals).some(function (k) { return k.indexOf('irrigation.') === 0 || k.indexOf('control.') === 0 || k === 'ai.disease_hum_delta' || k === 'ai.risk_auto_adjust'; })) engine.requestTargets();
  await audit(req, meta.action === 'save' || !meta.action ? 'update' : meta.action, 'settings', changeId, b);
  return { ok: true, change_id: changeId, changed: changed };
}
r.put('/settings', requirePerm('settings:write'), async function (req) {
  const b = Object.assign({}, req.body || {});
  const note = b._note; delete b._note;
  return applySettings(req, b, { action: 'save', note: note });
});

// ---------------- Settings history and rollback ----------------
r.get('/settings/changes', requirePerm('settings:read'), async function (req) {
  const q = req.query || {};
  const size = Math.min(200, Math.max(1, Number(q.pageSize) || 25)), page = Math.max(1, Number(q.page) || 1);
  const where = [], args = [];
  if (q.key) { where.push('EXISTS (SELECT 1 FROM settings_history h WHERE h.change_id=sc.id AND h.skey LIKE ?)'); args.push('%' + String(q.key).slice(0, 100) + '%'); }
  const w = where.length ? ' WHERE ' + where.join(' AND ') : '';
  const total = (await db.one('SELECT COUNT(*) AS n FROM settings_changes sc' + w, args)).n;
  const rows = await db.query('SELECT sc.* FROM settings_changes sc' + w + ' ORDER BY sc.id DESC LIMIT ? OFFSET ?', args.concat([size, (page - 1) * size]));
  if (rows.length) {
    const items = await db.query('SELECT change_id, skey, old_value, new_value FROM settings_history WHERE change_id IN (?) ORDER BY skey', [rows.map(function (x) { return x.id; })]);
    const cur = {}; (await db.query('SELECT skey, svalue FROM settings WHERE skey IN (?)', [items.length ? items.map(function (x) { return x.skey; }) : ['-']])).forEach(function (x) { cur[x.skey] = x.svalue; });
    rows.forEach(function (x) { x.items = items.filter(function (i) { return i.change_id === x.id; }).map(function (i) { return { key: i.skey, old_value: i.old_value, new_value: i.new_value, current: cur[i.skey] === undefined ? null : cur[i.skey], is_current: cur[i.skey] === i.new_value }; }); });
  }
  return { rows: rows, total: Number(total), page: page, pageSize: size };
});
/** Values the settings would get: mode 'change' undoes one change (each key back to its old value);
 *  mode 'before' restores every key changed since then to how it was just before that change. */
async function rollbackPlan(id, mode) {
  const ch = await db.one('SELECT * FROM settings_changes WHERE id=?', [id]);
  if (!ch) throw notFound('Settings change not found');
  const rows = mode === 'before'
    ? await db.query('SELECT h.skey, h.old_value, h.change_id FROM settings_history h WHERE h.change_id >= ? ORDER BY h.change_id ASC, h.id ASC', [id])
    : await db.query('SELECT h.skey, h.old_value, h.change_id FROM settings_history h WHERE h.change_id = ?', [id]);
  const target = {}; rows.forEach(function (x) { if (target[x.skey] === undefined) target[x.skey] = x.old_value; });
  const cur = {}; const ks = Object.keys(target);
  if (ks.length) (await db.query('SELECT skey, svalue FROM settings WHERE skey IN (?)', [ks])).forEach(function (x) { cur[x.skey] = x.svalue; });
  const set = {}, skipped = [];
  ks.forEach(function (k) {
    if (!SETTING_KEYS.test(k) && !/^plan.[a-z_]+$/.test(k)) { skipped.push({ key: k, reason: 'not_editable' }); return; }
    if (target[k] === null ? cur[k] !== undefined : cur[k] !== target[k]) set[k] = target[k]; // null: the key did not exist before, remove it (default applies)
  });
  return { change: ch, set: set, skipped: skipped, current: cur };
}
r.get('/settings/changes/:id/rollback', requirePerm('settings:read'), async function (req) {
  const mode = req.query.mode === 'before' ? 'before' : 'change';
  const p = await rollbackPlan(Number(req.params.id), mode);
  return { change_id: p.change.id, mode: mode, set: Object.keys(p.set).map(function (k) { return { key: k, from: p.current[k] === undefined ? null : p.current[k], to: p.set[k] }; }), skipped: p.skipped };
});
r.post('/settings/changes/:id/rollback', requirePerm('settings:write'), async function (req) {
  const b = req.body || {};
  const mode = b.mode === 'before' ? 'before' : 'change';
  const p = await rollbackPlan(Number(req.params.id), mode);
  if (!Object.keys(p.set).length) return { ok: true, change_id: null, changed: [], skipped: p.skipped, message: 'Settings already have these values' };
  const meta = { action: 'rollback', reverts_id: p.change.id, note: (mode === 'before' ? 'Restore settings to before change #' : 'Undo change #') + p.change.id + (b.note ? ': ' + String(b.note) : '') };
  // planning keys (plan.*) were validated when first saved by PUT /planning/settings; they go back as they were
  const plan = {}, rest = {};
  Object.keys(p.set).forEach(function (k) { if (/^plan./.test(k)) plan[k] = p.set[k]; else rest[k] = p.set[k]; });
  const res = Object.keys(rest).length ? await applySettings(req, Object.assign(rest, plan), meta) : await require('../lib/settingsHistory').save(req, plan, meta);
  if (!Object.keys(rest).length) await audit(req, 'rollback', 'settings', res.change_id, plan);
  res.ok = true; res.skipped = p.skipped; return res;
});

// Slow facts for /system/info are cached: spawning Python costs ~100 ms and an exact
// COUNT(*) over sensor_readings grows with history. A failed Python probe is retried sooner.
const infoCache = { py: undefined, pyAt: 0, readings: null, readingsAt: 0 };
function pythonVersion() {
  const ttl = infoCache.py ? 600000 : 60000;
  if (infoCache.py !== undefined && Date.now() - infoCache.pyAt < ttl) return Promise.resolve(infoCache.py);
  return new Promise(function (resolve) { execFile(config.pythonBin, ['--version'], { timeout: 5000 }, function (err, out, errOut) { resolve(err ? null : String(out || errOut).trim()); }); })
    .then(function (v) { infoCache.py = v; infoCache.pyAt = Date.now(); return v; });
}
async function readingsCount() {
  if (infoCache.readings === null || Date.now() - infoCache.readingsAt > 60000) {
    infoCache.readings = (await db.one('SELECT COUNT(*) AS n FROM sensor_readings')).n; infoCache.readingsAt = Date.now();
  }
  return infoCache.readings;
}
/** Database schema: this program's version and schema id, and the migration history (migrate.js). */
r.get('/system/schema', requirePerm('settings:read'), async function () { return require('../migrate').history(db.query); });
r.get('/system/info', requirePerm('settings:read'), async function () {
  let dbv = null, dbOk = true;
  try { dbv = (await db.one('SELECT VERSION() AS v')).v; } catch (e) { dbOk = false; }
  const counts = await db.one('SELECT (SELECT COUNT(*) FROM devices) AS devices, (SELECT COUNT(*) FROM users) AS users');
  counts.readings = await readingsCount();
  // Desktop builds ship the exported UI without Next installed; the build records the version it used.
  let nextVersion = process.env.GHN_NEXT_VERSION || null;
  if (!nextVersion) { try { nextVersion = require(path.join(config.ROOT, 'node_modules', 'next', 'package.json')).version; } catch (e) { nextVersion = null; } }
  const lastTickAge = engine.state.lastTick ? (Date.now() - new Date(engine.state.lastTick.replace(' ', 'T')).getTime()) / 1000 : null;
  const py = await pythonVersion();
  const lastBackup = await db.one("SELECT created_at, status FROM backups ORDER BY id DESC LIMIT 1");
  return {
    system_name: BRAND.short, system_full_name: BRAND.full_en, system_full_name_zh: BRAND.full_zh, version: BRAND.version, deployment: 'Local / On-Premises', database: dbv, node: process.version, python: py, next: nextVersion,
    host: os.hostname(), platform: os.platform() + ' ' + os.release(), uptime_seconds: Math.round((Date.now() - startedAt) / 1000), counts: counts,
    services: [
      { key: 'api', ok: true },
      { key: 'database', ok: dbOk },
      { key: 'device_communication', ok: lastTickAge !== null && lastTickAge < config.tickMs / 1000 * 4, detail: lastTickAge === null ? null : Math.round(lastTickAge) + 's' },
      { key: 'simulator', ok: config.simulator, detail: config.simulator ? 'on' : 'off' },
      { key: 'live_stream', ok: true, detail: sse.count() + ' clients' },
      { key: 'analytics', ok: !!py, detail: py }
    ],
    last_backup: lastBackup
  };
});

// ---------------- Backup & restore (mysqldump / mysql client) ----------------
function bin(name) { return config.mysqlBin ? path.join(config.mysqlBin, name + (process.platform === 'win32' ? '.exe' : '')) : name; }
function dbArgs() { const a = ['--host=' + config.db.host, '--port=' + config.db.port, '--user=' + config.db.user, '--default-character-set=utf8mb4']; return a; }
function dbEnv() { return Object.assign({}, process.env, { MYSQL_PWD: config.db.password || '' }); }

/*
 * Backup encryption (SRS 8.3). A backup file is "ghn_<time>.sql.enc":
 *   "GHNENC1\n" (8 bytes) | key id (8 bytes, first bytes of SHA-256 of the key) | IV (12 bytes) | AES-256-GCM ciphertext | tag (16 bytes)
 * The key is GHN_BACKUP_KEY (64 hex characters) or, when unset, a random key kept in <data>/.backup_key.
 * Keep a copy of the key away from this PC: without it an encrypted backup cannot be restored anywhere.
 * Setting backup.encrypt = false writes plain .sql dumps (older plain backups stay restorable).
 */
const ENC_MAGIC = Buffer.from('GHNENC1\n');
const ENC_HEAD = ENC_MAGIC.length + 8 + 12, ENC_TAG = 16;
function backupKey() {
  if (process.env.GHN_BACKUP_KEY) {
    if (!/^[0-9a-fA-F]{64}$/.test(process.env.GHN_BACKUP_KEY)) throw new Error('GHN_BACKUP_KEY must be 64 hexadecimal characters');
    return { key: Buffer.from(process.env.GHN_BACKUP_KEY, 'hex'), source: 'env' };
  }
  const kf = path.join(config.dataDir, '.backup_key');
  if (!fs.existsSync(kf)) fs.writeFileSync(kf, crypto.randomBytes(32).toString('hex') + '\n', { mode: 0o600 });
  const hex = fs.readFileSync(kf, 'utf8').trim();
  if (!/^[0-9a-fA-F]{64}$/.test(hex)) throw new Error('Backup key file is damaged: ' + kf);
  return { key: Buffer.from(hex, 'hex'), source: 'file' };
}
function keyId(key) { return crypto.createHash('sha256').update(key).digest().slice(0, 8); }
async function encryptBackups() { const row = await db.one("SELECT svalue FROM settings WHERE skey='backup.encrypt'"); return !row || row.svalue !== 'false'; }
/** Header of an encrypted backup, or null for a plain dump. */
function readEncHeader(file) {
  const fd = fs.openSync(file, 'r');
  try { const b = Buffer.alloc(ENC_HEAD); const n = fs.readSync(fd, b, 0, ENC_HEAD, 0); if (n < ENC_HEAD || !b.slice(0, ENC_MAGIC.length).equals(ENC_MAGIC)) return null; return { keyId: b.slice(ENC_MAGIC.length, ENC_MAGIC.length + 8), iv: b.slice(ENC_MAGIC.length + 8, ENC_HEAD) }; }
  finally { fs.closeSync(fd); }
}
/** Decrypting read stream of an encrypted backup (the GCM tag is checked when the stream ends). */
function decryptStream(file) {
  const h = readEncHeader(file);
  if (!h) throw conflict('Not an encrypted backup');
  const k = backupKey();
  if (!keyId(k.key).equals(h.keyId)) throw conflict('This backup was encrypted with a different key (key id ' + h.keyId.toString('hex') + '; current key id ' + keyId(k.key).toString('hex') + '). Set GHN_BACKUP_KEY to the key that made it.');
  const size = fs.statSync(file).size;
  if (size < ENC_HEAD + ENC_TAG) throw conflict('Encrypted backup is truncated');
  const tag = Buffer.alloc(ENC_TAG); const fd = fs.openSync(file, 'r'); fs.readSync(fd, tag, 0, ENC_TAG, size - ENC_TAG); fs.closeSync(fd);
  const dec = crypto.createDecipheriv('aes-256-gcm', k.key, h.iv); dec.setAuthTag(tag);
  return fs.createReadStream(file, { start: ENC_HEAD, end: size - ENC_TAG - 1 }).pipe(dec);
}

let backupRunning = false;
function runBackup(userId) {
  return encryptBackups().then(function (enc) { return runBackupAs(userId, enc); });
}
function runBackupAs(userId, enc) {
  if (backupRunning) return Promise.reject(conflict('A backup is already running'));
  backupRunning = true;
  return new Promise(function (resolve, reject) {
    const name = 'ghn_' + db.now().replace(/[: ]/g, '-') + (enc ? '.sql.enc' : '.sql');
    const file = path.join(config.backupDir, name);
    const out = fs.createWriteStream(file);
    let cipher = null;
    if (enc) {
      let k;
      try { k = backupKey(); } catch (e) { backupRunning = false; out.destroy(); reject(e); return; }
      const iv = crypto.randomBytes(12);
      cipher = crypto.createCipheriv('aes-256-gcm', k.key, iv);
      out.write(Buffer.concat([ENC_MAGIC, keyId(k.key), iv]));
    }
    const p = spawn(bin('mysqldump'), dbArgs().concat(['--single-transaction', '--routines', '--hex-blob', '--databases', config.db.database]), { env: dbEnv() });
    let err = '', exitCode = null, pending = 2;
    // Finish only after BOTH the process has exited and the file stream has flushed.
    const done = async function () {
      if (--pending) return;
      try {
        const size = fs.existsSync(file) ? fs.statSync(file).size : 0;
        if (exitCode !== 0 || size < 100) {
          try { fs.unlinkSync(file); } catch (e) { /* ignore */ }
          await db.query("INSERT INTO backups (file_name, size_bytes, status, message, created_by) VALUES (?,?,'failed',?,?)", [name, 0, (err || 'exit code ' + exitCode).slice(0, 250), userId || null]);
          throw new Error('Backup failed: ' + (err || 'exit code ' + exitCode).slice(0, 300));
        }
        const hash = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
        fs.writeFileSync(file + '.sha256', hash + '  ' + name + '\n'); // sidecar survives restores of the catalogue table
        const ins = await db.query("INSERT INTO backups (file_name, size_bytes, sha256, status, created_by) VALUES (?,?,?,'ok',?)", [name, size, hash, userId || null]);
        resolve({ id: ins.insertId, file_name: name, size_bytes: size, sha256: hash, encrypted: !!enc });
      } catch (e) { reject(e); } finally { backupRunning = false; }
    };
    if (cipher) {
      p.stdout.pipe(cipher);
      cipher.pipe(out, { end: false });
      cipher.on('end', function () { out.end(cipher.getAuthTag()); });
    } else p.stdout.pipe(out);
    out.on('finish', done);
    p.stderr.on('data', function (d) { err += d; });
    p.on('error', function (e) { backupRunning = false; out.destroy(); reject(new Error('mysqldump not available: ' + e.message + ' (set GHN_MYSQL_BIN)')); });
    p.on('close', function (code) { exitCode = code; done(); });
  });
}
/** Backup catalogue = dump files on disk with their .sha256 sidecar (a dump cannot contain its own catalogue row). */
function listBackupFiles() {
  return fs.readdirSync(config.backupDir).filter(function (f) { return /^ghn_[\d-]+\.sql(\.enc)?$/.test(f); }).map(function (f) {
    const full = path.join(config.backupDir, f); const st = fs.statSync(full);
    const side = full + '.sha256';
    return { file_name: f, size_bytes: st.size, created_at: db.formatDate(st.mtime), sha256: fs.existsSync(side) ? fs.readFileSync(side, 'utf8').split(/\s+/)[0] : null, encrypted: /\.enc$/.test(f) };
  }).sort(function (a, b) { return a.file_name < b.file_name ? 1 : -1; });
}
r.get('/backups', requirePerm('system:backup'), async function () {
  const failed = await db.query("SELECT file_name, message, created_at FROM backups WHERE status='failed' ORDER BY id DESC LIMIT 20");
  let enc = { enabled: await encryptBackups(), key_id: null, key_source: null, error: null };
  try { const k = backupKey(); enc.key_id = keyId(k.key).toString('hex'); enc.key_source = k.source; } catch (e) { enc.error = e.message; }
  return { rows: listBackupFiles().map(function (b) { b.status = b.sha256 ? 'ok' : 'unverified'; return b; }), failed: failed, encryption: enc };
});
/** The backup key, to keep in a safe place away from this PC (audited). */
r.get('/backups/key', requirePerm('system:backup'), async function (req) {
  const k = backupKey();
  await audit(req, 'export_key', 'backups', null, { key_id: keyId(k.key).toString('hex') });
  return { key_hex: k.key.toString('hex'), key_id: keyId(k.key).toString('hex'), source: k.source,
    note: 'Store this key offline. To restore on another PC set GHN_BACKUP_KEY to this value (or put it in <data>/.backup_key).' };
});
// A dump or a restore of a large database can take minutes on a slow PC: Node's 2-minute socket timeout would
// drop the answer while the work goes on, so these two requests keep their connection open until they finish.
r.post('/backups', requirePerm('system:backup'), async function (req) { if (req.socket) req.socket.setTimeout(0); const res = await runBackup(req.user.id); await audit(req, 'backup', 'backups', res.id); return res; });
/** Restore verifies the SHA-256 sidecar before replaying the dump. A safety backup is taken first. */
r.post('/backups/restore', requirePerm('system:backup'), async function (req) {
  if (req.socket) req.socket.setTimeout(0);
  const b = req.body || {};
  if (b.confirm !== 'RESTORE') throw bad('Send {"confirm":"RESTORE"} to confirm - this replaces the current database');
  const bk = listBackupFiles().filter(function (x) { return x.file_name === String(b.file_name || ''); })[0];
  if (!bk) throw notFound('Backup not found');
  if (!bk.sha256) throw conflict('Backup has no integrity record (.sha256) - restore refused');
  const file = path.join(config.backupDir, bk.file_name);
  const hash = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  if (hash !== bk.sha256) throw conflict('Backup integrity check failed (SHA-256 mismatch) - restore refused');
  if (bk.encrypted) {
    // full authentication pass before anything reaches the database (GCM checks the tag at the end)
    await new Promise(function (resolve, reject) {
      let st; try { st = decryptStream(file); } catch (e) { reject(e); return; }
      st.on('data', function () {}); st.on('end', resolve);
      st.on('error', function () { reject(conflict('Encrypted backup failed authentication (wrong key or damaged file) - restore refused')); });
    });
  }
  const safety = await runBackup(req.user.id);
  await audit(req, 'restore', 'backups', null, { file: bk.file_name, safety_backup: safety.file_name });
  await new Promise(function (resolve, reject) {
    const p = spawn(bin('mysql'), dbArgs(), { env: dbEnv() });
    let err = '';
    p.stderr.on('data', function (d) { err += d; });
    p.stdin.on('error', function (e) { err += ' [stdin ' + e.code + ']'; }); // client exited early: reported via close code
    p.on('error', reject);
    p.on('close', function (code) { if (code === 0) resolve(); else { console.error('[restore] mysql exited ' + code + ': ' + err); reject(new Error('Restore failed: ' + err.slice(0, 300))); } });
    const src = bk.encrypted ? decryptStream(file) : fs.createReadStream(file);
    src.on('error', function (e) { err += ' [read ' + e.message + ']'; try { p.kill(); } catch (x) { /* ignore */ } });
    src.pipe(p.stdin);
  });
  // The audit table was replaced by the dump: record the restore again in the restored database.
  await audit(req, 'restore', 'backups', null, { file: bk.file_name, safety_backup: safety.file_name });
  return { ok: true, restored: bk.file_name, safety_backup: safety.file_name, note: 'Sessions issued after the backup may need to sign in again' };
});
r.post('/system/clean-data', requirePerm('system:backup'), async function (req) {
  const row = await db.one("SELECT svalue FROM settings WHERE skey='retention.days'");
  const days = Math.max(30, Number(row ? row.svalue : 90));
  const a = await db.query('DELETE FROM sensor_readings WHERE recorded_at < DATE_SUB(NOW(), INTERVAL ? DAY)', [days]);
  const b = await db.query('DELETE FROM events WHERE created_at < DATE_SUB(NOW(), INTERVAL ? DAY)', [days]);
  const c = await db.query("DELETE FROM device_commands WHERE created_at < DATE_SUB(NOW(), INTERVAL ? DAY)", [days]);
  const cl = await require('../lib/commLog').purge(true);
  await audit(req, 'clean_data', 'system', null, { days: days });
  return { retention_days: days, readings_deleted: a.affectedRows, events_deleted: b.affectedRows, commands_deleted: c.affectedRows, comm_events_deleted: cl.events_deleted, comm_hours_deleted: cl.hours_deleted };
});

module.exports = { router: r, runBackup: runBackup, listBackupFiles: listBackupFiles };
