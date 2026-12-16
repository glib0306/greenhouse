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
].concat(catalogs.COLUMNS, require('./planSchema').COLUMNS, require('./fertSchema').COLUMNS, require('./pestSchema').COLUMNS, require('./srsSchema').COLUMNS, require('./diagSchema').COLUMNS, require('./finSchema').COLUMNS, require('./stockSchema').COLUMNS, require('./cropSchema').COLUMNS, require('./rootSchema').COLUMNS, require('./energySchema').COLUMNS, require('./reportSchema').COLUMNS, require('./platformSchema').COLUMNS);

/**
 * Columns restricted to a fixed value set. Existing values outside the set are first mapped to the fallback,
 * then the column becomes an ENUM (MySQL 5.6 ignores CHECK constraints, so ENUM is the enforceable form).
 * UI language: English or Simplified Chinese only.
 */
const ENUMS = [
  { table: 'users', column: 'language', values: ['en', 'zh'], fallback: 'en', map: { 'zh-cn': 'zh', zh_cn: 'zh', cn: 'zh', 'zh-hans': 'zh' } },
  { table: 'reports', column: 'language', values: ['en', 'zh'], fallback: 'en', map: { 'zh-cn': 'zh', zh_cn: 'zh', cn: 'zh', 'zh-hans': 'zh' } }
];

/** Text columns too narrow for a value the API accepts: widened in place (the data is kept). */
const WIDEN = [
  { table: 'safety_incidents', column: 'status', length: 20, ddl: "VARCHAR(20) NOT NULL DEFAULT 'open'" } // 'investigating' is 13 characters
];

/** Tables added after the first release (CREATE TABLE IF NOT EXISTS is idempotent; keep in step with schema.sql). */
const TABLES = [
  { name: 'user_faces', ddl: 'CREATE TABLE IF NOT EXISTS user_faces (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, user_id INT UNSIGNED NOT NULL, descriptor TEXT NOT NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, KEY idx_face_user (user_id), CONSTRAINT fk_face_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4' },
  { name: 'user_recovery_codes', ddl: 'CREATE TABLE IF NOT EXISTS user_recovery_codes (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, user_id INT UNSIGNED NOT NULL, code_hash VARCHAR(255) NOT NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, used_at DATETIME NULL, KEY idx_rec_user (user_id), CONSTRAINT fk_rec_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4' },
  { name: 'crop_materials', ddl: "CREATE TABLE IF NOT EXISTS crop_materials (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, crop_id INT UNSIGNED NOT NULL, material_id INT UNSIGNED NOT NULL, unit VARCHAR(20) NOT NULL DEFAULT 'trays', qty_per_unit DECIMAL(14,5) NOT NULL, notes VARCHAR(255) NULL, UNIQUE KEY uq_crop_mat (crop_id, material_id, unit), CONSTRAINT fk_cm_crop FOREIGN KEY (crop_id) REFERENCES crops(id) ON DELETE CASCADE, CONSTRAINT fk_cm_mat FOREIGN KEY (material_id) REFERENCES materials(id)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4" }
].concat(require('./erpSchema'), require('./qmsSchema'), require('./aiSchema'), catalogs.TABLES, require('./planSchema').TABLES, require('./fertSchema').TABLES, require('./pestSchema').TABLES, require('./srsSchema').TABLES, require('./syncSchema').TABLES_DDL, require('./diagSchema').TABLES, require('./replSchema').TABLES_DDL, require('./finSchema').TABLES, require('./supplySchema').TABLES, require('./stockSchema').TABLES, require('./cropSchema').TABLES, require('./rootSchema').TABLES, require('./energySchema').TABLES, require('./reportSchema').TABLES, require('./platformSchema').TABLES);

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

/**
 * Migration history (schema_migrations): one row each time the schema changed or a different program version opened
 * the database. schema_id is a short hash of the tables and columns this program version knows; it tells two
 * databases apart that were upgraded by different builds. A database last opened by a newer version is reported
 * (event and log) but still opened: every step here only adds, so an older build keeps working on it.
 */
const MIG_TABLE = 'CREATE TABLE IF NOT EXISTS schema_migrations (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, app_version VARCHAR(30) NOT NULL, schema_id CHAR(12) NOT NULL, ' +
  "tables_known INT NOT NULL, columns_known INT NOT NULL, changes TEXT NULL, n_changes INT NOT NULL DEFAULT 0, duration_ms INT NULL, status VARCHAR(10) NOT NULL DEFAULT 'ok', " +
  'note VARCHAR(255) NULL, applied_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, KEY idx_sm_at (applied_at)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4';
