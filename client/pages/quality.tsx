import React, { useEffect, useState } from 'react';
import { Plus, Pencil, BadgeCheck, CheckCircle2, XCircle, FileWarning, ListChecks, Clock, Trash2, Eye } from 'lucide-react';
import { useApp } from '../lib/app';
import { api, useApi, ApiError } from '../lib/api';
import { num, dt, d } from '../lib/format';
import { Panel, Kpi, Async, Pill, Btn, Table, Select, Tabs, Modal } from '../components/ui';
import { BarChart, LineChart } from '../components/charts';
import { ResourceForm, FieldDef } from '../components/ResourceForm';
import { RecallsTab } from '../components/recalls';
import { FoodSafetyTab } from '../components/foodsafety';

/** New inspection: results are judged server-side against the crop's quality standards. */
function InspectionForm({ onClose, onSaved }: { onClose: () => void; onSaved: (r: any) => void }) {
  const { L, toast } = useApp();
  const [v, setV] = useState<any>({ inspection_type: 'production' });
  const [rows, setRows] = useState<any[]>([{ parameter: '', value: '' }]);
  const [batches, setBatches] = useState<any[]>([]); const [emps, setEmps] = useState<any[]>([]); const [stds, setStds] = useState<any[]>([]);
  const [busy, setBusy] = useState(false); const [err, setErr] = useState('');
  useEffect(() => {
    api('/batches?pageSize=200&status=in_progress').then((x) => setBatches(x.rows)).catch(() => {});
    api('/employees?pageSize=200').then((x) => setEmps(x.rows)).catch(() => {});
    api('/quality-standards?pageSize=500').then((x) => setStds(x.rows)).catch(() => {});
  }, []);
  const batch = batches.filter((b) => String(b.id) === String(v.batch_id))[0];
  const applicable = stds.filter((s) => !batch || s.crop_id === null || s.crop_id === batch.crop_id);
  const params = Array.from(new Set(applicable.map((s) => s.parameter)));
  const std = (p: string) => applicable.filter((s) => s.parameter === p && batch && s.crop_id === batch.crop_id)[0] || applicable.filter((s) => s.parameter === p)[0];
  const save = async () => {
    setBusy(true); setErr('');
    try {
      const res = await api('/quality/inspections', { method: 'POST', body: Object.assign({}, v, { inspected_at: v.inspected_at ? String(v.inspected_at).replace('T', ' ') : undefined, results: rows.filter((r) => r.parameter) }) });
      toast(res.result === 'passed' ? L('Inspection passed', '检验合格') : L('Inspection failed — NCR opened', '检验不合格 — 已开立不合格报告'), res.result === 'passed' ? 'success' : 'error');
      onSaved(res); onClose();
    } catch (e) { setErr((e as ApiError).message); } finally { setBusy(false); }
  };
  return (
    <Modal title={L('New Quality Inspection', '新建质量检验')} onClose={onClose} footer={<><Btn onClick={onClose}>{L('Cancel', '取消')}</Btn><Btn kind="primary" busy={busy} onClick={save}>{L('Submit', '提交')}</Btn></>}>
      <div className="form-grid">
        <div className="field"><label>{L('Inspection type', '检验类型')} *</label><select className="input" value={v.inspection_type} onChange={(e) => setV(Object.assign({}, v, { inspection_type: e.target.value }))}>{['incoming', 'germination', 'production', 'growth', 'final'].map((x) => <option key={x} value={x}>{x}</option>)}</select></div>
        <div className="field"><label>{L('Batch', '批次')} *</label><select className="input" value={v.batch_id || ''} onChange={(e) => setV(Object.assign({}, v, { batch_id: e.target.value }))}><option value="">{L('— select —', '— 请选择 —')}</option>{batches.map((b) => <option key={b.id} value={b.id}>{b.batch_no} · {b.crop_name}</option>)}</select></div>
        <div className="field"><label>{L('Inspector', '检验员')}</label><select className="input" value={v.inspector_id || ''} onChange={(e) => setV(Object.assign({}, v, { inspector_id: e.target.value }))}><option value="">—</option>{emps.map((x) => <option key={x.id} value={x.id}>{x.code} · {x.name}</option>)}</select></div>
        <div className="field"><label>{L('Inspected at', '检验时间')}</label><input className="input" type="datetime-local" value={v.inspected_at || ''} onChange={(e) => setV(Object.assign({}, v, { inspected_at: e.target.value }))} /></div>
      </div>
      <h4 style={{ margin: '16px 0 8px' }}>{L('Parameter Results', '参数结果')}</h4>
      {rows.map((r, i) => { const s = std(r.parameter); return (
        <div className="row" key={i} style={{ marginBottom: 8 }}>
          <select className="input" style={{ flex: 1.3 }} value={r.parameter} onChange={(e) => setRows(rows.map((x, j) => j === i ? Object.assign({}, x, { parameter: e.target.value }) : x))}><option value="">{L('— parameter —', '— 参数 —')}</option>{params.map((p) => <option key={p} value={p}>{p}</option>)}</select>
          <input className="input" type="number" step="any" style={{ flex: 1 }} placeholder={L('Value', '数值')} value={r.value} onChange={(e) => setRows(rows.map((x, j) => j === i ? Object.assign({}, x, { value: e.target.value }) : x))} />
          <span className="dim" style={{ flex: 1.2, fontSize: 12.5 }}>{s ? L('Spec', '标准') + ': ' + (s.spec_min === null ? '—' : num(s.spec_min, 1)) + ' – ' + (s.spec_max === null ? '—' : num(s.spec_max, 1)) + ' ' + (s.unit || '') : ''}</span>
          <button className="act del" onClick={() => setRows(rows.filter((_, j) => j !== i))} aria-label="remove" disabled={rows.length === 1}><Trash2 size={15} /></button>
        </div>); })}
      <Btn size="sm" icon={<Plus size={14} />} onClick={() => setRows(rows.concat([{ parameter: '', value: '' }]))}>{L('Add parameter', '添加参数')}</Btn>
      <div className="field mt"><label>{L('Notes', '备注')}</label><textarea className="input" rows={2} value={v.notes || ''} onChange={(e) => setV(Object.assign({}, v, { notes: e.target.value }))} /></div>
      {err && <p className="err-text" role="alert">{err}</p>}
    </Modal>
  );
}

