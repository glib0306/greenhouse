import React, { useState } from 'react';
import { Plus, Pencil, Trash2, FlaskConical, Droplets, Gauge, Activity, Play, Brain, ShieldAlert } from 'lucide-react';
import { useApp } from '../lib/app';
import { api, useApi } from '../lib/api';
import { num, dt, time } from '../lib/format';
import { Panel, Kpi, Async, Pill, Btn, Table, Tabs, Modal, Confirm, Select, Src, Bar, DemoBanner } from '../components/ui';
import { LineChart } from '../components/charts';
import { ResourceForm } from '../components/ResourceForm';
import { FertilizersTab, MixesTab, AnalysesTab, EfficiencyTab } from '../components/rootzone';
import { useGreenhouses, GhSelect } from '../components/common';

/**
 * Fertigation: fertilizer recipes (MES) and the EC/pH dosing loop (CPS) with the root-zone response model.
 * All live values in this build come from the simulator (labelled); the model is trained on synthetic data.
 */
const v = (m: any) => (m ? m.value : null);
const TANK_LABEL: Record<string, [string, string]> = { A: ['Tank A', 'A 罐'], B: ['Tank B', 'B 罐'], acid: ['Acid', '酸罐'] };

export default function Fertigation() {
  const { L, can } = useApp();
  const [tab, setTab] = useState('control');
  const ghs = useGreenhouses(); const gid = ghs.sel;
  const [runForm, setRunForm] = useState<any>(null);
  return (
    <>
      <div className="page-head"><h1 className="page-title">{L('Fertigation & Fertilizer Recipes', '水肥一体化与施肥配方')}</h1><div className="spacer" />
        {(tab === 'control' || tab === 'model') && <GhSelect list={ghs.list} value={gid} onChange={ghs.setSel} />}
        {can('control:operate') && tab === 'control' && <Btn kind="accent" icon={<Play size={16} />} onClick={() => setRunForm({ duration_min: 10 })}>{L('Fertigation Run', '施肥灌溉')}</Btn>}
      </div>
      <DemoBanner />
      <Tabs value={tab} onChange={setTab} tabs={[{ key: 'control', label: L('EC / pH Control', 'EC / pH 控制') }, { key: 'recipes', label: L('Fertilizer Recipes', '施肥配方') }, { key: 'fertilizers', label: L('Fertilizers', '肥料成分') }, { key: 'prep', label: L('Solution Prep', '母液配制') }, { key: 'analyses', label: L('Nutrient Analysis', '营养分析') }, { key: 'efficiency', label: L('Efficiency', '利用效率') }, { key: 'model', label: L('Root-zone Model', '根区模型') }]} />
      <div className="mt">
        {tab === 'control' && gid && <Control gid={Number(gid)} />}
        {tab === 'recipes' && <Recipes />}
        {tab === 'fertilizers' && <FertilizersTab />}
        {tab === 'prep' && <MixesTab />}
        {tab === 'analyses' && <AnalysesTab />}
        {tab === 'efficiency' && <EfficiencyTab />}
        {tab === 'model' && <ModelPanel />}
      </div>
      {runForm && <ResourceForm title={L('Start Fertigation Run', '启动施肥灌溉')} path="/fertigation/runs" method="POST" initial={runForm} fields={[
        { name: 'zone_id', label: L('Zone', '区域'), type: 'select', required: true, optionsFrom: { path: '/zones?pageSize=100&greenhouse_id=' + gid, label: (r: any) => r.code + ' · ' + r.name } },
        { name: 'recipe_id', label: L('Recipe', '配方'), type: 'select', required: true, optionsFrom: { path: '/fertigation/recipes?status=active', label: (r: any) => r.code + ' · ' + r.name } },
        { name: 'duration_min', label: L('Duration (min, ≤120)', '时长（分钟，≤120）'), type: 'number', required: true, hint: L('Dosing pumps follow the recipe EC/pH; they stop on a sensor fault or without water flow.', '加药泵按配方 EC/pH 控制；传感器故障或无水流时自动停止。') }
      ]} onClose={() => setRunForm(null)} onSaved={() => setTab('control')} />}
    </>
  );
}

/** Operator override after a safe stop: reason required; the server checks that the cause has cleared. */
function Resume({ gid, lp, onDone }: { gid: number; lp: any; onDone: () => void }) {
  const { L, can, toast } = useApp() as any;
  const [reason, setReason] = useState(''); const [busy, setBusy] = useState(false);
  if (!can('control:operate')) return null;
  if (!lp.can_resume) return <p className="dim" style={{ fontSize: 12.5 }}>{lp.safe_kind === 'volume' || lp.safe_kind === 'time' ? L('A dose-volume or time limit cannot be overridden: check the dosing unit and start a new run.', '用量或时长限值不可越过：请检查加药设备后重新启动。') : L('No more resumes allowed for this run.', '本次运行不再允许恢复。')}</p>;
  return <div className="row" style={{ gap: 8, margin: '6px 0' }}>
    <input className="input" style={{ flex: 1 }} placeholder={L('Reason (checked what, by whom)', '原因（检查了什么）')} value={reason} onChange={(e) => setReason(e.target.value)} />
    <Btn size="sm" kind="accent" disabled={busy || reason.trim().length < 5} onClick={() => { setBusy(true); api('/fertigation/live/' + gid + '/resume', { method: 'POST', body: { reason: reason } }).then(() => { toast(L('Dosing resumed', '已恢复加药'), 'success'); setReason(''); onDone(); }).catch((e: any) => toast(e.message, 'error')).finally(() => setBusy(false)); }}>{L('Resume dosing', '恢复加药')}</Btn>
  </div>;
}

