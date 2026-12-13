import React, { useState } from 'react';
import { Plus, Pencil, AlertOctagon, AlertTriangle, AlertCircle, Activity, CheckCircle2, Check, X, Info } from 'lucide-react';
import { useApp } from '../lib/app';
import { api, useApi, useLive } from '../lib/api';
import { dt, today, addDays } from '../lib/format';
import { Panel, Kpi, Async, Pill, Btn, Table, Select, Tabs } from '../components/ui';
import { BarChart, Legend } from '../components/charts';
import { ResourceForm, FieldDef } from '../components/ResourceForm';
import { useGreenhouses, GhSelect, METRIC } from '../components/common';

const LEVEL_COLOR: Record<string, string> = { critical: 'var(--critical)', major: 'var(--serious)', minor: 'var(--warning)' };

export default function Alarms() {
  const { L, lang, can, toast } = useApp();
  const ghs = useGreenhouses();
  const [tab, setTab] = useState('active'); const [level, setLevel] = useState('all'); const [gh, setGh] = useState<any>('all');
  const [from, setFrom] = useState(addDays(today(), -7)); const [to, setTo] = useState(today()); const [cat, setCat] = useState('all');
  const [form, setForm] = useState<any>(null);
  const stats = useApi<any>('/alarms/stats', { refreshMs: 30000 });
  const list = useApi<any>(tab === 'active' || tab === 'history' ? '/alarms?status=' + (tab === 'active' ? 'open' : 'all') + '&level=' + level + '&greenhouse_id=' + gh + (tab === 'history' ? '&from=' + from + '&to=' + to : '') : null, { refreshMs: 30000 });
  const events = useApi<any>(tab === 'events' ? '/events?limit=300&category=' + cat + '&greenhouse_id=' + gh : null, { refreshMs: 30000 });
  const rules = useApi<any>(tab === 'rules' ? '/alarm-rules?pageSize=300' : null);
  useLive((type) => { if (type === 'alarm') { list.reload(true); stats.reload(true); } if (type === 'event' && tab === 'events') events.reload(true); });
  const act = async (id: number, what: string) => { try { await api('/alarms/' + id + '/' + what, { method: 'POST' }); toast(what === 'ack' ? L('Alarm acknowledged', '报警已确认') : L('Alarm cleared — it will be raised again if the condition persists', '报警已清除 — 若条件仍存在将再次触发'), 'success'); list.reload(true); stats.reload(true); } catch (e) { toast((e as Error).message, 'error'); } };
  const msg = (r: any) => lang === 'zh' && r.message_zh ? r.message_zh : r.message_en;
  const ruleFields: FieldDef[] = [
    { name: 'greenhouse_id', label: L('Greenhouse (blank = all)', '温室（空 = 全部）'), type: 'select', optionsFrom: { path: '/greenhouses?pageSize=100', label: (r) => r.code } },
    { name: 'metric', label: L('Metric', '指标'), type: 'select', required: true, options: Object.keys(METRIC).map((m) => ({ value: m, label: (lang === 'zh' ? METRIC[m].zh : METRIC[m].en) + ' (' + METRIC[m].unit + ')' })) },
    { name: 'operator', label: L('Condition', '条件'), type: 'select', required: true, options: [{ value: '>', label: L('greater than', '大于') }, { value: '<', label: L('less than', '小于') }] },
    { name: 'threshold', label: L('Threshold', '阈值'), type: 'number', required: true },
    { name: 'level', label: L('Level', '级别'), type: 'select', required: true, options: [{ value: 'critical', label: L('Critical', '严重') }, { value: 'major', label: L('Major', '重要') }, { value: 'minor', label: L('Minor', '次要') }] },
    { name: 'enabled', label: L('Enabled', '启用'), type: 'bool' },
    { name: 'message_en', label: L('Message (EN)', '消息（英文）'), required: true, full: true }, { name: 'message_zh', label: L('Message (ZH)', '消息（中文）'), full: true }
  ];
  const alarmCols = [
    { key: 'level', label: L('Level', '级别'), render: (r: any) => <Pill status={r.level} /> },
    { key: 'raised_at', label: L('Raised', '触发时间'), render: (r: any) => dt(r.raised_at) },
    { key: 'gh', label: L('Location', '位置'), render: (r: any) => (r.greenhouse_code || '—') + (r.device_code ? ' · ' + r.device_code : '') },
    { key: 'msg', label: L('Message', '内容'), render: (r: any) => <span style={{ whiteSpace: 'normal' }}>{msg(r)}</span> },
    { key: 'value', label: L('Value', '数值'), num: true, render: (r: any) => r.value === null || r.value === undefined ? '—' : String(r.value) },
    { key: 'status', label: L('Status', '状态'), render: (r: any) => <Pill status={r.status} /> },
    { key: 'ack', label: L('Acknowledged', '确认'), render: (r: any) => r.acknowledged_by_name ? r.acknowledged_by_name + ' · ' + dt(r.acknowledged_at).slice(11) : '—' },
    { key: 'a', label: '', render: (r: any) => can('alarms:ack') && <span className="actions">
      {r.status === 'active' && <button className="act" title={L('Acknowledge', '确认')} onClick={() => act(r.id, 'ack')}><Check size={16} /></button>}
      {(r.status === 'active' || r.status === 'acknowledged') && <button className="act" title={L('Clear', '清除')} onClick={() => act(r.id, 'clear')}><X size={16} /></button>}
    </span> }
  ];
  return (
    <>
      <div className="page-head"><h1 className="page-title">{L('Alarms & Events', '报警与事件')}</h1><div className="spacer" />
        <GhSelect list={ghs.list} value={gh} all onChange={setGh} />
      </div>
      <Async q={stats}>{(s) => <div className="kpis">
        <Kpi icon={<AlertOctagon size={24} />} color="var(--critical)" label={L('Critical (open)', '严重（未关闭）')} value={s.open.critical} />
        <Kpi icon={<AlertTriangle size={24} />} color="var(--serious)" label={L('Major (open)', '重要（未关闭）')} value={s.open.major} />
        <Kpi icon={<AlertCircle size={24} />} color="var(--warning)" label={L('Minor (open)', '次要（未关闭）')} value={s.open.minor} />
        <Kpi icon={<Activity size={24} />} color="var(--s2)" label={L('Events Today', '今日事件')} value={s.events_today} />
        <Kpi icon={<CheckCircle2 size={24} />} color="var(--good)" label={L('Cleared Today', '今日已清除')} value={s.cleared_today} />
      </div>}</Async>
      <Tabs value={tab} onChange={setTab} tabs={[{ key: 'active', label: L('Active Alarms', '活动报警') }, { key: 'history', label: L('Alarm History', '报警历史') }, { key: 'events', label: L('Event Log', '事件日志') }, { key: 'rules', label: L('Alarm Rules', '报警规则') }]} />
      {(tab === 'active' || tab === 'history') && <div className="grid" style={{ gridTemplateColumns: 'minmax(0,2.3fr) minmax(0,1fr)', alignItems: 'start' }}>
        <Panel title={tab === 'active' ? L('Active & Acknowledged Alarms', '活动及已确认报警') : L('Alarm History', '报警历史')} right={<>
          {tab === 'history' && <><input className="input" type="date" value={from} onChange={(e) => setFrom(e.target.value)} aria-label={L('From', '从')} /><span className="dim">→</span><input className="input" type="date" value={to} onChange={(e) => setTo(e.target.value)} aria-label={L('To', '至')} /></>}
          <Select value={level} onChange={setLevel} options={[{ value: 'all', label: L('All Levels', '全部级别') }, { value: 'critical', label: L('Critical', '严重') }, { value: 'major', label: L('Major', '重要') }, { value: 'minor', label: L('Minor', '次要') }]} /></>}>
          <Async q={list}>{(x) => <Table rows={x.rows} columns={alarmCols} empty={tab === 'active' ? L('No active alarms', '无活动报警') : L('No alarms in this period', '该期间无报警')} />}</Async>
        </Panel>
        <Panel title={L('Alarms — Last 7 Days', '近7天报警')}>
          <Async q={stats}>{(s) => { const days = Array.from({ length: 7 }, (_, i) => addDays(today(), i - 6)); const val = (dd: string, lv: string) => { const r = s.trend.filter((t: any) => String(t.d).slice(0, 10) === dd && t.level === lv)[0]; return r ? r.n : 0; };
            const series = ['critical', 'major', 'minor'].map((lv) => ({ name: lv === 'critical' ? L('Critical', '严重') : lv === 'major' ? L('Major', '重要') : L('Minor', '次要'), color: LEVEL_COLOR[lv], values: days.map((dd) => val(dd, lv)) }));
            return <><Legend items={series} /><BarChart x={days} xFormat={(x) => x.slice(5)} series={series} stacked height={230} /></>; }}</Async>
        </Panel>
      </div>}
      {tab === 'events' && <Panel title={L('Event Log', '事件日志')} right={<Select value={cat} onChange={setCat} options={[{ value: 'all', label: L('All Categories', '全部类别') }].concat(['control', 'operation', 'irrigation', 'safety', 'device', 'system', 'security', 'alarm'].map((c) => ({ value: c, label: c })))} />}>
        <Async q={events}>{(x) => <Table rows={x.rows} columns={[
          { key: 'created_at', label: L('Time', '时间'), render: (r: any) => dt(r.created_at) },
          { key: 'severity', label: '', render: (r: any) => r.severity === 'success' ? <CheckCircle2 size={16} color="var(--good)" /> : r.severity === 'warning' ? <AlertTriangle size={16} color="var(--warning)" /> : r.severity === 'error' ? <AlertOctagon size={16} color="var(--critical)" /> : <Info size={16} color="var(--info)" /> },
          { key: 'category', label: L('Category', '类别'), render: (r: any) => <span className="tag">{r.category}</span> }, { key: 'greenhouse_code', label: L('Greenhouse', '温室') },
          { key: 'msg', label: L('Message', '内容'), render: (r: any) => <span style={{ whiteSpace: 'normal' }}>{msg(r)}</span> }
        ]} empty={L('No events', '无事件')} />}</Async>
      </Panel>}
      {tab === 'rules' && <Panel title={L('Alarm Rules', '报警规则')} right={can('alarms:write') && <Btn size="sm" icon={<Plus size={14} />} onClick={() => setForm({ operator: '>', level: 'major', enabled: 1 })}>{L('Add Rule', '新增规则')}</Btn>}>
        <Async q={rules}>{(x) => <Table rows={x.rows} columns={[
          { key: 'greenhouse_code', label: L('Greenhouse', '温室'), render: (r: any) => r.greenhouse_code || <span className="dim">{L('All', '全部')}</span> },
          { key: 'metric', label: L('Metric', '指标'), render: (r: any) => METRIC[r.metric] ? (lang === 'zh' ? METRIC[r.metric].zh : METRIC[r.metric].en) : r.metric },
          { key: 'cond', label: L('Condition', '条件'), render: (r: any) => r.operator + ' ' + r.threshold + ' ' + (METRIC[r.metric] ? METRIC[r.metric].unit : '') },
          { key: 'level', label: L('Level', '级别'), render: (r: any) => <Pill status={r.level} /> }, { key: 'msg', label: L('Message', '消息'), render: (r: any) => msg(r) },
          { key: 'enabled', label: L('Enabled', '启用'), render: (r: any) => <Pill status={r.enabled ? 'active' : 'inactive'} /> },
          { key: 'a', label: '', render: (r: any) => can('alarms:write') && <button className="act" onClick={() => setForm(r)} title={L('Edit', '编辑')}><Pencil size={15} /></button> }
        ]} />}</Async>
      </Panel>}
      {form && <ResourceForm title={L('Alarm Rule', '报警规则')} path="/alarm-rules" id={form.id} fields={ruleFields} initial={form} onClose={() => setForm(null)} onSaved={() => rules.reload()} />}
    </>
  );
}
