import React, { useEffect, useState } from 'react';
import { Plus, Pencil, Trash2, Droplets, AlertTriangle, Moon, Sun, Percent, Gauge, RefreshCw } from 'lucide-react';
import { useApp } from '../lib/app';
import { api, useApi } from '../lib/api';
import { num, d, dt, today, addDays } from '../lib/format';
import { Panel, Kpi, Async, Pill, Btn, Table, Modal, Confirm, Select, Src, Bar, Empty } from './ui';
import { LineChart, BarChart, Legend } from './charts';
import { ResourceForm, FieldDef } from './ResourceForm';

/**
 * Water, nutrients and the root zone (SRS 3.3-3.6): day/night climate strategy, irrigation performance, fertilizer
 * composition and recipe nutrient content, stock-solution preparation, nutrient analyses, nutrient/water-use
 * efficiency, and the substrate & root-zone page (overview, drain checks, soil tests, substrates).
 */
export const EL_LABEL: Record<string, string> = { n_no3: 'NO₃-N', n_nh4: 'NH₄-N', p: 'P', k: 'K', ca: 'Ca', mg: 'Mg', s: 'S', fe: 'Fe', mn: 'Mn', zn: 'Zn', b: 'B', cu: 'Cu', mo: 'Mo', na: 'Na', cl: 'Cl' };
const ELEMENTS = ['n_no3', 'n_nh4', 'p', 'k', 'ca', 'mg', 's', 'fe', 'mn', 'zn', 'b', 'cu', 'mo'];
const ANALYTES = ELEMENTS.concat(['na', 'cl']);
const MACRO = ['n_no3', 'n_nh4', 'p', 'k', 'ca', 'mg', 's'];
const MICRO = ['fe', 'mn', 'zn', 'b', 'cu', 'mo'];
export const IRRIGATION_METHODS: Record<string, [string, string]> = { drip: ['Drip', '滴灌'], sprinkler: ['Sprinkler', '喷灌'], misting: ['Misting', '弥雾'], ebb_flow: ['Ebb & flow', '潮汐灌溉'], nft: ['NFT', '营养液膜'], dft: ['Deep-water culture', '深液流'], manual: ['Manual', '人工'] };
const SAMPLE: Record<string, [string, string]> = { supply: ['Supply solution', '供液'], drain: ['Drain', '回液'], substrate: ['Substrate extract', '基质浸提液'], water: ['Source water', '水源'], leaf: ['Leaf tissue', '叶片'] };
const KIND: Record<string, [string, string]> = { soil: ['Soil', '土壤'], cocopeat: ['Coco coir', '椰糠'], rockwool: ['Rockwool', '岩棉'], peat: ['Peat mix', '泥炭'], perlite: ['Perlite', '珍珠岩'], clay_pebbles: ['Clay pebbles', '陶粒'], hydroponic: ['Hydroponic (no medium)', '水培（无基质）'], other: ['Other', '其他'] };
const REASON: Record<string, [string, string]> = { end_of_life: ['End of life', '到期更换'], disease: ['Disease', '病害'], crop_change: ['Crop change', '换茬'], damage: ['Damage', '损坏'], trial: ['Trial', '试验'], other: ['Other', '其他'] };
const pick = (m: Record<string, [string, string]>, k: string, lang: string) => (m[k] ? (lang === 'zh' ? m[k][1] : m[k][0]) : k || '—');
const hm = (h: any) => { if (h === null || h === undefined) return '—'; const x = Number(h); return String(Math.floor(x)).padStart(2, '0') + ':' + String(Math.round((x % 1) * 60)).padStart(2, '0'); };
const Flags = ({ flags, max = 3 }: { flags: any[]; max?: number }) => !flags || !flags.length ? <Pill status="ok" label="OK" /> : <span style={{ whiteSpace: 'normal', fontSize: 12.5 }}>{flags.slice(0, max).map((f, i) => <div key={i} className={f.level === 'high' || f.key === 'saline' || f.key === 'salinity' ? 'down' : ''} style={{ color: f.level === 'low' ? 'var(--warning)' : undefined }}>{f.message}</div>)}{flags.length > max && <span className="dim">+{flags.length - max}</span>}</span>;
const Range = ({ days, onChange }: { days: string; onChange: (v: string) => void }) => { const { L } = useApp(); return <Select ariaLabel={L('Period', '期间')} value={days} onChange={onChange} options={[['7', L('7 days', '7天')], ['30', L('30 days', '30天')], ['90', L('90 days', '90天')], ['180', L('180 days', '180天')], ['365', L('12 months', '12个月')]].map(([value, label]) => ({ value, label }))} />; };

/* ---------------------------------------------------------------- day/night climate strategy (climate page) */
export function StrategyPanel({ gid, target, onSaved }: { gid: any; target: any; onSaved: () => void }) {
  const { L, can } = useApp();
  const q = useApi<any>(gid ? '/climate-strategies?greenhouse_id=' + gid : null, { deps: [gid] });
  const [form, setForm] = useState<any>(null);
  const w = can('climate:write');
  const fields: FieldDef[] = [
    { name: 'enabled', label: L('Day/night strategy on', '启用昼夜策略'), type: 'bool' },
    { name: 'day_start_h', label: L('Day starts (hour, e.g. 6.5 = 06:30)', '白天开始（小时，如 6.5 = 06:30）'), type: 'number', required: true, step: '0.25' },
    { name: 'night_start_h', label: L('Night starts (hour)', '夜间开始（小时）'), type: 'number', required: true, step: '0.25' },
    { name: 'ramp_min', label: L('Ramp (min)', '过渡时间（分钟）'), type: 'number', hint: L('Targets move gradually over this time after each switch', '每次切换后目标在此时间内逐步过渡') },
    { name: 'day_temp_offset', label: L('Day temperature offset (°C)', '白天温度偏移 (°C)'), type: 'number', step: '0.5' },
    { name: 'night_temp_offset', label: L('Night temperature offset (°C)', '夜间温度偏移 (°C)'), type: 'number', step: '0.5', hint: L('Negative = cooler nights (DIF); applied to the crop target band', '负值 = 夜温更低（昼夜温差）；作用于作物目标区间') },
    { name: 'night_hum_offset', label: L('Night humidity max offset (%RH)', '夜间湿度上限偏移 (%RH)'), type: 'number' },
    { name: 'co2_day_only', label: L('CO₂ enrichment by day only', '仅白天补充 CO₂'), type: 'bool' },
    { name: 'notes', label: L('Notes', '备注'), full: true }
  ];
  return <Async q={q}>{(x) => {
    const s = x.rows[0];
    const night = target && target.period === 'night';
    return <Panel title={L('Day / Night Strategy', '昼夜控制策略')} style={{ marginBottom: 14 }} right={<>{target && target.strategy && <Pill status={night ? 'info' : 'active'} label={target.period === 'transition' ? L('Changing over', '昼夜过渡') + ' · ' + L('night share', '夜间权重') + ' ' + num(target.night_weight * 100) + '%' : night ? L('Night', '夜间') : L('Day', '白天')} />}{w && <Btn size="sm" icon={s ? <Pencil size={14} /> : <Plus size={14} />} onClick={() => setForm(s || { greenhouse_id: Number(gid), enabled: 1, day_start_h: 6, night_start_h: 19, ramp_min: 60, day_temp_offset: 0, night_temp_offset: -3, night_hum_offset: 3, co2_day_only: 1 })}>{s ? L('Edit', '编辑') : L('Set up', '设置')}</Btn>}</>}>
      {!s ? <Empty>{L('No strategy: the crop target applies around the clock.', '未设置策略：全天使用作物目标。')}</Empty> : <>
        <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 10 }}>
          <div><div className="dim" style={{ fontSize: 12.5 }}><Sun size={13} style={{ verticalAlign: -2 }} /> {L('Day', '白天')}</div><b>{hm(s.day_start_h)} – {hm(s.night_start_h)}</b></div>
          <div><div className="dim" style={{ fontSize: 12.5 }}><Moon size={13} style={{ verticalAlign: -2 }} /> {L('Night', '夜间')}</div><b>{hm(s.night_start_h)} – {hm(s.day_start_h)}</b></div>
          <div><div className="dim" style={{ fontSize: 12.5 }}>{L('Ramp', '过渡')}</div><b>{num(s.ramp_min)} {L('min', '分钟')}</b></div>
          <div><div className="dim" style={{ fontSize: 12.5 }}>{L('Temperature day / night', '温度 昼 / 夜')}</div><b>{(Number(s.day_temp_offset) > 0 ? '+' : '') + num(s.day_temp_offset, 1)} / {(Number(s.night_temp_offset) > 0 ? '+' : '') + num(s.night_temp_offset, 1)} °C</b></div>
          <div><div className="dim" style={{ fontSize: 12.5 }}>{L('Night humidity max', '夜间湿度上限')}</div><b>{(Number(s.night_hum_offset) > 0 ? '+' : '') + num(s.night_hum_offset, 1)} %RH</b></div>
          <div><div className="dim" style={{ fontSize: 12.5 }}>CO₂</div><b>{s.co2_day_only ? L('day only', '仅白天') : L('day and night', '昼夜')}</b></div>
        </div>
        {!s.enabled && <p className="warn-note">{L('Strategy is switched off.', '策略已关闭。')}</p>}
        <p className="dim" style={{ fontSize: 12.5, marginBottom: 0 }}>{L('Offsets apply on top of the crop-stage target (and its disease-risk corrections); switching period does not count as a target change.', '偏移叠加在作物阶段目标（及病害风险修正）之上；昼夜切换不计为目标变更。')}</p>
      </>}
      {form && <ResourceForm title={L('Day / Night Strategy', '昼夜控制策略')} path="/climate-strategies" id={form.id} fields={fields} initial={form} transform={(b) => Object.assign(b, { greenhouse_id: Number(gid) })} onClose={() => setForm(null)} onSaved={() => { q.reload(); onSaved(); }} />}
    </Panel>;
  }}</Async>;
}

