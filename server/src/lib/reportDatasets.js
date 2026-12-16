'use strict';
/**
 * Datasets for custom reports (SRS 3.19). A template picks one dataset, its columns or groupings with totals,
 * filters and a sort. Only the columns listed here can be selected, each from fixed SQL, and every value is
 * a bound parameter, so a template cannot reach other tables or run its own SQL.
 */
const { bad } = require('./http');

const N = 'num', T = 'text', D = 'date';
const c = function (key, en, zh, expr, type) { return { key: key, en: en, zh: zh, expr: expr, type: type || T }; };

const DATASETS = {
  harvests: { en: 'Harvests', zh: '采收记录', perm: 'production:read', date: 'h.harvested_on', gh: 'b.greenhouse_id', crop: 'b.crop_id',
    from: 'harvest_records h JOIN batches b ON b.id=h.batch_id JOIN crops c ON c.id=b.crop_id JOIN greenhouses g ON g.id=b.greenhouse_id LEFT JOIN employees e ON e.id=h.employee_id',
    cols: [c('harvest_no', 'Harvest no.', '采收单号', 'h.harvest_no'), c('harvested_on', 'Date', '日期', 'h.harvested_on', D), c('batch_no', 'Batch', '批次', 'b.batch_no'), c('crop', 'Crop', '作物', 'c.name_en'), c('crop_zh', 'Crop (Chinese)', '作物（中文）', 'c.name_zh'),
      c('greenhouse', 'Greenhouse', '温室', 'g.code'), c('grade', 'Grade', '等级', 'h.grade'), c('quantity_kg', 'Quantity (kg)', '数量 (kg)', 'h.quantity_kg', N), c('labour_hours', 'Labour hours', '工时', 'h.labour_hours', N),
      c('crew_size', 'Crew', '人数', 'h.crew_size', N), c('destination', 'Destination', '去向', 'h.destination'), c('picker', 'Recorded by', '记录人', 'e.name')] },
  batches: { en: 'Batches', zh: '生产批次', perm: 'production:read', date: 'b.start_date', gh: 'b.greenhouse_id', crop: 'b.crop_id',
    from: 'batches b JOIN crops c ON c.id=b.crop_id JOIN greenhouses g ON g.id=b.greenhouse_id LEFT JOIN varieties v ON v.id=b.variety_id',
    cols: [c('batch_no', 'Batch', '批次', 'b.batch_no'), c('crop', 'Crop', '作物', 'c.name_en'), c('variety', 'Variety', '品种', 'v.name'), c('greenhouse', 'Greenhouse', '温室', 'g.code'), c('start_date', 'Start', '开始', 'b.start_date', D),
      c('harvest_date', 'Harvest', '采收', 'b.harvest_date', D), c('status', 'Status', '状态', 'b.status'), c('area_m2', 'Area (m²)', '面积 (m²)', 'b.area_m2', N), c('quantity', 'Quantity', '数量', 'b.quantity', N),
      c('yield_kg', 'Yield (kg)', '产量 (kg)', 'b.yield_kg', N), c('kg_m2', 'Yield (kg/m²)', '单产 (kg/m²)', 'ROUND(b.yield_kg/NULLIF(b.area_m2,0),2)', N), c('quality_grade', 'Grade', '等级', 'b.quality_grade')] },
  resources: { en: 'Water, nutrients and energy (daily)', zh: '水、营养液与能耗（每日）', perm: 'analytics:read', date: 'ru.usage_date', gh: 'ru.greenhouse_id',
    from: 'resource_usage ru JOIN greenhouses g ON g.id=ru.greenhouse_id',
    cols: [c('usage_date', 'Date', '日期', 'ru.usage_date', D), c('greenhouse', 'Greenhouse', '温室', 'g.code'), c('resource', 'Resource', '资源', 'ru.resource'), c('amount', 'Amount', '用量', 'ru.amount', N), c('unit', 'Unit', '单位', 'ru.unit'), c('source', 'Source', '来源', 'ru.source')] },
  climate: { en: 'Climate (daily)', zh: '气候（每日）', perm: 'climate:read', date: 'cd.day', gh: 'cd.greenhouse_id',
    from: 'climate_daily cd JOIN greenhouses g ON g.id=cd.greenhouse_id',
    cols: [c('day', 'Date', '日期', 'cd.day', D), c('greenhouse', 'Greenhouse', '温室', 'g.code'), c('t_mean', 'Mean temperature (°C)', '平均温度 (°C)', 'cd.t_mean', N), c('t_min', 'Min temperature (°C)', '最低温度 (°C)', 'cd.t_min', N),
      c('t_max', 'Max temperature (°C)', '最高温度 (°C)', 'cd.t_max', N), c('rh_mean', 'Mean RH (%)', '平均湿度 (%)', 'cd.rh_mean', N), c('dli', 'DLI (mol/m²/d)', 'DLI (mol/m²/d)', 'cd.dli', N), c('co2_mean', 'Mean CO₂ (ppm)', '平均 CO₂ (ppm)', 'cd.co2_mean', N),
      c('gdd10', 'Degree-days (base 10)', '积温（10 °C）', 'cd.gdd10', N), c('h_hot', 'Hours too hot', '高温小时', 'cd.h_hot', N), c('h_cold', 'Hours too cold', '低温小时', 'cd.h_cold', N), c('h_rh95', 'Hours RH ≥ 95 %', '湿度≥95%小时', 'cd.h_rh95', N), c('source', 'Source', '来源', 'cd.source')] },
  irrigation: { en: 'Irrigation runs', zh: '灌溉记录', perm: 'irrigation:read', date: 'ir.run_date', gh: 'ir.greenhouse_id',
    from: 'irrigation_runs ir JOIN greenhouses g ON g.id=ir.greenhouse_id LEFT JOIN zones z ON z.id=ir.zone_id',
    cols: [c('run_date', 'Date', '日期', 'ir.run_date', D), c('greenhouse', 'Greenhouse', '温室', 'g.code'), c('zone', 'Zone', '区域', 'z.code'), c('trigger_type', 'Trigger', '触发', 'ir.trigger_type'), c('status', 'Status', '状态', 'ir.status'),
      c('planned_min', 'Planned (min)', '计划 (分钟)', 'ir.planned_duration_min', N), c('water_l', 'Water (L)', '水量 (L)', 'ir.water_l', N), c('nutrient_l', 'Nutrient stock (L)', '母液 (L)', 'IFNULL(ir.nutrient_a_l,0)+IFNULL(ir.nutrient_b_l,0)', N), c('source', 'Source', '来源', 'ir.source')] },
  energy: { en: 'Energy by end use (hourly)', zh: '分项能耗（每小时）', perm: 'climate:read', date: 'u.hour_start', datetime: true, gh: 'u.greenhouse_id',
    from: 'energy_use_hourly u JOIN greenhouses g ON g.id=u.greenhouse_id',
    cols: [c('hour_start', 'Hour', '小时', 'u.hour_start', D), c('day', 'Date', '日期', 'DATE(u.hour_start)', D), c('greenhouse', 'Greenhouse', '温室', 'g.code'), c('end_use', 'End use', '用途', 'u.end_use'), c('kwh', 'kWh', 'kWh', 'u.kwh', N)] },
  tasks: { en: 'Tasks and labour', zh: '作业与工时', perm: 'production:read', date: 't.plan_start', datetime: true, gh: 't.greenhouse_id',
    from: 'operation_tasks t LEFT JOIN greenhouses g ON g.id=t.greenhouse_id LEFT JOIN employees e ON e.id=t.employee_id',
    cols: [c('task_no', 'Task', '任务', 't.task_no'), c('task_type', 'Type', '类型', 't.task_type'), c('title', 'Title', '标题', 't.title'), c('greenhouse', 'Greenhouse', '温室', 'g.code'), c('employee', 'Employee', '员工', 'e.name'),
      c('plan_start', 'Planned', '计划', 'DATE(t.plan_start)', D), c('status', 'Status', '状态', 't.status'), c('labor_hours', 'Labour hours', '工时', 't.labor_hours', N)] },
  materials: { en: 'Material movements', zh: '物料出入库', perm: 'inventory:read', date: 'mt.created_at', datetime: true,
    from: 'material_transactions mt JOIN materials m ON m.id=mt.material_id JOIN material_categories mc ON mc.id=m.category_id LEFT JOIN batches b ON b.id=mt.batch_id',
    cols: [c('date', 'Date', '日期', 'DATE(mt.created_at)', D), c('code', 'Material code', '物料编码', 'm.code'), c('material', 'Material', '物料', 'm.name'), c('category', 'Category', '类别', 'mc.name'), c('txn_type', 'Movement', '类型', 'mt.txn_type'),
      c('quantity', 'Quantity', '数量', 'mt.quantity', N), c('unit', 'Unit', '单位', 'm.unit'), c('value', 'Value', '金额', 'ROUND(mt.quantity*IFNULL(mt.unit_cost,m.unit_cost),2)', N), c('lot_no', 'Lot', '批号', 'mt.lot_no'), c('batch_no', 'Batch', '生产批次', 'b.batch_no')] },
  quality: { en: 'Quality inspections', zh: '质量检验', perm: 'quality:read', date: 'qi.inspected_at', datetime: true,
    from: 'quality_inspections qi LEFT JOIN batches b ON b.id=qi.batch_id LEFT JOIN crops c ON c.id=b.crop_id',
    cols: [c('inspection_no', 'Inspection', '检验单', 'qi.inspection_no'), c('inspection_type', 'Type', '类型', 'qi.inspection_type'), c('date', 'Date', '日期', 'DATE(qi.inspected_at)', D), c('batch_no', 'Batch', '批次', 'b.batch_no'),
      c('crop', 'Crop', '作物', 'c.name_en'), c('result', 'Result', '结果', 'qi.result'), c('passed', 'Passed (1/0)', '合格 (1/0)', "IF(qi.result='passed',1,0)", N)] },
  scouting: { en: 'Pest and disease scouting', zh: '病虫害巡查', perm: 'scouting:read', date: 's.observed_on', gh: 's.greenhouse_id',
    from: 'scouting_records s JOIN greenhouses g ON g.id=s.greenhouse_id LEFT JOIN zones z ON z.id=s.zone_id',
    cols: [c('observed_on', 'Date', '日期', 's.observed_on', D), c('greenhouse', 'Greenhouse', '温室', 'g.code'), c('zone', 'Zone', '区域', 'z.code'), c('pest_code', 'Pest / disease', '病虫害', 's.pest_code'),
      c('severity', 'Severity (0-5)', '严重度 (0-5)', 's.severity', N), c('incidence_pct', 'Incidence (%)', '发生率 (%)', 's.incidence_pct', N), c('trap_count', 'Trap count', '诱捕数', 's.trap_count', N), c('action_taken', 'Action', '处理', 's.action_taken')] },
  alarms: { en: 'Alarms', zh: '报警', perm: 'alarms:read', date: 'a.raised_at', datetime: true, gh: 'a.greenhouse_id',
    from: 'alarms a LEFT JOIN greenhouses g ON g.id=a.greenhouse_id',
    cols: [c('raised_at', 'Raised', '发生时间', 'a.raised_at', D), c('day', 'Date', '日期', 'DATE(a.raised_at)', D), c('greenhouse', 'Greenhouse', '温室', 'g.code'), c('level', 'Level', '级别', 'a.level'), c('metric', 'Metric', '参数', 'a.metric'),
      c('value', 'Value', '数值', 'a.value', N), c('message', 'Message', '内容', 'a.message_en'), c('status', 'Status', '状态', 'a.status')] },
  maintenance: { en: 'Maintenance work orders', zh: '维修工单', perm: 'maintenance:read', date: 'mo.scheduled_date',
    from: 'maintenance_orders mo LEFT JOIN devices d ON d.id=mo.device_id LEFT JOIN greenhouses g ON g.id=d.greenhouse_id', gh: 'd.greenhouse_id',
    cols: [c('wo_no', 'Work order', '工单', 'mo.wo_no'), c('device', 'Device', '设备', 'd.code'), c('greenhouse', 'Greenhouse', '温室', 'g.code'), c('mtype', 'Type', '类型', 'mo.mtype'), c('priority', 'Priority', '优先级', 'mo.priority'),
      c('status', 'Status', '状态', 'mo.status'), c('scheduled_date', 'Scheduled', '计划日期', 'mo.scheduled_date', D), c('downtime_hours', 'Downtime (h)', '停机 (h)', 'mo.downtime_hours', N), c('cost', 'Cost', '费用', 'mo.cost', N)] },
  invoices: { en: 'Invoices', zh: '发票', perm: 'finance:read', date: 'i.issue_date',
    from: 'invoices i LEFT JOIN customers cu ON cu.id=i.customer_id LEFT JOIN suppliers su ON su.id=i.supplier_id',
    cols: [c('inv_no', 'Invoice', '发票号', 'i.inv_no'), c('kind', 'Kind', '类型', 'i.kind'), c('issue_date', 'Issued', '开票日期', 'i.issue_date', D), c('due_date', 'Due', '到期日', 'i.due_date', D), c('party', 'Customer / supplier', '客户/供应商', 'IFNULL(cu.name, su.name)'),
      c('currency', 'Currency', '币种', 'i.currency'), c('total', 'Total', '金额', 'i.total', N), c('paid_amount', 'Paid', '已付', 'i.paid_amount', N), c('open_amount', 'Open', '未结', 'i.total-i.paid_amount', N), c('status', 'Status', '状态', 'i.status')] }
};
const AGGS = { sum: 'SUM', avg: 'AVG', min: 'MIN', max: 'MAX', count: 'COUNT' };
const OPS = { eq: '=', ne: '<>', gt: '>', gte: '>=', lt: '<', lte: '<=', like: 'LIKE' };
const GRAINS = { day: function (e) { return 'DATE(' + e + ')'; }, week: function (e) { return "DATE_SUB(DATE(" + e + "), INTERVAL WEEKDAY(" + e + ") DAY)"; }, month: function (e) { return "DATE_FORMAT(" + e + ", '%Y-%m')"; } };
const MAX_ROWS = 50000;

