'use strict';
/**
 * ISO 9001 quality management helpers: live KPI metrics for quality objectives (6.2), the inputs a
 * management review must consider (9.3.2). Every function takes the
 * query function (sql, params) -> Promise<rows>, like lib/erp.js, so the seed can reuse it.
 */
const pad = function (n) { return String(n).padStart(2, '0'); };
const ymd = function (d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); };
const todayStr = function () { return ymd(new Date()); };
const addDays = function (s, n) { const d = new Date(String(s).slice(0, 10) + 'T00:00:00'); d.setDate(d.getDate() + n); return ymd(d); };
const minDate = function (a, b) { return a < b ? a : b; };
const pct = function (ok, n) { return n ? Math.round(1000 * Number(ok || 0) / Number(n)) / 10 : null; };
const round = function (v, digits) { if (v === null || v === undefined || !isFinite(Number(v))) return null; const f = Math.pow(10, digits || 0); return Math.round(Number(v) * f) / f; };

/**
 * Metrics an objective can track. kind 'period' is measured over a date range (and has a monthly trend);
 * 'snapshot' is the current state. better: which direction is an improvement (sets the default direction).
 */
const METRICS = {
  quality_pass_rate: { en: 'Inspection pass rate', zh: '检验合格率', unit: '%', kind: 'period', better: 'up', clause: '8.6' },
  customer_otd: { en: 'On-time delivery to customers', zh: '客户准时交货率', unit: '%', kind: 'period', better: 'up', clause: '8.2' },
  supplier_otd: { en: 'Supplier on-time delivery', zh: '供应商准时交货率', unit: '%', kind: 'period', better: 'up', clause: '8.4' },
  capa_on_time: { en: 'CAPA closed on time', zh: 'CAPA 按期关闭率', unit: '%', kind: 'period', better: 'up', clause: '10.2' },
  alarm_response_min: { en: 'Average alarm response time', zh: '报警平均响应时间', unit: 'min', kind: 'period', better: 'down', clause: '8.5.1' },
  open_ncrs: { en: 'Open nonconformance reports', zh: '未关闭不合格报告', unit: '', kind: 'snapshot', better: 'down', clause: '8.7' },
  pm_compliance: { en: 'Preventive maintenance on schedule', zh: '预防性维护按期率', unit: '%', kind: 'snapshot', better: 'up', clause: '7.1.3' },
  calibration_compliance: { en: 'Instruments within calibration', zh: '仪表校准有效率', unit: '%', kind: 'snapshot', better: 'up', clause: '7.1.5' },
  doc_review_compliance: { en: 'Documents reviewed on time', zh: '文件按期评审率', unit: '%', kind: 'snapshot', better: 'up', clause: '7.5' },
  manual: { en: 'Manual measurement', zh: '手工录入指标', unit: '', kind: 'snapshot', better: 'up', clause: '9.1' }
};

