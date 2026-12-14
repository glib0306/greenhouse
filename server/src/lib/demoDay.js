'use strict';
/**
 * Demo day (demo installs only: settings system.demo_data = 'true' and the simulator on).
 * The seed writes a week of operation tasks ending on the seed day, so on later days the Operations page would be
 * empty. Each day this creates the day's demo work plan (the seed's template, notes 'Demo day plan (simulated)') and
 * advances the tasks through their planned window like an operator would: started at plan_start, completed at plan_end,
 * with the same events and batch events as the real status endpoint. Real installations are never touched.
 */
const db = require('../db');
const config = require('../config');

const NOTE = 'Demo day plan (simulated)';
// [task_type, title, title_zh, greenhouse, zone, start, end]
const TASKS = [
  ['climate', 'Night Climate Round', '夜间环境巡查', 'GH-02', 'Z1', '00:30', '01:30'], ['maintenance', 'Heating System Check', '供暖系统检查', 'GH-03', 'Z1', '03:00', '04:00'],
  ['irrigation', 'Early Irrigation Check', '清晨灌溉检查', 'GH-04', 'Z1', '05:30', '06:30'],
  ['harvest', 'Lettuce Harvest', '生菜采收', 'GH-04', 'Z1', '07:00', '09:00'], ['sowing', 'Sowing', '播种', 'GH-01', 'Z1', '08:00', '10:00'],
  ['tray_filling', 'Tray Filling', '装盘', 'GH-01', 'Z2', '08:30', '10:30'], ['hardening', 'Seedling Hardening Check', '炼苗检查', 'GH-03', 'Z2', '09:00', '10:00'],
  ['growing', 'Growth Monitoring', '长势监测', 'GH-04', 'Z2', '09:30', '10:30'], ['irrigation', 'Irrigation', '灌溉', 'GH-01', 'Z1', '10:00', '11:00'],
  ['fertigation', 'Fertigation', '水肥', 'GH-02', 'Z2', '11:00', '12:00'], ['quality', 'Seedling Inspection', '幼苗检验', 'GH-01', 'Z1', '13:00', '14:00'],
  ['scouting', 'Pest Scouting Round', '病虫害巡查', 'GH-02', 'Z1', '14:00', '15:00'], ['dispatch', 'Tray Dispatch', '穴盘发运', 'GH-03', 'Z1', '15:00', '16:00'],
  ['maintenance', 'Pad and Filter Cleaning', '湿帘与过滤器清洗', 'GH-03', 'Z2', '16:00', '17:00'], ['climate', 'Evening Climate Round', '傍晚环境巡查', 'GH-01', 'Z2', '20:00', '21:00'],
  ['quality', 'Night Shift Handover Check', '夜班交接检查', 'GH-02', 'Z2', '22:00', '23:00']
];
const VERB = { in_progress: ['started', '已开始'], completed: ['completed', '已完成'] };

async function isDemo() {
  if (!config.simulator) return false;
  const r = await db.one("SELECT svalue FROM settings WHERE skey='system.demo_data'");
  return !!(r && r.svalue === 'true');
}

