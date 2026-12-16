import React, { useEffect, useState } from 'react';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/router';
import { BrainCircuit, Sprout, Bug, CloudSun, ClipboardList, RefreshCw, Plus, CheckCircle2, Sparkles, FlaskConical } from 'lucide-react';
import { useApp } from '../lib/app';
import { api, useApi } from '../lib/api';
import { num, dt, d as dfmt, today } from '../lib/format';
import { Panel, Kpi, Async, Pill, Btn, Table, Tabs, Modal, Toggle, Select, DemoBanner } from '../components/ui';
import { LineChart, Scatter } from '../components/charts';
import { riskColor } from '../components/ai/colors';
import { GrowthRow, stateAt } from '../components/ai/growthModel';
import { ClimateForecastTab } from '../components/ai/climateForecast';
import { CostForecastTab } from '../components/ai/costForecast';

const Growth3D = dynamic(() => import('../components/ai/Growth3D'), { ssr: false, loading: () => null });

const LEVEL: Record<string, [string, string]> = { low: ['Low', '低'], moderate: ['Moderate', '中'], high: ['High', '高'], very_high: ['Very high', '很高'] };
const SEV: [string, string][] = [['None', '未发现'], ['Trace', '零星'], ['Light', '轻'], ['Moderate', '中'], ['Severe', '重']];
const SEV_COLOR = ['var(--text-2)', '#16a34a', '#e0a100', '#f26b1d', '#dc3c3d'];
const ALG: Record<string, string> = { gbt: 'Gradient-boosted trees', ridge: 'Ridge regression', baseline: 'Crop average', logistic: 'Logistic regression', 'onnx-mlp': 'ONNX MLP', 'onnx-cnn': 'ONNX CNN' };

function RiskCell({ r, on, onClick }: { r: number; on?: boolean; onClick?: () => void }) {
  return <button className={'risk-cell' + (on ? ' on' : '')} style={{ background: riskColor(r) }} onClick={onClick}>{r}</button>;
}
function Effect({ v, unit }: { v: number; unit?: string }) { return <span className={v > 0 ? 'up' : 'down'} style={{ fontWeight: 700 }}>{v > 0 ? '+' : ''}{num(v, Math.abs(v) < 1 ? 2 : 1)}{unit || ''}</span>; }