/** Value of a metric for [from, to] (inclusive dates). Returns { value, n } with n = sample size; value null = no data. */
async function metricValue(query, metric, from, to, manual) {
  const upto = minDate(to, todayStr());
  const end = addDays(to, 1);
  let r;
  switch (metric) {
    case 'quality_pass_rate':
      r = (await query("SELECT SUM(result='passed') AS ok, COUNT(*) AS n FROM quality_inspections WHERE inspected_at >= ? AND inspected_at < ? AND result IN ('passed','failed')", [from, end]))[0];
      return { value: pct(r.ok, r.n), n: Number(r.n) };
    case 'customer_otd':
      r = (await query("SELECT SUM(delivered_at IS NOT NULL AND DATE(delivered_at) <= delivery_date) AS ok, COUNT(*) AS n FROM sales_orders WHERE delivery_date BETWEEN ? AND ? AND status NOT IN ('draft','cancelled')", [from, upto]))[0];
      return { value: pct(r.ok, r.n), n: Number(r.n) };
    case 'supplier_otd':
      r = (await query("SELECT SUM(x.open_qty <= 0 AND x.last_rcv IS NOT NULL AND x.last_rcv <= x.expected_date) AS ok, COUNT(*) AS n FROM (SELECT po.expected_date, " +
        '(SELECT MAX(DATE(g.received_at)) FROM goods_receipts g WHERE g.purchase_order_id=po.id) AS last_rcv, ' +
        '(SELECT IFNULL(SUM(l.quantity - LEAST(l.received_qty, l.quantity)),0) FROM purchase_order_lines l WHERE l.purchase_order_id=po.id) AS open_qty ' +
        "FROM purchase_orders po WHERE po.expected_date BETWEEN ? AND ? AND po.status NOT IN ('draft','cancelled')) x", [from, upto]))[0];
      return { value: pct(r.ok, r.n), n: Number(r.n) };
    case 'capa_on_time':
      r = (await query("SELECT SUM(status='completed' AND completed_at IS NOT NULL AND DATE(completed_at) <= due_date) AS ok, COUNT(*) AS n FROM capas WHERE due_date BETWEEN ? AND ?", [from, upto]))[0];
      return { value: pct(r.ok, r.n), n: Number(r.n) };
    case 'alarm_response_min':
      r = (await query('SELECT AVG(TIMESTAMPDIFF(SECOND, raised_at, acknowledged_at)) / 60 AS v, COUNT(*) AS n FROM alarms WHERE raised_at >= ? AND raised_at < ? AND acknowledged_at IS NOT NULL', [from, end]))[0];
      return { value: Number(r.n) ? round(r.v, 1) : null, n: Number(r.n) };
    case 'open_ncrs':
      r = (await query("SELECT COUNT(*) AS n FROM ncrs WHERE status='open'"))[0];
      return { value: Number(r.n), n: Number(r.n) };
    case 'pm_compliance':
      r = (await query('SELECT SUM(next_due >= CURDATE()) AS ok, COUNT(*) AS n FROM pm_plans WHERE enabled=1'))[0];
      return { value: pct(r.ok, r.n), n: Number(r.n) };
    case 'calibration_compliance':
      // Latest calibration of each instrument: compliant while its next due date has not passed.
      r = (await query('SELECT SUM(c.next_due IS NULL OR c.next_due >= CURDATE()) AS ok, COUNT(*) AS n FROM calibration_records c ' +
        'WHERE c.id = (SELECT c2.id FROM calibration_records c2 WHERE c2.device_id=c.device_id ORDER BY c2.calibrated_at DESC, c2.id DESC LIMIT 1)'))[0];
      return { value: pct(r.ok, r.n), n: Number(r.n) };
    case 'doc_review_compliance':
      r = (await query("SELECT SUM(next_review IS NULL OR next_review >= CURDATE()) AS ok, COUNT(*) AS n FROM qms_documents WHERE status='approved'"))[0];
      return { value: pct(r.ok, r.n), n: Number(r.n) };
    case 'manual':
      return { value: manual === null || manual === undefined ? null : Number(manual), n: manual === null || manual === undefined ? 0 : 1 };
    default:
      return { value: null, n: 0 };
  }
}

/** Current period of an objective: month, quarter or year to date. */
function periodRange(period, today) {
  const t = today || todayStr();
  const y = Number(t.slice(0, 4)), m = Number(t.slice(5, 7));
  if (period === 'year') return { from: y + '-01-01', to: t };
  if (period === 'quarter') return { from: y + '-' + pad(Math.floor((m - 1) / 3) * 3 + 1) + '-01', to: t };
  return { from: t.slice(0, 8) + '01', to: t };
}

