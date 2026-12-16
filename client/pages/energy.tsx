import React, { useState } from 'react';
import { Sun, Zap, FlaskConical, Sprout, Play, Trash2, CheckCircle2, RefreshCw, Wind } from 'lucide-react';
import { useApp } from '../lib/app';
import { api, useApi } from '../lib/api';
import { num, dt } from '../lib/format';
import { Panel, Kpi, Async, Pill, Btn, Table, Tabs, Select, Empty, DemoBanner, Bar } from '../components/ui';
import { LineChart, BarChart, SERIES } from '../components/charts';
import { useGreenhouses, GhSelect } from '../components/common';
import { ConsumptionTab, SolarTab, PeaksTab, AllocationTab, EfficiencyForecastTab } from '../components/energymgmt';

const FIELD: Record<string, [string, string, string]> = {
  temp_min: ['Heating point', '加热点', '°C'], temp_max: ['Venting point', '通风点', '°C'], dli_target: ['DLI target', 'DLI 目标', 'mol/m²/d'], co2_min: ['CO₂ minimum', 'CO₂ 下限', 'ppm'],
  lights_start: ['Lighting window start', '补光起始', 'h'], co2_max: ['CO₂ maximum', 'CO₂ 上限', 'ppm'], hum_max: ['Humidity max', '湿度上限', '%'], hum_min: ['Humidity min', '湿度下限', '%'], photoperiod_h: ['Photoperiod', '光周期', 'h']
};
const ACT: Record<string, [string, string]> = { base: ['Base load', '基础负荷'], heater: ['Heating', '加热'], grow_light: ['Grow lights', '补光灯'], cooling_pad: ['Cooling pad', '湿帘'], ventilation_fan: ['Fans', '风机'], dehumidifier: ['Dehumidifier', '除湿机'], co2_doser: ['CO₂ doser', 'CO₂ 施肥'], circulation_fan: ['Circulation', '环流风机'], roof_vent: ['Roof vent', '天窗'], shade_curtain: ['Shade', '遮阳'], side_window: ['Side window', '侧窗'] };
const signed = (v: number | null | undefined, d = 1) => v === null || v === undefined ? '—' : (v > 0 ? '+' : '') + num(v, d);
const hh = (h: number | null | undefined) => h === null || h === undefined ? '—' : String(Math.floor(h)).padStart(2, '0') + ':' + String(Math.round((h % 1) * 60)).padStart(2, '0');

function ModelNote() {
  const { L } = useApp();
  return <p className="dim" style={{ fontSize: 12.5, margin: '8px 0 0' }}>{L('Model output from the greenhouse model and the crop model — not measurements. Use it to compare options; check the result in the greenhouse.', '以下为温室模型与作物模型的计算结果，并非实测值。用于比较方案，请在温室中核实效果。')}</p>;
}