/* ---------------------------------------------------------------- irrigation performance (irrigation page) */
export function IrrigationPerformance({ gid }: { gid: any }) {
  const { L, lang } = useApp();
  const [days, setDays] = useState('30');
  const q = useApi<any>('/irrigation-performance?from=' + addDays(today(), -Number(days) + 1) + '&to=' + today() + (gid ? '&greenhouse_id=' + gid : ''), { deps: [gid, days] });
  return <Async q={q}>{(x) => {
    const tot = x.rows.reduce((a: any, r: any) => ({ w: a.w + r.water_l, p: a.p + r.planned_l, ab: a.ab + r.abnormal, runs: a.runs + r.runs, done: a.done + r.completed, sk: a.sk + r.skipped }), { w: 0, p: 0, ab: 0, runs: 0, done: 0, sk: 0 });
    return <>
      <div className="row" style={{ marginBottom: 10 }}><span className="dim">{x.from} – {x.to}</span><div className="spacer" /><Range days={days} onChange={setDays} /></div>
      <div className="kpis">
        <Kpi icon={<Droplets size={24} />} color="var(--s1)" label={L('Water delivered', '实际供水')} value={num(tot.w / 1000, 1)} unit="m³" sub={<Src source="simulated" />} />
        <Kpi icon={<Gauge size={24} />} color="var(--s2)" label={L('Delivered vs plan', '实际/计划')} value={tot.p ? num(100 * tot.w / tot.p, 1) : '—'} unit={tot.p ? '%' : undefined} />
        <Kpi icon={<Percent size={24} />} color="var(--good)" label={L('Runs completed', '完成率')} value={tot.runs - tot.sk ? num(100 * tot.done / (tot.runs - tot.sk), 1) : '—'} unit="%" sub={<span className="dim">{tot.sk} {L('skipped (soil wet)', '跳过（土壤湿润）')}</span>} />
        <Kpi icon={<AlertTriangle size={24} />} color="var(--warning)" label={L('Abnormal runs', '异常灌溉')} value={x.abnormal.length} sub={<span className="dim">{L('beyond ±', '超出 ±')}{x.tolerance_pct}% {L('or aborted', '或中止')}</span>} />
      </div>
      <Panel title={L('Performance by Zone', '分区灌溉表现')} style={{ marginTop: 14 }}>
        <Table rows={x.rows} rowKey={(r: any) => r.greenhouse_id + ':' + r.zone_id} columns={[
          { key: 'zone', label: L('Zone', '区域'), render: (r: any) => <b>{r.greenhouse_code}/{r.zone_code || '—'}</b> },
          { key: 'irrigation_method', label: L('Method', '方式'), render: (r: any) => pick(IRRIGATION_METHODS, r.irrigation_method, lang) },
          { key: 'runs', label: L('Runs', '次数'), num: true, render: (r: any) => <span title={r.completed + ' / ' + r.aborted + ' / ' + r.skipped}>{r.runs}{r.manual ? <span className="dim"> ({r.manual} {L('manual', '手动')})</span> : null}</span> },
          { key: 'completion_pct', label: L('Completed', '完成'), num: true, render: (r: any) => r.completion_pct === null ? '—' : num(r.completion_pct, 1) + '%' },
          { key: 'planned_l', label: L('Planned (L)', '计划 (L)'), num: true, render: (r: any) => num(r.planned_l) },
          { key: 'water_l', label: L('Delivered (L)', '实际 (L)'), num: true, render: (r: any) => num(r.water_l) },
          { key: 'delivered_pct', label: '%', num: true, render: (r: any) => r.delivered_pct === null ? '—' : <span className={Math.abs(r.delivered_pct - 100) > x.tolerance_pct / 2 ? 'down' : ''}>{num(r.delivered_pct, 1)}</span> },
          { key: 'l_per_m2_day', label: L('L/m²/day', 'L/m²/天'), num: true, render: (r: any) => num(r.l_per_m2_day, 2) },
          { key: 'l_per_kg', label: L('L per kg harvested', '每kg产量用水 (L)'), num: true, render: (r: any) => r.l_per_kg === null ? '—' : num(r.l_per_kg, 1) },
          { key: 'abnormal', label: L('Abnormal', '异常'), num: true, render: (r: any) => r.abnormal ? <Pill status="warning" label={String(r.abnormal)} /> : <span className="muted">0</span> }
        ]} empty={L('No irrigation runs in the period', '期间内无灌溉记录')} />
      </Panel>
      <div className="grid mt" style={{ gridTemplateColumns: 'minmax(0,1fr) minmax(0,1.3fr)', alignItems: 'start' }}>
        <Panel title={L('Daily Water', '每日用水')} right={<Src source="simulated" />}>
          {x.daily.length ? <BarChart x={x.daily.map((p: any) => p.date)} xFormat={(s) => s.slice(5)} series={[{ name: L('Water (L)', '水 (L)'), color: 'var(--s1)', values: x.daily.map((p: any) => p.water_l) }]} unit="L" height={220} /> : <Empty />}
        </Panel>
        <Panel title={L('Abnormal Runs', '异常灌溉')}>
          <Table rows={x.abnormal.slice(0, 50)} columns={[
            { key: 'run_date', label: L('Date', '日期'), render: (r: any) => d(r.run_date) },
            { key: 'zone', label: L('Zone', '区域'), render: (r: any) => r.greenhouse_code + '/' + (r.zone_code || '—') },
            { key: 'planned_l', label: L('Plan (L)', '计划 (L)'), num: true, render: (r: any) => num(r.planned_l) },
            { key: 'water_l', label: L('Actual (L)', '实际 (L)'), num: true, render: (r: any) => num(r.water_l) },
            { key: 'deviation_pct', label: L('Deviation', '偏差'), num: true, render: (r: any) => r.deviation_pct === null ? '—' : <b className="down">{r.deviation_pct > 0 ? '+' : ''}{r.deviation_pct}%</b> },
            { key: 'hint', label: L('Check', '检查'), render: (r: any) => <span className="dim" style={{ whiteSpace: 'normal', fontSize: 12.5 }}>{r.hint}</span> }
          ]} empty={L('No abnormal runs', '无异常灌溉')} />
        </Panel>
      </div>
    </>;
  }}</Async>;
}

/* ---------------------------------------------------------------- fertilizers and recipe nutrient content */
export function FertilizersTab() {
  const { L, can } = useApp();
  const q = useApi<any>('/fertigation/fertilizers');
  const recipes = useApi<any>('/fertigation/recipes');
  const [rid, setRid] = useState('');
  const [form, setForm] = useState<any>(null);
  const w = can('irrigation:write');
  useEffect(() => { if (!rid && recipes.data && recipes.data.rows.length) setRid(String(recipes.data.rows[0].id)); }, [recipes.data]);
  const fields: FieldDef[] = ELEMENTS.map((e) => ({ name: e, label: EL_LABEL[e] + ' (% w/w)', type: 'number' as const, step: '0.01' })).concat([
    { name: 'density_kg_l', label: L('Density (kg/L, liquids)', '密度（kg/L，液体）'), type: 'number', step: '0.001' },
    { name: 'source', label: L('Source (label / analysis)', '来源（标签/分析）'), full: true } as any
  ]);
  return <>
    <Panel title={L('Fertilizer Composition', '肥料成分')} right={<span className="dim" style={{ fontSize: 12.5 }}>{L('% by weight of the product, from its label or analysis', '产品重量百分比，来自标签或分析报告')}</span>}>
      <Async q={q}>{(x) => <Table rows={x.rows} columns={[
        { key: 'code', label: L('Product', '产品'), render: (r: any) => <span><b>{r.code}</b> <span className="dim">{r.name}</span></span> },
        { key: 'unit', label: L('Unit', '单位') },
        { key: 'n_total', label: 'N', num: true, render: (r: any) => r.composition_id && r.n_total ? num(r.n_total, 1) : r.composition_id ? <span className="muted">0</span> : '—' },
        ...['p', 'k', 'ca', 'mg', 's'].map((e) => ({ key: e, label: EL_LABEL[e], num: true, render: (r: any) => r.composition_id && r[e] ? <b>{num(r[e], 1)}</b> : r.composition_id ? <span className="muted">0</span> : '—' })),
        { key: 'micro', label: L('Micro', '微量'), render: (r: any) => r.composition_id ? <span className="dim" style={{ fontSize: 12.5 }}>{MICRO.filter((e) => r[e]).map((e) => EL_LABEL[e] + ' ' + num(r[e], 2)).join(' · ') || '—'}</span> : '—' },
        { key: 'recipes', label: L('Recipes', '配方'), num: true },
        { key: 'source', label: L('Source', '来源'), render: (r: any) => r.composition_id ? <span className="dim" style={{ whiteSpace: 'normal', fontSize: 12.5 }}>{r.source || ''}</span> : <Pill status="warning" label={L('No composition', '无成分')} /> },
        { key: 'a', label: '', render: (r: any) => w && <button className="act" title={L('Edit composition', '编辑成分')} onClick={() => setForm(r)}><Pencil size={15} /></button> }
      ]} empty={L('No fertilizers in the material list', '物料中无肥料')} />}</Async>
    </Panel>
    <Panel title={L('Recipe Nutrient Content', '配方营养成分')} style={{ marginTop: 14 }} right={recipes.data && <Select ariaLabel={L('Recipe', '配方')} value={rid} onChange={setRid} options={recipes.data.rows.map((r: any) => ({ value: String(r.id), label: r.code + ' · ' + r.name }))} />}>
      {rid ? <RecipeAnalysis id={rid} /> : <Empty />}
    </Panel>
    {form && <ResourceForm title={L('Composition', '成分') + ' · ' + form.code} path={'/fertigation/fertilizers/' + form.id + '/composition'} method="PUT" fields={fields} initial={form} onClose={() => setForm(null)} onSaved={() => q.reload()} />}
  </>;
}

