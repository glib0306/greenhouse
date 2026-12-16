'use strict';
/**
 * Platform tables (SRS 8.5 versioned configuration):
 *   settings_changes   one row per saved set of system settings: who, when, why, how many keys
 *   settings_history   the old and new value of each key in a change; any change can be undone,
 *                      or all settings rolled back to how they were before it (routes/system.js)
 */
const T = ' ENGINE=InnoDB DEFAULT CHARSET=utf8mb4';

const TABLES = [
  require('./lib/imageHistory').TABLE, // AIH-009 every model result on a photo (lib/imageHistory.js)
  // IOT-010 stored device communication history (lib/commLog.js)
  require('./lib/commLog').TABLES[0], require('./lib/commLog').TABLES[1],
  require('./lib/treatmentAdvice').TABLE, // AIH-008 treatment register (products per pest, label dose, REI / PHI, MoA group)
  // PRM-008: rejected products with reason codes and disposition (routes/resources.js product_rejections, summary in routes/harvest.js)
  { name: 'product_rejections', ddl: 'CREATE TABLE IF NOT EXISTS product_rejections (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, rejection_no VARCHAR(40) NOT NULL UNIQUE, batch_id INT UNSIGNED NOT NULL, harvest_id INT UNSIGNED NULL, inspection_id INT UNSIGNED NULL, rejected_on DATE NOT NULL, quantity_kg DECIMAL(12,2) NOT NULL, reason_code VARCHAR(30) NOT NULL, disposition VARCHAR(20) NOT NULL DEFAULT "discard", recovered_kg DECIMAL(12,2) NULL, notes VARCHAR(255) NULL, created_by INT UNSIGNED NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, KEY idx_pr_batch (batch_id), KEY idx_pr_day (rejected_on), KEY idx_pr_reason (reason_code))' + T },
  require('./lib/cropSchedule').TABLE, // cultivation schedules (CRM-007)
  { name: 'maintenance_parts', ddl: 'CREATE TABLE IF NOT EXISTS maintenance_parts (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, order_id INT UNSIGNED NOT NULL, material_id INT UNSIGNED NOT NULL, quantity DECIMAL(12,3) NOT NULL, unit_cost DECIMAL(12,4) NOT NULL DEFAULT 0, lot_no VARCHAR(60) NULL, material_txn_id INT UNSIGNED NULL, created_by INT UNSIGNED NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, KEY idx_mp_order (order_id), CONSTRAINT fk_mp_order FOREIGN KEY (order_id) REFERENCES maintenance_orders(id) ON DELETE CASCADE, CONSTRAINT fk_mp_mat FOREIGN KEY (material_id) REFERENCES materials(id)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4' }, // spare parts issued to work orders
  { name: 'settings_changes', ddl: 'CREATE TABLE IF NOT EXISTS settings_changes (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, user_id INT UNSIGNED NULL, username VARCHAR(60) NULL, action VARCHAR(12) NOT NULL DEFAULT \'save\', reverts_id INT UNSIGNED NULL, note VARCHAR(255) NULL, keys_count INT UNSIGNED NOT NULL DEFAULT 0, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, KEY idx_sc_time (created_at))' + T },
  { name: 'settings_history', ddl: 'CREATE TABLE IF NOT EXISTS settings_history (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, change_id INT UNSIGNED NOT NULL, skey VARCHAR(100) NOT NULL, old_value TEXT NULL, new_value TEXT NULL, KEY idx_sh_change (change_id), KEY idx_sh_key (skey, change_id))' + T }
];
const COLUMNS = [
  // CRM-004: seeds, seedlings and planting material (categories SEEDS / PLANT): crop variety, propagation type, germination
  { table: 'materials', column: 'variety_id', ddl: 'INT UNSIGNED NULL' },
  { table: 'materials', column: 'propagation', ddl: 'VARCHAR(20) NULL' },
  { table: 'materials', column: 'germination_pct', ddl: 'DECIMAL(5,1) NULL' },
  { table: 'crop_images', column: 'device_id', ddl: 'INT UNSIGNED NULL' }, // IP camera that took the photo (lib/cameraCapture.js)
  { table: 'fert_runs', column: 'resumes', ddl: 'TINYINT UNSIGNED NOT NULL DEFAULT 0' }, // operator overrides after a dosing safe stop
  { table: 'fert_runs', column: 'overrides', ddl: 'VARCHAR(2000) NULL' },
  { table: 'devices', column: 'poll_interval_s', ddl: 'INT NULL' }, // read every n seconds instead of every engine tick (cps/engine.js)
  { table: 'devices', column: 'expected_life_years', ddl: 'DECIMAL(5,1) NULL' }, // equipment lifecycle (routes/mes.js)
  { table: 'devices', column: 'replacement_cost', ddl: 'DECIMAL(12,2) NULL' },
  { table: 'devices', column: 'retired_on', ddl: 'DATE NULL' },
  { table: 'users', column: 'access_scope', ddl: "VARCHAR(8) NOT NULL DEFAULT 'site'" }, // data scope (lib/scope.js)
  { table: 'energy_site_hourly', column: 'pv_measured', ddl: 'DECIMAL(12,3) NULL' } // PV generation from inverter feeds (lib/meterAccounting.js)
];

module.exports = { TABLES: TABLES, COLUMNS: COLUMNS };
