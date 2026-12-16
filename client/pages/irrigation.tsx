import React, { useState } from 'react';
import { Plus, Pencil, Droplets, Timer, RotateCw, FlaskConical, LayoutGrid, Percent, Play, Square, ShieldCheck } from 'lucide-react';
import { useApp } from '../lib/app';
import { api, useApi, useLive } from '../lib/api';
import { num, time, fmtUnit, addDays, today } from '../lib/format';
import { Panel, Kpi, Async, Pill, Btn, Table, Toggle, Src, Bar, DemoBanner, Confirm, Select, Tabs } from '../components/ui';
import { IrrigationPerformance } from '../components/rootzone';
import { BarChart } from '../components/charts';
import { ResourceForm, FieldDef } from '../components/ResourceForm';
import { useGreenhouses, GhSelect, EnvVal } from '../components/common';
import { DeviceControl, subtypeLabel, stateText, isActive } from '../components/DeviceControl';
import IrrigationMap from '../components/irrigation/IrrigationMap';

export default function Irrigation() {
  const { L, lang, can, units, toast } = useApp();
  const ghs = useGreenhouses(); const gid = ghs.sel;
  const q = useApi<any>(gid ? '/irrigation/' + gid : null, { refreshMs: 15000 });
  useLive((type) => { if (type === 'irrigation' || type === 'device') q.reload(true); });
  const [form, setForm] = useState<any>(null); const [manual, setManual] = useState<any>(false); const [stop, setStop] = useState<any>(null);
  const [tab, setTab] = useState('today');
  const w = can('irrigation:write'); const op = can('control:operate');
  const planFields: FieldDef[] = [
    { name: 'zone_id', label: L('Zone', '区域'), type: 'select', required: true, optionsFrom: { path: '/zones?pageSize=100&greenhouse_id=' + gid, label: (r) => r.code + ' · ' + r.name } },
    { name: 'crop_label', label: L('Crop / label', '作物 / 标签') }, { name: 'start_time', label: L('Start time', '开始时间'), type: 'time', required: true },
    { name: 'duration_min', label: L('Duration (min, ≤240)', '时长（分钟，≤240）'), type: 'number', required: true }, { name: 'flow_l_per_min', label: L('Flow (L/min)', '流量 (L/min)'), type: 'number' },
    { name: 'nutrient_a_l', label: L('Nutrient A (L)', '营养液A (L)'), type: 'number' }, { name: 'nutrient_b_l', label: L('Nutrient B (L)', '营养液B (L)'), type: 'number' }, { name: 'enabled', label: L('Enabled', '启用'), type: 'bool' }
  ];
  // Fertilizer recipe of a plan (fertigation page): runs of a linked plan are dosed to the recipe's EC/pH
  const recipes = useApi<any>('/fertigation/recipes?status=active');
  const linkRecipe = async (p: any, id: string) => { try { await api('/fertigation/plans/' + p.id + '/recipe', { method: 'PUT', body: { recipe_id: id ? Number(id) : null } }); q.reload(true); } catch (e) { toast((e as Error).message, 'error'); } };
  const togglePlan = async (p: any) => { try { await api('/irrigation-plans/' + p.id, { method: 'PUT', body: { enabled: p.enabled ? 0 : 1 } }); q.reload(true); } catch (e) { toast((e as Error).message, 'error'); } };
  const runStatus = (p: any) => p.run_status || (p.enabled ? 'scheduled' : 'inactive');
  return (
    <>
      <div className="page-head"><h1 className="page-title">{L('Irrigation Management', '灌溉管理')}</h1><div className="spacer" /><GhSelect list={ghs.list} value={gid} onChange={ghs.setSel} />
        {op && <Btn kind="accent" icon={<Play size={16} />} onClick={() => setManual({ duration_min: 10 })}>{L('Manual Run', '手动灌溉')}</Btn>}
      </div>
      <DemoBanner />
      <Tabs value={tab} onChange={setTab} tabs={[{ key: 'today', label: L('Today', '今日') }, { key: 'performance', label: L('Performance', '灌溉表现') }]} />
      {tab === 'performance' && <div className="mt"><IrrigationPerformance gid={gid} /></div>}
      {tab === 'today' && <div className="mt"><Async q={q}>{(x) => {
        const t = x.today; const days = Array.from({ length: 7 }, (_, i) => addDays(today(), i - 6));
        const val = (dd: string, res: string) => { const r = x.trend.filter((y: any) => String(y.d).slice(0, 10) === dd && y.resource === res)[0]; return r ? Number(r.amount) : 0; };
        const running = x.plans.filter((p: any) => p.run_status === 'running').concat(x.manual_runs.filter((r: any) => r.status === 'running'));
        return <>
          <div className="kpis">
            <Kpi icon={<Droplets size={24} />} color="var(--s1)" label={L('Water Today', '今日用水')} value={fmtUnit(t.water_l, 'L', units, 0)} sub={<Src source="simulated" />} />
            <Kpi icon={<Timer size={24} />} color="var(--s2)" label={L('Irrigation Time', '灌溉时长')} value={num(t.minutes)} unit={L('min', '分钟')} />
            <Kpi icon={<RotateCw size={24} />} color="var(--s3)" label={L('Cycles Today', '今日次数')} value={t.cycles} sub={t.aborted ? <span className="down">{t.aborted} {L('aborted', '中止')}</span> : undefined} />
            <Kpi icon={<FlaskConical size={24} />} color="var(--s5)" label={L('Nutrient Today', '今日营养液')} value={fmtUnit(t.nutrient_l, 'L', units, 1)} />
            <Kpi icon={<LayoutGrid size={24} />} color="var(--s4)" label={L('Area Irrigated', '灌溉面积')} value={fmtUnit(t.area_m2, 'm²', units, 0)} />
            <Kpi icon={<Percent size={24} />} color="var(--good)" label={L('Completion', '完成率')} value={t.efficiency === null ? '—' : num(t.efficiency, 1)} unit={t.efficiency === null ? undefined : '%'} title={L('Completed runs / runs started today', '今日完成次数 / 启动次数')} />
          </div>
          {x.map && <div className="mt" style={{ marginBottom: 16 }}><IrrigationMap data={x.map} ghId={Number(gid)} plans={x.plans} onGreenhouse={(id) => ghs.setSel(id)} onRun={op ? (zid) => setManual({ zone_id: zid, duration_min: 10 }) : undefined} /></div>}
          <div className="grid" style={{ gridTemplateColumns: 'minmax(0,1.8fr) minmax(0,1fr)', alignItems: 'start' }}>
            <Panel title={L("Today's Irrigation Schedule", '今日灌溉计划')} right={<><Pill status={x.greenhouse.irrigation_mode === 'manual' ? 'warning' : 'active'} label={L('Mode', '模式') + ': ' + x.greenhouse.irrigation_mode} />{w && <Btn size="sm" icon={<Plus size={14} />} onClick={() => setForm({ enabled: 1, duration_min: 15, flow_l_per_min: 20 })}>{L('Add Plan', '新增计划')}</Btn>}</>}>
              <Table rows={x.plans} columns={[
                { key: 'start_time', label: L('Start', '开始'), render: (r: any) => <b>{String(r.start_time).slice(0, 5)}</b> }, { key: 'zone_code', label: L('Zone', '区域') }, { key: 'crop_label', label: L('Crop', '作物') },
                { key: 'duration_min', label: L('Duration', '时长'), num: true, render: (r: any) => r.duration_min + ' ' + L('min', '分钟') },
                { key: 'flow', label: L('Flow', '流量'), num: true, render: (r: any) => fmtUnit(r.flow_l_per_min, 'L/min', units, 1) },
                { key: 'nut', label: 'A / B (L)', num: true, render: (r: any) => r.recipe_id ? <span className="dim" title={L('Dosed to the recipe EC; consumption booked per run', '按配方 EC 加药；每次灌溉记账')}>{L('by recipe', '按配方')}</span> : num(r.nutrient_a_l, 1) + ' / ' + num(r.nutrient_b_l, 1) },
                { key: 'recipe', label: L('Recipe', '配方'), render: (r: any) => w && recipes.data ? <Select ariaLabel={L('Recipe', '配方')} value={r.recipe_id || ''} onChange={(id) => linkRecipe(r, id)} options={[{ value: '', label: L('none', '无') }].concat(recipes.data.rows.map((x: any) => ({ value: x.id, label: x.code })))} /> : <span>{r.recipe_id && recipes.data ? (recipes.data.rows.filter((x: any) => x.id === r.recipe_id)[0] || { code: '#' + r.recipe_id }).code : '—'}</span> },
                { key: 'water_l', label: L('Water', '水量'), num: true, render: (r: any) => r.water_l === null || r.water_l === undefined ? '—' : fmtUnit(r.water_l, 'L', units, 0) },
                { key: 'status', label: L('Today', '今日'), render: (r: any) => <span title={r.abort_reason || ''}><Pill status={runStatus(r)} /></span> },
                { key: 'decision', label: L('Decision', '决策'), render: (r: any) => r.decision ? <span className="dim" style={{ whiteSpace: 'normal', fontSize: 12.5 }}>{r.decision}</span> : <span className="muted">—</span> },
                { key: 'enabled', label: L('Enabled', '启用'), render: (r: any) => <Toggle on={!!r.enabled} disabled={!w} onChange={() => togglePlan(r)} /> },
                { key: 'a', label: '', render: (r: any) => <span className="actions">{op && r.run_status === 'running' && <button className="act del" title={L('Stop', '停止')} onClick={() => setStop({ id: r.run_id, zone: r.zone_code })}><Square size={15} /></button>}{w && <button className="act" title={L('Edit', '编辑')} onClick={() => setForm(r)}><Pencil size={15} /></button>}</span> }
              ]} empty={L('No irrigation plans', '无灌溉计划')} />
              {x.manual_runs.length > 0 && <><h3 style={{ fontSize: 14.5, margin: '14px 0 6px' }}>{L('Manual runs today', '今日手动灌溉')}</h3>
                <Table rows={x.manual_runs} columns={[{ key: 'started_at', label: L('Start', '开始'), render: (r: any) => time(r.started_at) }, { key: 'zone_code', label: L('Zone', '区域') }, { key: 'planned_duration_min', label: L('Planned', '计划'), num: true, render: (r: any) => r.planned_duration_min + ' ' + L('min', '分钟') }, { key: 'water_l', label: L('Water', '水量'), num: true, render: (r: any) => fmtUnit(r.water_l, 'L', units, 0) }, { key: 'status', label: L('Status', '状态'), render: (r: any) => <span title={r.abort_reason || ''}><Pill status={r.status} /></span> }, { key: 'abort_reason', label: L('Note', '说明'), render: (r: any) => <span className="dim" style={{ whiteSpace: 'normal' }}>{r.abort_reason || r.decision || ''}</span> }, { key: 'a', label: '', render: (r: any) => op && r.status === 'running' && <button className="act del" title={L('Stop', '停止')} onClick={() => setStop({ id: r.id, zone: r.zone_code })}><Square size={15} /></button> }]} /></>}
            </Panel>
            <div className="grid">
              <Panel title={L('Tanks & Hydraulics', '水箱与管路')}>
                {[['water', 'tank_level', L('Water Tank', '水箱')], ['nutrient_a', 'nutrient_a_level', L('Nutrient Tank A', '营养液A')], ['nutrient_b', 'nutrient_b_level', L('Nutrient Tank B', '营养液B')]].map(([k, m, label]) => { const v = x.tanks[k]; return <div className="list-row" key={k}><span style={{ width: 120 }}>{label}</span><Bar value={v ? v.value : null} color={v && v.value < 20 ? 'var(--critical)' : 'var(--s1)'} /><span style={{ width: 92, textAlign: 'right' }}><EnvVal env={{ [m]: v }} metric={m} /></span></div>; })}
                <div className="list-row"><span style={{ flex: 1 }}>{L('Flow', '流量')}</span><EnvVal env={{ water_flow: x.tanks.flow }} metric="water_flow" /></div>
                <div className="list-row"><span style={{ flex: 1 }}>{L('Pressure', '压力')}</span><EnvVal env={{ irrigation_pressure: x.tanks.pressure }} metric="irrigation_pressure" /></div>
                <p className="dim" style={{ fontSize: 12, marginBottom: 0 }}><ShieldCheck size={13} style={{ verticalAlign: -2 }} /> {L('Protections: run timeout, tank <10% (dry-run), pressure >3.5 bar, missing tank reading, no flow for 60 s, leak detection.', '保护：运行超时、水箱<10%（防干转）、压力>3.5 bar、水位读数缺失、60秒无流量、漏水检测。')}</p>
              </Panel>
              <Panel title={L('Pumps & Valves', '水泵与阀门')}>
                {x.system.length ? x.system.map((dv: any) => <div className="list-row" key={dv.id} style={{ flexWrap: 'wrap' }}><span style={{ flex: 1, minWidth: 140 }}><b>{dv.code}</b> <span className="dim">{subtypeLabel(dv.subtype, lang)}{dv.zone_code ? ' · ' + dv.zone_code : ''}</span></span><span className={isActive(dv.state) ? 'up' : 'dim'} style={{ width: 60, fontWeight: 600 }}>{stateText(dv.state, L)}</span><DeviceControl device={dv} mode={x.greenhouse.irrigation_mode} onDone={() => q.reload(true)} /></div>) : <div className="empty">{L('No irrigation devices', '无灌溉设备')}</div>}
              </Panel>
            </div>
          </div>
          <div className="grid mt" style={{ gridTemplateColumns: 'minmax(0,1fr) minmax(0,1fr)' }}>
            <Panel title={L('Water Use — Last 7 Days', '近7天用水')} right={<Src source="simulated" />}><BarChart x={days} xFormat={(s) => s.slice(5)} series={[{ name: L('Water (L)', '水 (L)'), color: 'var(--s1)', values: days.map((dd) => val(dd, 'water_l')) }]} unit="L" height={200} /></Panel>
            <Panel title={L('Nutrient Use — Last 7 Days', '近7天营养液用量')} right={<Src source="simulated" />}><BarChart x={days} xFormat={(s) => s.slice(5)} series={[{ name: L('Nutrient (L)', '营养液 (L)'), color: 'var(--s2)', values: days.map((dd) => val(dd, 'nutrient_l')) }]} unit="L" digits={1} height={200} /></Panel>
          </div>
          {running.length > 0 && <p className="dim" style={{ fontSize: 12.5 }}>{running.length} {L('run(s) in progress', '个灌溉正在进行')}</p>}
        </>;
      }}</Async></div>}
      {form && <ResourceForm title={L('Irrigation Plan', '灌溉计划')} path="/irrigation-plans" id={form.id} fields={planFields} initial={form} transform={(b) => Object.assign(b, { greenhouse_id: gid })} onClose={() => setForm(null)} onSaved={() => q.reload()} />}
      {manual && <ResourceForm title={L('Start Manual Irrigation', '启动手动灌溉')} path="/irrigation/runs" method="POST" initial={manual} fields={[
        { name: 'zone_id', label: L('Zone', '区域'), type: 'select', required: true, optionsFrom: { path: '/zones?pageSize=100&greenhouse_id=' + gid, label: (r) => r.code + ' · ' + r.name } },
        { name: 'duration_min', label: L('Duration (min, ≤120)', '时长（分钟，≤120）'), type: 'number', required: true, hint: L('The pump is interlocked against an empty tank; protections stop the run automatically.', '水泵与空水箱联锁；保护机制会自动停止灌溉。') }
      ]} onClose={() => setManual(false)} onSaved={() => q.reload()} />}
      {stop && <Confirm danger title={L('Stop irrigation', '停止灌溉')} message={L('Stop the running irrigation in zone ', '停止区域 ') + stop.zone + '?'} onConfirm={async () => { await api('/irrigation/runs/' + stop.id + '/stop', { method: 'POST' }); q.reload(true); }} onClose={() => setStop(null)} />}
    </>
  );
}
