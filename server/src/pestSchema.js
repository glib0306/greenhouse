'use strict';
/**
 * Pest & disease treatment (spray) records and harvest management tables.
 * Used by migrate.js (TABLES are created when missing, COLUMNS added when missing).
 *
 * pest_treatments    one application against a pest / disease (chemical, biological, cultural, mechanical), optionally
 *                    linked to the scouting record that triggered it; chemical / biological product use is booked as a
 *                    material consumption (material_txn_id). rei_until / phi_until are derived from the re-entry
 *                    interval (hours) and the pre-harvest interval (days) at the application time. Efficacy compares
 *                    the scouting severity of the same pest in the same greenhouse before and after the application.
 * harvest_records    partial harvests of a batch (several per batch); they roll up into batches.yield_kg,
 *                    quality_grade and, on the final harvest, harvest_date.
 * harvest_forecasts  latest yield / harvest-date estimate of the harvest model (analytics/models/harvest-yield.onnx)
 *                    per growing batch, resolved against the actual harvest when the batch is completed.
 */
const T = ' ENGINE=InnoDB DEFAULT CHARSET=utf8mb4';

const TABLES = [
  { name: 'pest_treatments', ddl: 'CREATE TABLE IF NOT EXISTS pest_treatments (' +
    'id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, treatment_no VARCHAR(40) NOT NULL, scouting_id INT UNSIGNED NULL, ' +
    'greenhouse_id INT UNSIGNED NOT NULL, zone_id INT UNSIGNED NULL, batch_id INT UNSIGNED NULL, pest_code VARCHAR(40) NOT NULL, ' +
    "method VARCHAR(20) NOT NULL DEFAULT 'chemical', material_id INT UNSIGNED NULL, product_name VARCHAR(150) NULL, active_ingredient VARCHAR(150) NULL, " +
    'dose DECIMAL(12,3) NULL, dose_unit VARCHAR(20) NULL, quantity_used DECIMAL(14,3) NULL, water_volume_l DECIMAL(10,1) NULL, area_m2 DECIMAL(10,2) NULL, ' +
    'applied_at DATETIME NOT NULL, operator_id INT UNSIGNED NULL, rei_hours INT NOT NULL DEFAULT 0, phi_days INT NOT NULL DEFAULT 0, ' +
    'rei_until DATETIME NULL, phi_until DATE NULL, temp_c DECIMAL(5,2) NULL, rh_pct DECIMAL(5,2) NULL, weather VARCHAR(120) NULL, ' +
    "climate_source VARCHAR(12) NULL, notes VARCHAR(255) NULL, material_txn_id INT UNSIGNED NULL, severity_before TINYINT NULL, severity_after TINYINT NULL, " +
    "efficacy_pct DECIMAL(5,1) NULL, efficacy_checked_on DATE NULL, efficacy_source VARCHAR(12) NULL, status VARCHAR(12) NOT NULL DEFAULT 'applied', " +
    'demo TINYINT(1) NOT NULL DEFAULT 0, created_by INT UNSIGNED NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, ' +
    'UNIQUE KEY uq_pt_no (treatment_no), KEY idx_pt_gh (greenhouse_id, applied_at), KEY idx_pt_batch (batch_id), KEY idx_pt_pest (pest_code, applied_at), KEY idx_pt_phi (phi_until), KEY idx_pt_rei (rei_until))' + T },
  { name: 'harvest_records', ddl: 'CREATE TABLE IF NOT EXISTS harvest_records (' +
    'id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, harvest_no VARCHAR(40) NOT NULL, batch_id INT UNSIGNED NOT NULL, harvested_on DATE NOT NULL, ' +
    'quantity_kg DECIMAL(12,2) NOT NULL, grade VARCHAR(20) NULL, employee_id INT UNSIGNED NULL, crew_size INT NULL, labour_hours DECIMAL(8,2) NULL, ' +
    'destination VARCHAR(150) NULL, is_final TINYINT(1) NOT NULL DEFAULT 0, phi_override_reason VARCHAR(255) NULL, notes VARCHAR(255) NULL, ' +
    'demo TINYINT(1) NOT NULL DEFAULT 0, created_by INT UNSIGNED NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, ' +
    'UNIQUE KEY uq_hr_no (harvest_no), KEY idx_hr_batch (batch_id, harvested_on), KEY idx_hr_day (harvested_on))' + T },
  { name: 'harvest_forecasts', ddl: 'CREATE TABLE IF NOT EXISTS harvest_forecasts (' +
    'id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, batch_id INT UNSIGNED NOT NULL, model_id INT UNSIGNED NOT NULL, made_on DATE NOT NULL, ' +
    'predicted_kg_m2 DOUBLE NOT NULL, predicted_days DOUBLE NOT NULL, predicted_date DATE NULL, predicted_kg DOUBLE NULL, features TEXT NULL, ' +
    'actual_kg_m2 DOUBLE NULL, actual_days INT NULL, err_kg_m2 DOUBLE NULL, err_days DOUBLE NULL, resolved_at DATETIME NULL, ' +
    'UNIQUE KEY uq_hf (model_id, batch_id), KEY idx_hf_batch (batch_id))' + T }
];

const COLUMNS = [];

module.exports = { TABLES: TABLES, COLUMNS: COLUMNS, T: T };
