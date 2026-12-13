'use strict';
/**
 * ERP helpers shared by the API routes and the demo seed. Every function takes the query function
 * (sql, params) -> Promise<rows> so it also works inside a transaction connection.
 */
const money = function (x) { return Math.round((Number(x) || 0) * 100) / 100; };

/** ERP settings with defaults (stored in the settings table, editable in Settings → ERP). */
const ERP_DEFAULTS = { 'erp.tax_rate': 9, 'erp.ot_multiplier': 1.5, 'erp.deduction_rate': 10.5, 'erp.terms_days': 30, 'erp.std_hours': 8 };
async function erpSettings(query) {
  const rows = await query("SELECT skey, svalue FROM settings WHERE skey LIKE 'erp.%'");
  const out = Object.assign({}, ERP_DEFAULTS);
  rows.forEach(function (r) { const n = Number(r.svalue); if (r.svalue !== null && r.svalue !== '' && isFinite(n)) out[r.skey] = n; });
  return out;
}

/** INSERT a plain object (keys are trusted column names from code, never from the request). */
function insertRow(query, table, row) {
  const k = Object.keys(row);
  return query('INSERT INTO ' + table + ' (' + k.map(function (x) { return '`' + x + '`'; }).join(',') + ') VALUES (' + k.map(function () { return '?'; }).join(',') + ')', k.map(function (x) { return row[x]; }));
}
function updateRow(query, table, id, row) {
  const k = Object.keys(row);
  return query('UPDATE ' + table + ' SET ' + k.map(function (x) { return '`' + x + '`=?'; }).join(', ') + ' WHERE id=?', k.map(function (x) { return row[x]; }).concat([id]));
}

/** Next document number: prefix + 4-digit sequence (SO-2026-0001). */
async function nextDocNo(query, table, col, prefix) {
  const rows = await query('SELECT ' + col + ' AS v FROM ' + table + ' WHERE ' + col + ' LIKE ? ORDER BY id DESC LIMIT 1', [prefix + '%']);
  const n = rows.length ? parseInt(String(rows[0].v).slice(prefix.length), 10) + 1 : 1;
  return prefix + String(isNaN(n) ? 1 : n).padStart(4, '0');
}

/** Hours from a time card: worked = out - in - break (overnight shifts wrap); regular capped at the standard day. */
function attendanceHours(clockIn, clockOut, breakMin, stdHours) {
  if (!clockIn || !clockOut) return null;
  const mins = function (t) { const p = String(t).split(':'); return Number(p[0]) * 60 + Number(p[1] || 0); };
  let worked = mins(clockOut) - mins(clockIn);
  if (worked <= 0) worked += 24 * 60;
  worked = Math.max(0, worked - (Number(breakMin) || 0)) / 60;
  const std = stdHours || 8;
  return { hours: money(Math.min(std, worked)), overtime_hours: money(Math.max(0, worked - std)) };
}

/**
 * Payroll for a period. Pay basis: attendance hours (regular + overtime x multiplier).
 * An employee without any time cards in the period falls back to completed work-order labour hours,
 * so sites that only book labour on operation tasks still get a payroll.
 */
async function computePayroll(query, start, end) {
  const s = await erpSettings(query);
  const emps = await query("SELECT id, code, name, hourly_rate FROM employees WHERE status='active' ORDER BY code");
  const att = await query("SELECT employee_id, SUM(status='present') AS days, SUM(hours) AS hrs, SUM(overtime_hours) AS ot, COUNT(*) AS cards FROM attendance WHERE work_date BETWEEN ? AND ? GROUP BY employee_id", [start, end]);
  const tasks = await query("SELECT employee_id, SUM(labor_hours) AS h FROM operation_tasks WHERE status='completed' AND employee_id IS NOT NULL AND DATE(IFNULL(actual_end, plan_end)) BETWEEN ? AND ? GROUP BY employee_id", [start, end]);
  const A = {}; att.forEach(function (r) { A[r.employee_id] = r; });
  const TK = {}; tasks.forEach(function (r) { TK[r.employee_id] = Number(r.h) || 0; });
  const lines = [];
  emps.forEach(function (e) {
    const a = A[e.id]; const taskH = money(TK[e.id] || 0);
    const rate = Number(e.hourly_rate) || 0;
    const reg = a ? money(a.hrs) : taskH;
    const ot = a ? money(a.ot) : 0;
    if (!reg && !ot) return;
    const regularPay = money(reg * rate), otPay = money(ot * rate * s['erp.ot_multiplier']);
    const gross = money(regularPay + otPay), ded = money(gross * s['erp.deduction_rate'] / 100);
    lines.push({ employee_id: e.id, code: e.code, name: e.name, days_worked: a ? Number(a.days) || 0 : 0, regular_hours: reg, overtime_hours: ot, task_hours: taskH, hourly_rate: rate, regular_pay: regularPay, overtime_pay: otPay, gross: gross, deductions: ded, net: money(gross - ded), basis: a ? 'attendance' : 'tasks' });
  });
  const sum = function (k) { return money(lines.reduce(function (t, l) { return t + l[k]; }, 0)); };
  return { lines: lines, totals: { employees: lines.length, gross: sum('gross'), deductions: sum('deductions'), net: sum('net') } };
}

module.exports = { insertRow: insertRow, updateRow: updateRow, money: money, ERP_DEFAULTS: ERP_DEFAULTS, erpSettings: erpSettings, nextDocNo: nextDocNo, attendanceHours: attendanceHours, computePayroll: computePayroll };