/* ---------------- Yield ---------------- */
function YieldTab() {
  const { L, lang, can, toast } = useApp();
  const q = useApi<any>('/ai/yield', { refreshMs: 300000 });
  const [busy, setBusy] = useState(false);
  const retrain = async () => {
    setBusy(true);
    try { const r = await api<any>('/ai/yield/train', { method: 'POST', body: {} }); toast(L('Yield model v', '产量模型 v') + r.version + ' (' + (ALG[r.algorithm] || r.algorithm) + '): ' + (r.status === 'active' ? L('activated', '已启用') : L('not better than the active model - kept as candidate', '未优于现用模型，保留为候选')), r.status === 'active' ? 'success' : 'info'); q.reload(); }
    catch (e) { toast((e as Error).message, 'error'); } finally { setBusy(false); }
  };
  return <Async q={q}>{(x) => {
    const m = x.model; const mt = m && m.metrics;
    return <>
      <Panel title={L('Yield Forecast — Growing Batches', '产量预测 — 在培批次')} right={can('ai:write') && <Btn size="sm" icon={<RefreshCw size={14} />} busy={busy} onClick={retrain}>{L('Retrain (re-study)', '重新训练')}</Btn>}>
        {!m ? <div className="empty">{L('No active yield model yet. It is trained automatically once 20 harvests with yield and area are recorded.', '尚无启用的产量模型。记录满 20 个含产量和面积的采收批次后将自动训练。')}</div> :
          <Table rows={x.rows} rowKey={(r: any) => r.batch_id} columns={[
            { key: 'batch_no', label: L('Batch', '批次'), render: (r: any) => <b>{r.batch_no}</b> },
            { key: 'crop', label: L('Crop', '作物'), render: (r: any) => (lang === 'zh' ? r.crop_name_zh : r.crop_name) + (r.variety_name ? ' · ' + r.variety_name : '') },
            { key: 'gh', label: L('Location', '位置'), render: (r: any) => r.greenhouse_code + (r.zone_code ? ' / ' + r.zone_code : '') },
            { key: 'harvest_date', label: L('Planned harvest', '计划采收'), render: (r: any) => dfmt(r.harvest_date) },
            { key: 'kg', label: L('Predicted kg/m²', '预测 kg/m²'), num: true, render: (r: any) => <span><b>{num(r.kg_per_m2, 2)}</b> <span className="dim">({num(r.low, 2)}–{num(r.high, 2)})</span></span> },
            { key: 'total', label: L('Predicted total', '预测总产'), num: true, render: (r: any) => r.total_kg === null ? '—' : <span><b>{num(r.total_kg)}</b> kg <span className="dim">({num(r.total_low)}–{num(r.total_high)})</span></span> },
            { key: 'drivers', label: L('Main drivers', '主要影响因素'), render: (r: any) => <span className="chips">{r.drivers.slice(0, 3).map((dv: any) => <span key={dv.feature} className="chip">{lang === 'zh' ? dv.label[1] : dv.label[0]} <Effect v={dv.effect} /></span>)}</span> },
            { key: 'cov', label: L('Climate data', '环境数据'), num: true, render: (r: any) => num(100 * r.climate_coverage, 0) + '%' }
          ]} empty={L('No batch is growing', '暂无在培批次')} />}
        {m && <p className="dim" style={{ fontSize: 12, margin: '8px 0 0' }}>{L('Range = 10th-90th percentile of the errors on recent harvests. Drivers: change of the prediction when the factor is set to its usual value (kg/m²).', '区间 = 最近采收批次误差的第10-90百分位。影响因素：将该因素设为常见值时预测的变化（kg/m²）。')}</p>}
      </Panel>
      {m && <div className="grid mt" style={{ gridTemplateColumns: 'minmax(0,1fr) minmax(0,1fr) minmax(0,1fr)' }}>
        <Panel title={L('Model', '模型') + ' v' + m.version}>
          <dl className="kv">
            <dt>{L('Algorithm', '算法')}</dt><dd>{ALG[m.algorithm] || m.algorithm}</dd>
            <dt>{L('Trained', '训练时间')}</dt><dd>{dt(m.trained_at)} · {m.trigger_type}</dd>
            <dt>{L('Data', '数据')}</dt><dd>{m.n_train} + {m.n_test} {L('harvests', '批次')} ({dfmt(m.data_from)} – {dfmt(m.data_to)})</dd>
            <dt>{L('Test error (MAE)', '测试误差 (MAE)')}</dt><dd>{num(mt.test.mae, 3)} kg/m² · {num(mt.test.mape, 1)}%</dd>
            <dt>R²</dt><dd>{num(mt.test.r2, 3)}</dd>
            <dt>{L('Crop-average baseline', '作物均值基线')}</dt><dd>{num(mt.baseline_mae, 3)} kg/m²</dd>
            <dt>{L('Live accuracy', '上线后精度')}</dt><dd>{x.live && x.live.n ? num(x.live.mae, 3) + ' kg/m² (' + x.live.n + ' ' + L('harvests', '批次') + ')' : L('waiting for harvests', '等待采收')}</dd>
          </dl>
          {!!m.demo_data && <p className="warn-note">{L('Trained on the DEMO dataset: these figures show the learning pipeline works, they are not agronomic evidence.', '基于演示数据训练：这些指标说明学习流程可用，并非农艺依据。')}</p>}
          <div className="dim" style={{ fontSize: 12.5, margin: '10px 0 4px', fontWeight: 600 }}>{L('Candidates on the latest harvests', '候选模型（最近采收批次）')}</div>
          {mt.candidates.map((c: any) => <div className="list-row" key={c.algorithm} style={{ fontSize: 13 }}><span style={{ flex: 1 }}>{ALG[c.algorithm] || c.algorithm}{c.algorithm === m.algorithm ? <CheckCircle2 size={13} color="var(--good)" style={{ marginLeft: 6, verticalAlign: -2 }} /> : null}</span><span>MAE {num(c.mae, 3)}</span><span className="dim" style={{ width: 70, textAlign: 'right' }}>R² {num(c.r2, 2)}</span></div>)}
        </Panel>
        <Panel title={L('Predicted vs actual (held-out harvests)', '预测 vs 实际（留出批次）')}>
          <Scatter points={mt.holdout.map((h: any) => ({ x: h.actual, y: h.predicted, label: h.batch_no + ' ' + h.crop }))} xLabel={L('Actual kg/m²', '实际 kg/m²')} yLabel={L('Predicted kg/m²', '预测 kg/m²')} height={250} />
        </Panel>
        <Panel title={L('What the model learned (importance)', '模型学到的因素（重要度）')}>
          {mt.importance.map((it: any) => <div key={it.feature} className="imp-row"><span>{lang === 'zh' ? it.label[1] : it.label[0]}</span><div className="imp-bar"><i style={{ width: Math.max(2, 100 * it.weight / mt.importance[0].weight) + '%' }} /></div><b>{num(100 * it.weight, 0)}%</b></div>)}
        </Panel>
      </div>}
    </>;
  }}</Async>;
}

/* ---------------- Pest & disease ---------------- */
/** Humidity correction suggested by a humidity-driven disease risk; applied by a person unless the AI is authorized (ai.risk_auto_adjust). */
function HumSuggestion({ s, auto, onDone }: { s: any; auto: boolean; onDone: () => void }) {
  const { L, can, toast } = useApp() as any;
  const [busy, setBusy] = useState(false);
  if (!s) return null;
  return <div className="list-row" style={{ marginTop: 10, gap: 8, alignItems: 'center' }}>
    <span style={{ flex: 1, fontSize: 13 }}>{L('Suggested: lower the humidity target by ', '建议：湿度目标下调 ')}{-s.delta} %RH {L('for 48 h', '48 小时')}
      {s.applied_until ? <span className="dim"> · {L('applied until ', '已应用至 ')}{String(s.applied_until).slice(0, 16)}</span> : auto ? <span className="dim"> · {L('applied automatically within the hour', '将在一小时内自动应用')}</span> : <span className="dim"> · {L('the AI may not change climate targets on its own (Settings → Costs & Budgets)', 'AI 未获授权自动修改环境目标（设置 → 成本与预算）')}</span>}</span>
    {!s.applied_until && can('control:operate') && <Btn size="sm" kind="accent" busy={busy} onClick={() => { setBusy(true); api('/ai/pest-actions/apply', { method: 'POST', body: { greenhouse_id: s.greenhouse_id, pest: s.pest } }).then(() => { toast(L('Humidity target lowered for 48 h', '湿度目标已下调 48 小时'), 'success'); onDone(); }).catch((e: any) => toast(e.message, 'error')).finally(() => setBusy(false)); }}>{L('Apply', '应用')}</Btn>}
  </div>;
}

