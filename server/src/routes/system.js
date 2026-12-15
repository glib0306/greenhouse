'use strict';
const BRAND = require('../brand');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn, execFile } = require('child_process');
const XLSX = require('xlsx');
const { Router, bad, notFound, conflict } = require('../lib/http');
const { requirePerm, audit } = require('../lib/auth');
const { coerce } = require('../lib/resource');
const config = require('../config');
const engine = require('../cps/engine');
const sse = require('../lib/sse');
const analytics = require('./analytics');
const db = require('../db');

const r = new Router();
const startedAt = Date.now();
[config.backupDir, config.reportDir].forEach(function (d) { fs.mkdirSync(d, { recursive: true }); });

// ---------------- Reports ----------------
const REPORTS = {
  production: { en: 'Production Summary Report', zh: '生产汇总报告' },
  environmental: { en: 'Environmental Monitoring Report', zh: '环境监测报告' },
  equipment: { en: 'Equipment Operation Report', zh: '设备运行报告' },
  quality: { en: 'Quality Inspection Report', zh: '质量检验报告' },
  inventory: { en: 'Inventory Report', zh: '库存报告' },
  cost: { en: 'Cost & Resource Report', zh: '成本与资源报告' },
  traceability: { en: 'Batch Traceability Report', zh: '批次追溯报告' }
};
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
async function reportSheets(type, from, to) {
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
    default: throw bad('Unknown report type');
  }
}

r.get('/reports', requirePerm('reports:read'), async function (req) {
  const where = []; const p = [];
  if (req.query.report_type && req.query.report_type !== 'all') { where.push('r.report_type=?'); p.push(req.query.report_type); }
  if (req.query.search) { where.push('r.name LIKE ?'); p.push('%' + String(req.query.search).slice(0, 60) + '%'); }
  return { rows: await db.query('SELECT r.*, u.username FROM reports r LEFT JOIN users u ON u.id=r.generated_by' + (where.length ? ' WHERE ' + where.join(' AND ') : '') + ' ORDER BY r.id DESC LIMIT 200', p), types: Object.keys(REPORTS).map(function (k) { return { key: k, en: REPORTS[k].en, zh: REPORTS[k].zh }; }) };
});

r.post('/reports', requirePerm('reports:write'), async function (req) {
  const b = req.body || {};
  const type = coerce('report_type', { type: 'enum', required: true, values: Object.keys(REPORTS) }, b.report_type);
  const from = coerce('period_start', { type: 'date', required: true }, b.period_start), to = coerce('period_end', { type: 'date', required: true }, b.period_end);
  if (from > to) throw bad('period_end must be after period_start');
  const format = coerce('format', { type: 'enum', values: ['xlsx', 'csv', 'pdf'] }, b.format || 'xlsx');
  const lang = b.language === 'zh' ? 'zh' : 'en';
  const sheets = await reportSheets(type, from, to);
  const wb = XLSX.utils.book_new();
  const meta = [{ field: lang === 'zh' ? '报告' : 'Report', value: REPORTS[type][lang] }, { field: lang === 'zh' ? '期间' : 'Period', value: from + ' ~ ' + to }, { field: lang === 'zh' ? '生成时间' : 'Generated', value: db.now() }, { field: lang === 'zh' ? '生成人' : 'Generated by', value: req.user.display_name }, { field: lang === 'zh' ? '系统' : 'System', value: lang === 'zh' ? BRAND.full_zh + '（' + BRAND.short + '）' : BRAND.short + ' - ' + BRAND.full_en }, { field: lang === 'zh' ? '数据来源说明' : 'Data source note', value: lang === 'zh' ? 'source=simulated 表示模拟数据，measured 表示实测数据' : 'source=simulated marks simulator data; measured marks field measurements' }];
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(meta), 'Info');
  Object.keys(sheets).forEach(function (n) { XLSX.utils.book_append_sheet(wb, sheets[n].length ? XLSX.utils.json_to_sheet(sheets[n].map(function (row) { const o = {}; Object.keys(row).forEach(function (k) { o[k] = row[k]; }); return o; })) : XLSX.utils.aoa_to_sheet([[lang === 'zh' ? '无数据' : 'No data in period']]), n.slice(0, 31)); });
  const base = type + '_' + from + '_' + to + '_' + Date.now();
  let fileName;
  if (format === 'xlsx') { fileName = base + '.xlsx'; XLSX.writeFile(wb, path.join(config.reportDir, fileName)); }
  else if (format === 'pdf') {
    fileName = base + '.pdf';
    const html = path.join(config.reportDir, base + '.html');
    fs.writeFileSync(html, reportHtml(REPORTS[type][lang], meta, sheets, lang));
    try { await printPdf(html, path.join(config.reportDir, fileName)); } finally { try { fs.unlinkSync(html); } catch (e) { /* ignore */ } }
    // preview data (the PDF itself is not parsed back)
    const prev = { Info: [['field', 'value']].concat(meta.map(function (m) { return [m.field, m.value]; })) };
    Object.keys(sheets).forEach(function (n) { const rows = sheets[n]; const cols = rows.length ? Object.keys(rows[0]) : ['(no data)']; prev[n] = [cols].concat(rows.slice(0, 100).map(function (row) { return cols.map(function (c) { return cellText(row[c]); }); })); });
    fs.writeFileSync(path.join(config.reportDir, base + '.preview.json'), JSON.stringify(prev));
  }
  else { fileName = base + '.csv'; const first = Object.keys(sheets)[0]; fs.writeFileSync(path.join(config.reportDir, fileName), '﻿' + XLSX.utils.sheet_to_csv(wb.Sheets[first.slice(0, 31)])); }
  const name = b.name ? coerce('name', { type: 'string' }, b.name) : REPORTS[type][lang];
  const ins = await db.query('INSERT INTO reports (name, report_type, period_start, period_end, format, file_name, language, generated_by) VALUES (?,?,?,?,?,?,?,?)', [name, type, from, to, format.toUpperCase(), fileName, lang, req.user.id]);
  await audit(req, 'generate', 'reports', ins.insertId, { type: type });
  return { id: ins.insertId, file_name: fileName };
});

