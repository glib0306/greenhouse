'use strict';
/**
 * Reports (SRS 3.19, 10.2): standard report types, the period summary written from the data, custom report templates
 * and scheduled reports. Output as XLSX, CSV, PDF, JSON or XML.
 */
const BRAND = require('../brand');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const XLSX = require('xlsx');
const { Router, bad, notFound, conflict, forbidden } = require('../lib/http');
const { requirePerm, audit, can, userById } = require('../lib/auth');
const { coerce } = require('../lib/resource');
const config = require('../config');
const analytics = require('./analytics');
const internal = require('../lib/internal');
const datasets = require('../lib/reportDatasets');
const db = require('../db');

const r = new Router();
fs.mkdirSync(config.reportDir, { recursive: true });

// ---------------- Reports ----------------
/** Report types. perm: what the user needs besides reports:read to generate it. */
const REPORTS = {
  summary: { en: 'Period Summary (written from the data)', zh: '期间总结（依据数据自动撰写）', perm: 'analytics:read' },
  production: { en: 'Production Summary Report', zh: '生产汇总报告', perm: 'production:read' },
  greenhouse: { en: 'Greenhouse Performance Report', zh: '温室绩效报告', perm: 'analytics:read' },
  environmental: { en: 'Environmental Monitoring Report', zh: '环境监测报告', perm: 'climate:read' },
  water: { en: 'Irrigation & Fertigation Report', zh: '灌溉与施肥报告', perm: 'irrigation:read' },
  energy: { en: 'Energy Report', zh: '能源报告', perm: 'climate:read' },
  equipment: { en: 'Equipment Operation Report', zh: '设备运行报告', perm: 'devices:read' },
  quality: { en: 'Quality Inspection Report', zh: '质量检验报告', perm: 'quality:read' },
  inventory: { en: 'Inventory Report', zh: '库存报告', perm: 'inventory:read' },
  labor: { en: 'Labour Productivity Report', zh: '劳动生产率报告', perm: 'analytics:read' },
  cost: { en: 'Cost & Resource Report', zh: '成本与资源报告', perm: 'analytics:read' },
  financial: { en: 'Financial Report', zh: '财务报告', perm: 'finance:read' },
  traceability: { en: 'Batch Traceability Report', zh: '批次追溯报告', perm: 'production:read' }
};
const FORMATS = ['xlsx', 'csv', 'pdf', 'json', 'xml'];

/*
 * PDF reports (SRS 10.2). The report is laid out as HTML and printed to PDF by the Edge or Chrome already on the
 * PC (headless, offline; Windows 10/11 ship Edge). GHN_PDF_BROWSER may name another Chromium-based browser.
 * Chinese text prints correctly because the browser's own fonts are used.
 */