/* ---------------- Light & CO2 ---------------- */
function LightTab() {
  const { L } = useApp();
  const q = useApi<any>('/light-plan', { refreshMs: 15000 });
  return <Async q={q}>{(x) => <Panel title={L('Light (PAR / DLI) and CO₂ against the growth-stage targets', '光照（PAR / DLI）与 CO₂ 对照生长阶段目标')}>
    <Table rows={x.rows} rowKey={(r: any) => r.greenhouse_id} columns={[
      { key: 'code', label: L('Greenhouse', '温室'), render: (r: any) => <b>{r.code}</b> },
      { key: 'par', label: 'PAR µmol/m²/s', num: true, render: (r: any) => num(r.par, 0) },
      { key: 'dli', label: L('DLI today / target', '今日 DLI / 目标'), render: (r: any) => r.dli_target ? <div style={{ minWidth: 170 }}><div className="row" style={{ justifyContent: 'space-between' }}><span><b>{num(r.dli_today, 1)}</b> / {num(r.dli_target, 1)} mol/m²</span></div><Bar value={Math.min(100, 100 * (r.dli_today || 0) / r.dli_target)} color={(r.dli_today || 0) >= r.dli_target ? 'var(--ok)' : 'var(--s1)'} /></div> : <span className="muted">{num(r.dli_today, 1)}</span> },
      { key: 'sched', label: L('Schedule now', '当前计划'), render: (r: any) => r.plan ? (r.plan.in_window ? <span>{L('expected', '应达')} {num(r.plan.expected, 1)} · {r.plan.lag > 0 ? <b style={{ color: 'var(--warn)' }}>{L('behind', '落后')} {num(r.plan.lag, 2)}</b> : <span style={{ color: 'var(--ok)' }}>{L('on track', '达标')}</span>}</span> : <span className="muted">{L('outside photoperiod — lamps off', '光周期外 — 关灯')}</span>) : <span className="muted">—</span> },
      { key: 'win', label: L('Photoperiod', '光周期'), render: (r: any) => r.photoperiod_h ? hh(r.lights_start) + ' + ' + num(r.photoperiod_h, 1) + ' h' : '—' },
      { key: 'co2', label: L('CO₂ now / band', 'CO₂ 当前 / 范围'), render: (r: any) => <span>{num(r.co2, 0)} {r.co2_min ? <span className="dim">/ {num(r.co2_min, 0)}–{num(r.co2_max, 0)} ppm</span> : null}</span> },
      { key: 'inh', label: L('Held off', '暂停'), render: (r: any) => r.inhibit.length ? r.inhibit.map((i: any) => <div key={i.subtype} className="dim" style={{ fontSize: 12.5 }}>{i.subtype}: {i.reason}</div>) : <span className="muted">—</span> }
    ]} />
    <p className="dim" style={{ fontSize: 12.5, margin: '8px 0 0' }}>{L('DLI = sum of PAR over the day (light sensor lux × ', 'DLI = 全天 PAR 累计（光照传感器 lux × ') + x.lux_to_ppfd + L('). Grow lights follow the rule "DLI behind schedule"; CO₂ dosing waits while vents are open or light is low.', '）。补光灯按"DLI 落后计划"规则控制；通风打开或光照不足时暂停 CO₂ 施肥。')}</p>
  </Panel>}</Async>;
}

