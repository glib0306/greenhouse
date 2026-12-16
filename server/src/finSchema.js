'use strict';
/**
 * Finance additions (SRS 3.15, 3.16, 8.4):
 *   currencies, exchange_rates   several currencies; every money document carries its currency and the rate to the
 *                                base currency of its date (settings finance.base_currency). Rates are entered by hand
 *                                (the system is offline): "1 USD = 7.12 CNY from 2026-12-01".
 *   budgets, budget_lines        yearly budgets per ledger account (optionally per greenhouse) and month, compared with
 *                                the posted general ledger
 *   purchase_requisitions, purchase_requisition_lines
 *                                requests for material, approved before they become purchase orders
 * Amounts on documents stay in the document currency; reports, ageing, credit control and the ledger use
 * amount × fx_rate (base currency).
 */
const T = ' ENGINE=InnoDB DEFAULT CHARSET=utf8mb4';

const TABLES = [
  { name: 'currencies', ddl: 'CREATE TABLE IF NOT EXISTS currencies (code CHAR(3) NOT NULL PRIMARY KEY, name VARCHAR(60) NOT NULL, name_zh VARCHAR(60) NULL, symbol VARCHAR(8) NULL, decimals TINYINT UNSIGNED NOT NULL DEFAULT 2, is_active TINYINT(1) NOT NULL DEFAULT 0)' + T },
  { name: 'exchange_rates', ddl: 'CREATE TABLE IF NOT EXISTS exchange_rates (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, currency CHAR(3) NOT NULL, rate_date DATE NOT NULL, rate DECIMAL(18,8) NOT NULL, source VARCHAR(120) NULL, created_by INT UNSIGNED NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE KEY uq_fx (currency, rate_date), CONSTRAINT fk_fx_cur FOREIGN KEY (currency) REFERENCES currencies(code))' + T },
  { name: 'budgets', ddl: "CREATE TABLE IF NOT EXISTS budgets (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, code VARCHAR(40) NOT NULL UNIQUE, name VARCHAR(150) NOT NULL, fiscal_year SMALLINT UNSIGNED NOT NULL, status VARCHAR(10) NOT NULL DEFAULT 'draft', notes VARCHAR(500) NULL, created_by INT UNSIGNED NULL, approved_by INT UNSIGNED NULL, approved_at DATETIME NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, KEY idx_bud_year (fiscal_year))" + T },
  { name: 'budget_lines', ddl: 'CREATE TABLE IF NOT EXISTS budget_lines (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, budget_id INT UNSIGNED NOT NULL, account_id INT UNSIGNED NOT NULL, greenhouse_id INT UNSIGNED NOT NULL DEFAULT 0, month TINYINT UNSIGNED NOT NULL, amount DECIMAL(14,2) NOT NULL DEFAULT 0, UNIQUE KEY uq_bl (budget_id, account_id, greenhouse_id, month), CONSTRAINT fk_bl_bud FOREIGN KEY (budget_id) REFERENCES budgets(id) ON DELETE CASCADE, CONSTRAINT fk_bl_acc FOREIGN KEY (account_id) REFERENCES gl_accounts(id))' + T },
  { name: 'purchase_requisitions', ddl: "CREATE TABLE IF NOT EXISTS purchase_requisitions (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, req_no VARCHAR(40) NOT NULL UNIQUE, requested_by INT UNSIGNED NULL, department VARCHAR(80) NULL, greenhouse_id INT UNSIGNED NULL, need_date DATE NULL, reason VARCHAR(500) NULL, status VARCHAR(12) NOT NULL DEFAULT 'draft', decided_by INT UNSIGNED NULL, decided_at DATETIME NULL, decision_note VARCHAR(300) NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, KEY idx_pr_status (status))" + T },
  { name: 'purchase_requisition_lines', ddl: 'CREATE TABLE IF NOT EXISTS purchase_requisition_lines (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, requisition_id INT UNSIGNED NOT NULL, material_id INT UNSIGNED NOT NULL, quantity DECIMAL(14,3) NOT NULL, est_unit_price DECIMAL(12,4) NULL, supplier_id INT UNSIGNED NULL, notes VARCHAR(200) NULL, purchase_order_id INT UNSIGNED NULL, KEY idx_prl_req (requisition_id), CONSTRAINT fk_prl_req FOREIGN KEY (requisition_id) REFERENCES purchase_requisitions(id) ON DELETE CASCADE, CONSTRAINT fk_prl_mat FOREIGN KEY (material_id) REFERENCES materials(id))' + T }
];

/** Money documents carry their currency and the rate to the base currency (1 unit = fx_rate base units). */
const DOCS = ['sales_orders', 'purchase_orders', 'invoices', 'expenses'];
const COLUMNS = [].concat.apply([], DOCS.map(function (t) {
  return [{ table: t, column: 'currency', ddl: 'CHAR(3) NULL' }, { table: t, column: 'fx_rate', ddl: 'DECIMAL(18,8) NOT NULL DEFAULT 1' }];
})).concat([
  { table: 'payments', column: 'fx_rate', ddl: 'DECIMAL(18,8) NOT NULL DEFAULT 1' },          // rate on the payment day (currency = the invoice's)
  { table: 'customers', column: 'currency', ddl: 'CHAR(3) NULL' },                             // default for new orders; NULL = base
  { table: 'suppliers', column: 'currency', ddl: 'CHAR(3) NULL' },
  { table: 'purchase_orders', column: 'requisition_id', ddl: 'INT UNSIGNED NULL' }
]);

