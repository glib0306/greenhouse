import React, { useState } from 'react';
import { ClipboardList, PlayCircle, CheckCircle2, Clock, AlertTriangle, Target, Plus, Play, Check, Warehouse, Info, ArrowRight } from 'lucide-react';
import { useApp } from '../lib/app';
import { api, useApi } from '../lib/api';
import { num, pct, time, dt, today, signed } from '../lib/format';
import { Panel, Kpi, Tabs, Async, Pill, Btn, Table, Bar, SearchBox, Select, Pager } from '../components/ui';
import { Donut } from '../components/charts';
import { ResourceForm, FieldDef } from '../components/ResourceForm';

export default function Operations() {
  const { L, lang, can, toast } = useApp();
  const [tab, setTab] = useState('center');
  const [date, setDate] = useState(today());
  const q = useApi<any>('/operations/today?date=' + date, { refreshMs: 30000 });
  const [form, setForm] = useState<any>(null);
  const [status, setStatus] = useState('all'); const [search, setSearch] = useState(''); const [page, setPage] = useState(1);
  const list = useApi<any>(tab === 'orders' || tab === 'records' ? '/operation-tasks?page=' + page + '&pageSize=15&search=' + encodeURIComponent(search) + '&status=' + (tab === 'records' ? 'completed' : status) : null);

  const fields: FieldDef[] = [
    { name: 'task_type', label: L('Task type', '作业类型'), type: 'select', required: true, options: ['seed_inspection', 'cleaning', 'soaking', 'germination', 'media_prep', 'tray_filling', 'sowing', 'irrigation', 'fertigation', 'growing', 'quality', 'hardening', 'harvest', 'dispatch', 'transplanting', 'maintenance', 'other'].map((x) => ({ value: x, label: x })) },
    { name: 'title', label: L('Title', '标题'), required: true },
    { name: 'greenhouse_id', label: L('Greenhouse', '温室'), type: 'select', required: true, optionsFrom: { path: '/greenhouses?pageSize=100', label: (r) => r.code } },
    { name: 'zone_id', label: L('Zone', '区域'), type: 'select', optionsFrom: { path: '/zones?pageSize=200', label: (r) => r.greenhouse_code + ' / ' + r.code } },
    { name: 'production_order_id', label: L('Production order', '生产订单'), type: 'select', optionsFrom: { path: '/production-orders?pageSize=200', label: (r) => r.order_no + ' · ' + r.crop_name } },
    { name: 'employee_id', label: L('Assigned to', '负责人'), type: 'select', optionsFrom: { path: '/employees?pageSize=200', label: (r) => r.code + ' · ' + r.name } },
    { name: 'plan_start', label: L('Plan start', '计划开始'), type: 'datetime', required: true },
    { name: 'plan_end', label: L('Plan end', '计划结束'), type: 'datetime', required: true },
    { name: 'notes', label: L('Notes', '备注'), type: 'textarea' }
  ];
  const setTaskStatus = async (id: number, s: string) => {
    try { await api('/operations/tasks/' + id + '/status', { method: 'POST', body: { status: s } }); toast(L('Task updated', '作业已更新'), 'success'); q.reload(true); list.reload(true); }
    catch (e) { toast((e as Error).message, 'error'); }
  };
  const statusIcon = (s: string) => s === 'completed' ? <CheckCircle2 size={16} color="var(--good)" /> : s === 'in_progress' ? <PlayCircle size={16} color="var(--info)" /> : s === 'delayed' ? <AlertTriangle size={16} color="var(--critical)" /> : <Clock size={16} color="var(--warning)" />;
  const actions = (t: any) => can('production:write') && <div className="actions">
    {(t.status === 'pending' || t.status === 'delayed') && <button className="act" title={L('Start', '开始')} onClick={(e) => { e.stopPropagation(); setTaskStatus(t.id, 'in_progress'); }}><Play size={15} /></button>}
    {t.status === 'in_progress' && <button className="act" title={L('Complete', '完成')} onClick={(e) => { e.stopPropagation(); setTaskStatus(t.id, 'completed'); }}><Check size={15} /></button>}
  </div>;

  return (
    <>
      <div className="page-head">
        <h1 className="page-title">{L('Operations Management', '作业管理')}</h1><div className="spacer" />
        <input className="input" type="date" value={date} onChange={(e) => setDate(e.target.value || today())} aria-label={L('Date', '日期')} />
        {can('production:write') && <Btn kind="accent" icon={<Plus size={16} />} onClick={() => setForm({ plan_start: date + ' 08:00', plan_end: date + ' 10:00' })}>{L('Create Work Order', '创建作业单')}</Btn>}
      </div>
      <Tabs value={tab} onChange={(k) => { setTab(k); setPage(1); }} tabs={[{ key: 'center', label: L('Operation Center', '作业中心') }, { key: 'orders', label: L('Work Orders', '作业单') }, { key: 'tracking', label: L('Execution Tracking', '执行跟踪') }, { key: 'records', label: L('Operation Records', '作业记录') }]} />
      <Async q={q}>{(d) => (
        <>
          <div className="kpis">
            <Kpi icon={<ClipboardList size={24} />} color="var(--s2)" label={L("Today's Tasks", '今日任务')} value={d.total} sub={d.change_vs_previous !== null && <span className={d.change_vs_previous >= 0 ? 'up' : 'down'}>{signed(d.change_vs_previous)} {L('vs previous day', '较前一日')}</span>} />
            <Kpi icon={<PlayCircle size={24} />} color="var(--info)" label={L('In Progress', '进行中')} value={d.in_progress} />
            <Kpi icon={<CheckCircle2 size={24} />} color="var(--good)" label={L('Completed', '已完成')} value={d.completed} />
            <Kpi icon={<Clock size={24} />} color="var(--warning)" label={L('Pending', '待开始')} value={d.pending} />
            <Kpi icon={<AlertTriangle size={24} />} color="var(--critical)" label={L('Delayed', '延误')} value={d.delayed} />
            <Kpi icon={<Target size={24} />} color="var(--s5)" label={L('Completion Rate', '完成率')} value={num(d.completion_rate, 1)} unit="%" />
          </div>
          {tab === 'center' && <>
            <div className="grid" style={{ gridTemplateColumns: 'minmax(0,1.7fr) minmax(0,1fr)' }}>
              <Panel title={L("Today's Operation Schedule", '今日作业计划')}>
                <Table rows={d.tasks} columns={[
                  { key: 'no', label: L('No.', '序号'), render: (r: any) => d.tasks.indexOf(r) + 1 },
                  { key: 'title', label: L('Operation Task', '作业任务'), render: (r: any) => <b>{r.title}</b> },
                  { key: 'gh', label: L('Greenhouse / Zone', '温室 / 区域'), render: (r: any) => r.greenhouse_code + (r.zone_code ? ' / ' + r.zone_code : '') },
                  { key: 'crop', label: L('Crop / Variety', '作物 / 品种'), render: (r: any) => r.crop_name ? (lang === 'zh' ? r.crop_name_zh : r.crop_name) + (r.variety_name ? ' / ' + r.variety_name : '') : '—' },
                  { key: 'emp', label: L('Assigned', '负责人'), render: (r: any) => r.employee_name || '—' },
                  { key: 'time', label: L('Plan Time', '计划时间'), render: (r: any) => time(r.plan_start) + ' – ' + time(r.plan_end) },
                  { key: 'status', label: L('Status', '状态'), render: (r: any) => <span className="row" style={{ gap: 6 }}>{statusIcon(r.status)}<Pill status={r.status} /></span> },
                  { key: 'a', label: '', render: actions }
                ]} empty={L('No tasks scheduled for this date', '该日期无作业计划')} />
              </Panel>
              <Panel title={L('Operation Progress', '作业进度') + ' (' + (date === today() ? L('Today', '今日') : date) + ')'}>
                <Donut data={[{ label: L('Completed', '已完成'), value: d.completed, color: 'var(--good)' }, { label: L('In Progress', '进行中'), value: d.in_progress, color: 'var(--s2)' }, { label: L('Pending', '待开始'), value: d.pending, color: 'var(--warning)' }, { label: L('Delayed', '延误'), value: d.delayed, color: 'var(--critical)' }].filter((x) => x.value > 0)} center={num(d.completion_rate, 1) + '%'} sub={L('Completion', '完成率')} size={170} />
              </Panel>
            </div>
            <div className="grid mt" style={{ gridTemplateColumns: 'minmax(0,1.3fr) minmax(0,1fr)' }}>
              <Panel title={L('Active Operations by Greenhouse', '各温室作业情况')}>
                <Table rows={d.by_greenhouse} rowKey={(r: any) => r.greenhouse} columns={[
                  { key: 'greenhouse', label: L('Greenhouse', '温室'), render: (r: any) => <span className="row" style={{ gap: 6 }}><Warehouse size={15} />{r.greenhouse}</span> },
                  { key: 'planned', label: L('Plan Tasks', '计划任务'), num: true }, { key: 'in_progress', label: L('In Progress', '进行中'), num: true }, { key: 'completed', label: L('Completed', '已完成'), num: true },
                  { key: 'rate', label: L('Completion Rate', '完成率'), render: (r: any) => <div className="row" style={{ minWidth: 160 }}><Bar value={r.rate} /><span style={{ width: 50, textAlign: 'right' }}>{pct(r.rate)}</span></div> }
                ]} />
              </Panel>
              <Panel title={L('Operation Events (Latest)', '作业事件（最新）')}>
                {d.events.length ? d.events.map((e: any) => <div className="list-row" key={e.id}>{e.severity === 'success' ? <CheckCircle2 size={16} color="var(--good)" /> : <Info size={16} color="var(--info)" />}<span style={{ flex: 1 }}>{lang === 'zh' && e.message_zh ? e.message_zh : e.message_en}</span><span className="muted" style={{ fontSize: 12 }}>{dt(e.created_at)}</span></div>) : <div className="empty">{L('No events for this date', '该日期无事件')}</div>}
              </Panel>
            </div>
          </>}
          {tab === 'tracking' && <Panel title={L('Execution Tracking', '执行跟踪')}>
            <Table rows={d.tasks} columns={[
              { key: 'title', label: L('Task', '作业'), render: (r: any) => <b>{r.title}</b> }, { key: 'gh', label: L('Greenhouse', '温室'), render: (r: any) => r.greenhouse_code + (r.zone_code ? ' / ' + r.zone_code : '') },
              { key: 'plan', label: L('Planned', '计划'), render: (r: any) => time(r.plan_start) + ' – ' + time(r.plan_end) },
              { key: 'actual', label: L('Actual', '实际'), render: (r: any) => r.actual_start ? time(r.actual_start) + ' – ' + (r.actual_end ? time(r.actual_end) : '…') : '—' },
              { key: 'labor_hours', label: L('Labor (h)', '工时 (h)'), num: true, render: (r: any) => num(r.labor_hours, 2) }, { key: 'emp', label: L('Operator', '操作员'), render: (r: any) => r.employee_name || '—' },
              { key: 'status', label: L('Status', '状态'), render: (r: any) => <Pill status={r.status} /> }, { key: 'a', label: '', render: actions }
            ]} />
          </Panel>}
        </>
      )}</Async>
      {(tab === 'orders' || tab === 'records') && <Panel title={tab === 'orders' ? L('Work Orders', '作业单') : L('Operation Records', '作业记录')} right={<>{tab === 'orders' && <Select value={status} onChange={(v) => { setStatus(v); setPage(1); }} options={[{ value: 'all', label: L('All Status', '全部状态') }].concat(['pending', 'in_progress', 'completed', 'delayed', 'cancelled'].map((s) => ({ value: s, label: s })))} />}<SearchBox value={search} onChange={(v) => { setSearch(v); setPage(1); }} placeholder={L('Search task…', '搜索作业…')} /></>}>
        <Async q={list}>{(l) => <>
          <Table rows={l.rows} columns={[
            { key: 'task_no', label: L('Work Order', '作业单号') }, { key: 'title', label: L('Task', '作业') }, { key: 'task_type', label: L('Type', '类型') },
            { key: 'gh', label: L('Greenhouse', '温室'), render: (r: any) => r.greenhouse_code + (r.zone_code ? ' / ' + r.zone_code : '') }, { key: 'order_no', label: L('Order', '订单') },
            { key: 'plan_start', label: L('Plan Start', '计划开始'), render: (r: any) => dt(r.plan_start) }, { key: 'employee_name', label: L('Assigned', '负责人') },
            { key: 'labor_hours', label: L('Labor (h)', '工时'), num: true, render: (r: any) => num(r.labor_hours, 2) },
            { key: 'status', label: L('Status', '状态'), render: (r: any) => <Pill status={r.status} /> }, { key: 'a', label: '', render: actions }
          ]} />
          <Pager page={l.page} pageSize={l.pageSize} total={l.total} onPage={setPage} />
        </>}</Async>
      </Panel>}
      {form && <ResourceForm title={L('Create Work Order', '创建作业单')} path="/operation-tasks" fields={fields} initial={form} onClose={() => setForm(null)} onSaved={() => { q.reload(); list.reload(); }} />}
    </>
  );
}
