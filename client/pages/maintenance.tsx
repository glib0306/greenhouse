import React, { useState } from 'react';
import { Plus, Pencil, Boxes, Activity, CalendarClock, AlertOctagon, ClipboardList, Wallet, Check, Play, CheckCircle2, Package, Trash2 } from 'lucide-react';
import { useApp } from '../lib/app';
import { api, useApi } from '../lib/api';
import { num, d, dt, today, addDays } from '../lib/format';
import { Panel, Kpi, Async, Pill, Btn, Table, Select, Tabs, Bar, SearchBox, Pager, Modal } from '../components/ui';
import { BarChart, Legend } from '../components/charts';
import { ResourceForm, FieldDef } from '../components/ResourceForm';

const CAT: Record<string, [string, string]> = { climate: ['Climate equipment', '环境设备'], irrigation: ['Irrigation system', '灌溉系统'], lighting: ['Lighting', '补光系统'], sensors: ['Sensors & controllers', '传感器与控制器'], other: ['Other', '其他'] };

export default function Maintenance() {
  const { L, lang, can, toast } = useApp();
  const [tab, setTab] = useState('overview'); const [status, setStatus] = useState('all'); const [search, setSearch] = useState(''); const [page, setPage] = useState(1);
  const [form, setForm] = useState<{ kind: string; v: any } | null>(null);
  const [parts, setParts] = useState<any>(null);
  const stats = useApi<any>('/maintenance/stats', { refreshMs: 60000 });
  const wos = useApi<any>(tab === 'orders' ? '/maintenance-orders?pageSize=20&page=' + page + '&status=' + status + '&search=' + encodeURIComponent(search) : null);
  const pms = useApi<any>(tab === 'pm' ? '/pm-plans?pageSize=300' : null);
  const cals = useApi<any>(tab === 'calibration' ? '/calibration-records?pageSize=300' : null);
  const w = can('maintenance:write');
  const reload = () => { stats.reload(true); wos.reload(true); pms.reload(true); cals.reload(true); };
  const devOpt = { path: '/devices?pageSize=500', label: (r: any) => r.code + ' · ' + r.name + (r.greenhouse_code ? ' (' + r.greenhouse_code + ')' : '') };
  const empOpt = { path: '/employees?pageSize=200', label: (r: any) => r.code + ' · ' + r.name };
  const woFields: FieldDef[] = [
    { name: 'device_id', label: L('Equipment', '设备'), type: 'select', required: true, optionsFrom: devOpt, full: true }, { name: 'issue', label: L('Issue / task', '问题 / 任务'), required: true, full: true },
    { name: 'mtype', label: L('Type', '类型'), type: 'select', options: [{ value: 'PM', label: L('Preventive (PM)', '预防性 (PM)') }, { value: 'CM', label: L('Corrective (CM)', '纠正性 (CM)') }] },
    { name: 'priority', label: L('Priority', '优先级'), type: 'select', options: ['high', 'medium', 'low'].map((p) => ({ value: p, label: p })) },
    { name: 'technician_id', label: L('Technician', '技术员'), type: 'select', optionsFrom: empOpt }, { name: 'scheduled_date', label: L('Scheduled date', '计划日期'), type: 'date' },
    { name: 'status', label: L('Status', '状态'), type: 'select', options: ['open', 'in_progress', 'completed', 'cancelled'].map((p) => ({ value: p, label: p })), hint: L('In progress sets the device to Maintenance status', '进行中会将设备状态设为维护') },
    { name: 'downtime_hours', label: L('Downtime (h)', '停机 (h)'), type: 'number' }, { name: 'cost', label: L('Cost (CNY)', '费用 (CNY)'), type: 'number' }, { name: 'notes', label: L('Notes', '备注'), type: 'textarea' }
  ];
  const pmFields: FieldDef[] = [
    { name: 'device_id', label: L('Equipment', '设备'), type: 'select', required: true, optionsFrom: devOpt, full: true }, { name: 'task', label: L('Task', '任务'), required: true, full: true },
    { name: 'interval_days', label: L('Interval (days)', '周期（天）'), type: 'number' }, { name: 'interval_hours', label: L('Interval (run hours)', '周期（运行小时）'), type: 'number' },
    { name: 'last_done', label: L('Last done', '上次完成'), type: 'date' }, { name: 'next_due', label: L('Next due', '下次到期'), type: 'date', required: true }, { name: 'enabled', label: L('Enabled', '启用'), type: 'bool' }
  ];
  const calFields: FieldDef[] = [
    { name: 'device_id', label: L('Instrument', '仪表'), type: 'select', required: true, optionsFrom: { path: '/devices?pageSize=500&device_type=sensor', label: devOpt.label }, full: true },
    { name: 'calibrated_at', label: L('Calibrated on', '校准日期'), type: 'date', required: true }, { name: 'technician_id', label: L('Technician', '技术员'), type: 'select', optionsFrom: empOpt },
    { name: 'reference_value', label: L('Reference value', '标准值'), type: 'number' }, { name: 'measured_value', label: L('Measured value', '实测值'), type: 'number' },
    { name: 'result', label: L('Result', '结果'), type: 'select', required: true, options: [{ value: 'pass', label: L('Pass', '合格') }, { value: 'adjusted', label: L('Adjusted', '已调整') }, { value: 'fail', label: L('Fail', '不合格') }] },
    { name: 'next_due', label: L('Next due', '下次到期'), type: 'date', hint: L('Updates the device calibration due date', '将更新设备校准到期日') }, { name: 'notes', label: L('Notes', '备注'), type: 'textarea' }
  ];
  const setWo = async (r: any, s: string) => { try { await api('/maintenance-orders/' + r.id, { method: 'PUT', body: { status: s } }); toast(L('Work order updated', '工单已更新'), 'success'); reload(); } catch (e) { toast((e as Error).message, 'error'); } };
  const completePm = async (id: number) => { try { await api('/pm-plans/' + id + '/complete', { method: 'POST' }); toast(L('PM task recorded; next due date advanced', '已记录保养，下次到期日已顺延'), 'success'); reload(); } catch (e) { toast((e as Error).message, 'error'); } };
  const woCols = [
    { key: 'wo_no', label: L('Work Order', '工单号'), render: (r: any) => <b>{r.wo_no}</b> }, { key: 'dev', label: L('Equipment', '设备'), render: (r: any) => r.device_code + ' · ' + r.device_name },
    { key: 'issue', label: L('Issue', '问题'), render: (r: any) => <span style={{ whiteSpace: 'normal' }}>{r.issue}</span> }, { key: 'mtype', label: L('Type', '类型'), render: (r: any) => <span className="tag">{r.mtype}</span> },
    { key: 'priority', label: L('Priority', '优先级'), render: (r: any) => <Pill status={r.priority} /> }, { key: 'technician_name', label: L('Technician', '技术员') },
    { key: 'scheduled_date', label: L('Scheduled', '计划'), render: (r: any) => d(r.scheduled_date) }, { key: 'status', label: L('Status', '状态'), render: (r: any) => <Pill status={r.status} /> },
    { key: 'a', label: '', render: (r: any) => w && <span className="actions">
      {r.status === 'open' && <button className="act" title={L('Start', '开始')} onClick={() => setWo(r, 'in_progress')}><Play size={15} /></button>}
      {r.status === 'in_progress' && <button className="act" title={L('Complete', '完成')} onClick={() => setForm({ kind: 'wo', v: Object.assign({}, r, { status: 'completed' }) })}><CheckCircle2 size={15} /></button>}
      <button className="act" title={L('Spare parts', '备件')} onClick={() => setParts(r)}><Package size={15} /></button>
      <button className="act" title={L('Edit', '编辑')} onClick={() => setForm({ kind: 'wo', v: r })}><Pencil size={15} /></button></span> }
  ];
  return (
    <>
      <div className="page-head"><h1 className="page-title">{L('Maintenance Management', '维护管理')}</h1><div className="spacer" />
        {w && <Btn kind="accent" icon={<Plus size={16} />} onClick={() => setForm({ kind: 'wo', v: { mtype: 'CM', priority: 'medium', status: 'open', scheduled_date: today() } })}>{L('New Work Order', '新建工单')}</Btn>}
      </div>
      <Async q={stats}>{(s) => <div className="kpis">
        <Kpi icon={<Boxes size={24} />} color="var(--s2)" label={L('Total Assets', '资产总数')} value={s.assets} />
        <Kpi icon={<Activity size={24} />} color="var(--good)" label={L('Running', '运行中')} value={s.running} sub={<span className="dim">{num(s.assets ? 100 * s.running / s.assets : 0, 1)}%</span>} />
        <Kpi icon={<CalendarClock size={24} />} color="var(--warning)" label={L('PM Due ≤7 d', '7天内待保养')} value={s.needs_service} />
        <Kpi icon={<AlertOctagon size={24} />} color="var(--critical)" label={L('Out of Service', '停用/故障')} value={s.out_of_service} sub={s.in_maintenance ? <span className="dim">+{s.in_maintenance} {L('in maintenance', '维护中')}</span> : undefined} />
        <Kpi icon={<ClipboardList size={24} />} color="var(--s5)" label={L('Open Work Orders', '未完成工单')} value={s.open_work_orders} />
        <Kpi icon={<Wallet size={24} />} color="var(--s3)" label={L('Cost This Month', '本月费用')} value={num(s.cost_this_month)} unit="CNY" sub={<span className="dim">{num(s.downtime_this_month, 1)} h {L('downtime', '停机')}</span>} />
      </div>}</Async>
      <Tabs value={tab} onChange={(k) => { setTab(k); setPage(1); }} tabs={[{ key: 'overview', label: L('Overview', '概览') }, { key: 'orders', label: L('Work Orders', '工单') }, { key: 'pm', label: L('Preventive Maintenance', '预防性维护') }, { key: 'calibration', label: L('Calibration', '校准记录') }, { key: 'lifecycle', label: L('Lifecycle', '生命周期') }]} />
      {tab === 'lifecycle' && <Lifecycle />}
      {parts && <PartsModal wo={parts} canWrite={!!w} onClose={() => { setParts(null); reload(); }} />}
      {tab === 'overview' && <Async q={stats}>{(s) => { const days = Array.from({ length: 30 }, (_, i) => addDays(today(), i - 29)); const v = (dd: string, t: string) => { const r = s.trend.filter((x: any) => String(x.d).slice(0, 10) === dd && x.mtype === t)[0]; return r ? r.n : 0; };
        const series = [{ name: L('Preventive (PM)', '预防性 (PM)'), color: 'var(--s1)', values: days.map((dd) => v(dd, 'PM')) }, { name: L('Corrective (CM)', '纠正性 (CM)'), color: 'var(--s2)', values: days.map((dd) => v(dd, 'CM')) }];
        return <>
          <div className="grid" style={{ gridTemplateColumns: 'minmax(0,1fr) minmax(0,1fr)', alignItems: 'start' }}>
            <Panel title={L('PM Schedule — Next 7 Days', '保养计划 — 未来7天')}>
              {s.schedule.length ? s.schedule.map((p: any) => <div className="list-row" key={p.id}><span style={{ width: 92 }} className={p.next_due < today() ? 'down' : 'dim'}>{d(p.next_due)}</span><span style={{ flex: 1 }}><b>{p.device_code}</b> {p.task}</span>{w && <Btn size="sm" icon={<Check size={14} />} onClick={() => completePm(p.id)}>{L('Done', '完成')}</Btn>}</div>) : <div className="empty">{L('No PM tasks due', '无到期保养任务')}</div>}
            </Panel>
            <Panel title={L('Equipment Availability by Category', '各类设备可用率')}>
              {s.by_category.map((c: any) => <div className="list-row" key={c.category}><span style={{ width: 170 }}>{CAT[c.category] ? (lang === 'zh' ? CAT[c.category][1] : CAT[c.category][0]) : c.category}</span><Bar value={c.rate} color={c.rate < 90 ? 'var(--warning)' : 'var(--good)'} /><span style={{ width: 110, textAlign: 'right' }}>{num(c.rate, 1)}% <span className="dim">({c.online}/{c.total})</span></span></div>)}
              <p className="dim" style={{ fontSize: 12, marginBottom: 0 }}>{L('Availability = devices currently online / registered.', '可用率 = 当前在线设备 / 注册设备。')}</p>
            </Panel>
          </div>
          <div className="grid mt" style={{ gridTemplateColumns: 'minmax(0,1fr) minmax(0,1fr)', alignItems: 'start' }}>
            <Panel title={L('Work Orders — Last 30 Days', '近30天工单')}><Legend items={series} /><BarChart x={days} xFormat={(x) => x.slice(5)} series={series} stacked height={210} /></Panel>
            <Panel title={L('Recent Work Orders', '最近工单')}><Table rows={s.recent} columns={woCols.filter((c) => ['wo_no', 'dev', 'mtype', 'status'].indexOf(c.key) >= 0)} /></Panel>
          </div>
        </>; }}</Async>}
      {tab === 'orders' && <Panel title={L('Work Orders', '工单')} right={<><Select value={status} onChange={(v) => { setStatus(v); setPage(1); }} options={[{ value: 'all', label: L('All Status', '全部状态') }].concat(['open', 'in_progress', 'completed', 'cancelled'].map((x) => ({ value: x, label: x })))} /><SearchBox value={search} onChange={(v) => { setSearch(v); setPage(1); }} placeholder={L('Search work order…', '搜索工单…')} /></>}>
        <Async q={wos}>{(x) => <><Table rows={x.rows} columns={woCols} /><Pager page={x.page} pageSize={x.pageSize} total={x.total} onPage={setPage} /></>}</Async>
      </Panel>}
      {tab === 'pm' && <Panel title={L('Preventive Maintenance Plans', '预防性维护计划')} right={w && <Btn size="sm" icon={<Plus size={14} />} onClick={() => setForm({ kind: 'pm', v: { interval_days: 30, next_due: addDays(today(), 30), enabled: 1 } })}>{L('Add Plan', '新增计划')}</Btn>}>
        <Async q={pms}>{(x) => <Table rows={x.rows} columns={[
          { key: 'dev', label: L('Equipment', '设备'), render: (r: any) => <b>{r.device_code}</b> }, { key: 'device_name', label: L('Name', '名称') }, { key: 'task', label: L('Task', '任务') },
          { key: 'interval', label: L('Interval', '周期'), render: (r: any) => (r.interval_days ? r.interval_days + ' ' + L('d', '天') : '') + (r.interval_hours ? ' / ' + r.interval_hours + ' h' : '') },
          { key: 'last_done', label: L('Last done', '上次'), render: (r: any) => d(r.last_done) }, { key: 'next_due', label: L('Next due', '下次到期'), render: (r: any) => <span className={r.next_due < today() ? 'down' : ''}>{d(r.next_due)}</span> },
          { key: 'enabled', label: L('Enabled', '启用'), render: (r: any) => <Pill status={r.enabled ? 'active' : 'inactive'} /> },
          { key: 'a', label: '', render: (r: any) => w && <span className="actions"><button className="act" title={L('Mark done', '标记完成')} onClick={() => completePm(r.id)}><Check size={15} /></button><button className="act" title={L('Edit', '编辑')} onClick={() => setForm({ kind: 'pm', v: r })}><Pencil size={15} /></button></span> }
        ]} />}</Async>
      </Panel>}
      {tab === 'calibration' && <Panel title={L('Calibration Records', '校准记录')} right={w && <Btn size="sm" icon={<Plus size={14} />} onClick={() => setForm({ kind: 'cal', v: { calibrated_at: today(), result: 'pass', next_due: addDays(today(), 180) } })}>{L('Record Calibration', '记录校准')}</Btn>}>
        <Async q={cals}>{(x) => <Table rows={x.rows} columns={[
          { key: 'calibrated_at', label: L('Date', '日期'), render: (r: any) => d(r.calibrated_at) }, { key: 'dev', label: L('Instrument', '仪表'), render: (r: any) => r.device_code + ' · ' + r.device_name },
          { key: 'reference_value', label: L('Reference', '标准值'), num: true }, { key: 'measured_value', label: L('Measured', '实测值'), num: true },
          { key: 'err', label: L('Error', '误差'), num: true, render: (r: any) => r.reference_value === null || r.measured_value === null ? '—' : num(r.measured_value - r.reference_value, 2) },
          { key: 'result', label: L('Result', '结果'), render: (r: any) => <Pill status={r.result === 'pass' ? 'passed' : r.result === 'fail' ? 'failed' : 'warning'} label={r.result === 'adjusted' ? L('Adjusted', '已调整') : undefined} /> },
          { key: 'next_due', label: L('Next due', '下次到期'), render: (r: any) => d(r.next_due) }, { key: 'notes', label: L('Notes', '备注') }
        ]} empty={L('No calibration records', '无校准记录')} />}</Async>
      </Panel>}
      {form && form.kind === 'wo' && <ResourceForm title={form.v.id ? L('Work Order', '工单') + ' ' + form.v.wo_no : L('New Work Order', '新建工单')} path="/maintenance-orders" id={form.v.id} fields={woFields} initial={form.v} onClose={() => setForm(null)} onSaved={reload} />}
      {form && form.kind === 'pm' && <ResourceForm title={L('PM Plan', '保养计划')} path="/pm-plans" id={form.v.id} fields={pmFields} initial={form.v} onClose={() => setForm(null)} onSaved={reload} />}
      {form && form.kind === 'cal' && <ResourceForm title={L('Calibration Record', '校准记录')} path="/calibration-records" fields={calFields} initial={form.v} onClose={() => setForm(null)} onSaved={reload} />}
    </>
  );
}

