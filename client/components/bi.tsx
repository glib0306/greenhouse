import React from 'react';
import { Trophy, Clock, Gauge, Scale, Coins, Timer, Users } from 'lucide-react';
import { useApp } from '../lib/app';
import { useApi } from '../lib/api';
import { num, signed } from '../lib/format';
import { Panel, Kpi, Async, Table, Bar, Empty } from './ui';
import { LineChart, BarChart, Legend, SERIES } from './charts';

/** Analytics → Greenhouse Performance and Labour Productivity (SRS 3.19). qs: 'days=30' or 'from=…&to=…'. */
export function GreenhousePerformance({ qs }: { qs: string }) {
  const { L, lang } = useApp();
  const q = useApi<any>('/analytics/greenhouses?' + qs, { deps: [qs] });
  return <Async q={q}>{(x) => {
    if (!x.rows.length) return <Empty />;
    const best = (k: string, code: string) => x.best[k] === code ? 'up' : '';
    const ranked = x.rows.slice().sort((a: any, b: any) => (b.score === null ? -1 : b.score) - (a.score === null ? -1 : a.score));
    const fx = (v: any, d?: number) => v === null || v === undefined ? '—' : num(v, d);
    const chart = (title: string, key: string, unit: string, digits: number, color: string, lower?: boolean) => <Panel title={title} right={<span className="dim" style={{ fontSize: 12 }}>{lower ? L('lower is better', '越低越好') : L('higher is better', '越高越好')}</span>}>
      <BarChart height={170} x={x.rows.map((r: any) => r.code)} unit={unit} digits={digits} series={[{ name: title, color: color, values: x.rows.map((r: any) => r[key]) }]} />
    </Panel>;
    return <>
      <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', marginBottom: 14 }}>
        {ranked.map((r: any, i: number) => <div key={r.greenhouse_id} className="tile">
          <div className="row"><Trophy size={18} color={i === 0 ? 'var(--warning)' : 'var(--text-3)'} /><b>{r.code}</b><span className="dim" style={{ fontSize: 12 }}>#{i + 1}</span><div className="spacer" /><span style={{ fontSize: 22, fontWeight: 700 }}>{r.score === null ? '—' : r.score}</span></div>
          <Bar value={r.score} color={r.score >= 67 ? 'var(--good)' : r.score >= 34 ? 'var(--warning)' : 'var(--critical)'} />
          <div className="dim" style={{ fontSize: 12, marginTop: 4 }}>{fx(r.harvest_kg)} kg · {fx(r.kg_m2, 2)} kg/m²{r.harvest_change_pct !== null ? ' · ' + signed(r.harvest_change_pct) : ''}</div>
        </div>)}
      </div>
      <Panel title={L('Greenhouse Comparison', '温室对比')} right={<span className="dim" style={{ fontSize: 12 }}>{x.period.from} ~ {x.period.to}</span>}>
        <Table rows={x.rows} rowKey={(r: any) => r.greenhouse_id} columns={[
          { key: 'code', label: L('Greenhouse', '温室'), render: (r: any) => <b>{r.code}</b> },
          { key: 'score', label: L('Score', '得分'), num: true, render: (r: any) => <b>{fx(r.score)}</b> },
          { key: 'active', label: L('Batches · planted', '批次 · 种植率'), num: true, render: (r: any) => r.active_batches + ' · ' + fx(r.planted_pct, 0) + '%' },
          { key: 'harvest_kg', label: L('Harvest (kg)', '采收 (kg)'), num: true, render: (r: any) => fx(r.harvest_kg) },
          { key: 'kg_m2', label: 'kg/m²', num: true, render: (r: any) => <span className={best('kg_m2', r.code)}>{fx(r.kg_m2, 2)}</span> },
          { key: 'grade_a_pct', label: L('Grade A', 'A级'), num: true, render: (r: any) => <span className={best('grade_a_pct', r.code)}>{r.grade_a_pct === null ? '—' : num(r.grade_a_pct, 1) + '%'}</span> },
          { key: 'water_l_kg', label: L('Water L/kg', '水 L/kg'), num: true, render: (r: any) => <span className={best('water_l_kg', r.code)}>{fx(r.water_l_kg, 1)}</span> },
          { key: 'kwh_kg', label: 'kWh/kg', num: true, render: (r: any) => <span className={best('kwh_kg', r.code)}>{fx(r.kwh_kg, 2)}</span> },
          { key: 'stress', label: L('Stress h/d', '胁迫 h/天'), num: true, render: (r: any) => <span className={best('stress_h_day', r.code)}>{fx(r.stress_h_day, 1)}</span> },
          { key: 'alarms', label: L('Alarms', '报警'), num: true, render: (r: any) => r.alarms },
          { key: 'pests', label: L('Pest finds', '虫病发现'), num: true, render: (r: any) => r.pest_findings + (r.pest_severity !== null ? ' (' + num(r.pest_severity, 1) + ')' : '') },
          { key: 'kg_h', label: L('kg / labour h', 'kg/工时'), num: true, render: (r: any) => <span className={best('kg_per_labour_h', r.code)}>{fx(r.kg_per_labour_h, 1)}</span> },
          ...(x.finance ? [
            { key: 'profit_per_m2', label: L('Profit / m²', '利润/m²'), num: true, render: (r: any) => <span className={best('profit_per_m2', r.code) || (r.profit_per_m2 < 0 ? 'down' : '')}>{fx(r.profit_per_m2, 2)}</span> },
            { key: 'cost_per_kg', label: L('Cost / kg', '成本/kg'), num: true, render: (r: any) => <span className={best('cost_per_kg', r.code)}>{fx(r.cost_per_kg, 2)}</span> }] : [])
        ]} />
        <p className="dim" style={{ fontSize: 12, marginBottom: 0 }}>{L('Green = best of the greenhouses. ', '绿色 = 各温室中最佳。')}{x.note}</p>
      </Panel>
      <div className="grid mt" style={{ gridTemplateColumns: 'repeat(3, minmax(0,1fr))' }}>
        {chart(L('Yield (kg/m²)', '单产 (kg/m²)'), 'kg_m2', 'kg/m²', 2, 'var(--s1)')}
        {chart(L('Water per kg (L)', '每公斤用水 (L)'), 'water_l_kg', 'L/kg', 1, 'var(--s2)', true)}
        {chart(L('Energy per kg (kWh)', '每公斤能耗 (kWh)'), 'kwh_kg', 'kWh/kg', 2, 'var(--warning)', true)}
      </div>
    </>;
  }}</Async>;
}

