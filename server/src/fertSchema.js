'use strict';
/**
 * Fertilizer recipes and fertigation (EC/pH sensing and dosing) tables.
 * Used by migrate.js (TABLES are created when missing, COLUMNS added when missing).
 *
 *  fert_recipes       one nutrient recipe: targets (EC, pH, tolerances, allowed drain EC margin), supply EC limits for the
 *                     dosing controller, A:B dosing ratio, stock-solution concentration factor and the acid used.
 *  fert_recipe_items  what goes into stock tank A, B or the acid tank: material (inventory) and grams per litre of stock
 *                     (mL per litre for liquid materials).
 *  fert_runs          one row per irrigation run dosed under a recipe: controller mode (model-predictive or PI),
 *                     setpoints, the features and prediction of the root-zone model, averages, end-of-run drain values,
 *                     stock volumes dosed, cost and whether the consumption was booked to inventory.
 *  irrigation_plans.recipe_id / irrigation_runs.recipe_id   the recipe a plan / run uses.
 */
const T = ' ENGINE=InnoDB DEFAULT CHARSET=utf8mb4';
const TABLES = [
  { name: 'fert_recipes', ddl: 'CREATE TABLE IF NOT EXISTS fert_recipes (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, code VARCHAR(40) NOT NULL, name VARCHAR(120) NOT NULL, name_zh VARCHAR(120) NULL, ' +
    'crop_id INT UNSIGNED NULL, stage VARCHAR(60) NULL, target_ec DECIMAL(4,2) NOT NULL, target_ph DECIMAL(4,2) NOT NULL, ec_tol DECIMAL(4,2) NOT NULL DEFAULT 0.30, ph_tol DECIMAL(4,2) NOT NULL DEFAULT 0.30, ' +
    'drain_ec_margin DECIMAL(4,2) NOT NULL DEFAULT 0.50, ec_min DECIMAL(4,2) NULL, ec_max DECIMAL(4,2) NULL, ab_ratio DECIMAL(5,2) NOT NULL DEFAULT 1.00, conc_factor INT NOT NULL DEFAULT 100, ' +
    "acid_type VARCHAR(60) NULL, acid_meq_per_ml DECIMAL(6,3) NOT NULL DEFAULT 1.500, status VARCHAR(12) NOT NULL DEFAULT 'active', demo TINYINT(1) NOT NULL DEFAULT 0, notes VARCHAR(500) NULL, " +
    'created_by INT UNSIGNED NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, ' +
    'UNIQUE KEY uq_fr_code (code), KEY idx_fr_crop (crop_id), CONSTRAINT fk_fr_crop FOREIGN KEY (crop_id) REFERENCES crops(id) ON DELETE SET NULL)' + T },
  { name: 'fert_recipe_items', ddl: "CREATE TABLE IF NOT EXISTS fert_recipe_items (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, recipe_id INT UNSIGNED NOT NULL, tank VARCHAR(5) NOT NULL DEFAULT 'A', " +
    'material_id INT UNSIGNED NOT NULL, amount_per_l DECIMAL(10,3) NOT NULL, sort INT NOT NULL DEFAULT 0, KEY idx_fri_recipe (recipe_id), ' +
    'CONSTRAINT fk_fri_recipe FOREIGN KEY (recipe_id) REFERENCES fert_recipes(id) ON DELETE CASCADE, CONSTRAINT fk_fri_mat FOREIGN KEY (material_id) REFERENCES materials(id))' + T },
  { name: 'fert_runs', ddl: 'CREATE TABLE IF NOT EXISTS fert_runs (run_id INT UNSIGNED NOT NULL PRIMARY KEY, recipe_id INT UNSIGNED NULL, greenhouse_id INT UNSIGNED NOT NULL, ' +
    "mode VARCHAR(12) NOT NULL DEFAULT 'pi', sp_ec DECIMAL(4,2) NULL, sp_ph DECIMAL(4,2) NULL, features VARCHAR(400) NULL, pred_drain_ec DECIMAL(5,2) NULL, pred_drain_ph DECIMAL(4,2) NULL, " +
    'supply_ec_avg DECIMAL(5,2) NULL, supply_ph_avg DECIMAL(4,2) NULL, drain_ec_end DECIMAL(5,2) NULL, drain_ph_end DECIMAL(4,2) NULL, water_l DECIMAL(10,2) NULL, ' +
    'stock_a_l DECIMAL(10,3) NOT NULL DEFAULT 0, stock_b_l DECIMAL(10,3) NOT NULL DEFAULT 0, acid_l DECIMAL(10,3) NOT NULL DEFAULT 0, cost DECIMAL(12,2) NULL, ' +
    "booked TINYINT(1) NOT NULL DEFAULT 0, safe_stop VARCHAR(200) NULL, status VARCHAR(20) NOT NULL DEFAULT 'running', source VARCHAR(12) NOT NULL DEFAULT 'simulated', " +
    'started_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, ended_at DATETIME NULL, KEY idx_fru_gh (greenhouse_id, started_at), ' +
    'CONSTRAINT fk_fru_run FOREIGN KEY (run_id) REFERENCES irrigation_runs(id) ON DELETE CASCADE, CONSTRAINT fk_fru_recipe FOREIGN KEY (recipe_id) REFERENCES fert_recipes(id) ON DELETE SET NULL)' + T }
];
const COLUMNS = [
  // The fertilizer recipe an irrigation plan doses with (NULL: plain nutrient A/B volumes of the plan)
  { table: 'irrigation_plans', column: 'recipe_id', ddl: 'INT UNSIGNED NULL' },
  // The recipe a run was dosed with (copied from the plan, or chosen for a manual run)
  { table: 'irrigation_runs', column: 'recipe_id', ddl: 'INT UNSIGNED NULL' }
];
module.exports = { TABLES: TABLES, COLUMNS: COLUMNS, T: T };