/* ---------------- EC / pH control ---------------- */
function Control({ gid }: { gid: number }) {
  const { L, lang } = useApp();
  const q = useApi<any>('/fertigation/live/' + gid, { refreshMs: 5000, deps: [gid] });
  return <Async q={q}>{(x) => {
    const s = x.sensors; const lp = x.loop; const h: any[] = x.history || [];
    const hx = h.map((p) => p.t);
    const statusPill = lp ? (lp.safe_stop ? 'critical' : lp.status === 'dosing' ? 'running' : 'warning') : 'neutral';
    const statusText = lp ? (lp.safe_stop ? L('Safe stop', '安全停止') : lp.status === 'dosing' ? L('Dosing', '加药中') : lp.status === 'waiting_flow' ? L('Waiting for flow', '等待水流') : L('Starting', '启动中')) : L('Idle', '待机');
    const rd: any[] = x.readings || []; const rt = Array.from(new Set(rd.map((r) => r.t))).sort() as string[];
    const series = (m: string) => rt.map((t) => { const r = rd.filter((y) => y.t === t && y.metric === m)[0]; return r ? Number(r.v) : null; });
    const pv = !lp && x.preview && x.preview.plan ? x.preview : null; // no run: the setpoint the controller would choose now for the next linked plan
    const mp = lp && lp.plan ? lp.plan : pv ? pv.plan : null;
    const curve: any[] = mp && mp.curve ? mp.curve : [];
    return <>
      <div className="kpis">
        <Kpi icon={<Gauge size={24} />} color="var(--s1)" label={L('Supply EC', '供液 EC')} value={num(v(s.supply_ec), 2)} unit="mS/cm" sub={lp ? <span>{L('setpoint', '设定')} {num(lp.sp_ec, 2)}</span> : <Src source={s.supply_ec ? s.supply_ec.source : null} />} />
        <Kpi icon={<FlaskConical size={24} />} color="var(--s2)" label={L('Supply pH', '供液 pH')} value={num(v(s.supply_ph), 2)} sub={lp ? <span>{L('setpoint', '设定')} {num(lp.sp_ph, 2)}</span> : <Src source={s.supply_ph ? s.supply_ph.source : null} />} />
        <Kpi icon={<Droplets size={24} />} color="var(--s3)" label={L('Drain EC', '回液 EC')} value={num(v(s.drain_ec), 2)} unit="mS/cm" sub={<Src source={s.drain_ec ? s.drain_ec.source : null} />} />
        <Kpi icon={<Droplets size={24} />} color="var(--s4)" label={L('Drain pH', '回液 pH')} value={num(v(s.drain_ph), 2)} sub={<Src source={s.drain_ph ? s.drain_ph.source : null} />} />
        <Kpi icon={<Activity size={24} />} color="var(--s5)" label={L('Dosing A / B / acid', '加药 A / B / 酸')} value={[x.dosing.dosing_pump_a, x.dosing.dosing_pump_b, x.dosing.acid_pump].map((d: any) => d === null ? '—' : num(d, 0)).join(' / ')} unit="%" sub={<span>{L('flow', '流量')} {num(v(s.water_flow), 1)} L/min</span>} />
      </div>
      {x.alarms.length > 0 && <Panel title={<span><ShieldAlert size={16} style={{ verticalAlign: -3 }} /> {L('Fertigation alarms', '施肥报警')}</span>}>
        {x.alarms.map((a: any) => <div className="list-row" key={a.id}><Pill status={a.level} /><span style={{ flex: 1 }}>{lang === 'zh' ? a.message_zh || a.message_en : a.message_en}</span><span className="dim">{dt(a.raised_at)}</span></div>)}
      </Panel>}
      <div className="grid mt" style={{ gridTemplateColumns: 'minmax(0,1fr) minmax(0,1.4fr)', alignItems: 'start' }}>
        <Panel title={L('Dosing loop', '加药回路')} right={<Pill status={statusPill} label={statusText} />}>
          {lp ? <>
            <div className="list-row"><span style={{ flex: 1 }}>{L('Run / recipe', '灌溉 / 配方')}</span><b>#{lp.run_id} · {lp.recipe_code}</b></div>
            <div className="list-row"><span style={{ flex: 1 }}>{L('Setpoint mode', '设定方式')}</span><Pill status={lp.mode === 'mpc' ? 'active' : 'neutral'} label={lp.mode === 'mpc' ? L('Model-predictive', '模型预测') : L('PI on target', 'PI 跟踪目标')} /></div>
            <div className="list-row"><span style={{ flex: 1 }}>{L('EC setpoint (limits)', 'EC 设定（范围）')}</span><span>{num(lp.sp_ec, 2)} ({num(lp.plan.limits[0], 1)}–{num(lp.plan.limits[1], 1)})</span></div>
            <div className="list-row"><span style={{ flex: 1 }}>{L('Drain EC goal / predicted', '回液 EC 目标 / 预测')}</span><span>{num(lp.plan.goal_drain_ec, 2)} / {lp.plan.pred_drain_ec === undefined ? '—' : num(lp.plan.pred_drain_ec, 2)}</span></div>
            <div className="list-row"><span style={{ flex: 1 }}>{L('Dosed this run (A / B / acid)', '本次加药（A / B / 酸）')}</span><span>{num(lp.dosed_l.a, 2)} / {num(lp.dosed_l.b, 2)} / {num(lp.dosed_l.acid, 3)} L</span></div>
            {lp.limits && <div className="list-row"><span style={{ flex: 1 }}>{L('Safety limits', '安全限值')}</span><span style={{ fontSize: 12.5 }}>EC ≤ {num(lp.limits.ec_cutoff, 2)} · pH ≥ {num(lp.limits.ph_low, 2)} · A+B ≤ {num(lp.limits.max_stock_l_run, 0)} L{lp.limits.stock_l_m3 ? ' (' + num(lp.limits.stock_l_m3, 1) + ' L/m³)' : ''} · {L('acid', '酸')} ≤ {num(lp.limits.max_acid_l_run, 1)} L · ≤ {lp.limits.max_dosing_min} min</span></div>}
            {lp.safe_stop && <p className="err-text">{L('Safe stop: ', '安全停止：')}{lp.safe_stop}</p>}
            {lp.safe_stop && <Resume gid={gid} lp={lp} onDone={() => q.reload(true)} />}
            {(lp.resumes || []).map((r: any, i: number) => <p key={i} className="dim" style={{ fontSize: 12, margin: '2px 0' }}>{L('Resumed', '已恢复')} {dt(r.at)} {L('by', '由')} {r.by}: {r.reason} <span className="muted">({r.stop})</span></p>)}
            <p className="dim" style={{ fontSize: 12.5, whiteSpace: 'normal' }}>{lp.plan.why}</p>
          </> : <p className="dim">{L('No fertigation run in progress. Dosing pumps are off; drain values are those of the last run.', '当前无施肥灌溉，加药泵关闭；回液数值为上一次灌溉结果。')}{x.last_run ? ' ' + L('Last', '上次') + ': #' + x.last_run.run_id + ' ' + x.last_run.recipe + ' (' + x.last_run.status + ')' : ''}</p>}
          <p className="dim" style={{ fontSize: 12, marginBottom: 0 }}>{L('Light sum since last run', '距上次灌溉光照累计')}: {num(x.light_mol_since_run, 2)} mol/m² · {L('Protections: sensor fault / communication loss → dosing stopped; no flow → dosing paused; EC above the recipe maximum + ', '保护：传感器故障/通信中断 → 停止加药；无水流 → 暂停加药；EC 超配方上限 + ')}{x.settings.ec_cutoff_margin} {L('or pH below target − ', '或 pH 低于目标 − ')}{x.settings.ph_low_margin} {L('→ stopped; dose volume and time per run limited (Settings → Costs & Budgets); out of tolerance > ', '→ 停止；每次加药量与时长受限（设置 → 成本与预算）；超出容差 > ')}{x.settings.alarm_delay_s} s → {L('alarm', '报警')}.</p>
          <h3 style={{ fontSize: 14, margin: '12px 0 4px' }}>{L('Devices', '设备')}</h3>
          {x.devices.map((d: any) => <div className="list-row" key={d.id}><span style={{ flex: 1 }}><b>{d.code}</b> <span className="dim">{d.name}</span></span><Pill status={d.status === 'online' ? 'ok' : 'critical'} label={d.status} /><span style={{ width: 50, textAlign: 'right' }}>{d.state === null ? '' : d.state}</span></div>)}
        </Panel>
        <div className="grid">
          <Panel title={L('Supply & drain EC — live (10 s)', '供液与回液 EC — 实时（10 秒）')} right={<Src source="simulated" />}>
            <LineChart x={hx} xFormat={(t) => time(t)} unit="mS/cm" digits={2} height={190} series={[
              { name: L('Supply EC', '供液 EC'), color: 'var(--s1)', values: h.map((p) => p.supply_ec) },
              { name: L('EC setpoint', 'EC 设定'), color: 'var(--s1)', dash: true, values: h.map((p) => p.sp_ec) },
              { name: L('Drain EC', '回液 EC'), color: 'var(--s3)', values: h.map((p) => p.drain_ec) }]} />
          </Panel>
          <Panel title={L('Supply & drain pH — live (10 s)', '供液与回液 pH — 实时（10 秒）')} right={<Src source="simulated" />}>
            <LineChart x={hx} xFormat={(t) => time(t)} digits={2} height={170} series={[
              { name: L('Supply pH', '供液 pH'), color: 'var(--s2)', values: h.map((p) => p.supply_ph) },
              { name: L('pH setpoint', 'pH 设定'), color: 'var(--s2)', dash: true, values: h.map((p) => p.sp_ph) },
              { name: L('Drain pH', '回液 pH'), color: 'var(--s4)', values: h.map((p) => p.drain_ph) }]} />
          </Panel>
          <Panel title={L('Dosing rates (% of pump maximum)', '加药速率（泵最大值 %）')}>
            <LineChart x={hx} xFormat={(t) => time(t)} unit="%" digits={1} height={150} series={[
              { name: L('Stock A', 'A 液'), color: 'var(--s1)', values: h.map((p) => p.a) },
              { name: L('Stock B', 'B 液'), color: 'var(--s5)', values: h.map((p) => p.b) },
              { name: L('Acid', '酸'), color: 'var(--s2)', values: h.map((p) => p.acid) }]} />
            <p className="dim" style={{ fontSize: 12, marginBottom: 0 }}>{L('Pump maximum', '泵最大流量')}: A {x.max_rate_lph.a_lph} · B {x.max_rate_lph.b_lph} · {L('acid', '酸')} {x.max_rate_lph.acid_lph} L/h</p>
          </Panel>
        </div>
      </div>
      <div className="grid mt" style={{ gridTemplateColumns: 'minmax(0,1.4fr) minmax(0,1fr)', alignItems: 'start' }}>
        <Panel title={L('EC / pH — last 24 h (1 min means)', 'EC / pH — 近 24 小时（分钟均值）')} right={<Src source={rd.length ? rd[0].source : 'simulated'} />}>
          <LineChart x={rt} xFormat={(t) => t.slice(11, 16)} digits={2} height={200} series={[
            { name: L('Supply EC', '供液 EC'), color: 'var(--s1)', values: series('supply_ec') }, { name: L('Drain EC', '回液 EC'), color: 'var(--s3)', values: series('drain_ec') },
            { name: L('Supply pH', '供液 pH'), color: 'var(--s2)', values: series('supply_ph') }, { name: L('Drain pH', '回液 pH'), color: 'var(--s4)', values: series('drain_ph') }]} />
        </Panel>
        <Panel title={lp ? L('Model-predictive setpoint of this run', '本次灌溉的模型预测设定') : L('Model-predictive setpoint (next run)', '模型预测设定（下一次灌溉）')} right={<Pill status="warning" label={L('model output · synthetic training', '模型输出 · 合成训练')} />}>
          {curve.length ? <>
            <LineChart x={curve.map((c) => String(c[0]))} unit="mS/cm" digits={2} height={180} series={[
              { name: L('Predicted drain EC', '预测回液 EC'), color: 'var(--s3)', values: curve.map((c) => c[1]) },
              { name: L('Drain EC goal', '回液 EC 目标'), color: 'var(--critical)', dash: true, values: curve.map(() => mp.goal_drain_ec) }]} />
            {pv && <p className="dim" style={{ fontSize: 12.5, margin: '4px 0' }}>{L('No run in progress - preview for the next run', '当前无灌溉 - 下一次灌溉预览')}: {pv.recipe_code} · {pv.zone_code} · {String(pv.start_time).slice(0, 5)} → <b>EC {num(mp.sp_ec, 2)}</b> ({L('predicted drain EC', '预测回液 EC')} {num(mp.pred_drain_ec, 2)}, {L('goal', '目标')} {num(mp.goal_drain_ec, 2)})</p>}
            <p className="dim" style={{ fontSize: 12, marginBottom: 0 }}>{L('x axis: candidate supply EC within the recipe limits; the setpoint is the candidate whose predicted drain EC is closest to target EC + allowed drain margin.', '横轴：配方范围内的候选供液 EC；设定值为预测回液 EC 最接近“目标 EC + 允许回液差”的候选值。')}</p>
          </> : <p className="dim">{mp && mp.why ? mp.why : L('Shown while a run is dosed with the model-predictive setpoint, or for the next run of a plan linked to a recipe.', '在以模型预测设定加药的灌溉中显示，或显示已关联配方计划的下一次灌溉。')}</p>}
        </Panel>
      </div>
      <Panel title={L('Fertigation runs', '施肥灌溉记录')} style={{ marginTop: 16 }}>
        <Table rows={x.runs} rowKey={(r: any) => r.run_id} columns={[
          { key: 'started_at', label: L('Start', '开始'), render: (r: any) => dt(r.started_at) }, { key: 'zone_code', label: L('Zone', '区域') }, { key: 'recipe_code', label: L('Recipe', '配方') },
          { key: 'mode', label: L('Mode', '方式'), render: (r: any) => r.mode === 'mpc' ? L('model', '模型') : 'PI' },
          { key: 'sp', label: L('SP EC / pH', '设定 EC / pH'), num: true, render: (r: any) => num(r.sp_ec, 2) + ' / ' + num(r.sp_ph, 2) },
          { key: 'avg', label: L('Mean EC / pH', '均值 EC / pH'), num: true, render: (r: any) => r.supply_ec_avg === null ? '—' : num(r.supply_ec_avg, 2) + ' / ' + num(r.supply_ph_avg, 2) },
          { key: 'drain', label: L('Drain EC pred. / end', '回液 EC 预测 / 实际'), num: true, render: (r: any) => (r.pred_drain_ec === null ? '—' : num(r.pred_drain_ec, 2)) + ' / ' + (r.drain_ec_end === null ? '—' : num(r.drain_ec_end, 2)) },
          { key: 'stock', label: L('A / B / acid (L)', 'A / B / 酸 (L)'), num: true, render: (r: any) => num(r.stock_a_l, 2) + ' / ' + num(r.stock_b_l, 2) + ' / ' + num(r.acid_l, 3) },
          { key: 'cost', label: L('Cost', '成本'), num: true, render: (r: any) => r.cost === null ? '—' : num(r.cost, 2) },
          { key: 'status', label: L('Status', '状态'), render: (r: any) => <span title={r.safe_stop || r.abort_reason || ''}><Pill status={r.safe_stop ? 'critical' : r.status} label={r.safe_stop ? L('safe stop', '安全停止') : undefined} /></span> },
          { key: 'booked', label: L('Booked', '已记账'), render: (r: any) => r.booked ? '✓' : '' }, { key: 'source', label: '', render: (r: any) => <Src source={r.source} /> }
        ]} empty={L('No fertigation runs yet', '暂无施肥灌溉记录')} />
      </Panel>
    </>;
  }}</Async>;
}

