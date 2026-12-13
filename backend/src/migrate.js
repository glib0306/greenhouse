'use strict';
/**
 * Additive schema changes for databases created from an older schema.sql.
 * schema.sql uses CREATE TABLE IF NOT EXISTS, so new columns never reach an existing database by themselves.
 * MySQL 5.6 has no ADD COLUMN IF NOT EXISTS, so each column is checked in information_schema first.
 * Only idempotent changes belong here (added columns, value-set tightening); keep schema.sql in step for fresh installs.
 */
const COLUMNS = [
  // Site plan (Greenhouse Map): position of the greenhouse's south-west corner on the site, in metres; NULL = not placed.
  { table: 'greenhouses', column: 'site_x_m', ddl: 'DECIMAL(9,2) NULL' },
  { table: 'greenhouses', column: 'site_y_m', ddl: 'DECIMAL(9,2) NULL' },
  { table: 'greenhouses', column: 'site_rotation_deg', ddl: 'DECIMAL(5,1) NOT NULL DEFAULT 0' }
];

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
  { name: 'user_faces', ddl: 'CREATE TABLE IF NOT EXISTS user_faces (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, user_id INT UNSIGNED NOT NULL, descriptor TEXT NOT NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, KEY idx_face_user (user_id), CONSTRAINT fk_face_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4' }
].concat(require('./erpSchema'));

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

/** query(sql, params) -> Promise<rows>; database: schema name. Returns a list of the changes made. */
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
  // Product rename: a system.name still holding an earlier default takes the current name (a custom name is kept).
  const brand = require('./brand');
  const ren = await query('UPDATE settings SET svalue=? WHERE skey=? AND svalue IN (?)', [brand.short, 'system.name', brand.legacy]);
  if (ren && ren.affectedRows) added.push('settings.system.name -> ' + brand.short);
  return added;
}

module.exports = { migrate: migrate, ACCOUNTANT: ACCOUNTANT };