/** ISO 4217 codes offered; the base currency and any currency used are active. [code, name, name_zh, symbol, decimals] */
const CURRENCIES = [
  ['CNY', 'Chinese yuan', '人民币', '¥', 2], ['USD', 'US dollar', '美元', '$', 2], ['EUR', 'Euro', '欧元', '€', 2], ['JPY', 'Japanese yen', '日元', '¥', 0],
  ['KRW', 'South Korean won', '韩元', '₩', 0], ['GBP', 'Pound sterling', '英镑', '£', 2], ['HKD', 'Hong Kong dollar', '港元', 'HK$', 2], ['TWD', 'New Taiwan dollar', '新台币', 'NT$', 2],
  ['SGD', 'Singapore dollar', '新加坡元', 'S$', 2], ['AUD', 'Australian dollar', '澳元', 'A$', 2], ['NZD', 'New Zealand dollar', '新西兰元', 'NZ$', 2], ['CAD', 'Canadian dollar', '加元', 'C$', 2],
  ['CHF', 'Swiss franc', '瑞士法郎', 'CHF', 2], ['RUB', 'Russian rouble', '俄罗斯卢布', '₽', 2], ['INR', 'Indian rupee', '印度卢比', '₹', 2], ['THB', 'Thai baht', '泰铢', '฿', 2],
  ['VND', 'Vietnamese dong', '越南盾', '₫', 0], ['MYR', 'Malaysian ringgit', '马来西亚林吉特', 'RM', 2], ['IDR', 'Indonesian rupiah', '印尼盾', 'Rp', 0], ['PHP', 'Philippine peso', '菲律宾比索', '₱', 2],
  ['KZT', 'Kazakhstani tenge', '哈萨克斯坦坚戈', '₸', 2], ['MNT', 'Mongolian tugrik', '蒙古图格里克', '₮', 2], ['AED', 'UAE dirham', '阿联酋迪拉姆', 'AED', 2], ['SAR', 'Saudi riyal', '沙特里亚尔', 'SAR', 2],
  ['TRY', 'Turkish lira', '土耳其里拉', '₺', 2], ['ZAR', 'South African rand', '南非兰特', 'R', 2], ['EGP', 'Egyptian pound', '埃及镑', 'E£', 2], ['KES', 'Kenyan shilling', '肯尼亚先令', 'KSh', 2],
  ['BRL', 'Brazilian real', '巴西雷亚尔', 'R$', 2], ['MXN', 'Mexican peso', '墨西哥比索', 'MX$', 2], ['CLP', 'Chilean peso', '智利比索', 'CLP$', 0], ['ARS', 'Argentine peso', '阿根廷比索', 'AR$', 2],
  ['PLN', 'Polish zloty', '波兰兹罗提', 'zł', 2], ['SEK', 'Swedish krona', '瑞典克朗', 'kr', 2], ['NOK', 'Norwegian krone', '挪威克朗', 'kr', 2], ['DKK', 'Danish krone', '丹麦克朗', 'kr', 2]
];

/** Currencies, base currency, document currencies of existing rows, system ledger accounts added later. Idempotent. */
async function ensureData(query) {
  const made = [];
  if (!Number((await query('SELECT COUNT(*) AS n FROM currencies'))[0].n)) {
    for (const c of CURRENCIES) await query('INSERT INTO currencies (code, name, name_zh, symbol, decimals, is_active) VALUES (?,?,?,?,?,0)', c);
    made.push('currencies (' + CURRENCIES.length + ')');
  }
  let base = (await query("SELECT svalue FROM settings WHERE skey='finance.base_currency'"))[0];
  if (!base) {
    const cost = (await query("SELECT svalue FROM settings WHERE skey='cost.currency'"))[0];
    const code = cost && /^[A-Z]{3}$/.test(String(cost.svalue).toUpperCase()) ? String(cost.svalue).toUpperCase() : 'CNY';
    await query("INSERT INTO settings (skey, svalue) VALUES ('finance.base_currency', ?)", [code]);
    made.push('settings finance.base_currency = ' + code);
    base = { svalue: code };
  }
  await query('UPDATE currencies SET is_active=1 WHERE code=?', [base.svalue]);
  for (const t of DOCS) {
    const u = await query('UPDATE `' + t + '` SET currency=?, fx_rate=1 WHERE currency IS NULL', [base.svalue]);
    if (u && u.affectedRows) made.push(t + '.currency = ' + base.svalue + ' (' + u.affectedRows + ')');
  }
  // System accounts added after the first chart was created (only when a chart exists)
  if (Number((await query('SELECT COUNT(*) AS n FROM gl_accounts'))[0].n)) {
    for (const a of require('./srsSchema').ACCOUNTS) {
      const have = await query('SELECT id FROM gl_accounts WHERE code=?', [a[0]]);
      if (!have.length) { await query('INSERT INTO gl_accounts (code, name, name_zh, acct_type, is_system) VALUES (?,?,?,?,1)', a); made.push('gl_account ' + a[0]); }
    }
  }
  return made;
}

module.exports = { TABLES: TABLES, COLUMNS: COLUMNS, DOCS: DOCS, CURRENCIES: CURRENCIES, ensureData: ensureData };