function PestTab({ onScout }: { onScout: (gh: number) => void }) {
  const { L, lang, can } = useApp();
  const q = useApi<any>('/ai/pest-risk', { refreshMs: 600000 });
  const sq = useApi<any>('/ai/pest-actions/suggestions', { refreshMs: 600000 });
  const [sel, setSel] = useState<{ g: number; p: string } | null>(null);
  return <Async q={q}>{(x) => {
    const g0 = sel ? x.greenhouses.filter((g: any) => g.id === sel.g)[0] : x.greenhouses[0];
    const p0 = g0 ? (sel ? g0.pests.filter((p: any) => p.code === sel.p)[0] : g0.pests[0]) : null;
    return <div className="grid" style={{ gridTemplateColumns: 'minmax(0,1.5fr) minmax(0,1fr)', alignItems: 'start' }}>
      <Panel title={L('Risk today (0-100)', '今日风险（0-100）') + ' · ' + x.as_of}>
        <div className="table-wrap"><table className="tbl risk-tbl">
          <thead><tr><th>{L('Greenhouse', '温室')}</th>{x.catalog.map((c: any) => <th key={c.code} title={lang === 'zh' ? c.zh : c.en}>{lang === 'zh' ? c.zh : c.en.replace(/ \(.*\)/, '')}</th>)}</tr></thead>
          <tbody>{x.greenhouses.map((g: any) => <tr key={g.id}><td><b>{g.code}</b></td>{x.catalog.map((c: any) => { const p = g.pests.filter((y: any) => y.code === c.code)[0]; return <td key={c.code}><RiskCell r={p.risk} on={!!p0 && g0.id === g.id && p0.code === c.code} onClick={() => setSel({ g: g.id, p: c.code })} /></td>; })}</tr>)}</tbody>
        </table></div>
        <div className="irr-legend">{[['#16a34a', 'Low < 20', '低 < 20'], ['#e0a100', 'Moderate 20-39', '中 20-39'], ['#f26b1d', 'High 40-64', '高 40-64'], ['#dc3c3d', 'Very high ≥ 65', '很高 ≥ 65']].map((l) => <span key={l[0]}><i style={{ background: l[0] }} />{L(l[1], l[2])}</span>)}</div>
        <p className="dim" style={{ fontSize: 12, marginBottom: 0 }}>{L('Rule index = disease-weather hours and degree-days from the climate history (IPM thresholds). A learned model replaces it per pest once the scouting log has enough observations and the model predicts better on recent rounds.', '规则指数 = 由环境历史计算的病害适宜时数和积温（IPM 阈值）。当巡查记录足够且学习模型在最近巡查中表现更好时，该病虫害改用学习模型。')}</p>
      </Panel>
      {p0 && <Panel title={(lang === 'zh' ? p0.zh : p0.en) + ' · ' + g0.code} right={can('scouting:write') && <Btn size="sm" icon={<ClipboardList size={14} />} onClick={() => onScout(g0.id)}>{L('Record scouting', '记录巡查')}</Btn>}>
        <div className="row" style={{ gap: 14, alignItems: 'center', marginBottom: 10 }}>
          <div className="risk-big" style={{ background: riskColor(p0.risk) }}>{p0.risk}</div>
          <div><div style={{ fontWeight: 700, fontSize: 16 }}>{L(LEVEL[p0.level][0], LEVEL[p0.level][1])} {L('risk', '风险')}</div>
            <div className="dim" style={{ fontSize: 12.5 }}>{p0.source === 'learned' ? L('Learned model v', '学习模型 v') + p0.model_version + ' · ' + L('from the scouting log', '来自巡查记录') : L('Rule index (no learned model yet)', '规则指数（尚无学习模型）')} · {p0.climate_days} {L('days of climate', '天环境数据')}</div>
            <div className="dim" style={{ fontSize: 12.5 }}>{p0.host ? L('Host crop is growing', '有寄主作物在培') : L('No host crop growing', '无寄主作物')} · {L('last found', '最近发现')}: {p0.last_found ? L(SEV[p0.last_found][0], SEV[p0.last_found][1]) : L('not in last 3 weeks', '近3周未发现')}</div></div>
        </div>
        <div className="dim" style={{ fontSize: 12.5, fontWeight: 600, marginBottom: 4 }}>{L('Why', '原因')}</div>
        {p0.drivers.length ? p0.drivers.map((dv: any) => <div key={dv.feature} className="list-row" style={{ fontSize: 13 }}><span style={{ flex: 1 }}>{lang === 'zh' ? dv.label[1] : dv.label[0]}</span><span className="dim" style={{ width: 70, textAlign: 'right' }}>{num(dv.value, 1)}</span><span style={{ width: 70, textAlign: 'right' }}><Effect v={dv.effect} unit={p0.source === 'learned' ? ' pt' : ''} /></span></div>) : <div className="dim" style={{ fontSize: 13 }}>{L('No factor raises the risk', '无明显风险因素')}</div>}
        <div style={{ marginTop: 10 }}><LineChart x={p0.series.map((s: any) => s.day)} xFormat={(s) => s.slice(5)} series={[{ name: L('Risk', '风险'), color: riskColor(p0.risk), values: p0.series.map((s: any) => s.risk), area: true }]} yMin={0} yMax={100} height={150} /></div>
        <div className="advice"><Sparkles size={15} /> <span>{lang === 'zh' ? p0.advice[1] : p0.advice[0]}</span></div>
        <HumSuggestion s={sq.data ? (sq.data.suggestions || []).filter((y: any) => y.greenhouse_id === g0.id && y.pest === p0.code)[0] : null} auto={!!(sq.data && sq.data.auto_adjust)} onDone={() => sq.reload(true)} />
      </Panel>}
    </div>;
  }}</Async>;
}