function InspectionDetail({ id, onClose }: { id: number; onClose: () => void }) {
  const { L } = useApp(); const q = useApi<any>('/quality/inspections/' + id);
  return <Modal title={L('Inspection', '检验') + (q.data ? ' ' + q.data.inspection_no : '')} onClose={onClose}><Async q={q}>{(x) => <>
    <dl className="kv"><dt>{L('Batch', '批次')}</dt><dd>{x.batch_no || '—'}</dd><dt>{L('Type', '类型')}</dt><dd>{x.inspection_type}</dd><dt>{L('Date', '日期')}</dt><dd>{dt(x.inspected_at)}</dd><dt>{L('Result', '结果')}</dt><dd><Pill status={x.result} /></dd></dl>
    <Table rows={x.results} columns={[{ key: 'parameter', label: L('Parameter', '参数') }, { key: 'value', label: L('Value', '数值'), num: true, render: (r: any) => num(r.value, 2) + ' ' + (r.unit || '') }, { key: 'spec', label: L('Specification', '标准'), render: (r: any) => (r.spec_min === null ? '—' : num(r.spec_min, 1)) + ' – ' + (r.spec_max === null ? '—' : num(r.spec_max, 1)) }, { key: 'passed', label: L('Result', '结果'), render: (r: any) => r.passed ? <span className="up row" style={{ gap: 4 }}><CheckCircle2 size={14} />{L('Pass', '合格')}</span> : <span className="down row" style={{ gap: 4 }}><XCircle size={14} />{L('Fail', '不合格')}</span> }]} />
    {x.notes && <p className="dim">{x.notes}</p>}
  </>}</Async></Modal>;
}

