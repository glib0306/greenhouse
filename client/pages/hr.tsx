import React, { useState } from 'react';
import { Plus, Pencil, Trash2, Users, UserCheck, Plane, Clock, Timer, Wallet, Calculator, CheckCircle2, Banknote, XCircle } from 'lucide-react';
import { useApp } from '../lib/app';
import { api, useApi } from '../lib/api';
import { num, d, dt, today, addDays } from '../lib/format';
import { Panel, Kpi, Async, Pill, Btn, Table, Select, Pager, Tabs, Modal, Confirm } from '../components/ui';
import { BarChart, Legend, SERIES } from '../components/charts';
import { ResourceForm, FieldDef } from '../components/ResourceForm';
import { money, CUR, PeriodBar, useAction } from '../components/erp';
import { CrudPanel } from '../components/crud';

/** Training courses and certificates (SRS 3.11). Certificates expiring within 60 days are flagged. */
function TrainingTab({ canWrite }: { canWrite: boolean }) {
  const { L } = useApp();
  const [cat, setCat] = useState('all');
  const CATS = [['safety', L('Safety', '安全')], ['pesticide', L('Pesticide handling', '农药使用')], ['machinery', L('Machinery', '机械操作')], ['hygiene', L('Food hygiene', '食品卫生')], ['first_aid', L('First aid', '急救')], ['fire', L('Fire', '消防')], ['crop', L('Crop skills', '作物技术')], ['other', L('Other', '其他')]];
  const catLabel = (k: string) => (CATS.find((c) => c[0] === k) || [k, k])[1];
  const expiry = (r: any) => {
    if (!r.expires_on) return <span className="muted">{L('No expiry', '长期有效')}</span>;
    const n = Number(r.days_to_expiry);
    if (n < 0) return <Pill status="critical" label={L('Expired ', '已过期 ') + d(r.expires_on)} />;
    if (n <= 60) return <Pill status="warning" label={L('Expires ', '到期 ') + d(r.expires_on) + ' (' + n + L(' d', ' 天') + ')'} />;
    return <span>{d(r.expires_on)}</span>;
  };
  return <CrudPanel title={L('Training & Certificates', '培训与证书')} path="/training-records" noun={L('training record', '培训记录')} canWrite={canWrite} canDelete={canWrite}
    query={'category=' + cat} initial={{ category: 'safety', result: 'passed', completed_on: today() }}
    right={<Select value={cat} onChange={setCat} options={[{ value: 'all', label: L('All categories', '全部类别') }].concat(CATS.map((c) => ({ value: c[0], label: c[1] })))} />}
    empty={L('No training recorded', '暂无培训记录')}
    columns={[
      { key: 'employee_name', label: L('Employee', '员工'), render: (r: any) => <b>{r.employee_code} · {r.employee_name}</b> },
      { key: 'course', label: L('Course', '课程') }, { key: 'category', label: L('Category', '类别'), render: (r: any) => <span className="tag">{catLabel(r.category)}</span> },
      { key: 'completed_on', label: L('Completed', '完成日期'), render: (r: any) => d(r.completed_on) }, { key: 'expires_on', label: L('Valid until', '有效期至'), render: expiry },
      { key: 'certificate_no', label: L('Certificate', '证书编号'), render: (r: any) => r.certificate_no || '—' },
      { key: 'result', label: L('Result', '结果'), render: (r: any) => <Pill status={r.result === 'failed' ? 'critical' : r.result === 'passed' ? 'good' : 'info'} label={r.result === 'failed' ? L('Failed', '未通过') : r.result === 'passed' ? L('Passed', '通过') : L('Attended', '已参加')} /> }
    ]}
    fields={[
      { name: 'employee_id', label: L('Employee', '员工'), type: 'select', required: true, optionsFrom: { path: '/employees?pageSize=500&status=active', label: (r) => r.code + ' · ' + r.name } },
      { name: 'category', label: L('Category', '类别'), type: 'select', required: true, options: CATS.map((c) => ({ value: c[0], label: c[1] })) },
      { name: 'course', label: L('Course', '课程'), required: true, full: true }, { name: 'provider', label: L('Provider', '培训机构') },
      { name: 'certificate_no', label: L('Certificate no.', '证书编号') }, { name: 'completed_on', label: L('Completed on', '完成日期'), type: 'date', required: true },
      { name: 'expires_on', label: L('Valid until', '有效期至'), type: 'date', hint: L('Leave empty if the certificate does not expire.', '证书长期有效则留空。') },
      { name: 'hours', label: L('Hours', '学时'), type: 'number' },
      { name: 'result', label: L('Result', '结果'), type: 'select', options: [{ value: 'passed', label: L('Passed', '通过') }, { value: 'failed', label: L('Failed', '未通过') }, { value: 'attended', label: L('Attended', '已参加') }] },
      { name: 'notes', label: L('Notes', '备注'), type: 'textarea', full: true }
    ]} />;
}