/* ---------------- Growth ---------------- */
function GrowthTab() {
  const { L, lang } = useApp();
  const q = useApi<{ rows: GrowthRow[] }>('/ai/growth', { refreshMs: 600000 });
  const [sel, setSel] = useState<number | null>(null);
  return <Async q={q}>{(x) => {
    if (!x.rows.length) return <div className="empty">{L('No batch is growing', '暂无在培批次')}</div>;
    const g = x.rows.filter((r) => r.batch_id === sel)[0] || x.rows[0];
    const horizon = Math.max(g.days, g.days + Math.ceil(Math.max(0, g.target_gdd - g.gdd) / Math.max(0.1, g.rate_7d)) + 3);
    const days = Array.from({ length: horizon + 1 }, (_, k) => k);
    return <div className="grid" style={{ gridTemplateColumns: '300px minmax(0,1fr)', alignItems: 'start' }}>
      <div className="grid" style={{ gap: 10 }}>{x.rows.map((r) => <button key={r.batch_id} className={'growth-card' + (r.batch_id === g.batch_id ? ' on' : '')} onClick={() => setSel(r.batch_id)}>
        <div className="row"><b>{r.batch_no}</b><span className="spacer" /><span className="dim">{r.greenhouse_code}{r.zone_code ? '/' + r.zone_code : ''}</span></div>
        <div style={{ fontSize: 13 }}>{lang === 'zh' ? r.crop_name_zh : r.crop_name}{r.variety_name ? ' · ' + r.variety_name : ''} · {r.stage ? (lang === 'zh' && r.stage.name_zh ? r.stage.name_zh : r.stage.name) : '—'}</div>
        <div className="imp-bar" style={{ margin: '6px 0' }}><i style={{ width: Math.min(100, 100 * r.progress) + '%', background: 'var(--good)' }} /></div>
        <div className="dim" style={{ fontSize: 12 }}>{num(100 * r.progress, 0)}% · {L('ready', '就绪')} {r.predicted_ready || '—'}{r.delta_days ? <span className={r.delta_days > 0 ? 'down' : 'up'}> ({r.delta_days > 0 ? '+' : ''}{r.delta_days} d)</span> : null}</div>
      </button>)}</div>
      <div className="grid" style={{ gap: 16 }}>
        <Panel title={L('Crop Growth (3D)', '作物生长（三维）') + ' · ' + g.batch_no}><Growth3D g={g} height={380} /></Panel>
        <div className="grid" style={{ gridTemplateColumns: 'minmax(0,1.4fr) minmax(0,1fr)' }}>
          <Panel title={L('Thermal time (degree-days)', '积温（度日）')}>
            <LineChart x={days.map((k) => String(k))} xFormat={(s) => 'd' + s} unit="°C·d" height={200} series={[
              { name: L('Measured', '实测'), color: 'var(--s1)', values: days.map((k) => (k <= g.days ? stateAt(g, k).gdd : null)), area: true },
              { name: L('Forecast', '预测'), color: 'var(--s1)', dash: true, values: days.map((k) => (k >= g.days ? stateAt(g, k).gdd : null)) },
              { name: L('Needed to be ready', '就绪所需'), color: 'var(--good)', dash: true, values: days.map(() => g.target_gdd) }]} />
          </Panel>
          <Panel title={L('Growth model', '生长模型')}>
            <dl className="kv" style={{ fontSize: 13 }}>
              <dt>{L('Sown', '播种')}</dt><dd>{g.start_date} ({g.days} {L('days', '天')})</dd>
              <dt>{L('Degree-days', '积温')}</dt><dd>{num(g.gdd, 0)} / {num(g.target_gdd, 0)} °C·d (base {g.base_temp} °C)</dd>
              <dt>{L('Target from', '目标来源')}</dt><dd>{g.target_source === 'learned' ? L('learned from ', '学习自 ') + g.target_n + L(' harvested batches', ' 个已采收批次') : L('planned cycle', '计划周期')}</dd>
              <dt>{L('Rate (7 d)', '近7天速率')}</dt><dd>{num(g.rate_7d, 1)} °C·d/{L('day', '天')}</dd>
              <dt>{L('Predicted ready', '预计就绪')}</dt><dd>{g.predicted_ready || '—'}{g.delta_days ? <span className={g.delta_days > 0 ? 'down' : 'up'}> ({g.delta_days > 0 ? '+' : ''}{g.delta_days} {L('d vs plan', '天 对比计划')})</span> : null}</dd>
              <dt>{L('Planned harvest', '计划采收')}</dt><dd>{g.planned_harvest || '—'}</dd>
            </dl>
            <div className="stages">{g.stages.map((s) => <span key={s.seq} className={'stage' + (g.stage && g.stage.seq === s.seq ? ' on' : g.stage && s.seq < g.stage.seq ? ' done' : '')}>{lang === 'zh' && s.name_zh ? s.name_zh : s.name}</span>)}</div>
          </Panel>
        </div>
      </div>
    </div>;
  }}</Async>;
}

