'use strict';
/**
 * Additive schema changes for databases created from an older schema.sql.
 * schema.sql uses CREATE TABLE IF NOT EXISTS, so new columns never reach an existing database by themselves.
 * MySQL 5.6 has no ADD COLUMN IF NOT EXISTS, so each column is checked in information_schema first.
 * Only idempotent changes belong here (added columns, value-set tightening); keep schema.sql in step for fresh installs.
 */
const catalogs = require('./catalogs');
const COLUMNS = [
  // Site plan (Greenhouse Map): position of the greenhouse's south-west corner on the site, in metres; NULL = not placed.
  { table: 'greenhouses', column: 'site_x_m', ddl: 'DECIMAL(9,2) NULL' },
  { table: 'greenhouses', column: 'site_y_m', ddl: 'DECIMAL(9,2) NULL' },
  { table: 'greenhouses', column: 'site_rotation_deg', ddl: 'DECIMAL(5,1) NOT NULL DEFAULT 0' },
  // Value chain: production planned for a sales order (ERP -> MES) and the batch's CPS climate compliance at harvest.
  { table: 'production_orders', column: 'sales_order_id', ddl: 'INT UNSIGNED NULL' },
  { table: 'batches', column: 'climate_score', ddl: 'DECIMAL(5,1) NULL' },
  { table: 'batches', column: 'climate_status', ddl: 'VARCHAR(12) NULL' },
  { table: 'batches', column: 'climate_alarms', ddl: 'INT NULL' }
].concat(catalogs.COLUMNS, require('./planSchema').COLUMNS, require('./fertSchema').COLUMNS, require('./pestSchema').COLUMNS, require('./srsSchema').COLUMNS, require('./diagSchema').COLUMNS);

/**
 * Columns restricted to a fixed value set. Existing values outside the set are first mapped to the fallback,
 * then the column becomes an ENUM (MySQL 5.6 ignores CHECK constraints, so ENUM is the enforceable form).
 * UI language: English or Simplified Chinese only.
 */
const ENUMS = [
  { table: 'users', column: 'language', values: ['en', 'zh'], fallback: 'en', map: { 'zh-cn': 'zh', zh_cn: 'zh', cn: 'zh', 'zh-hans': 'zh' } },
  { table: 'reports', column: 'language', values: ['en', 'zh'], fallback: 'en', map: { 'zh-cn': 'zh', zh_cn: 'zh', cn: 'zh', 'zh-hans': 'zh' } }
];

/** Tables added after the first release (CREATE TABLE IF NOT EXISTS is idempotent; keep in step with schema.sql). */
const TABLES = [
  { name: 'user_faces', ddl: 'CREATE TABLE IF NOT EXISTS user_faces (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, user_id INT UNSIGNED NOT NULL, descriptor TEXT NOT NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, KEY idx_face_user (user_id), CONSTRAINT fk_face_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4' },
  { name: 'user_recovery_codes', ddl: 'CREATE TABLE IF NOT EXISTS user_recovery_codes (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, user_id INT UNSIGNED NOT NULL, code_hash VARCHAR(255) NOT NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, used_at DATETIME NULL, KEY idx_rec_user (user_id), CONSTRAINT fk_rec_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4' },
  { name: 'crop_materials', ddl: "CREATE TABLE IF NOT EXISTS crop_materials (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, crop_id INT UNSIGNED NOT NULL, material_id INT UNSIGNED NOT NULL, unit VARCHAR(20) NOT NULL DEFAULT 'trays', qty_per_unit DECIMAL(14,5) NOT NULL, notes VARCHAR(255) NULL, UNIQUE KEY uq_crop_mat (crop_id, material_id, unit), CONSTRAINT fk_cm_crop FOREIGN KEY (crop_id) REFERENCES crops(id) ON DELETE CASCADE, CONSTRAINT fk_cm_mat FOREIGN KEY (material_id) REFERENCES materials(id)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4" }
].concat(require('./erpSchema'), require('./qmsSchema'), require('./aiSchema'), catalogs.TABLES, require('./planSchema').TABLES, require('./fertSchema').TABLES, require('./pestSchema').TABLES, require('./srsSchema').TABLES, require('./syncSchema').TABLES_DDL, require('./diagSchema').TABLES);