r.get('/reports/:id/download', requirePerm('reports:read'), async function (req, res) {
  const rep = await db.one('SELECT * FROM reports WHERE id=?', [req.params.id]);
  if (!rep) throw notFound();
  const f = path.join(config.reportDir, path.basename(rep.file_name));
  if (!fs.existsSync(f)) throw notFound('Report file missing');
  res.writeHead(200, { 'Content-Type': rep.format === 'CSV' ? 'text/csv; charset=utf-8' : rep.format === 'PDF' ? 'application/pdf' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': 'attachment; filename="' + path.basename(rep.file_name) + '"' });
  fs.createReadStream(f).pipe(res);
});
r.get('/reports/:id/preview', requirePerm('reports:read'), async function (req) {
  const rep = await db.one('SELECT * FROM reports WHERE id=?', [req.params.id]);
  if (!rep) throw notFound();
  const f = path.join(config.reportDir, path.basename(rep.file_name));
  if (!fs.existsSync(f)) throw notFound('Report file missing');
  if (rep.format === 'PDF') {
    const pj = f.replace(/\.pdf$/, '.preview.json');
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
  const pj = f.replace(/\.pdf$/, '.preview.json');
  if (pj !== f && fs.existsSync(pj)) fs.unlinkSync(pj);
  await db.query('DELETE FROM reports WHERE id=?', [rep.id]);
  await audit(req, 'delete', 'reports', rep.id);
  return { ok: true };
});

// ---------------- Settings & system ----------------
const SETTING_KEYS = /^(system\.name|system\.timezone|system\.date_format|backup\.auto|backup\.time|backup\.encrypt|retention\.days|notify\.alarm|notify\.email|notify\.system_log|auth\.face_login|cost\.[a-z_]+|budget\.[a-z_]+|carbon\.[a-z_]+|erp\.[a-z_]+|cps\.climate_tolerance_(?:temp|hum)|cps\.climate_(?:good|watch)_pct|cps\.valid_ranges|ai\.(?:allow_unsigned_models|diagnosis_min_validation|diagnosis_min_accuracy|diagnosis_uncertain_p|auto_retrain|min_new_batches|min_new_scouting|promote_margin|drift_factor|action_risk_pct|disease_hum_delta)|irrigation\.(?:moisture_min|moisture_max|skip_empty|stage_scaling)|control\.(?:min_dwell_s|lux_to_ppfd|lights_start|photoperiod_h|co2_min_lux|co2_vent_inhibit)|energy\.(?:tariff|co2_price_kg|co2_kg_h|produce_value_kg|auto_apply|max_dli_cut_pct|optimise_hour)|vision\.alert_pct|sim\.outdoor)$/;
/** On/off settings (stored as 'true' / 'false'). */
const BOOL_KEYS = ['backup.encrypt', 'ai.allow_unsigned_models', 'energy.auto_apply', 'ai.auto_retrain', 'auth.face_login', 'erp.auto_plan_production', 'erp.auto_purchase_drafts', 'irrigation.skip_empty', 'irrigation.stage_scaling'];

r.get('/settings', requirePerm('settings:read'), async function () {
  const rows = await db.query('SELECT skey, svalue FROM settings ORDER BY skey');
  const o = {}; rows.forEach(function (x) { o[x.skey] = x.svalue; }); return o;
});
r.put('/settings', requirePerm('settings:write'), async function (req) {
  const b = req.body || {};
  const keys = Object.keys(b);
  keys.forEach(function (k) { if (!SETTING_KEYS.test(k)) throw bad('Setting not allowed: ' + k); if (String(b[k]).length > 4000) throw bad('Value too long: ' + k); });
  if (b['sim.outdoor'] !== undefined) { try { b['sim.outdoor'] = JSON.stringify(require('../cps/simModel').normalizeOutdoor(b['sim.outdoor'], true)); } catch (e) { throw bad(e.message); } }
  if (b['retention.days'] !== undefined && !(Number(b['retention.days']) >= 30)) throw bad('retention.days must be >= 30');
  if (b['cps.valid_ranges'] !== undefined) { try { b['cps.valid_ranges'] = JSON.stringify(require('../catalogs').parseRanges(String(b['cps.valid_ranges']), 'cps.valid_ranges')); } catch (e) { throw bad(e.message); } }
  keys.forEach(function (k) { if (BOOL_KEYS.indexOf(k) >= 0 && ['true', 'false'].indexOf(String(b[k])) < 0) throw bad(k + ' must be true or false'); });
  if (b['irrigation.moisture_min'] !== undefined || b['irrigation.moisture_max'] !== undefined) {
    const cur = {}; (await db.query("SELECT skey, svalue FROM settings WHERE skey IN ('irrigation.moisture_min','irrigation.moisture_max')")).forEach(function (x) { cur[x.skey] = Number(x.svalue); });
    const lo = Number(b['irrigation.moisture_min'] !== undefined ? b['irrigation.moisture_min'] : cur['irrigation.moisture_min']), hi = Number(b['irrigation.moisture_max'] !== undefined ? b['irrigation.moisture_max'] : cur['irrigation.moisture_max']);
    if (!(lo >= 0 && hi <= 100 && lo < hi)) throw bad('Irrigation moisture band needs 0 <= min < max <= 100 %');
  }
  keys.forEach(function (k) { if (BOOL_KEYS.indexOf(k) < 0 && k !== 'cps.valid_ranges' && (/^(erp|cps|irrigation)\./.test(k) || /^ai\./.test(k)) &&(String(b[k]).trim() === '' || !(Number(b[k]) >= 0))) throw bad(k + ' must be a number >= 0'); });
  if (b['energy.tariff'] !== undefined) { try { require('../cps/scenario').hourlyPrices(String(b['energy.tariff'])); b['energy.tariff'] = JSON.stringify(JSON.parse(String(b['energy.tariff']))); } catch (e) { throw bad(e.message); } }
  const RANGES = { 'control.lux_to_ppfd': [0.005, 0.05], 'control.lights_start': [0, 23], 'control.photoperiod_h': [1, 24], 'control.co2_min_lux': [0, 100000], 'control.co2_vent_inhibit': [0, 1], 'energy.co2_price_kg': [0, 1000], 'energy.co2_kg_h': [0, 100], 'energy.produce_value_kg': [0, 100000], 'energy.max_dli_cut_pct': [0, 50], 'energy.optimise_hour': [0, 23], 'vision.alert_pct': [0, 100] };
  Object.keys(RANGES).forEach(function (k) { if (b[k] === undefined) return; const v = Number(b[k]); if (String(b[k]).trim() === '' || !(v >= RANGES[k][0] && v <= RANGES[k][1])) throw bad(k + ' must be a number from ' + RANGES[k][0] + ' to ' + RANGES[k][1]); });
  if (b['control.min_dwell_s'] !== undefined && !(String(b['control.min_dwell_s']).trim() !== '' && Number(b['control.min_dwell_s']) >= 0 && Number(b['control.min_dwell_s']) <= 3600)) throw bad('control.min_dwell_s must be a number of seconds from 0 to 3600');
  if (b['cps.climate_good_pct'] !== undefined || b['cps.climate_watch_pct'] !== undefined) {
    const cut = await require('../lib/chain').climateThresholds(db.query);
    const good = b['cps.climate_good_pct'] !== undefined ? Number(b['cps.climate_good_pct']) : cut.good, watch = b['cps.climate_watch_pct'] !== undefined ? Number(b['cps.climate_watch_pct']) : cut.watch;
    if (good > 100 || watch >= good) throw bad('Climate compliance cut-offs need 0 <= watch < good <= 100 %');
  }
  if (b['ai.auto_retrain'] !== undefined && ['true', 'false'].indexOf(String(b['ai.auto_retrain'])) < 0) throw bad('ai.auto_retrain must be true or false');
  if (b['auth.face_login'] !== undefined && ['true', 'false'].indexOf(String(b['auth.face_login'])) < 0) throw bad('auth.face_login must be true or false');
  for (const k of keys) await db.query('INSERT INTO settings (skey, svalue, updated_at) VALUES (?,?,NOW()) ON DUPLICATE KEY UPDATE svalue=VALUES(svalue), updated_at=NOW()', [k, String(b[k])]);
  if (b['sim.outdoor'] !== undefined || keys.some(function (k) { return k.indexOf('control.') === 0; })) await engine.loadSettings();
  if (b['cps.valid_ranges'] !== undefined) engine.invalidateRanges();
  if (keys.some(function (k) { return k.indexOf('irrigation.') === 0 || k.indexOf('control.') === 0 || k === 'ai.disease_hum_delta'; })) engine.requestTargets();
  await audit(req, 'update', 'settings', null, b);
  return { ok: true };
});

// Slow facts for /system/info are cached: spawning Python costs ~100 ms and an exact
// COUNT(*) over sensor_readings grows with history. A failed Python probe is retried sooner.
const infoCache = { py: undefined, pyAt: 0, readings: null, readingsAt: 0 };
function pythonVersion() {
  const ttl = infoCache.py ? 600000 : 60000;
  if (infoCache.py !== undefined && Date.now() - infoCache.pyAt < ttl) return Promise.resolve(infoCache.py);
  return new Promise(function (resolve) { execFile(config.pythonBin, ['--version'], { timeout: 5000 }, function (err, out, errOut) { resolve(err ? null : String(out || errOut).trim()); }); })
    .then(function (v) { infoCache.py = v; infoCache.pyAt = Date.now(); return v; });
}
async function readingsCount() {
  if (infoCache.readings === null || Date.now() - infoCache.readingsAt > 60000) {
    infoCache.readings = (await db.one('SELECT COUNT(*) AS n FROM sensor_readings')).n; infoCache.readingsAt = Date.now();
  }
  return infoCache.readings;
}
r.get('/system/info', requirePerm('settings:read'), async function () {
  let dbv = null, dbOk = true;
  try { dbv = (await db.one('SELECT VERSION() AS v')).v; } catch (e) { dbOk = false; }
  const counts = await db.one('SELECT (SELECT COUNT(*) FROM devices) AS devices, (SELECT COUNT(*) FROM users) AS users');
  counts.readings = await readingsCount();
  // Desktop builds ship the exported UI without Next installed; the build records the version it used.
  let nextVersion = process.env.GHN_NEXT_VERSION || null;
  if (!nextVersion) { try { nextVersion = require(path.join(config.ROOT, 'node_modules', 'next', 'package.json')).version; } catch (e) { nextVersion = null; } }
  const lastTickAge = engine.state.lastTick ? (Date.now() - new Date(engine.state.lastTick.replace(' ', 'T')).getTime()) / 1000 : null;
  const py = await pythonVersion();
  const lastBackup = await db.one("SELECT created_at, status FROM backups ORDER BY id DESC LIMIT 1");
  return {
    system_name: BRAND.short, system_full_name: BRAND.full_en, system_full_name_zh: BRAND.full_zh, version: BRAND.version, deployment: 'Local / On-Premises', database: dbv, node: process.version, python: py, next: nextVersion,
    host: os.hostname(), platform: os.platform() + ' ' + os.release(), uptime_seconds: Math.round((Date.now() - startedAt) / 1000), counts: counts,
    services: [
      { key: 'api', ok: true },
      { key: 'database', ok: dbOk },
      { key: 'device_communication', ok: lastTickAge !== null && lastTickAge < config.tickMs / 1000 * 4, detail: lastTickAge === null ? null : Math.round(lastTickAge) + 's' },
      { key: 'simulator', ok: config.simulator, detail: config.simulator ? 'on' : 'off' },
      { key: 'live_stream', ok: true, detail: sse.count() + ' clients' },
      { key: 'analytics', ok: !!py, detail: py }
    ],
    last_backup: lastBackup
  };
});

// ---------------- Backup & restore (mysqldump / mysql client) ----------------
function bin(name) { return config.mysqlBin ? path.join(config.mysqlBin, name + (process.platform === 'win32' ? '.exe' : '')) : name; }
function dbArgs() { const a = ['--host=' + config.db.host, '--port=' + config.db.port, '--user=' + config.db.user, '--default-character-set=utf8mb4']; return a; }
function dbEnv() { return Object.assign({}, process.env, { MYSQL_PWD: config.db.password || '' }); }

/*
 * Backup encryption (SRS 8.3). A backup file is "ghn_<time>.sql.enc":
 *   "GHNENC1\n" (8 bytes) | key id (8 bytes, first bytes of SHA-256 of the key) | IV (12 bytes) | AES-256-GCM ciphertext | tag (16 bytes)
 * The key is GHN_BACKUP_KEY (64 hex characters) or, when unset, a random key kept in <data>/.backup_key.
 * Keep a copy of the key away from this PC: without it an encrypted backup cannot be restored anywhere.
 * Setting backup.encrypt = false writes plain .sql dumps (older plain backups stay restorable).
 */
const ENC_MAGIC = Buffer.from('GHNENC1\n');
const ENC_HEAD = ENC_MAGIC.length + 8 + 12, ENC_TAG = 16;
function backupKey() {
  if (process.env.GHN_BACKUP_KEY) {
    if (!/^[0-9a-fA-F]{64}$/.test(process.env.GHN_BACKUP_KEY)) throw new Error('GHN_BACKUP_KEY must be 64 hexadecimal characters');
    return { key: Buffer.from(process.env.GHN_BACKUP_KEY, 'hex'), source: 'env' };
  }
  const kf = path.join(config.dataDir, '.backup_key');
  if (!fs.existsSync(kf)) fs.writeFileSync(kf, crypto.randomBytes(32).toString('hex') + '\n', { mode: 0o600 });
  const hex = fs.readFileSync(kf, 'utf8').trim();
  if (!/^[0-9a-fA-F]{64}$/.test(hex)) throw new Error('Backup key file is damaged: ' + kf);
  return { key: Buffer.from(hex, 'hex'), source: 'file' };
}
function keyId(key) { return crypto.createHash('sha256').update(key).digest().slice(0, 8); }
async function encryptBackups() { const row = await db.one("SELECT svalue FROM settings WHERE skey='backup.encrypt'"); return !row || row.svalue !== 'false'; }
/** Header of an encrypted backup, or null for a plain dump. */
function readEncHeader(file) {
  const fd = fs.openSync(file, 'r');
  try { const b = Buffer.alloc(ENC_HEAD); const n = fs.readSync(fd, b, 0, ENC_HEAD, 0); if (n < ENC_HEAD || !b.slice(0, ENC_MAGIC.length).equals(ENC_MAGIC)) return null; return { keyId: b.slice(ENC_MAGIC.length, ENC_MAGIC.length + 8), iv: b.slice(ENC_MAGIC.length + 8, ENC_HEAD) }; }
  finally { fs.closeSync(fd); }
}
/** Decrypting read stream of an encrypted backup (the GCM tag is checked when the stream ends). */
function decryptStream(file) {
  const h = readEncHeader(file);
  if (!h) throw conflict('Not an encrypted backup');
  const k = backupKey();
  if (!keyId(k.key).equals(h.keyId)) throw conflict('This backup was encrypted with a different key (key id ' + h.keyId.toString('hex') + '; current key id ' + keyId(k.key).toString('hex') + '). Set GHN_BACKUP_KEY to the key that made it.');
  const size = fs.statSync(file).size;
  if (size < ENC_HEAD + ENC_TAG) throw conflict('Encrypted backup is truncated');
  const tag = Buffer.alloc(ENC_TAG); const fd = fs.openSync(file, 'r'); fs.readSync(fd, tag, 0, ENC_TAG, size - ENC_TAG); fs.closeSync(fd);
  const dec = crypto.createDecipheriv('aes-256-gcm', k.key, h.iv); dec.setAuthTag(tag);
  return fs.createReadStream(file, { start: ENC_HEAD, end: size - ENC_TAG - 1 }).pipe(dec);
}

let backupRunning = false;
function runBackup(userId) {
  return encryptBackups().then(function (enc) { return runBackupAs(userId, enc); });
}
function runBackupAs(userId, enc) {
  if (backupRunning) return Promise.reject(conflict('A backup is already running'));
  backupRunning = true;
  return new Promise(function (resolve, reject) {
    const name = 'ghn_' + db.now().replace(/[: ]/g, '-') + (enc ? '.sql.enc' : '.sql');
    const file = path.join(config.backupDir, name);
    const out = fs.createWriteStream(file);
    let cipher = null;
    if (enc) {
      let k;
      try { k = backupKey(); } catch (e) { backupRunning = false; out.destroy(); reject(e); return; }
      const iv = crypto.randomBytes(12);
      cipher = crypto.createCipheriv('aes-256-gcm', k.key, iv);
      out.write(Buffer.concat([ENC_MAGIC, keyId(k.key), iv]));
    }
    const p = spawn(bin('mysqldump'), dbArgs().concat(['--single-transaction', '--routines', '--hex-blob', '--databases', config.db.database]), { env: dbEnv() });
    let err = '', exitCode = null, pending = 2;
    // Finish only after BOTH the process has exited and the file stream has flushed.
    const done = async function () {
      if (--pending) return;
      try {
        const size = fs.existsSync(file) ? fs.statSync(file).size : 0;
        if (exitCode !== 0 || size < 100) {
          try { fs.unlinkSync(file); } catch (e) { /* ignore */ }
          await db.query("INSERT INTO backups (file_name, size_bytes, status, message, created_by) VALUES (?,?,'failed',?,?)", [name, 0, (err || 'exit code ' + exitCode).slice(0, 250), userId || null]);
          throw new Error('Backup failed: ' + (err || 'exit code ' + exitCode).slice(0, 300));
        }
        const hash = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
        fs.writeFileSync(file + '.sha256', hash + '  ' + name + '\n'); // sidecar survives restores of the catalogue table
        const ins = await db.query("INSERT INTO backups (file_name, size_bytes, sha256, status, created_by) VALUES (?,?,?,'ok',?)", [name, size, hash, userId || null]);
        resolve({ id: ins.insertId, file_name: name, size_bytes: size, sha256: hash, encrypted: !!enc });
      } catch (e) { reject(e); } finally { backupRunning = false; }
    };
    if (cipher) {
      p.stdout.pipe(cipher);
      cipher.pipe(out, { end: false });
      cipher.on('end', function () { out.end(cipher.getAuthTag()); });
    } else p.stdout.pipe(out);
    out.on('finish', done);
    p.stderr.on('data', function (d) { err += d; });
    p.on('error', function (e) { backupRunning = false; out.destroy(); reject(new Error('mysqldump not available: ' + e.message + ' (set GHN_MYSQL_BIN)')); });
    p.on('close', function (code) { exitCode = code; done(); });
  });
}
/** Backup catalogue = dump files on disk with their .sha256 sidecar (a dump cannot contain its own catalogue row). */
function listBackupFiles() {
  return fs.readdirSync(config.backupDir).filter(function (f) { return /^ghn_[\d-]+\.sql(\.enc)?$/.test(f); }).map(function (f) {
    const full = path.join(config.backupDir, f); const st = fs.statSync(full);
    const side = full + '.sha256';
    return { file_name: f, size_bytes: st.size, created_at: db.formatDate(st.mtime), sha256: fs.existsSync(side) ? fs.readFileSync(side, 'utf8').split(/\s+/)[0] : null, encrypted: /\.enc$/.test(f) };
  }).sort(function (a, b) { return a.file_name < b.file_name ? 1 : -1; });
}
r.get('/backups', requirePerm('system:backup'), async function () {
  const failed = await db.query("SELECT file_name, message, created_at FROM backups WHERE status='failed' ORDER BY id DESC LIMIT 20");
  let enc = { enabled: await encryptBackups(), key_id: null, key_source: null, error: null };
  try { const k = backupKey(); enc.key_id = keyId(k.key).toString('hex'); enc.key_source = k.source; } catch (e) { enc.error = e.message; }
  return { rows: listBackupFiles().map(function (b) { b.status = b.sha256 ? 'ok' : 'unverified'; return b; }), failed: failed, encryption: enc };
});
/** The backup key, to keep in a safe place away from this PC (audited). */
r.get('/backups/key', requirePerm('system:backup'), async function (req) {
  const k = backupKey();
  await audit(req, 'export_key', 'backups', null, { key_id: keyId(k.key).toString('hex') });
  return { key_hex: k.key.toString('hex'), key_id: keyId(k.key).toString('hex'), source: k.source,
    note: 'Store this key offline. To restore on another PC set GHN_BACKUP_KEY to this value (or put it in <data>/.backup_key).' };
});
r.post('/backups', requirePerm('system:backup'), async function (req) { const res = await runBackup(req.user.id); await audit(req, 'backup', 'backups', res.id); return res; });
/** Restore verifies the SHA-256 sidecar before replaying the dump. A safety backup is taken first. */
r.post('/backups/restore', requirePerm('system:backup'), async function (req) {
  const b = req.body || {};
  if (b.confirm !== 'RESTORE') throw bad('Send {"confirm":"RESTORE"} to confirm - this replaces the current database');
  const bk = listBackupFiles().filter(function (x) { return x.file_name === String(b.file_name || ''); })[0];
  if (!bk) throw notFound('Backup not found');
  if (!bk.sha256) throw conflict('Backup has no integrity record (.sha256) - restore refused');
  const file = path.join(config.backupDir, bk.file_name);
  const hash = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  if (hash !== bk.sha256) throw conflict('Backup integrity check failed (SHA-256 mismatch) - restore refused');
  if (bk.encrypted) {
    // full authentication pass before anything reaches the database (GCM checks the tag at the end)
    await new Promise(function (resolve, reject) {
      let st; try { st = decryptStream(file); } catch (e) { reject(e); return; }
      st.on('data', function () {}); st.on('end', resolve);
      st.on('error', function () { reject(conflict('Encrypted backup failed authentication (wrong key or damaged file) - restore refused')); });
    });
  }
  const safety = await runBackup(req.user.id);
  await audit(req, 'restore', 'backups', null, { file: bk.file_name, safety_backup: safety.file_name });
  await new Promise(function (resolve, reject) {
    const p = spawn(bin('mysql'), dbArgs(), { env: dbEnv() });
    let err = '';
    p.stderr.on('data', function (d) { err += d; });
    p.stdin.on('error', function (e) { err += ' [stdin ' + e.code + ']'; }); // client exited early: reported via close code
    p.on('error', reject);
    p.on('close', function (code) { if (code === 0) resolve(); else { console.error('[restore] mysql exited ' + code + ': ' + err); reject(new Error('Restore failed: ' + err.slice(0, 300))); } });
    const src = bk.encrypted ? decryptStream(file) : fs.createReadStream(file);
    src.on('error', function (e) { err += ' [read ' + e.message + ']'; try { p.kill(); } catch (x) { /* ignore */ } });
    src.pipe(p.stdin);
  });
  // The audit table was replaced by the dump: record the restore again in the restored database.
  await audit(req, 'restore', 'backups', null, { file: bk.file_name, safety_backup: safety.file_name });
  return { ok: true, restored: bk.file_name, safety_backup: safety.file_name, note: 'Sessions issued after the backup may need to sign in again' };
});
r.post('/system/clean-data', requirePerm('system:backup'), async function (req) {
  const row = await db.one("SELECT svalue FROM settings WHERE skey='retention.days'");
  const days = Math.max(30, Number(row ? row.svalue : 90));
  const a = await db.query('DELETE FROM sensor_readings WHERE recorded_at < DATE_SUB(NOW(), INTERVAL ? DAY)', [days]);
  const b = await db.query('DELETE FROM events WHERE created_at < DATE_SUB(NOW(), INTERVAL ? DAY)', [days]);
  const c = await db.query("DELETE FROM device_commands WHERE created_at < DATE_SUB(NOW(), INTERVAL ? DAY)", [days]);
  await audit(req, 'clean_data', 'system', null, { days: days });
  return { retention_days: days, readings_deleted: a.affectedRows, events_deleted: b.affectedRows, commands_deleted: c.affectedRows };
});

module.exports = { router: r, runBackup: runBackup, listBackupFiles: listBackupFiles };