/** Spare parts issued to a work order: consumed from stock and added to its cost; returned while the order is open. */
function PartsModal({ wo, canWrite, onClose }: { wo: any; canWrite: boolean; onClose: () => void }) {
  const { L, lang, toast } = useApp();
  const q = useApi<any>('/maintenance-orders/' + wo.id + '/parts');
  const mats = useApi<any>('/materials?pageSize=500');
  const [mid, setMid] = useState(''); const [qty, setQty] = useState('1'); const [busy, setBusy] = useState(false);
  const open = wo.status !== 'completed' && wo.status !== 'cancelled';
  const issue = () => { setBusy(true); api('/maintenance-orders/' + wo.id + '/parts', { method: 'POST', body: { material_id: Number(mid), quantity: Number(qty) } }).then(() => { toast(L('Part issued from stock', '备件已出库'), 'success'); setMid(''); setQty('1'); q.reload(true); }).catch((e: any) => toast(e.message, 'error')).finally(() => setBusy(false)); };
  const back = (p: any) => api('/maintenance-orders/' + wo.id + '/parts/' + p.id, { method: 'DELETE' }).then(() => { toast(L('Part returned to stock', '备件已退回库存'), 'success'); q.reload(true); }).catch((e: any) => toast(e.message, 'error'));
  return <Modal title={L('Spare parts · ', '备件 · ') + wo.wo_no} onClose={onClose}>
    <Async q={q}>{(x) => <>
      <Table rows={x.rows} columns={[{ key: 'material', label: L('Part', '备件'), render: (r: any) => r.material_code + ' · ' + (lang === 'zh' && r.material_name_zh ? r.material_name_zh : r.material_name) }, { key: 'quantity', label: L('Qty', '数量'), num: true, render: (r: any) => num(r.quantity, 2) + ' ' + r.unit }, { key: 'unit_cost', label: L('Unit cost', '单价'), num: true, render: (r: any) => num(r.unit_cost, 2) }, { key: 'created_at', label: L('Issued', '出库'), render: (r: any) => dt(r.created_at) + (r.username ? ' · ' + r.username : '') }, { key: 'a', label: '', render: (r: any) => canWrite && open && <button className="act" title={L('Return to stock', '退回库存')} onClick={() => back(r)}><Trash2 size={15} /></button> }]} />
      <p className="dim" style={{ fontSize: 12.5 }}>{L('Parts cost', '备件费用')}: <b>{num(x.parts_cost, 2)}</b> · {L('work order cost', '工单费用')} {num(x.order.cost, 2)}</p>
    </>}</Async>
    {canWrite && open && <div className="row" style={{ gap: 8, marginTop: 8 }}>
      <Select value={mid} onChange={setMid} options={[{ value: '', label: L('Choose a part…', '选择备件…') }].concat(((mats.data && mats.data.rows) || []).map((m: any) => ({ value: String(m.id), label: m.code + ' · ' + (lang === 'zh' && m.name_zh ? m.name_zh : m.name) + ' (' + num(m.current_stock, 1) + ' ' + m.unit + ')' })))} />
      <input className="input" type="number" min={0} step="any" style={{ width: 90 }} value={qty} onChange={(e) => setQty(e.target.value)} />
      <Btn kind="accent" size="sm" busy={busy} disabled={!mid || !(Number(qty) > 0)} onClick={issue}>{L('Issue', '出库')}</Btn>
    </div>}
    {!open && <p className="dim" style={{ fontSize: 12.5 }}>{L('The work order is closed: parts can no longer be issued or returned.', '工单已关闭，不能再出库或退回备件。')}</p>}
  </Modal>;
}

