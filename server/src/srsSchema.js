'use strict';
/**
 * SRS v1.0 step 1: farm level, labour training and safety, recall management, general ledger.
 * Used by migrate.js (TABLES are created when missing, COLUMNS added when missing) and appended to database/schema.sql.
 *
 *   farms              organisation -> farm -> site -> greenhouse (SRS GHM-002); sites.farm_id links a site to its farm
 *   training_records   courses, certificates and their expiry per employee (SRS 3.11)
 *   safety_incidents   injuries, near misses, chemical exposure ... with actions and lost days (SRS 3.11)
 *   recalls            product recall or mock-recall drill (SRS 3.17), its batches and the customers it reaches
 *   gl_accounts        chart of accounts; gl_journals / gl_lines double-entry journal (SRS 3.15)
 */
const T = ' ENGINE=InnoDB DEFAULT CHARSET=utf8mb4';

const TABLES = [
  { name: 'farms', ddl: 'CREATE TABLE IF NOT EXISTS farms (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, org_id INT UNSIGNED NOT NULL, code VARCHAR(40) NOT NULL UNIQUE, name VARCHAR(150) NOT NULL, name_zh VARCHAR(150) NULL, country VARCHAR(80) NULL, region VARCHAR(80) NULL, manager VARCHAR(120) NULL, area_ha DECIMAL(10,2) NULL, status VARCHAR(12) NOT NULL DEFAULT \'active\', notes VARCHAR(500) NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, CONSTRAINT fk_farm_org FOREIGN KEY (org_id) REFERENCES organizations(id))' + T },
  { name: 'training_records', ddl: 'CREATE TABLE IF NOT EXISTS training_records (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, employee_id INT UNSIGNED NOT NULL, course VARCHAR(150) NOT NULL, category VARCHAR(20) NOT NULL DEFAULT \'safety\', provider VARCHAR(120) NULL, completed_on DATE NOT NULL, expires_on DATE NULL, hours DECIMAL(6,1) NULL, certificate_no VARCHAR(60) NULL, result VARCHAR(12) NOT NULL DEFAULT \'passed\', notes VARCHAR(500) NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, KEY idx_tr_emp (employee_id), KEY idx_tr_exp (expires_on), CONSTRAINT fk_tr_emp FOREIGN KEY (employee_id) REFERENCES employees(id))' + T },
  { name: 'safety_incidents', ddl: 'CREATE TABLE IF NOT EXISTS safety_incidents (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, incident_no VARCHAR(40) NOT NULL UNIQUE, occurred_at DATETIME NOT NULL, incident_type VARCHAR(24) NOT NULL, severity VARCHAR(12) NOT NULL DEFAULT \'minor\', greenhouse_id INT UNSIGNED NULL, employee_id INT UNSIGNED NULL, description VARCHAR(1000) NOT NULL, immediate_action VARCHAR(1000) NULL, corrective_action VARCHAR(1000) NULL, lost_days DECIMAL(6,1) NOT NULL DEFAULT 0, status VARCHAR(20) NOT NULL DEFAULT \'open\', reported_by INT UNSIGNED NULL, closed_at DATETIME NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, KEY idx_si_at (occurred_at), CONSTRAINT fk_si_gh FOREIGN KEY (greenhouse_id) REFERENCES greenhouses(id), CONSTRAINT fk_si_emp FOREIGN KEY (employee_id) REFERENCES employees(id))' + T },
  { name: 'recalls', ddl: 'CREATE TABLE IF NOT EXISTS recalls (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, recall_no VARCHAR(40) NOT NULL UNIQUE, title VARCHAR(200) NOT NULL, reason VARCHAR(1000) NOT NULL, recall_class VARCHAR(4) NOT NULL DEFAULT \'II\', is_drill TINYINT(1) NOT NULL DEFAULT 0, status VARCHAR(12) NOT NULL DEFAULT \'draft\', opened_at DATETIME NULL, root_cause VARCHAR(1000) NULL, corrective_action VARCHAR(1000) NULL, closed_at DATETIME NULL, created_by INT UNSIGNED NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, KEY idx_rc_status (status))' + T },
  { name: 'recall_batches', ddl: 'CREATE TABLE IF NOT EXISTS recall_batches (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, recall_id INT UNSIGNED NOT NULL, batch_id INT UNSIGNED NOT NULL, UNIQUE KEY uq_rcb (recall_id, batch_id), CONSTRAINT fk_rcb_rc FOREIGN KEY (recall_id) REFERENCES recalls(id) ON DELETE CASCADE, CONSTRAINT fk_rcb_b FOREIGN KEY (batch_id) REFERENCES batches(id))' + T },
  { name: 'recall_contacts', ddl: 'CREATE TABLE IF NOT EXISTS recall_contacts (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, recall_id INT UNSIGNED NOT NULL, customer_id INT UNSIGNED NOT NULL, sales_order_id INT UNSIGNED NULL, so_line_id INT UNSIGNED NULL, batch_id INT UNSIGNED NULL, description VARCHAR(200) NULL, qty_shipped DECIMAL(14,3) NOT NULL DEFAULT 0, unit VARCHAR(20) NULL, qty_recovered DECIMAL(14,3) NOT NULL DEFAULT 0, status VARCHAR(12) NOT NULL DEFAULT \'pending\', notified_at DATETIME NULL, notes VARCHAR(500) NULL, KEY idx_rcc_rc (recall_id), CONSTRAINT fk_rcc_rc FOREIGN KEY (recall_id) REFERENCES recalls(id) ON DELETE CASCADE, CONSTRAINT fk_rcc_cust FOREIGN KEY (customer_id) REFERENCES customers(id))' + T },
  { name: 'gl_accounts', ddl: 'CREATE TABLE IF NOT EXISTS gl_accounts (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, code VARCHAR(20) NOT NULL UNIQUE, name VARCHAR(120) NOT NULL, name_zh VARCHAR(120) NULL, acct_type VARCHAR(12) NOT NULL, is_system TINYINT(1) NOT NULL DEFAULT 0, is_active TINYINT(1) NOT NULL DEFAULT 1, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP)' + T },
  { name: 'gl_journals', ddl: 'CREATE TABLE IF NOT EXISTS gl_journals (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, journal_no VARCHAR(40) NOT NULL UNIQUE, entry_date DATE NOT NULL, memo VARCHAR(300) NOT NULL, source_type VARCHAR(20) NOT NULL DEFAULT \'manual\', source_id INT UNSIGNED NULL, status VARCHAR(10) NOT NULL DEFAULT \'posted\', created_by INT UNSIGNED NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, voided_at DATETIME NULL, UNIQUE KEY uq_glj_src (source_type, source_id), KEY idx_glj_date (entry_date))' + T },
  { name: 'gl_lines', ddl: 'CREATE TABLE IF NOT EXISTS gl_lines (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, journal_id INT UNSIGNED NOT NULL, account_id INT UNSIGNED NOT NULL, debit DECIMAL(14,2) NOT NULL DEFAULT 0, credit DECIMAL(14,2) NOT NULL DEFAULT 0, memo VARCHAR(200) NULL, greenhouse_id INT UNSIGNED NULL, KEY idx_gll_j (journal_id), KEY idx_gll_a (account_id), CONSTRAINT fk_gll_j FOREIGN KEY (journal_id) REFERENCES gl_journals(id) ON DELETE CASCADE, CONSTRAINT fk_gll_a FOREIGN KEY (account_id) REFERENCES gl_accounts(id))' + T }
];