/* ---------------- Scouting ---------------- */
function ScoutForm({ gh, onClose, onSaved }: { gh: number | null; onClose: () => void; onSaved: () => void }) {
  const { L, lang, toast } = useApp();
  const ghs = useApi<any>('/greenhouses?pageSize=100'); const cat = useApi<any>('/scouting/catalog');
  const [g, setG] = useState<any>(gh || ''); const [zone, setZone] = useState<any>(''); const [day, setDay] = useState(today());
  const zones = useApi<any>(g ? '/zones?pageSize=100&greenhouse_id=' + g : null, { deps: [g] });
  const [obs, setObs] = useState<Record<string, any>>({}); const [busy, setBusy] = useState(false);
  useEffect(() => { if (!g && ghs.data && ghs.data.rows.length) setG(ghs.data.rows[0].id); }, [ghs.data]);
  const set = (code: string, k: string, v: any) => setObs((o) => Object.assign({}, o, { [code]: Object.assign({ severity: 0 }, o[code] || {}, { [k]: v }) }));
  const save = async () => {
    setBusy(true);
    try {
      const r = await api<any>('/scouting/rounds', { method: 'POST', body: { greenhouse_id: Number(g), zone_id: zone ? Number(zone) : null, observed_on: day, observations: cat.data.rows.map((c: any) => Object.assign({ pest_code: c.code, severity: 0 }, obs[c.code] || {})) } });
      toast(L('Scouting round ', '巡查 ') + r.round_no + L(' saved', ' 已保存'), 'success'); onSaved(); onClose();
    } catch (e) { toast((e as Error).message, 'error'); } finally { setBusy(false); }
  };
  return <Modal wide title={L('New Scouting Round', '新建巡查记录')} onClose={onClose} footer={<><Btn onClick={onClose}>{L('Cancel', '取消')}</Btn><Btn kind="primary" busy={busy} onClick={save} disabled={!g || !cat.data}>{L('Save round', '保存')}</Btn></>}>
    <div className="row wrap" style={{ gap: 12, marginBottom: 12 }}>
      <label className="field"><span>{L('Greenhouse', '温室')}</span><Select value={g} onChange={(v) => { setG(v); setZone(''); }} options={(ghs.data ? ghs.data.rows : []).map((x: any) => ({ value: x.id, label: x.code + ' · ' + x.name }))} /></label>
      <label className="field"><span>{L('Zone', '区域')}</span><Select value={zone} onChange={setZone} options={[{ value: '', label: L('Whole greenhouse', '整个温室') }].concat((zones.data ? zones.data.rows : []).map((x: any) => ({ value: x.id, label: x.code + ' · ' + x.name })))} /></label>
      <label className="field"><span>{L('Date', '日期')}</span><input className="input" type="date" value={day} max={today()} onChange={(e) => setDay(e.target.value)} /></label>
    </div>
    <p className="dim" style={{ fontSize: 12.5, marginTop: 0 }}>{L('Record every pest checked - "None" is also an observation the models learn from.', '记录每一种检查过的病虫害——"未发现"同样是模型学习的观测。')}</p>
    {cat.data && <div className="table-wrap"><table className="tbl"><thead><tr><th>{L('Pest / disease', '病虫害')}</th><th>{L('Severity', '严重度')}</th><th>{L('Incidence %', '发生率 %')}</th><th>{L('Trap count', '诱捕数')}</th><th>{L('Action taken', '已采取措施')}</th></tr></thead>
      <tbody>{cat.data.rows.map((c: any) => { const o = obs[c.code] || { severity: 0 }; return <tr key={c.code}>
        <td><b>{lang === 'zh' ? c.zh : c.en}</b> <span className="dim" style={{ fontSize: 12 }}>{c.kind === 'pest' ? L('insect', '虫害') : L('disease', '病害')}</span></td>
        <td><div className="sev-pick">{SEV.map((s, i) => <button key={i} type="button" className={o.severity === i ? 'on' : ''} style={o.severity === i ? { background: SEV_COLOR[i], borderColor: SEV_COLOR[i], color: i ? '#fff' : 'var(--panel)' } : undefined} onClick={() => set(c.code, 'severity', i)} title={L(s[0], s[1])}>{i}</button>)}</div></td>
        <td><input className="input" type="number" min={0} max={100} style={{ width: 80 }} value={o.incidence_pct === undefined ? '' : o.incidence_pct} onChange={(e) => set(c.code, 'incidence_pct', e.target.value === '' ? undefined : Number(e.target.value))} /></td>
        <td>{c.kind === 'pest' ? <input className="input" type="number" min={0} style={{ width: 80 }} value={o.trap_count === undefined ? '' : o.trap_count} onChange={(e) => set(c.code, 'trap_count', e.target.value === '' ? undefined : Number(e.target.value))} /> : <span className="dim">—</span>}</td>
        <td><input className="input" maxLength={255} value={o.action_taken || ''} onChange={(e) => set(c.code, 'action_taken', e.target.value)} placeholder={o.severity >= 2 ? (lang === 'zh' ? c.advice[1] : c.advice[0]).slice(0, 40) + '…' : ''} /></td>
      </tr>; })}</tbody></table></div>}
  </Modal>;
}
function ScoutingTab({ openFor, onOpened }: { openFor: number | null; onOpened: () => void }) {
  const { L, lang, can } = useApp();
  const [gh, setGh] = useState(''); const [form, setForm] = useState<{ gh: number | null } | null>(null);
  const q = useApi<any>('/scouting-records?pageSize=200' + (gh ? '&greenhouse_id=' + gh : ''), { deps: [gh] });
  const ghs = useApi<any>('/greenhouses?pageSize=100'); const cat = useApi<any>('/scouting/catalog');
  useEffect(() => { if (openFor !== null) { setForm({ gh: openFor }); onOpened(); } }, [openFor]);
  const name = (code: string) => { const c = cat.data ? cat.data.rows.filter((x: any) => x.code === code)[0] : null; return c ? (lang === 'zh' ? c.zh : c.en) : code; };
  return <Panel title={L('Scouting Log', '巡查记录')} right={<><Select value={gh} onChange={setGh} options={[{ value: '', label: L('All greenhouses', '全部温室') }].concat((ghs.data ? ghs.data.rows : []).map((x: any) => ({ value: String(x.id), label: x.code })))} />{can('scouting:write') && <Btn size="sm" kind="accent" icon={<Plus size={14} />} onClick={() => setForm({ gh: gh ? Number(gh) : null })}>{L('New round', '新建巡查')}</Btn>}</>}>
    <Async q={q}>{(x) => <Table rows={x.rows.filter((r: any) => r.severity > 0 || x.rows.length < 60)} columns={[
      { key: 'observed_on', label: L('Date', '日期'), render: (r: any) => dfmt(r.observed_on) }, { key: 'round_no', label: L('Round', '轮次') },
      { key: 'gh', label: L('Location', '位置'), render: (r: any) => r.greenhouse_code + (r.zone_code ? ' / ' + r.zone_code : '') },
      { key: 'pest', label: L('Pest / disease', '病虫害'), render: (r: any) => name(r.pest_code) },
      { key: 'severity', label: L('Severity', '严重度'), render: (r: any) => <span style={{ color: SEV_COLOR[r.severity], fontWeight: 700 }}>{r.severity} · {L(SEV[r.severity][0], SEV[r.severity][1])}</span> },
      { key: 'incidence_pct', label: L('Incidence', '发生率'), num: true, render: (r: any) => r.incidence_pct === null ? '—' : num(r.incidence_pct, 1) + '%' },
      { key: 'trap_count', label: L('Traps', '诱捕'), num: true, render: (r: any) => r.trap_count === null ? '—' : r.trap_count },
      { key: 'action_taken', label: L('Action', '措施'), render: (r: any) => <span className="dim" style={{ whiteSpace: 'normal' }}>{r.action_taken || ''}</span> },
      { key: 'scout_name', label: L('Scout', '巡查人') }
    ]} empty={L('No pest or disease found in these records', '这些记录中未发现病虫害')} />}</Async>
    <p className="dim" style={{ fontSize: 12, marginBottom: 0 }}>{L('Showing findings (severity ≥ 1); "none found" observations are stored too and used for learning.', '显示已发现记录（严重度 ≥ 1）；"未发现"观测同样保存并用于学习。')}</p>
    {form && <ScoutForm gh={form.gh} onClose={() => setForm(null)} onSaved={() => q.reload()} />}
  </Panel>;
}