export function LaborProductivity({ qs }: { qs: string }) {
  const { L, lang } = useApp();
  const q = useApi<any>('/analytics/labor?' + qs, { deps: [qs] });
  return <Async q={q}>{(x) => {
    const k = x.kpis; const fx = (v: any, d?: number) => v === null || v === undefined ? '—' : num(v, d);
    return <>
      <div className="kpis">
        <Kpi icon={<Users size={24} />} color="var(--s1)" label={L('Hours worked', '出勤工时')} value={num(k.attendance_h)} unit="h" sub={<span className="dim">{k.employees} {L('employees', '名员工')} · {L('overtime', '加班')} {fx(k.overtime_pct, 1)}%</span>} />
        <Kpi icon={<Gauge size={24} />} color="var(--s2)" label={L('Utilisation', '工时利用率')} value={fx(k.utilisation_pct, 1)} unit="%" sub={<span className="dim">{num(k.task_h)} h {L('tasks', '作业')} + {num(k.harvest_h)} h {L('harvest', '采收')}</span>} />
        <Kpi icon={<Scale size={24} />} color="var(--good)" label={L('kg per hour worked', '每工时产量')} value={fx(k.kg_per_attendance_h, 2)} unit="kg/h" sub={<span className="dim">{num(k.harvest_kg)} kg {L('harvested', '采收')}</span>} />
        <Kpi icon={<Coins size={24} />} color="var(--s5)" label={L('Labour cost per kg', '每公斤人工成本')} value={fx(k.labour_cost_per_kg, 2)} sub={<span className="dim">{L('labour cost', '人工成本')} {num(k.labour_cost)}</span>} />
      </div>
      <div className="grid" style={{ gridTemplateColumns: 'minmax(0,1.2fr) minmax(0,1fr)', alignItems: 'start' }}>
        <Panel title={L('Hours by Week', '每周工时')}>
          {x.weeks.length ? <>
            <Legend items={[{ name: L('Attendance', '出勤'), color: 'var(--s1)' }, { name: L('Tasks', '作业'), color: 'var(--s2)' }, { name: L('Harvest', '采收'), color: 'var(--s3)' }]} />
            <BarChart height={200} x={x.weeks.map((w: any) => w.week)} xFormat={(s) => s.slice(5)} unit="h" series={[{ name: L('Attendance', '出勤'), color: 'var(--s1)', values: x.weeks.map((w: any) => w.attendance_h) }, { name: L('Tasks', '作业'), color: 'var(--s2)', values: x.weeks.map((w: any) => w.task_h) }, { name: L('Harvest', '采收'), color: 'var(--s3)', values: x.weeks.map((w: any) => w.harvest_h) }]} />
          </> : <Empty />}
        </Panel>
        <Panel title={L('Harvest kg per Labour Hour', '采收每工时产量')}>
          {x.weeks.some((w: any) => w.kg_per_h !== null) ? <LineChart height={200} x={x.weeks.map((w: any) => w.week)} xFormat={(s) => s.slice(5)} unit="kg/h" yMin={0} series={[{ name: 'kg/h', color: 'var(--good)', values: x.weeks.map((w: any) => w.kg_per_h) }]} /> : <Empty>{L('No harvest hours recorded in this period', '该期间无采收工时记录')}</Empty>}
        </Panel>
      </div>
      <Panel title={L('Employees', '员工')} style={{ marginTop: 14 }}>
        <Table rows={x.rows} rowKey={(r: any) => r.employee_id} columns={[
          { key: 'name', label: L('Employee', '员工'), render: (r: any) => <><b>{r.name}</b> <span className="dim" style={{ fontSize: 12 }}>{r.code} · {lang === 'zh' && r.department_zh ? r.department_zh : r.department || ''}</span></> },
          { key: 'days', label: L('Days', '天数'), num: true, render: (r: any) => r.days },
          { key: 'attendance_h', label: L('Hours', '工时'), num: true, render: (r: any) => fx(r.attendance_h, 1) },
          { key: 'overtime_h', label: L('Overtime', '加班'), num: true, render: (r: any) => fx(r.overtime_h, 1) },
          { key: 'tasks', label: L('Tasks · h', '任务 · 工时'), num: true, render: (r: any) => r.tasks + ' · ' + fx(r.task_h, 1) },
          { key: 'on_time', label: L('On time', '按时'), num: true, render: (r: any) => r.on_time_pct === null ? '—' : num(r.on_time_pct, 0) + '%' },
          { key: 'harvest', label: L('Harvest kg · h', '采收 kg · 工时'), num: true, render: (r: any) => fx(r.harvest_kg) + ' · ' + fx(r.harvest_h, 1) },
          { key: 'kg_per_h', label: 'kg/h', num: true, render: (r: any) => fx(r.kg_per_h, 1) },
          { key: 'util', label: L('Utilisation', '利用率'), render: (r: any) => <div className="row" style={{ gap: 6, minWidth: 120 }}><Bar value={r.utilisation_pct} color="var(--s2)" /><span style={{ width: 44, textAlign: 'right' }}>{r.utilisation_pct === null ? '—' : num(r.utilisation_pct, 0) + '%'}</span></div> },
          { key: 'cost', label: L('Cost', '成本'), num: true, render: (r: any) => num(r.cost) }
        ]} empty={L('No attendance or work recorded', '无出勤或作业记录')} />
      </Panel>
      <Panel title={L('Work by Task Type', '各类作业工时')} style={{ marginTop: 14 }}>
        <Table rows={x.by_type} rowKey={(r: any) => r.task_type} columns={[
          { key: 'task_type', label: L('Task type', '作业类型'), render: (r: any) => <b>{String(r.task_type || '').replace(/_/g, ' ').replace(/^./, (c: string) => c.toUpperCase())}</b> },
          { key: 'tasks', label: L('Tasks', '任务数'), num: true, render: (r: any) => r.tasks },
          { key: 'hours', label: L('Hours', '工时'), num: true, render: (r: any) => fx(r.hours, 1) },
          { key: 'h_per_task', label: L('Hours per task', '每任务工时'), num: true, render: (r: any) => fx(r.h_per_task, 2) },
          { key: 'late', label: L('Avg. late (min)', '平均延误（分钟）'), num: true, render: (r: any) => r.avg_late_min === null ? '—' : <span className={r.avg_late_min > 0 ? 'down' : ''}>{r.avg_late_min}</span> }
        ]} />
        <p className="dim" style={{ fontSize: 12, marginBottom: 0 }}>{x.note}</p>
      </Panel>
    </>;
  }}</Async>;
}