const COLUMNS = [
  { table: 'sites', column: 'farm_id', ddl: 'INT UNSIGNED NULL' }
];

/** Default chart of accounts (code, English, Chinese, type). Expense categories map onto the 6xxx accounts. */
const ACCOUNTS = [
  ['1000', 'Cash and bank', '银行存款', 'asset'], ['1100', 'Accounts receivable', '应收账款', 'asset'], ['1200', 'Inventory and purchases', '存货与采购', 'asset'], ['1300', 'Input VAT', '进项税额', 'asset'],
  ['2000', 'Accounts payable', '应付账款', 'liability'], ['2100', 'Output VAT', '销项税额', 'liability'], ['2200', 'Wages payable', '应付职工薪酬', 'liability'], ['2210', 'Payroll deductions payable', '代扣代缴款项', 'liability'],
  ['3000', 'Owner equity', '所有者权益', 'equity'], ['3100', 'Retained earnings', '留存收益', 'equity'],
  ['4000', 'Sales revenue', '销售收入', 'revenue'], ['4900', 'Other income', '其他收入', 'revenue'], ['4950', 'Exchange gains and losses', '汇兑损益', 'revenue'],
  ['5000', 'Cost of materials', '材料成本', 'expense'], ['6000', 'Wages and salaries', '工资薪金', 'expense'], ['6100', 'Utilities', '水电能源', 'expense'], ['6200', 'Rent', '租金', 'expense'],
  ['6300', 'Insurance', '保险', 'expense'], ['6400', 'Maintenance', '维修费', 'expense'], ['6500', 'Transport', '运输费', 'expense'], ['6600', 'Packaging', '包装费', 'expense'],
  ['6700', 'Office', '办公费', 'expense'], ['6900', 'Other expenses', '其他费用', 'expense']
];
const EXPENSE_ACCOUNT = { utilities: '6100', energy: '6100', electricity: '6100', water: '6100', heating: '6100', rent: '6200', insurance: '6300', maintenance: '6400', transport: '6500', packaging: '6600', office: '6700', materials: '5000' };