/**
 * ERP permissions for roles that existed before the ERP module. Applied once: only while no role holds any
 * ERP permission, so an administrator who later removes them is not overridden.
 */
const ERP_DOMAINS = ['sales', 'purchasing', 'finance', 'hr'];
const ERP_ROLE_DEFAULTS = {
  manager: ['sales:*', 'purchasing:*', 'finance:read', 'hr:read'],
  agronomist: ['sales:read'],
  viewer: ['sales:read', 'purchasing:read']
};
/** Role added with the ERP module (also created by the seed for new installs). */
const ACCOUNTANT = ['finance:*', 'hr:*', 'sales:read', 'purchasing:read', 'inventory:read', 'production:read', 'crops:read', 'quality:read', 'greenhouse:read', 'reports:*', 'analytics:read', 'labor:read'];

/**
 * ISO 9001 compliance permissions per role (new installs via the seed; existing databases once, like ERP).
 * Everyone can read controlled documents (ISO 9001 7.5.3: available where needed); QA maintains the system;
 * compliance:approve (included in compliance:*) authorises document approval.
 */
const COMPLIANCE_ROLE_DEFAULTS = {
  manager: ['compliance:*'],
  agronomist: ['compliance:read', 'compliance:write'],
  operator: ['compliance:read'],
  technician: ['compliance:read'],
  accountant: ['compliance:read'],
  viewer: ['compliance:read']
};

/** query(sql, params) -> Promise<rows>; database: schema name. Returns a list of the changes made. */
/**
 * Local AI and scouting permissions per role (new installs via the seed; existing databases once, like ERP).
 * ai:read sees predictions and risk; ai:write retrains, activates or rolls back model versions.
 */
const AI_ROLE_DEFAULTS = {
  manager: ['ai:*', 'scouting:*'],
  agronomist: ['ai:*', 'scouting:*'],
  operator: ['ai:read', 'scouting:read', 'scouting:write'],
  technician: ['ai:read', 'scouting:read'],
  accountant: ['ai:read'],
  viewer: ['ai:read', 'scouting:read']
};