function schemaId() {
  const parts = TABLES.map(function (t) { return 't:' + t.name; }).concat(COLUMNS.map(function (c) { return 'c:' + c.table + '.' + c.column + ' ' + c.ddl; })).concat(WIDEN.map(function (w) { return 'w:' + w.table + '.' + w.column + ' ' + w.ddl; })).sort();
  return require('crypto').createHash('sha256').update(parts.join('|')).digest('hex').slice(0, 12);
}
function appVersion() { try { return require('./brand').version || '0'; } catch (e) { return '0'; } }

async function migrate(query, database) {
  const t0 = Date.now();
  await query(MIG_TABLE);
  const last = (await query('SELECT app_version, schema_id FROM schema_migrations ORDER BY id DESC LIMIT 1'))[0] || null;
  let added;
  try { added = await migrateSteps(query, database); }
  catch (e) {
    await query("INSERT INTO schema_migrations (app_version, schema_id, tables_known, columns_known, changes, n_changes, duration_ms, status, note) VALUES (?,?,?,?,NULL,0,?,'failed',?)",
      [appVersion(), schemaId(), TABLES.length, COLUMNS.length, Date.now() - t0, String(e.message || e).slice(0, 255)]).catch(function () {});
    throw e;
  }
  const ver = appVersion(), sid = schemaId();
  if (added.length || !last || last.app_version !== ver || last.schema_id !== sid) {
    let note = !last ? 'first recorded start' : last.app_version !== ver ? 'program ' + last.app_version + ' -> ' + ver : last.schema_id !== sid ? 'schema changed' : null;
    if (last && require('./lib/updates').cmpVersion(last.app_version, ver) > 0) {
      note = 'database last opened by newer version ' + last.app_version;
      console.warn('[migrate] ' + note + ': this is ' + ver + '; nothing is removed, but features of the newer version are not available');
      await query("INSERT INTO events (category, severity, message_en, message_zh) VALUES ('system', 'warning', ?, ?)", ['Database last opened by newer version ' + last.app_version + ' (this is ' + ver + ')', '数据库曾由较新版本 ' + last.app_version + ' 打开（当前 ' + ver + '）']).catch(function () {});
    }
    await query('INSERT INTO schema_migrations (app_version, schema_id, tables_known, columns_known, changes, n_changes, duration_ms, note) VALUES (?,?,?,?,?,?,?,?)',
      [ver, sid, TABLES.length, COLUMNS.length, added.length ? JSON.stringify(added).slice(0, 60000) : null, added.length, Date.now() - t0, note]);
  }
  return added;
}

/** History and the current state for Settings (routes/system.js). */
async function history(query) {
  await query(MIG_TABLE);
  const rows = await query('SELECT id, app_version, schema_id, tables_known, columns_known, n_changes, changes, duration_ms, status, note, applied_at FROM schema_migrations ORDER BY id DESC LIMIT 100');
  return { app_version: appVersion(), schema_id: schemaId(), tables_known: TABLES.length, columns_known: COLUMNS.length,
    rows: rows.map(function (r) { let ch = null; try { ch = r.changes ? JSON.parse(r.changes) : null; } catch (e) { ch = null; } return Object.assign({}, r, { changes: ch }); }) };
}

async function migrateSteps(query, database) {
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
  for (const w of WIDEN) {
    const info = await query('SELECT CHARACTER_MAXIMUM_LENGTH AS l FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=? AND TABLE_NAME=? AND COLUMN_NAME=?', [database, w.table, w.column]);
    if (!info.length || Number(info[0].l) >= w.length) continue;
    await query('ALTER TABLE `' + w.table + '` MODIFY `' + w.column + '` ' + w.ddl);
    added.push(w.table + '.' + w.column + ' -> ' + w.ddl.split(' ')[0]);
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
  added.push.apply(added, await require('./finSchema').ensureData(query));
  added.push.apply(added, await require('./stockSchema').ensureData(query));
  added.push.apply(added, await require('./cropSchema').ensureData(query));
  added.push.apply(added, await require('./rootSchema').ensureData(query));
  added.push.apply(added, await require('./energySchema').ensureData(query));
  added.push.apply(added, await require('./syncSchema').ensureTriggers(query, database));
  // Product rename: a system.name still holding an earlier default takes the current name (a custom name is kept).
  const brand = require('./brand');
  const ren = await query('UPDATE settings SET svalue=? WHERE skey=? AND svalue IN (?)', [brand.short, 'system.name', brand.legacy]);
  if (ren && ren.affectedRows) added.push('settings.system.name -> ' + brand.short);
  // Database-held catalogues: first-install defaults where nothing is stored yet
  return added.concat(await catalogs.ensureCatalogs(query));
}

module.exports = { migrate: migrate, history: history, schemaId: schemaId, ACCOUNTANT: ACCOUNTANT, COMPLIANCE_ROLE_DEFAULTS: COMPLIANCE_ROLE_DEFAULTS, AI_ROLE_DEFAULTS: AI_ROLE_DEFAULTS };