/**
 * Roles from SRS section 7 that the first release did not have (existing roles keep their codes:
 * admin = Super Administrator, manager = Production Manager). Created when missing; an administrator can edit them.
 */
const READ_ALL = ['production:read', 'crops:read', 'inventory:read', 'quality:read', 'labor:read', 'greenhouse:read', 'devices:read', 'climate:read', 'irrigation:read', 'maintenance:read', 'alarms:read', 'reports:read', 'analytics:read', 'sales:read', 'purchasing:read', 'finance:read', 'hr:read', 'compliance:read', 'ai:read', 'scouting:read', 'settings:read', 'users:read'];
const NEW_ROLES = {
  org_admin: ['Organization Administrator', '组织管理员', ['settings:*', 'users:*', 'greenhouse:*', 'reports:*', 'analytics:read', 'system:backup'].concat(READ_ALL)],
  farm_manager: ['Farm Manager', '农场经理', ['production:*', 'crops:*', 'inventory:*', 'quality:*', 'labor:*', 'greenhouse:*', 'climate:*', 'irrigation:*', 'maintenance:*', 'alarms:*', 'reports:*', 'control:operate', 'control:mode', 'sales:*', 'purchasing:*', 'hr:read', 'finance:read', 'scouting:*', 'ai:read'].concat(READ_ALL)],
  greenhouse_manager: ['Greenhouse Manager', '温室主管', ['production:read', 'production:write', 'crops:read', 'greenhouse:read', 'greenhouse:write', 'climate:*', 'irrigation:*', 'alarms:*', 'control:operate', 'control:mode', 'scouting:*', 'maintenance:read', 'reports:*', 'analytics:read', 'devices:read', 'quality:read', 'labor:read', 'inventory:read', 'ai:read']],
  climate_engineer: ['Climate Engineer', '环境控制工程师', ['climate:*', 'devices:*', 'alarms:*', 'control:operate', 'control:mode', 'greenhouse:read', 'crops:read', 'maintenance:read', 'reports:read', 'analytics:read', 'ai:read']],
  irrigation_engineer: ['Irrigation Engineer', '灌溉工程师', ['irrigation:*', 'devices:*', 'alarms:*', 'control:operate', 'control:mode', 'greenhouse:read', 'crops:read', 'inventory:read', 'maintenance:read', 'reports:read', 'analytics:read', 'ai:read']],
  ai_specialist: ['AI Specialist', 'AI 专员', ['ai:*', 'scouting:*', 'analytics:read', 'reports:*', 'production:read', 'crops:read', 'greenhouse:read', 'climate:read', 'irrigation:read', 'quality:read']],
  warehouse_manager: ['Warehouse Manager', '仓库主管', ['inventory:*', 'purchasing:read', 'purchasing:write', 'production:read', 'crops:read', 'quality:read', 'reports:*', 'analytics:read', 'sales:read']],
  quality_inspector: ['Quality Inspector', '质检员', ['quality:*', 'compliance:read', 'compliance:write', 'production:read', 'crops:read', 'greenhouse:read', 'inventory:read', 'scouting:read', 'reports:read', 'sales:read']],
  auditor: ['Auditor (read-only)', '审计员（只读）', READ_ALL.slice()]
};