/* ---------------- Energy optimiser ---------------- */
function EnergyTab() {
  const { L, can, toast } = useApp();
  const q = useApi<any>('/energy/overview', { refreshMs: 120000 });
  const ghs = useGreenhouses();
  const [gid, setGid] = useState<string>(''); const [busy, setBusy] = useState(''); const [res, setRes] = useState<any[] | null>(null);
  const run = async (apply: boolean) => {
    setBusy(apply ? 'apply' : 'run');
    try { const r = await api<any>('/energy/optimise', { method: 'POST', body: { greenhouse_id: gid ? Number(gid) : undefined, apply } }); setRes(r.rows); q.reload(true); toast(apply ? L('Targets applied for 26 h', '目标已应用 26 小时') : L('Optimisation finished', '优化完成')); }
    catch (e) { toast((e as Error).message, 'error'); } finally { setBusy(''); }
  };
  const clear = async (g: number) => { try { await api('/energy/corrections/' + g, { method: 'DELETE' }); q.reload(true); } catch (e) { toast((e as Error).message, 'error'); } };
  return <Async q={q}>{(x) => {
    const days = Array.from(new Set(x.usage.map((u: any) => String(u.usage_date).slice(0, 10)))).sort() as string[];
    const codes = Array.from(new Set(x.usage.filter((u: any) => u.resource === 'energy_kwh').map((u: any) => u.code))) as string[];
    return <>
      <div className="grid" style={{ gridTemplateColumns: 'minmax(300px, 1fr) minmax(300px, 1fr)', gap: 14, marginBottom: 14 }}>
        <Panel title={L('Time-of-use tariff', '分时电价')}>
          {x.prices ? <BarChart x={x.prices.map((_: any, i: number) => String(i).padStart(2, '0'))} series={[{ name: L('Price / kWh', '电价 / kWh'), color: 'var(--s2)', values: x.prices }]} height={170} digits={2} /> : <Empty>{L('No valid tariff (Settings → Light, Energy & Vision)', '无有效电价（设置 → 光照、能源与视觉）')}</Empty>}
          <p className="dim" style={{ fontSize: 12.5, margin: '6px 0 0' }}>{L('CO₂', 'CO₂')} {x.settings['energy.co2_price_kg']}/kg · {L('produce value', '产品价值')} {x.settings['energy.produce_value_kg']}/kg · {L('max DLI cut', 'DLI 最多下调')} {x.settings['energy.max_dli_cut_pct']} % · {L('daily auto-apply', '每日自动应用')}: <b>{x.settings['energy.auto_apply'] === 'true' ? L('on at ' + x.settings['energy.optimise_hour'] + ':00', x.settings['energy.optimise_hour'] + ':00 开启') : L('off', '关闭')}</b></p>
        </Panel>
        <Panel title={L('Energy use, last 14 days (kWh)', '近 14 天能耗（kWh）')}>
          <BarChart x={days.map((d) => d.slice(5))} stacked series={codes.map((c, i) => ({ name: c, color: SERIES[i % SERIES.length], values: days.map((d) => { const u = x.usage.find((v: any) => v.code === c && v.resource === 'energy_kwh' && String(v.usage_date).slice(0, 10) === d); return u ? Number(u.amount) : null; }) }))} height={190} digits={0} />
        </Panel>
      </div>
      <Panel title={L('Energy-aware targets within the stage ranges', '在生长阶段范围内按能耗选择目标')} right={can('climate:write') && <div className="row" style={{ gap: 8 }}><Select value={gid} onChange={setGid} options={[{ value: '', label: L('All greenhouses with crops', '所有有作物的温室') }].concat(ghs.list.map((g: any) => ({ value: String(g.id), label: g.code })))} /><Btn size="sm" icon={<Play size={14} />} busy={busy === 'run'} onClick={() => run(false)}>{L('Optimise (preview)', '优化（预览）')}</Btn><Btn size="sm" kind="primary" icon={<CheckCircle2 size={14} />} busy={busy === 'apply'} onClick={() => run(true)}>{L('Optimise & apply', '优化并应用')}</Btn></div>}>
        <p className="dim" style={{ marginTop: 0, fontSize: 13 }}>{L('For the next day, candidate heating / venting points, DLI target, lighting window and CO₂ level are simulated with the greenhouse\'s own rules. The cheapest candidate (energy + CO₂ − value of crop growth) that keeps temperature compliance at the target is chosen. Applied settings last 26 h and only move switching points inside the crop range.', '对次日的加热/通风点、DLI 目标、补光时段与 CO₂ 水平组合，按温室自身规则进行仿真；在保持温度达标率的前提下，选取（能耗 + CO₂ − 作物增长价值）最低的方案。应用后持续 26 小时，且只在作物范围内移动开关点。')}</p>
        {!res && x.latest && x.latest.length > 0 && <p className="dim" style={{ fontSize: 12.5, margin: '0 0 4px' }}>{L('Latest stored result per greenhouse', '各温室最近一次结果')} · {dt(x.latest.reduce((m: string, o: any) => (String(o.created_at) > m ? String(o.created_at) : m), ''))}</p>}
        {(res || x.latest || []).map((o: any) => o.skipped ? <div key={o.code} className="dim">{o.code}: {o.skipped}</div> : <div key={o.code} style={{ borderTop: '1px solid var(--line)', padding: '10px 0' }}>
          <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}><b>{o.code}</b><span className="dim">{o.candidates} {L('candidates', '个方案')}</span>
            <Pill status={o.savings.objective > 0 ? 'active' : 'normal'} label={L('net gain', '净收益') + ' ' + signed(o.savings.objective, 2) + ' / ' + L('day', '天')} />
            <span>{L('energy cost', '能耗成本')} {signed(-o.savings.cost, 2)} ({signed(-o.savings.energy_kwh, 1)} kWh)</span>
            <span>{L('temperature in range', '温度达标')} {num(o.baseline.temp_pct, 1)} → <b>{num(o.best.temp_pct, 1)} %</b></span>
            <span>{L('crop growth', '作物增长')} {num(o.baseline.gain_kg, 1)} → <b>{num(o.best.gain_kg, 1)} kg</b></span>
            {o.applied && <Pill status="active" label={L('applied', '已应用')} />}</div>
          <div className="row" style={{ gap: 14, flexWrap: 'wrap', marginTop: 6, fontSize: 13 }}>{Object.keys(o.best.delta).map((f) => <span key={f}>{FIELD[f] ? L(FIELD[f][0], FIELD[f][1]) : f}: <b>{f === 'lights_start' ? hh(((o.base_target.lights_start + o.best.delta[f]) % 24 + 24) % 24) : signed(o.best.delta[f], f === 'co2_min' ? 0 : 2) + ' ' + (FIELD[f] ? FIELD[f][2] : '')}</b></span>)}</div>
        </div>)}
        <ModelNote />
      </Panel>
      <Panel title={L('Active energy corrections', '当前能耗修正')} style={{ marginTop: 14 }}>
        <Table rows={x.corrections} rowKey={(r: any, i: number) => r.code + r.field + i} empty={L('None — the greenhouses run on the crop targets', '无 — 温室按作物目标运行')} columns={[
          { key: 'code', label: L('Greenhouse', '温室') }, { key: 'field', label: L('Target', '目标'), render: (r: any) => FIELD[r.field] ? L(FIELD[r.field][0], FIELD[r.field][1]) : r.field },
          { key: 'delta', label: L('Change', '调整'), num: true, render: (r: any) => signed(Number(r.delta), 2) }, { key: 'reason', label: L('Reason', '原因'), render: (r: any) => <span className="dim" style={{ fontSize: 12.5 }}>{r.reason}</span> },
          { key: 'exp', label: L('Until', '截止'), render: (r: any) => dt(r.expires_at) },
          { key: 'x', label: '', render: (r: any) => can('climate:write') && <Btn size="sm" onClick={() => clear(r.greenhouse_id)}>{L('Remove', '移除')}</Btn> }
        ]} />
      </Panel>
      <Panel title={L('Recent optimiser runs', '最近的优化记录')} style={{ marginTop: 14 }}>
        <Table rows={x.runs} columns={[{ key: 'at', label: L('Time', '时间'), render: (r: any) => dt(r.created_at) }, { key: 'code', label: L('Greenhouse', '温室') },
          { key: 'gain', label: L('Net gain / day', '净收益 / 天'), num: true, render: (r: any) => r.savings ? signed(r.savings.objective, 2) : '—' }, { key: 'cost', label: L('Energy cost change', '能耗成本变化'), num: true, render: (r: any) => r.savings ? signed(-r.savings.cost, 2) : '—' },
          { key: 'ap', label: L('Applied', '已应用'), render: (r: any) => r.applied ? <Pill status="active" label={L('yes', '是')} /> : <span className="muted">{L('preview', '预览')}</span> }]} />
      </Panel>
    </>;
  }}</Async>;
}