const LIFE: Record<string, [string, string, string]> = { replace: ['Replace now', '应更换', 'critical'], plan_replacement: ['Plan replacement (≤ 1 year)', '计划更换（≤1 年）', 'warning'], in_service: ['In service', '在用', 'ok'], unknown: ['No expected life', '未设寿命', 'neutral'], retired: ['Retired', '已退役', 'inactive'] };
/** Equipment lifecycle: age against expected life, maintenance cost to date and the replacement budget. */
function Lifecycle() {
  const { L } = useApp();
  const q = useApi<any>('/equipment/lifecycle');
  const [f, setF] = useState('');
  return <Async q={q}>{(x) => <>
    <div className="kpis">
      <Kpi icon={<AlertOctagon size={24} />} color="var(--critical)" label={L('Replace now', '应更换')} value={x.summary.replace} />
      <Kpi icon={<CalendarClock size={24} />} color="var(--warning)" label={L('Replace within a year', '一年内更换')} value={x.summary.plan_replacement} />
      <Kpi icon={<Wallet size={24} />} color="var(--s3)" label={L('Replacement budget', '更换预算')} value={num(x.summary.replacement_budget)} sub={<span className="dim">{L('devices due or due within a year', '到期及一年内到期设备')}</span>} />
      <Kpi icon={<Boxes size={24} />} color="var(--s2)" label={L('No expected life set', '未设预期寿命')} value={x.summary.unknown} sub={<span className="dim">{L('of ', '共 ')}{x.summary.devices}</span>} />
    </div>
    <Panel title={L('Equipment Lifecycle', '设备生命周期')} right={<Select value={f} onChange={setF} options={[{ value: '', label: L('All', '全部') }].concat(Object.keys(LIFE).map((k) => ({ value: k, label: L(LIFE[k][0], LIFE[k][1]) })))} />}>
      <Table rows={x.rows.filter((r: any) => !f || r.life_status === f)} columns={[
        { key: 'code', label: L('Device', '设备'), render: (r: any) => <span><b>{r.code}</b> <span className="dim">{r.name}</span></span> }, { key: 'greenhouse_code', label: L('Greenhouse', '温室'), render: (r: any) => r.greenhouse_code || '—' },
        { key: 'install_date', label: L('Installed', '安装'), render: (r: any) => d(r.install_date) }, { key: 'age_years', label: L('Age (y)', '使用年限'), num: true, render: (r: any) => r.age_years === null ? '—' : num(r.age_years, 1) },
        { key: 'expected_life_years', label: L('Expected life (y)', '预期寿命'), num: true, render: (r: any) => r.expected_life_years === null ? '—' : num(r.expected_life_years, 1) },
        { key: 'remaining_years', label: L('Remaining (y)', '剩余'), num: true, render: (r: any) => r.remaining_years === null ? '—' : <span className={r.remaining_years <= 0 ? 'down' : ''}>{num(r.remaining_years, 1)}</span> },
        { key: 'operating_hours', label: L('Running h', '运行小时'), num: true, render: (r: any) => num(r.operating_hours, 0) },
        { key: 'failures', label: L('Breakdowns', '故障次数'), num: true }, { key: 'maintenance_cost', label: L('Maintenance cost', '维护费用'), num: true, render: (r: any) => num(r.maintenance_cost, 0) + (r.cost_ratio !== null ? ' (' + r.cost_ratio + '%)' : '') },
        { key: 'life_status', label: L('Status', '状态'), render: (r: any) => <Pill status={LIFE[r.life_status][2]} label={L(LIFE[r.life_status][0], LIFE[r.life_status][1])} /> }]} />
      <p className="dim" style={{ fontSize: 12, marginBottom: 0 }}>{L('Set the expected life, replacement cost and retirement date on each device (Equipment → Edit). The percentage is the maintenance cost so far against the replacement cost.', '请在设备编辑中设置预期寿命、更换成本和退役日期。百分比为累计维护费用占更换成本的比例。')}</p>
    </Panel>
  </>}</Async>;
}