/** Creates the SRS roles that are missing (query(sql, params) -> rows). Returns the codes created. */
async function ensureRoles(query) {
  const made = [];
  for (const code of Object.keys(NEW_ROLES)) {
    const ex = await query('SELECT id FROM roles WHERE code=?', [code]);
    if (ex.length) continue;
    const r = NEW_ROLES[code];
    const ins = await query('INSERT INTO roles (code, name, name_zh) VALUES (?,?,?)', [code, r[0], r[1]]);
    const perms = r[2].filter(function (p, i, a) { return a.indexOf(p) === i; });
    for (const p of perms) await query('INSERT INTO role_permissions (role_id, permission) VALUES (?,?)', [ins.insertId, p]);
    made.push('role ' + code);
  }
  return made;
}

/** Chart of accounts and one farm per organisation for sites that have none. Idempotent. */
async function ensureData(query) {
  const made = [];
  const n = await query('SELECT COUNT(*) AS n FROM gl_accounts');
  if (!Number(n[0].n)) {
    for (const a of ACCOUNTS) await query('INSERT INTO gl_accounts (code, name, name_zh, acct_type, is_system) VALUES (?,?,?,?,1)', a);
    made.push('gl_accounts (' + ACCOUNTS.length + ')');
  }
  const orphan = await query('SELECT DISTINCT org_id FROM sites WHERE farm_id IS NULL');
  for (const o of orphan) {
    const org = await query('SELECT code, name, name_zh FROM organizations WHERE id=?', [o.org_id]);
    if (!org.length) continue;
    let farm = await query('SELECT id FROM farms WHERE org_id=? ORDER BY id LIMIT 1', [o.org_id]);
    let farmId = farm.length ? farm[0].id : null;
    if (!farmId) {
      const site = await query('SELECT country, region FROM sites WHERE org_id=? ORDER BY id LIMIT 1', [o.org_id]);
      const ins = await query('INSERT INTO farms (org_id, code, name, name_zh, country, region) VALUES (?,?,?,?,?,?)', [o.org_id, org[0].code + '-F1', org[0].name + ' - main farm', org[0].name_zh ? org[0].name_zh + ' 主农场' : null, site.length ? site[0].country : null, site.length ? site[0].region : null]);
      farmId = ins.insertId;
      made.push('farm ' + org[0].code + '-F1');
    }
    await query('UPDATE sites SET farm_id=? WHERE org_id=? AND farm_id IS NULL', [farmId, o.org_id]);
  }
  return made;
}

module.exports = { TABLES: TABLES, COLUMNS: COLUMNS, ACCOUNTS: ACCOUNTS, EXPENSE_ACCOUNT: EXPENSE_ACCOUNT, NEW_ROLES: NEW_ROLES, ensureRoles: ensureRoles, ensureData: ensureData };
