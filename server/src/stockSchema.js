'use strict';
/**
 * Stock by location and lot (SRS 3.16): where every material is kept, in which lots, and until when they are good.
 *   stock_locations      warehouses, stores, cold rooms, greenhouse stores, workshops (code, type)
 *   stock_balances       quantity of a material per location and lot ('' = no lot), with the lot's expiry date
 *   stock_moves          the lot and location parts of each stock transaction (one transaction can take from
 *                        several lots, first-expiry-first-out)
 *   stock_transfers      moves between locations (TRF-YYYY-NNNN) with their lines
 *   stock_counts         counts of a location (SC-YYYY-NNNN): system quantity frozen when the count starts,
 *                        counted quantity, differences posted as adjustments
 * materials.location_id is a material's home location (receipts without a location go there);
 * materials.expiry_date becomes the earliest expiry of the lots in stock.
 */
const T = ' ENGINE=InnoDB DEFAULT CHARSET=utf8mb4';

const LOCATION_TYPES = ['warehouse', 'store', 'chemical_store', 'cold_room', 'greenhouse', 'workshop', 'vehicle', 'other'];

const TABLES = [
  { name: 'stock_locations', ddl: "CREATE TABLE IF NOT EXISTS stock_locations (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, code VARCHAR(40) NOT NULL UNIQUE, name VARCHAR(120) NOT NULL, name_zh VARCHAR(120) NULL, location_type VARCHAR(20) NOT NULL DEFAULT 'warehouse', greenhouse_id INT UNSIGNED NULL, status VARCHAR(10) NOT NULL DEFAULT 'active', notes VARCHAR(255) NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP)" + T },
  { name: 'stock_balances', ddl: "CREATE TABLE IF NOT EXISTS stock_balances (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, material_id INT UNSIGNED NOT NULL, location_id INT UNSIGNED NOT NULL, lot_no VARCHAR(60) NOT NULL DEFAULT '', expiry_date DATE NULL, qty DECIMAL(14,3) NOT NULL DEFAULT 0, received_at DATETIME NULL, updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, UNIQUE KEY uq_sb (material_id, location_id, lot_no), KEY idx_sb_loc (location_id), KEY idx_sb_exp (expiry_date), CONSTRAINT fk_sb_mat FOREIGN KEY (material_id) REFERENCES materials(id), CONSTRAINT fk_sb_loc FOREIGN KEY (location_id) REFERENCES stock_locations(id))" + T },
  { name: 'stock_moves', ddl: "CREATE TABLE IF NOT EXISTS stock_moves (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, txn_id INT UNSIGNED NULL, material_id INT UNSIGNED NOT NULL, location_id INT UNSIGNED NOT NULL, lot_no VARCHAR(60) NOT NULL DEFAULT '', expiry_date DATE NULL, qty DECIMAL(14,3) NOT NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, KEY idx_sm_txn (txn_id), KEY idx_sm_mat (material_id, created_at), KEY idx_sm_loc (location_id, created_at), CONSTRAINT fk_sm_loc FOREIGN KEY (location_id) REFERENCES stock_locations(id))" + T },
  { name: 'stock_transfers', ddl: "CREATE TABLE IF NOT EXISTS stock_transfers (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, transfer_no VARCHAR(40) NOT NULL UNIQUE, from_location_id INT UNSIGNED NOT NULL, to_location_id INT UNSIGNED NOT NULL, status VARCHAR(12) NOT NULL DEFAULT 'completed', notes VARCHAR(255) NULL, created_by INT UNSIGNED NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, KEY idx_st_from (from_location_id), KEY idx_st_to (to_location_id), CONSTRAINT fk_st_from FOREIGN KEY (from_location_id) REFERENCES stock_locations(id), CONSTRAINT fk_st_to FOREIGN KEY (to_location_id) REFERENCES stock_locations(id))" + T },
  { name: 'stock_transfer_lines', ddl: "CREATE TABLE IF NOT EXISTS stock_transfer_lines (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, transfer_id INT UNSIGNED NOT NULL, material_id INT UNSIGNED NOT NULL, lot_no VARCHAR(60) NOT NULL DEFAULT '', expiry_date DATE NULL, quantity DECIMAL(14,3) NOT NULL, txn_id INT UNSIGNED NULL, KEY idx_stl (transfer_id), CONSTRAINT fk_stl_tr FOREIGN KEY (transfer_id) REFERENCES stock_transfers(id) ON DELETE CASCADE)" + T },
  { name: 'stock_counts', ddl: "CREATE TABLE IF NOT EXISTS stock_counts (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, count_no VARCHAR(40) NOT NULL UNIQUE, location_id INT UNSIGNED NOT NULL, category_id INT UNSIGNED NULL, count_date DATE NOT NULL, status VARCHAR(12) NOT NULL DEFAULT 'draft', notes VARCHAR(255) NULL, created_by INT UNSIGNED NULL, posted_by INT UNSIGNED NULL, posted_at DATETIME NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, KEY idx_sc_loc (location_id), CONSTRAINT fk_sc_loc FOREIGN KEY (location_id) REFERENCES stock_locations(id))" + T },
  { name: 'stock_count_lines', ddl: "CREATE TABLE IF NOT EXISTS stock_count_lines (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, count_id INT UNSIGNED NOT NULL, material_id INT UNSIGNED NOT NULL, lot_no VARCHAR(60) NOT NULL DEFAULT '', expiry_date DATE NULL, system_qty DECIMAL(14,3) NOT NULL DEFAULT 0, counted_qty DECIMAL(14,3) NULL, diff_qty DECIMAL(14,3) NULL, unit_cost DECIMAL(12,4) NULL, note VARCHAR(200) NULL, txn_id INT UNSIGNED NULL, UNIQUE KEY uq_scl (count_id, material_id, lot_no), CONSTRAINT fk_scl_c FOREIGN KEY (count_id) REFERENCES stock_counts(id) ON DELETE CASCADE)" + T }
];