/* ---------------- Recipes ---------------- */
function Recipes() {
  const { L, lang, can } = useApp();
  const q = useApi<any>('/fertigation/recipes?status=all');
  const meta = useApi<any>('/fertigation/meta');
  const [edit, setEdit] = useState<any>(null); const [del, setDel] = useState<any>(null);
  const w = can('irrigation:write');
  return <>
    <Panel title={L('Fertilizer recipes', '施肥配方')} right={w && <Btn size="sm" icon={<Plus size={14} />} onClick={() => setEdit({ target_ec: 2.5, target_ph: 5.8, ec_tol: 0.3, ph_tol: 0.3, drain_ec_margin: 0.5, ab_ratio: 1, conc_factor: 100, acid_meq_per_ml: 1.5, status: 'active', items: [] })}>{L('New Recipe', '新增配方')}</Btn>}>
      <Async q={q}>{(x) => <Table rows={x.rows} columns={[
        { key: 'code', label: L('Code', '编码'), render: (r: any) => <b>{r.code}</b> },
        { key: 'name', label: L('Name', '名称'), render: (r: any) => <span>{lang === 'zh' ? r.name_zh || r.name : r.name}{r.demo ? <span className="dim"> · DEMO</span> : null}</span> },
        { key: 'crop', label: L('Crop / stage', '作物 / 阶段'), render: (r: any) => (r.crop_name ? (lang === 'zh' ? r.crop_name_zh || r.crop_name : r.crop_name) : L('any', '任意')) + (r.stage ? ' · ' + r.stage : '') },
        { key: 'ec', label: L('EC target ± tol', 'EC 目标 ± 容差'), num: true, render: (r: any) => num(r.target_ec, 2) + ' ± ' + num(r.ec_tol, 2) },
        { key: 'ph', label: L('pH target ± tol', 'pH 目标 ± 容差'), num: true, render: (r: any) => num(r.target_ph, 2) + ' ± ' + num(r.ph_tol, 2) },
        { key: 'lim', label: L('Supply EC limits', '供液 EC 范围'), num: true, render: (r: any) => (r.ec_min === null ? '—' : num(r.ec_min, 1)) + '–' + (r.ec_max === null ? '—' : num(r.ec_max, 1)) },
        { key: 'ab', label: 'A:B · CF', num: true, render: (r: any) => num(r.ab_ratio, 2) + ' · ' + r.conc_factor + '×' },
        { key: 'nom', label: L('EC at 1:CF', '1:CF 时 EC'), num: true, render: (r: any) => <span title={L('Estimated: raw water EC + 1.45 mS/cm per g/L of salts', '估算：原水 EC + 每 g/L 盐 1.45 mS/cm')}>{num(r.summary.nominal_ec, 2)}</span> },
        { key: 'cost', label: L('Cost / m³', '成本 / m³'), num: true, render: (r: any) => <span title={L('At the dilution that reaches the target EC; acid estimated from the raw-water alkalinity', '按达到目标 EC 的稀释倍数；酸用量按原水碱度估算')}>{num(r.summary.cost_per_m3, 2)}</span> },
        { key: 'items', label: L('Items', '组分'), num: true, render: (r: any) => r.items.length },
        { key: 'plans', label: L('Plans / runs', '计划 / 记录'), num: true, render: (r: any) => r.plans + ' / ' + r.runs },
        { key: 'status', label: L('Status', '状态'), render: (r: any) => <Pill status={r.status} /> },
        { key: 'a', label: '', render: (r: any) => w && <span className="actions"><button className="act" title={L('Edit', '编辑')} onClick={() => setEdit(r)}><Pencil size={15} /></button><button className="act del" title={L('Delete', '删除')} onClick={() => setDel(r)}><Trash2 size={15} /></button></span> }
      ]} empty={L('No recipes yet', '暂无配方')} />}</Async>
      <p className="dim" style={{ fontSize: 12, marginBottom: 0 }}>{L('Recipe items are grams per litre of stock solution (mL per litre for liquids). Link a recipe to an irrigation plan on the Irrigation page; runs of that plan are then dosed to the recipe and their fertilizer use is booked to inventory.', '配方组分为每升母液的克数（液体为毫升）。在“灌溉管理”页面把配方关联到灌溉计划；该计划的灌溉将按配方加药，并把肥料消耗记入库存。')}</p>
    </Panel>
    {edit && meta.data && <RecipeEditor initial={edit} meta={meta.data} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); q.reload(); }} />}
    {del && <Confirm danger title={L('Delete recipe', '删除配方')} message={L('Delete recipe ', '删除配方 ') + del.code + '?'} onConfirm={async () => { await api('/fertigation/recipes/' + del.id, { method: 'DELETE' }); q.reload(); }} onClose={() => setDel(null)} />}
  </>;
}

