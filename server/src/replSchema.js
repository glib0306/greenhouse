'use strict';
/**
 * Replication between servers (SRS 3.20, 8.4): each site server sends its operational and business records to a
 * head-office server, which keeps a copy per site and reports across sites. Two way for master and planning data:
 * the head office can change a site's customers, crops, plans etc. (tables marked `down`); the site applies those
 * changes itself, field by field, and refuses any field it changed in the meantime (the site wins a conflict).
 *
 *   replication_links   (head office) one row per site that may send: site code, token hash, cursor, generation
 *   replica_rows        (head office) latest version of every replicated row per site, as JSON; deleted rows marked
 *   replication_outbox  (head office) changes waiting for a site, and what the site answered
 *   replication_inbox   (site) every change received from the head office, by its id, so none is applied twice
 *
 * The site side keeps its connection (head-office address, pinned CA certificate, token, cursor) in
 * <data>/replication/upstream.json, outside the database, so a database backup never carries the token.
 * Changes are taken from the same change log as device sync (sync_changes, filled by triggers on TABLES below).
 */
const T = ' ENGINE=InnoDB DEFAULT CHARSET=utf8mb4';

const TABLES_DDL = [
  { name: 'replication_links', ddl: 'CREATE TABLE IF NOT EXISTS replication_links (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, site_code VARCHAR(40) NOT NULL UNIQUE, name VARCHAR(120) NOT NULL, token_hash CHAR(64) NOT NULL, status VARCHAR(10) NOT NULL DEFAULT \'active\', last_seq BIGINT UNSIGNED NOT NULL DEFAULT 0, generation INT UNSIGNED NOT NULL DEFAULT 0, full_gen INT UNSIGNED NULL, source_host VARCHAR(120) NULL, source_version VARCHAR(40) NULL, last_contact DATETIME NULL, last_full_at DATETIME NULL, rows_received BIGINT UNSIGNED NOT NULL DEFAULT 0, created_by INT UNSIGNED NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP)' + T },
  { name: 'replica_rows', ddl: 'CREATE TABLE IF NOT EXISTS replica_rows (link_id INT UNSIGNED NOT NULL, tbl VARCHAR(40) NOT NULL, row_id INT UNSIGNED NOT NULL, seq BIGINT UNSIGNED NOT NULL, generation INT UNSIGNED NOT NULL DEFAULT 0, deleted TINYINT(1) NOT NULL DEFAULT 0, data MEDIUMTEXT NULL, updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY (link_id, tbl, row_id), KEY idx_rr_tbl (link_id, tbl, deleted))' + T },
  { name: 'replication_outbox', ddl: 'CREATE TABLE IF NOT EXISTS replication_outbox (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, link_id INT UNSIGNED NOT NULL, uid CHAR(32) NOT NULL UNIQUE, tbl VARCHAR(40) NOT NULL, op VARCHAR(8) NOT NULL, row_id INT UNSIGNED NULL, base MEDIUMTEXT NULL, set_data MEDIUMTEXT NULL, note VARCHAR(200) NULL, status VARCHAR(10) NOT NULL DEFAULT \'pending\', result MEDIUMTEXT NULL, result_row_id INT UNSIGNED NULL, created_by INT UNSIGNED NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, sent_at DATETIME NULL, done_at DATETIME NULL, KEY idx_ro_link (link_id, status), KEY idx_ro_row (link_id, tbl, row_id))' + T },
  { name: 'replication_inbox', ddl: 'CREATE TABLE IF NOT EXISTS replication_inbox (uid CHAR(32) NOT NULL PRIMARY KEY, tbl VARCHAR(40) NOT NULL, op VARCHAR(8) NOT NULL, row_id INT UNSIGNED NULL, status VARCHAR(10) NOT NULL, message VARCHAR(300) NULL, result MEDIUMTEXT NULL, note VARCHAR(200) NULL, received_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, KEY idx_ri_at (received_at))' + T }
];

