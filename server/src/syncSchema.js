'use strict';
/**
 * Offline synchronisation (SRS 3.20) between this server and field devices (Android app, edge PCs).
 *
 *   sync_devices    registered devices; a revoked device can no longer pull or push
 *   sync_changes    change log written by triggers on the synced tables: seq (version), table, row id, U/D
 *   sync_inbox      every pushed operation by (device, client_uid): a retried push is answered from here, never applied twice
 *   sync_conflicts  pushed updates refused because the row changed on the server after the device last saw it
 *   sync_logs       (existing table) one line per pull, push or snapshot
 *
 * The protocol is in routes/sync.js. TABLES below lists what devices may receive and the permission each needs.
 */
const T = ' ENGINE=InnoDB DEFAULT CHARSET=utf8mb4';

const TABLES_DDL = [
  { name: 'sync_devices', ddl: 'CREATE TABLE IF NOT EXISTS sync_devices (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, device_uid VARCHAR(64) NOT NULL UNIQUE, name VARCHAR(120) NOT NULL, platform VARCHAR(20) NOT NULL DEFAULT \'android\', app_version VARCHAR(40) NULL, user_id INT UNSIGNED NULL, status VARCHAR(10) NOT NULL DEFAULT \'active\', last_seq BIGINT UNSIGNED NOT NULL DEFAULT 0, last_seen DATETIME NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP)' + T },
  { name: 'sync_changes', ddl: 'CREATE TABLE IF NOT EXISTS sync_changes (seq BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY, tbl VARCHAR(40) NOT NULL, row_id INT UNSIGNED NOT NULL, op CHAR(1) NOT NULL, device_id INT UNSIGNED NULL, changed_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, KEY idx_sc_row (tbl, row_id, seq), KEY idx_sc_at (changed_at))' + T },
  { name: 'sync_inbox', ddl: 'CREATE TABLE IF NOT EXISTS sync_inbox (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, device_id INT UNSIGNED NOT NULL, client_uid VARCHAR(64) NOT NULL, method VARCHAR(6) NOT NULL, path VARCHAR(200) NOT NULL, outcome VARCHAR(12) NOT NULL, http_status INT NOT NULL, result TEXT NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE KEY uq_inbox (device_id, client_uid))' + T },
  { name: 'sync_conflicts', ddl: 'CREATE TABLE IF NOT EXISTS sync_conflicts (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, device_id INT UNSIGNED NOT NULL, user_id INT UNSIGNED NULL, client_uid VARCHAR(64) NOT NULL, tbl VARCHAR(40) NOT NULL, row_id INT UNSIGNED NOT NULL, method VARCHAR(6) NOT NULL, path VARCHAR(200) NOT NULL, payload TEXT NOT NULL, base_seq BIGINT UNSIGNED NOT NULL, server_seq BIGINT UNSIGNED NOT NULL, server_row TEXT NULL, status VARCHAR(10) NOT NULL DEFAULT \'open\', resolved_by INT UNSIGNED NULL, resolved_at DATETIME NULL, note VARCHAR(300) NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, KEY idx_scf_status (status))' + T }
];

/**
 * Tables devices receive: permission needed to read them, and columns never sent (pay rates, unit costs).
 * Sensor history is not synced (devices read live values over the API when connected).
 */
const TABLES = {
  greenhouses: { perm: 'greenhouse' }, zones: { perm: 'greenhouse' },
  crops: { perm: 'crops' }, varieties: { perm: 'crops' }, growth_stages: { perm: 'crops' },
  batches: { perm: 'production' }, operation_tasks: { perm: 'production' }, batch_events: { perm: 'production' }, harvest_records: { perm: 'production' },
  employees: { perm: 'labor', hide: ['hourly_rate', 'phone'] },
  materials: { perm: 'inventory', hide: ['unit_cost'] },
  pests: { perm: 'scouting' }, scouting_records: { perm: 'scouting' }, pest_treatments: { perm: 'scouting' },
  quality_inspections: { perm: 'quality' },
  attendance: { perm: 'hr' }
};

/**
 * What a device may push: API routes replayed with the user's own permissions and the routes' own checks
 * (pre-harvest intervals, stock, validation). Updates (PUT) are checked for conflicts on `tbl`.
 * Equipment commands and control modes are deliberately not pushable: an actuator command must never be
 * replayed later from a device that was offline.
 */
const PUSH_ROUTES = [
  { method: 'POST', re: /^\/operation-tasks$/, tbl: 'operation_tasks' }, { method: 'PUT', re: /^\/operation-tasks\/(\d+)$/, tbl: 'operation_tasks' },
  { method: 'POST', re: /^\/scouting-records$/, tbl: 'scouting_records' }, { method: 'PUT', re: /^\/scouting-records\/(\d+)$/, tbl: 'scouting_records' },
  { method: 'POST', re: /^\/scouting\/rounds$/, tbl: 'scouting_records' },
  { method: 'POST', re: /^\/attendance$/, tbl: 'attendance' }, { method: 'PUT', re: /^\/attendance\/(\d+)$/, tbl: 'attendance' },
  { method: 'POST', re: /^\/harvest\/records$/, tbl: 'harvest_records' },
  { method: 'POST', re: /^\/batches\/(\d+)\/events$/, tbl: 'batch_events' },
  { method: 'POST', re: /^\/quality\/inspections$/, tbl: 'quality_inspections' }
];

/** Creates the change-log triggers that are missing (query(sql, params) -> rows). */
async function ensureTriggers(query, database) {
  const made = [];
  const have = {}; (await query('SELECT TRIGGER_NAME AS n FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA=?', [database])).forEach(function (r) { have[r.n] = true; });
  for (const t of Object.keys(TABLES)) {
    const exists = await query('SELECT COUNT(*) AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA=? AND TABLE_NAME=?', [database, t]);
    if (!Number(exists[0].n)) continue;
    const defs = [['ai', 'AFTER INSERT', 'NEW', 'U'], ['au', 'AFTER UPDATE', 'NEW', 'U'], ['ad', 'AFTER DELETE', 'OLD', 'D']];
    for (const d of defs) {
      const name = 'ghn_sync_' + t + '_' + d[0];
      if (have[name]) continue;
      await query('CREATE TRIGGER `' + name + '` ' + d[1] + ' ON `' + t + '` FOR EACH ROW INSERT INTO sync_changes (tbl, row_id, op) VALUES (\'' + t + '\', ' + d[2] + '.id, \'' + d[3] + '\')');
      made.push('trigger ' + name);
    }
  }
  return made;
}

module.exports = { TABLES_DDL: TABLES_DDL, TABLES: TABLES, PUSH_ROUTES: PUSH_ROUTES, ensureTriggers: ensureTriggers };