/* ---------------- Scenarios ---------------- */
const PRESETS: { key: string; en: string; zh: string; body: any }[] = [
  { key: 'cold', en: 'Cold snap (−8 °C outside)', zh: '寒潮（室外 −8 °C）', body: { outdoor: { temp_delta: -8 } } },
  { key: 'heat', en: 'Heat wave (+8 °C outside)', zh: '热浪（室外 +8 °C）', body: { outdoor: { temp_delta: 8 } } },
  { key: 'dull', en: 'Dull week (50 % daylight)', zh: '阴天（日光 50 %）', body: { outdoor: { lux_factor: 0.5 }, days: 7 } },
  { key: 'lower', en: 'Heating 1 °C lower', zh: '加热点降低 1 °C', body: { target: { temp_min: -1 } } },
  { key: 'dli', en: 'DLI target −15 %', zh: 'DLI 目标 −15 %', body: { target: { dli_target: -2 } } },
  { key: 'co2', en: 'CO₂ +200 ppm', zh: 'CO₂ +200 ppm', body: { target: { co2_min: 200 } } },
  { key: 'nocool', en: 'Cooling pad out of service', zh: '湿帘停用', body: { disable: ['cooling_pad'] } },
  { key: 'nolight', en: 'No grow lights', zh: '不补光', body: { disable: ['grow_light'] } }
];
function ScenarioTab() {
  const { L, lang, can, toast } = useApp();
  const ghs = useGreenhouses();
  const list = useApi<any>('/scenarios');
  const [f, setF] = useState<any>({ days: 2, temp_delta: 0, lux_factor: 1, temp_min: 0, temp_max: 0, dli_target: 0, co2_min: 0, disable: [] as string[] });
  const [res, setRes] = useState<any>(null); const [busy, setBusy] = useState(false);
  const gid = ghs.sel;
  const preset = (k: string) => { const p = PRESETS.find((x) => x.key === k); if (!p) return; const b = p.body; setF({ days: b.days || 2, temp_delta: (b.outdoor && b.outdoor.temp_delta) || 0, lux_factor: b.outdoor && b.outdoor.lux_factor !== undefined ? b.outdoor.lux_factor : 1, temp_min: (b.target && b.target.temp_min) || 0, temp_max: (b.target && b.target.temp_max) || 0, dli_target: (b.target && b.target.dli_target) || 0, co2_min: (b.target && b.target.co2_min) || 0, disable: b.disable || [], name: lang === 'zh' ? p.zh : p.en }); };
  const run = async () => {
    setBusy(true);
    try { const r = await api<any>('/scenarios/run', { method: 'POST', body: { greenhouse_id: gid, name: f.name, days: Number(f.days), outdoor: { temp_delta: Number(f.temp_delta), lux_factor: Number(f.lux_factor) }, target: { temp_min: Number(f.temp_min), temp_max: Number(f.temp_max), dli_target: Number(f.dli_target), co2_min: Number(f.co2_min) }, disable: f.disable } }); setRes(r); list.reload(true); }
    catch (e) { toast((e as Error).message, 'error'); } finally { setBusy(false); }
  };
  const open = async (id: number) => { try { const r = await api<any>('/scenarios/' + id); setRes(Object.assign({ id: r.id, name: r.name }, r.result)); } catch (e) { toast((e as Error).message, 'error'); } };
  const del = async (id: number) => { try { await api('/scenarios/' + id, { method: 'DELETE' }); list.reload(true); if (res && res.id === id) setRes(null); } catch (e) { toast((e as Error).message, 'error'); } };
  const inp = (k: string, label: string, step = 0.5) => <div className="field"><label>{label}</label><input className="input" type="number" step={step} value={f[k]} onChange={(e) => setF(Object.assign({}, f, { [k]: e.target.value }))} /></div>;
  const S = res && res.summary;
  const ROWS: [string, string, string, number][] = [['energy_kwh', 'Energy kWh', '能耗 kWh', 0], ['total_cost', 'Energy + CO₂ cost', '能耗 + CO₂ 成本', 2], ['temp_pct', 'Temperature in range %', '温度达标 %', 1], ['hum_pct', 'Humidity in range %', '湿度达标 %', 1], ['dli', 'DLI mol/m²/d', 'DLI mol/m²/d', 1], ['gain_kg', 'Crop growth kg', '作物增长 kg', 1], ['net', 'Net value (growth − cost)', '净值（增长 − 成本）', 2]];
  return <>
    <Panel title={L('Scenario analysis over the greenhouse model', '基于温室模型的情景分析')} right={<GhSelect list={ghs.list} value={gid} onChange={ghs.setSel} />}>
      <div className="row" style={{ gap: 6, flexWrap: 'wrap', marginBottom: 10 }}>{PRESETS.map((p) => <Btn key={p.key} size="sm" onClick={() => preset(p.key)}>{lang === 'zh' ? p.zh : p.en}</Btn>)}</div>
      <div className="form-grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))' }}>
        {inp('days', L('Days (1–14)', '天数（1–14）'), 1)}{inp('temp_delta', L('Outdoor temp. Δ °C', '室外温度 Δ °C'))}{inp('lux_factor', L('Daylight factor', '日光系数'), 0.1)}
        {inp('temp_min', L('Heating point Δ °C', '加热点 Δ °C'))}{inp('temp_max', L('Venting point Δ °C', '通风点 Δ °C'))}{inp('dli_target', L('DLI target Δ', 'DLI 目标 Δ'), 0.5)}{inp('co2_min', L('CO₂ minimum Δ ppm', 'CO₂ 下限 Δ ppm'), 50)}
        <div className="field"><label>{L('Out of service', '停用设备')}</label><div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>{['cooling_pad', 'grow_light', 'heater', 'shade_curtain', 'co2_doser'].map((k) => <label key={k} className="row" style={{ gap: 4, fontSize: 13 }}><input type="checkbox" checked={f.disable.indexOf(k) >= 0} onChange={(e) => setF(Object.assign({}, f, { disable: e.target.checked ? f.disable.concat([k]) : f.disable.filter((x: string) => x !== k) }))} />{L(ACT[k][0], ACT[k][1])}</label>)}</div></div>
      </div>
      <div className="row" style={{ marginTop: 10, gap: 8 }}>{can('climate:write') && <Btn kind="primary" icon={<Play size={14} />} busy={busy} disabled={!gid} onClick={run}>{L('Run against baseline', '与基准对比运行')}</Btn>}<ModelNote /></div>
    </Panel>
    {res && <Panel title={(res.name || L('Scenario', '情景')) + ' — ' + L('result', '结果')} style={{ marginTop: 14 }}>
      <Table rows={ROWS.map((r) => ({ id: r[0], r: r }))} columns={[{ key: 'm', label: L('Measure', '指标'), render: (x: any) => L(x.r[1], x.r[2]) },
        { key: 'b', label: L('Baseline', '基准'), num: true, render: (x: any) => num(S.baseline[x.id], x.r[3]) }, { key: 's', label: L('Scenario', '情景'), num: true, render: (x: any) => <b>{num(S.scenario[x.id], x.r[3])}</b> },
        { key: 'd', label: 'Δ', num: true, render: (x: any) => signed(S.delta[x.id], x.r[3]) }]} />
      <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))', gap: 14, marginTop: 12 }}>
        <div><div className="dim" style={{ fontSize: 13 }}>{L('Indoor temperature (°C)', '室内温度（°C）')}</div><LineChart x={res.scenario.hourly.map((h: any) => h.hour)} xFormat={(s) => s.slice(5, 13)} series={[{ name: L('Baseline', '基准'), color: 'var(--s3)', values: res.baseline.hourly.map((h: any) => h.t), dash: true }, { name: L('Scenario', '情景'), color: 'var(--s1)', values: res.scenario.hourly.map((h: any) => h.t) }]} height={200} markers={false} /></div>
        <div><div className="dim" style={{ fontSize: 13 }}>{L('Energy per hour (kWh)', '每小时能耗（kWh）')}</div><LineChart x={res.scenario.hourly.map((h: any) => h.hour)} xFormat={(s) => s.slice(5, 13)} series={[{ name: L('Baseline', '基准'), color: 'var(--s3)', values: res.baseline.hourly.map((h: any) => h.kwh), dash: true }, { name: L('Scenario', '情景'), color: 'var(--s2)', values: res.scenario.hourly.map((h: any) => h.kwh), area: true }]} height={200} markers={false} /></div>
        <div><div className="dim" style={{ fontSize: 13 }}>{L('Energy by use (kWh)', '分项能耗（kWh）')}</div><BarChart x={Object.keys(res.scenario.by_actuator).map((k) => ACT[k] ? L(ACT[k][0], ACT[k][1]) : k)} series={[{ name: L('Baseline', '基准'), color: 'var(--s3)', values: Object.keys(res.scenario.by_actuator).map((k) => res.baseline.by_actuator[k] || 0) }, { name: L('Scenario', '情景'), color: 'var(--s1)', values: Object.keys(res.scenario.by_actuator).map((k) => res.scenario.by_actuator[k]) }]} height={200} digits={0} /></div>
      </div>
    </Panel>}
    <Async q={list}>{(x) => <Panel title={L('Saved scenarios', '已保存的情景')} style={{ marginTop: 14 }}>
      <Table rows={x.rows} onRowClick={(r: any) => open(r.id)} columns={[{ key: 'at', label: L('Time', '时间'), render: (r: any) => dt(r.created_at) }, { key: 'name', label: L('Name', '名称') }, { key: 'code', label: L('Greenhouse', '温室') },
        { key: 'e', label: L('Energy Δ kWh', '能耗 Δ kWh'), num: true, render: (r: any) => r.summary ? signed(r.summary.delta.energy_kwh, 0) : '—' }, { key: 't', label: L('Temp. in range Δ', '温度达标 Δ'), num: true, render: (r: any) => r.summary ? signed(r.summary.delta.temp_pct, 1) : '—' },
        { key: 'n', label: L('Net value Δ', '净值 Δ'), num: true, render: (r: any) => r.summary ? signed(r.summary.delta.net, 2) : '—' },
        { key: 'x', label: '', render: (r: any) => can('climate:write') && <Btn size="sm" icon={<Trash2 size={13} />} onClick={(e: any) => { e.stopPropagation(); del(r.id); }} /> }]} />
    </Panel>}</Async>
  </>;
}