function RecipeAnalysis({ id }: { id: string }) {
  const { L } = useApp();
  const q = useApi<any>('/fertigation/recipe-analysis/' + id, { deps: [id] });
  return <Async q={q}>{(x) => {
    const max = Math.max.apply(null, MACRO.map((e) => x.ppm[e] || 0).concat([1]));
    return <>
      {x.warnings.map((w: any, i: number) => <p key={i} className="warn-note" style={{ marginTop: 0 }}><AlertTriangle size={14} style={{ verticalAlign: -2 }} /> {w.message}</p>)}
      <div className="grid" style={{ gridTemplateColumns: 'minmax(0,1.2fr) minmax(0,1fr)', alignItems: 'start' }}>
        <div>
          <h4 style={{ margin: '0 0 6px' }}>{L('Supply solution (mg/L)', '供液浓度 (mg/L)')}</h4>
          {MACRO.map((e) => <div className="list-row" key={e}><span style={{ width: 64 }}>{EL_LABEL[e]}</span><Bar value={x.ppm[e]} max={max} color={e === 'n_no3' || e === 'n_nh4' ? 'var(--s1)' : e === 'k' ? 'var(--s2)' : e === 'ca' ? 'var(--s3)' : 'var(--s4)'} /><b style={{ width: 70, textAlign: 'right' }}>{num(x.ppm[e], 1)}</b></div>)}
          <div className="list-row"><span style={{ flex: 1 }} className="dim">{L('Micronutrients', '微量元素')}</span><span style={{ fontSize: 12.5 }}>{MICRO.map((e) => EL_LABEL[e] + ' ' + num(x.ppm[e], e === 'mo' || e === 'cu' ? 3 : 2)).join(' · ')}</span></div>
        </div>
        <div>
          <dl className="kv">
            <dt>{L('Total N', '总氮')}</dt><dd><b>{num(x.n_total, 1)}</b> mg/L</dd>
            <dt>{L('NH₄ share of N', '铵态氮占比')}</dt><dd>{x.nh4_share_pct === null ? '—' : num(x.nh4_share_pct, 1) + ' %'}</dd>
            <dt>K : Ca</dt><dd>{x.k_ca_ratio === null ? '—' : num(x.k_ca_ratio, 2)}</dd>
            <dt>{L('Target EC / pH', '目标 EC / pH')}</dt><dd>{num(x.recipe.target_ec, 2)} mS/cm · pH {num(x.recipe.target_ph, 1)}</dd>
            <dt>{L('Stock', '母液')}</dt><dd>1:{x.recipe.conc_factor}{Number(x.recipe.ab_ratio) !== 1 ? ' · B × ' + num(x.recipe.ab_ratio, 2) : ''}</dd>
          </dl>
          <p className="dim" style={{ fontSize: 12.5 }}>{x.note}</p>
        </div>
      </div>
      <Table rows={x.items} rowKey={(r: any, i: number) => r.tank + r.material_id + ':' + i} columns={[
        { key: 'tank', label: L('Tank', '罐'), render: (r: any) => r.tank === 'acid' ? L('Acid', '酸') : r.tank },
        { key: 'code', label: L('Product', '产品'), render: (r: any) => <span><b>{r.code}</b> <span className="dim">{r.name}</span></span> },
        { key: 'amount_per_l', label: L('Per L of stock', '每升母液'), num: true, render: (r: any) => num(r.amount_per_l, 1) + (r.unit === 'L' || r.unit === 'mL' ? ' mL' : ' g') },
        { key: 'adds', label: L('Adds to supply (mg/L)', '供液中贡献 (mg/L)'), render: (r: any) => !r.comp ? <Pill status="warning" label={L('No composition', '无成分')} /> : r.tank === 'acid' ? <span className="dim">{L('dosed to pH', '按pH加注')}</span> : <span style={{ fontSize: 12.5 }}>{ELEMENTS.filter((e) => Number(r[e]) > 0).map((e) => EL_LABEL[e] + ' ' + num(r.kg_per_l_stock * Number(r[e]) / 100 * 1e6 / x.recipe.conc_factor * (r.tank === 'B' ? Number(x.recipe.ab_ratio) : 1), e === 'mo' || e === 'cu' || e === 'zn' || e === 'b' ? 2 : 1)).join(' · ')}</span> }
      ]} />
    </>;
  }}</Async>;
}

/* ---------------------------------------------------------------- stock-solution preparation */
export function MixesTab() {
  const { L, can } = useApp();
  const q = useApi<any>('/fertigation/mixes');
  const [open, setOpen] = useState(false); const [show, setShow] = useState<any>(null);
  return <Panel title={L('Stock Solution Preparation', '母液配制记录')} right={can('irrigation:write') && <Btn size="sm" icon={<Plus size={14} />} onClick={() => setOpen(true)}>{L('Record a mix', '记录配制')}</Btn>}>
    <p className="dim" style={{ marginTop: 0, fontSize: 12.5 }}>{L('Records what went into each stock tank and which lots were used. Fertilizer stock is booked by the dosed runs, not here.', '记录每罐母液的投料及批号。肥料库存由施肥灌溉按用量扣减，此处不扣库存。')}</p>
    <Async q={q}>{(x) => <Table rows={x.rows} onRowClick={(r: any) => setShow(r.id)} columns={[
      { key: 'mix_no', label: L('Mix', '编号'), render: (r: any) => <b>{r.mix_no}</b> },
      { key: 'mixed_at', label: L('Mixed', '配制时间'), render: (r: any) => dt(r.mixed_at) },
      { key: 'recipe_code', label: L('Recipe', '配方'), render: (r: any) => <span>{r.recipe_code} <span className="dim">{r.recipe_name}</span></span> },
      { key: 'tank', label: L('Tank', '罐'), render: (r: any) => r.tank === 'acid' ? L('Acid', '酸') : r.tank },
      { key: 'volume_l', label: L('Volume (L)', '体积 (L)'), num: true, render: (r: any) => num(r.volume_l) },
      { key: 'line_count', label: L('Products', '产品数'), num: true },
      { key: 'stock_ec', label: L('Stock EC', '母液EC'), num: true, render: (r: any) => r.stock_ec === null ? '—' : num(r.stock_ec, 1) },
      { key: 'employee_name', label: L('By', '配制人'), render: (r: any) => r.employee_name || '—' },
      { key: 'notes', label: L('Notes', '备注'), render: (r: any) => <span className="dim">{r.notes || ''}</span> }
    ]} empty={L('No stock solutions recorded', '暂无配制记录')} />}</Async>
    {open && <MixForm onClose={() => setOpen(false)} onDone={() => q.reload()} />}
    {show && <MixDetail id={show} onClose={() => setShow(null)} />}
  </Panel>;
}

function MixDetail({ id, onClose }: { id: any; onClose: () => void }) {
  const { L } = useApp();
  const q = useApi<any>('/fertigation/mixes/' + id);
  return <Modal title={L('Stock solution', '母液') + (q.data ? ' · ' + q.data.mix_no : '')} onClose={onClose} footer={<Btn onClick={onClose}>{L('Close', '关闭')}</Btn>}>
    <Async q={q}>{(x) => <>
      <dl className="kv"><dt>{L('Recipe', '配方')}</dt><dd>{x.recipe_code} · {x.recipe_name}</dd><dt>{L('Tank / volume', '罐 / 体积')}</dt><dd>{x.tank} · {num(x.volume_l)} L</dd><dt>{L('Mixed', '配制时间')}</dt><dd>{dt(x.mixed_at)}{x.employee_name ? ' · ' + x.employee_name : ''}</dd><dt>{L('Stock EC / pH', '母液 EC / pH')}</dt><dd>{x.stock_ec === null ? '—' : num(x.stock_ec, 1)} / {x.stock_ph === null ? '—' : num(x.stock_ph, 1)}</dd></dl>
      <Table rows={x.lines} columns={[{ key: 'code', label: L('Product', '产品'), render: (r: any) => <span><b>{r.code}</b> <span className="dim">{r.name}</span></span> }, { key: 'quantity', label: L('Quantity', '数量'), num: true, render: (r: any) => num(r.quantity, 2) + ' ' + r.unit }, { key: 'lot_no', label: L('Lot', '批号'), render: (r: any) => r.lot_no || '—' }]} />
    </>}</Async>
  </Modal>;
}

