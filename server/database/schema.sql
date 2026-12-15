-- Greenhouse IIMS (Greenhouse Intelligent Integrated Management System) database schema
-- Target: MySQL 5.6 / InnoDB / utf8mb4. Avoids MySQL 8-only features
-- (no JSON type, CTEs, window functions, CHECK constraints).
-- Indexed VARCHAR columns are <= 191 chars (767-byte index limit with utf8mb4).

SET NAMES utf8mb4;
SET FOREIGN_KEY_CHECKS = 0;

-- ===================== Organization & identity =====================
CREATE TABLE IF NOT EXISTS organizations (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  code VARCHAR(40) NOT NULL UNIQUE,
  name VARCHAR(150) NOT NULL,
  name_zh VARCHAR(150) NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS sites (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  org_id INT UNSIGNED NOT NULL,
  farm_id INT UNSIGNED NULL,
  code VARCHAR(40) NOT NULL UNIQUE,
  name VARCHAR(150) NOT NULL,
  name_zh VARCHAR(150) NULL,
  country VARCHAR(80) NOT NULL,
  region VARCHAR(80) NULL,
  location VARCHAR(150) NULL,
  latitude DECIMAL(9,6) NULL,
  longitude DECIMAL(9,6) NULL,
  timezone VARCHAR(64) NOT NULL DEFAULT 'UTC',
  currency CHAR(3) NOT NULL DEFAULT 'USD',
  unit_system VARCHAR(10) NOT NULL DEFAULT 'metric',
  climate_type VARCHAR(80) NULL,
  is_local TINYINT(1) NOT NULL DEFAULT 1,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_sites_org FOREIGN KEY (org_id) REFERENCES organizations(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS roles (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  code VARCHAR(40) NOT NULL UNIQUE,
  name VARCHAR(80) NOT NULL,
  name_zh VARCHAR(80) NULL,
  description VARCHAR(255) NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS role_permissions (
  role_id INT UNSIGNED NOT NULL,
  permission VARCHAR(80) NOT NULL,
  PRIMARY KEY (role_id, permission),
  CONSTRAINT fk_rp_role FOREIGN KEY (role_id) REFERENCES roles(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS departments (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  site_id INT UNSIGNED NULL,
  code VARCHAR(40) NOT NULL UNIQUE,
  name VARCHAR(120) NOT NULL,
  name_zh VARCHAR(120) NULL,
  CONSTRAINT fk_dept_site FOREIGN KEY (site_id) REFERENCES sites(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS employees (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  code VARCHAR(40) NOT NULL UNIQUE,
  name VARCHAR(120) NOT NULL,
  department_id INT UNSIGNED NULL,
  job_title VARCHAR(120) NULL,
  skills VARCHAR(255) NULL,
  hourly_rate DECIMAL(10,2) NOT NULL DEFAULT 0,
  phone VARCHAR(40) NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'active',
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_emp_dept FOREIGN KEY (department_id) REFERENCES departments(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS users (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  username VARCHAR(60) NOT NULL UNIQUE,
  password_hash VARCHAR(255) NOT NULL,
  display_name VARCHAR(120) NOT NULL,
  email VARCHAR(150) NULL,
  role_id INT UNSIGNED NOT NULL,
  site_id INT UNSIGNED NULL,
  employee_id INT UNSIGNED NULL,
  language ENUM('en','zh') NOT NULL DEFAULT 'en',
  theme VARCHAR(10) NOT NULL DEFAULT 'dark',
  unit_system VARCHAR(10) NOT NULL DEFAULT 'metric',
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  failed_logins INT NOT NULL DEFAULT 0,
  locked_until DATETIME NULL,
  password_changed_at DATETIME NULL,
  last_login_at DATETIME NULL,
  token_version INT NOT NULL DEFAULT 0,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_users_role FOREIGN KEY (role_id) REFERENCES roles(id),
  CONSTRAINT fk_users_site FOREIGN KEY (site_id) REFERENCES sites(id),
  CONSTRAINT fk_users_emp FOREIGN KEY (employee_id) REFERENCES employees(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS audit_logs (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id INT UNSIGNED NULL,
  username VARCHAR(60) NULL,
  action VARCHAR(40) NOT NULL,
  entity VARCHAR(60) NOT NULL,
  entity_id VARCHAR(60) NULL,
  details TEXT NULL,
  ip VARCHAR(64) NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_audit_time (created_at),
  KEY idx_audit_entity (entity, entity_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS security_events (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  event_type VARCHAR(40) NOT NULL,
  username VARCHAR(60) NULL,
  ip VARCHAR(64) NULL,
  details VARCHAR(255) NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_sec_time (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Face sign-in templates: 128-value face descriptors (not images), enrolled by the user after a password check.
CREATE TABLE IF NOT EXISTS user_faces (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id INT UNSIGNED NOT NULL,
  descriptor TEXT NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_face_user (user_id),
  CONSTRAINT fk_face_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- One-time password recovery codes (scrypt hashes; the codes are shown once to the user).
CREATE TABLE IF NOT EXISTS user_recovery_codes (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id INT UNSIGNED NOT NULL,
  code_hash VARCHAR(255) NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  used_at DATETIME NULL,
  KEY idx_rec_user (user_id),
  CONSTRAINT fk_rec_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS settings (
  skey VARCHAR(100) NOT NULL PRIMARY KEY,
  svalue TEXT NULL,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- ===================== Facilities =====================
CREATE TABLE IF NOT EXISTS climate_profiles (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  code VARCHAR(60) NOT NULL UNIQUE,
  name VARCHAR(150) NOT NULL,
  name_zh VARCHAR(150) NULL,
  country VARCHAR(80) NULL,
  location VARCHAR(120) NULL,
  climate_type VARCHAR(80) NULL,
  structure_type VARCHAR(80) NULL,
  season VARCHAR(20) NOT NULL DEFAULT 'all',
  crop_id INT UNSIGNED NULL,
  growth_stage VARCHAR(60) NULL,
  temp_min DECIMAL(5,2) NOT NULL,
  temp_max DECIMAL(5,2) NOT NULL,
  hum_min DECIMAL(5,2) NOT NULL,
  hum_max DECIMAL(5,2) NOT NULL,
  co2_min INT NOT NULL DEFAULT 400,
  co2_max INT NOT NULL DEFAULT 800,
  light_min INT NOT NULL DEFAULT 0,
  light_max INT NOT NULL DEFAULT 60000,
  frost_protect_temp DECIMAL(5,2) NULL,
  notes TEXT NULL,
  is_verified TINYINT(1) NOT NULL DEFAULT 0,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS greenhouses (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  site_id INT UNSIGNED NOT NULL,
  code VARCHAR(40) NOT NULL UNIQUE,
  name VARCHAR(120) NOT NULL,
  name_zh VARCHAR(120) NULL,
  structure_type VARCHAR(80) NOT NULL DEFAULT 'multi-span glass',
  length_m DECIMAL(8,2) NOT NULL DEFAULT 80,
  width_m DECIMAL(8,2) NOT NULL DEFAULT 40,
  height_m DECIMAL(6,2) NOT NULL DEFAULT 6,
  area_m2 DECIMAL(10,2) NOT NULL DEFAULT 3200,
  status VARCHAR(20) NOT NULL DEFAULT 'normal',
  control_mode VARCHAR(20) NOT NULL DEFAULT 'auto',
  irrigation_mode VARCHAR(20) NOT NULL DEFAULT 'auto',
  climate_profile_id INT UNSIGNED NULL,
  snow_load_limit_kpa DECIMAL(6,2) NULL,
  site_x_m DECIMAL(9,2) NULL,
  site_y_m DECIMAL(9,2) NULL,
  site_rotation_deg DECIMAL(5,1) NOT NULL DEFAULT 0,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_gh_site FOREIGN KEY (site_id) REFERENCES sites(id),
  CONSTRAINT fk_gh_profile FOREIGN KEY (climate_profile_id) REFERENCES climate_profiles(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS zones (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  greenhouse_id INT UNSIGNED NOT NULL,
  code VARCHAR(40) NOT NULL,
  name VARCHAR(120) NOT NULL,
  zone_type VARCHAR(30) NOT NULL DEFAULT 'production',
  area_m2 DECIMAL(10,2) NOT NULL DEFAULT 0,
  UNIQUE KEY uq_zone (greenhouse_id, code),
  CONSTRAINT fk_zone_gh FOREIGN KEY (greenhouse_id) REFERENCES greenhouses(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- ===================== Crops =====================
CREATE TABLE IF NOT EXISTS crops (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  code VARCHAR(40) NOT NULL UNIQUE,
  name_en VARCHAR(120) NOT NULL,
  name_zh VARCHAR(120) NULL,
  category VARCHAR(40) NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'active',
  temp_min DECIMAL(5,2) NULL, temp_max DECIMAL(5,2) NULL,
  hum_min DECIMAL(5,2) NULL, hum_max DECIMAL(5,2) NULL,
  light_min INT NULL, light_max INT NULL,
  ec_min DECIMAL(5,2) NULL, ec_max DECIMAL(5,2) NULL,
  irrigation_per_day VARCHAR(40) NULL,
  cycle_days_min INT NULL, cycle_days_max INT NULL,
  germination_requirements TEXT NULL,
  production_method VARCHAR(120) NULL,
  harvest_conditions TEXT NULL,
  notes TEXT NULL,
  plant_form VARCHAR(20) NULL,
  growing_system VARCHAR(20) NULL,
  soil_moisture_min DECIMAL(5,2) NULL,
  soil_moisture_max DECIMAL(5,2) NULL,
  dli_target DECIMAL(5,2) NULL, photoperiod_h DECIMAL(4,1) NULL,
  co2_min INT NULL, co2_max INT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS growth_stages (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  crop_id INT UNSIGNED NOT NULL,
  seq INT NOT NULL,
  name VARCHAR(80) NOT NULL,
  name_zh VARCHAR(80) NULL,
  day_start INT NOT NULL,
  day_end INT NOT NULL,
  temp_min DECIMAL(5,2) NULL, temp_max DECIMAL(5,2) NULL,
  hum_min DECIMAL(5,2) NULL, hum_max DECIMAL(5,2) NULL,
  dli_target DECIMAL(5,2) NULL, photoperiod_h DECIMAL(4,1) NULL,
  co2_min INT NULL, co2_max INT NULL,
  notes VARCHAR(255) NULL,
  UNIQUE KEY uq_stage (crop_id, seq),
  CONSTRAINT fk_stage_crop FOREIGN KEY (crop_id) REFERENCES crops(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS suppliers (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  code VARCHAR(40) NOT NULL UNIQUE,
  name VARCHAR(150) NOT NULL,
  supplier_type VARCHAR(40) NOT NULL DEFAULT 'materials',
  contact VARCHAR(120) NULL,
  phone VARCHAR(40) NULL,
  country VARCHAR(80) NULL,
  quality_rating DECIMAL(3,1) NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'active',
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS varieties (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  crop_id INT UNSIGNED NOT NULL,
  code VARCHAR(40) NOT NULL UNIQUE,
  name VARCHAR(120) NOT NULL,
  name_zh VARCHAR(120) NULL,
  supplier_id INT UNSIGNED NULL,
  tray_spec VARCHAR(60) NULL,
  seed_rate_g_per_tray DECIMAL(8,2) NULL,
  germination_rate_min DECIMAL(5,2) NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'active',
  notes VARCHAR(255) NULL,
  CONSTRAINT fk_var_crop FOREIGN KEY (crop_id) REFERENCES crops(id),
  CONSTRAINT fk_var_sup FOREIGN KEY (supplier_id) REFERENCES suppliers(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- ===================== Inventory =====================
CREATE TABLE IF NOT EXISTS material_categories (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  code VARCHAR(40) NOT NULL UNIQUE,
  name VARCHAR(80) NOT NULL,
  name_zh VARCHAR(80) NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS materials (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  code VARCHAR(40) NOT NULL UNIQUE,
  name VARCHAR(150) NOT NULL,
  name_zh VARCHAR(150) NULL,
  category_id INT UNSIGNED NOT NULL,
  unit VARCHAR(20) NOT NULL,
  current_stock DECIMAL(14,3) NOT NULL DEFAULT 0,
  min_stock DECIMAL(14,3) NOT NULL DEFAULT 0,
  unit_cost DECIMAL(12,4) NOT NULL DEFAULT 0,
  supplier_id INT UNSIGNED NULL,
  expiry_date DATE NULL,
  storage_location VARCHAR(80) NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'active',
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_mat_cat FOREIGN KEY (category_id) REFERENCES material_categories(id),
  CONSTRAINT fk_mat_sup FOREIGN KEY (supplier_id) REFERENCES suppliers(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- ===================== Production =====================
CREATE TABLE IF NOT EXISTS production_orders (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  order_no VARCHAR(40) NOT NULL UNIQUE,
  crop_id INT UNSIGNED NOT NULL,
  variety_id INT UNSIGNED NULL,
  greenhouse_id INT UNSIGNED NOT NULL,
  zone_id INT UNSIGNED NULL,
  quantity DECIMAL(12,2) NOT NULL,
  unit VARCHAR(20) NOT NULL DEFAULT 'trays',
  completed_qty DECIMAL(12,2) NOT NULL DEFAULT 0,
  plan_start DATE NOT NULL,
  plan_end DATE NOT NULL,
  actual_start DATETIME NULL,
  actual_end DATETIME NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'planned',
  priority VARCHAR(10) NOT NULL DEFAULT 'normal',
  customer VARCHAR(120) NULL,
  sales_order_id INT UNSIGNED NULL,
  notes TEXT NULL,
  created_by INT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_po_status (status),
  KEY idx_po_so (sales_order_id),
  CONSTRAINT fk_po_crop FOREIGN KEY (crop_id) REFERENCES crops(id),
  CONSTRAINT fk_po_var FOREIGN KEY (variety_id) REFERENCES varieties(id),
  CONSTRAINT fk_po_gh FOREIGN KEY (greenhouse_id) REFERENCES greenhouses(id),
  CONSTRAINT fk_po_zone FOREIGN KEY (zone_id) REFERENCES zones(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Bill of materials per crop: quantity of each material consumed per unit of a production order (ERP -> MES material planning)
CREATE TABLE IF NOT EXISTS crop_materials (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  crop_id INT UNSIGNED NOT NULL,
  material_id INT UNSIGNED NOT NULL,
  unit VARCHAR(20) NOT NULL DEFAULT 'trays',
  qty_per_unit DECIMAL(14,5) NOT NULL,
  notes VARCHAR(255) NULL,
  UNIQUE KEY uq_crop_mat (crop_id, material_id, unit),
  CONSTRAINT fk_cm_crop FOREIGN KEY (crop_id) REFERENCES crops(id) ON DELETE CASCADE,
  CONSTRAINT fk_cm_mat FOREIGN KEY (material_id) REFERENCES materials(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS batches (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  batch_no VARCHAR(40) NOT NULL UNIQUE,
  production_order_id INT UNSIGNED NULL,
  crop_id INT UNSIGNED NOT NULL,
  variety_id INT UNSIGNED NULL,
  greenhouse_id INT UNSIGNED NOT NULL,
  zone_id INT UNSIGNED NULL,
  seed_material_id INT UNSIGNED NULL,
  seed_lot VARCHAR(60) NULL,
  supplier_id INT UNSIGNED NULL,
  start_date DATE NOT NULL,
  harvest_date DATE NULL,
  quantity DECIMAL(12,2) NOT NULL DEFAULT 0,
  unit VARCHAR(20) NOT NULL DEFAULT 'trays',
  area_m2 DECIMAL(10,2) NULL,
  yield_kg DECIMAL(12,2) NULL,
  quality_grade VARCHAR(20) NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'in_progress',
  dispatch_destination VARCHAR(150) NULL,
  dispatched_at DATETIME NULL,
  climate_score DECIMAL(5,1) NULL,
  climate_status VARCHAR(12) NULL,
  climate_alarms INT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_batch_status (status),
  CONSTRAINT fk_b_po FOREIGN KEY (production_order_id) REFERENCES production_orders(id),
  CONSTRAINT fk_b_crop FOREIGN KEY (crop_id) REFERENCES crops(id),
  CONSTRAINT fk_b_var FOREIGN KEY (variety_id) REFERENCES varieties(id),
  CONSTRAINT fk_b_gh FOREIGN KEY (greenhouse_id) REFERENCES greenhouses(id),
  CONSTRAINT fk_b_zone FOREIGN KEY (zone_id) REFERENCES zones(id),
  CONSTRAINT fk_b_seed FOREIGN KEY (seed_material_id) REFERENCES materials(id),
  CONSTRAINT fk_b_sup FOREIGN KEY (supplier_id) REFERENCES suppliers(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS batch_events (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  batch_id INT UNSIGNED NOT NULL,
  stage VARCHAR(30) NOT NULL,
  description VARCHAR(255) NULL,
  employee_id INT UNSIGNED NULL,
  device_id INT UNSIGNED NULL,
  occurred_at DATETIME NOT NULL,
  KEY idx_be_batch (batch_id, occurred_at),
  CONSTRAINT fk_be_batch FOREIGN KEY (batch_id) REFERENCES batches(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS material_transactions (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  material_id INT UNSIGNED NOT NULL,
  txn_type VARCHAR(20) NOT NULL,
  quantity DECIMAL(14,3) NOT NULL,
  unit_cost DECIMAL(12,4) NULL,
  lot_no VARCHAR(60) NULL,
  production_order_id INT UNSIGNED NULL,
  batch_id INT UNSIGNED NULL,
  supplier_id INT UNSIGNED NULL,
  notes VARCHAR(255) NULL,
  user_id INT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_mt_time (created_at),
  KEY idx_mt_mat (material_id),
  CONSTRAINT fk_mt_mat FOREIGN KEY (material_id) REFERENCES materials(id),
  CONSTRAINT fk_mt_po FOREIGN KEY (production_order_id) REFERENCES production_orders(id),
  CONSTRAINT fk_mt_batch FOREIGN KEY (batch_id) REFERENCES batches(id),
  CONSTRAINT fk_mt_sup FOREIGN KEY (supplier_id) REFERENCES suppliers(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS operation_tasks (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  task_no VARCHAR(40) NOT NULL UNIQUE,
  task_type VARCHAR(40) NOT NULL,
  title VARCHAR(150) NOT NULL,
  production_order_id INT UNSIGNED NULL,
  batch_id INT UNSIGNED NULL,
  greenhouse_id INT UNSIGNED NOT NULL,
  zone_id INT UNSIGNED NULL,
  employee_id INT UNSIGNED NULL,
  plan_start DATETIME NOT NULL,
  plan_end DATETIME NOT NULL,
  actual_start DATETIME NULL,
  actual_end DATETIME NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'pending',
  labor_hours DECIMAL(8,2) NULL,
  notes VARCHAR(255) NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_task_plan (plan_start),
  CONSTRAINT fk_task_po FOREIGN KEY (production_order_id) REFERENCES production_orders(id),
  CONSTRAINT fk_task_batch FOREIGN KEY (batch_id) REFERENCES batches(id),
  CONSTRAINT fk_task_gh FOREIGN KEY (greenhouse_id) REFERENCES greenhouses(id),
  CONSTRAINT fk_task_zone FOREIGN KEY (zone_id) REFERENCES zones(id),
  CONSTRAINT fk_task_emp FOREIGN KEY (employee_id) REFERENCES employees(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- ===================== Quality =====================
CREATE TABLE IF NOT EXISTS quality_standards (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  crop_id INT UNSIGNED NULL,
  parameter VARCHAR(60) NOT NULL,
  spec_min DECIMAL(10,3) NULL,
  spec_max DECIMAL(10,3) NULL,
  unit VARCHAR(20) NULL,
  CONSTRAINT fk_qs_crop FOREIGN KEY (crop_id) REFERENCES crops(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS quality_inspections (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  inspection_no VARCHAR(40) NOT NULL UNIQUE,
  inspection_type VARCHAR(30) NOT NULL,
  batch_id INT UNSIGNED NULL,
  material_id INT UNSIGNED NULL,
  inspector_id INT UNSIGNED NULL,
  inspected_at DATETIME NOT NULL,
  result VARCHAR(20) NOT NULL DEFAULT 'pending',
  notes VARCHAR(255) NULL,
  KEY idx_qi_time (inspected_at),
  CONSTRAINT fk_qi_batch FOREIGN KEY (batch_id) REFERENCES batches(id),
  CONSTRAINT fk_qi_mat FOREIGN KEY (material_id) REFERENCES materials(id),
  CONSTRAINT fk_qi_emp FOREIGN KEY (inspector_id) REFERENCES employees(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS quality_results (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  inspection_id INT UNSIGNED NOT NULL,
  parameter VARCHAR(60) NOT NULL,
  value DECIMAL(12,3) NOT NULL,
  unit VARCHAR(20) NULL,
  spec_min DECIMAL(10,3) NULL,
  spec_max DECIMAL(10,3) NULL,
  passed TINYINT(1) NOT NULL,
  CONSTRAINT fk_qr_insp FOREIGN KEY (inspection_id) REFERENCES quality_inspections(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS ncrs (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  ncr_no VARCHAR(40) NOT NULL UNIQUE,
  batch_id INT UNSIGNED NULL,
  inspection_id INT UNSIGNED NULL,
  description VARCHAR(255) NOT NULL,
  severity VARCHAR(20) NOT NULL DEFAULT 'minor',
  status VARCHAR(20) NOT NULL DEFAULT 'open',
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  closed_at DATETIME NULL,
  CONSTRAINT fk_ncr_batch FOREIGN KEY (batch_id) REFERENCES batches(id),
  CONSTRAINT fk_ncr_insp FOREIGN KEY (inspection_id) REFERENCES quality_inspections(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS capas (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  capa_no VARCHAR(40) NOT NULL UNIQUE,
  ncr_id INT UNSIGNED NULL,
  action_type VARCHAR(20) NOT NULL DEFAULT 'corrective',
  description VARCHAR(255) NOT NULL,
  owner_id INT UNSIGNED NULL,
  due_date DATE NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'open',
  completed_at DATETIME NULL,
  CONSTRAINT fk_capa_ncr FOREIGN KEY (ncr_id) REFERENCES ncrs(id),
  CONSTRAINT fk_capa_owner FOREIGN KEY (owner_id) REFERENCES employees(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- ===================== CPS: devices & data =====================
CREATE TABLE IF NOT EXISTS devices (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  code VARCHAR(40) NOT NULL UNIQUE,
  name VARCHAR(120) NOT NULL,
  device_type VARCHAR(20) NOT NULL,
  subtype VARCHAR(40) NOT NULL,
  greenhouse_id INT UNSIGNED NULL,
  zone_id INT UNSIGNED NULL,
  manufacturer VARCHAR(80) NULL,
  model VARCHAR(80) NULL,
  serial_no VARCHAR(80) NULL,
  protocol VARCHAR(20) NOT NULL DEFAULT 'simulated',
  address VARCHAR(120) NULL,
  register_map TEXT NULL,
  ip_address VARCHAR(64) NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'offline',
  state VARCHAR(40) NULL,
  last_seen_at DATETIME NULL,
  install_date DATE NULL,
  operating_hours DECIMAL(12,2) NOT NULL DEFAULT 0,
  calibration_due DATE NULL,
  pos_x DECIMAL(8,2) NULL, pos_y DECIMAL(8,2) NULL, pos_z DECIMAL(8,2) NULL,
  api_key_hash VARCHAR(255) NULL,
  is_critical TINYINT(1) NOT NULL DEFAULT 0,
  valid_ranges TEXT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_dev_gh (greenhouse_id),
  CONSTRAINT fk_dev_gh FOREIGN KEY (greenhouse_id) REFERENCES greenhouses(id),
  CONSTRAINT fk_dev_zone FOREIGN KEY (zone_id) REFERENCES zones(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS sensor_readings (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  device_id INT UNSIGNED NOT NULL,
  greenhouse_id INT UNSIGNED NULL,
  metric VARCHAR(30) NOT NULL,
  value DOUBLE NOT NULL,
  unit VARCHAR(16) NOT NULL,
  quality VARCHAR(12) NOT NULL DEFAULT 'good',
  source VARCHAR(12) NOT NULL DEFAULT 'measured',
  recorded_at DATETIME NOT NULL,
  KEY idx_sr_gh_metric_time (greenhouse_id, metric, recorded_at),
  KEY idx_sr_dev_time (device_id, recorded_at),
  KEY idx_sr_time (recorded_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS sensor_latest (
  device_id INT UNSIGNED NOT NULL,
  metric VARCHAR(30) NOT NULL,
  greenhouse_id INT UNSIGNED NULL,
  value DOUBLE NOT NULL,
  unit VARCHAR(16) NOT NULL,
  quality VARCHAR(12) NOT NULL,
  source VARCHAR(12) NOT NULL,
  recorded_at DATETIME NOT NULL,
  PRIMARY KEY (device_id, metric),
  KEY idx_sl_gh (greenhouse_id, metric)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS device_commands (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  device_id INT UNSIGNED NOT NULL,
  command VARCHAR(30) NOT NULL,
  value VARCHAR(40) NULL,
  origin VARCHAR(20) NOT NULL,
  requested_by INT UNSIGNED NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'pending',
  reason VARCHAR(255) NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  completed_at DATETIME NULL,
  KEY idx_dc_dev (device_id, created_at),
  CONSTRAINT fk_dc_dev FOREIGN KEY (device_id) REFERENCES devices(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS automation_rules (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  greenhouse_id INT UNSIGNED NOT NULL,
  name VARCHAR(150) NOT NULL,
  metric VARCHAR(30) NOT NULL,
  operator VARCHAR(2) NOT NULL,
  threshold DOUBLE NOT NULL,
  hysteresis DOUBLE NOT NULL DEFAULT 0.5,
  target_subtype VARCHAR(40) NOT NULL,
  command VARCHAR(30) NOT NULL,
  command_value VARCHAR(40) NULL,
  enabled TINYINT(1) NOT NULL DEFAULT 1,
  priority INT NOT NULL DEFAULT 10,
  track_target VARCHAR(12) NULL,
  track_offset DECIMAL(6,2) NOT NULL DEFAULT 0,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_ar_gh FOREIGN KEY (greenhouse_id) REFERENCES greenhouses(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- ===================== Alarms & events =====================
CREATE TABLE IF NOT EXISTS alarm_rules (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  greenhouse_id INT UNSIGNED NULL,
  metric VARCHAR(30) NOT NULL,
  operator VARCHAR(2) NOT NULL,
  threshold DOUBLE NOT NULL,
  level VARCHAR(10) NOT NULL,
  message_en VARCHAR(150) NOT NULL,
  message_zh VARCHAR(150) NULL,
  enabled TINYINT(1) NOT NULL DEFAULT 1,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_alr_gh FOREIGN KEY (greenhouse_id) REFERENCES greenhouses(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS alarms (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  rule_id INT UNSIGNED NULL,
  alarm_key VARCHAR(120) NOT NULL,
  greenhouse_id INT UNSIGNED NULL,
  device_id INT UNSIGNED NULL,
  level VARCHAR(10) NOT NULL,
  metric VARCHAR(30) NULL,
  value DOUBLE NULL,
  message_en VARCHAR(200) NOT NULL,
  message_zh VARCHAR(200) NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'active',
  raised_at DATETIME NOT NULL,
  acknowledged_at DATETIME NULL,
  acknowledged_by INT UNSIGNED NULL,
  cleared_at DATETIME NULL,
  KEY idx_alarm_status (status, raised_at),
  KEY idx_alarm_key (alarm_key, status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS events (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  greenhouse_id INT UNSIGNED NULL,
  device_id INT UNSIGNED NULL,
  category VARCHAR(30) NOT NULL,
  severity VARCHAR(10) NOT NULL DEFAULT 'info',
  message_en VARCHAR(255) NOT NULL,
  message_zh VARCHAR(255) NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_ev_time (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- ===================== Irrigation =====================
CREATE TABLE IF NOT EXISTS irrigation_plans (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  greenhouse_id INT UNSIGNED NOT NULL,
  zone_id INT UNSIGNED NOT NULL,
  crop_label VARCHAR(120) NULL,
  start_time TIME NOT NULL,
  duration_min INT NOT NULL,
  flow_l_per_min DECIMAL(8,2) NOT NULL DEFAULT 20,
  nutrient_a_l DECIMAL(8,2) NOT NULL DEFAULT 0,
  nutrient_b_l DECIMAL(8,2) NOT NULL DEFAULT 0,
  enabled TINYINT(1) NOT NULL DEFAULT 1,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_ip_gh FOREIGN KEY (greenhouse_id) REFERENCES greenhouses(id) ON DELETE CASCADE,
  CONSTRAINT fk_ip_zone FOREIGN KEY (zone_id) REFERENCES zones(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS irrigation_runs (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  plan_id INT UNSIGNED NULL,
  greenhouse_id INT UNSIGNED NOT NULL,
  zone_id INT UNSIGNED NOT NULL,
  run_date DATE NOT NULL,
  trigger_type VARCHAR(20) NOT NULL,
  planned_duration_min INT NOT NULL,
  started_at DATETIME NULL,
  ended_at DATETIME NULL,
  water_l DECIMAL(10,2) NOT NULL DEFAULT 0,
  nutrient_a_l DECIMAL(8,2) NOT NULL DEFAULT 0,
  nutrient_b_l DECIMAL(8,2) NOT NULL DEFAULT 0,
  status VARCHAR(20) NOT NULL DEFAULT 'scheduled',
  abort_reason VARCHAR(200) NULL,
  decision VARCHAR(255) NULL,
  source VARCHAR(12) NOT NULL DEFAULT 'simulated',
  UNIQUE KEY uq_run_plan_day (plan_id, run_date),
  KEY idx_run_date (run_date),
  CONSTRAINT fk_ir_plan FOREIGN KEY (plan_id) REFERENCES irrigation_plans(id) ON DELETE SET NULL,
  CONSTRAINT fk_ir_gh FOREIGN KEY (greenhouse_id) REFERENCES greenhouses(id),
  CONSTRAINT fk_ir_zone FOREIGN KEY (zone_id) REFERENCES zones(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Daily resource ledger (water / energy / nutrient / heating) per greenhouse
CREATE TABLE IF NOT EXISTS resource_usage (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  greenhouse_id INT UNSIGNED NOT NULL,
  usage_date DATE NOT NULL,
  resource VARCHAR(20) NOT NULL,
  amount DECIMAL(14,3) NOT NULL DEFAULT 0,
  unit VARCHAR(10) NOT NULL,
  source VARCHAR(12) NOT NULL DEFAULT 'measured',
  UNIQUE KEY uq_ru (greenhouse_id, usage_date, resource),
  CONSTRAINT fk_ru_gh FOREIGN KEY (greenhouse_id) REFERENCES greenhouses(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- ===================== Maintenance =====================
CREATE TABLE IF NOT EXISTS maintenance_orders (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  wo_no VARCHAR(40) NOT NULL UNIQUE,
  device_id INT UNSIGNED NOT NULL,
  issue VARCHAR(200) NOT NULL,
  mtype VARCHAR(4) NOT NULL DEFAULT 'CM',
  priority VARCHAR(10) NOT NULL DEFAULT 'medium',
  status VARCHAR(20) NOT NULL DEFAULT 'open',
  technician_id INT UNSIGNED NULL,
  scheduled_date DATE NULL,
  started_at DATETIME NULL,
  completed_at DATETIME NULL,
  downtime_hours DECIMAL(8,2) NOT NULL DEFAULT 0,
  cost DECIMAL(12,2) NOT NULL DEFAULT 0,
  notes VARCHAR(255) NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_mo_dev FOREIGN KEY (device_id) REFERENCES devices(id),
  CONSTRAINT fk_mo_tech FOREIGN KEY (technician_id) REFERENCES employees(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS pm_plans (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  device_id INT UNSIGNED NOT NULL,
  task VARCHAR(150) NOT NULL,
  interval_days INT NULL,
  interval_hours INT NULL,
  last_done DATE NULL,
  next_due DATE NOT NULL,
  enabled TINYINT(1) NOT NULL DEFAULT 1,
  CONSTRAINT fk_pm_dev FOREIGN KEY (device_id) REFERENCES devices(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS calibration_records (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  device_id INT UNSIGNED NOT NULL,
  calibrated_at DATE NOT NULL,
  technician_id INT UNSIGNED NULL,
  reference_value DOUBLE NULL,
  measured_value DOUBLE NULL,
  result VARCHAR(20) NOT NULL,
  next_due DATE NULL,
  notes VARCHAR(255) NULL,
  CONSTRAINT fk_cal_dev FOREIGN KEY (device_id) REFERENCES devices(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- ===================== Reports & sync =====================
CREATE TABLE IF NOT EXISTS reports (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(150) NOT NULL,
  report_type VARCHAR(30) NOT NULL,
  period_start DATE NOT NULL,
  period_end DATE NOT NULL,
  format VARCHAR(10) NOT NULL,
  file_name VARCHAR(191) NOT NULL,
  language ENUM('en','zh') NOT NULL DEFAULT 'en',
  generated_by INT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS backups (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  file_name VARCHAR(191) NOT NULL,
  size_bytes BIGINT NOT NULL DEFAULT 0,
  sha256 CHAR(64) NULL,
  status VARCHAR(20) NOT NULL,
  message VARCHAR(255) NULL,
  created_by INT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS sync_logs (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  site_code VARCHAR(40) NOT NULL,
  direction VARCHAR(10) NOT NULL,
  entity VARCHAR(60) NOT NULL,
  records INT NOT NULL DEFAULT 0,
  status VARCHAR(20) NOT NULL,
  message VARCHAR(255) NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- ===================== ERP: sales, purchasing, finance, HR & payroll =====================
-- Kept identical to backend/src/erpSchema.js (which migrate.js applies to existing databases).
CREATE TABLE IF NOT EXISTS customers (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  code VARCHAR(40) NOT NULL UNIQUE,
  name VARCHAR(150) NOT NULL,
  name_zh VARCHAR(150) NULL,
  customer_type VARCHAR(20) NOT NULL DEFAULT 'wholesale',
  contact VARCHAR(120) NULL,
  phone VARCHAR(40) NULL,
  email VARCHAR(150) NULL,
  address VARCHAR(255) NULL,
  country VARCHAR(80) NULL,
  credit_limit DECIMAL(14,2) NOT NULL DEFAULT 0,
  payment_terms_days INT NOT NULL DEFAULT 30,
  status VARCHAR(20) NOT NULL DEFAULT 'active',
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS sales_orders (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  so_no VARCHAR(40) NOT NULL UNIQUE,
  customer_id INT UNSIGNED NOT NULL,
  order_date DATE NOT NULL,
  delivery_date DATE NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'draft',
  tax_rate DECIMAL(5,2) NOT NULL DEFAULT 0,
  subtotal DECIMAL(14,2) NOT NULL DEFAULT 0,
  tax_amount DECIMAL(14,2) NOT NULL DEFAULT 0,
  total DECIMAL(14,2) NOT NULL DEFAULT 0,
  delivered_at DATETIME NULL,
  notes VARCHAR(500) NULL,
  created_by INT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_so_status (status),
  KEY idx_so_date (order_date),
  CONSTRAINT fk_so_cust FOREIGN KEY (customer_id) REFERENCES customers(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS sales_order_lines (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  sales_order_id INT UNSIGNED NOT NULL,
  crop_id INT UNSIGNED NULL,
  batch_id INT UNSIGNED NULL,
  description VARCHAR(200) NOT NULL,
  quantity DECIMAL(14,3) NOT NULL,
  unit VARCHAR(20) NOT NULL DEFAULT 'kg',
  unit_price DECIMAL(12,4) NOT NULL DEFAULT 0,
  amount DECIMAL(14,2) NOT NULL DEFAULT 0,
  KEY idx_sol_so (sales_order_id),
  KEY idx_sol_batch (batch_id),
  CONSTRAINT fk_sol_so FOREIGN KEY (sales_order_id) REFERENCES sales_orders(id) ON DELETE CASCADE,
  CONSTRAINT fk_sol_crop FOREIGN KEY (crop_id) REFERENCES crops(id),
  CONSTRAINT fk_sol_batch FOREIGN KEY (batch_id) REFERENCES batches(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS purchase_orders (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  po_no VARCHAR(40) NOT NULL UNIQUE,
  supplier_id INT UNSIGNED NOT NULL,
  order_date DATE NOT NULL,
  expected_date DATE NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'draft',
  tax_rate DECIMAL(5,2) NOT NULL DEFAULT 0,
  subtotal DECIMAL(14,2) NOT NULL DEFAULT 0,
  tax_amount DECIMAL(14,2) NOT NULL DEFAULT 0,
  total DECIMAL(14,2) NOT NULL DEFAULT 0,
  notes VARCHAR(500) NULL,
  created_by INT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_pur_status (status),
  KEY idx_pur_date (order_date),
  CONSTRAINT fk_pur_sup FOREIGN KEY (supplier_id) REFERENCES suppliers(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS purchase_order_lines (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  purchase_order_id INT UNSIGNED NOT NULL,
  material_id INT UNSIGNED NOT NULL,
  description VARCHAR(200) NULL,
  quantity DECIMAL(14,3) NOT NULL,
  unit_price DECIMAL(12,4) NOT NULL DEFAULT 0,
  amount DECIMAL(14,2) NOT NULL DEFAULT 0,
  received_qty DECIMAL(14,3) NOT NULL DEFAULT 0,
  KEY idx_pol_po (purchase_order_id),
  CONSTRAINT fk_pol_po FOREIGN KEY (purchase_order_id) REFERENCES purchase_orders(id) ON DELETE CASCADE,
  CONSTRAINT fk_pol_mat FOREIGN KEY (material_id) REFERENCES materials(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS goods_receipts (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  gr_no VARCHAR(40) NOT NULL UNIQUE,
  purchase_order_id INT UNSIGNED NOT NULL,
  po_line_id INT UNSIGNED NOT NULL,
  material_id INT UNSIGNED NOT NULL,
  quantity DECIMAL(14,3) NOT NULL,
  unit_cost DECIMAL(12,4) NOT NULL DEFAULT 0,
  lot_no VARCHAR(60) NULL,
  material_txn_id INT UNSIGNED NULL,
  user_id INT UNSIGNED NULL,
  received_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_gr_po (purchase_order_id),
  CONSTRAINT fk_gr_po FOREIGN KEY (purchase_order_id) REFERENCES purchase_orders(id),
  CONSTRAINT fk_gr_line FOREIGN KEY (po_line_id) REFERENCES purchase_order_lines(id),
  CONSTRAINT fk_gr_mat FOREIGN KEY (material_id) REFERENCES materials(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS invoices (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  inv_no VARCHAR(40) NOT NULL UNIQUE,
  kind VARCHAR(2) NOT NULL,
  customer_id INT UNSIGNED NULL,
  supplier_id INT UNSIGNED NULL,
  sales_order_id INT UNSIGNED NULL,
  purchase_order_id INT UNSIGNED NULL,
  issue_date DATE NOT NULL,
  due_date DATE NOT NULL,
  subtotal DECIMAL(14,2) NOT NULL DEFAULT 0,
  tax_amount DECIMAL(14,2) NOT NULL DEFAULT 0,
  total DECIMAL(14,2) NOT NULL DEFAULT 0,
  paid_amount DECIMAL(14,2) NOT NULL DEFAULT 0,
  status VARCHAR(20) NOT NULL DEFAULT 'open',
  notes VARCHAR(500) NULL,
  created_by INT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_inv_kind (kind, status),
  KEY idx_inv_issue (issue_date),
  KEY idx_inv_due (due_date),
  CONSTRAINT fk_inv_cust FOREIGN KEY (customer_id) REFERENCES customers(id),
  CONSTRAINT fk_inv_sup FOREIGN KEY (supplier_id) REFERENCES suppliers(id),
  CONSTRAINT fk_inv_so FOREIGN KEY (sales_order_id) REFERENCES sales_orders(id),
  CONSTRAINT fk_inv_pur FOREIGN KEY (purchase_order_id) REFERENCES purchase_orders(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS payments (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  pay_no VARCHAR(40) NOT NULL UNIQUE,
  invoice_id INT UNSIGNED NOT NULL,
  pay_date DATE NOT NULL,
  amount DECIMAL(14,2) NOT NULL,
  method VARCHAR(20) NOT NULL DEFAULT 'bank',
  reference VARCHAR(80) NULL,
  notes VARCHAR(255) NULL,
  user_id INT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_pay_date (pay_date),
  KEY idx_pay_inv (invoice_id),
  CONSTRAINT fk_pay_inv FOREIGN KEY (invoice_id) REFERENCES invoices(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS expenses (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  exp_no VARCHAR(40) NOT NULL UNIQUE,
  exp_date DATE NOT NULL,
  category VARCHAR(40) NOT NULL,
  description VARCHAR(200) NOT NULL,
  amount DECIMAL(14,2) NOT NULL,
  greenhouse_id INT UNSIGNED NULL,
  supplier_id INT UNSIGNED NULL,
  user_id INT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_exp_date (exp_date),
  CONSTRAINT fk_exp_gh FOREIGN KEY (greenhouse_id) REFERENCES greenhouses(id),
  CONSTRAINT fk_exp_sup FOREIGN KEY (supplier_id) REFERENCES suppliers(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS attendance (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  employee_id INT UNSIGNED NOT NULL,
  work_date DATE NOT NULL,
  shift VARCHAR(10) NOT NULL DEFAULT 'day',
  clock_in TIME NULL,
  clock_out TIME NULL,
  break_min INT NOT NULL DEFAULT 60,
  hours DECIMAL(5,2) NOT NULL DEFAULT 0,
  overtime_hours DECIMAL(5,2) NOT NULL DEFAULT 0,
  status VARCHAR(12) NOT NULL DEFAULT 'present',
  notes VARCHAR(255) NULL,
  UNIQUE KEY uq_att (employee_id, work_date),
  KEY idx_att_date (work_date),
  CONSTRAINT fk_att_emp FOREIGN KEY (employee_id) REFERENCES employees(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS payroll_runs (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  run_no VARCHAR(40) NOT NULL UNIQUE,
  period_start DATE NOT NULL,
  period_end DATE NOT NULL,
  status VARCHAR(12) NOT NULL DEFAULT 'draft',
  employees INT NOT NULL DEFAULT 0,
  gross DECIMAL(14,2) NOT NULL DEFAULT 0,
  deductions DECIMAL(14,2) NOT NULL DEFAULT 0,
  net DECIMAL(14,2) NOT NULL DEFAULT 0,
  created_by INT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  approved_at DATETIME NULL,
  paid_at DATETIME NULL,
  KEY idx_pr_end (period_end)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS payroll_lines (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  payroll_run_id INT UNSIGNED NOT NULL,
  employee_id INT UNSIGNED NOT NULL,
  days_worked INT NOT NULL DEFAULT 0,
  regular_hours DECIMAL(7,2) NOT NULL DEFAULT 0,
  overtime_hours DECIMAL(7,2) NOT NULL DEFAULT 0,
  task_hours DECIMAL(7,2) NOT NULL DEFAULT 0,
  hourly_rate DECIMAL(10,2) NOT NULL DEFAULT 0,
  regular_pay DECIMAL(12,2) NOT NULL DEFAULT 0,
  overtime_pay DECIMAL(12,2) NOT NULL DEFAULT 0,
  gross DECIMAL(12,2) NOT NULL DEFAULT 0,
  deductions DECIMAL(12,2) NOT NULL DEFAULT 0,
  net DECIMAL(12,2) NOT NULL DEFAULT 0,
  KEY idx_pl_run (payroll_run_id),
  CONSTRAINT fk_pl_run FOREIGN KEY (payroll_run_id) REFERENCES payroll_runs(id) ON DELETE CASCADE,
  CONSTRAINT fk_pl_emp FOREIGN KEY (employee_id) REFERENCES employees(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- ===================== ISO 9001 QMS: documents, audits, management review, risks, objectives =====================
-- Kept identical to backend/src/qmsSchema.js

CREATE TABLE IF NOT EXISTS qms_documents (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  doc_no VARCHAR(40) NOT NULL UNIQUE,
  title VARCHAR(200) NOT NULL,
  title_zh VARCHAR(200) NULL,
  doc_type VARCHAR(20) NOT NULL DEFAULT 'procedure',
  clause VARCHAR(40) NULL,
  owner_id INT UNSIGNED NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'draft',
  current_revision INT NOT NULL DEFAULT 0,
  effective_date DATE NULL,
  review_months INT NOT NULL DEFAULT 12,
  next_review DATE NULL,
  last_reviewed DATE NULL,
  created_by INT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_qdoc_status (status),
  KEY idx_qdoc_review (next_review),
  CONSTRAINT fk_qdoc_owner FOREIGN KEY (owner_id) REFERENCES employees(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS qms_document_revisions (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  document_id INT UNSIGNED NOT NULL,
  revision INT NOT NULL,
  content MEDIUMTEXT NULL,
  change_summary VARCHAR(255) NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'draft',
  prepared_by INT UNSIGNED NULL,
  prepared_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  approved_by INT UNSIGNED NULL,
  approved_at DATETIME NULL,
  UNIQUE KEY uq_qrev (document_id, revision),
  CONSTRAINT fk_qrev_doc FOREIGN KEY (document_id) REFERENCES qms_documents(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS qms_audits (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  audit_no VARCHAR(40) NOT NULL UNIQUE,
  title VARCHAR(200) NOT NULL,
  scope VARCHAR(500) NULL,
  clauses VARCHAR(120) NULL,
  department_id INT UNSIGNED NULL,
  lead_auditor_id INT UNSIGNED NULL,
  auditee VARCHAR(150) NULL,
  planned_date DATE NOT NULL,
  actual_date DATE NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'planned',
  conclusion VARCHAR(1000) NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_qaud_planned (planned_date),
  CONSTRAINT fk_qaud_dept FOREIGN KEY (department_id) REFERENCES departments(id),
  CONSTRAINT fk_qaud_lead FOREIGN KEY (lead_auditor_id) REFERENCES employees(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS qms_audit_findings (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  audit_id INT UNSIGNED NOT NULL,
  finding_no VARCHAR(40) NOT NULL,
  clause VARCHAR(40) NULL,
  finding_type VARCHAR(20) NOT NULL,
  description VARCHAR(500) NOT NULL,
  evidence VARCHAR(500) NULL,
  ncr_id INT UNSIGNED NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'open',
  closed_at DATETIME NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_qfind_audit (audit_id),
  KEY idx_qfind_status (status),
  CONSTRAINT fk_qfind_audit FOREIGN KEY (audit_id) REFERENCES qms_audits(id) ON DELETE CASCADE,
  CONSTRAINT fk_qfind_ncr FOREIGN KEY (ncr_id) REFERENCES ncrs(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS qms_reviews (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  review_no VARCHAR(40) NOT NULL UNIQUE,
  review_date DATE NOT NULL,
  chair_id INT UNSIGNED NULL,
  attendees VARCHAR(500) NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'planned',
  inputs_json MEDIUMTEXT NULL,
  minutes TEXT NULL,
  held_at DATETIME NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_qrev_date (review_date),
  CONSTRAINT fk_qmr_chair FOREIGN KEY (chair_id) REFERENCES employees(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS qms_risks (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  risk_no VARCHAR(40) NOT NULL UNIQUE,
  kind VARCHAR(12) NOT NULL DEFAULT 'risk',
  title VARCHAR(200) NOT NULL,
  description VARCHAR(1000) NULL,
  process VARCHAR(80) NULL,
  clause VARCHAR(40) NULL,
  likelihood TINYINT NOT NULL,
  impact TINYINT NOT NULL,
  treatment VARCHAR(20) NOT NULL DEFAULT 'mitigate',
  controls VARCHAR(1000) NULL,
  residual_likelihood TINYINT NULL,
  residual_impact TINYINT NULL,
  owner_id INT UNSIGNED NULL,
  review_date DATE NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'open',
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_qrisk_status (status),
  CONSTRAINT fk_qrisk_owner FOREIGN KEY (owner_id) REFERENCES employees(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS qms_objectives (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  code VARCHAR(40) NOT NULL UNIQUE,
  title VARCHAR(200) NOT NULL,
  title_zh VARCHAR(200) NULL,
  metric VARCHAR(40) NOT NULL,
  target DECIMAL(12,2) NOT NULL,
  direction VARCHAR(3) NOT NULL DEFAULT 'min',
  period VARCHAR(10) NOT NULL DEFAULT 'month',
  owner_id INT UNSIGNED NULL,
  manual_value DECIMAL(12,2) NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'active',
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_qobj_owner FOREIGN KEY (owner_id) REFERENCES employees(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS qms_actions (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  action_no VARCHAR(40) NOT NULL UNIQUE,
  source_type VARCHAR(12) NOT NULL,
  source_id INT UNSIGNED NOT NULL,
  description VARCHAR(500) NOT NULL,
  owner_id INT UNSIGNED NULL,
  due_date DATE NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'open',
  completed_at DATETIME NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_qact_src (source_type, source_id),
  KEY idx_qact_status (status, due_date),
  CONSTRAINT fk_qact_owner FOREIGN KEY (owner_id) REFERENCES employees(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

SET FOREIGN_KEY_CHECKS = 1;

-- ===================== Local AI: daily climate, scouting log, model registry, predictions =====================
CREATE TABLE IF NOT EXISTS climate_daily (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, greenhouse_id INT UNSIGNED NOT NULL, day DATE NOT NULL, hours TINYINT NOT NULL DEFAULT 0, t_mean DECIMAL(5,2) NULL, t_min DECIMAL(5,2) NULL, t_max DECIMAL(5,2) NULL, rh_mean DECIMAL(5,2) NULL, rh_max DECIMAL(5,2) NULL, light_mean DECIMAL(9,1) NULL, dli DECIMAL(6,2) NULL, soil_mean DECIMAL(5,2) NULL, gdd4 DECIMAL(6,2) NULL, gdd10 DECIMAL(6,2) NULL, h_rh90 TINYINT NULL, h_rh95 TINYINT NULL, h_botrytis TINYINT NULL, h_downy TINYINT NULL, h_powdery TINYINT NULL, h_hot_dry TINYINT NULL, h_hot TINYINT NULL, h_cold TINYINT NULL, co2_mean DECIMAL(7,1) NULL, source VARCHAR(12) NOT NULL DEFAULT 'measured', updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE KEY uq_cd (greenhouse_id, day), CONSTRAINT fk_cd_gh FOREIGN KEY (greenhouse_id) REFERENCES greenhouses(id) ON DELETE CASCADE) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS scouting_records (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, round_no VARCHAR(40) NOT NULL, greenhouse_id INT UNSIGNED NOT NULL, zone_id INT UNSIGNED NULL, batch_id INT UNSIGNED NULL, observed_on DATE NOT NULL, pest_code VARCHAR(30) NOT NULL, severity TINYINT NOT NULL DEFAULT 0, incidence_pct DECIMAL(5,1) NULL, trap_count INT NULL, notes VARCHAR(255) NULL, action_taken VARCHAR(255) NULL, scout_id INT UNSIGNED NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, KEY idx_sc_gh_day (greenhouse_id, observed_on), KEY idx_sc_pest_day (pest_code, observed_on), KEY idx_sc_round (round_no), CONSTRAINT fk_sc_gh FOREIGN KEY (greenhouse_id) REFERENCES greenhouses(id), CONSTRAINT fk_sc_zone FOREIGN KEY (zone_id) REFERENCES zones(id), CONSTRAINT fk_sc_batch FOREIGN KEY (batch_id) REFERENCES batches(id) ON DELETE SET NULL) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS ml_models (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, kind VARCHAR(40) NOT NULL, version INT NOT NULL, algorithm VARCHAR(30) NOT NULL, status VARCHAR(12) NOT NULL DEFAULT 'candidate', trigger_type VARCHAR(12) NOT NULL DEFAULT 'manual', reason VARCHAR(255) NULL, n_train INT NOT NULL DEFAULT 0, n_test INT NOT NULL DEFAULT 0, metrics MEDIUMTEXT NULL, model MEDIUMTEXT NULL, data_from DATE NULL, data_to DATE NULL, demo_data TINYINT(1) NOT NULL DEFAULT 0, trained_by INT UNSIGNED NULL, trained_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, activated_at DATETIME NULL, UNIQUE KEY uq_ml (kind, version), KEY idx_ml_status (kind, status)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS ml_predictions (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, model_id INT UNSIGNED NOT NULL, kind VARCHAR(40) NOT NULL, batch_id INT UNSIGNED NULL, predicted DOUBLE NOT NULL, low DOUBLE NULL, high DOUBLE NULL, actual DOUBLE NULL, abs_err DOUBLE NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, resolved_at DATETIME NULL, UNIQUE KEY uq_mlp (model_id, batch_id), KEY idx_mlp_kind (kind, resolved_at), CONSTRAINT fk_mlp_model FOREIGN KEY (model_id) REFERENCES ml_models(id) ON DELETE CASCADE, CONSTRAINT fk_mlp_batch FOREIGN KEY (batch_id) REFERENCES batches(id) ON DELETE CASCADE) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- ===================== Database-held catalogues: pests, value lists, crop photos (defaults: backend/src/catalogs.js) =====================
CREATE TABLE IF NOT EXISTS pests (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, code VARCHAR(40) NOT NULL, name_en VARCHAR(120) NOT NULL, name_zh VARCHAR(120) NULL, kind VARCHAR(12) NOT NULL DEFAULT 'pest', hosts VARCHAR(255) NOT NULL DEFAULT '', rule TEXT NOT NULL, advice_en VARCHAR(1000) NULL, advice_zh VARCHAR(1000) NULL, is_active TINYINT(1) NOT NULL DEFAULT 1, sort_order INT NOT NULL DEFAULT 0, updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE KEY uq_pest_code (code)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS lookups (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, list VARCHAR(40) NOT NULL, code VARCHAR(40) NOT NULL, name_en VARCHAR(120) NOT NULL, name_zh VARCHAR(120) NULL, sort_order INT NOT NULL DEFAULT 0, is_active TINYINT(1) NOT NULL DEFAULT 1, UNIQUE KEY uq_lookup (list, code)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS crop_photos (crop_id INT UNSIGNED NOT NULL PRIMARY KEY, mime VARCHAR(40) NOT NULL, data MEDIUMTEXT NOT NULL, credit VARCHAR(255) NULL, updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, CONSTRAINT fk_cphoto_crop FOREIGN KEY (crop_id) REFERENCES crops(id) ON DELETE CASCADE) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS climate_targets (greenhouse_id INT UNSIGNED NOT NULL PRIMARY KEY, temp_min DECIMAL(5,2) NULL, temp_max DECIMAL(5,2) NULL, hum_min DECIMAL(5,2) NULL, hum_max DECIMAL(5,2) NULL, soil_min DECIMAL(5,2) NULL, soil_max DECIMAL(5,2) NULL, dli_target DECIMAL(5,2) NULL, photoperiod_h DECIMAL(4,1) NULL, co2_min INT NULL, co2_max INT NULL, light_max INT NULL, lights_start DECIMAL(4,2) NULL, water_factor DECIMAL(4,2) NULL, crops INT NOT NULL DEFAULT 0, source VARCHAR(12) NOT NULL, detail VARCHAR(500) NULL, updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, CONSTRAINT fk_ct_gh FOREIGN KEY (greenhouse_id) REFERENCES greenhouses(id) ON DELETE CASCADE) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS climate_adjustments (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, greenhouse_id INT UNSIGNED NOT NULL, field VARCHAR(12) NOT NULL, delta DECIMAL(5,2) NOT NULL, source_code VARCHAR(40) NOT NULL, reason VARCHAR(255) NULL, expires_at DATETIME NOT NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE KEY uq_cadj (greenhouse_id, field, source_code), CONSTRAINT fk_cadj_gh FOREIGN KEY (greenhouse_id) REFERENCES greenhouses(id) ON DELETE CASCADE) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Scenario analysis / energy optimiser runs and image-based crop monitoring
CREATE TABLE IF NOT EXISTS scenario_runs (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, kind VARCHAR(12) NOT NULL DEFAULT 'scenario', name VARCHAR(150) NOT NULL, greenhouse_id INT UNSIGNED NULL, params MEDIUMTEXT NOT NULL, result MEDIUMTEXT NULL, applied TINYINT(1) NOT NULL DEFAULT 0, created_by INT UNSIGNED NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, KEY idx_scn_kind (kind, created_at), CONSTRAINT fk_scn_gh FOREIGN KEY (greenhouse_id) REFERENCES greenhouses(id) ON DELETE CASCADE) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS crop_images (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, greenhouse_id INT UNSIGNED NULL, zone_id INT UNSIGNED NULL, batch_id INT UNSIGNED NULL, taken_at DATETIME NOT NULL, mime VARCHAR(40) NOT NULL, data MEDIUMTEXT NOT NULL, width INT NULL, height INT NULL, source VARCHAR(12) NOT NULL DEFAULT 'upload', label_mask MEDIUMTEXT NULL, labelled_by INT UNSIGNED NULL, use_for_training TINYINT(1) NOT NULL DEFAULT 0, analysis MEDIUMTEXT NULL, model_version INT NULL, canopy_pct DECIMAL(5,1) NULL, symptom_pct DECIMAL(5,1) NULL, top_class VARCHAR(20) NULL, status VARCHAR(12) NOT NULL DEFAULT 'new', scouting_id INT UNSIGNED NULL, notes VARCHAR(255) NULL, created_by INT UNSIGNED NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, KEY idx_ci_gh (greenhouse_id, taken_at), CONSTRAINT fk_ci_gh FOREIGN KEY (greenhouse_id) REFERENCES greenhouses(id) ON DELETE SET NULL, CONSTRAINT fk_ci_batch FOREIGN KEY (batch_id) REFERENCES batches(id) ON DELETE SET NULL) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- ---------------------------------------------------------------------------
-- Modules added in release 1.1 (identical DDL in backend/src/*Schema.js; the added columns
-- production_orders.plan_line_id, irrigation_plans.recipe_id and irrigation_runs.recipe_id are added by migrate.js)

-- Production planning: seasonal plans and plan lines
CREATE TABLE IF NOT EXISTS production_plans (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, code VARCHAR(40) NOT NULL, name VARCHAR(150) NOT NULL, year SMALLINT NOT NULL, season VARCHAR(12) NOT NULL DEFAULT 'annual', start_date DATE NOT NULL, end_date DATE NOT NULL, status VARCHAR(12) NOT NULL DEFAULT 'draft', notes TEXT NULL, created_by INT UNSIGNED NULL, approved_by INT UNSIGNED NULL, approved_at DATETIME NULL, closed_at DATETIME NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE KEY uq_pp_code (code), KEY idx_pp_year (year, status)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS production_plan_lines (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, plan_id INT UNSIGNED NOT NULL, line_no INT NOT NULL DEFAULT 1, crop_id INT UNSIGNED NOT NULL, variety_id INT UNSIGNED NULL, greenhouse_id INT UNSIGNED NOT NULL, zone_id INT UNSIGNED NULL, quantity DECIMAL(12,2) NOT NULL, unit VARCHAR(20) NOT NULL DEFAULT 'trays', area_m2 DECIMAL(10,2) NULL, start_date DATE NOT NULL, end_date DATE NOT NULL, expected_yield_kg DECIMAL(12,2) NULL, notes VARCHAR(255) NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, KEY idx_ppl_plan (plan_id, line_no), KEY idx_ppl_gh (greenhouse_id, start_date), CONSTRAINT fk_ppl_plan FOREIGN KEY (plan_id) REFERENCES production_plans(id) ON DELETE CASCADE, CONSTRAINT fk_ppl_crop FOREIGN KEY (crop_id) REFERENCES crops(id), CONSTRAINT fk_ppl_var FOREIGN KEY (variety_id) REFERENCES varieties(id), CONSTRAINT fk_ppl_gh FOREIGN KEY (greenhouse_id) REFERENCES greenhouses(id), CONSTRAINT fk_ppl_zone FOREIGN KEY (zone_id) REFERENCES zones(id)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Fertilizer recipes and fertigation runs (EC/pH dosing)
CREATE TABLE IF NOT EXISTS fert_recipes (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, code VARCHAR(40) NOT NULL, name VARCHAR(120) NOT NULL, name_zh VARCHAR(120) NULL, crop_id INT UNSIGNED NULL, stage VARCHAR(60) NULL, target_ec DECIMAL(4,2) NOT NULL, target_ph DECIMAL(4,2) NOT NULL, ec_tol DECIMAL(4,2) NOT NULL DEFAULT 0.30, ph_tol DECIMAL(4,2) NOT NULL DEFAULT 0.30, drain_ec_margin DECIMAL(4,2) NOT NULL DEFAULT 0.50, ec_min DECIMAL(4,2) NULL, ec_max DECIMAL(4,2) NULL, ab_ratio DECIMAL(5,2) NOT NULL DEFAULT 1.00, conc_factor INT NOT NULL DEFAULT 100, acid_type VARCHAR(60) NULL, acid_meq_per_ml DECIMAL(6,3) NOT NULL DEFAULT 1.500, status VARCHAR(12) NOT NULL DEFAULT 'active', demo TINYINT(1) NOT NULL DEFAULT 0, notes VARCHAR(500) NULL, created_by INT UNSIGNED NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, UNIQUE KEY uq_fr_code (code), KEY idx_fr_crop (crop_id), CONSTRAINT fk_fr_crop FOREIGN KEY (crop_id) REFERENCES crops(id) ON DELETE SET NULL) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS fert_recipe_items (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, recipe_id INT UNSIGNED NOT NULL, tank VARCHAR(5) NOT NULL DEFAULT 'A', material_id INT UNSIGNED NOT NULL, amount_per_l DECIMAL(10,3) NOT NULL, sort INT NOT NULL DEFAULT 0, KEY idx_fri_recipe (recipe_id), CONSTRAINT fk_fri_recipe FOREIGN KEY (recipe_id) REFERENCES fert_recipes(id) ON DELETE CASCADE, CONSTRAINT fk_fri_mat FOREIGN KEY (material_id) REFERENCES materials(id)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS fert_runs (run_id INT UNSIGNED NOT NULL PRIMARY KEY, recipe_id INT UNSIGNED NULL, greenhouse_id INT UNSIGNED NOT NULL, mode VARCHAR(12) NOT NULL DEFAULT 'pi', sp_ec DECIMAL(4,2) NULL, sp_ph DECIMAL(4,2) NULL, features VARCHAR(400) NULL, pred_drain_ec DECIMAL(5,2) NULL, pred_drain_ph DECIMAL(4,2) NULL, supply_ec_avg DECIMAL(5,2) NULL, supply_ph_avg DECIMAL(4,2) NULL, drain_ec_end DECIMAL(5,2) NULL, drain_ph_end DECIMAL(4,2) NULL, water_l DECIMAL(10,2) NULL, stock_a_l DECIMAL(10,3) NOT NULL DEFAULT 0, stock_b_l DECIMAL(10,3) NOT NULL DEFAULT 0, acid_l DECIMAL(10,3) NOT NULL DEFAULT 0, cost DECIMAL(12,2) NULL, booked TINYINT(1) NOT NULL DEFAULT 0, safe_stop VARCHAR(200) NULL, status VARCHAR(20) NOT NULL DEFAULT 'running', source VARCHAR(12) NOT NULL DEFAULT 'simulated', started_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, ended_at DATETIME NULL, KEY idx_fru_gh (greenhouse_id, started_at), CONSTRAINT fk_fru_run FOREIGN KEY (run_id) REFERENCES irrigation_runs(id) ON DELETE CASCADE, CONSTRAINT fk_fru_recipe FOREIGN KEY (recipe_id) REFERENCES fert_recipes(id) ON DELETE SET NULL) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Pest & disease treatments, harvest records and harvest forecasts
CREATE TABLE IF NOT EXISTS pest_treatments (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, treatment_no VARCHAR(40) NOT NULL, scouting_id INT UNSIGNED NULL, greenhouse_id INT UNSIGNED NOT NULL, zone_id INT UNSIGNED NULL, batch_id INT UNSIGNED NULL, pest_code VARCHAR(40) NOT NULL, method VARCHAR(20) NOT NULL DEFAULT 'chemical', material_id INT UNSIGNED NULL, product_name VARCHAR(150) NULL, active_ingredient VARCHAR(150) NULL, dose DECIMAL(12,3) NULL, dose_unit VARCHAR(20) NULL, quantity_used DECIMAL(14,3) NULL, water_volume_l DECIMAL(10,1) NULL, area_m2 DECIMAL(10,2) NULL, applied_at DATETIME NOT NULL, operator_id INT UNSIGNED NULL, rei_hours INT NOT NULL DEFAULT 0, phi_days INT NOT NULL DEFAULT 0, rei_until DATETIME NULL, phi_until DATE NULL, temp_c DECIMAL(5,2) NULL, rh_pct DECIMAL(5,2) NULL, weather VARCHAR(120) NULL, climate_source VARCHAR(12) NULL, notes VARCHAR(255) NULL, material_txn_id INT UNSIGNED NULL, severity_before TINYINT NULL, severity_after TINYINT NULL, efficacy_pct DECIMAL(5,1) NULL, efficacy_checked_on DATE NULL, efficacy_source VARCHAR(12) NULL, status VARCHAR(12) NOT NULL DEFAULT 'applied', demo TINYINT(1) NOT NULL DEFAULT 0, created_by INT UNSIGNED NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE KEY uq_pt_no (treatment_no), KEY idx_pt_gh (greenhouse_id, applied_at), KEY idx_pt_batch (batch_id), KEY idx_pt_pest (pest_code, applied_at), KEY idx_pt_phi (phi_until), KEY idx_pt_rei (rei_until)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS harvest_records (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, harvest_no VARCHAR(40) NOT NULL, batch_id INT UNSIGNED NOT NULL, harvested_on DATE NOT NULL, quantity_kg DECIMAL(12,2) NOT NULL, grade VARCHAR(20) NULL, employee_id INT UNSIGNED NULL, crew_size INT NULL, labour_hours DECIMAL(8,2) NULL, destination VARCHAR(150) NULL, is_final TINYINT(1) NOT NULL DEFAULT 0, phi_override_reason VARCHAR(255) NULL, notes VARCHAR(255) NULL, demo TINYINT(1) NOT NULL DEFAULT 0, created_by INT UNSIGNED NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE KEY uq_hr_no (harvest_no), KEY idx_hr_batch (batch_id, harvested_on), KEY idx_hr_day (harvested_on)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS harvest_forecasts (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, batch_id INT UNSIGNED NOT NULL, model_id INT UNSIGNED NOT NULL, made_on DATE NOT NULL, predicted_kg_m2 DOUBLE NOT NULL, predicted_days DOUBLE NOT NULL, predicted_date DATE NULL, predicted_kg DOUBLE NULL, features TEXT NULL, actual_kg_m2 DOUBLE NULL, actual_days INT NULL, err_kg_m2 DOUBLE NULL, err_days DOUBLE NULL, resolved_at DATETIME NULL, UNIQUE KEY uq_hf (model_id, batch_id), KEY idx_hf_batch (batch_id)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- SRS v1.0 step 1: farm level, training and safety, recall management, general ledger (srsSchema.js)
CREATE TABLE IF NOT EXISTS farms (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, org_id INT UNSIGNED NOT NULL, code VARCHAR(40) NOT NULL UNIQUE, name VARCHAR(150) NOT NULL, name_zh VARCHAR(150) NULL, country VARCHAR(80) NULL, region VARCHAR(80) NULL, manager VARCHAR(120) NULL, area_ha DECIMAL(10,2) NULL, status VARCHAR(12) NOT NULL DEFAULT 'active', notes VARCHAR(500) NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, CONSTRAINT fk_farm_org FOREIGN KEY (org_id) REFERENCES organizations(id)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS training_records (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, employee_id INT UNSIGNED NOT NULL, course VARCHAR(150) NOT NULL, category VARCHAR(20) NOT NULL DEFAULT 'safety', provider VARCHAR(120) NULL, completed_on DATE NOT NULL, expires_on DATE NULL, hours DECIMAL(6,1) NULL, certificate_no VARCHAR(60) NULL, result VARCHAR(12) NOT NULL DEFAULT 'passed', notes VARCHAR(500) NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, KEY idx_tr_emp (employee_id), KEY idx_tr_exp (expires_on), CONSTRAINT fk_tr_emp FOREIGN KEY (employee_id) REFERENCES employees(id)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS safety_incidents (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, incident_no VARCHAR(40) NOT NULL UNIQUE, occurred_at DATETIME NOT NULL, incident_type VARCHAR(24) NOT NULL, severity VARCHAR(12) NOT NULL DEFAULT 'minor', greenhouse_id INT UNSIGNED NULL, employee_id INT UNSIGNED NULL, description VARCHAR(1000) NOT NULL, immediate_action VARCHAR(1000) NULL, corrective_action VARCHAR(1000) NULL, lost_days DECIMAL(6,1) NOT NULL DEFAULT 0, status VARCHAR(12) NOT NULL DEFAULT 'open', reported_by INT UNSIGNED NULL, closed_at DATETIME NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, KEY idx_si_at (occurred_at), CONSTRAINT fk_si_gh FOREIGN KEY (greenhouse_id) REFERENCES greenhouses(id), CONSTRAINT fk_si_emp FOREIGN KEY (employee_id) REFERENCES employees(id)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS recalls (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, recall_no VARCHAR(40) NOT NULL UNIQUE, title VARCHAR(200) NOT NULL, reason VARCHAR(1000) NOT NULL, recall_class VARCHAR(4) NOT NULL DEFAULT 'II', is_drill TINYINT(1) NOT NULL DEFAULT 0, status VARCHAR(12) NOT NULL DEFAULT 'draft', opened_at DATETIME NULL, root_cause VARCHAR(1000) NULL, corrective_action VARCHAR(1000) NULL, closed_at DATETIME NULL, created_by INT UNSIGNED NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, KEY idx_rc_status (status)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS recall_batches (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, recall_id INT UNSIGNED NOT NULL, batch_id INT UNSIGNED NOT NULL, UNIQUE KEY uq_rcb (recall_id, batch_id), CONSTRAINT fk_rcb_rc FOREIGN KEY (recall_id) REFERENCES recalls(id) ON DELETE CASCADE, CONSTRAINT fk_rcb_b FOREIGN KEY (batch_id) REFERENCES batches(id)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS recall_contacts (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, recall_id INT UNSIGNED NOT NULL, customer_id INT UNSIGNED NOT NULL, sales_order_id INT UNSIGNED NULL, so_line_id INT UNSIGNED NULL, batch_id INT UNSIGNED NULL, description VARCHAR(200) NULL, qty_shipped DECIMAL(14,3) NOT NULL DEFAULT 0, unit VARCHAR(20) NULL, qty_recovered DECIMAL(14,3) NOT NULL DEFAULT 0, status VARCHAR(12) NOT NULL DEFAULT 'pending', notified_at DATETIME NULL, notes VARCHAR(500) NULL, KEY idx_rcc_rc (recall_id), CONSTRAINT fk_rcc_rc FOREIGN KEY (recall_id) REFERENCES recalls(id) ON DELETE CASCADE, CONSTRAINT fk_rcc_cust FOREIGN KEY (customer_id) REFERENCES customers(id)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS gl_accounts (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, code VARCHAR(20) NOT NULL UNIQUE, name VARCHAR(120) NOT NULL, name_zh VARCHAR(120) NULL, acct_type VARCHAR(12) NOT NULL, is_system TINYINT(1) NOT NULL DEFAULT 0, is_active TINYINT(1) NOT NULL DEFAULT 1, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS gl_journals (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, journal_no VARCHAR(40) NOT NULL UNIQUE, entry_date DATE NOT NULL, memo VARCHAR(300) NOT NULL, source_type VARCHAR(20) NOT NULL DEFAULT 'manual', source_id INT UNSIGNED NULL, status VARCHAR(10) NOT NULL DEFAULT 'posted', created_by INT UNSIGNED NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, voided_at DATETIME NULL, UNIQUE KEY uq_glj_src (source_type, source_id), KEY idx_glj_date (entry_date)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS gl_lines (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, journal_id INT UNSIGNED NOT NULL, account_id INT UNSIGNED NOT NULL, debit DECIMAL(14,2) NOT NULL DEFAULT 0, credit DECIMAL(14,2) NOT NULL DEFAULT 0, memo VARCHAR(200) NULL, greenhouse_id INT UNSIGNED NULL, KEY idx_gll_j (journal_id), KEY idx_gll_a (account_id), CONSTRAINT fk_gll_j FOREIGN KEY (journal_id) REFERENCES gl_journals(id) ON DELETE CASCADE, CONSTRAINT fk_gll_a FOREIGN KEY (account_id) REFERENCES gl_accounts(id)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Offline synchronisation (syncSchema.js); the change-log triggers are created by migrate.js
CREATE TABLE IF NOT EXISTS sync_devices (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, device_uid VARCHAR(64) NOT NULL UNIQUE, name VARCHAR(120) NOT NULL, platform VARCHAR(20) NOT NULL DEFAULT 'android', app_version VARCHAR(40) NULL, user_id INT UNSIGNED NULL, status VARCHAR(10) NOT NULL DEFAULT 'active', last_seq BIGINT UNSIGNED NOT NULL DEFAULT 0, last_seen DATETIME NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS sync_changes (seq BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY, tbl VARCHAR(40) NOT NULL, row_id INT UNSIGNED NOT NULL, op CHAR(1) NOT NULL, device_id INT UNSIGNED NULL, changed_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, KEY idx_sc_row (tbl, row_id, seq), KEY idx_sc_at (changed_at)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS sync_inbox (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, device_id INT UNSIGNED NOT NULL, client_uid VARCHAR(64) NOT NULL, method VARCHAR(6) NOT NULL, path VARCHAR(200) NOT NULL, outcome VARCHAR(12) NOT NULL, http_status INT NOT NULL, result TEXT NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE KEY uq_inbox (device_id, client_uid)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS sync_conflicts (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, device_id INT UNSIGNED NOT NULL, user_id INT UNSIGNED NULL, client_uid VARCHAR(64) NOT NULL, tbl VARCHAR(40) NOT NULL, row_id INT UNSIGNED NOT NULL, method VARCHAR(6) NOT NULL, path VARCHAR(200) NOT NULL, payload TEXT NOT NULL, base_seq BIGINT UNSIGNED NOT NULL, server_seq BIGINT UNSIGNED NOT NULL, server_row TEXT NULL, status VARCHAR(10) NOT NULL DEFAULT 'open', resolved_by INT UNSIGNED NULL, resolved_at DATETIME NULL, note VARCHAR(300) NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, KEY idx_scf_status (status)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Image diagnosis (diagSchema.js); crop_images diagnosis columns are added by migrate.js
CREATE TABLE IF NOT EXISTS model_publishers (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, name VARCHAR(120) NOT NULL, key_id CHAR(16) NOT NULL UNIQUE, public_key_pem TEXT NOT NULL, status VARCHAR(10) NOT NULL DEFAULT 'trusted', added_by INT UNSIGNED NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
