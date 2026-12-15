'use strict';
/**
 * Image diagnosis (SRS 3.7 AIH-001..010, 4.3): confirmed diagnoses on crop photos, imported diagnosis models
 * (signed packages) and their trusted publishers. Logic in lib/diagnosis.js, routes in routes/diagnosis.js.
 */
const T = ' ENGINE=InnoDB DEFAULT CHARSET=utf8mb4';

const TABLES = [
  { name: 'model_publishers', ddl: 'CREATE TABLE IF NOT EXISTS model_publishers (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, name VARCHAR(120) NOT NULL, key_id CHAR(16) NOT NULL UNIQUE, public_key_pem TEXT NOT NULL, status VARCHAR(10) NOT NULL DEFAULT \'trusted\', added_by INT UNSIGNED NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP)' + T }
];

const COLUMNS = [
  // model output for the photo (top labels, confidence, guidance) and the model that produced it
  { table: 'crop_images', column: 'diagnosis', ddl: 'MEDIUMTEXT NULL' },
  { table: 'crop_images', column: 'diagnosed_at', ddl: 'DATETIME NULL' },
  { table: 'crop_images', column: 'diagnosis_model_id', ddl: 'INT UNSIGNED NULL' },
  // what a person confirmed on the plant: the ground truth for validation and training
  { table: 'crop_images', column: 'confirmed_code', ddl: 'VARCHAR(40) NULL' },
  { table: 'crop_images', column: 'confirmed_by', ddl: 'INT UNSIGNED NULL' },
  { table: 'crop_images', column: 'confirmed_at', ddl: 'DATETIME NULL' },
  { table: 'crop_images', column: 'confirm_notes', ddl: 'VARCHAR(255) NULL' },
  // what a publisher key may sign: diagnosis model packages or software releases (lib/updates.js)
  { table: 'model_publishers', column: 'purpose', ddl: "VARCHAR(10) NOT NULL DEFAULT 'model'" }
];

module.exports = { TABLES: TABLES, COLUMNS: COLUMNS };