function MixForm({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const { L, toast } = useApp();
  const recipes = useApi<any>('/fertigation/recipes?status=active');
  const emps = useApi<any>('/employees?pageSize=200');
  const [rid, setRid] = useState(''); const [tank, setTank] = useState('A'); const [vol, setVol] = useState('1000');
  const [at, setAt] = useState(today() + 'T' + new Date().toTimeString().slice(0, 5)); const [emp, setEmp] = useState(''); const [ec, setEc] = useState(''); const [ph, setPh] = useState(''); const [notes, setNotes] = useState('');
  const [lines, setLines] = useState<Record<number, { qty: string; lot: string }>>({});
  const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  const plan = useApi<any>(rid && Number(vol) > 0 ? '/fertigation/mix-plan?recipe_id=' + rid + '&tank=' + tank + '&volume_l=' + vol : null, { deps: [rid, tank, vol] });
  useEffect(() => { if (!plan.data) return; const o: Record<number, { qty: string; lot: string }> = {}; plan.data.rows.forEach((r: any) => { const lot = r.lots.filter((l: any) => !l.expired)[0]; o[r.material_id] = { qty: String(r.quantity), lot: lot ? lot.lot_no : '' }; }); setLines(o); }, [plan.data]);
  const save = async () => {
    if (!rid) { setErr(L('Choose a recipe', '请选择配方')); return; }
    setBusy(true); setErr('');
    try {
      const r = await api('/fertigation/mixes', { method: 'POST', body: { recipe_id: Number(rid), tank, volume_l: Number(vol), mixed_at: at.replace('T', ' '), employee_id: emp ? Number(emp) : null, stock_ec: ec === '' ? null : Number(ec), stock_ph: ph === '' ? null : Number(ph), notes: notes || null, lines: Object.keys(lines).map((k) => ({ material_id: Number(k), quantity: lines[Number(k)].qty === '' ? null : Number(lines[Number(k)].qty), lot_no: lines[Number(k)].lot || null })) } });
      toast(L('Recorded ', '已记录 ') + r.mix_no, 'success'); onDone(); onClose();
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  return <Modal wide title={L('Record a stock solution', '记录母液配制')} onClose={onClose} footer={<><span className="down" style={{ flex: 1, fontSize: 13 }}>{err}</span><Btn onClick={onClose}>{L('Cancel', '取消')}</Btn><Btn kind="primary" busy={busy} disabled={!rid} onClick={save}>{L('Save', '保存')}</Btn></>}>
    <div className="form-grid">
      <div className="field full"><label>{L('Recipe', '配方')} *</label><Select value={rid} onChange={setRid} options={[{ value: '', label: L('— select —', '— 请选择 —') }].concat(recipes.data ? recipes.data.rows.map((r: any) => ({ value: String(r.id), label: r.code + ' · ' + r.name })) : [])} /></div>
      <div className="field"><label>{L('Tank', '罐')}</label><Select value={tank} onChange={setTank} options={[{ value: 'A', label: 'A' }, { value: 'B', label: 'B' }, { value: 'acid', label: L('Acid', '酸') }]} /></div>
      <div className="field"><label>{L('Volume (L)', '体积 (L)')}</label><input className="input" type="number" min={1} value={vol} onChange={(e) => setVol(e.target.value)} /></div>
      <div className="field"><label>{L('Mixed at', '配制时间')}</label><input className="input" type="datetime-local" value={at} onChange={(e) => setAt(e.target.value)} /></div>
      <div className="field"><label>{L('Mixed by', '配制人')}</label><Select value={emp} onChange={setEmp} options={[{ value: '', label: '—' }].concat(emps.data ? emps.data.rows.map((r: any) => ({ value: String(r.id), label: r.name })) : [])} /></div>
      <div className="field"><label>{L('Stock EC (mS/cm)', '母液 EC (mS/cm)')}</label><input className="input" type="number" step="0.1" value={ec} onChange={(e) => setEc(e.target.value)} /></div>
      <div className="field"><label>{L('Stock pH', '母液 pH')}</label><input className="input" type="number" step="0.1" value={ph} onChange={(e) => setPh(e.target.value)} /></div>
      <div className="field full"><label>{L('Notes', '备注')}</label><input className="input" value={notes} onChange={(e) => setNotes(e.target.value)} /></div>
    </div>
    <h4 style={{ margin: '12px 0 6px' }}>{L('Products for this tank', '本罐投料')}</h4>
    {!rid ? <Empty>{L('Choose a recipe', '请选择配方')}</Empty> : <Async q={plan}>{(p) => !p.rows.length ? <Empty>{L('The recipe has nothing in this tank', '配方中此罐无投料')}</Empty> : <Table rows={p.rows} rowKey={(r: any) => r.material_id} columns={[
      { key: 'code', label: L('Product', '产品'), render: (r: any) => <span><b>{r.code}</b> <span className="dim">{r.name}</span></span> },
      { key: 'quantity', label: L('Recipe amount', '配方用量'), num: true, render: (r: any) => num(r.quantity, 2) + ' ' + r.unit },
      { key: 'qty', label: L('Weighed', '实际称量'), render: (r: any) => <input className="input" style={{ width: 100 }} type="number" step="0.01" value={lines[r.material_id] ? lines[r.material_id].qty : ''} onChange={(e) => setLines(Object.assign({}, lines, { [r.material_id]: Object.assign({}, lines[r.material_id], { qty: e.target.value }) }))} /> },
      { key: 'lot', label: L('Lot (first expiry first)', '批号（先到期先用）'), render: (r: any) => <Select ariaLabel={L('Lot', '批号')} value={lines[r.material_id] ? lines[r.material_id].lot : ''} onChange={(v) => setLines(Object.assign({}, lines, { [r.material_id]: Object.assign({}, lines[r.material_id], { lot: v }) }))} options={[{ value: '', label: '—' }].concat(r.lots.map((l: any) => ({ value: l.lot_no, label: (l.lot_no || L('no lot', '无批号')) + ' · ' + num(l.qty, 1) + (l.expiry_date ? ' · ' + l.expiry_date : '') + (l.expired ? ' · ' + L('EXPIRED', '已过期') : '') })))} /> },
      { key: 'short', label: '', render: (r: any) => r.short ? <Pill status="short" label={L('Short of stock', '库存不足')} /> : null }
    ]} />}</Async>}
  </Modal>;
}

/* ---------------------------------------------------------------- nutrient analyses */
export function AnalysesTab() {
  const { L, lang, can } = useApp();
  const [type, setType] = useState('');
  const q = useApi<any>('/nutrient-analyses' + (type ? '?sample_type=' + type : ''), { deps: [type] });
  const [form, setForm] = useState<any>(null); const [del, setDel] = useState<any>(null);
  const w = can('irrigation:write');
  const base: FieldDef[] = [
    { name: 'sampled_on', label: L('Sampled on', '采样日期'), type: 'date', required: true },
    { name: 'sample_type', label: L('Sample', '样品'), type: 'select', required: true, options: Object.keys(SAMPLE).map((k) => ({ value: k, label: pick(SAMPLE, k, lang) })) },
    { name: 'greenhouse_id', label: L('Greenhouse', '温室'), type: 'select', optionsFrom: { path: '/greenhouses?pageSize=100', label: (r) => r.code + ' · ' + r.name } },
    { name: 'zone_id', label: L('Zone', '区域'), type: 'select', optionsFrom: { path: '/zones?pageSize=200&zone_type=production', label: (r) => r.greenhouse_code + '/' + r.code } },
    { name: 'recipe_id', label: L('Compare with recipe', '对比配方'), type: 'select', optionsFrom: { path: '/fertigation/recipes', label: (r) => r.code }, showIf: (v) => v.sample_type !== 'water' && v.sample_type !== 'leaf' },
    { name: 'lab', label: L('Laboratory', '检测机构') },
    { name: 'ec', label: 'EC (mS/cm)', type: 'number', step: '0.01' }, { name: 'ph', label: 'pH', type: 'number', step: '0.01' }
  ];
  const fields: FieldDef[] = base.concat(ANALYTES.map((e): FieldDef => ({ name: e, label: EL_LABEL[e], type: 'number', step: '0.001', hint: e === 'n_no3' ? ((v: any) => v.sample_type === 'leaf' ? L('Leaf: % of dry matter', '叶片：占干物质 %') : 'mg/L') : undefined })), [{ name: 'notes', label: L('Notes', '备注'), full: true }]);
  return <Panel title={L('Nutrient Analyses', '营养分析')} right={<><Select ariaLabel={L('Sample', '样品')} value={type} onChange={setType} options={[{ value: '', label: L('All samples', '全部样品') }].concat(Object.keys(SAMPLE).map((k) => ({ value: k, label: pick(SAMPLE, k, lang) })))} />{w && <Btn size="sm" icon={<Plus size={14} />} onClick={() => setForm({ sampled_on: today(), sample_type: 'drain' })}>{L('Add result', '录入结果')}</Btn>}</>}>
    <p className="dim" style={{ marginTop: 0, fontSize: 12.5 }}>{L('Supply and drain samples are compared with the recipe content (supply 80–130 %, drain 60–200 %); leaf samples with general sufficiency ranges; source water with Na, Cl and EC limits. A low result raises an alert.', '供液、回液样品与配方含量对比（供液 80–130%，回液 60–200%）；叶片按一般适宜范围；水源按 Na、Cl、EC 限值。结果偏低时发出告警。')}</p>
    <Async q={q}>{(x) => <Table rows={x.rows} columns={[
      { key: 'analysis_no', label: L('No.', '编号'), render: (r: any) => <b>{r.analysis_no}</b> },
      { key: 'sampled_on', label: L('Sampled', '采样'), render: (r: any) => d(r.sampled_on) },
      { key: 'sample_type', label: L('Sample', '样品'), render: (r: any) => pick(SAMPLE, r.sample_type, lang) },
      { key: 'where', label: L('Where', '位置'), render: (r: any) => (r.greenhouse_code || '—') + (r.zone_code ? '/' + r.zone_code : '') },
      { key: 'recipe_code', label: L('Recipe', '配方'), render: (r: any) => r.recipe_code || '—' },
      { key: 'ec', label: 'EC', num: true, render: (r: any) => r.ec === null ? '—' : num(r.ec, 2) },
      { key: 'npk', label: 'NO₃-N / P / K / Ca / Mg', render: (r: any) => <span style={{ fontSize: 12.5 }}>{['n_no3', 'p', 'k', 'ca', 'mg'].map((e) => r[e] === null ? '—' : num(r[e], r.sample_type === 'leaf' ? 2 : 0)).join(' / ')}</span> },
      { key: 'flags', label: L('Assessment', '评估'), render: (r: any) => <Flags flags={r.flags} /> },
      { key: 'a', label: '', render: (r: any) => w && <span className="actions"><button className="act" title={L('Edit', '编辑')} onClick={() => setForm(r)}><Pencil size={15} /></button><button className="act del" title={L('Delete', '删除')} onClick={() => setDel(r)}><Trash2 size={15} /></button></span> }
    ]} empty={L('No analyses recorded', '暂无分析记录')} />}</Async>
    {form && <ResourceForm title={L('Nutrient Analysis', '营养分析')} path="/nutrient-analyses" id={form.id} fields={form.id ? fields.filter((f) => f.name !== 'sample_type') : fields} initial={Object.assign({}, form, { sampled_on: form.sampled_on ? d(form.sampled_on) : today() })} onClose={() => setForm(null)} onSaved={() => q.reload()} />}
    {del && <Confirm danger title={L('Delete analysis', '删除分析')} message={del.analysis_no} onConfirm={async () => { await api('/nutrient-analyses/' + del.id, { method: 'DELETE' }); q.reload(); }} onClose={() => setDel(null)} />}
  </Panel>;
}

/* ---------------------------------------------------------------- nutrient- and water-use efficiency */
export function EfficiencyTab() {
  const { L } = useApp();
  const [days, setDays] = useState('90');
  const q = useApi<any>('/fertigation/efficiency?from=' + addDays(today(), -Number(days) + 1) + '&to=' + today(), { deps: [days] });
  return <Async q={q}>{(x) => <>
    <div className="row" style={{ marginBottom: 10 }}><span className="dim">{x.from} – {x.to}</span><div className="spacer" /><Range days={days} onChange={setDays} /></div>
    <Panel title={L('Nutrient & Water Use Efficiency', '养分与水分利用效率')}>
      <Table rows={x.rows} rowKey={(r: any) => r.greenhouse_id} columns={[
        { key: 'code', label: L('Greenhouse', '温室'), render: (r: any) => <b>{r.code}</b> },
        { key: 'runs', label: L('Runs (dosed)', '灌溉（施肥）'), num: true, render: (r: any) => r.runs + ' (' + r.dosed_runs + ')' },
        { key: 'water_m3', label: L('Water (m³)', '用水 (m³)'), num: true, render: (r: any) => num(r.water_m3, 1) },
        { key: 'n_kg', label: 'N (kg)', num: true, render: (r: any) => r.dosed_runs ? num(r.n_kg, 1) : <span className="muted">—</span> },
        { key: 'p_kg', label: 'P (kg)', num: true, render: (r: any) => r.dosed_runs ? num(r.p_kg, 1) : <span className="muted">—</span> },
        { key: 'k_kg', label: 'K (kg)', num: true, render: (r: any) => r.dosed_runs ? num(r.k_kg, 1) : <span className="muted">—</span> },
        { key: 'ca_kg', label: 'Ca (kg)', num: true, render: (r: any) => r.dosed_runs ? num(r.ca_kg, 1) : <span className="muted">—</span> },
        { key: 'yield_kg', label: L('Yield (kg)', '产量 (kg)'), num: true, render: (r: any) => num(r.yield_kg) },
        { key: 'yield_per_kg_n', label: L('kg yield / kg N', 'kg产量/kg氮'), num: true, render: (r: any) => r.yield_per_kg_n === null ? '—' : <b>{num(r.yield_per_kg_n)}</b> },
        { key: 'g_n_per_kg', label: L('g N / kg', 'g氮/kg'), num: true, render: (r: any) => r.g_n_per_kg === null ? '—' : num(r.g_n_per_kg, 2) },
        { key: 'water_l_per_kg', label: L('L water / kg', 'L水/kg'), num: true, render: (r: any) => r.water_l_per_kg === null ? '—' : <b>{num(r.water_l_per_kg, 1)}</b> }
      ]} />
      {x.rows.some((r: any) => r.plain_runs > 0 && !r.dosed_runs) && <p className="warn-note">{L('Some greenhouses use fixed A/B volumes without a recipe: their water is counted but their nutrients are not.', '部分温室按固定 A/B 体积施肥、未关联配方：计入用水，不计养分。')}</p>}
      <p className="dim" style={{ fontSize: 12.5, marginBottom: 0 }}>{x.note}</p>
    </Panel>
    <div className="grid mt" style={{ gridTemplateColumns: 'minmax(0,1fr) minmax(0,1fr)' }}>
      <Panel title={L('Water per kg harvested (L)', '每kg产量用水 (L)')} right={<Src source="simulated" />}><BarChart x={x.rows.map((r: any) => r.code)} series={[{ name: L('L/kg', 'L/kg'), color: 'var(--s1)', values: x.rows.map((r: any) => r.water_l_per_kg) }]} unit="L" digits={1} height={200} /></Panel>
      <Panel title={L('Nutrients applied (kg)', '施用养分 (kg)')} right={<Src source="simulated" />}><BarChart stacked x={x.rows.map((r: any) => r.code)} series={[{ name: 'N', color: 'var(--s1)', values: x.rows.map((r: any) => r.n_kg) }, { name: 'P', color: 'var(--s2)', values: x.rows.map((r: any) => r.p_kg) }, { name: 'K', color: 'var(--s3)', values: x.rows.map((r: any) => r.k_kg) }, { name: 'Ca', color: 'var(--s4)', values: x.rows.map((r: any) => r.ca_kg) }, { name: 'Mg', color: 'var(--s5)', values: x.rows.map((r: any) => r.mg_kg) }]} unit="kg" digits={1} height={200} /></Panel>
    </div>
  </>}</Async>;
}

/* ---------------------------------------------------------------- substrate & root zone page */
const LIVE: [string, string, string, number][] = [['soil_moisture', 'Moisture', '湿度', 0], ['root_temperature', 'Root temperature', '根区温度', 1], ['supply_ec', 'Supply EC', '供液 EC', 2], ['drain_ec', 'Drain EC', '回液 EC', 2], ['supply_ph', 'Supply pH', '供液 pH', 1], ['drain_ph', 'Drain pH', '回液 pH', 1]];
export function RootZoneTab({ gid }: { gid: any }) {
  const { L, lang, can } = useApp();
  const q = useApi<any>(gid ? '/substrate/overview?greenhouse_id=' + gid : null, { deps: [gid], refreshMs: 60000 });
  const [replace, setReplace] = useState<number[] | null>(null);
  return <Async q={q}>{(x) => {
    const live = x.zones[0] ? x.zones[0].live : {};
    return <>
      <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', marginBottom: 14 }}>
        {LIVE.map(([m, en, zh, dg]) => <div className="tile" key={m}><div className="dim" style={{ fontSize: 12.5 }}>{L(en, zh)}</div><div style={{ marginTop: 4 }}>{live[m] ? <span><b style={{ fontSize: 20 }}>{num(live[m].value, dg)}</b> <span className="dim">{live[m].unit}</span> <Src source={live[m].source} /></span> : <span className="muted">—</span>}</div></div>)}
      </div>
      {(x.drain_meter || []).length > 0 && <Panel title={L('Drain % from the drain meter (last 14 days)', '回液计量器回液率（近 14 天）')} style={{ marginBottom: 14 }}><Table rows={x.drain_meter} rowKey={(r: any) => r.day} columns={[{ key: 'day', label: L('Day', '日期') }, { key: 'water_l', label: L('Irrigation water (L)', '灌溉水量 (L)'), num: true, render: (r: any) => num(r.water_l, 0) }, { key: 'drain_l', label: L('Drain (L)', '回液 (L)'), num: true, render: (r: any) => num(r.drain_l, 0) }, { key: 'drain_pct', label: L('Drain %', '回液率'), num: true, render: (r: any) => r.drain_pct === null ? '—' : <span className={r.flag === 'ok' ? '' : 'down'}>{num(r.drain_pct, 1)}%</span> }]} /><p className='dim' style={{ fontSize: 12, marginBottom: 0 }}>{L('Target ', '目标 ')}{x.limits.drain_min}–{x.limits.drain_max}%. {L('Measured by a drain meter (metric drain_volume or drain_flow); drain-cup checks below remain the per-zone reference.', '由回液计量器测得（指标 drain_volume 或 drain_flow）；下方接液杯检查仍为各区参考。')}</p></Panel>}
      {x.due.length > 0 && <Panel title={L('Substrate Replacement', '基质更换')} style={{ marginBottom: 14 }} right={can('greenhouse:write') && <Btn size="sm" icon={<RefreshCw size={14} />} onClick={() => setReplace(x.due.map((b: any) => b.id))}>{L('Replace…', '更换…')}</Btn>}>
        <div className="row wrap" style={{ gap: 6 }}>{x.due.map((b: any) => <span key={b.id} title={b.type + ' · ' + b.age_days + ' / ' + b.lifespan_days + L(' days', ' 天')}><Pill status={b.overdue ? 'overdue' : 'attention'} label={b.code + ' · ' + b.age_days + 'd'} /></span>)}</div>
        <p className="dim" style={{ fontSize: 12.5, marginBottom: 0 }}>{L('Red: past its service life; amber: within 60 days of it. Beds still holding a crop are replaced after the crop ends.', '红色：已超过使用寿命；黄色：60 天内到期。仍有作物的畦需待作物结束后更换。')}</p>
      </Panel>}
      <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(360px, 1fr))', alignItems: 'start' }}>
        {x.zones.map((z: any) => <Panel key={z.zone_id} title={<span>{z.code} <span className="dim" style={{ fontWeight: 400 }}>{z.name}</span></span>} right={<span className="row" style={{ gap: 6 }}>{z.irrigation_method && <Pill status="info" label={pick(IRRIGATION_METHODS, z.irrigation_method, lang)} />}{z.last_check && z.last_check.flags.length ? <Pill status="warning" label={L('Check', '注意')} /> : z.last_check ? <Pill status="ok" /> : null}</span>}>
          <dl className="kv">
            <dt>{L('Media', '基质')}</dt><dd>{z.media.map((m: any) => m.name + (z.media.length > 1 ? ' (' + m.beds + ')' : '')).join(', ') || '—'} · {z.beds} {L('beds', '畦')}</dd>
            {z.lifespan_days && z.oldest_days !== null ? <><dt>{L('Oldest medium', '最旧基质')}</dt><dd><div className="row" style={{ gap: 8 }}><Bar value={z.oldest_days || 0} max={z.lifespan_days} color={z.replacement_due ? 'var(--critical)' : z.replacement_soon ? 'var(--warning)' : 'var(--s1)'} /><span style={{ whiteSpace: 'nowrap' }}>{z.oldest_days === null ? '—' : num(z.oldest_days)} / {num(z.lifespan_days)} {L('d', '天')}</span></div></dd></> : null}
            <dt>{L('Last drain check', '最近回液检测')}</dt><dd>{z.last_check ? <>{dt(z.last_check.checked_at)} · {L('drain', '回液率')} <b>{z.last_check.drain_pct === null ? '—' : num(z.last_check.drain_pct, 1) + '%'}</b> · EC {num(z.last_check.supply_ec, 1)} → <b>{num(z.last_check.drain_ec, 1)}</b></> : <span className="muted">{L('none in 30 days', '30 天内无')}</span>}</dd>
            {z.checks_30d > 0 && <><dt>{L('30-day average', '30 天平均')}</dt><dd>{L('drain', '回液率')} {num(z.drain_pct_avg, 1)}% ({x.limits.drain_min}–{x.limits.drain_max}%) · ΔEC {num(z.ec_rise_avg, 2)}</dd></>}
            {z.last_soil_test && <><dt>{L('Soil test', '土壤检测')}</dt><dd>{z.last_soil_test.test_no} · {d(z.last_soil_test.sampled_on)} · pH {num(z.last_soil_test.ph, 1)} · ECe {num(z.last_soil_test.ec_e, 1)}</dd></>}
          </dl>
          {z.last_check && z.last_check.flags.length > 0 && <div className="warn-note" style={{ fontSize: 12.5 }}>{z.last_check.flags.map((f: any) => <div key={f.key}>{f.message}</div>)}</div>}
          {z.last_soil_test && z.last_soil_test.flags.length > 0 && <div className="dim" style={{ fontSize: 12.5, marginTop: 4 }}>{z.last_soil_test.flags.map((f: any) => f.message).join(' · ')}</div>}
          {z.trend.length > 1 && <div className="row" style={{ marginTop: 8, fontSize: 12.5 }}><span className="dim">EC (mS/cm)</span><div className="spacer" /><Legend items={[{ name: L('Supply', '供液'), color: 'var(--s1)' }, { name: L('Drain', '回液'), color: 'var(--s3)' }]} /></div>}
          {z.trend.length > 1 && <LineChart height={130} markers x={z.trend.map((t: any) => t.at)} xFormat={(s) => String(s).slice(5, 10)} digits={2} series={[{ name: L('Supply EC', '供液 EC'), color: 'var(--s1)', values: z.trend.map((t: any) => t.supply_ec) }, { name: L('Drain EC', '回液 EC'), color: 'var(--s3)', values: z.trend.map((t: any) => t.drain_ec) }]} />}
        </Panel>)}
      </div>
      {!x.zones.length && <Empty>{L('No production zones', '无生产区域')}</Empty>}
      {replace && <ReplaceForm gid={gid} beds={x.beds} preselect={replace} onClose={() => setReplace(null)} onDone={() => q.reload()} />}
    </>;
  }}</Async>;
}

function ReplaceForm({ gid, beds, preselect, onClose, onDone }: { gid: any; beds: any[]; preselect: number[]; onClose: () => void; onDone: () => void }) {
  const { L, lang, toast } = useApp();
  const types = useApi<any>('/substrate-types?status=active&pageSize=100');
  const [pickIds, setPick] = useState<number[]>(preselect); const [tid, setTid] = useState(''); const [on, setOn] = useState(today()); const [reason, setReason] = useState('end_of_life'); const [cost, setCost] = useState(''); const [notes, setNotes] = useState('');
  const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  const held = (id: number) => { const b = beds.filter((x: any) => x.id === id)[0]; return !!(b && b.current_batch_no); };
  useEffect(() => { setPick(preselect.filter((id) => !held(id))); }, []);
  const toggle = (id: number) => { if (held(id)) return; setPick(pickIds.indexOf(id) >= 0 ? pickIds.filter((x) => x !== id) : pickIds.concat([id])); };
  const save = async () => {
    setBusy(true); setErr('');
    try { const r = await api('/substrate/changes', { method: 'POST', body: { bed_ids: pickIds, new_type_id: tid ? Number(tid) : null, changed_on: on, reason, cost: cost === '' ? null : Number(cost), notes: notes || null } }); toast(L('Substrate replaced in ', '已更换基质：') + r.beds + L(' bed(s)', ' 个畦'), 'success'); onDone(); onClose(); } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  return <Modal wide title={L('Replace substrate', '更换基质')} onClose={onClose} footer={<><span className="down" style={{ flex: 1, fontSize: 13 }}>{err}</span><span className="dim" style={{ fontSize: 13 }}>{pickIds.length} {L('bed(s)', '个畦')}</span><Btn onClick={onClose}>{L('Cancel', '取消')}</Btn><Btn kind="primary" busy={busy} disabled={!pickIds.length || !tid} onClick={save}>{L('Save', '保存')}</Btn></>}>
    <div className="form-grid">
      <div className="field"><label>{L('New substrate', '新基质')} *</label><Select value={tid} onChange={setTid} options={[{ value: '', label: L('— select —', '— 请选择 —') }].concat(types.data ? types.data.rows.map((t: any) => ({ value: String(t.id), label: t.code + ' · ' + (lang === 'zh' && t.name_zh ? t.name_zh : t.name) })) : [])} /></div>
      <div className="field"><label>{L('Date', '日期')}</label><input className="input" type="date" max={today()} value={on} onChange={(e) => setOn(e.target.value)} /></div>
      <div className="field"><label>{L('Reason', '原因')}</label><Select value={reason} onChange={setReason} options={Object.keys(REASON).map((k) => ({ value: k, label: pick(REASON, k, lang) }))} /></div>
      <div className="field"><label>{L('Total cost', '总费用')}</label><input className="input" type="number" min={0} value={cost} onChange={(e) => setCost(e.target.value)} /></div>
      <div className="field full"><label>{L('Notes', '备注')}</label><input className="input" value={notes} onChange={(e) => setNotes(e.target.value)} /></div>
    </div>
    <h4 style={{ margin: '12px 0 6px' }}>{L('Beds', '种植畦')}</h4>
    <div className="row wrap" style={{ gap: 6, maxHeight: 200, overflow: 'auto' }}>{beds.map((b: any) => { const on2 = pickIds.indexOf(b.id) >= 0; const busy2 = !!b.current_batch_no; return <button key={b.id} type="button" disabled={busy2} onClick={() => toggle(b.id)} title={busy2 ? L('Holds batch ', '种有批次 ') + b.current_batch_no : (b.type_name || b.substrate || '') + (b.age_days !== null && b.age_days !== undefined ? ' · ' + b.age_days + L(' days', ' 天') : '')}
      style={{ padding: '4px 9px', borderRadius: 7, fontSize: 12.5, border: '1px solid ' + (on2 ? 'var(--primary-2)' : b.due ? 'var(--critical)' : 'var(--border)'), background: on2 ? 'var(--primary-2)' : 'transparent', color: on2 ? '#fff' : 'inherit', cursor: busy2 ? 'not-allowed' : 'pointer', opacity: busy2 ? 0.45 : 1 }}>{b.code}</button>; })}</div>
    <p className="dim" style={{ fontSize: 12.5, marginBottom: 0 }}>{L('Greyed beds still hold a crop; end the planting first. Red outline: past its service life.', '灰色畦仍有作物，需先结束定植。红框：已超过使用寿命。')}</p>
  </Modal>;
}

export function DrainChecksTab({ gid }: { gid: any }) {
  const { L, can, toast } = useApp();
  const q = useApi<any>(gid ? '/root-zone-checks?greenhouse_id=' + gid : null, { deps: [gid] });
  const [form, setForm] = useState<any>(null); const [del, setDel] = useState<any>(null);
  const w = can('irrigation:write');
  const fields: FieldDef[] = [
    { name: 'checked_at', label: L('Checked at', '检测时间'), type: 'datetime' },
    { name: 'zone_id', label: L('Zone', '区域'), type: 'select', optionsFrom: { path: '/zones?pageSize=100&greenhouse_id=' + gid, label: (r) => r.code + ' · ' + r.name } },
    { name: 'bed_id', label: L('Bed (drain cup)', '种植畦（回液杯）'), type: 'select', optionsFrom: { path: '/growing-beds?pageSize=300&greenhouse_id=' + gid, label: (r) => r.code } },
    { name: 'supply_ml', label: L('Supply (mL per dripper)', '供液量（mL/滴头）'), type: 'number' }, { name: 'drain_ml', label: L('Drain (mL)', '回液量 (mL)'), type: 'number' },
    { name: 'supply_ec', label: L('Supply EC', '供液 EC'), type: 'number', step: '0.01' }, { name: 'drain_ec', label: L('Drain EC', '回液 EC'), type: 'number', step: '0.01' },
    { name: 'supply_ph', label: L('Supply pH', '供液 pH'), type: 'number', step: '0.01' }, { name: 'drain_ph', label: L('Drain pH', '回液 pH'), type: 'number', step: '0.01' },
    { name: 'moisture_pct', label: L('Substrate moisture (%)', '基质湿度 (%)'), type: 'number' }, { name: 'root_temp_c', label: L('Root-zone temperature (°C)', '根区温度 (°C)'), type: 'number', step: '0.1' },
    { name: 'notes', label: L('Notes', '备注'), full: true }
  ];
  return <Async q={q}>{(x) => {
    const zones = Array.from(new Set(x.rows.map((r: any) => r.zone_code || '—'))).sort() as string[];
    const days = Array.from(new Set(x.rows.map((r: any) => String(r.checked_at).slice(0, 10)))).sort() as string[];
    const val = (z: string, dd: string) => { const r = x.rows.filter((c: any) => (c.zone_code || '—') === z && String(c.checked_at).slice(0, 10) === dd)[0]; return r ? r.drain_pct : null; };
    return <>
      {days.length > 1 && <Panel title={L('Drain % by zone', '各区回液率 (%)')} style={{ marginBottom: 14 }} right={<span className="row" style={{ gap: 14, fontSize: 12.5 }}><Legend items={zones.slice(0, 6).map((z, i) => ({ name: z, color: 'var(--s' + (i + 1) + ')' }))} /><span className="dim">{L('band', '目标区间')} {x.limits.drain_min}–{x.limits.drain_max}%</span></span>}>
        <LineChart height={190} x={days} xFormat={(s) => s.slice(5)} unit="%" yMin={0} series={zones.slice(0, 6).map((z, i) => ({ name: z, color: 'var(--s' + (i + 1) + ')', values: days.map((dd) => val(z, dd)), band: i === 0 ? { low: days.map(() => x.limits.drain_min), high: days.map(() => x.limits.drain_max) } : undefined }))} />
      </Panel>}
      <Panel title={L('Drain Checks', '回液检测')} right={w && <Btn size="sm" icon={<Plus size={14} />} onClick={() => setForm({ checked_at: today() + ' ' + new Date().toTimeString().slice(0, 5) })}>{L('Record check', '记录检测')}</Btn>}>
        <Table rows={x.rows} columns={[
          { key: 'checked_at', label: L('Checked', '时间'), render: (r: any) => dt(r.checked_at) },
          { key: 'where', label: L('Zone / bed', '区域/畦'), render: (r: any) => (r.zone_code || '—') + (r.bed_code ? ' · ' + r.bed_code : '') },
          { key: 'drain', label: L('Supply → drain (mL)', '供液→回液 (mL)'), num: true, render: (r: any) => r.supply_ml === null ? '—' : num(r.supply_ml) + ' → ' + num(r.drain_ml) },
          { key: 'drain_pct', label: L('Drain %', '回液率'), num: true, render: (r: any) => r.drain_pct === null ? '—' : <b className={r.drain_pct < x.limits.drain_min || r.drain_pct > x.limits.drain_max ? 'down' : ''}>{num(r.drain_pct, 1)}%</b> },
          { key: 'ec', label: L('EC supply → drain', 'EC 供→回'), num: true, render: (r: any) => r.supply_ec === null ? '—' : num(r.supply_ec, 2) + ' → ' + num(r.drain_ec, 2) },
          { key: 'ph', label: L('pH supply → drain', 'pH 供→回'), num: true, render: (r: any) => r.supply_ph === null ? '—' : num(r.supply_ph, 1) + ' → ' + num(r.drain_ph, 1) },
          { key: 'moisture_pct', label: L('Moisture', '湿度'), num: true, render: (r: any) => r.moisture_pct === null ? '—' : num(r.moisture_pct) + '%' },
          { key: 'root_temp_c', label: L('Root °C', '根温 °C'), num: true, render: (r: any) => r.root_temp_c === null ? '—' : num(r.root_temp_c, 1) },
          { key: 'flags', label: L('Assessment', '评估'), render: (r: any) => <Flags flags={r.flags} max={2} /> },
          { key: 'a', label: '', render: (r: any) => w && <button className="act del" title={L('Delete', '删除')} onClick={() => setDel(r)}><Trash2 size={15} /></button> }
        ]} empty={L('No drain checks recorded', '暂无回液检测')} />
      </Panel>
      {form && <ResourceForm title={L('Drain Check', '回液检测')} path="/root-zone-checks" fields={fields} initial={form} transform={(b) => Object.assign(b, { greenhouse_id: Number(gid) })} onClose={() => setForm(null)} onSaved={(r) => { q.reload(); if (r && r.flags && r.flags.length) toast(r.flags[0].message, 'info'); }} />}
      {del && <Confirm danger title={L('Delete check', '删除检测')} message={dt(del.checked_at)} onConfirm={async () => { await api('/root-zone-checks/' + del.id, { method: 'DELETE' }); q.reload(); }} onClose={() => setDel(null)} />}
    </>;
  }}</Async>;
}

export function SoilTestsTab({ gid }: { gid: any }) {
  const { L, can } = useApp();
  const q = useApi<any>(gid ? '/soil-tests?greenhouse_id=' + gid : null, { deps: [gid] });
  const [form, setForm] = useState<any>(null); const [del, setDel] = useState<any>(null);
  const w = can('irrigation:write');
  const n = (name: string, label: string, step = '0.1'): FieldDef => ({ name, label, type: 'number', step });
  const fields: FieldDef[] = [
    { name: 'sampled_on', label: L('Sampled on', '采样日期'), type: 'date', required: true },
    { name: 'zone_id', label: L('Zone', '区域'), type: 'select', optionsFrom: { path: '/zones?pageSize=100&greenhouse_id=' + gid, label: (r) => r.code + ' · ' + r.name } },
    { name: 'bed_id', label: L('Bed', '种植畦'), type: 'select', optionsFrom: { path: '/growing-beds?pageSize=300&greenhouse_id=' + gid, label: (r) => r.code + (r.substrate ? ' · ' + r.substrate : '') } },
    { name: 'lab', label: L('Laboratory', '检测机构') }, n('depth_cm', L('Depth (cm)', '深度 (cm)'), '1'), { name: 'texture', label: L('Texture', '质地') },
    n('ph', 'pH'), n('ec_e', L('ECe (dS/m, saturated paste)', 'ECe（dS/m，饱和浸提）'), '0.01'), n('om_pct', L('Organic matter (%)', '有机质 (%)')),
    n('n_mg_kg', 'N (mg/kg)', '1'), n('p_mg_kg', L('P available (mg/kg)', '有效磷 (mg/kg)'), '1'), n('k_mg_kg', L('K exchangeable (mg/kg)', '交换性钾 (mg/kg)'), '1'),
    n('ca_mg_kg', 'Ca (mg/kg)', '1'), n('mg_mg_kg', 'Mg (mg/kg)', '1'), n('na_mg_kg', 'Na (mg/kg)', '1'), n('cl_mg_kg', 'Cl (mg/kg)', '1'), n('cec', 'CEC (cmol/kg)'),
    { name: 'notes', label: L('Notes', '备注'), full: true }
  ];
  return <Panel title={L('Soil Tests', '土壤检测')} right={w && <Btn size="sm" icon={<Plus size={14} />} onClick={() => setForm({ sampled_on: today(), depth_cm: 20 })}>{L('Add test', '新增检测')}</Btn>}>
    <p className="dim" style={{ marginTop: 0, fontSize: 12.5 }}>{L('Flags: pH below 5.5 or above 7.8; ECe 2–4 dS/m slightly saline, 4 and above saline (an alert is raised); organic matter below 2 %; Na above 230 mg/kg; available P below 15 and exchangeable K below 100 mg/kg.', '标记：pH 低于 5.5 或高于 7.8；ECe 2–4 dS/m 轻度盐渍、≥4 盐渍（发出告警）；有机质低于 2%；Na 高于 230 mg/kg；有效磷低于 15、交换性钾低于 100 mg/kg。')}</p>
    <Async q={q}>{(x) => <Table rows={x.rows} columns={[
      { key: 'test_no', label: L('No.', '编号'), render: (r: any) => <b>{r.test_no}</b> },
      { key: 'sampled_on', label: L('Sampled', '采样'), render: (r: any) => d(r.sampled_on) },
      { key: 'where', label: L('Zone / bed', '区域/畦'), render: (r: any) => (r.zone_code || '—') + (r.bed_code ? ' · ' + r.bed_code : '') },
      { key: 'ph', label: 'pH', num: true, render: (r: any) => num(r.ph, 1) },
      { key: 'ec_e', label: 'ECe', num: true, render: (r: any) => r.ec_e === null ? '—' : <span className={Number(r.ec_e) >= 4 ? 'down' : ''}>{num(r.ec_e, 1)}</span> },
      { key: 'om_pct', label: L('OM %', '有机质%'), num: true, render: (r: any) => num(r.om_pct, 1) },
      { key: 'npk', label: 'N / P / K', num: true, render: (r: any) => [r.n_mg_kg, r.p_mg_kg, r.k_mg_kg].map((v) => v === null ? '—' : num(v)).join(' / ') },
      { key: 'na_mg_kg', label: 'Na', num: true, render: (r: any) => num(r.na_mg_kg) },
      { key: 'flags', label: L('Assessment', '评估'), render: (r: any) => <Flags flags={r.flags} /> },
      { key: 'a', label: '', render: (r: any) => w && <span className="actions"><button className="act" title={L('Edit', '编辑')} onClick={() => setForm(Object.assign({}, r, { sampled_on: d(r.sampled_on) }))}><Pencil size={15} /></button><button className="act del" title={L('Delete', '删除')} onClick={() => setDel(r)}><Trash2 size={15} /></button></span> }
    ]} empty={L('No soil tests for this greenhouse', '该温室暂无土壤检测')} />}</Async>
    {form && <ResourceForm title={L('Soil Test', '土壤检测')} path="/soil-tests" id={form.id} fields={fields} initial={form} transform={(b) => Object.assign(b, { greenhouse_id: Number(gid) })} onClose={() => setForm(null)} onSaved={() => q.reload()} />}
    {del && <Confirm danger title={L('Delete soil test', '删除土壤检测')} message={del.test_no} onConfirm={async () => { await api('/soil-tests/' + del.id, { method: 'DELETE' }); q.reload(); }} onClose={() => setDel(null)} />}
  </Panel>;
}

export function SubstratesTab({ gid }: { gid: any }) {
  const { L, lang, can } = useApp();
  const q = useApi<any>('/substrate-types?pageSize=100');
  const h = useApi<any>('/substrate/changes' + (gid ? '?greenhouse_id=' + gid : ''), { deps: [gid] });
  const [form, setForm] = useState<any>(null);
  const w = can('greenhouse:write');
  const fields: FieldDef[] = [
    { name: 'code', label: L('Code', '编码'), required: true }, { name: 'kind', label: L('Kind', '类型'), type: 'select', required: true, options: Object.keys(KIND).map((k) => ({ value: k, label: pick(KIND, k, lang) })) },
    { name: 'name', label: L('Name', '名称'), required: true }, { name: 'name_zh', label: L('Name (Chinese)', '中文名称') },
    { name: 'whc_pct', label: L('Water-holding capacity (% vol)', '持水量（体积%）'), type: 'number' }, { name: 'afp_pct', label: L('Air-filled porosity (% vol)', '通气孔隙度（体积%）'), type: 'number' },
    { name: 'ph_new', label: L('pH when new', '新基质 pH'), type: 'number', step: '0.1' }, { name: 'ec_new', label: L('EC when new (mS/cm)', '新基质 EC (mS/cm)'), type: 'number', step: '0.1' },
    { name: 'lifespan_days', label: L('Service life (days)', '使用寿命（天）'), type: 'number' }, { name: 'unit_cost', label: L('Unit cost', '单价'), type: 'number' }, { name: 'cost_unit', label: L('Per', '计价单位'), hint: L('e.g. slab, m³, bag', '如 条、m³、袋') },
    { name: 'status', label: L('Status', '状态'), type: 'select', options: [{ value: 'active', label: L('Active', '启用') }, { value: 'inactive', label: L('Inactive', '停用') }] },
    { name: 'notes', label: L('Notes', '备注'), full: true }
  ];
  return <>
    <Panel title={L('Growing Media', '栽培基质')} right={w && <Btn size="sm" icon={<Plus size={14} />} onClick={() => setForm({ kind: 'other', status: 'active' })}>{L('Add medium', '新增基质')}</Btn>}>
      <Async q={q}>{(x) => <Table rows={x.rows} columns={[
        { key: 'code', label: L('Code', '编码'), render: (r: any) => <b>{r.code}</b> },
        { key: 'name', label: L('Name', '名称'), render: (r: any) => lang === 'zh' && r.name_zh ? r.name_zh : r.name },
        { key: 'kind', label: L('Kind', '类型'), render: (r: any) => pick(KIND, r.kind, lang) },
        { key: 'whc_pct', label: L('WHC / AFP %', '持水/通气 %'), num: true, render: (r: any) => r.whc_pct === null ? '—' : num(r.whc_pct) + ' / ' + num(r.afp_pct) },
        { key: 'ph_new', label: L('pH / EC new', '新 pH / EC'), num: true, render: (r: any) => r.ph_new === null ? '—' : num(r.ph_new, 1) + ' / ' + num(r.ec_new, 1) },
        { key: 'lifespan_days', label: L('Life (days)', '寿命（天）'), num: true, render: (r: any) => r.lifespan_days ? num(r.lifespan_days) : '—' },
        { key: 'unit_cost', label: L('Cost', '单价'), num: true, render: (r: any) => r.unit_cost === null ? '—' : num(r.unit_cost, 2) + (r.cost_unit ? ' / ' + r.cost_unit : '') },
        { key: 'beds', label: L('Beds', '畦数'), num: true },
        { key: 'status', label: L('Status', '状态'), render: (r: any) => <Pill status={r.status} /> },
        { key: 'a', label: '', render: (r: any) => w && <button className="act" title={L('Edit', '编辑')} onClick={() => setForm(r)}><Pencil size={15} /></button> }
      ]} />}</Async>
    </Panel>
    <Panel title={L('Replacement History', '更换记录')} style={{ marginTop: 14 }}>
      <Async q={h}>{(x) => <Table rows={x.rows} columns={[
        { key: 'changed_on', label: L('Date', '日期'), render: (r: any) => d(r.changed_on) },
        { key: 'bed', label: L('Bed', '种植畦'), render: (r: any) => r.greenhouse_code + ' · ' + r.bed_code },
        { key: 'change', label: L('Change', '更换'), render: (r: any) => (r.old_type || '—') + ' → ' + r.new_type },
        { key: 'reason', label: L('Reason', '原因'), render: (r: any) => pick(REASON, r.reason, lang) },
        { key: 'cost', label: L('Cost', '费用'), num: true, render: (r: any) => r.cost === null ? '—' : num(r.cost, 2) },
        { key: 'notes', label: L('Notes', '备注'), render: (r: any) => <span className="dim">{r.notes || ''}</span> },
        { key: 'recorded_by_name', label: L('By', '记录人') }
      ]} empty={L('No substrate replaced yet', '暂无更换记录')} />}</Async>
    </Panel>
    {form && <ResourceForm title={L('Growing Medium', '栽培基质')} path="/substrate-types" id={form.id} fields={fields} initial={form} onClose={() => setForm(null)} onSaved={() => q.reload()} />}
  </>;
}

