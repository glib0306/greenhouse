'use strict';
/**
 * Custom and scheduled reports (SRS 3.19):
 *   report_templates   a saved custom report: dataset, columns or groups with totals, filters, sort (definition),
 *                      output format and language, and an optional schedule (daily, weekly, monthly) that writes the
 *                      report for the last complete period on its own (routes/reports.js runSchedules)
 *   reports.template_id  the template a report was written from
 */
const T = ' ENGINE=InnoDB DEFAULT CHARSET=utf8mb4';

const TABLES = [
  { name: 'report_templates', ddl: "CREATE TABLE IF NOT EXISTS report_templates (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, name VARCHAR(150) NOT NULL, description VARCHAR(255) NULL, dataset VARCHAR(30) NOT NULL, definition TEXT NOT NULL, format VARCHAR(10) NOT NULL DEFAULT 'xlsx', language VARCHAR(5) NOT NULL DEFAULT 'en', schedule VARCHAR(10) NOT NULL DEFAULT 'none', last_period_end DATE NULL, last_run_at DATETIME NULL, last_error VARCHAR(255) NULL, created_by INT UNSIGNED NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at DATETIME NULL, KEY idx_rt_schedule (schedule))" + T }
];
const COLUMNS = [
  { table: 'reports', column: 'template_id', ddl: 'INT UNSIGNED NULL' }
];

/** Demo templates: monthly yield by crop, weekly water per greenhouse, and a daily alarm list. */
async function seedDemo(query) {
  const n = (await query('SELECT COUNT(*) AS n FROM report_templates'))[0];
  if (Number(n.n)) return { templates: 0 };
  const admin = (await query("SELECT id FROM users WHERE username='admin'"))[0];
  const by = admin ? admin.id : null;
  const list = [
    ['Harvest by crop and month', 'Total kg and harvest count per crop, by month', 'harvests', { dataset: 'harvests', group_by: [{ col: 'crop' }, { col: 'harvested_on', grain: 'month' }], measures: [{ col: 'quantity_kg', agg: 'sum' }, { col: 'harvest_no', agg: 'count' }], filters: {}, sort: { col: 'crop', dir: 'asc' } }, 'xlsx', 'monthly'],
    ['Water use per greenhouse and week', 'Litres of irrigation water per greenhouse each week', 'resources', { dataset: 'resources', group_by: [{ col: 'greenhouse' }, { col: 'usage_date', grain: 'week' }], measures: [{ col: 'amount', agg: 'sum' }], filters: { conditions: [{ col: 'resource', op: 'eq', value: 'water_l' }] } }, 'xlsx', 'weekly'],
    ['Alarm list', 'Every alarm raised, newest first', 'alarms', { dataset: 'alarms', columns: ['raised_at', 'greenhouse', 'level', 'metric', 'value', 'message', 'status'], filters: {}, sort: { col: 'raised_at', dir: 'desc' } }, 'csv', 'none']
  ];
  for (const t of list) await query('INSERT INTO report_templates (name, description, dataset, definition, format, language, schedule, created_by) VALUES (?,?,?,?,?,?,?,?)', [t[0], t[1], t[2], JSON.stringify(t[3]), t[4], 'en', t[5], by]);
  return { templates: list.length };
}

module.exports = { TABLES: TABLES, COLUMNS: COLUMNS, seedDemo: seedDemo };