/* ---------------- Models & self-learning ---------------- */
function ModelsTab({ ov }: { ov: any }) {
  const { L, lang, can, toast } = useApp();
  const q = useApi<any>('/ai/models'); const [busy, setBusy] = useState('');
  const s = ov.data ? ov.data.settings : null;
  const run = async (what: string, path: string, msg: (r: any) => string) => { setBusy(what); try { const r = await api<any>(path, { method: 'POST', body: {} }); toast(msg(r), 'success'); q.reload(); ov.reload(); } catch (e) { toast((e as Error).message, 'error'); } finally { setBusy(''); } };
  const saveSetting = async (k: string, v: string) => { try { await api('/settings', { method: 'PUT', body: { [k]: v } }); ov.reload(); toast(L('Saved', '已保存'), 'success'); } catch (e) { toast((e as Error).message, 'error'); } };
  const kindName = (k: string) => { if (k === 'yield') return L('Yield', '产量'); if (k === 'harvest') return L('Harvest yield & date', '采收产量与日期'); if (k === 'fertigation') return L('Root-zone EC/pH', '根区 EC/pH'); if (k === 'vision') return L('Crop vision', '作物视觉'); const p = ov.data ? ov.data.pests.filter((x: any) => 'pest:' + x.code === k)[0] : null; return p ? (lang === 'zh' ? p.zh : p.en) : k; };
  const metric = (m: any) => { const v = m.metrics && m.metrics.val; if (m.kind === 'harvest' && v) return 'MAE ' + num(v.kg_m2_mae, 3) + ' kg/m² · R² ' + num(v.kg_m2_r2, 2); if (m.kind === 'fertigation' && v && v.drain_ec) return 'EC MAE ' + num(v.drain_ec.mae, 3) + ' · R² ' + num(v.drain_ec.r2, 3); if (m.kind === 'vision' && m.metrics) return 'mIoU ' + num(m.metrics.miou, 3); const t = m.metrics && m.metrics.test; if (!t) return '—'; return m.kind === 'yield' ? 'MAE ' + num(t.mae, 3) + ' · R² ' + num(t.r2, 2) : 'AUC ' + (t.auc === null ? '—' : num(t.auc, 2)) + ' · Brier ' + num(t.brier, 3); };
  return <div className="grid" style={{ gridTemplateColumns: 'minmax(0,1fr) 320px', alignItems: 'start' }}>
    <Panel title={L('Model Registry (every version is kept)', '模型版本库（保留所有版本）')} right={can('ai:write') && <>
      <Btn size="sm" icon={<Sprout size={14} />} busy={busy === 'y'} onClick={() => run('y', '/ai/yield/train', (r) => L('Yield model v', '产量模型 v') + r.version + ': ' + r.status)}>{L('Retrain yield', '重训产量模型')}</Btn>
      <Btn size="sm" icon={<Bug size={14} />} busy={busy === 'p'} onClick={() => run('p', '/ai/pests/train', (r) => r.results.filter((x: any) => x.status === 'active').length + L(' pest models activated', ' 个病虫害模型已启用'))}>{L('Retrain pests', '重训病虫害模型')}</Btn></>}>
      <Async q={q}>{(x) => <Table rows={x.rows} columns={[
        { key: 'kind', label: L('Model', '模型'), render: (m: any) => <b>{kindName(m.kind)}</b> }, { key: 'version', label: L('Version', '版本'), render: (m: any) => 'v' + m.version },
        { key: 'algorithm', label: L('Algorithm', '算法'), render: (m: any) => ALG[m.algorithm] || m.algorithm },
        { key: 'status', label: L('Status', '状态'), render: (m: any) => <Pill status={m.status === 'active' ? 'active' : m.status === 'rejected' ? 'warning' : 'inactive'} label={m.status === 'active' ? L('Active', '启用') : m.status === 'rejected' ? L('Not better', '未胜出') : L('Retired', '已退役')} /> },
        { key: 'trigger', label: L('Trigger', '触发'), render: (m: any) => <span title={m.reason || ''}>{({ manual: L('Re-study (manual)', '手动重训'), auto: L('Self-learning', '自学习'), seed: L('Initial', '初始') } as any)[m.trigger_type] || m.trigger_type}</span> },
        { key: 'data', label: L('Train / test', '训练 / 测试'), num: true, render: (m: any) => m.n_train + ' / ' + m.n_test },
        { key: 'metric', label: L('Test result', '测试结果'), render: (m: any) => metric(m) },
        { key: 'trained_at', label: L('Trained', '训练时间'), render: (m: any) => <span title={dt(m.trained_at)}>{dfmt(m.trained_at)}{m.demo_data ? ' · DEMO' : ''}</span> },
        { key: 'a', label: '', render: (m: any) => can('ai:write') && m.status !== 'active' ? <button className="link-btn" onClick={() => run('a' + m.id, '/ai/models/' + m.id + '/activate', () => kindName(m.kind) + ' v' + m.version + L(' activated', ' 已启用'))}>{L('Activate', '启用')}</button> : null }
      ]} />}</Async>
    </Panel>
    <div className="grid" style={{ gap: 16 }}>
      <Panel title={L('Self-learning', '自学习')}>
        {s && <>
          <div className="list-row"><span style={{ flex: 1 }}>{L('Retrain automatically', '自动重新训练')}</span><Toggle on={s.auto_retrain} disabled={!can('settings:write')} onChange={(v) => saveSetting('ai.auto_retrain', v ? 'true' : 'false')} /></div>
          {[['ai.min_new_batches', s.min_new_batches, L('after new harvests', '新采收批次数')], ['ai.min_new_scouting', s.min_new_scouting, L('after new scouting records', '新巡查记录数')], ['ai.promote_margin', s.promote_margin, L('must be better by (fraction)', '需优于现用模型（比例）')], ['ai.drift_factor', s.drift_factor, L('drift: live error > x tested', '漂移：上线误差 > 测试 ×')]].map(([k, v, label]) =>
            <div className="list-row" key={k as string}><span style={{ flex: 1, fontSize: 13 }}>{label}</span><input className="input" type="number" step="any" min={0} style={{ width: 80 }} defaultValue={v as any} disabled={!can('settings:write')} onBlur={(e) => { if (String(e.target.value) !== String(v)) saveSetting(k as string, e.target.value); }} /></div>)}
          <p className="dim" style={{ fontSize: 12 }}>{L('Every hour the system rolls up the climate, checks for new harvests, new scouting and drift, and retrains. A new version goes live only if it beats the active one on the most recent data; otherwise it is kept as "not better". Activate any version to roll back.', '系统每小时汇总环境数据，检查新采收、新巡查和精度漂移并重新训练。新版本仅在最近数据上优于现用模型时上线，否则标记为“未胜出”。可启用任一版本以回滚。')}</p>
          {can('ai:write') && <Btn size="sm" icon={<RefreshCw size={14} />} busy={busy === 's'} onClick={() => run('s', '/ai/self-study', (r) => (r.done || []).join('; ') || L('Nothing new to learn', '暂无可学习的新数据'))}>{L('Run self-learning now', '立即运行自学习')}</Btn>}
        </>}
      </Panel>
      <Panel title={L('Recent learning events', '最近学习事件')}>
        {ov.data && ov.data.events.length ? ov.data.events.map((e: any, i: number) => <div key={i} className="list-row" style={{ fontSize: 12.5 }}><span style={{ flex: 1 }}>{lang === 'zh' && e.message_zh ? e.message_zh : e.message_en}</span><span className="dim">{dt(e.created_at).slice(5)}</span></div>) : <div className="empty">{L('No events yet', '暂无事件')}</div>}
      </Panel>
    </div>
  </div>;
}