const NUM_FIELDS: [string, string, string, number][] = [
  ['target_ec', 'Target EC (mS/cm)', '目标 EC (mS/cm)', 0.1], ['ec_tol', 'EC tolerance', 'EC 容差', 0.05], ['target_ph', 'Target pH', '目标 pH', 0.1], ['ph_tol', 'pH tolerance', 'pH 容差', 0.05],
  ['ec_min', 'Supply EC min', '供液 EC 下限', 0.1], ['ec_max', 'Supply EC max', '供液 EC 上限', 0.1], ['drain_ec_margin', 'Allowed drain EC above target', '允许回液 EC 高于目标', 0.1],
  ['ab_ratio', 'A:B dosing ratio (volume)', 'A:B 加药比（体积）', 0.1], ['conc_factor', 'Stock concentration factor (×)', '母液浓缩倍数 (×)', 1], ['acid_meq_per_ml', 'Acid stock strength (meq/mL)', '酸液强度 (meq/mL)', 0.1]
];

function RecipeEditor({ initial, meta, onClose, onSaved }: { initial: any; meta: any; onClose: () => void; onSaved: () => void }) {
  const { L, lang, toast } = useApp();
  const [r, setR] = useState<any>(() => Object.assign({}, initial, { items: (initial.items || []).map((i: any) => ({ tank: i.tank, material_id: i.material_id, amount_per_l: i.amount_per_l })) }));
  const [busy, setBusy] = useState(false);
  const set = (k: string, val: any) => setR(Object.assign({}, r, { [k]: val }));
  const setItem = (i: number, k: string, val: any) => { const items = r.items.slice(); items[i] = Object.assign({}, items[i], { [k]: val }); set('items', items); };
  const mat = (id: any) => meta.materials.filter((m: any) => String(m.id) === String(id))[0];
  const stages = meta.stages.filter((s: any) => String(s.crop_id) === String(r.crop_id));
  const save = async () => {
    setBusy(true);
    try {
      const body: any = {}; ['code', 'name', 'name_zh', 'crop_id', 'stage', 'acid_type', 'status', 'notes'].concat(NUM_FIELDS.map((f) => f[0])).forEach((k) => { body[k] = r[k] === '' || r[k] === undefined ? null : r[k]; });
      body.items = r.items.filter((i: any) => i.material_id && i.amount_per_l);
      if (r.id) await api('/fertigation/recipes/' + r.id, { method: 'PUT', body }); else await api('/fertigation/recipes', { method: 'POST', body });
      toast(L('Recipe saved', '配方已保存'), 'success'); onSaved();
    } catch (e) { toast((e as Error).message, 'error'); } finally { setBusy(false); }
  };
  const inp = (k: string, type = 'text', step?: number) => <input className="input" type={type} step={step} value={r[k] === null || r[k] === undefined ? '' : r[k]} onChange={(e) => set(k, e.target.value)} />;
  return <Modal wide title={(r.id ? L('Edit recipe', '编辑配方') : L('New recipe', '新增配方')) + (r.code ? ' · ' + r.code : '')} onClose={onClose} footer={<><Btn onClick={onClose}>{L('Cancel', '取消')}</Btn><Btn kind="primary" busy={busy} onClick={save}>{L('Save', '保存')}</Btn></>}>
    <div className="form-grid">
      <div className="field"><label>{L('Code', '编码')} *</label>{inp('code')}</div>
      <div className="field"><label>{L('Name', '名称')} *</label>{inp('name')}</div>
      <div className="field"><label>{L('Name (Chinese)', '中文名称')}</label>{inp('name_zh')}</div>
      <div className="field"><label>{L('Crop (optional)', '作物（可选）')}</label><Select value={r.crop_id || ''} onChange={(x) => setR(Object.assign({}, r, { crop_id: x || null, stage: null }))} options={[{ value: '', label: L('any crop', '任意作物') }].concat(meta.crops.map((c: any) => ({ value: c.id, label: c.code + ' · ' + (lang === 'zh' ? c.name_zh || c.name_en : c.name_en) })))} /></div>
      <div className="field"><label>{L('Growth stage (optional)', '生育阶段（可选）')}</label><Select value={r.stage || ''} onChange={(x) => set('stage', x || null)} options={[{ value: '', label: L('all stages', '全部阶段') }].concat(stages.map((s: any) => ({ value: s.name, label: lang === 'zh' ? s.name_zh || s.name : s.name })))} /></div>
      <div className="field"><label>{L('Status', '状态')}</label><Select value={r.status || 'active'} onChange={(x) => set('status', x)} options={[{ value: 'active', label: L('Active', '启用') }, { value: 'inactive', label: L('Inactive', '停用') }]} /></div>
      {NUM_FIELDS.map((f) => <div className="field" key={f[0]}><label>{lang === 'zh' ? f[2] : f[1]}{f[0] === 'target_ec' || f[0] === 'target_ph' ? ' *' : ''}</label>{inp(f[0], 'number', f[3])}</div>)}
      <div className="field"><label>{L('Acid', '酸')}</label>{inp('acid_type')}</div>
      <div className="field full"><label>{L('Notes', '备注')}</label>{inp('notes')}</div>
    </div>
    <h3 style={{ fontSize: 14.5, margin: '14px 0 6px' }}>{L('Stock solution items', '母液组分')}</h3>
    <Table rows={r.items.map((it: any, i: number) => Object.assign({ i }, it))} rowKey={(it: any) => it.i} columns={[
      { key: 'tank', label: L('Tank', '罐'), render: (it: any) => <Select value={it.tank} onChange={(x) => setItem(it.i, 'tank', x)} options={Object.keys(TANK_LABEL).map((k) => ({ value: k, label: lang === 'zh' ? TANK_LABEL[k][1] : TANK_LABEL[k][0] }))} /> },
      { key: 'material_id', label: L('Material (inventory)', '物料（库存）'), render: (it: any) => <Select value={it.material_id || ''} onChange={(x) => setItem(it.i, 'material_id', x ? Number(x) : null)} style={{ minWidth: 220 }} options={[{ value: '', label: '—' }].concat(meta.materials.map((m: any) => ({ value: m.id, label: m.code + ' · ' + (lang === 'zh' ? m.name_zh || m.name : m.name) + ' (' + m.unit + ')' })))} /> },
      { key: 'amount_per_l', label: L('per L of stock', '每升母液'), render: (it: any) => { const m = mat(it.material_id); const liquid = m && /^(l|ml)$/i.test(m.unit); return <span><input className="input" type="number" step="0.1" style={{ width: 100 }} value={it.amount_per_l === null || it.amount_per_l === undefined ? '' : it.amount_per_l} onChange={(e) => setItem(it.i, 'amount_per_l', e.target.value)} /> {liquid ? 'mL' : 'g'}</span>; } },
      { key: 'stock', label: L('In stock', '库存'), num: true, render: (it: any) => { const m = mat(it.material_id); return m ? num(m.current_stock, 1) + ' ' + m.unit : '—'; } },
      { key: 'x', label: '', render: (it: any) => <button className="act del" title={L('Remove', '移除')} onClick={() => set('items', r.items.filter((_: any, j: number) => j !== it.i))}><Trash2 size={15} /></button> }
    ]} empty={L('No items', '无组分')} />
    <Btn size="sm" icon={<Plus size={14} />} onClick={() => set('items', r.items.concat([{ tank: 'A', material_id: null, amount_per_l: '' }]))}>{L('Add item', '添加组分')}</Btn>
  </Modal>;
}