/** The last n calendar months, oldest first: [{ label: 'YYYY-MM', from, to }]. */
function lastMonths(n, today) {
  const t = today || todayStr();
  const out = [];
  for (let i = n - 1; i >= 0; i--) {
    const d = new Date(Number(t.slice(0, 4)), Number(t.slice(5, 7)) - 1 - i, 1);
    const last = new Date(d.getFullYear(), d.getMonth() + 1, 0);
    out.push({ label: ymd(d).slice(0, 7), from: ymd(d), to: minDate(ymd(last), t) });
  }
  return out;
}

function judge(value, target, direction) {
  if (value === null || value === undefined) return 'no_data';
  return (direction === 'max' ? Number(value) <= Number(target) : Number(value) >= Number(target)) ? 'on_target' : 'off_target';
}

/** Objectives with their current value and status; with trend=true, period metrics get six monthly values. */
async function evaluateObjectives(query, opts) {
  const o = opts || {};
  const rows = await query('SELECT o.*, e.name AS owner_name FROM qms_objectives o LEFT JOIN employees e ON e.id=o.owner_id' + (o.all ? '' : " WHERE o.status='active'") + ' ORDER BY o.code');
  const months = o.trend ? lastMonths(6) : [];
  for (const ob of rows) {
    const def = METRICS[ob.metric] || METRICS.manual;
    const range = periodRange(ob.period);
    const m = await metricValue(query, ob.metric, range.from, range.to, ob.manual_value);
    ob.metric_en = def.en; ob.metric_zh = def.zh; ob.unit = def.unit; ob.metric_kind = def.kind;
    ob.period_from = range.from; ob.period_to = range.to;
    ob.value = m.value; ob.sample = m.n;
    ob.result = ob.status === 'active' ? judge(m.value, ob.target, ob.direction) : 'retired';
    if (o.trend && def.kind === 'period') {
      ob.trend = [];
      for (const mo of months) ob.trend.push({ month: mo.label, value: (await metricValue(query, ob.metric, mo.from, mo.to)).value });
    }
  }
  return rows;
}

const riskLevel = function (score) { return score >= 15 ? 'high' : score >= 8 ? 'medium' : 'low'; };

/**
 * Inputs to management review (ISO 9001 9.3.2 a-f), compiled live from the system for the period since the
 * previous review. Saved with the review when it is held, so the record shows what was reviewed.
 */