async function migrate(query, database) {
  const added = [];
  for (const t of TABLES) {
    const rows = await query('SELECT COUNT(*) AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA=? AND TABLE_NAME=?', [database, t.name]);
    if (Number(rows[0].n) > 0) continue;
    await query(t.ddl);
    added.push('table ' + t.name);
  }
  for (const c of COLUMNS) {
    const rows = await query('SELECT COUNT(*) AS n FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=? AND TABLE_NAME=? AND COLUMN_NAME=?', [database, c.table, c.column]);
    if (Number(rows[0].n) > 0) continue;
    await query('ALTER TABLE `' + c.table + '` ADD COLUMN `' + c.column + '` ' + c.ddl);
    added.push(c.table + '.' + c.column);
  }
  for (const e of ENUMS) {
    const info = await query('SELECT DATA_TYPE AS t, COLUMN_TYPE AS ct FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=? AND TABLE_NAME=? AND COLUMN_NAME=?', [database, e.table, e.column]);
    const list = e.values.map(function (v) { return "'" + v + "'"; }).join(',');
    const want = 'enum(' + list + ')';
    if (!info.length || String(info[0].ct).toLowerCase() === want) continue;
    for (const from of Object.keys(e.map)) await query('UPDATE `' + e.table + '` SET `' + e.column + '`=? WHERE LOWER(`' + e.column + '`)=?', [e.map[from], from]);
    await query('UPDATE `' + e.table + '` SET `' + e.column + '`=? WHERE `' + e.column + '` NOT IN (?) OR `' + e.column + '` IS NULL', [e.fallback, e.values]);
    await query('ALTER TABLE `' + e.table + '` MODIFY `' + e.column + '` ENUM(' + list + ") NOT NULL DEFAULT '" + e.fallback + "'");
    added.push(e.table + '.' + e.column + ' -> ' + want);
  }
  const erpPerm = await query('SELECT COUNT(*) AS n FROM role_permissions WHERE ' + ERP_DOMAINS.map(function () { return 'permission LIKE ?'; }).join(' OR '), ERP_DOMAINS.map(function (d) { return d + ':%'; }));
  if (!Number(erpPerm[0].n)) {
    const acc = await query("SELECT id FROM roles WHERE code='accountant'");
    if (!acc.length && (await query('SELECT COUNT(*) AS n FROM roles'))[0].n > 0) {
      const ins = await query("INSERT INTO roles (code, name, name_zh) VALUES ('accountant', 'Accountant', '会计')");
      for (const p of ACCOUNTANT) await query('INSERT INTO role_permissions (role_id, permission) VALUES (?,?)', [ins.insertId, p]);
      added.push('role accountant');
    }
    for (const code of Object.keys(ERP_ROLE_DEFAULTS)) {
      const role = await query('SELECT id FROM roles WHERE code=?', [code]);
      if (!role.length) continue;
      for (const p of ERP_ROLE_DEFAULTS[code]) await query('INSERT INTO role_permissions (role_id, permission) VALUES (?,?)', [role[0].id, p]);
      added.push('role ' + code + ' += ' + ERP_ROLE_DEFAULTS[code].join(','));
    }
  }
  const qmsPerm = await query("SELECT COUNT(*) AS n FROM role_permissions WHERE permission LIKE 'compliance:%'");
  if (!Number(qmsPerm[0].n)) {
    for (const code of Object.keys(COMPLIANCE_ROLE_DEFAULTS)) {
      const role = await query('SELECT id FROM roles WHERE code=?', [code]);
      if (!role.length) continue;
      for (const p of COMPLIANCE_ROLE_DEFAULTS[code]) await query('INSERT INTO role_permissions (role_id, permission) VALUES (?,?)', [role[0].id, p]);
      added.push('role ' + code + ' += ' + COMPLIANCE_ROLE_DEFAULTS[code].join(','));
    }
  }
  const aiPerm = await query("SELECT COUNT(*) AS n FROM role_permissions WHERE permission LIKE 'ai:%' OR permission LIKE 'scouting:%'");
  if (!Number(aiPerm[0].n)) {
    for (const code of Object.keys(AI_ROLE_DEFAULTS)) {
      const role = await query('SELECT id FROM roles WHERE code=?', [code]);
      if (!role.length) continue;
      for (const p of AI_ROLE_DEFAULTS[code]) await query('INSERT INTO role_permissions (role_id, permission) VALUES (?,?)', [role[0].id, p]);
      added.push('role ' + code + ' += ' + AI_ROLE_DEFAULTS[code].join(','));
    }
  }
  // SRS v1.0 roles (existing databases; the seed creates them for new installs), chart of accounts, farm level
  const srs = require('./srsSchema');
  if (Number((await query('SELECT COUNT(*) AS n FROM roles'))[0].n) > 0) added.push.apply(added, await srs.ensureRoles(query));
  added.push.apply(added, await srs.ensureData(query));
  added.push.apply(added, await require('./syncSchema').ensureTriggers(query, database));
  // Product rename: a system.name still holding an earlier default takes the current name (a custom name is kept).
  const brand = require('./brand');
  const ren = await query('UPDATE settings SET svalue=? WHERE skey=? AND svalue IN (?)', [brand.short, 'system.name', brand.legacy]);
  if (ren && ren.affectedRows) added.push('settings.system.name -> ' + brand.short);
  // Database-held catalogues: first-install defaults where nothing is stored yet
  return added.concat(await catalogs.ensureCatalogs(query));
}

module.exports = { migrate: migrate, ACCOUNTANT: ACCOUNTANT, COMPLIANCE_ROLE_DEFAULTS: COMPLIANCE_ROLE_DEFAULTS, AI_ROLE_DEFAULTS: AI_ROLE_DEFAULTS };