/* ---------------- Root-zone model ---------------- */
const FEAT_LABEL: Record<string, [string, string]> = {
  supply_ec: ['Supply EC (mS/cm)', '供液 EC (mS/cm)'], supply_ph: ['Supply pH', '供液 pH'], vol_l_m2: ['Volume (L/m²)', '灌溉量 (L/m²)'], prev_ec: ['Drain EC before', '灌前回液 EC'],
  prev_ph: ['Drain pH before', '灌前回液 pH'], rad_mol: ['Light since last run (mol/m²)', '上次灌溉后光照 (mol/m²)'], moisture: ['Substrate moisture (%)', '基质湿度 (%)'], temp: ['Air temperature (°C)', '气温 (°C)']
};
function ModelPanel() {
  const { L, can, toast } = useApp();
  const q = useApi<any>('/fertigation/model');
  const [f, setF] = useState<any>({ supply_ec: 2.5, supply_ph: 5.8, vol_l_m2: 1.5, prev_ec: 3, prev_ph: 6.2, rad_mol: 8, moisture: 35, temp: 22 });
  const [res, setRes] = useState<any>(null); const [busy, setBusy] = useState(false);
  const predict = async () => { try { setRes(await api('/fertigation/model/predict', { method: 'POST', body: f })); } catch (e) { toast((e as Error).message, 'error'); } };
  const retrain = async () => { setBusy(true); try { const r = await api<any>('/fertigation/model/retrain', { method: 'POST', body: {} }); toast(L('Model v', '模型 v') + r.version + ': ' + r.status, 'success'); q.reload(); } catch (e) { toast((e as Error).message, 'error'); } finally { setBusy(false); } };
  return <Async q={q}>{(x) => {
    const a = x.active; const row = a ? a.row : null; const m = row ? row.metrics : null;
    return <div className="grid" style={{ gridTemplateColumns: 'minmax(0,1.3fr) minmax(0,1fr)', alignItems: 'start' }}>
      <Panel title={<span><Brain size={16} style={{ verticalAlign: -3 }} /> {L('Root-zone response model', '根区响应模型')}</span>} right={<>{row && row.demo_data ? <Pill status="warning" label={L('synthetic training data', '合成训练数据')} /> : null}{can('irrigation:write') && <Btn size="sm" busy={busy} onClick={retrain}>{L('Retrain', '重新训练')}</Btn>}</>}>
        {!row ? <p className="dim">{L('No fertigation model registered.', '尚未注册施肥模型。')}</p> : <>
          <div className="list-row"><span style={{ flex: 1 }}>{L('Version / algorithm', '版本 / 算法')}</span><b>v{row.version} · {row.algorithm}</b></div>
          <div className="list-row"><span style={{ flex: 1 }}>{L('Runtime', '运行时')}</span><span>{a.loaded ? 'onnxruntime-node ✓' : <span className="down">{a.error}</span>}</span></div>
          <div className="list-row"><span style={{ flex: 1 }}>{L('Architecture', '结构')}</span><span className="dim" style={{ whiteSpace: 'normal' }}>{row.model.architecture || '—'}</span></div>
          <div className="list-row"><span style={{ flex: 1 }}>{L('Trained on', '训练数据')}</span><span className="dim" style={{ whiteSpace: 'normal', maxWidth: 380 }}>{row.model.trained_on || row.reason}</span></div>
          <div className="list-row"><span style={{ flex: 1 }}>{L('Cases train / validation', '训练 / 验证样本')}</span><span>{num(row.n_train)} / {num(row.n_test)}</span></div>
          <div className="list-row"><span style={{ flex: 1 }}>{L('Trained', '训练时间')}</span><span>{dt(row.trained_at)}</span></div>
          {m && m.val && <Table rows={['drain_ec', 'drain_ph'].map((k) => ({ id: k, k, v: m.val[k], b: m.persistence_baseline_val ? m.persistence_baseline_val[k] : null }))} columns={[
            { key: 'k', label: L('Output (held-out 20 %)', '输出（留出 20% 验证）'), render: (r: any) => r.k === 'drain_ec' ? L('Drain EC', '回液 EC') : L('Drain pH', '回液 pH') },
            { key: 'mae', label: 'MAE', num: true, render: (r: any) => num(r.v.mae, 3) }, { key: 'rmse', label: 'RMSE', num: true, render: (r: any) => num(r.v.rmse, 3) },
            { key: 'r2', label: 'R²', num: true, render: (r: any) => num(r.v.r2, 3) },
            { key: 'b', label: L('Baseline MAE (no change)', '基线 MAE（不变）'), num: true, render: (r: any) => r.b ? num(r.b.mae, 3) : '—' }]} />}
          {m && <p className="dim" style={{ fontSize: 12 }}>{L('ONNX Runtime vs numpy max difference', 'ONNX Runtime 与 numpy 最大差')}: {m.ort_vs_numpy_max_abs_diff !== undefined ? Number(m.ort_vs_numpy_max_abs_diff).toExponential(1) : '—'} · {num(m.bytes)} B · opset {m.opset}</p>}
          <p className="dim" style={{ fontSize: 12, marginBottom: 0 }}>{L('The metrics measure how well the network reproduces the documented root-zone simulation (analytics/fertigation.py), not real crops. Retraining adds the logged runs (labelled by source).', '指标衡量网络对文档化根区仿真（analytics/fertigation.py）的复现程度，并非真实作物。重新训练会加入已记录的灌溉（按来源标注）。')}</p>
        </>}
        {x.versions.length > 1 && <Table rows={x.versions} columns={[{ key: 'version', label: 'v' }, { key: 'status', label: L('Status', '状态'), render: (r: any) => <Pill status={r.status} /> }, { key: 'reason', label: L('Reason', '说明') }, { key: 'trained_at', label: L('Trained', '训练'), render: (r: any) => dt(r.trained_at) }]} />}
      </Panel>
      <Panel title={L('What-if prediction', '假设预测')} right={<Pill status="warning" label={L('model output', '模型输出')} />}>
        <div className="form-grid">
          {x.features.map((k: string) => <div className="field" key={k}><label>{FEAT_LABEL[k] ? L(FEAT_LABEL[k][0], FEAT_LABEL[k][1]) : k}</label><input className="input" type="number" step="0.1" value={f[k]} onChange={(e) => setF(Object.assign({}, f, { [k]: e.target.value }))} /></div>)}
        </div>
        <Btn kind="primary" onClick={predict}>{L('Predict drain EC / pH', '预测回液 EC / pH')}</Btn>
        {res && <div className="mt"><div className="list-row"><span style={{ flex: 1 }}>{L('Drain EC after the run', '灌后回液 EC')}</span><b>{num(res.drain_ec, 2)} mS/cm</b></div>
          <div className="list-row"><span style={{ flex: 1 }}>{L('Drain pH after the run', '灌后回液 pH')}</span><b>{num(res.drain_ph, 2)}</b></div>
          {res.outside_training_range.length > 0 && <p className="err-text">{L('Outside the training range: ', '超出训练范围：')}{res.outside_training_range.join(', ')}</p>}
          <Bar value={Math.min(100, res.drain_ec / 8 * 100)} color="var(--s3)" /></div>}
      </Panel>
    </div>;
  }}</Async>;
}