/**
 * Tables a site sends. Not sent: sensor history (too large; daily climate summaries are sent instead), users,
 * passwords, sessions, audit and security logs, settings, model files, photos and the device list (its status columns change every few seconds). `hide`: columns never sent.
 */
const TABLES = {
  organizations: {}, farms: {}, sites: {}, greenhouses: {}, zones: {},
  crops: { down: true }, varieties: { down: true }, growth_stages: { down: true },
  production_plans: { down: true, lock: ['status', 'approved_by', 'approved_at', 'closed_at'] }, production_plan_lines: { down: true }, production_orders: {}, batches: {}, batch_events: {}, operation_tasks: {},
  harvest_records: {}, harvest_forecasts: {},
  quality_inspections: {}, quality_results: {}, ncrs: {}, capas: {}, recalls: {}, recall_batches: {},
  materials: { down: true, lock: ['current_stock'] }, material_transactions: {}, suppliers: { down: true }, purchase_orders: {}, purchase_order_lines: {}, goods_receipts: {},
  customers: { down: true }, sales_orders: {}, sales_order_lines: {}, invoices: {}, payments: {}, expenses: {},
  gl_accounts: { down: true, lock: ['is_system'] }, gl_journals: {}, gl_lines: {},
  employees: { hide: ['phone'], down: true }, attendance: {}, training_records: {}, safety_incidents: {},
  pests: { down: true }, scouting_records: {}, pest_treatments: {},
  alarms: {}, maintenance_orders: {},
  // finance, post-harvest and stock by location (finSchema, supplySchema, stockSchema)
  exchange_rates: {}, budgets: {}, budget_lines: {}, purchase_requisitions: {}, purchase_requisition_lines: {},
  packaging_types: { down: true }, cold_rooms: { down: true }, cold_room_logs: {}, pack_lots: {}, vehicles: { down: true }, shipments: {}, shipment_lines: {}, shipment_events: {}, food_safety_records: {},
  stock_locations: { down: true }, stock_balances: {}, stock_moves: {}, stock_transfers: {}, stock_transfer_lines: {}, stock_counts: {}, stock_count_lines: {},
  // greenhouse layout and cultivation records (cropSchema)
  growing_beds: { down: true }, planting_records: {}, crop_activities: {}, greenhouse_log: {},
  // climate strategy, fertilizers, substrate and root zone (rootSchema)
  climate_strategies: { down: true }, substrate_types: { down: true }, fert_compositions: { down: true }, fert_mixes: {}, fert_mix_lines: {}, nutrient_analyses: {}, substrate_changes: {}, soil_tests: {}, root_zone_checks: {},
  // solar and battery systems (energySchema); the hourly energy tables are roll-ups the site recomputes
  solar_systems: { down: true }, battery_systems: { down: true },
  irrigation_runs: {},
  // daily roll-ups rewritten every few seconds: no change-log triggers; each run sends their last days (`rollup`: date column)
  climate_daily: { rollup: 'day' }, resource_usage: { rollup: 'usage_date' }
};
/** Tables whose changes are logged by triggers for replication. */
const LOGGED = Object.keys(TABLES).filter(function (t) { return !TABLES[t].rollup; });
/** Tables the head office may change at a site (master and planning data; never money, stock movements or records of work done). */
const DOWN = Object.keys(TABLES).filter(function (t) { return TABLES[t].down; });
/** Columns the head office never sets: keys, timestamps, columns a site does not send, workflow and stock columns (`lock`). */
const NO_EDIT = ['id', 'created_at', 'updated_at', 'created_by', 'updated_by'];
function editableColumn(t, c) {
  const x = TABLES[t];
  return !!(x && x.down && /^[a-z][a-z0-9_]{0,63}$/.test(c) && NO_EDIT.indexOf(c) < 0 && (x.hide || []).indexOf(c) < 0 && (x.lock || []).indexOf(c) < 0);
}

module.exports = { TABLES_DDL: TABLES_DDL, TABLES: TABLES, LOGGED: LOGGED, DOWN: DOWN, NO_EDIT: NO_EDIT, editableColumn: editableColumn, PROTOCOL: 1, FEATURES: ['edits'] };