/** Workplace safety incidents and near misses (SRS 3.11). Closing needs a corrective action. */
function SafetyTab({ canWrite }: { canWrite: boolean }) {
  const { L } = useApp();
  const [st, setSt] = useState('all');
  const TYPES = [['injury', L('Injury', '工伤')], ['near_miss', L('Near miss', '未遂事件')], ['chemical_exposure', L('Chemical exposure', '化学品暴露')], ['equipment', L('Equipment', '设备')], ['fire', L('Fire', '火灾')], ['electrical', L('Electrical', '电气')], ['ergonomic', L('Ergonomic', '人体工效')], ['other', L('Other', '其他')]];
  const SEV = [['minor', L('Minor', '轻微')], ['moderate', L('Moderate', '一般')], ['serious', L('Serious', '严重')], ['fatal', L('Fatal', '死亡')]];
  const lbl = (list: string[][], k: string) => (list.find((c) => c[0] === k) || [k, k])[1];
  const now = new Date(); const nowStr = today() + 'T' + String(now.getHours()).padStart(2, '0') + ':' + String(now.getMinutes()).padStart(2, '0');
  return <CrudPanel title={L('Safety Incidents', '安全事件')} path="/safety-incidents" noun={L('incident', '事件')} canWrite={canWrite} canDelete={false}
    query={'status=' + st} initial={{ occurred_at: nowStr, incident_type: 'near_miss', severity: 'minor', status: 'open', lost_days: 0 }}
    right={<Select value={st} onChange={setSt} options={[{ value: 'all', label: L('All', '全部') }, { value: 'open', label: L('Open', '待处理') }, { value: 'investigating', label: L('Investigating', '调查中') }, { value: 'closed', label: L('Closed', '已关闭') }]} />}
    empty={L('No incidents recorded', '暂无安全事件')}
    header={(dd: any) => { const open = dd.rows.filter((r: any) => r.status !== 'closed').length; const lost = dd.rows.reduce((a: number, r: any) => a + Number(r.lost_days || 0), 0); return <p className="dim" style={{ marginTop: 0, fontSize: 12.5 }}>{L('On this page: ', '本页：')}{open} {L('not closed', '未关闭')} · {num(lost, 1)} {L('lost days', '损失工日')}. {L('Record near misses too: they show hazards before someone is hurt.', '未遂事件也请登记：它们能在有人受伤前暴露隐患。')}</p>; }}
    columns={[
      { key: 'incident_no', label: L('No.', '编号'), render: (r: any) => <b>{r.incident_no}</b> }, { key: 'occurred_at', label: L('When', '时间'), render: (r: any) => dt(r.occurred_at) },
      { key: 'incident_type', label: L('Type', '类型'), render: (r: any) => lbl(TYPES, r.incident_type) },
      { key: 'severity', label: L('Severity', '严重程度'), render: (r: any) => <Pill status={r.severity === 'minor' ? 'info' : r.severity === 'moderate' ? 'warning' : 'critical'} label={lbl(SEV, r.severity)} /> },
      { key: 'where', label: L('Where / who', '地点 / 人员'), render: (r: any) => [r.greenhouse_code, r.employee_name].filter(Boolean).join(' · ') || '—' },
      { key: 'description', label: L('Description', '描述'), render: (r: any) => <span title={r.description}>{String(r.description).slice(0, 60)}{String(r.description).length > 60 ? '…' : ''}</span> },
      { key: 'lost_days', label: L('Lost days', '损失工日'), num: true, render: (r: any) => num(r.lost_days, 1) },
      { key: 'status', label: L('Status', '状态'), render: (r: any) => <Pill status={r.status === 'closed' ? 'good' : r.status === 'investigating' ? 'warning' : 'critical'} label={r.status === 'closed' ? L('Closed', '已关闭') : r.status === 'investigating' ? L('Investigating', '调查中') : L('Open', '待处理')} /> }
    ]}
    fields={[
      { name: 'occurred_at', label: L('Occurred at', '发生时间'), type: 'datetime', required: true },
      { name: 'incident_type', label: L('Type', '类型'), type: 'select', required: true, options: TYPES.map((c) => ({ value: c[0], label: c[1] })) },
      { name: 'severity', label: L('Severity', '严重程度'), type: 'select', options: SEV.map((c) => ({ value: c[0], label: c[1] })) },
      { name: 'greenhouse_id', label: L('Greenhouse', '温室'), type: 'select', optionsFrom: { path: '/greenhouses?pageSize=100', label: (r) => r.code + ' · ' + r.name } },
      { name: 'employee_id', label: L('Person involved', '涉及人员'), type: 'select', optionsFrom: { path: '/employees?pageSize=500&status=active', label: (r) => r.code + ' · ' + r.name } },
      { name: 'lost_days', label: L('Lost work days', '损失工日'), type: 'number' },
      { name: 'description', label: L('What happened', '事件经过'), type: 'textarea', required: true, full: true },
      { name: 'immediate_action', label: L('Immediate action', '即时处置'), type: 'textarea', full: true },
      { name: 'corrective_action', label: L('Corrective action', '纠正措施'), type: 'textarea', full: true, hint: L('Required to close the incident.', '关闭事件前必须填写。') },
      { name: 'status', label: L('Status', '状态'), type: 'select', options: [{ value: 'open', label: L('Open', '待处理') }, { value: 'investigating', label: L('Investigating', '调查中') }, { value: 'closed', label: L('Closed', '已关闭') }] }
    ]} />;
}