export default function Quality() {
  const { L, lang, can } = useApp();
  const [tab, setTab] = useState('overview'); const [result, setResult] = useState('all');
  const [form, setForm] = useState<{ kind: string; v: any } | null>(null); const [detail, setDetail] = useState<number | null>(null);
  const stats = useApi<any>('/quality/stats');
  const insp = useApi<any>(tab === 'overview' || tab === 'inspections' ? '/quality/inspections?result=' + result : null);
  const ncrs = useApi<any>(tab === 'ncr' ? '/ncrs?pageSize=200' : null);
  const capas = useApi<any>(tab === 'ncr' ? '/capas?pageSize=200' : null);
  const stds = useApi<any>(tab === 'standards' ? '/quality-standards?pageSize=500' : null);
  const w = can('quality:write');
  const reload = () => { stats.reload(true); insp.reload(true); ncrs.reload(true); capas.reload(true); };
  const ncrFields: FieldDef[] = [
    { name: 'batch_id', label: L('Batch', '批次'), type: 'select', optionsFrom: { path: '/batches?pageSize=200', label: (r) => r.batch_no } },
    { name: 'severity', label: L('Severity', '严重程度'), type: 'select', options: ['minor', 'major', 'critical'].map((x) => ({ value: x, label: x })) },
    { name: 'status', label: L('Status', '状态'), type: 'select', options: [{ value: 'open', label: L('Open', '待处理') }, { value: 'closed', label: L('Closed', '已关闭') }] },
    { name: 'description', label: L('Description', '描述'), type: 'textarea', required: true }
  ];
  const capaFields: FieldDef[] = [
    { name: 'ncr_id', label: 'NCR', type: 'select', optionsFrom: { path: '/ncrs?pageSize=200', label: (r) => r.ncr_no + ' · ' + (r.batch_no || '') } },
    { name: 'action_type', label: L('Action type', '措施类型'), type: 'select', options: [{ value: 'corrective', label: L('Corrective', '纠正') }, { value: 'preventive', label: L('Preventive', '预防') }] },
    { name: 'owner_id', label: L('Owner', '负责人'), type: 'select', optionsFrom: { path: '/employees?pageSize=200', label: (r) => r.code + ' · ' + r.name } },
    { name: 'due_date', label: L('Due date', '截止日期'), type: 'date' },
    { name: 'status', label: L('Status', '状态'), type: 'select', options: [{ value: 'open', label: L('Open', '待处理') }, { value: 'completed', label: L('Completed', '已完成') }] },
    { name: 'description', label: L('Action', '措施'), type: 'textarea', required: true }
  ];
  const stdFields: FieldDef[] = [
    { name: 'crop_id', label: L('Crop (blank = all crops)', '作物（空 = 全部）'), type: 'select', optionsFrom: { path: '/crops?pageSize=200', label: (r) => r.code + ' · ' + r.name_en } },
    { name: 'parameter', label: L('Parameter', '参数'), required: true }, { name: 'unit', label: L('Unit', '单位') },
    { name: 'spec_min', label: L('Spec min', '下限'), type: 'number' }, { name: 'spec_max', label: L('Spec max', '上限'), type: 'number' }
  ];
  const inspCols = [
    { key: 'inspection_no', label: L('Inspection', '检验单'), render: (r: any) => <b>{r.inspection_no}</b> }, { key: 'inspection_type', label: L('Type', '类型') },
    { key: 'ref', label: L('Batch / Material', '批次 / 物料'), render: (r: any) => r.batch_no || r.material_name || '—' }, { key: 'inspector_name', label: L('Inspector', '检验员') },
    { key: 'inspected_at', label: L('Date', '日期'), render: (r: any) => dt(r.inspected_at) }, { key: 'result', label: L('Result', '结果'), render: (r: any) => <Pill status={r.result} /> },
    { key: 'a', label: '', render: (r: any) => <button className="act" title={L('View', '查看')} onClick={() => setDetail(r.id)}><Eye size={15} /></button> }
  ];
  return (
    <>
      <div className="page-head"><h1 className="page-title">{L('Quality Management', '质量管理')}</h1><div className="spacer" />
        {w &&<Btn kind="accent" icon={<Plus size={16} />} onClick={() => setForm({ kind: 'insp', v: {} })}>{L('New Inspection', '新建检验')}</Btn>}
      </div>
      <Async q={stats}>{(s) => <div className="kpis">
        <Kpi icon={<BadgeCheck size={24} />} color="var(--good)" label={L('Quality Rate (month)', '本月合格率')} value={s.quality_rate === null ? '—' : num(s.quality_rate, 1)} unit={s.quality_rate === null ? undefined : '%'} />
        <Kpi icon={<ListChecks size={24} />} color="var(--s2)" label={L('Inspected Batches', '已检批次')} value={s.inspected_batches} />
        <Kpi icon={<CheckCircle2 size={24} />} color="var(--info)" label={L('Passed / Failed', '合格 / 不合格')} value={s.passed + ' / ' + s.failed} />
        <Kpi icon={<FileWarning size={24} />} color="var(--critical)" label={L('Open NCRs', '未关闭不合格')} value={s.open_ncr} />
        <Kpi icon={<Clock size={24} />} color="var(--warning)" label={L('Active CAPA', '进行中CAPA')} value={s.capa_active} sub={s.capa_overdue ? <span className="down">{s.capa_overdue} {L('overdue', '已逾期')}</span> : undefined} />
      </div>}</Async>
      <Tabs value={tab} onChange={setTab} tabs={[{ key: 'overview', label: L('Overview', '概览') }, { key: 'inspections', label: L('Inspections', '检验记录') }, { key: 'ncr', label: L('NCR & CAPA', '不合格与纠正预防') }, { key: 'standards', label: L('Standards', '质量标准') }, { key: 'food_safety', label: L('Food Safety', '食品安全') }, { key: 'recalls', label: L('Recalls', '召回管理') }]} />
      {tab === 'food_safety' && <FoodSafetyTab />}
      {tab === 'recalls' && <RecallsTab canWrite={w} />}
      {tab === 'overview' && <Async q={stats}>{(s) => <>
        <div className="grid" style={{ gridTemplateColumns: 'minmax(0,1fr) minmax(0,1fr)' }}>
          <Panel title={L('Pass Rate by Parameter (this month)', '各参数合格率（本月）')}><BarChart x={s.by_parameter.map((p: any) => p.parameter)} series={[{ name: L('Pass rate %', '合格率 %'), color: 'var(--s1)', values: s.by_parameter.map((p: any) => p.pass_rate) }]} unit="%" digits={1} /></Panel>
          <Panel title={L('Quality Score — Recent Batches', '质量得分 — 近期批次')}><LineChart x={s.trend.map((t: any) => t.batch_no)} series={[{ name: L('Parameters passed %', '参数合格率 %'), color: 'var(--s1)', values: s.trend.map((t: any) => t.score), area: true }]} unit="%" yMin={0} yMax={100} /></Panel>
        </div>
        <Panel title={L('Latest Inspections', '最新检验')} style={{ marginTop: 14 }}><Async q={insp}>{(x) => <Table rows={x.rows.slice(0, 8)} columns={inspCols} />}</Async></Panel>
      </>}</Async>}
      {tab === 'inspections' && <Panel title={L('Inspection Records', '检验记录')} right={<Select value={result} onChange={setResult} options={[{ value: 'all', label: L('All Results', '全部结果') }, { value: 'passed', label: L('Passed', '合格') }, { value: 'failed', label: L('Failed', '不合格') }]} />}>
        <Async q={insp}>{(x) => <Table rows={x.rows} columns={inspCols} />}</Async>
      </Panel>}
      {tab === 'ncr' && <div className="grid" style={{ gridTemplateColumns: 'minmax(0,1fr) minmax(0,1fr)', alignItems: 'start' }}>
        <Panel title={L('Nonconformance Reports', '不合格报告')} right={w && <Btn size="sm" icon={<Plus size={14} />} onClick={() => setForm({ kind: 'ncr', v: { severity: 'major', status: 'open' } })}>NCR</Btn>}>
          <Async q={ncrs}>{(x) => <Table rows={x.rows} columns={[{ key: 'ncr_no', label: 'NCR', render: (r: any) => <b>{r.ncr_no}</b> }, { key: 'batch_no', label: L('Batch', '批次') }, { key: 'description', label: L('Description', '描述'), render: (r: any) => <span style={{ whiteSpace: 'normal' }}>{r.description}</span> }, { key: 'severity', label: L('Severity', '程度'), render: (r: any) => <Pill status={r.severity} /> }, { key: 'status', label: L('Status', '状态'), render: (r: any) => <Pill status={r.status} /> }, { key: 'a', label: '', render: (r: any) => w && <button className="act" onClick={() => setForm({ kind: 'ncr', v: r })} title={L('Edit', '编辑')}><Pencil size={15} /></button> }]} empty={L('No NCRs', '无不合格报告')} />}</Async>
        </Panel>
        <Panel title={L('Corrective & Preventive Actions', '纠正与预防措施')} right={w && <Btn size="sm" icon={<Plus size={14} />} onClick={() => setForm({ kind: 'capa', v: { action_type: 'corrective', status: 'open' } })}>CAPA</Btn>}>
          <Async q={capas}>{(x) => <Table rows={x.rows} columns={[{ key: 'capa_no', label: 'CAPA', render: (r: any) => <b>{r.capa_no}</b> }, { key: 'ncr_no', label: 'NCR' }, { key: 'action_type', label: L('Type', '类型') }, { key: 'description', label: L('Action', '措施'), render: (r: any) => <span style={{ whiteSpace: 'normal' }}>{r.description}</span> }, { key: 'owner_name', label: L('Owner', '负责人') }, { key: 'due_date', label: L('Due', '截止'), render: (r: any) => <span className={r.overdue ? 'down' : ''}>{d(r.due_date)}</span> }, { key: 'status', label: L('Status', '状态'), render: (r: any) => <Pill status={r.overdue ? 'delayed' : r.status} label={r.overdue ? L('Overdue', '逾期') : undefined} /> }, { key: 'a', label: '', render: (r: any) => w && <button className="act" onClick={() => setForm({ kind: 'capa', v: r })} title={L('Edit', '编辑')}><Pencil size={15} /></button> }]} empty={L('No CAPAs', '无纠正预防措施')} />}</Async>
        </Panel>
      </div>}
      {tab === 'standards' && <Panel title={L('Quality Standards', '质量标准')} right={w && <Btn size="sm" icon={<Plus size={14} />} onClick={() => setForm({ kind: 'std', v: {} })}>{L('Add Standard', '新增标准')}</Btn>}>
        <Async q={stds}>{(x) => <Table rows={x.rows} columns={[{ key: 'crop_name', label: L('Crop', '作物'), render: (r: any) => r.crop_name || <span className="dim">{L('All crops', '全部作物')}</span> }, { key: 'parameter', label: L('Parameter', '参数') }, { key: 'spec_min', label: L('Min', '下限'), num: true }, { key: 'spec_max', label: L('Max', '上限'), num: true }, { key: 'unit', label: L('Unit', '单位') }, { key: 'a', label: '', render: (r: any) => w && <button className="act" onClick={() => setForm({ kind: 'std', v: r })} title={L('Edit', '编辑')}><Pencil size={15} /></button> }]} />}</Async>
      </Panel>}
      {form && form.kind === 'insp' && <InspectionForm onClose={() => setForm(null)} onSaved={reload} />}
      {form && form.kind === 'ncr' && <ResourceForm title="NCR" path="/ncrs" id={form.v.id} fields={ncrFields} initial={form.v} onClose={() => setForm(null)} onSaved={reload} />}
      {form && form.kind === 'capa' && <ResourceForm title="CAPA" path="/capas" id={form.v.id} fields={capaFields} initial={form.v} onClose={() => setForm(null)} onSaved={reload} />}
      {form && form.kind === 'std' && <ResourceForm title={L('Quality Standard', '质量标准')} path="/quality-standards" id={form.v.id} fields={stdFields} initial={form.v} onClose={() => setForm(null)} onSaved={() => stds.reload()} />}
      {detail !== null && <InspectionDetail id={detail} onClose={() => setDetail(null)} />}
    </>
  );
}