function list(can) {
  return Object.keys(DATASETS).filter(function (k) { return can(DATASETS[k].perm); }).map(function (k) {
    const d = DATASETS[k];
    return { key: k, en: d.en, zh: d.zh, greenhouse_filter: !!d.gh, crop_filter: !!d.crop, columns: d.cols.map(function (x) { return { key: x.key, en: x.en, zh: x.zh, type: x.type }; }) };
  });
}

/** Check a template definition and return it in normal form. */
function normalise(def) {
  if (!def || typeof def !== 'object') throw bad('definition is required');
  const ds = DATASETS[def.dataset];
  if (!ds) throw bad('Unknown dataset', { field: 'dataset' });
  const col = function (k, field) { const x = ds.cols.filter(function (y) { return y.key === k; })[0]; if (!x) throw bad('Unknown column ' + String(k).slice(0, 40), { field: field }); return x; };
  const arr = function (v) { return Array.isArray(v) ? v : []; };
  const group = arr(def.group_by).slice(0, 4).map(function (g) {
    const k = typeof g === 'string' ? g : g && g.col; const x = col(k, 'group_by'); const grain = g && g.grain && GRAINS[g.grain] ? g.grain : null;
    if (grain && x.type !== D) throw bad('Only date columns can be grouped by day, week or month', { field: 'group_by' });
    return { col: k, grain: grain };
  });
  const measures = arr(def.measures).slice(0, 8).map(function (m) {
    const x = col(m && m.col, 'measures'); const agg = m && AGGS[m.agg] ? m.agg : null;
    if (!agg) throw bad('Measure needs sum, avg, min, max or count', { field: 'measures' });
    if (agg !== 'count' && x.type !== N) throw bad(x.en + ' is not a number: only count can be used', { field: 'measures' });
    return { col: x.key, agg: agg };
  });
  const columns = arr(def.columns).slice(0, 20).map(function (k) { return col(k, 'columns').key; });
  if (!group.length && !measures.length && !columns.length) throw bad('Choose columns, or groups with totals', { field: 'columns' });
  if ((group.length || measures.length) && columns.length) throw bad('Use either plain columns or groups with totals, not both', { field: 'columns' });
  const conditions = arr(def.filters && def.filters.conditions).slice(0, 6).map(function (f) {
    const x = col(f && f.col, 'filters'); const op = f && OPS[f.op] ? f.op : null; if (!op) throw bad('Unknown filter operator', { field: 'filters' });
    if (f.value === undefined || f.value === null || String(f.value).length > 100) throw bad('Filter value is required (at most 100 characters)', { field: 'filters' });
    if (x.type === N && op !== 'eq' && op !== 'ne' && !isFinite(Number(f.value))) throw bad(x.en + ' needs a number', { field: 'filters' });
    return { col: x.key, op: op, value: String(f.value) };
  });
  const f = def.filters || {};
  const gh = f.greenhouse_id ? Number(f.greenhouse_id) : null, crop = f.crop_id ? Number(f.crop_id) : null;
  if (gh && !ds.gh) throw bad('This dataset has no greenhouse', { field: 'filters' });
  if (crop && !ds.crop) throw bad('This dataset has no crop', { field: 'filters' });
  let sort = null;
  if (def.sort && def.sort.col) {
    const keys = (group.length || measures.length) ? group.map(function (g) { return g.col; }).concat(measures.map(function (m) { return m.agg + '_' + m.col; })) : columns;
    if (keys.indexOf(def.sort.col) < 0) throw bad('Sort by one of the selected columns', { field: 'sort' });
    sort = { col: def.sort.col, dir: def.sort.dir === 'desc' ? 'desc' : 'asc' };
  }
  const limit = def.limit ? Math.max(1, Math.min(MAX_ROWS, parseInt(def.limit, 10) || MAX_ROWS)) : null;
  return { dataset: def.dataset, columns: columns, group_by: group, measures: measures, filters: { greenhouse_id: gh, crop_id: crop, conditions: conditions }, sort: sort, limit: limit };
}