/* ---------------- Crop model ---------------- */
function CropTab() {
  const { L, lang, can, toast } = useApp();
  const q = useApi<any>('/crop-model', { refreshMs: 600000 });
  const [sel, setSel] = useState<number | null>(null); const [busy, setBusy] = useState(false);
  const calibrate = async () => {
    setBusy(true);
    try { const r = await api<any>('/crop-model/calibrate', { method: 'POST', body: {} }); toast(r.skipped ? r.skipped : L('Crop model v', '作物模型 v') + r.version + ': ' + Object.keys(r.crops).length + L(' crops calibrated', ' 种作物已校准'), r.skipped ? 'info' : 'success'); q.reload(true); }
    catch (e) { toast((e as Error).message, 'error'); } finally { setBusy(false); }
  };
  return <Async q={q}>{(x) => {
    const b = x.rows.find((r: any) => r.batch_id === sel) || x.rows[0];
    return <>
      <Panel title={L('Mechanistic crop model (light-use efficiency)', '机理作物模型（光能利用率）')} right={can('ai:write') && <Btn size="sm" icon={<RefreshCw size={14} />} busy={busy} onClick={calibrate}>{L('Calibrate to harvests', '按采收校准')}</Btn>}>
        <p className="dim" style={{ marginTop: 0, fontSize: 13 }}>{L('Daily: intercepted PAR = DLI × (1 − e^(−0.7·LAI)); growth = LUE × intercepted PAR × f(temperature) × f(CO₂) − respiration; fresh yield = dry matter × harvest index ÷ dry-matter content. LUE is calibrated per crop to completed harvests (≥ 3 with climate data); until then the literature value is used.', '每日：截获 PAR = DLI × (1 − e^(−0.7·LAI))；增长 = LUE × 截获 PAR × f(温度) × f(CO₂) − 呼吸；鲜重产量 = 干物质 × 收获指数 ÷ 干物质含量。LUE 按作物用已完成采收（≥ 3 批且有环境数据）校准，之前使用文献值。')}</p>
        {x.model ? <div className="dim" style={{ fontSize: 13, marginBottom: 8 }}>{L('Calibration v', '校准 v')}{x.model.version} · {Object.keys(x.model.crops).map((k) => { const c = x.model.crops[k]; return c.name + ' LUE ' + (c.lue === null ? c.lue_default + ' ' + L('kept (fit ', '保留（拟合 ') + c.lue_fitted + L(' not better)', ' 未更优）') : c.lue) + ' (n ' + c.n + ', ' + L('error ', '误差 ') + c.mape + ' %)'; }).join('; ')}</div> : <div className="dim" style={{ fontSize: 13, marginBottom: 8 }}>{L('Not calibrated yet — literature LUE values.', '尚未校准 — 使用文献 LUE 值。')}</div>}
        <Table rows={x.rows} rowKey={(r: any) => r.batch_id} selectedId={b ? b.batch_id : undefined} onRowClick={(r: any) => setSel(r.batch_id)} columns={[
          { key: 'b', label: L('Batch', '批次'), render: (r: any) => <span><b>{r.batch_no}</b> <span className="dim">{lang === 'zh' ? r.crop_name_zh || r.crop_name : r.crop_name} · {r.greenhouse_code}</span></span> },
          { key: 'd', label: L('Day', '天'), num: true, render: (r: any) => r.days + (r.measured_days < r.days + 1 ? ' (' + r.measured_days + L(' measured', ' 实测') + ')' : '') },
          { key: 'lai', label: 'LAI', num: true, render: (r: any) => num(r.lai, 2) }, { key: 'dm', label: L('Dry matter g/m²', '干物质 g/m²'), num: true, render: (r: any) => num(r.dm_g_m2, 0) },
          { key: 'st', label: L('Limits (temp. / CO₂ / DLI)', '限制（温度 / CO₂ / DLI）'), render: (r: any) => <span className="dim" style={{ fontSize: 12.5 }}>f(T) {num(r.stress.f_t, 2)} · f(CO₂) {num(r.stress.f_co2, 2)} · DLI {num(r.stress.dli, 1)}</span> },
          { key: 'p', label: L('Yield at harvest kg/m²', '采收产量 kg/m²'), num: true, render: (r: any) => <b>{num(r.predicted_kg_m2, 2)}</b> },
          { key: 'ml', label: L('Data-driven model', '数据驱动模型'), num: true, render: (r: any) => r.data_model_kg_m2 === null ? <span className="muted">—</span> : num(r.data_model_kg_m2, 2) },
          { key: 'l', label: 'LUE', render: (r: any) => <span>{num(r.lue, 2)} <span className="dim" style={{ fontSize: 12 }}>{r.lue_source === 'calibrated' ? L('calibrated', '已校准') : L('default', '默认')}</span></span> }
        ]} />
        <ModelNote />
      </Panel>
      {b && <Panel title={b.batch_no + ' — ' + L('last 60 days', '近 60 天')} style={{ marginTop: 14 }}>
        <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: 14 }}>
          <div><div className="dim" style={{ fontSize: 13 }}>{L('Dry matter (g/m²) and LAI × 100', '干物质（g/m²）与 LAI × 100')}</div><LineChart x={b.series.map((s: any) => s.day)} xFormat={(s) => s.slice(5)} series={[{ name: L('Dry matter', '干物质'), color: 'var(--s1)', values: b.series.map((s: any) => s.dm), area: true }, { name: 'LAI × 100', color: 'var(--s4)', values: b.series.map((s: any) => s.lai * 100) }]} height={200} markers={false} /></div>
          <div><div className="dim" style={{ fontSize: 13 }}>{L('DLI and intercepted PAR (mol/m²/d)', 'DLI 与截获 PAR（mol/m²/d）')}</div><LineChart x={b.series.map((s: any) => s.day)} xFormat={(s) => s.slice(5)} series={[{ name: 'DLI', color: 'var(--s2)', values: b.series.map((s: any) => s.dli) }, { name: L('Intercepted', '截获'), color: 'var(--s1)', values: b.series.map((s: any) => s.par_int) }]} height={200} markers={false} /></div>
        </div>
      </Panel>}
    </>;
  }}</Async>;
}

