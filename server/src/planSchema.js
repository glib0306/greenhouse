'use strict';
/**
 * Production planning (seasonal plans) and capacity planning tables.
 * Used by migrate.js (TABLES are created when missing, COLUMNS added when missing).
 *
 *   production_plans       annual / seasonal production plan (draft -> approved -> active -> closed)
 *   production_plan_lines  what to grow where and when: crop, variety, greenhouse/zone, quantity, area, window, expected yield
 *   production_orders.plan_line_id   order generated from (or linked to) a plan line
 *
 * Capacity planning (area and labour per week) is computed on request from these tables, batches,
 * operation_tasks and employees; it stores nothing.
 */
const T = ' ENGINE=InnoDB DEFAULT CHARSET=utf8mb4';

const TABLES = [
  { name: 'production_plans', ddl: 'CREATE TABLE IF NOT EXISTS production_plans (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, code VARCHAR(40) NOT NULL, name VARCHAR(150) NOT NULL, ' +
    "year SMALLINT NOT NULL, season VARCHAR(12) NOT NULL DEFAULT 'annual', start_date DATE NOT NULL, end_date DATE NOT NULL, status VARCHAR(12) NOT NULL DEFAULT 'draft', notes TEXT NULL, " +
    'created_by INT UNSIGNED NULL, approved_by INT UNSIGNED NULL, approved_at DATETIME NULL, closed_at DATETIME NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, ' +
    'UNIQUE KEY uq_pp_code (code), KEY idx_pp_year (year, status))' + T },
  { name: 'production_plan_lines', ddl: 'CREATE TABLE IF NOT EXISTS production_plan_lines (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, plan_id INT UNSIGNED NOT NULL, line_no INT NOT NULL DEFAULT 1, ' +
    "crop_id INT UNSIGNED NOT NULL, variety_id INT UNSIGNED NULL, greenhouse_id INT UNSIGNED NOT NULL, zone_id INT UNSIGNED NULL, quantity DECIMAL(12,2) NOT NULL, unit VARCHAR(20) NOT NULL DEFAULT 'trays', " +
    'area_m2 DECIMAL(10,2) NULL, start_date DATE NOT NULL, end_date DATE NOT NULL, expected_yield_kg DECIMAL(12,2) NULL, notes VARCHAR(255) NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, ' +
    'KEY idx_ppl_plan (plan_id, line_no), KEY idx_ppl_gh (greenhouse_id, start_date), ' +
    'CONSTRAINT fk_ppl_plan FOREIGN KEY (plan_id) REFERENCES production_plans(id) ON DELETE CASCADE, CONSTRAINT fk_ppl_crop FOREIGN KEY (crop_id) REFERENCES crops(id), ' +
    'CONSTRAINT fk_ppl_var FOREIGN KEY (variety_id) REFERENCES varieties(id), CONSTRAINT fk_ppl_gh FOREIGN KEY (greenhouse_id) REFERENCES greenhouses(id), ' +
    'CONSTRAINT fk_ppl_zone FOREIGN KEY (zone_id) REFERENCES zones(id))' + T }
];

const COLUMNS = [
  // Order generated from a seasonal plan line (MES production planning). Key and FK are added together with the column.
  { table: 'production_orders', column: 'plan_line_id', ddl: 'INT UNSIGNED NULL, ADD KEY idx_po_plan_line (plan_line_id), ADD CONSTRAINT fk_po_plan_line FOREIGN KEY (plan_line_id) REFERENCES production_plan_lines(id) ON DELETE SET NULL' }
];

/* ---------------- Demo plan (labelled demo data; called by the seed script) ---------------- */
const DEMO_NOTE = 'demo data: planning targets for illustration, not measurements';

function iso(d) { return d.toISOString().slice(0, 10); }
function mondayOf(dateStr) { const d = new Date(dateStr + 'T00:00:00Z'); const wd = (d.getUTCDay() + 6) % 7; d.setUTCDate(d.getUTCDate() - wd); return d; }
function plusDays(d, n) { const x = new Date(d.getTime()); x.setUTCDate(x.getUTCDate() + n); return x; }

/**
 * Insert one demo seasonal plan for the current year (idempotent: skipped when its code exists).
 * query(sql, params) -> Promise<rows>. Lines are only created for crops/greenhouses that exist.
 * Returns { created: boolean, id }.
 */
async function seedDemo(query, todayStr) {
  const today = todayStr || iso(new Date());
  const year = Number(today.slice(0, 4));
  const code = 'PP-DEMO-' + year;
  const ex = await query('SELECT id FROM production_plans WHERE code=?', [code]);
  if (ex.length) return { created: false, id: ex[0].id };
  const mon = mondayOf(today);
  const start = mon; const end = plusDays(mon, 7 * 26 - 1);
  const ins = await query('INSERT INTO production_plans (code, name, year, season, start_date, end_date, status, notes) VALUES (?,?,?,?,?,?,?,?)',
    [code, 'Demo season plan ' + year + ' (winter-spring)', year, 'winter', iso(start), iso(end), 'draft', DEMO_NOTE]);
  const planId = ins.insertId;
  // crop code, greenhouse code, zone code, qty, unit, area m2, start week offset, length weeks, expected yield kg (target)
  const spec = [
    ['CR-002', 'GH-02', 'Z2', 2400, 'plants', 900, 1, 20, 14000],
    ['CR-003', 'GH-03', 'Z1', 3000, 'plants', 1100, 2, 12, 18000],
    ['CR-004', 'GH-04', 'Z2', 6000, 'trays', 950, 0, 7, 6500],
    ['CR-004', 'GH-04', 'Z2', 6000, 'trays', 950, 8, 7, 6500],
    ['CR-006', 'GH-01', 'Z2', 4000, 'plants', 800, 4, 16, 3200]
  ];
  let n = 0;
  for (const s of spec) {
    const crop = await query('SELECT id FROM crops WHERE code=?', [s[0]]);
    const gh = await query('SELECT id FROM greenhouses WHERE code=?', [s[1]]);
    if (!crop.length || !gh.length) continue;
    const zone = await query('SELECT id FROM zones WHERE greenhouse_id=? AND code=?', [gh[0].id, s[2]]);
    const ls = plusDays(start, 7 * s[6]); let le = plusDays(ls, 7 * s[7] - 1); if (le > end) le = end;
    n++;
    await query('INSERT INTO production_plan_lines (plan_id, line_no, crop_id, greenhouse_id, zone_id, quantity, unit, area_m2, start_date, end_date, expected_yield_kg, notes) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
      [planId, n, crop[0].id, gh[0].id, zone.length ? zone[0].id : null, s[3], s[4], s[5], iso(ls), iso(le), s[8], 'demo data']);
  }
  return { created: true, id: planId };
}

module.exports = { TABLES: TABLES, COLUMNS: COLUMNS, T: T, seedDemo: seedDemo, DEMO_NOTE: DEMO_NOTE };
