'use strict';
/**
 * Local AI tables: daily climate roll-up (features for every model), the scouting log (pest and disease
 * observations, also the labels the pest models learn from), the model registry (every trained version with its
 * metrics, kept for audit and rollback) and stored predictions (compared with the actual outcome for drift checks).
 * Used by migrate.js (existing databases) and kept identical to the AI section of database/schema.sql.
 */
const T = ' ENGINE=InnoDB DEFAULT CHARSET=utf8mb4';
module.exports = [
  { name: 'climate_daily', ddl: 'CREATE TABLE IF NOT EXISTS climate_daily (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, greenhouse_id INT UNSIGNED NOT NULL, day DATE NOT NULL, hours TINYINT NOT NULL DEFAULT 0, ' +
    't_mean DECIMAL(5,2) NULL, t_min DECIMAL(5,2) NULL, t_max DECIMAL(5,2) NULL, rh_mean DECIMAL(5,2) NULL, rh_max DECIMAL(5,2) NULL, light_mean DECIMAL(9,1) NULL, dli DECIMAL(6,2) NULL, soil_mean DECIMAL(5,2) NULL, ' +
    'gdd4 DECIMAL(6,2) NULL, gdd10 DECIMAL(6,2) NULL, h_rh90 TINYINT NULL, h_rh95 TINYINT NULL, h_botrytis TINYINT NULL, h_downy TINYINT NULL, h_powdery TINYINT NULL, h_hot_dry TINYINT NULL, h_hot TINYINT NULL, h_cold TINYINT NULL, ' +
    "source VARCHAR(12) NOT NULL DEFAULT 'measured', updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE KEY uq_cd (greenhouse_id, day), CONSTRAINT fk_cd_gh FOREIGN KEY (greenhouse_id) REFERENCES greenhouses(id) ON DELETE CASCADE)" + T },
  { name: 'scouting_records', ddl: 'CREATE TABLE IF NOT EXISTS scouting_records (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, round_no VARCHAR(40) NOT NULL, greenhouse_id INT UNSIGNED NOT NULL, zone_id INT UNSIGNED NULL, batch_id INT UNSIGNED NULL, ' +
    'observed_on DATE NOT NULL, pest_code VARCHAR(30) NOT NULL, severity TINYINT NOT NULL DEFAULT 0, incidence_pct DECIMAL(5,1) NULL, trap_count INT NULL, notes VARCHAR(255) NULL, action_taken VARCHAR(255) NULL, ' +
    'scout_id INT UNSIGNED NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, KEY idx_sc_gh_day (greenhouse_id, observed_on), KEY idx_sc_pest_day (pest_code, observed_on), KEY idx_sc_round (round_no), ' +
    'CONSTRAINT fk_sc_gh FOREIGN KEY (greenhouse_id) REFERENCES greenhouses(id), CONSTRAINT fk_sc_zone FOREIGN KEY (zone_id) REFERENCES zones(id), CONSTRAINT fk_sc_batch FOREIGN KEY (batch_id) REFERENCES batches(id) ON DELETE SET NULL)' + T },
  { name: 'ml_models', ddl: "CREATE TABLE IF NOT EXISTS ml_models (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, kind VARCHAR(40) NOT NULL, version INT NOT NULL, algorithm VARCHAR(30) NOT NULL, status VARCHAR(12) NOT NULL DEFAULT 'candidate', " +
    "trigger_type VARCHAR(12) NOT NULL DEFAULT 'manual', reason VARCHAR(255) NULL, n_train INT NOT NULL DEFAULT 0, n_test INT NOT NULL DEFAULT 0, metrics MEDIUMTEXT NULL, model MEDIUMTEXT NULL, data_from DATE NULL, data_to DATE NULL, " +
    'demo_data TINYINT(1) NOT NULL DEFAULT 0, trained_by INT UNSIGNED NULL, trained_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, activated_at DATETIME NULL, UNIQUE KEY uq_ml (kind, version), KEY idx_ml_status (kind, status))' + T },
  { name: 'ml_predictions', ddl: 'CREATE TABLE IF NOT EXISTS ml_predictions (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, model_id INT UNSIGNED NOT NULL, kind VARCHAR(40) NOT NULL, batch_id INT UNSIGNED NULL, predicted DOUBLE NOT NULL, low DOUBLE NULL, high DOUBLE NULL, ' +
    'actual DOUBLE NULL, abs_err DOUBLE NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, resolved_at DATETIME NULL, UNIQUE KEY uq_mlp (model_id, batch_id), KEY idx_mlp_kind (kind, resolved_at), ' +
    'CONSTRAINT fk_mlp_model FOREIGN KEY (model_id) REFERENCES ml_models(id) ON DELETE CASCADE, CONSTRAINT fk_mlp_batch FOREIGN KEY (batch_id) REFERENCES batches(id) ON DELETE CASCADE)' + T }
];