/** Create today's demo work plan (template tasks not yet planned today; skipped when the day has a plan of its own). */
async function ensurePlan(today) {
  const own = await db.one('SELECT COUNT(*) AS n FROM operation_tasks WHERE DATE(plan_start)=? AND (notes IS NULL OR notes<>?)', [today, NOTE]);
  if (Number(own.n) >= 3) return 0;
  const planned = (await db.query('SELECT title FROM operation_tasks WHERE DATE(plan_start)=? AND notes=?', [today, NOTE])).map(function (x) { return x.title; });
  if (planned.length >= TASKS.length) return 0;
  const gh = {}; (await db.query('SELECT id, code FROM greenhouses')).forEach(function (g) { gh[g.code] = g.id; });
  const zone = {}; (await db.query('SELECT z.id, z.code, g.code AS gh FROM zones z JOIN greenhouses g ON g.id=z.greenhouse_id')).forEach(function (z) { zone[z.gh + '/' + z.code] = z.id; });
  const emps = (await db.query("SELECT id FROM employees WHERE status='active' ORDER BY id")).map(function (e) { return e.id; });
  const batches = await db.query("SELECT id, greenhouse_id, zone_id, production_order_id FROM batches WHERE status='in_progress' ORDER BY start_date DESC");
  const seq = await db.one('SELECT COUNT(*) AS n FROM operation_tasks WHERE task_no LIKE ?', ['WO-' + today.replace(/-/g, '') + '-%']);
  let n = Number(seq.n), made = 0;
  for (let i = 0; i < TASKS.length; i++) {
    const t = TASKS[i]; const gid = gh[t[3]]; if (!gid || planned.indexOf(t[1]) >= 0) continue;
    const zid = zone[t[3] + '/' + t[4]] || null;
    const b = batches.filter(function (x) { return x.greenhouse_id === gid && (!zid || x.zone_id === zid); })[0] || batches.filter(function (x) { return x.greenhouse_id === gid; })[0] || null;
    n++;
    await db.query('INSERT INTO operation_tasks (task_no, task_type, title, production_order_id, batch_id, greenhouse_id, zone_id, employee_id, plan_start, plan_end, status, notes) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
      ['WO-' + today.replace(/-/g, '') + '-' + String(n).padStart(4, '0'), t[0], t[1], b ? b.production_order_id : null, b ? b.id : null, gid, zid, emps.length ? emps[i % emps.length] : null, today + ' ' + t[5] + ':00', today + ' ' + t[6] + ':00', 'pending', NOTE]);
    made++;
  }
  return made;
}

/** Move today's demo tasks along their planned window. */
async function advance(today) {
  const now = db.now();
  const rows = await db.query("SELECT t.*, g.code AS gh FROM operation_tasks t JOIN greenhouses g ON g.id=t.greenhouse_id WHERE DATE(t.plan_start)=? AND t.notes=? AND t.status IN ('pending','in_progress') ORDER BY t.plan_start", [today, NOTE]);
  let moved = 0;
  for (const t of rows) {
    const ps = String(t.plan_start).replace('T', ' ').slice(0, 19), pe = String(t.plan_end).replace('T', ' ').slice(0, 19);
    let to = null;
    if (now >= pe) to = 'completed'; else if (now >= ps && t.status === 'pending') to = 'in_progress';
    if (!to) continue;
    const tpl = TASKS.filter(function (x) { return x[1] === t.title; })[0];
    if (to === 'completed') {
      const hours = Math.round((new Date(pe.replace(' ', 'T')) - new Date(ps.replace(' ', 'T'))) / 36000) / 100;
      await db.query("UPDATE operation_tasks SET status='completed', actual_start=IFNULL(actual_start, ?), actual_end=?, labor_hours=? WHERE id=?", [ps, pe, hours * 2, t.id]);
      if (t.status === 'pending') await event(t, 'in_progress', tpl);
      await event(t, 'completed', tpl);
      if (t.batch_id) await db.query('INSERT INTO batch_events (batch_id, stage, description, employee_id, occurred_at) VALUES (?,?,?,?,?)', [t.batch_id, t.task_type, t.title + ' completed', t.employee_id, pe]);
    } else {
      await db.query("UPDATE operation_tasks SET status='in_progress', actual_start=? WHERE id=?", [ps, t.id]);
      await event(t, 'in_progress', tpl);
    }
    moved++;
  }
  return moved;
}
function event(t, status, tpl) {
  return db.query("INSERT INTO events (greenhouse_id, category, severity, message_en, message_zh) VALUES (?, 'operation', ?, ?, ?)",
    [t.greenhouse_id, status === 'completed' ? 'success' : 'info', t.gh + ': ' + t.title + ' ' + VERB[status][0], t.gh + '：' + (tpl ? tpl[2] : t.title) + ' ' + VERB[status][1]]);
}

async function tick() {
  if (!(await isDemo())) return null;
  const today = db.today();
  return { created: await ensurePlan(today), moved: await advance(today) };
}

let timer = null;
function start() {
  if (timer) return;
  const run = function () { tick().then(function (r) { if (r && (r.created || r.moved)) console.log('[demo-day] tasks created ' + r.created + ', advanced ' + r.moved); }).catch(function (e) { console.error('[demo-day] ' + e.message); }); };
  setTimeout(run, 15000); timer = setInterval(run, 60000);
}

module.exports = { start: start, tick: tick, NOTE: NOTE, TASKS: TASKS };