const lineCols = (L: (a: string, b: string) => string) => [
  { key: 'code', label: L('Code', '工号') }, { key: 'name', label: L('Employee', '员工'), render: (r: any) => <b>{r.name}</b> },
  { key: 'days_worked', label: L('Days', '天数'), num: true },
  { key: 'regular_hours', label: L('Regular h', '正常工时'), num: true, render: (r: any) => num(r.regular_hours, 1) }, { key: 'overtime_hours', label: L('Overtime h', '加班工时'), num: true, render: (r: any) => num(r.overtime_hours, 1) },
  { key: 'hourly_rate', label: L('Rate', '时薪'), num: true, render: (r: any) => money(r.hourly_rate) },
  { key: 'gross', label: L('Gross', '应发'), num: true, render: (r: any) => money(r.gross) }, { key: 'deductions', label: L('Deductions', '扣款'), num: true, render: (r: any) => money(r.deductions) },
  { key: 'net', label: L('Net pay', '实发'), num: true, render: (r: any) => <b>{money(r.net)}</b> }
];

/** New payroll run: pick the period, preview the calculation, then create the draft run. */
function PayrollNew({ onClose, onSaved }: { onClose: () => void; onSaved: (id: number) => void }) {
  const { L, toast } = useApp();
  const t = today(); const lastEnd = addDays(t.slice(0, 8) + '01', -1);
  const [start, setStart] = useState(lastEnd.slice(0, 8) + '01'); const [end, setEnd] = useState(lastEnd);
  const [pv, setPv] = useState<any>(null); const [busy, setBusy] = useState(false); const [err, setErr] = useState('');
  const preview = async () => { setBusy(true); setErr(''); try { setPv(await api('/payroll-runs/preview', { method: 'POST', body: { period_start: start, period_end: end } })); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); } };
  const create = async () => { setBusy(true); setErr(''); try { const r = await api<any>('/payroll-runs', { method: 'POST', body: { period_start: start, period_end: end } }); toast(L('Payroll run ' + r.run_no + ' created', '薪资批次 ' + r.run_no + ' 已创建'), 'success'); onSaved(r.id); onClose(); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); } };
  return <Modal wide title={L('New Payroll Run', '新建薪资批次')} onClose={onClose} footer={<><Btn onClick={onClose}>{L('Cancel', '取消')}</Btn><Btn icon={<Calculator size={15} />} busy={busy && !pv} onClick={preview}>{L('Calculate', '计算')}</Btn><Btn kind="primary" disabled={!pv || !pv.lines.length} busy={busy && !!pv} onClick={create}>{L('Create draft run', '创建草稿批次')}</Btn></>}>
    <div className="form-grid">
      <div className="field"><label>{L('Period start', '开始日期')}</label><input className="input" type="date" value={start} onChange={(e) => { setStart(e.target.value); setPv(null); }} /></div>
      <div className="field"><label>{L('Period end', '结束日期')}</label><input className="input" type="date" value={end} onChange={(e) => { setEnd(e.target.value); setPv(null); }} /></div>
    </div>
    <p className="dim" style={{ fontSize: 12.5 }}>{L('Pay = regular hours × rate + overtime hours × rate × overtime multiplier, from time cards. Employees without time cards are paid on their completed work-order hours. Deductions and the multiplier are set in Settings → Costs.', '工资 = 正常工时 × 时薪 + 加班工时 × 时薪 × 加班倍数，按考勤计算。无考勤的员工按已完成工单工时计薪。扣款比例和加班倍数在 设置 → 成本 中设置。')}</p>
    {pv && <>
      <Table rows={pv.lines} rowKey={(r: any) => r.employee_id} empty={L('No hours recorded in this period', '该期间无工时记录')} columns={lineCols(L).concat([{ key: 'basis', label: L('Basis', '依据'), render: (r: any) => r.basis === 'attendance' ? L('Time cards', '考勤') : L('Work orders', '工单') } as any])} />
      <div className="row mt" style={{ justifyContent: 'flex-end', gap: 16 }}><span className="dim">{L('Employees', '人数')} <b>{pv.totals.employees}</b></span><span className="dim">{L('Gross', '应发')} <b>{money(pv.totals.gross)}</b></span><span className="dim">{L('Deductions', '扣款')} <b>{money(pv.totals.deductions)}</b></span><span>{L('Net', '实发')} <b style={{ fontSize: 17 }}>{money(pv.totals.net)} {CUR}</b></span></div>
    </>}
    {err && <p className="err-text" role="alert">{err}</p>}
  </Modal>;
}