/** Run a normalised definition for a period. Rows are keyed by the column labels in the report language. */
async function run(query, def, from, to, lang) {
  const ds = DATASETS[def.dataset]; const L = function (x) { return lang === 'zh' ? x.zh : x.en; };
  const col = function (k) { return ds.cols.filter(function (y) { return y.key === k; })[0]; };
  const where = [ds.date + ' BETWEEN ? AND ?']; const p = ds.datetime ? [from + ' 00:00:00', to + ' 23:59:59'] : [from, to];
  if (def.filters.greenhouse_id) { where.push(ds.gh + '=?'); p.push(def.filters.greenhouse_id); }
  if (def.filters.crop_id) { where.push(ds.crop + '=?'); p.push(def.filters.crop_id); }
  def.filters.conditions.forEach(function (f) { const x = col(f.col); where.push(x.expr + ' ' + OPS[f.op] + ' ?'); p.push(f.op === 'like' ? '%' + f.value + '%' : x.type === N && f.op !== 'like' && isFinite(Number(f.value)) ? Number(f.value) : f.value); });
  const sel = []; const labels = [];
  let group = '';
  if (def.group_by.length || def.measures.length) {
    def.group_by.forEach(function (g, i) { const x = col(g.col); sel.push((g.grain ? GRAINS[g.grain](x.expr) : x.expr) + ' AS g' + i); labels.push({ key: g.col, label: L(x) + (g.grain ? ' (' + (lang === 'zh' ? { day: '日', week: '周', month: '月' }[g.grain] : g.grain) + ')' : ''), alias: 'g' + i }); });
    def.measures.forEach(function (m, i) { const x = col(m.col); sel.push((m.agg === 'count' ? 'COUNT(' + x.expr + ')' : 'ROUND(' + AGGS[m.agg] + '(' + x.expr + '),3)') + ' AS m' + i); labels.push({ key: m.agg + '_' + m.col, label: (lang === 'zh' ? { sum: '合计', avg: '平均', min: '最小', max: '最大', count: '计数' }[m.agg] : { sum: 'Total', avg: 'Average', min: 'Min', max: 'Max', count: 'Count' }[m.agg]) + ' ' + L(x), alias: 'm' + i }); });
    if (def.group_by.length) group = ' GROUP BY ' + def.group_by.map(function (g, i) { return 'g' + i; }).join(', ');
  } else {
    def.columns.forEach(function (k, i) { const x = col(k); sel.push(x.expr + ' AS c' + i); labels.push({ key: k, label: L(x), alias: 'c' + i }); });
  }
  let order = '';
  if (def.sort) { const l = labels.filter(function (x) { return x.key === def.sort.col; })[0]; if (l) order = ' ORDER BY ' + l.alias + ' ' + def.sort.dir.toUpperCase(); }
  else if (def.group_by.length) order = ' ORDER BY g0';
  else order = ' ORDER BY ' + ds.date;
  const limit = def.limit || MAX_ROWS;
  const rows = await query('SELECT ' + sel.join(', ') + ' FROM ' + ds.from + ' WHERE ' + where.join(' AND ') + group + order + ' LIMIT ' + (limit + 1), p);
  // two columns may share a label (e.g. sum and avg of one column get different words, but repeated picks do not)
  const seen = {}; labels.forEach(function (l) { let n = l.label; let i = 2; while (seen[n]) n = l.label + ' (' + (i++) + ')'; seen[n] = 1; l.label = n; });
  const out = rows.slice(0, limit).map(function (r) { const o = {}; labels.forEach(function (l) { const v = r[l.alias]; o[l.label] = v === null || v === undefined ? null : typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v) && (l.alias[0] === 'm' || col(l.key) && col(l.key).type === N) ? Number(v) : v; }); return o; });
  return { columns: labels.map(function (l) { return l.label; }), rows: out, truncated: rows.length > limit, title: lang === 'zh' ? ds.zh : ds.en };
}

module.exports = { DATASETS: DATASETS, list: list, normalise: normalise, run: run, MAX_ROWS: MAX_ROWS };