export default function Energy() {
  const { L } = useApp();
  const [tab, setTab] = useState('consumption');
  return <>
    <div className="page-head"><h1 className="page-title">{L('Energy Management & Crop Models', '能源管理与作物模型')}</h1></div>
    <DemoBanner />
    <Tabs value={tab} onChange={setTab} tabs={[{ key: 'consumption', label: L('Consumption', '用电') }, { key: 'solar', label: L('Solar & Battery', '光伏与储能') }, { key: 'peaks', label: L('Peak Demand', '需量') }, { key: 'allocation', label: L('Cost Allocation', '成本分摊') }, { key: 'efficiency', label: L('Efficiency & Forecast', '能效与预测') }, { key: 'light', label: L('Light & CO₂', '光照与 CO₂') }, { key: 'energy', label: L('Energy optimiser', '能耗优化') }, { key: 'scenarios', label: L('Scenarios', '情景分析') }, { key: 'crop', label: L('Crop model', '作物模型') }]} />
    <div style={{ marginTop: 14 }}>{tab === 'consumption' ? <ConsumptionTab /> : tab === 'solar' ? <SolarTab /> : tab === 'peaks' ? <PeaksTab /> : tab === 'allocation' ? <AllocationTab /> : tab === 'efficiency' ? <EfficiencyForecastTab /> : tab === 'light' ? <LightTab /> : tab === 'energy' ? <EnergyTab /> : tab === 'scenarios' ? <ScenarioTab /> : <CropTab />}</div>
  </>;
}