const PDF_MAX_ROWS = 2000;
function pdfBrowser() {
  const c = [process.env.GHN_PDF_BROWSER,
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    '/usr/bin/microsoft-edge', '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'];
  for (const p of c) if (p && fs.existsSync(p)) return p;
  return null;
}
function esc(v) { return String(v === null || v === undefined ? '' : v).replace(/[&<>"]/g, function (ch) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]; }); }
function cellText(v) { if (v instanceof Date) return db.formatDate(v); if (typeof v === 'number') return Number.isInteger(v) ? String(v) : String(Math.round(v * 100) / 100); return v === null || v === undefined ? '' : String(v); }
function reportHtml(title, meta, sheets, lang) {
  const parts = ['<!DOCTYPE html><html lang="' + (lang === 'zh' ? 'zh-CN' : 'en') + '"><head><meta charset="utf-8"><title>' + esc(title) + '</title><style>',
    '@page { size: A4 landscape; margin: 14mm 12mm; } body { font-family: "Segoe UI", "Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", Arial, sans-serif; color: #14233a; font-size: 9.5pt; }',
    'h1 { font-size: 17pt; margin: 0 0 4px; } .brand { color: #10994a; font-weight: 600; font-size: 9pt; } table.meta td { padding: 2px 10px 2px 0; vertical-align: top; } table.meta td:first-child { color: #4b5d78; white-space: nowrap; }',
    'h2 { font-size: 12.5pt; margin: 16px 0 6px; padding-left: 8px; border-left: 4px solid #1f6fe5; } table.data { border-collapse: collapse; width: 100%; } thead { display: table-header-group; } tr { page-break-inside: avoid; }',
    'table.data th { background: #eef3f9; text-align: left; font-weight: 600; padding: 4px 6px; border-bottom: 1px solid #b9c6d8; white-space: nowrap; } table.data td { padding: 3px 6px; border-bottom: 1px solid #e3e9f1; } td.n { text-align: right; font-variant-numeric: tabular-nums; }',
    '.note { color: #7a8aa3; font-size: 8.5pt; margin-top: 4px; } .empty { color: #7a8aa3; font-style: italic; }', '</style></head><body>',
    '<div class="brand">' + esc(lang === 'zh' ? BRAND.full_zh : BRAND.short + ' - ' + BRAND.full_en) + '</div><h1>' + esc(title) + '</h1><table class="meta">'];
  meta.forEach(function (m) { parts.push('<tr><td>' + esc(m.field) + '</td><td>' + esc(m.value) + '</td></tr>'); });
  parts.push('</table>');
  Object.keys(sheets).forEach(function (n) {
    const rows = sheets[n] || [];
    parts.push('<h2>' + esc(n) + '</h2>');
    if (!rows.length) { parts.push('<p class="empty">' + (lang === 'zh' ? '该期间无数据' : 'No data in this period') + '</p>'); return; }
    const cols = Object.keys(rows[0]);
    parts.push('<table class="data"><thead><tr>' + cols.map(function (c) { return '<th>' + esc(c) + '</th>'; }).join('') + '</tr></thead><tbody>');
    rows.slice(0, PDF_MAX_ROWS).forEach(function (row) { parts.push('<tr>' + cols.map(function (c) { const v = row[c]; return '<td' + (typeof v === 'number' ? ' class="n"' : '') + '>' + esc(cellText(v)) + '</td>'; }).join('') + '</tr>'); });
    parts.push('</tbody></table>');
    if (rows.length > PDF_MAX_ROWS) parts.push('<p class="note">' + (lang === 'zh' ? '仅显示前 ' + PDF_MAX_ROWS + ' 行，共 ' + rows.length + ' 行；完整数据请导出 XLSX。' : 'First ' + PDF_MAX_ROWS + ' of ' + rows.length + ' rows; export XLSX for the full data.') + '</p>');
  });
  parts.push('</body></html>');
  return parts.join('\n');
}
function printPdf(htmlFile, pdfFile) {
  const exe = pdfBrowser();
  if (!exe) return Promise.reject(conflict('PDF needs Microsoft Edge or Google Chrome on the server PC (or set GHN_PDF_BROWSER). Export XLSX or CSV instead.'));
  const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'ghn-pdf-'));
  return new Promise(function (resolve, reject) {
    const url = 'file:///' + htmlFile.replace(/\\/g, '/').replace(/^\//, '');
    execFile(exe, ['--headless', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--user-data-dir=' + prof, '--no-pdf-header-footer', '--print-to-pdf-no-header', '--print-to-pdf=' + pdfFile, url], { timeout: 120000, windowsHide: true }, function (err) {
      try { fs.rmSync ? fs.rmSync(prof, { recursive: true, force: true }) : fs.rmdirSync(prof, { recursive: true }); } catch (e) { /* profile folder is temporary */ }
      if (fs.existsSync(pdfFile) && fs.statSync(pdfFile).size > 500) return resolve();
      reject(new Error('PDF printing failed' + (err ? ': ' + String(err.message).slice(0, 200) : '')));
    });
  });
}
const r1 = function (x) { return x === null || x === undefined || !isFinite(x) ? null : Math.round(Number(x) * 10) / 10; };
const r2 = function (x) { return x === null || x === undefined || !isFinite(x) ? null : Math.round(Number(x) * 100) / 100; };
const qsOf = function (from, to) { return 'from=' + from + '&to=' + to; };
/** A part of a report that needs another permission: refused parts become an explanatory row. */
async function part(user, p) { const x = await internal.get(user, p); if (!x) throw forbidden('This report needs access to ' + p.split('?')[0]); return x; }

async function reportSheets(type, from, to, user, lang) {
  const F = from, T = to, FT = [from + ' 00:00:00', to + ' 23:59:59'];
  switch (type) {
    case 'production': return {
      Orders: await db.query("SELECT po.order_no, c.name_en AS crop, v.name AS variety, g.code AS greenhouse, po.quantity, po.unit, po.completed_qty, po.plan_start, po.plan_end, po.status FROM production_orders po JOIN crops c ON c.id=po.crop_id LEFT JOIN varieties v ON v.id=po.variety_id JOIN greenhouses g ON g.id=po.greenhouse_id WHERE po.plan_start <= ? AND po.plan_end >= ? ORDER BY po.plan_start", [T, F]),
      Batches: await db.query("SELECT b.batch_no, c.name_en AS crop, g.code AS greenhouse, b.start_date, b.harvest_date, b.quantity, b.unit, b.yield_kg, b.quality_grade, b.status FROM batches b JOIN crops c ON c.id=b.crop_id JOIN greenhouses g ON g.id=b.greenhouse_id WHERE b.start_date <= ? AND IFNULL(b.harvest_date, CURDATE()) >= ? ORDER BY b.start_date", [T, F]),
      Tasks: await db.query("SELECT t.task_no, t.task_type, t.title, g.code AS greenhouse, t.plan_start, t.status, t.labor_hours, e.name AS employee FROM operation_tasks t JOIN greenhouses g ON g.id=t.greenhouse_id LEFT JOIN employees e ON e.id=t.employee_id WHERE t.plan_start BETWEEN ? AND ? ORDER BY t.plan_start", FT) };
    case 'environmental': return {
      Summary: await db.query("SELECT g.code AS greenhouse, sr.metric, MAX(sr.unit) AS unit, ROUND(AVG(sr.value),2) AS avg, ROUND(MIN(sr.value),2) AS min, ROUND(MAX(sr.value),2) AS max, COUNT(*) AS samples, GROUP_CONCAT(DISTINCT sr.source) AS data_source FROM sensor_readings sr JOIN greenhouses g ON g.id=sr.greenhouse_id WHERE sr.quality='good' AND sr.recorded_at BETWEEN ? AND ? GROUP BY g.code, sr.metric", FT),
      Daily: await db.query("SELECT DATE(sr.recorded_at) AS date, g.code AS greenhouse, sr.metric, ROUND(AVG(sr.value),2) AS avg, GROUP_CONCAT(DISTINCT sr.source) AS data_source FROM sensor_readings sr JOIN greenhouses g ON g.id=sr.greenhouse_id WHERE sr.quality='good' AND sr.recorded_at BETWEEN ? AND ? GROUP BY date, g.code, sr.metric ORDER BY date", FT),
      Alarms: await db.query("SELECT a.raised_at, a.level, g.code AS greenhouse, a.message_en, a.status, a.cleared_at FROM alarms a LEFT JOIN greenhouses g ON g.id=a.greenhouse_id WHERE a.raised_at BETWEEN ? AND ? ORDER BY a.raised_at", FT) };
    case 'equipment': return {
      Devices: await db.query("SELECT d.code, d.name, d.device_type, d.subtype, g.code AS greenhouse, d.protocol, d.status, ROUND(d.operating_hours,1) AS operating_hours, d.calibration_due FROM devices d LEFT JOIN greenhouses g ON g.id=d.greenhouse_id ORDER BY d.code"),
      WorkOrders: await db.query("SELECT m.wo_no, d.code AS device, m.issue, m.mtype, m.priority, m.status, m.downtime_hours, m.cost, m.created_at, m.completed_at FROM maintenance_orders m JOIN devices d ON d.id=m.device_id WHERE m.created_at BETWEEN ? AND ? ORDER BY m.created_at", FT),
      Commands: await db.query("SELECT dc.created_at, d.code AS device, dc.command, dc.value, dc.origin, dc.status, dc.reason FROM device_commands dc JOIN devices d ON d.id=dc.device_id WHERE dc.created_at BETWEEN ? AND ? ORDER BY dc.id DESC LIMIT 5000", FT) };
    case 'quality': return {
      Inspections: await db.query("SELECT qi.inspection_no, qi.inspection_type, b.batch_no, qi.inspected_at, qi.result, e.name AS inspector FROM quality_inspections qi LEFT JOIN batches b ON b.id=qi.batch_id LEFT JOIN employees e ON e.id=qi.inspector_id WHERE qi.inspected_at BETWEEN ? AND ? ORDER BY qi.inspected_at", FT),
      Results: await db.query("SELECT qi.inspection_no, qr.parameter, qr.value, qr.unit, qr.spec_min, qr.spec_max, IF(qr.passed,'PASS','FAIL') AS result FROM quality_results qr JOIN quality_inspections qi ON qi.id=qr.inspection_id WHERE qi.inspected_at BETWEEN ? AND ?", FT),
      NCR: await db.query('SELECT n.ncr_no, b.batch_no, n.description, n.severity, n.status, n.created_at FROM ncrs n LEFT JOIN batches b ON b.id=n.batch_id ORDER BY n.id'),
      CAPA: await db.query('SELECT capa_no, action_type, description, due_date, status FROM capas ORDER BY id') };
    case 'inventory': return {
      Stock: await db.query("SELECT m.code, m.name, c.name AS category, m.unit, m.current_stock, m.min_stock, m.unit_cost, ROUND(m.current_stock*m.unit_cost,2) AS value, m.expiry_date FROM materials m JOIN material_categories c ON c.id=m.category_id ORDER BY m.code"),
      Transactions: await db.query("SELECT mt.created_at, m.code, m.name, mt.txn_type, mt.quantity, m.unit, mt.lot_no, po.order_no, b.batch_no FROM material_transactions mt JOIN materials m ON m.id=mt.material_id LEFT JOIN production_orders po ON po.id=mt.production_order_id LEFT JOIN batches b ON b.id=mt.batch_id WHERE mt.created_at BETWEEN ? AND ? ORDER BY mt.created_at", FT) };
    case 'cost': return {
      BatchCosts: await analytics.batchCosts(F, T),
      Resources: await db.query("SELECT ru.usage_date, g.code AS greenhouse, ru.resource, ROUND(ru.amount,2) AS amount, ru.unit, ru.source FROM resource_usage ru JOIN greenhouses g ON g.id=ru.greenhouse_id WHERE ru.usage_date BETWEEN ? AND ? ORDER BY ru.usage_date", [F, T]) };
    case 'traceability': return {
      Batches: await db.query("SELECT b.batch_no, po.order_no, c.name_en AS crop, v.name AS variety, s.name AS seed_supplier, b.seed_lot, g.code AS greenhouse, z.code AS zone, b.start_date, b.harvest_date, b.yield_kg, b.dispatch_destination FROM batches b JOIN crops c ON c.id=b.crop_id LEFT JOIN varieties v ON v.id=b.variety_id LEFT JOIN suppliers s ON s.id=b.supplier_id LEFT JOIN production_orders po ON po.id=b.production_order_id JOIN greenhouses g ON g.id=b.greenhouse_id LEFT JOIN zones z ON z.id=b.zone_id WHERE b.start_date BETWEEN ? AND ?", [F, T]),
      Events: await db.query("SELECT b.batch_no, be.stage, be.description, be.occurred_at FROM batch_events be JOIN batches b ON b.id=be.batch_id WHERE b.start_date BETWEEN ? AND ? ORDER BY b.batch_no, be.occurred_at", [F, T]) };
    case 'greenhouse': {
      const g = await part(user, '/analytics/greenhouses?' + qsOf(F, T));
      return { Greenhouses: g.rows.map(function (x) { const o = { greenhouse: x.code, area_m2: x.area_m2, score: x.score, active_batches: x.active_batches, planted_pct: x.planted_pct, harvest_kg: x.harvest_kg, harvest_change_pct: x.harvest_change_pct, kg_m2: x.kg_m2, grade_a_pct: x.grade_a_pct, water_l_m2: x.water_l_m2, water_l_kg: x.water_l_kg, nutrient_l_m2: x.nutrient_l_m2, kwh_m2: x.kwh_m2, kwh_kg: x.kwh_kg, t_mean_c: x.t_mean, dli: x.dli, stress_h_day: x.stress_h_day, alarms: x.alarms, pest_findings: x.pest_findings, labour_h: x.labour_h, kg_per_labour_h: x.kg_per_labour_h };
        if (g.finance) { o.revenue = x.revenue; o.profit = x.profit; o.margin_pct = x.margin_pct; o.cost_per_kg = x.cost_per_kg; o.profit_per_m2 = x.profit_per_m2; } return o; }),
        Best: Object.keys(g.best).map(function (k) { return { measure: k, greenhouse: g.best[k] }; }), Notes: [{ note: g.note }] };
    }
    case 'water': return {
      Daily: await db.query("SELECT ru.usage_date AS date, g.code AS greenhouse, ROUND(SUM(CASE WHEN ru.resource='water_l' THEN ru.amount ELSE 0 END),1) AS water_l, ROUND(SUM(CASE WHEN ru.resource='nutrient_l' THEN ru.amount ELSE 0 END),2) AS nutrient_l, ROUND(SUM(CASE WHEN ru.resource='water_l' THEN ru.amount ELSE 0 END)/NULLIF(g.area_m2,0),2) AS water_l_m2, GROUP_CONCAT(DISTINCT ru.source) AS data_source FROM resource_usage ru JOIN greenhouses g ON g.id=ru.greenhouse_id WHERE ru.usage_date BETWEEN ? AND ? GROUP BY ru.usage_date, g.code, g.area_m2 ORDER BY ru.usage_date, g.code", [F, T]),
      IrrigationRuns: await db.query("SELECT ir.run_date, g.code AS greenhouse, z.code AS zone, ir.trigger_type, ir.status, ir.planned_duration_min, ROUND(ir.water_l,1) AS water_l, ROUND(IFNULL(ir.nutrient_a_l,0)+IFNULL(ir.nutrient_b_l,0),2) AS nutrient_l, ir.decision, ir.source FROM irrigation_runs ir JOIN greenhouses g ON g.id=ir.greenhouse_id LEFT JOIN zones z ON z.id=ir.zone_id WHERE ir.run_date BETWEEN ? AND ? ORDER BY ir.run_date, g.code LIMIT 20000", [F, T]),
      Fertigation: await db.query("SELECT f.started_at, g.code AS greenhouse, fr.code AS recipe, f.mode, f.sp_ec, f.sp_ph, ROUND(f.supply_ec_avg,2) AS supply_ec, ROUND(f.drain_ec_end,2) AS drain_ec, ROUND(f.water_l,1) AS water_l, ROUND(f.stock_a_l,2) AS stock_a_l, ROUND(f.stock_b_l,2) AS stock_b_l, ROUND(f.acid_l,3) AS acid_l, ROUND(f.cost,2) AS cost, f.status, f.source FROM fert_runs f JOIN greenhouses g ON g.id=f.greenhouse_id LEFT JOIN fert_recipes fr ON fr.id=f.recipe_id WHERE f.started_at BETWEEN ? AND ? ORDER BY f.started_at", FT) };
    case 'energy': {
      const c = await part(user, '/energy/consumption?' + qsOf(F, T)); const pk = await internal.get(user, '/energy/peaks?' + qsOf(F, T)); const al = await internal.get(user, '/energy/allocation?' + qsOf(F, T));
      return {
        EndUse: c.by_use.map(function (x) { return { end_use: x.end_use, kwh: x.kwh, pct: x.pct }; }),
        Greenhouses: c.by_greenhouse,
        Daily: await db.query('SELECT DATE(hour_start) AS date, ROUND(SUM(load_kwh),1) AS load_kwh, ROUND(SUM(pv_kwh),1) AS pv_kwh, ROUND(SUM(import_kwh),1) AS import_kwh, ROUND(SUM(export_kwh),1) AS export_kwh, ROUND(SUM(discharge_kwh),1) AS battery_out_kwh, ROUND(MAX(peak_import_kw),1) AS peak_import_kw, ROUND(SUM(cost),2) AS net_cost FROM energy_site_hourly WHERE hour_start BETWEEN ? AND ? GROUP BY DATE(hour_start) ORDER BY date', FT),
        PeakHours: pk && pk.top ? pk.top.map(function (x) { return { hour: x.hour, peak_import_kw: x.peak_import_kw, peak_load_kw: x.peak_load_kw, pv_kw: x.pv_kw, battery_kw: x.battery_kw, heating_pct: x.heating_pct }; }) : [],
        CostAllocation: al && al.rows ? al.rows.map(function (x) { return { greenhouse: x.code, kwh: x.kwh, energy_cost: x.energy_cost, demand_cost: x.demand_cost, total_cost: x.total_cost, cost_per_kwh: x.cost_per_kwh, cost_per_m2: x.cost_per_m2 }; }) : [] };
    }
    case 'labor': {
      const l = await part(user, '/analytics/labor?' + qsOf(F, T));
      return { Summary: Object.keys(l.kpis).map(function (k) { return { measure: k, value: l.kpis[k] }; }),
        Employees: l.rows.map(function (x) { return { code: x.code, name: x.name, department: x.department, days: x.days, attendance_h: x.attendance_h, overtime_h: x.overtime_h, tasks: x.tasks, task_h: x.task_h, on_time_pct: x.on_time_pct, harvest_kg: x.harvest_kg, harvest_h: x.harvest_h, kg_per_h: x.kg_per_h, utilisation_pct: x.utilisation_pct, cost: x.cost }; }),
        TaskTypes: l.by_type, Weeks: l.weeks, Notes: [{ note: l.note }] };
    }
    case 'financial': {
      const f = await part(user, '/finance/summary?' + qsOf(F, T)); const gp = await internal.get(user, '/finance/greenhouse-profit?' + qsOf(F, T)); const pl = f.pl;
      const lines = [{ line: 'Revenue', amount: pl.revenue }];
      Object.keys(pl.cost_of_sales || {}).forEach(function (k) { if (k !== 'total') lines.push({ line: 'Cost of sales: ' + k, amount: pl.cost_of_sales[k] }); });
      lines.push({ line: 'Gross profit', amount: pl.gross_profit }, { line: 'Gross margin %', amount: pl.gross_margin_pct }, { line: 'Payroll', amount: pl.payroll });
      (pl.expenses || []).forEach(function (e) { lines.push({ line: 'Expense: ' + e.category, amount: e.amount }); });
      lines.push({ line: 'FX difference', amount: pl.fx_difference }, { line: 'Net profit', amount: pl.net_profit });
      return { ProfitAndLoss: lines, Trend: f.trend || [], Greenhouses: gp && gp.rows ? gp.rows.map(function (x) { return { greenhouse: x.code, revenue: x.revenue, materials: x.materials, labour: x.labour, electricity: x.electricity, heating: x.heating, water: x.water, overhead: x.overhead, profit: x.profit, margin_pct: x.margin_pct, harvest_kg: x.harvest_kg, cost_per_kg: x.cost_per_kg, profit_per_m2: x.profit_per_m2 }; }) : [],
        Receivables: f.ar_aging ? Object.keys(f.ar_aging).map(function (k) { return { bucket: k, amount: f.ar_aging[k] }; }) : [] };
    }
    case 'summary': return summarySheets(user, from, to, lang);
    default: throw bad('Unknown report type');
  }
}

/*
 * Period summary (SRS 3.19 "AI-generated reports"). Written from the recorded data by fixed rules and simple
 * statistics: change against the previous period of the same length, ranking of greenhouses, 3-sigma outliers in the
 * daily water and energy use, the pest-risk model and the yield model. No language model is used and nothing is
 * invented: every sentence carries the figure it is based on.
 */
async function summarySheets(user, from, to, lang) {
  const L = function (en, zh) { return lang === 'zh' ? zh : en; };
  const p = analytics.period({ from: from, to: to });
  const k = await analytics.kpis(p.from, p.to), kp = await analytics.kpis(p.prevFrom, p.prevTo);
  const res = function (x, key) { return x.resources[key] ? x.resources[key].amount : null; };
  const chg = function (a, b) { return a === null || b === null || !b ? null : r1(100 * (a - b) / b); };
  const n = function (v, d) { return v === null || v === undefined ? '—' : Number(v).toLocaleString('en-US', { maximumFractionDigits: d === undefined ? 0 : d, minimumFractionDigits: 0 }); };
  const F = []; // findings
  const add = function (area, text, value, prev, change, assess) { F.push({ area: area, finding: text, value: value, previous: prev, change_pct: change, assessment: assess }); };
  const word = { good: L('good', '良好'), attention: L('needs attention', '需关注'), info: L('for information', '供参考') };
  const better = function (c, lowerIsBetter) { return c === null ? word.info : (lowerIsBetter ? c <= 0 : c >= 0) ? word.good : Math.abs(c) < 5 ? word.info : word.attention; };
  const period = L(' than in the previous ' + p.days + ' days', '（与前 ' + p.days + ' 天相比）');

  // production, yield and quality
  const cP = chg(k.production_kg, kp.production_kg);
  add(L('Production', '生产'), cP === null ? L('Harvested ' + n(k.production_kg) + ' kg; no harvest in the previous period to compare.', '采收 ' + n(k.production_kg) + ' kg；上一期间无采收可比。')
    : L('Harvested ' + n(k.production_kg) + ' kg, ' + n(Math.abs(cP), 1) + ' % ' + (cP >= 0 ? 'more' : 'less') + period + '.', '采收 ' + n(k.production_kg) + ' kg，' + (cP >= 0 ? '增加' : '减少') + ' ' + n(Math.abs(cP), 1) + '%' + period + '。'), k.production_kg, kp.production_kg, cP, better(cP));
  if (k.yield_per_m2 !== null) { const c = chg(k.yield_per_m2, kp.yield_per_m2); add(L('Yield', '单产'), L('Completed batches yielded ' + n(k.yield_per_m2, 2) + ' kg/m²' + (c === null ? '.' : ' (' + (c >= 0 ? '+' : '') + n(c, 1) + ' %).'), '已完成批次单产 ' + n(k.yield_per_m2, 2) + ' kg/m²' + (c === null ? '。' : '（' + (c >= 0 ? '+' : '') + n(c, 1) + '%）。')), k.yield_per_m2, kp.yield_per_m2, c, better(c)); }
  if (k.quality_rate !== null) { const d = kp.quality_rate === null ? null : r1(k.quality_rate - kp.quality_rate); add(L('Quality', '质量'), L('Inspection pass rate ' + n(k.quality_rate, 1) + ' %' + (d === null ? '.' : ' (' + (d >= 0 ? '+' : '') + n(d, 1) + ' points).'), '检验合格率 ' + n(k.quality_rate, 1) + '%' + (d === null ? '。' : '（' + (d >= 0 ? '+' : '') + n(d, 1) + ' 个百分点）。')), k.quality_rate, kp.quality_rate, d, d === null ? word.info : d >= 0 ? word.good : word.attention); }

  // resource efficiency
  const per = function (x, key) { const v = res(x, key); return v !== null && x.production_kg ? v / x.production_kg : null; };
  const wkg = per(k, 'water_l'), wkgP = per(kp, 'water_l');
  if (wkg !== null) { const c = chg(wkg, wkgP); add(L('Water', '用水'), L('Water use ' + n(res(k, 'water_l') / 1000, 1) + ' m³, ' + n(wkg, 1) + ' L per kg harvested' + (c === null ? '.' : ' (' + (c >= 0 ? '+' : '') + n(c, 1) + ' %).'), '用水 ' + n(res(k, 'water_l') / 1000, 1) + ' m³，每公斤采收 ' + n(wkg, 1) + ' L' + (c === null ? '。' : '（' + (c >= 0 ? '+' : '') + n(c, 1) + '%）。')), r1(wkg), r1(wkgP), c, better(c, true)); }
  const ekg = per(k, 'energy_kwh'), ekgP = per(kp, 'energy_kwh');
  if (ekg !== null) { const c = chg(ekg, ekgP); add(L('Energy', '能源'), L('Energy use ' + n(res(k, 'energy_kwh')) + ' kWh, ' + n(ekg, 2) + ' kWh per kg harvested' + (c === null ? '.' : ' (' + (c >= 0 ? '+' : '') + n(c, 1) + ' %).'), '能耗 ' + n(res(k, 'energy_kwh')) + ' kWh，每公斤采收 ' + n(ekg, 2) + ' kWh' + (c === null ? '。' : '（' + (c >= 0 ? '+' : '') + n(c, 1) + '%）。')), r2(ekg), r2(ekgP), c, better(c, true)); }

  // greenhouses compared
  const gp = await internal.get(user, '/analytics/greenhouses?' + qsOf(p.from, p.to));
  if (gp && gp.rows.length > 1) {
    const ranked = gp.rows.filter(function (x) { return x.score !== null; }).sort(function (a, b) { return b.score - a.score; });
    if (ranked.length > 1) {
      const top = ranked[0], low = ranked[ranked.length - 1]; const bestOf = Object.keys(gp.best).filter(function (m) { return gp.best[m] === top.code; });
      const names = { kg_m2: L('yield per m²', '单产'), grade_a_pct: L('grade A share', 'A级占比'), water_l_kg: L('water per kg', '每公斤用水'), kwh_kg: L('energy per kg', '每公斤能耗'), stress_h_day: L('climate stress', '气候胁迫'), kg_per_labour_h: L('kg per labour hour', '每工时产量'), profit_per_m2: L('profit per m²', '每平方米利润'), cost_per_kg: L('cost per kg', '每公斤成本') };
      add(L('Greenhouses', '温室'), L(top.code + ' ranked first (score ' + top.score + ')' + (bestOf.length ? ', best in ' + bestOf.map(function (m) { return names[m]; }).join(', ') : '') + '; ' + low.code + ' ranked last (score ' + low.score + ').', top.code + ' 排名第一（得分 ' + top.score + '）' + (bestOf.length ? '，' + bestOf.map(function (m) { return names[m]; }).join('、') + '最佳' : '') + '；' + low.code + ' 排名最后（得分 ' + low.score + '）。'), top.score, low.score, null, word.info);
    }
    gp.rows.filter(function (x) { return x.stress_h_day !== null && x.stress_h_day >= 1; }).forEach(function (x) { add(L('Climate', '气候'), L(x.code + ' spent ' + n(x.stress_h_day, 1) + ' h a day too hot, too cold or at 95 % RH and above.', x.code + ' 每天有 ' + n(x.stress_h_day, 1) + ' 小时过热、过冷或湿度≥95%。'), x.stress_h_day, null, null, word.attention); });
  }

  // anomalies: days far from the greenhouse's own mean
  const daily = await db.query("SELECT ru.greenhouse_id, g.code, ru.usage_date AS d, ru.resource, SUM(ru.amount) AS amt FROM resource_usage ru JOIN greenhouses g ON g.id=ru.greenhouse_id WHERE ru.usage_date BETWEEN ? AND ? AND ru.resource IN ('water_l','energy_kwh') AND ru.usage_date < CURDATE() GROUP BY ru.greenhouse_id, g.code, ru.usage_date, ru.resource", [p.from, p.to]);
  const groups = {}; daily.forEach(function (x) { (groups[x.code + '|' + x.resource] = groups[x.code + '|' + x.resource] || []).push({ d: String(x.d).slice(0, 10), v: Number(x.amt) }); });
  const outliers = [];
  Object.keys(groups).forEach(function (key) {
    const xs = groups[key]; if (xs.length < 10) return;
    const m = xs.reduce(function (s, x) { return s + x.v; }, 0) / xs.length; const sd = Math.sqrt(xs.reduce(function (s, x) { return s + (x.v - m) * (x.v - m); }, 0) / (xs.length - 1));
    if (!sd || sd / Math.max(m, 1e-9) < 0.01) return;
    xs.forEach(function (x) { const z = (x.v - m) / sd; if (Math.abs(z) >= 3) outliers.push({ key: key, d: x.d, v: x.v, m: m, z: z }); });
  });
  outliers.sort(function (a, b) { return Math.abs(b.z) - Math.abs(a.z); }).slice(0, 6).forEach(function (o) {
    const parts = o.key.split('|'); const isW = parts[1] === 'water_l'; const v = isW ? o.v / 1000 : o.v, m = isW ? o.m / 1000 : o.m; const u = isW ? 'm³' : 'kWh';
    add(L('Unusual day', '异常日'), L(parts[0] + ' used ' + n(v, 1) + ' ' + u + ' of ' + (isW ? 'water' : 'energy') + ' on ' + o.d + ', against ' + n(m, 1) + ' ' + u + ' on an average day (' + n(Math.abs(o.z), 1) + ' standard deviations ' + (o.z > 0 ? 'above' : 'below') + ').', parts[0] + ' 于 ' + o.d + ' ' + (isW ? '用水' : '耗电') + ' ' + n(v, 1) + ' ' + u + '，平均每日 ' + n(m, 1) + ' ' + u + '（' + (o.z > 0 ? '高于' : '低于') + '平均 ' + n(Math.abs(o.z), 1) + ' 个标准差）。'), r1(v), r1(m), r1(100 * (o.v - o.m) / o.m), word.attention);
  });
  if (!outliers.length && Object.keys(groups).length) add(L('Unusual day', '异常日'), L('No day stood out in water or energy use (3 standard deviations from the greenhouse average).', '用水和能耗没有明显异常的日子（以偏离温室平均值 3 个标准差为准）。'), null, null, null, word.good);

  // alarms
  const al = async function (a, b) { return Number((await db.one('SELECT COUNT(*) AS n FROM alarms WHERE raised_at BETWEEN ? AND ?', [a + ' 00:00:00', b + ' 23:59:59'])).n); };
  const aN = await al(p.from, p.to), aP = await al(p.prevFrom, p.prevTo);
  add(L('Alarms', '报警'), L(aN + ' alarm' + (aN === 1 ? '' : 's') + ' raised (previous period ' + aP + ').', '共发生 ' + aN + ' 次报警（上一期间 ' + aP + ' 次）。'), aN, aP, chg(aN, aP), aN <= aP ? word.good : word.attention);

  // energy detail
  const en = await internal.get(user, '/energy/consumption?' + qsOf(p.from, p.to));
  if (en && en.total_kwh) { const top = en.by_use.slice().sort(function (a, b) { return b.kwh - a.kwh; })[0]; const USE = { heating: ['Heating', '加热'], cooling: ['Cooling', '降温'], lighting: ['Lighting', '补光'], pumping: ['Water pumping', '水泵'], air: ['Air handling and screens', '通风与幕布'], base: ['Base load', '基础负荷'] }; const un = USE[top.end_use] || [top.end_use, top.end_use]; add(L('Energy', '能源'), L(un[0] + ' took ' + n(top.pct, 1) + ' % of the ' + n(en.total_kwh) + ' kWh metered.', '在计量的 ' + n(en.total_kwh) + ' kWh 中，' + un[1] + ' 占 ' + n(top.pct, 1) + '%。'), top.pct, null, null, word.info); }
  const pk = await internal.get(user, '/energy/peaks?' + qsOf(p.from, p.to));
  if (pk && pk.limit_kw && pk.hours_over) add(L('Energy', '能源'), L(pk.hours_over + ' hours drew more than the ' + n(pk.limit_kw) + ' kW peak limit.', '有 ' + pk.hours_over + ' 小时的用电超过 ' + n(pk.limit_kw) + ' kW 需量上限。'), pk.hours_over, null, null, word.attention);

  // labour
  const lb = await internal.get(user, '/analytics/labor?' + qsOf(p.from, p.to));
  if (lb && lb.kpis.attendance_h) add(L('Labour', '劳动'), L(n(lb.kpis.attendance_h) + ' hours worked; ' + (lb.kpis.utilisation_pct === null ? '' : n(lb.kpis.utilisation_pct, 1) + ' % booked to tasks and harvest; ') + (lb.kpis.kg_per_attendance_h === null ? '' : n(lb.kpis.kg_per_attendance_h, 1) + ' kg harvested per hour worked; ') + 'overtime ' + n(lb.kpis.overtime_pct, 1) + ' %.', '出勤 ' + n(lb.kpis.attendance_h) + ' 小时；' + (lb.kpis.utilisation_pct === null ? '' : n(lb.kpis.utilisation_pct, 1) + '% 计入作业与采收；') + (lb.kpis.kg_per_attendance_h === null ? '' : '每工时采收 ' + n(lb.kpis.kg_per_attendance_h, 1) + ' kg；') + '加班 ' + n(lb.kpis.overtime_pct, 1) + '%。'), lb.kpis.kg_per_attendance_h, null, null, word.info);

  // finance
  const fin = await internal.get(user, '/finance/summary?' + qsOf(p.from, p.to));
  if (fin && fin.pl) add(L('Finance', '财务'), L('Revenue ' + n(fin.pl.revenue) + ', gross margin ' + (fin.pl.gross_margin_pct === null ? '—' : n(fin.pl.gross_margin_pct, 1) + ' %') + ', net ' + (fin.pl.net_profit >= 0 ? 'profit ' : 'loss ') + n(Math.abs(fin.pl.net_profit)) + '.', '收入 ' + n(fin.pl.revenue) + '，毛利率 ' + (fin.pl.gross_margin_pct === null ? '—' : n(fin.pl.gross_margin_pct, 1) + '%') + '，净' + (fin.pl.net_profit >= 0 ? '利润 ' : '亏损 ') + n(Math.abs(fin.pl.net_profit)) + '。'), fin.pl.net_profit, null, null, fin.pl.net_profit >= 0 ? word.good : word.attention);

  // outlook: today's pest risk and the yield model (only when the period reaches today)
  if (p.to >= db.today()) {
    const risk = await internal.get(user, '/ai/pest-risk');
    if (risk && risk.greenhouses) risk.greenhouses.forEach(function (g) { const hi = (g.pests || []).filter(function (x) { return x.level === 'high' || x.level === 'very_high'; }); if (hi.length) add(L('Crop health (now)', '作物健康（当前）'), L(g.code + ': ' + hi.map(function (x) { return x.en + ' ' + x.risk + ' %'; }).join(', ') + ' risk from the pest and disease model.', g.code + '：病虫害模型风险 ' + hi.map(function (x) { return x.zh + ' ' + x.risk + '%'; }).join('、') + '。'), g.max_risk, null, null, word.attention); });
    const hf = await internal.get(user, '/harvest/forecast');
    if (hf && hf.rows) { const end = db.formatDate(new Date(Date.now() + 28 * 864e5)).slice(0, 10); const up = hf.rows.filter(function (x) { return x.predicted_date && x.predicted_date <= end; }); const kg = up.reduce(function (s, x) { return s + Math.max(0, Number(x.predicted_kg || 0) - Number(x.harvested_kg || 0)); }, 0); add(L('Outlook', '展望'), L(up.length + ' batch' + (up.length === 1 ? '' : 'es') + ' expected to be ready in the next 4 weeks, about ' + n(kg) + ' kg (yield model).', '未来 4 周预计有 ' + up.length + ' 个批次可采收，约 ' + n(kg) + ' kg（产量模型）。'), Math.round(kg), null, null, word.info); }
  }

  const head = L(['Area', 'Finding', 'Value', 'Previous period', 'Change %', 'Assessment'], ['方面', '发现', '数值', '上一期间', '变化 %', '评价']);
  const keys = ['area', 'finding', 'value', 'previous', 'change_pct', 'assessment'];
  const findings = F.map(function (x) { const o = {}; keys.forEach(function (key, i) { o[head[i]] = x[key] === undefined ? null : x[key]; }); return o; });
  const fig = [[L('Harvested (kg)', '采收 (kg)'), k.production_kg, kp.production_kg], [L('Yield (kg/m²)', '单产 (kg/m²)'), k.yield_per_m2, kp.yield_per_m2], [L('Quality pass rate (%)', '合格率 (%)'), k.quality_rate, kp.quality_rate],
    [L('Water (m³)', '用水 (m³)'), res(k, 'water_l') === null ? null : r1(res(k, 'water_l') / 1000), res(kp, 'water_l') === null ? null : r1(res(kp, 'water_l') / 1000)], [L('Nutrient solution (L)', '营养液 (L)'), r1(res(k, 'nutrient_l')), r1(res(kp, 'nutrient_l'))],
    [L('Energy (kWh)', '能耗 (kWh)'), r1(res(k, 'energy_kwh')), r1(res(kp, 'energy_kwh'))], [L('Alarms', '报警'), aN, aP]];
  const fh = L(['Measure', 'This period', 'Previous period'], ['指标', '本期', '上一期间']);
  return {
    [L('Findings', '发现')]: findings,
    [L('Key figures', '关键指标')]: fig.map(function (x) { const o = {}; o[fh[0]] = x[0]; o[fh[1]] = x[1]; o[fh[2]] = x[2]; return o; }),
    [L('Method', '方法')]: [{ [L('Note', '说明')]: L('Written automatically from the recorded data by fixed rules: change against the previous ' + p.days + ' days (' + p.prevFrom + ' ~ ' + p.prevTo + '), greenhouse ranking, days more than 3 standard deviations from the greenhouse average, the pest-risk model and the yield model. No language model is used; every finding states the figure it rests on. Parts you have no permission for are left out.', '依据记录数据按固定规则自动撰写：与前 ' + p.days + ' 天（' + p.prevFrom + ' ~ ' + p.prevTo + '）比较、温室排名、偏离温室平均值 3 个标准差以上的日子、病虫害风险模型和产量模型。未使用语言模型；每条发现均注明所依据的数值。无权限的部分不包含在内。') }]
  };
}

/* ---------------- writing a report file ---------------- */
function xmlEsc(v) { return String(v).replace(/[&<>"']/g, function (ch) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[ch]; }).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, ''); }
function reportXml(title, meta, sheets) {
  const out = ['<?xml version="1.0" encoding="UTF-8"?>', '<report title="' + xmlEsc(title) + '">', '  <info>'];
  meta.forEach(function (m) { out.push('    <item name="' + xmlEsc(m.field) + '">' + xmlEsc(m.value) + '</item>'); });
  out.push('  </info>');
  Object.keys(sheets).forEach(function (n) {
    out.push('  <sheet name="' + xmlEsc(n) + '">');
    (sheets[n] || []).forEach(function (row) { out.push('    <row>' + Object.keys(row).map(function (c) { const v = row[c]; return '<field name="' + xmlEsc(c) + '"' + (v === null || v === undefined ? ' nil="true"/>' : (typeof v === 'number' ? ' type="number"' : '') + '>' + xmlEsc(cellText(v)) + '</field>'); }).join('') + '</row>'); });
    out.push('  </sheet>');
  });
  out.push('</report>');
  return out.join('\n');
}
function previewOf(meta, sheets) {
  const prev = { Info: [['field', 'value']].concat(meta.map(function (m) { return [m.field, m.value]; })) };
  Object.keys(sheets).forEach(function (n) { const rows = sheets[n] || []; const cols = rows.length ? Object.keys(rows[0]) : ['(no data)']; prev[n] = [cols].concat(rows.slice(0, 100).map(function (row) { return cols.map(function (c) { return cellText(row[c]); }); })); });
  return prev;
}
/** Sheet names are unique and at most 31 characters (Excel). */
function sheetName(n, used) { let s = String(n).replace(/[\\/?*[\]:]/g, ' ').slice(0, 31) || 'Sheet'; let i = 2; while (used[s]) s = String(n).slice(0, 27) + ' (' + (i++) + ')'; used[s] = 1; return s; }

/** Write the report file and its record. o: { type, name, title, from, to, format, lang, user, sheets, templateId, note } */
async function writeReport(o) {
  const lang = o.lang === 'zh' ? 'zh' : 'en';
  const meta = [{ field: lang === 'zh' ? '报告' : 'Report', value: o.title }, { field: lang === 'zh' ? '期间' : 'Period', value: o.from + ' ~ ' + o.to }, { field: lang === 'zh' ? '生成时间' : 'Generated', value: db.now() }, { field: lang === 'zh' ? '生成人' : 'Generated by', value: o.user.display_name || o.user.username }, { field: lang === 'zh' ? '系统' : 'System', value: lang === 'zh' ? BRAND.full_zh + '（' + BRAND.short + '）' : BRAND.short + ' - ' + BRAND.full_en }, { field: lang === 'zh' ? '数据来源说明' : 'Data source note', value: lang === 'zh' ? 'source=simulated 表示模拟数据，measured 表示实测数据' : 'source=simulated marks simulator data; measured marks field measurements' }];
  if (o.note) meta.push({ field: lang === 'zh' ? '说明' : 'Note', value: o.note });
  const used = { Info: 1 }; const sheets = {}; Object.keys(o.sheets).forEach(function (n) { sheets[sheetName(n, used)] = o.sheets[n] || []; });
  const base = o.type + '_' + o.from + '_' + o.to + '_' + Date.now() + Math.floor(Math.random() * 1000);
  const fmt = o.format; let fileName = base + '.' + fmt; const file = path.join(config.reportDir, fileName);
  if (fmt === 'xlsx' || fmt === 'csv') {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(meta), 'Info');
    Object.keys(sheets).forEach(function (n) { XLSX.utils.book_append_sheet(wb, sheets[n].length ? XLSX.utils.json_to_sheet(sheets[n]) : XLSX.utils.aoa_to_sheet([[lang === 'zh' ? '无数据' : 'No data in period']]), n); });
    if (fmt === 'xlsx') XLSX.writeFile(wb, file);
    else { const first = Object.keys(sheets)[0]; fs.writeFileSync(file, '﻿' + XLSX.utils.sheet_to_csv(wb.Sheets[first])); }
  } else if (fmt === 'pdf') {
    const html = path.join(config.reportDir, base + '.html');
    fs.writeFileSync(html, reportHtml(o.title, meta, sheets, lang));
    try { await printPdf(html, file); } finally { try { fs.unlinkSync(html); } catch (e) { /* ignore */ } }
  } else if (fmt === 'json') {
    fs.writeFileSync(file, JSON.stringify({ report: o.title, type: o.type, period: { from: o.from, to: o.to }, info: meta, sheets: sheets }, function (k, v) { return v instanceof Date ? db.formatDate(v) : v; }, 2));
  } else if (fmt === 'xml') {
    fs.writeFileSync(file, reportXml(o.title, meta, sheets));
  } else throw bad('Unknown format');
  if (fmt === 'pdf' || fmt === 'xml' || fmt === 'json') fs.writeFileSync(path.join(config.reportDir, base + '.preview.json'), JSON.stringify(previewOf(meta, sheets)));
  const ins = await db.query('INSERT INTO reports (name, report_type, period_start, period_end, format, file_name, language, generated_by, template_id) VALUES (?,?,?,?,?,?,?,?,?)', [String(o.name).slice(0, 150), o.type, o.from, o.to, fmt.toUpperCase(), fileName, lang, o.user.id, o.templateId || null]);
  return { id: ins.insertId, file_name: fileName };
}
function previewFile(f) { return f.replace(/\.(pdf|xml|json)$/, '.preview.json'); }

r.get('/reports', requirePerm('reports:read'), async function (req) {
  const where = []; const p = [];
  if (req.query.report_type && req.query.report_type !== 'all') { where.push('r.report_type=?'); p.push(req.query.report_type); }
  if (req.query.search) { where.push('r.name LIKE ?'); p.push('%' + String(req.query.search).slice(0, 60) + '%'); }
  if (req.query.template_id) { where.push('r.template_id=?'); p.push(Number(req.query.template_id)); }
  return { rows: await db.query('SELECT r.*, u.username FROM reports r LEFT JOIN users u ON u.id=r.generated_by' + (where.length ? ' WHERE ' + where.join(' AND ') : '') + ' ORDER BY r.id DESC LIMIT 200', p),
    types: Object.keys(REPORTS).map(function (k) { return { key: k, en: REPORTS[k].en, zh: REPORTS[k].zh, allowed: can(req.user, REPORTS[k].perm) }; }).concat([{ key: 'custom', en: 'Custom report', zh: '自定义报表', allowed: true, custom: true }]), formats: FORMATS };
});

r.post('/reports', requirePerm('reports:write'), async function (req) {
  const b = req.body || {};
  const type = coerce('report_type', { type: 'enum', required: true, values: Object.keys(REPORTS) }, b.report_type);
  if (!can(req.user, REPORTS[type].perm)) throw forbidden('This report needs the ' + REPORTS[type].perm + ' permission');
  const from = coerce('period_start', { type: 'date', required: true }, b.period_start), to = coerce('period_end', { type: 'date', required: true }, b.period_end);
  if (from > to) throw bad('period_end must be after period_start');
  const format = coerce('format', { type: 'enum', values: FORMATS }, b.format || 'xlsx');
  const lang = b.language === 'zh' ? 'zh' : 'en';
  const sheets = await reportSheets(type, from, to, req.user, lang);
  const name = b.name ? coerce('name', { type: 'string' }, b.name) : REPORTS[type][lang];
  const out = await writeReport({ type: type, name: name, title: REPORTS[type][lang], from: from, to: to, format: format, lang: lang, user: req.user, sheets: sheets });
  await audit(req, 'generate', 'reports', out.id, { type: type, format: format });
  return out;
});

const MIME = { CSV: 'text/csv; charset=utf-8', PDF: 'application/pdf', JSON: 'application/json; charset=utf-8', XML: 'application/xml; charset=utf-8', XLSX: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' };
r.get('/reports/:id/download', requirePerm('reports:read'), async function (req, res) {
  const rep = await db.one('SELECT * FROM reports WHERE id=?', [req.params.id]);
  if (!rep) throw notFound();
  const f = path.join(config.reportDir, path.basename(rep.file_name));
  if (!fs.existsSync(f)) throw notFound('Report file missing');
  res.writeHead(200, { 'Content-Type': MIME[rep.format] || 'application/octet-stream', 'Content-Disposition': 'attachment; filename="' + path.basename(rep.file_name) + '"' });
  fs.createReadStream(f).pipe(res);
});
r.get('/reports/:id/preview', requirePerm('reports:read'), async function (req) {
  const rep = await db.one('SELECT * FROM reports WHERE id=?', [req.params.id]);
  if (!rep) throw notFound();
  const f = path.join(config.reportDir, path.basename(rep.file_name));
  if (!fs.existsSync(f)) throw notFound('Report file missing');
  if (rep.format === 'PDF' || rep.format === 'XML' || rep.format === 'JSON') {
    const pj = previewFile(f);
    return { report: rep, sheets: fs.existsSync(pj) ? JSON.parse(fs.readFileSync(pj, 'utf8')) : {} };
  }
  const wb = XLSX.readFile(f);
  const out = {}; wb.SheetNames.forEach(function (n) { out[n] = XLSX.utils.sheet_to_json(wb.Sheets[n], { header: 1 }).slice(0, 101); });
  return { report: rep, sheets: out };
});
r.del('/reports/:id', requirePerm('reports:write'), async function (req) {
  const rep = await db.one('SELECT * FROM reports WHERE id=?', [req.params.id]);
  if (!rep) throw notFound();
  const f = path.join(config.reportDir, path.basename(rep.file_name));
  if (fs.existsSync(f)) fs.unlinkSync(f);
  const pj = previewFile(f);
  if (pj !== f && fs.existsSync(pj)) fs.unlinkSync(pj);
  await db.query('DELETE FROM reports WHERE id=?', [rep.id]);
  await audit(req, 'delete', 'reports', rep.id);
  return { ok: true };
});

/* ---------------- custom report templates ---------------- */
const SCHEDULES = ['none', 'daily', 'weekly', 'monthly'];
function canDataset(user, key) { return can(user, datasets.DATASETS[key].perm); }
function parseTemplate(t) { let d = {}; try { d = JSON.parse(t.definition); } catch (e) { d = {}; } t.definition = d; return t; }

r.get('/reports/datasets', requirePerm('reports:read'), async function (req) { return { datasets: datasets.list(function (p) { return can(req.user, p); }), max_rows: datasets.MAX_ROWS }; });

r.get('/report-templates', requirePerm('reports:read'), async function (req) {
  const rows = (await db.query('SELECT t.*, u.username, (SELECT COUNT(*) FROM reports x WHERE x.template_id=t.id) AS reports FROM report_templates t LEFT JOIN users u ON u.id=t.created_by ORDER BY t.name')).map(parseTemplate);
  rows.forEach(function (t) { t.allowed = !!datasets.DATASETS[t.dataset] && canDataset(req.user, t.dataset); t.next_period = t.schedule !== 'none' ? duePeriod(t.schedule, db.today()) : null; });
  return { rows: rows, schedules: SCHEDULES, formats: FORMATS };
});
function templateBody(b, user) {
  const name = coerce('name', { type: 'string', required: true }, b.name);
  if (name.length > 150) throw bad('name is too long', { field: 'name' });
  const def = datasets.normalise(b.definition);
  if (!canDataset(user, def.dataset)) throw forbidden('This dataset needs the ' + datasets.DATASETS[def.dataset].perm + ' permission');
  return { name: name, description: b.description ? String(b.description).slice(0, 255) : null, dataset: def.dataset, definition: JSON.stringify(def),
    format: coerce('format', { type: 'enum', values: FORMATS }, b.format || 'xlsx'), language: b.language === 'zh' ? 'zh' : 'en', schedule: coerce('schedule', { type: 'enum', values: SCHEDULES }, b.schedule || 'none') };
}
r.post('/report-templates', requirePerm('reports:write'), async function (req) {
  const t = templateBody(req.body || {}, req.user);
  const ins = await db.query('INSERT INTO report_templates (name, description, dataset, definition, format, language, schedule, created_by) VALUES (?,?,?,?,?,?,?,?)', [t.name, t.description, t.dataset, t.definition, t.format, t.language, t.schedule, req.user.id]);
  await audit(req, 'create', 'report_templates', ins.insertId, { name: t.name, dataset: t.dataset });
  return { id: ins.insertId };
});
r.put('/report-templates/:id', requirePerm('reports:write'), async function (req) {
  const old = await db.one('SELECT * FROM report_templates WHERE id=?', [req.params.id]); if (!old) throw notFound();
  const t = templateBody(req.body || {}, req.user);
  // a new schedule starts from the next complete period, not from the old one
  await db.query('UPDATE report_templates SET name=?, description=?, dataset=?, definition=?, format=?, language=?, schedule=?, last_period_end=IF(schedule=?, last_period_end, NULL), last_error=NULL, updated_at=NOW() WHERE id=?', [t.name, t.description, t.dataset, t.definition, t.format, t.language, t.schedule, t.schedule, old.id]);
  await audit(req, 'update', 'report_templates', old.id, { name: t.name });
  return { ok: true };
});
r.del('/report-templates/:id', requirePerm('reports:write'), async function (req) {
  const old = await db.one('SELECT * FROM report_templates WHERE id=?', [req.params.id]); if (!old) throw notFound();
  await db.query('UPDATE reports SET template_id=NULL WHERE template_id=?', [old.id]);
  await db.query('DELETE FROM report_templates WHERE id=?', [old.id]);
  await audit(req, 'delete', 'report_templates', old.id, { name: old.name });
  return { ok: true };
});
function periodBody(b) {
  const from = coerce('period_start', { type: 'date', required: true }, b.period_start), to = coerce('period_end', { type: 'date', required: true }, b.period_end);
  if (from > to) throw bad('period_end must be after period_start');
  return { from: from, to: to };
}
r.post('/report-templates/preview', requirePerm('reports:read'), async function (req) {
  const b = req.body || {}; const def = datasets.normalise(b.definition); const p = periodBody(b);
  if (!canDataset(req.user, def.dataset)) throw forbidden('This dataset needs the ' + datasets.DATASETS[def.dataset].perm + ' permission');
  const out = await datasets.run(db.query, Object.assign({}, def, { limit: Math.min(def.limit || 200, 200) }), p.from, p.to, b.language === 'zh' ? 'zh' : 'en');
  return { columns: out.columns, rows: out.rows, more: out.truncated, definition: def };
});
async function runTemplate(t, user, from, to, format) {
  const def = datasets.normalise(t.definition);
  if (!canDataset(user, def.dataset)) throw forbidden('This dataset needs the ' + datasets.DATASETS[def.dataset].perm + ' permission');
  const out = await datasets.run(db.query, def, from, to, t.language);
  const sheets = {}; sheets[out.title] = out.rows;
  return writeReport({ type: 'custom', name: t.name, title: t.name, from: from, to: to, format: format || t.format, lang: t.language, user: user, sheets: sheets, templateId: t.id,
    note: (t.description ? t.description + ' · ' : '') + (out.truncated ? (t.language === 'zh' ? '仅前 ' + datasets.MAX_ROWS + ' 行' : 'first ' + datasets.MAX_ROWS + ' rows only') : (t.language === 'zh' ? '共 ' + out.rows.length + ' 行' : out.rows.length + ' rows')) });
}
r.post('/report-templates/:id/run', requirePerm('reports:write'), async function (req) {
  const t = await db.one('SELECT * FROM report_templates WHERE id=?', [req.params.id]); if (!t) throw notFound();
  parseTemplate(t); const b = req.body || {}; const p = periodBody(b);
  const out = await runTemplate(t, req.user, p.from, p.to, b.format ? coerce('format', { type: 'enum', values: FORMATS }, b.format) : null);
  await audit(req, 'generate', 'reports', out.id, { template_id: t.id });
  return out;
});

/* ---------------- scheduled reports ---------------- */
function ymd(d) { return db.formatDate(d).slice(0, 10); }
/** The last complete period of a schedule as of a date: yesterday, last Monday-Sunday, or last month. */
function duePeriod(schedule, today) {
  const t = new Date(today + 'T12:00:00');
  if (schedule === 'daily') { const y = new Date(t); y.setDate(y.getDate() - 1); return { from: ymd(y), to: ymd(y) }; }
  if (schedule === 'weekly') { const end = new Date(t); end.setDate(end.getDate() - ((end.getDay() + 6) % 7) - 1); const st = new Date(end); st.setDate(st.getDate() - 6); return { from: ymd(st), to: ymd(end) }; }
  if (schedule === 'monthly') { const end = new Date(t.getFullYear(), t.getMonth(), 0, 12); const st = new Date(end.getFullYear(), end.getMonth(), 1, 12); return { from: ymd(st), to: ymd(end) }; }
  return null;
}
let running = false;
/** Write every scheduled report whose last complete period has not been written yet (runs every 15 minutes). */
async function runSchedules() {
  if (running) return 0; running = true; let n = 0;
  try {
    const rows = await db.query("SELECT * FROM report_templates WHERE schedule IN ('daily','weekly','monthly')");
    for (const t of rows) {
      const p = duePeriod(t.schedule, db.today());
      if (t.last_period_end && String(t.last_period_end).slice(0, 10) >= p.to) continue;
      try {
        const user = t.created_by ? await userById(t.created_by) : null;
        if (!user) throw new Error('the template owner is no longer an active user');
        if (!can(user, 'reports:write')) throw new Error('the template owner may no longer write reports');
        parseTemplate(t);
        await runTemplate(t, user, p.from, p.to, null);
        await db.query('UPDATE report_templates SET last_period_end=?, last_run_at=NOW(), last_error=NULL WHERE id=?', [p.to, t.id]); n++;
      } catch (e) {
        await db.query('UPDATE report_templates SET last_run_at=NOW(), last_error=? WHERE id=?', [String(e.message || e).slice(0, 255), t.id]);
      }
    }
  } finally { running = false; }
  return n;
}

module.exports = { router: r, runSchedules: runSchedules, duePeriod: duePeriod, REPORTS: REPORTS };