async function reviewInputs(query, from, to) {
  const end = addDays(to, 1);
  const one = async function (sql, p) { return (await query(sql, p || []))[0] || {}; };
  const prevActions = await one("SELECT COUNT(*) AS total, SUM(status='completed') AS completed, SUM(status='open') AS open, SUM(status='open' AND due_date < CURDATE()) AS overdue FROM qms_actions WHERE source_type='review'");
  const risks = await query("SELECT r.*, r.likelihood*r.impact AS score FROM qms_risks r WHERE r.status<>'closed'");
  const newRisks = await one('SELECT COUNT(*) AS n FROM qms_risks WHERE created_at >= ? AND created_at < ?', [from, end]);
  const objectives = await evaluateObjectives(query);
  const insp = await one("SELECT COUNT(*) AS n, SUM(result='passed') AS ok FROM quality_inspections WHERE inspected_at >= ? AND inspected_at < ?", [from, end]);
  const ncr = await one("SELECT SUM(created_at >= ? AND created_at < ?) AS raised, SUM(status='open') AS open FROM ncrs", [from, end]);
  const capa = await one("SELECT SUM(status='open') AS open, SUM(status='open' AND due_date < CURDATE()) AS overdue FROM capas");
  const capaOnTime = await metricValue(query, 'capa_on_time', from, to);
  const audits = await one("SELECT SUM(status='completed' AND actual_date BETWEEN ? AND ?) AS completed, SUM(status IN ('planned','in_progress') AND planned_date < CURDATE()) AS overdue FROM qms_audits", [from, to]);
  const findings = await query("SELECT f.finding_type, COUNT(*) AS n, SUM(f.status='open') AS open FROM qms_audit_findings f JOIN qms_audits a ON a.id=f.audit_id WHERE a.actual_date BETWEEN ? AND ? OR f.status='open' GROUP BY f.finding_type", [from, to]);
  const supplier = await metricValue(query, 'supplier_otd', from, to);
  const incoming = await one("SELECT COUNT(*) AS n, SUM(result='failed') AS failed FROM quality_inspections WHERE inspection_type='incoming' AND inspected_at >= ? AND inspected_at < ?", [from, end]);
  const customer = await metricValue(query, 'customer_otd', from, to);
  const cancelled = await one("SELECT COUNT(*) AS n FROM sales_orders WHERE status='cancelled' AND order_date BETWEEN ? AND ?", [from, to]);
  const calib = await metricValue(query, 'calibration_compliance', from, to);
  const pm = await metricValue(query, 'pm_compliance', from, to);
  const staff = await one("SELECT COUNT(*) AS n FROM employees WHERE status='active'");
  const devices = await one("SELECT COUNT(*) AS n, SUM(status IN ('fault','maintenance')) AS down FROM devices");
  const riskActions = await one("SELECT COUNT(*) AS total, SUM(status='completed') AS completed, SUM(status='open' AND due_date < CURDATE()) AS overdue FROM qms_actions WHERE source_type='risk'");
  const opportunities = await query("SELECT risk_no, title FROM qms_risks WHERE kind='opportunity' AND status<>'closed' ORDER BY risk_no");
  const ofi = await query("SELECT f.finding_no, f.description FROM qms_audit_findings f WHERE f.finding_type='opportunity' AND f.status='open' ORDER BY f.id");
  const n = function (v) { return Number(v || 0); };
  return {
    period: { from: from, to: to },
    a_previous_actions: { total: n(prevActions.total), completed: n(prevActions.completed), open: n(prevActions.open), overdue: n(prevActions.overdue) },
    b_context_changes: { open_risks: risks.filter(function (r) { return r.kind === 'risk'; }).length, high_risks: risks.filter(function (r) { return r.kind === 'risk' && riskLevel(r.score) === 'high'; }).map(function (r) { return { risk_no: r.risk_no, title: r.title, score: r.score }; }), new_entries: n(newRisks.n) },
    c_performance: {
      customer: { on_time_delivery: customer.value, orders: customer.n, cancelled_orders: n(cancelled.n) },
      objectives: objectives.map(function (o) { return { code: o.code, title: o.title, title_zh: o.title_zh, value: o.value, target: o.target, direction: o.direction, unit: o.unit, result: o.result }; }),
      product_conformity: { inspections: n(insp.n), pass_rate: pct(insp.ok, insp.n) },
      nonconformity: { ncr_raised: n(ncr.raised), ncr_open: n(ncr.open), capa_open: n(capa.open), capa_overdue: n(capa.overdue), capa_on_time: capaOnTime.value },
      monitoring: { calibration_compliance: calib.value, pm_compliance: pm.value },
      audits: { completed: n(audits.completed), overdue: n(audits.overdue), findings: findings.map(function (f) { return { type: f.finding_type, count: n(f.n), open: n(f.open) }; }) },
      external_providers: { on_time_delivery: supplier.value, orders: supplier.n, incoming_inspections: n(incoming.n), incoming_failed: n(incoming.failed) }
    },
    d_resources: { active_staff: n(staff.n), devices: n(devices.n), devices_down: n(devices.down) },
    e_risk_actions: { total: n(riskActions.total), completed: n(riskActions.completed), overdue: n(riskActions.overdue) },
    f_improvement: { opportunities: opportunities, audit_ofi: ofi }
  };
}

module.exports = { METRICS: METRICS, metricValue: metricValue, periodRange: periodRange, lastMonths: lastMonths, judge: judge, evaluateObjectives: evaluateObjectives, riskLevel: riskLevel, reviewInputs: reviewInputs, addDays: addDays, todayStr: todayStr };
