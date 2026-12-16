'use strict';
/**
 * Cultivation schedules (SRS 3.2 CRM-007): per crop, recurring crop work (pruning, training, de-leafing,
 * pollination ...) counted in days from the batch start. generate() turns them into operation tasks for every
 * growing batch of that crop, for the next horizon days; each occurrence is created once (tag in the task notes
 * 'sched:<template>:<batch>:<day>'), so it can run any number of times. A cancelled task is not created again.
 * Occurrences stop at the template's last_day, at the batch's harvest date and at the crop's maximum cycle.
 */
const db = require('../db');

const TABLE = { name: 'crop_schedules', ddl: 'CREATE TABLE IF NOT EXISTS crop_schedules (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, crop_id INT UNSIGNED NOT NULL, activity_type VARCHAR(16) NOT NULL, title VARCHAR(150) NOT NULL, ' +
  'first_day INT NOT NULL DEFAULT 0, every_days INT NULL, last_day INT NULL, labour_hours DECIMAL(8,2) NULL, notes VARCHAR(255) NULL, is_active TINYINT(1) NOT NULL DEFAULT 1, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, ' +
  'KEY idx_cs_crop (crop_id), CONSTRAINT fk_cs_crop FOREIGN KEY (crop_id) REFERENCES crops(id) ON DELETE CASCADE) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4' };

const pad = function (v) { return String(v).padStart(2, '0'); };
const ymd = function (d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); };
const parse = function (s) { const x = String(s instanceof Date ? ymd(s) : s).slice(0, 10); return new Date(Number(x.slice(0, 4)), Number(x.slice(5, 7)) - 1, Number(x.slice(8, 10))); };
const addDays = function (d, n) { const x = new Date(d.getTime()); x.setDate(x.getDate() + n); return x; };

/** Days after the batch start on which a template falls, up to maxDay. */
function occurrences(t, maxDay) {
  const out = []; const first = Math.max(0, Number(t.first_day) || 0);
  const last = Math.min(maxDay, t.last_day === null || t.last_day === undefined ? maxDay : Number(t.last_day));
  const every = t.every_days ? Math.max(1, Number(t.every_days)) : null;
  for (let d = first; d <= last; d = every ? d + every : last + 1) { out.push(d); if (out.length > 500) break; }
  return out;
}

/**
 * Create the tasks due in [today, today + horizon] for growing batches (opts.batch_id: one batch).
 * Returns { created: [task_no...], batches }.
 */
async function generate(opts) {
  opts = opts || {};
  const horizon = Math.min(90, Math.max(1, Number(opts.horizon_days) || 14));
  const today = parse(opts.today || db.today()); const end = addDays(today, horizon);
  const where = ["b.status='in_progress'"]; const p = [];
  if (opts.batch_id) { where.push('b.id=?'); p.push(Number(opts.batch_id)); }
  const batches = await db.query('SELECT b.id, b.batch_no, b.crop_id, b.greenhouse_id, b.zone_id, b.start_date, b.harvest_date, c.cycle_days_max FROM batches b JOIN crops c ON c.id=b.crop_id WHERE ' + where.join(' AND ') + ' AND EXISTS (SELECT 1 FROM crop_schedules s WHERE s.crop_id=b.crop_id AND s.is_active=1)', p);
  const created = [];
  for (const b of batches) {
    const start = parse(b.start_date);
    const maxDay = Math.min(b.cycle_days_max ? Number(b.cycle_days_max) : 400, b.harvest_date ? Math.round((parse(b.harvest_date) - start) / 864e5) : 400);
    const tpls = await db.query('SELECT * FROM crop_schedules WHERE crop_id=? AND is_active=1 ORDER BY first_day, id', [b.crop_id]);
    for (const t of tpls) {
      for (const day of occurrences(t, maxDay)) {
        const at = addDays(start, day);
        if (at < today || at > end) continue;
        const tag = 'sched:' + t.id + ':' + b.id + ':' + day;
        if (await db.one('SELECT id FROM operation_tasks WHERE notes LIKE ? LIMIT 1', [tag + ';%'])) continue;
        const prefix = 'CW-' + ymd(at).replace(/-/g, '') + '-';
        const last = await db.one('SELECT task_no FROM operation_tasks WHERE task_no LIKE ? ORDER BY task_no DESC LIMIT 1', [prefix + '%']);
        const no = prefix + String((last ? parseInt(String(last.task_no).slice(prefix.length), 10) || 0 : 0) + 1).padStart(3, '0');
        const hours = t.labour_hours ? Number(t.labour_hours) : 2;
        const endH = Math.min(18, 8 + Math.ceil(hours));
        await db.query("INSERT INTO operation_tasks (task_no, task_type, title, batch_id, greenhouse_id, zone_id, plan_start, plan_end, status, notes) VALUES (?,?,?,?,?,?,?,?,'pending',?)",
          [no, 'crop_work', (t.title + ' · ' + b.batch_no).slice(0, 150), b.id, b.greenhouse_id, b.zone_id || null, ymd(at) + ' 08:00:00', ymd(at) + ' ' + pad(endH) + ':00:00', (tag + '; ' + t.activity_type + ', day ' + day + (t.notes ? '; ' + t.notes : '')).slice(0, 255)]);
        created.push(no);
      }
    }
  }
  return { created: created, batches: batches.length, horizon_days: horizon };
}

let timer = null;
function start() {
  if (timer) return;
  const run = function () { generate({}).then(function (r) { if (r.created.length) console.log('[schedules] ' + r.created.length + ' crop-work tasks created'); }).catch(function (e) { console.error('[schedules]', e.message); }); };
  setTimeout(run, 30000);
  timer = setInterval(run, 6 * 3600 * 1000);
  if (timer.unref) timer.unref();
}

/** Demo templates for tomato / cucumber crops when none exist (query(sql, params) -> rows). */
async function seedDemo(query) {
  if ((await query('SELECT COUNT(*) AS n FROM crop_schedules'))[0].n > 0) return 0;
  const crops = await query("SELECT id, code, name_en FROM crops WHERE name_en LIKE '%Tomato%' OR name_en LIKE '%Cucumber%' OR name_en LIKE '%Pepper%' ORDER BY id LIMIT 6");
  let n = 0;
  for (const c of crops) {
    const rows = [['training', 'Twist plants round the string', 14, 7, null, 3], ['pruning', 'Remove side shoots', 21, 7, null, 4], ['deleafing', 'De-leaf below the lowest truss', 60, 14, null, 3]];
    if (/Tomato/i.test(c.name_en)) rows.push(['pollination', 'Check bumblebee hives and flower visits', 30, 7, null, 1]);
    for (const x of rows) { await query('INSERT INTO crop_schedules (crop_id, activity_type, title, first_day, every_days, last_day, labour_hours, notes) VALUES (?,?,?,?,?,?,?,?)', [c.id, x[0], x[1], x[2], x[3], x[4], x[5], 'DEMO template']); n++; }
  }
  return n;
}

module.exports = { TABLE: TABLE, occurrences: occurrences, generate: generate, start: start, seedDemo: seedDemo };