export default function AiPage() {
  const { L } = useApp();
  const router = useRouter();
  const [tab, setTab] = useState('yield'); const [scoutFor, setScoutFor] = useState<number | null>(null);
  useEffect(() => { const t = router.query.tab; if (typeof t === 'string') setTab(t); }, [router.query.tab]);
  const ov = useApi<any>('/ai/overview', { refreshMs: 120000 });
  const o = ov.data; const ym = o ? o.models.filter((m: any) => m.kind === 'yield')[0] : null; const pm = o ? o.models.filter((m: any) => m.kind.indexOf('pest:') === 0).length : 0;
  return <>
    <div className="page-head"><h1 className="page-title">{L('AI Insights', '智能分析')}</h1><span className="tag" title={L('All models run inside this system on its own data; no internet or cloud service is used.', '所有模型均在本系统内基于自有数据运行，不使用互联网或云服务。')}>{L('Local AI · offline', '本地 AI · 离线')}</span></div>
    <DemoBanner />
    <div className="kpis">
      <Kpi icon={<Sprout size={24} />} color="var(--good)" label={L('Yield model', '产量模型')} value={ym ? 'v' + ym.version : '—'} sub={ym ? (ALG[ym.algorithm] || ym.algorithm) + ' · MAE ' + num(ym.metrics.test.mae, 2) + ' kg/m²' : L('not trained', '未训练')} />
      <Kpi icon={<Bug size={24} />} color="var(--s6)" label={L('Learned pest models', '学习型病虫害模型')} value={pm + ' / ' + (o ? o.pests.length : 8)} sub={L('others use the rule index', '其余使用规则指数')} />
      <Kpi icon={<CloudSun size={24} />} color="var(--s1)" label={L('Climate history', '环境历史')} value={o ? num(o.counts.climate_days) : '—'} sub={o && o.counts.climate_from ? L('greenhouse-days since ', '温室·天，自 ') + dfmt(o.counts.climate_from) : undefined} />
      <Kpi icon={<ClipboardList size={24} />} color="var(--s2)" label={L('Scouting records', '巡查记录')} value={o ? num(o.counts.scouting) : '—'} />
      <Kpi icon={<FlaskConical size={24} />} color="var(--s5)" label={L('Harvests', '采收批次')} value={o ? num(o.counts.harvests) : '—'} sub={L('training data', '训练数据')} />
      <Kpi icon={<BrainCircuit size={24} />} color="var(--s4)" label={L('Self-learning', '自学习')} value={o ? (o.settings.auto_retrain ? L('On', '开启') : L('Off', '关闭')) : '—'} sub={o ? o.counts.versions + L(' model versions', ' 个模型版本') : undefined} />
    </div>
    <div className="mb-tabs"><Tabs value={tab} onChange={(k) => { setTab(k); router.replace({ pathname: '/ai', query: { tab: k } }, undefined, { shallow: true }); }} tabs={[
      { key: 'yield', label: L('Yield Forecast', '产量预测') }, { key: 'pests', label: L('Pest & Disease Risk', '病虫害风险') }, { key: 'growth', label: L('Crop Growth', '作物生长') }, { key: 'climate', label: L('Climate Forecast', '环境预测') }, { key: 'cost', label: L('Cost Forecast', '成本预测') },
      { key: 'scouting', label: L('Scouting Log', '巡查记录') }, { key: 'models', label: L('Models & Self-learning', '模型与自学习') }]} /></div>
    {tab === 'yield' && <YieldTab />}
    {tab === 'pests' && <PestTab onScout={(g) => { setScoutFor(g); setTab('scouting'); }} />}
    {tab === 'growth' && <GrowthTab />}
    {tab === 'climate' && <ClimateForecastTab />}
    {tab === 'cost' && <CostForecastTab />}
    {tab === 'scouting' && <ScoutingTab openFor={scoutFor} onOpened={() => setScoutFor(null)} />}
    {tab === 'models' && <ModelsTab ov={ov} />}
  </>;
}