const COLUMNS = [
  { table: 'materials', column: 'location_id', ddl: 'INT UNSIGNED NULL' },
  { table: 'material_transactions', column: 'location_id', ddl: 'INT UNSIGNED NULL' },
  { table: 'material_transactions', column: 'expiry_date', ddl: 'DATE NULL' }
];

/**
 * Existing databases: a main store, a location for each storage_location text the materials carry (they become the
 * materials' home), and every material's stock placed in its home location so the lots add up to current_stock.
 */
async function ensureData(query) {
  const made = [];
  if (!Number((await query('SELECT COUNT(*) AS n FROM stock_locations'))[0].n)) {
    await query("INSERT INTO stock_locations (code, name, name_zh, location_type) VALUES ('MAIN', 'Main store', '主仓库', 'warehouse')");
    made.push('stock_locations MAIN');
    const texts = await query("SELECT DISTINCT TRIM(storage_location) AS s FROM materials WHERE storage_location IS NOT NULL AND TRIM(storage_location) <> '' ORDER BY s");
    for (const t of texts) {
      const code = String(t.s).toUpperCase().replace(/[^A-Z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'LOC';
      const have = (await query('SELECT id FROM stock_locations WHERE code=?', [code]))[0];
      const id = have ? have.id : (await query("INSERT INTO stock_locations (code, name, location_type) VALUES (?,?,'warehouse')", [code, String(t.s).slice(0, 120)])).insertId;
      await query('UPDATE materials SET location_id=? WHERE location_id IS NULL AND TRIM(storage_location)=?', [id, t.s]);
      made.push('stock_locations ' + code);
    }
  }
  const fixed = await require('./lib/stock').reconcileAll(query);
  if (fixed) made.push('stock_balances for ' + fixed + ' material(s)');
  return made;
}

/** Demo data for a seeded database: stores, chemicals and parts in their own stores, lots with expiry dates, a transfer and a posted count. */
async function seedDemo(query, opts) {
  const o = opts || {};
  const stock = require('./lib/stock');
  const one = async function (sql, p) { return (await query(sql, p))[0]; };
  if (Number((await one("SELECT COUNT(*) AS n FROM stock_locations WHERE code='CHEM-01'")).n)) return 'already seeded';
  const pad = function (n, w) { return String(n).padStart(w, '0'); };
  const day = function (n) { const d = new Date(); d.setDate(d.getDate() + n); return d.getFullYear() + '-' + pad(d.getMonth() + 1, 2) + '-' + pad(d.getDate(), 2); };
  const loc = async function (code, name, zh, type, gh) { return (await query('INSERT INTO stock_locations (code, name, name_zh, location_type, greenhouse_id) VALUES (?,?,?,?,?)', [code, name, zh, type, gh || null])).insertId; };
  const main = (await one("SELECT id FROM stock_locations WHERE code IN ('WH-A','MAIN') ORDER BY code='WH-A' DESC LIMIT 1")).id;
  await query("UPDATE stock_locations SET name='Main warehouse A', name_zh='主仓库 A' WHERE id=? AND code='WH-A'", [main]);
  const chem = await loc('CHEM-01', 'Chemical store (locked)', '农药库（上锁）', 'chemical_store');
  const shop = await loc('WS-01', 'Maintenance workshop', '维修车间', 'workshop');
  const gh = await one("SELECT id FROM greenhouses ORDER BY id LIMIT 1");
  const ghs = await loc('GH-01-S', 'Greenhouse 1 side store', '1号温室边库', 'greenhouse', gh && gh.id);
  // Chemicals and spare parts live in their own stores; move what is already there
  const cats = await query("SELECT m.id, m.current_stock, c.code FROM materials m JOIN material_categories c ON c.id=m.category_id WHERE c.code IN ('CHEM','PARTS')");
  await stock.reconcileAll(query);
  for (const m of cats) {
    const to = m.code === 'CHEM' ? chem : shop;
    await query('UPDATE materials SET location_id=? WHERE id=?', [to, m.id]);
    await query('UPDATE stock_balances SET location_id=? WHERE material_id=? AND location_id=?', [to, m.id, main]);
  }
  // Two lots for a few materials: an older lot near (or past) its expiry and a fresh one
  const lots = await query("SELECT m.id, m.code, m.current_stock FROM materials m JOIN material_categories c ON c.id=m.category_id WHERE c.code IN ('CHEM','FERT','MEDIA') AND m.current_stock >= 10 ORDER BY m.code LIMIT 5");
  let k = 0;
  for (const m of lots) {
    const b = await one("SELECT * FROM stock_balances WHERE material_id=? AND lot_no='' ORDER BY qty DESC LIMIT 1", [m.id]);
    if (!b) continue;
    const oldQty = Math.round(Number(b.qty) * 0.3 * 1000) / 1000; const newQty = Math.round((Number(b.qty) - oldQty) * 1000) / 1000;
    const oldExp = [day(-6), day(9), day(20), day(45), day(25)][k]; const newExp = day(180 + 30 * k);
    await query('DELETE FROM stock_balances WHERE id=?', [b.id]);
    await query('INSERT INTO stock_balances (material_id, location_id, lot_no, expiry_date, qty, received_at) VALUES (?,?,?,?,?,?),(?,?,?,?,?,?)',
      [m.id, b.location_id, 'L' + day(-120).replace(/-/g, '').slice(2) + '-' + pad(k + 1, 2), oldExp, oldQty, day(-120) + ' 09:00:00',
        m.id, b.location_id, 'L' + day(-10).replace(/-/g, '').slice(2) + '-' + pad(k + 1, 2), newExp, newQty, day(-10) + ' 09:00:00']);
    await stock.refreshExpiry(query, m.id);
    k++;
  }
  // A transfer of growing media and trays to the greenhouse store
  const tm = await query("SELECT m.id, m.unit_cost FROM materials m JOIN material_categories c ON c.id=m.category_id WHERE c.code IN ('MEDIA','TRAYS') AND m.current_stock >= 40 ORDER BY m.code LIMIT 2");
  if (tm.length) {
    const no = 'TRF-' + day(0).slice(0, 4) + '-0001';
    const tr = (await query('INSERT INTO stock_transfers (transfer_no, from_location_id, to_location_id, notes, created_by, created_at) VALUES (?,?,?,?,?,?)', [no, main, ghs, 'Weekly supply for sowing', o.userId || null, day(-3) + ' 08:30:00'])).insertId;
    for (const m of tm) {
      const r = await stock.transfer(query, { material_id: m.id, from_location_id: main, to_location_id: ghs, quantity: 20, notes: no, user_id: o.userId || null });
      for (const p of r.parts) await query('INSERT INTO stock_transfer_lines (transfer_id, material_id, lot_no, expiry_date, quantity, txn_id) VALUES (?,?,?,?,?,?)', [tr, m.id, p.lot_no, p.expiry_date, p.qty, r.id]);
    }
  }
  // A posted count of the workshop: one item found short
  const parts = await query("SELECT b.material_id, b.lot_no, b.expiry_date, b.qty, m.unit_cost FROM stock_balances b JOIN materials m ON m.id=b.material_id WHERE b.location_id=? AND b.qty > 0 ORDER BY m.code", [shop]);
  if (parts.length) {
    const cno = 'SC-' + day(0).slice(0, 4) + '-0001';
    const cid = (await query("INSERT INTO stock_counts (count_no, location_id, count_date, status, notes, created_by, posted_by, posted_at, created_at) VALUES (?,?,?,'posted',?,?,?,?,?)", [cno, shop, day(-5), 'Monthly spare parts count', o.userId || null, o.userId || null, day(-5) + ' 16:00:00', day(-5) + ' 14:00:00'])).insertId;
    for (const [i, p] of parts.entries()) {
      const counted = i === 0 ? Math.max(0, Number(p.qty) - 1) : Number(p.qty);
      let txn = null;
      if (counted !== Number(p.qty)) txn = (await stock.post(query, { material_id: p.material_id, txn_type: 'adjustment', quantity: counted - Number(p.qty), location_id: shop, lot_no: p.lot_no || null, from_lot: true, notes: 'Stock count ' + cno, user_id: o.userId || null })).id;
      await query('INSERT INTO stock_count_lines (count_id, material_id, lot_no, expiry_date, system_qty, counted_qty, diff_qty, unit_cost, note, txn_id) VALUES (?,?,?,?,?,?,?,?,?,?)',
        [cid, p.material_id, p.lot_no, p.expiry_date, p.qty, counted, counted - Number(p.qty), p.unit_cost, i === 0 ? 'One missing, used on fan repair without an issue' : null, txn]);
    }
  }
  await query('UPDATE materials SET location_id=? WHERE location_id IS NULL', [main]);
  return { locations: 4, lots_split: k, transfers: tm.length ? 1 : 0, counts: parts.length ? 1 : 0 };
}

module.exports = { TABLES: TABLES, COLUMNS: COLUMNS, LOCATION_TYPES: LOCATION_TYPES, ensureData: ensureData, seedDemo: seedDemo };