function PayrollDetail({ run, onClose, onChanged }: { run: any; onClose: () => void; onChanged: () => void }) {
  const { L, can } = useApp();
  const q = useApi<any>('/payroll-runs/' + run.id + '/lines');
  const { busy, run: act } = useAction();
  const [ask, setAsk] = useState<null | 'cancel' | 'delete'>(null);
  const w = can('hr:write');
  const go = async (a: string, msg: string) => { if (await act(a, '/payroll-runs/' + run.id + '/' + a, {}, msg)) { onChanged(); onClose(); } };
  return <Modal wide title={<span className="row">{L('Payroll', '薪资')} {run.run_no} <Pill status={run.status} /></span>} onClose={onClose} footer={<>
    {w && (run.status === 'draft' || run.status === 'cancelled') && can('hr:delete') && <Btn icon={<Trash2 size={15} />} onClick={() => setAsk('delete')}>{L('Delete', '删除')}</Btn>}
    {w && (run.status === 'draft' || run.status === 'approved') && <Btn icon={<XCircle size={15} />} onClick={() => setAsk('cancel')}>{L('Cancel run', '取消批次')}</Btn>}
    {w && run.status === 'draft' && <Btn kind="primary" icon={<CheckCircle2 size={15} />} busy={busy === 'approve'} onClick={() => go('approve', L('Payroll approved', '薪资已审批'))}>{L('Approve', '审批')}</Btn>}
    {w && run.status === 'approved' && <Btn kind="primary" icon={<Banknote size={15} />} busy={busy === 'pay'} onClick={() => go('pay', L('Payroll marked as paid', '薪资已标记为已发放'))}>{L('Mark as paid', '标记为已发放')}</Btn>}
  </>}>
    <div className="row" style={{ gap: 24, marginBottom: 12, flexWrap: 'wrap' }}>
      <span><span className="dim">{L('Period', '期间')}</span> <b>{d(run.period_start)} – {d(run.period_end)}</b></span>
      <span><span className="dim">{L('Created by', '创建人')}</span> {run.created_by_name || '—'}</span>
      <span><span className="dim">{L('Approved', '审批')}</span> {dt(run.approved_at)}</span><span><span className="dim">{L('Paid', '发放')}</span> {dt(run.paid_at)}</span>
    </div>
    <Async q={q}>{(l) => <Table rows={l.rows} columns={lineCols(L)} />}</Async>
    <div className="row mt" style={{ justifyContent: 'flex-end', gap: 16 }}><span className="dim">{L('Gross', '应发')} <b>{money(run.gross)}</b></span><span className="dim">{L('Deductions', '扣款')} <b>{money(run.deductions)}</b></span><span>{L('Net', '实发')} <b style={{ fontSize: 17 }}>{money(run.net)} {CUR}</b></span></div>
    {run.status === 'draft' && <p className="dim" style={{ fontSize: 12.5, marginBottom: 0 }}>{L('Approved and paid runs are booked as payroll cost in the Finance P&L.', '已审批和已发放的批次计入财务损益表的工资成本。')}</p>}
    {ask === 'cancel' && <Confirm danger title={L('Cancel payroll run', '取消薪资批次')} message={L('Cancel ' + run.run_no + '? Its period can then be paid in a new run.', '取消 ' + run.run_no + '？取消后该期间可重新计薪。')} confirmLabel={L('Cancel run', '取消批次')} onConfirm={async () => { await api('/payroll-runs/' + run.id + '/cancel', { method: 'POST' }); onChanged(); onClose(); }} onClose={() => setAsk(null)} />}
    {ask === 'delete' && <Confirm danger title={L('Delete payroll run', '删除薪资批次')} message={L('Delete ' + run.run_no + ' permanently?', '永久删除 ' + run.run_no + '？')} confirmLabel={L('Delete', '删除')} onConfirm={async () => { await api('/payroll-runs/' + run.id, { method: 'DELETE' }); onChanged(); onClose(); }} onClose={() => setAsk(null)} />}
  </Modal>;
}

export default function HR() {
  const { L, lang, can } = useApp();
  const t = today();
  const [from, setFrom] = useState(t.slice(0, 8) + '01'); const [to, setTo] = useState(t);
  const [tab, setTab] = useState('summary'); const [page, setPage] = useState(1);
  const [emp, setEmp] = useState('all'); const [day, setDay] = useState('');
  const [card, setCard] = useState<any>(null); const [delCard, setDelCard] = useState<any>(null); const [newRun, setNewRun] = useState(false); const [run, setRun] = useState<any>(null);
  const [tick, setTick] = useState(0);
  const sum = useApi<any>('/hr/summary?from=' + from + '&to=' + to, { deps: [tick] });
  const cards = useApi<any>(tab === 'cards' ? '/attendance?pageSize=25&page=' + page + '&employee_id=' + emp + (day ? '&work_date=' + day : '') : null, { deps: [tick] });
  const runs = useApi<any>(tab === 'payroll' ? '/payroll-runs?pageSize=24' : null, { deps: [tick] });
  const emps = useApi<any>('/employees?pageSize=500&status=active');
  const w = can('hr:write');
  const changed = () => setTick((x) => x + 1);

  const cardFields: FieldDef[] = [
    { name: 'employee_id', label: L('Employee', '员工'), type: 'select', required: true, optionsFrom: { path: '/employees?pageSize=500&status=active', label: (r) => r.code + ' · ' + r.name } },
    { name: 'work_date', label: L('Date', '日期'), type: 'date', required: true },
    { name: 'status', label: L('Status', '状态'), type: 'select', required: true, options: [['present', L('Present', '出勤')], ['absent', L('Absent', '缺勤')], ['leave', L('Leave', '请假')], ['sick', L('Sick leave', '病假')]].map((x) => ({ value: x[0], label: x[1] })) },
    { name: 'shift', label: L('Shift', '班次'), type: 'select', showIf: (v) => v.status === 'present', options: [['day', L('Day', '白班')], ['night', L('Night', '夜班')], ['split', L('Split', '分段')]].map((x) => ({ value: x[0], label: x[1] })) },
    { name: 'clock_in', label: L('Clock in', '上班打卡'), type: 'time', showIf: (v) => v.status === 'present' }, { name: 'clock_out', label: L('Clock out', '下班打卡'), type: 'time', showIf: (v) => v.status === 'present', hint: L('Overnight shifts are handled automatically.', '跨夜班次自动处理。') },
    { name: 'break_min', label: L('Break (min)', '休息（分钟）'), type: 'number', showIf: (v) => v.status === 'present', hint: L('Hours beyond the standard day count as overtime.', '超出标准工作日的工时计为加班。') },
    { name: 'notes', label: L('Notes', '备注'), type: 'textarea' }
  ];

  return (
    <>
      <div className="page-head"><h1 className="page-title">{L('HR & Payroll', '人事与薪资')}</h1><div className="spacer" />
        <PeriodBar from={from} to={to} onChange={(f, x) => { setFrom(f); setTo(x); }} />
        {w && <Btn icon={<Plus size={16} />} onClick={() => setCard({ work_date: t, status: 'present', shift: 'day', clock_in: '08:00', clock_out: '17:00', break_min: 60 })}>{L('Time Card', '考勤登记')}</Btn>}
        {w && <Btn kind="accent" icon={<Calculator size={16} />} onClick={() => setNewRun(true)}>{L('Run Payroll', '计算薪资')}</Btn>}
      </div>
      <Async q={sum}>{(s) => { const hrs = s.rows.reduce((a: number, r: any) => a + Number(r.hours), 0), ot = s.rows.reduce((a: number, r: any) => a + Number(r.overtime_hours), 0); return <div className="kpis">
        <Kpi icon={<Users size={24} />} color="var(--s2)" label={L('Active Employees', '在职员工')} value={s.employees} />
        <Kpi icon={<UserCheck size={24} />} color="var(--good)" label={L('Present Today', '今日出勤')} value={s.today.present} sub={s.today.absent ? <span className="down">{s.today.absent} {L('absent', '缺勤')}</span> : undefined} />
        <Kpi icon={<Plane size={24} />} color="var(--info)" label={L('On Leave Today', '今日请假')} value={s.today.leave} />
        <Kpi icon={<Clock size={24} />} color="var(--s5)" label={L('Hours (period)', '工时（期间）')} value={num(hrs)} unit="h" />
        <Kpi icon={<Timer size={24} />} color="var(--warning)" label={L('Overtime (period)', '加班（期间）')} value={num(ot)} unit="h" sub={hrs ? <span className="muted">{num(100 * ot / hrs, 1)}% {L('of regular', '占正常工时')}</span> : undefined} />
        <Kpi icon={<Wallet size={24} />} color="var(--s1)" label={L('Last Payroll (net)', '上期薪资（实发）')} value={s.last_payroll ? num(s.last_payroll.net) : '—'} unit={s.last_payroll ? CUR : undefined} sub={s.last_payroll ? <span className="row" style={{ gap: 6 }}>{d(s.last_payroll.period_start).slice(0, 7)} <Pill status={s.last_payroll.status} /></span> : undefined} />
      </div>; }}</Async>
      <Tabs value={tab} onChange={(k) => { setTab(k); setPage(1); }} tabs={[{ key: 'summary', label: L('Attendance Summary', '考勤汇总') }, { key: 'cards', label: L('Time Cards', '考勤记录') }, { key: 'payroll', label: L('Payroll Runs', '薪资批次') }, { key: 'training', label: L('Training', '培训') }, { key: 'safety', label: L('Safety', '安全') }]} />

      {tab === 'summary' && <Async q={sum}>{(s) => <div className="grid">
        <Panel title={L('Daily Hours', '每日工时') + ' · ' + d(s.period.from) + ' – ' + d(s.period.to)}>
          <Legend items={[{ name: L('Regular', '正常'), color: SERIES[0] }, { name: L('Overtime', '加班'), color: SERIES[3] }]} />
          <BarChart stacked height={190} unit="h" x={s.daily.map((r: any) => d(r.d))} xFormat={(x) => x.slice(5)} series={[{ name: L('Regular', '正常'), color: SERIES[0], values: s.daily.map((r: any) => Number(r.hours)) }, { name: L('Overtime', '加班'), color: SERIES[3], values: s.daily.map((r: any) => Number(r.ot)) }]} />
        </Panel>
        <Panel title={L('Employees', '员工')}>
          <Table rows={s.rows} columns={[
            { key: 'code', label: L('Code', '工号') }, { key: 'name', label: L('Employee', '员工'), render: (r: any) => <b>{r.name}</b> }, { key: 'job_title', label: L('Job', '岗位') },
            { key: 'department', label: L('Department', '部门'), render: (r: any) => (lang === 'zh' && r.department_name_zh ? r.department_name_zh : r.department_name) || '—' },
            { key: 'days_present', label: L('Present', '出勤'), num: true }, { key: 'days_leave', label: L('Leave', '请假'), num: true }, { key: 'days_absent', label: L('Absent', '缺勤'), num: true, render: (r: any) => <span className={Number(r.days_absent) ? 'down' : ''}>{r.days_absent}</span> },
            { key: 'hours', label: L('Hours', '工时'), num: true, render: (r: any) => num(r.hours, 1) }, { key: 'overtime_hours', label: L('Overtime', '加班'), num: true, render: (r: any) => num(r.overtime_hours, 1) },
            { key: 'task_hours', label: L('Work-order h', '工单工时'), num: true, render: (r: any) => num(r.task_hours, 1) },
            { key: 'utilisation', label: L('Booked to work orders', '工单占比'), num: true, render: (r: any) => r.utilisation === null ? '—' : num(r.utilisation, 0) + '%' },
            { key: 'hourly_rate', label: L('Rate', '时薪') + ' (' + CUR + ')', num: true, render: (r: any) => money(r.hourly_rate) }
          ]} />
          <p className="dim" style={{ fontSize: 12, marginBottom: 0 }}>{L('Booked to work orders = labour hours on completed work orders ÷ hours on time cards. Low values mean time not booked to production; above 100% usually means several people booked the same task.', '工单占比 = 已完成工单工时 ÷ 考勤工时。数值偏低表示工时未计入生产；超过 100% 通常表示多人登记了同一任务。')}</p>
        </Panel>
      </div>}</Async>}

      {tab === 'cards' && <Panel title={L('Time Cards', '考勤记录')} right={<><Select value={emp} onChange={(v) => { setEmp(v); setPage(1); }} options={[{ value: 'all', label: L('All Employees', '全部员工') }].concat(emps.data ? emps.data.rows.map((e: any) => ({ value: e.id, label: e.code + ' · ' + e.name })) : [])} />
        <input className="input" type="date" value={day} onChange={(e) => { setDay(e.target.value); setPage(1); }} aria-label={L('Date', '日期')} />{day && <Btn size="sm" onClick={() => setDay('')}>{L('All dates', '全部日期')}</Btn>}</>}>
        <Async q={cards}>{(c) => <>
          <Table rows={c.rows} empty={L('No time cards', '暂无考勤记录')} columns={[
            { key: 'work_date', label: L('Date', '日期'), render: (r: any) => d(r.work_date) }, { key: 'employee', label: L('Employee', '员工'), render: (r: any) => <b>{r.employee_code} · {r.employee_name}</b> },
            { key: 'department_name', label: L('Department', '部门') }, { key: 'shift', label: L('Shift', '班次') },
            { key: 'clock', label: L('In – out', '上下班'), render: (r: any) => r.clock_in ? String(r.clock_in).slice(0, 5) + ' – ' + (r.clock_out ? String(r.clock_out).slice(0, 5) : '…') : '—' },
            { key: 'break_min', label: L('Break', '休息'), num: true, render: (r: any) => r.status === 'present' ? r.break_min + ' min' : '—' },
            { key: 'hours', label: L('Hours', '工时'), num: true, render: (r: any) => num(r.hours, 2) }, { key: 'overtime_hours', label: L('Overtime', '加班'), num: true, render: (r: any) => Number(r.overtime_hours) ? <b>{num(r.overtime_hours, 2)}</b> : '—' },
            { key: 'status', label: L('Status', '状态'), render: (r: any) => <Pill status={r.status} /> },
            { key: 'a', label: '', render: (r: any) => w && <span className="actions"><button className="act" title={L('Edit', '编辑')} aria-label={L('Edit', '编辑')} onClick={() => setCard(Object.assign({}, r, { work_date: d(r.work_date) }))}><Pencil size={15} /></button>{can('hr:delete') && <button className="act" title={L('Delete', '删除')} aria-label={L('Delete', '删除')} onClick={() => setDelCard(r)}><Trash2 size={15} /></button>}</span> }
          ]} />
          <Pager page={c.page} pageSize={c.pageSize} total={c.total} onPage={setPage} />
        </>}</Async>
      </Panel>}

      {tab === 'payroll' && <Panel title={L('Payroll Runs', '薪资批次')}>
        <Async q={runs}>{(r) => <Table rows={r.rows} onRowClick={(x: any) => setRun(x)} empty={L('No payroll runs yet', '暂无薪资批次')} columns={[
          { key: 'run_no', label: L('Run', '批次'), render: (x: any) => <b>{x.run_no}</b> }, { key: 'period', label: L('Period', '期间'), render: (x: any) => d(x.period_start) + ' – ' + d(x.period_end) },
          { key: 'employees', label: L('Employees', '人数'), num: true }, { key: 'gross', label: L('Gross', '应发') + ' (' + CUR + ')', num: true, render: (x: any) => money(x.gross) },
          { key: 'deductions', label: L('Deductions', '扣款'), num: true, render: (x: any) => money(x.deductions) }, { key: 'net', label: L('Net', '实发'), num: true, render: (x: any) => <b>{money(x.net)}</b> },
          { key: 'created_at', label: L('Created', '创建'), render: (x: any) => dt(x.created_at) }, { key: 'status', label: L('Status', '状态'), render: (x: any) => <Pill status={x.status} /> }
        ]} />}</Async>
      </Panel>}

      {tab === 'training' && <TrainingTab canWrite={w} />}
      {tab === 'safety' && <SafetyTab canWrite={w} />}

      {card && <ResourceForm title={card.id ? L('Edit Time Card', '编辑考勤') : L('Time Card', '考勤登记')} path="/attendance" id={card.id} fields={cardFields} initial={card} onClose={() => setCard(null)} onSaved={changed} />}
      {delCard && <Confirm danger title={L('Delete time card', '删除考勤记录')} message={L('Delete the time card of ' + delCard.employee_name + ' on ' + d(delCard.work_date) + '?', '删除 ' + delCard.employee_name + ' 在 ' + d(delCard.work_date) + ' 的考勤记录？')} confirmLabel={L('Delete', '删除')} onConfirm={async () => { await api('/attendance/' + delCard.id, { method: 'DELETE' }); changed(); }} onClose={() => setDelCard(null)} />}
      {newRun && <PayrollNew onClose={() => setNewRun(false)} onSaved={() => { changed(); setTab('payroll'); }} />}
      {run && <PayrollDetail run={run} onClose={() => setRun(null)} onChanged={changed} />}
    </>
  );
}
