import React, { useState } from 'react';
import { Zap, Sun, BatteryCharging, PlugZap, Gauge, Leaf, Coins, TrendingUp, Plus, Pencil, AlertTriangle } from 'lucide-react';
import { useApp } from '../lib/app';
import { useApi } from '../lib/api';
import { num, today, addDays } from '../lib/format';
import { Panel, Kpi, Async, Pill, Btn, Table, Select, Src, Bar, Empty } from './ui';
import { LineChart, BarChart, Donut, Legend, LineSeries } from './charts';
import { ResourceForm, FieldDef } from './ResourceForm';

/** Energy management (SRS 3.14): consumption by end use, solar & battery, peak demand, cost allocation, efficiency & forecast. */
export const USE: Record<string, [string, string, string]> = {
  heating: ['Heating', '加热', 'var(--s4)'], cooling: ['Cooling', '降温', 'var(--s1)'], lighting: ['Lighting', '补光', 'var(--s5)'],
  pumping: ['Water pumping', '水泵', 'var(--s2)'], air: ['Air handling & screens', '通风与遮阳', 'var(--s3)'], base: ['Base load', '基础负荷', 'var(--s7)']
};
const USES = Object.keys(USE);
const Range = ({ days, onChange }: { days: string; onChange: (v: string) => void }) => { const { L } = useApp(); return <Select ariaLabel={L('Period', '期间')} value={days} onChange={onChange} options={[['7', L('7 days', '7天')], ['30', L('30 days', '30天')], ['60', L('60 days', '60天')], ['90', L('90 days', '90天')], ['365', L('12 months', '12个月')]].map(([value, label]) => ({ value, label }))} />; };
const qs = (days: string) => 'from=' + addDays(today(), -Number(days) + 1) + '&to=' + today();
const Head = ({ from, to, days, setDays }: any) => <div className="row" style={{ marginBottom: 10 }}><span className="dim">{from} – {to}</span><div className="spacer" /><Range days={days} onChange={setDays} /></div>;

/* ---------------------------------------------------------------- consumption */
export function ConsumptionTab() {
  const { L, lang } = useApp();
  const [days, setDays] = useState('30');
  const q = useApi<any>('/energy/consumption?' + qs(days), { deps: [days] });
  const lbl = (u: string) => lang === 'zh' ? USE[u][1] : USE[u][0];
  return <Async q={q}>{(x) => {
    const top = x.by_use.slice().sort((a: any, b: any) => b.kwh - a.kwh)[0];
    return <>
      <Head from={x.from} to={x.to} days={days} setDays={setDays} />
      <div className="kpis">
        <Kpi icon={<Zap size={24} />} color="var(--s1)" label={L('Electricity used', '用电量')} value={num(x.total_kwh / 1000, 1)} unit="MWh" sub={<Src source="simulated" />} />
        <Kpi icon={<Gauge size={24} />} color="var(--s2)" label={L('Per day', '日均')} value={x.days_metered ? num(x.total_kwh / x.days_metered) : '—'} unit="kWh" />
        <Kpi icon={<TrendingUp size={24} />} color="var(--s4)" label={L('Largest end use', '最大用途')} value={top ? lbl(top.end_use) : '—'} sub={top ? <span className="dim">{num(top.pct, 1)} %</span> : undefined} />
        <Kpi icon={<Leaf size={24} />} color="var(--good)" label={L('CO₂ emitted (grid factor)', '碳排放（电网因子）')} value={x.carbon_kg === null ? '—' : num(x.carbon_kg / 1000, 1)} unit={x.carbon_kg === null ? undefined : 't'} />
      </div>
      <div className="grid mt" style={{ gridTemplateColumns: 'minmax(0,1fr) minmax(0,2fr)', alignItems: 'start' }}>
        <Panel title={L('By End Use', '按用途')}>
          <Donut data={x.by_use.filter((u: any) => u.kwh > 0).map((u: any) => ({ label: lbl(u.end_use), value: u.kwh, color: USE[u.end_use][2], display: num(u.kwh) + ' kWh · ' + num(u.pct, 1) + '%' }))} center={num(x.total_kwh / 1000, 1)} sub="MWh" legend />
        </Panel>
        <Panel title={L('Daily Consumption', '每日用电')} right={<Src source="simulated" />}>
          <BarChart stacked x={x.daily.map((d: any) => d.date)} xFormat={(s) => s.slice(5)} unit="kWh" height={260} series={USES.map((u) => ({ name: lbl(u), color: USE[u][2], values: x.daily.map((d: any) => d[u]) }))} />
          <Legend items={USES.map((u) => ({ name: lbl(u), color: USE[u][2] }))} />
        </Panel>
      </div>
      <div className="grid mt" style={{ gridTemplateColumns: 'minmax(0,1fr) minmax(0,1.3fr)', alignItems: 'start' }}>
        <Panel title={L('Average Day (kWh per hour)', '平均日负荷（每小时 kWh）')}>
          <BarChart stacked x={x.profile.map((p: any) => String(p.hour).padStart(2, '0'))} unit="kWh" height={220} series={USES.map((u) => ({ name: lbl(u), color: USE[u][2], values: x.profile.map((p: any) => p[u]) }))} />
        </Panel>
        <Panel title={L('By Greenhouse', '按温室')}>
          <Table rows={x.by_greenhouse} rowKey={(r: any) => r.greenhouse_id} columns={[
            { key: 'code', label: L('Greenhouse', '温室'), render: (r: any) => <b>{r.code}</b> },
            { key: 'kwh', label: 'kWh', num: true, render: (r: any) => num(r.kwh) },
            { key: 'kwh_m2', label: 'kWh/m²', num: true, render: (r: any) => num(r.kwh_m2, 2) },
            { key: 'mix', label: L('Mix', '构成'), render: (r: any) => <div style={{ display: 'flex', width: 160, height: 10, borderRadius: 4, overflow: 'hidden' }} title={USES.map((u) => lbl(u) + ' ' + num(r[u])).join(' · ')}>{USES.map((u) => <div key={u} style={{ width: (r.kwh ? 100 * r[u] / r.kwh : 0) + '%', background: USE[u][2] }} />)}</div> },
            { key: 'cost_at_tariff', label: L('At tariff', '按电价'), num: true, render: (r: any) => num(r.cost_at_tariff) }
          ]} />
          <p className="dim" style={{ fontSize: 12.5, marginBottom: 0 }}>{x.note}</p>
        </Panel>
      </div>
    </>;
  }}</Async>;
}

/* ---------------------------------------------------------------- solar & battery */
export function SolarTab() {
  const { L, can } = useApp();
  const [days, setDays] = useState('30');
  const q = useApi<any>('/energy/site?' + qs(days), { deps: [days] });
  const [form, setForm] = useState<any>(null);
  const w = can('climate:write');
  const pvFields: FieldDef[] = [
    { name: 'code', label: L('Code', '编码'), required: true }, { name: 'name', label: L('Name', '名称'), required: true },
    { name: 'site_id', label: L('Site', '场地'), type: 'select', required: true, optionsFrom: { path: '/sites', label: (r) => r.code + ' · ' + r.name } },
    { name: 'capacity_kwp', label: L('Capacity (kWp)', '装机容量 (kWp)'), type: 'number', required: true }, { name: 'inverter_kw', label: L('Inverter (kW)', '逆变器 (kW)'), type: 'number' },
    { name: 'tilt_deg', label: L('Tilt (°)', '倾角 (°)'), type: 'number' }, { name: 'azimuth_deg', label: L('Azimuth (° from south, west +)', '方位角（正南为 0，偏西为正）'), type: 'number' },
    { name: 'performance_ratio', label: L('Performance ratio (0.3–1)', '系统效率 (0.3–1)'), type: 'number', step: '0.01' }, { name: 'installed_on', label: L('Installed', '安装日期'), type: 'date' },
    { name: 'status', label: L('Status', '状态'), type: 'select', options: [{ value: 'active', label: L('Active', '启用') }, { value: 'inactive', label: L('Inactive', '停用') }] }, { name: 'notes', label: L('Notes', '备注'), full: true }
  ];
  const batFields: FieldDef[] = [
    { name: 'code', label: L('Code', '编码'), required: true }, { name: 'name', label: L('Name', '名称'), required: true },
    { name: 'site_id', label: L('Site', '场地'), type: 'select', required: true, optionsFrom: { path: '/sites', label: (r) => r.code + ' · ' + r.name } },
    { name: 'capacity_kwh', label: L('Capacity (kWh)', '容量 (kWh)'), type: 'number', required: true }, { name: 'max_power_kw', label: L('Max power (kW)', '最大功率 (kW)'), type: 'number', required: true },
    { name: 'min_soc_pct', label: L('Minimum state of charge (%)', '最低荷电状态 (%)'), type: 'number' }, { name: 'round_trip_eff_pct', label: L('Round-trip efficiency (%)', '往返效率 (%)'), type: 'number' },
    { name: 'chemistry', label: L('Chemistry', '电池类型'), hint: 'LFP, NMC…' }, { name: 'warranty_cycles', label: L('Warranty cycles', '质保循环次数'), type: 'number' }, { name: 'installed_on', label: L('Installed', '安装日期'), type: 'date' },
    { name: 'status', label: L('Status', '状态'), type: 'select', options: [{ value: 'active', label: L('Active', '启用') }, { value: 'inactive', label: L('Inactive', '停用') }] }, { name: 'notes', label: L('Notes', '备注'), full: true }
  ];
  return <Async q={q}>{(x) => {
    if (!x.site) return <Empty>{L('No site with greenhouses', '无包含温室的场地')}</Empty>;
    const t = x.totals; const h = x.hourly;
    return <>
      <Head from={x.from} to={x.to} days={days} setDays={setDays} />
      <div className="kpis">
        <Kpi icon={<Sun size={24} />} color="var(--s5)" label={L('Solar generated', '光伏发电')} value={num(t.pv_kwh / 1000, 1)} unit="MWh" sub={<span className="dim">{num(t.specific_yield_kwh_kwp_day, 2)} kWh/kWp/{L('day', '天')} · <Src source="simulated" /></span>} />
        <Kpi icon={<Leaf size={24} />} color="var(--good)" label={L('Self-sufficiency', '自给率')} value={t.self_sufficiency_pct === null ? '—' : num(t.self_sufficiency_pct, 1)} unit="%" sub={<span className="dim">{L('self-consumed', '自用率')} {t.self_consumption_pct === null ? '—' : num(t.self_consumption_pct, 1) + '%'}</span>} />
        <Kpi icon={<BatteryCharging size={24} />} color="var(--s2)" label={L('Battery now', '电池当前')} value={x.soc_now && x.soc_now.pct !== null ? num(x.soc_now.pct, 0) : '—'} unit={x.soc_now && x.soc_now.pct !== null ? '%' : undefined} sub={<span className="dim">{num(t.equivalent_cycles, 1)} {L('cycles', '次循环')} · {L('eff.', '效率')} {t.battery_eff_pct === null ? '—' : num(t.battery_eff_pct, 0) + '%'}</span>} />
        <Kpi icon={<PlugZap size={24} />} color="var(--s1)" label={L('Grid import', '电网购电')} value={num(t.import_kwh / 1000, 1)} unit="MWh" sub={<span className="dim">{L('export', '上网')} {num(t.export_kwh)} kWh</span>} />
        <Kpi icon={<Coins size={24} />} color="var(--s4)" label={L('Net energy cost', '净电费')} value={num(t.cost)} sub={<span className="dim">{L('avg', '均价')} {num(t.avg_import_price, 2)}/kWh</span>} />
      </div>
      <Panel title={L('Last 48 Hours', '最近 48 小时')} style={{ marginTop: 14 }} right={<Src source="simulated" />}>
        <LineChart height={230} x={h.map((p: any) => p.hour)} xFormat={(s) => String(s).slice(5, 13) + 'h'} unit="kW" series={[
          { name: L('Load', '负荷'), color: 'var(--s1)', values: h.map((p: any) => p.load_kwh) },
          { name: L('Solar', '光伏'), color: 'var(--s5)', values: h.map((p: any) => p.pv_kwh), area: true },
          { name: L('Grid import', '电网购电'), color: 'var(--s7)', values: h.map((p: any) => p.import_kwh), dash: true },
          { name: L('Battery discharge', '电池放电'), color: 'var(--s2)', values: h.map((p: any) => p.discharge_kwh) },
          { name: L('Battery charge', '电池充电'), color: 'var(--s3)', values: h.map((p: any) => p.charge_kwh) }]} />
        <Legend items={[{ name: L('Load', '负荷'), color: 'var(--s1)' }, { name: L('Solar', '光伏'), color: 'var(--s5)' }, { name: L('Grid import', '电网购电'), color: 'var(--s7)', dash: true }, { name: L('Battery discharge', '电池放电'), color: 'var(--s2)' }, { name: L('Battery charge', '电池充电'), color: 'var(--s3)' }]} />
        <div className="row" style={{ marginTop: 10, gap: 8 }}><b style={{ fontSize: 13 }}>{L('State of charge', '荷电状态')} (%)</b></div>
        <LineChart height={130} x={h.map((p: any) => p.hour)} xFormat={(s) => String(s).slice(11, 13) + 'h'} unit="%" yMin={0} yMax={100} series={[{ name: 'SoC', color: 'var(--s2)', values: h.map((p: any) => p.soc_pct), area: true }]} />
      </Panel>
      <div className="grid mt" style={{ gridTemplateColumns: 'minmax(0,1fr) minmax(0,1fr)', alignItems: 'start' }}>
        <Panel title={L('Solar Arrays', '光伏阵列')} right={w && <Btn size="sm" icon={<Plus size={14} />} onClick={() => setForm({ kind: 'pv', v: { site_id: x.site.id, tilt_deg: 30, azimuth_deg: 0, performance_ratio: 0.8, status: 'active' } })}>{L('Add', '新增')}</Btn>}>
          <Table rows={x.solar} columns={[
            { key: 'code', label: L('Array', '阵列'), render: (r: any) => <span><b>{r.code}</b> <span className="dim">{r.name}</span></span> },
            { key: 'capacity_kwp', label: 'kWp', num: true, render: (r: any) => num(r.capacity_kwp, 1) },
            { key: 'orient', label: L('Tilt / azimuth', '倾角/方位'), num: true, render: (r: any) => num(r.tilt_deg) + '° / ' + num(r.azimuth_deg) + '°' },
            { key: 'performance_ratio', label: 'PR', num: true, render: (r: any) => num(r.performance_ratio, 2) },
            { key: 'status', label: L('Status', '状态'), render: (r: any) => <Pill status={r.status} /> },
            { key: 'a', label: '', render: (r: any) => w && <button className="act" title={L('Edit', '编辑')} onClick={() => setForm({ kind: 'pv', v: r })}><Pencil size={15} /></button> }
          ]} empty={L('No solar arrays', '无光伏阵列')} />
        </Panel>
        <Panel title={L('Batteries', '储能电池')} right={w && <Btn size="sm" icon={<Plus size={14} />} onClick={() => setForm({ kind: 'bat', v: { site_id: x.site.id, min_soc_pct: 15, round_trip_eff_pct: 90, status: 'active' } })}>{L('Add', '新增')}</Btn>}>
          <Table rows={x.batteries} columns={[
            { key: 'code', label: L('Battery', '电池'), render: (r: any) => <span><b>{r.code}</b> <span className="dim">{r.name}</span></span> },
            { key: 'capacity_kwh', label: 'kWh / kW', num: true, render: (r: any) => num(r.capacity_kwh) + ' / ' + num(r.max_power_kw) },
            { key: 'min_soc_pct', label: L('Min SoC', '最低SoC'), num: true, render: (r: any) => num(r.min_soc_pct) + '%' },
            { key: 'cycles', label: L('Warranty used', '质保循环已用'), render: (r: any) => r.warranty_cycles && t.equivalent_cycles !== null ? <span className="dim">{num(t.equivalent_cycles, 1)} / {num(r.warranty_cycles)} {L('in period', '（本期）')}</span> : '—' },
            { key: 'status', label: L('Status', '状态'), render: (r: any) => <Pill status={r.status} /> },
            { key: 'a', label: '', render: (r: any) => w && <button className="act" title={L('Edit', '编辑')} onClick={() => setForm({ kind: 'bat', v: r })}><Pencil size={15} /></button> }
          ]} empty={L('No batteries', '无储能电池')} />
        </Panel>
      </div>
      <p className="dim" style={{ fontSize: 12.5 }}>{x.note}</p>
      {form && <ResourceForm title={form.kind === 'pv' ? L('Solar Array', '光伏阵列') : L('Battery', '储能电池')} path={form.kind === 'pv' ? '/solar-systems' : '/battery-systems'} id={form.v.id} fields={form.kind === 'pv' ? pvFields : batFields} initial={form.v} onClose={() => setForm(null)} onSaved={() => q.reload()} />}
    </>;
  }}</Async>;
}

/* ---------------------------------------------------------------- peak demand */
export function PeaksTab() {
  const { L } = useApp();
  const [days, setDays] = useState('30');
  const q = useApi<any>('/energy/peaks?' + qs(days), { deps: [days] });
  return <Async q={q}>{(x) => {
    if (!x.site) return <Empty />;
    const m = x.months[x.months.length - 1];
    return <>
      <Head from={x.from} to={x.to} days={days} setDays={setDays} />
      <div className="kpis">
        <Kpi icon={<Gauge size={24} />} color="var(--s4)" label={L('Highest import peak', '最高购电需量')} value={m ? num(m.peak_import_kw) : '—'} unit="kW" sub={m && m.at ? <span className="dim">{m.at.slice(0, 16)}</span> : undefined} />
        <Kpi icon={<AlertTriangle size={24} />} color="var(--warning)" label={L('Hours over the limit', '超限小时')} value={x.hours_over} sub={<span className="dim">{L('limit', '上限')} {x.limit_kw === null ? '—' : num(x.limit_kw) + ' kW'}</span>} />
        <Kpi icon={<Coins size={24} />} color="var(--s1)" label={L('Demand charge this month', '本月需量电费')} value={m && m.demand_charge !== null ? num(m.demand_charge) : '—'} sub={<span className="dim">{x.demand_charge_per_kw === null ? L('no rate set', '未设费率') : num(x.demand_charge_per_kw) + ' / kW'}</span>} />
      </div>
      <Panel title={L('Daily Peak', '每日最高需量')} style={{ marginTop: 14 }} right={<Src source="simulated" />}>
        <LineChart height={220} x={x.daily.map((d: any) => d.date)} xFormat={(s) => s.slice(5)} unit="kW" yMin={0} series={([
          { name: L('Peak import', '购电需量'), color: 'var(--s4)', values: x.daily.map((d: any) => d.peak_import_kw) },
          { name: L('Peak load', '负荷峰值'), color: 'var(--s1)', values: x.daily.map((d: any) => d.peak_load_kw), dash: true }] as LineSeries[]).concat(x.limit_kw ? [{ name: L('Limit', '需量上限'), color: 'var(--critical)', values: x.daily.map(() => x.limit_kw), dash: true, markers: false }] : [])} />
        <Legend items={[{ name: L('Peak import', '购电需量'), color: 'var(--s4)' }, { name: L('Peak load', '负荷峰值'), color: 'var(--s1)', dash: true }].concat(x.limit_kw ? [{ name: L('Limit', '需量上限') + ' ' + num(x.limit_kw) + ' kW', color: 'var(--critical)', dash: true }] : [])} />
      </Panel>
      <Panel title={L('Highest Hours', '需量最高的小时')} style={{ marginTop: 14 }}>
        <Table rows={x.top} rowKey={(r: any) => r.hour} columns={[
          { key: 'hour', label: L('Hour', '时段'), render: (r: any) => <b>{r.hour.slice(0, 16)}</b> },
          { key: 'peak_import_kw', label: L('Import peak (kW)', '购电需量 (kW)'), num: true, render: (r: any) => <b className={x.limit_kw && r.peak_import_kw > x.limit_kw ? 'down' : ''}>{num(r.peak_import_kw)}</b> },
          { key: 'peak_load_kw', label: L('Load peak', '负荷峰值'), num: true, render: (r: any) => num(r.peak_load_kw) },
          { key: 'cover', label: L('Solar / battery (avg kW)', '光伏/电池（平均 kW）'), num: true, render: (r: any) => num(r.pv_kw) + ' / ' + num(r.battery_kw) },
          { key: 'heating_pct', label: L('Heating share', '加热占比'), num: true, render: (r: any) => r.heating_pct === null ? '—' : r.heating_pct + '%' },
          { key: 'greenhouses', label: L('Greenhouses (kWh in the hour)', '各温室（该小时 kWh）'), render: (r: any) => <span className="dim" style={{ fontSize: 12.5 }}>{r.greenhouses.map((g: any) => g.code + ' ' + num(g.kw)).join(' · ')}</span> }
        ]} empty={L('No metered hours', '无计量数据')} />
        <p className="dim" style={{ fontSize: 12.5, marginBottom: 0 }}>{x.advice} {x.note}</p>
      </Panel>
    </>;
  }}</Async>;
}

/* ---------------------------------------------------------------- cost allocation */
export function AllocationTab() {
  const { L, lang } = useApp();
  const [days, setDays] = useState('30');
  const q = useApi<any>('/energy/allocation?' + qs(days), { deps: [days] });
  const lbl = (u: string) => lang === 'zh' ? USE[u][1] : USE[u][0];
  return <Async q={q}>{(x) => <>
    <Head from={x.from} to={x.to} days={days} setDays={setDays} />
    <Panel title={L('Energy Cost by Greenhouse', '各温室能源成本')} right={<b>{num(x.total_cost)}</b>}>
      <Table rows={x.rows} rowKey={(r: any) => r.greenhouse_id} columns={[
        { key: 'code', label: L('Greenhouse', '温室'), render: (r: any) => <b>{r.code}</b> },
        { key: 'kwh', label: 'kWh', num: true, render: (r: any) => num(r.kwh) },
        ...USES.map((u) => ({ key: u, label: lbl(u), num: true, render: (r: any) => num(r[u]) })),
        { key: 'demand_cost', label: L('Demand charge', '需量电费'), num: true, render: (r: any) => num(r.demand_cost) },
        { key: 'total_cost', label: L('Total', '合计'), num: true, render: (r: any) => <b>{num(r.total_cost)}</b> },
        { key: 'cost_per_kwh', label: L('per kWh', '每 kWh'), num: true, render: (r: any) => num(r.cost_per_kwh, 2) },
        { key: 'cost_per_m2', label: L('per m²', '每 m²'), num: true, render: (r: any) => num(r.cost_per_m2, 2) }
      ]} />
      <p className="dim" style={{ fontSize: 12.5, marginBottom: 0 }}>{x.note}</p>
    </Panel>
    <Panel title={L('Energy Cost by Batch', '各批次能源成本')} style={{ marginTop: 14 }} right={<span className="dim" style={{ fontSize: 12.5 }}>{L('allocated', '已分摊')} {num(x.batch_cost)} · {L('empty beds', '空置畦')} {num(x.unallocated_cost)}</span>}>
      <Table rows={x.batches} rowKey={(r: any) => r.batch_id} columns={[
        { key: 'batch_no', label: L('Batch', '批次'), render: (r: any) => <b>{r.batch_no}</b> },
        { key: 'crop_name', label: L('Crop', '作物') }, { key: 'greenhouse_code', label: L('Greenhouse', '温室') },
        { key: 'bed_m2_days', label: L('Bed m² × days', '畦面积×天数'), num: true, render: (r: any) => num(r.bed_m2_days) },
        { key: 'kwh', label: 'kWh', num: true, render: (r: any) => num(r.kwh) },
        { key: 'cost', label: L('Cost', '成本'), num: true, render: (r: any) => <b>{num(r.cost)}</b> },
        { key: 'share', label: '', render: (r: any) => <div style={{ width: 120 }}><Bar value={x.batch_cost ? 100 * r.cost / x.batch_cost : 0} color="var(--s1)" /></div> }
      ]} empty={L('No batch held a bed in the period', '期间内无批次占用种植畦')} />
    </Panel>
  </>}</Async>;
}

/* ---------------------------------------------------------------- efficiency & forecast */
export function EfficiencyForecastTab() {
  const { L } = useApp();
  const [days, setDays] = useState('90');
  const q = useApi<any>('/energy/efficiency?' + qs(days), { deps: [days] });
  const f = useApi<any>('/energy/forecast?days=7');
  return <>
    <Async q={q}>{(x) => <>
      <Head from={x.from} to={x.to} days={days} setDays={setDays} />
      <Panel title={L('Energy Efficiency by Greenhouse', '各温室能效')}>
        <Table rows={x.rows} rowKey={(r: any) => r.greenhouse_id} columns={[
          { key: 'code', label: L('Greenhouse', '温室'), render: (r: any) => <b>{r.code}</b> },
          { key: 'kwh', label: 'kWh', num: true, render: (r: any) => num(r.kwh) },
          { key: 'kwh_m2_day', label: L('kWh/m²/day', 'kWh/m²/天'), num: true, render: (r: any) => <span className={x.best.kwh_m2_day === r.code ? 'up' : ''}>{num(r.kwh_m2_day, 3)}</span> },
          { key: 'kwh_per_kg', label: L('kWh per kg', '每 kg kWh'), num: true, render: (r: any) => r.kwh_per_kg === null ? '—' : <b className={x.best.kwh_per_kg === r.code ? 'up' : ''}>{num(r.kwh_per_kg, 2)}</b> },
          { key: 'heating_pct', label: L('Heating', '加热'), num: true, render: (r: any) => num(r.heating_pct, 1) + '%' },
          { key: 'lighting_pct', label: L('Lighting', '补光'), num: true, render: (r: any) => num(r.lighting_pct, 1) + '%' },
          { key: 'hdd', label: L('Degree-days', '采暖度日'), num: true, render: (r: any) => num(r.hdd) },
          { key: 'heat_kwh_per_hdd', label: L('Heating kWh / degree-day', '加热 kWh/度日'), num: true, render: (r: any) => num(r.heat_kwh_per_hdd, 1) },
          { key: 'heat_kwh_per_hdd_m2', label: L('… per 1000 m²', '…每 1000 m²'), num: true, render: (r: any) => <span className={x.best.heat_kwh_per_hdd_m2 === r.code ? 'up' : ''}>{r.heat_kwh_per_hdd_m2 === null ? '—' : num(r.heat_kwh_per_hdd_m2 * 1000, 2)}</span> }
        ]} />
        <p className="dim" style={{ fontSize: 12.5, marginBottom: 0 }}>{L('Green = best in the group. ', '绿色 = 组内最佳。')}{x.note}</p>
      </Panel>
      {x.monthly.length > 0 && <Panel title={L('kWh per m² per Day, by Month', '各月日均 kWh/m²')} style={{ marginTop: 14 }}>
        <BarChart x={x.monthly.map((m: any) => m.month)} unit="kWh/m²/day" digits={3} height={200} series={x.rows.map((r: any, i: number) => ({ name: r.code, color: 'var(--s' + (i + 1) + ')', values: x.monthly.map((m: any) => m[r.code]) }))} />
        <Legend items={x.rows.map((r: any, i: number) => ({ name: r.code, color: 'var(--s' + (i + 1) + ')' }))} />
      </Panel>}
    </>}</Async>
    <Async q={f}>{(x) => !x.site ? null : !x.enough ? <Panel title={L('Consumption Forecast', '用电预测')} style={{ marginTop: 14 }}><Empty>{x.note}</Empty></Panel> :
      <Panel title={L('Consumption Forecast — next 7 days', '用电预测 — 未来 7 天')} style={{ marginTop: 14 }} right={<Pill status="info" label={L('Forecast', '预测')} />}>
        <div className="grid" style={{ gridTemplateColumns: 'minmax(0,1.6fr) minmax(0,1fr)', alignItems: 'start' }}>
          <div>
            <LineChart height={220} x={x.history.map((h: any) => h.date).concat(x.forecast.map((p: any) => p.date))} xFormat={(s) => s.slice(5)} unit="kWh" series={[
              { name: L('Actual', '实际'), color: 'var(--s1)', values: x.history.map((h: any) => h.kwh).concat(x.forecast.map(() => null)) },
              { name: L('Model', '模型'), color: 'var(--s7)', dash: true, values: x.history.map((h: any) => h.fitted).concat(x.forecast.map(() => null)) },
              { name: L('Forecast', '预测'), color: 'var(--s4)', values: x.history.map(() => null).concat(x.forecast.map((p: any) => p.kwh)), band: { low: x.history.map(() => null).concat(x.forecast.map((p: any) => p.low)), high: x.history.map(() => null).concat(x.forecast.map((p: any) => p.high)) } }]} />
            <Legend items={[{ name: L('Actual', '实际'), color: 'var(--s1)' }, { name: L('Model fit', '模型拟合'), color: 'var(--s7)', dash: true }, { name: L('Forecast (95 % band)', '预测（95% 区间）'), color: 'var(--s4)' }]} />
          </div>
          <div>
            <dl className="kv">
              <dt>{L('Base load', '基础负荷')}</dt><dd>{num(x.model.intercept_kwh)} kWh/{L('day', '天')}</dd>
              <dt>{L('Per degree-day', '每度日')}</dt><dd>{num(x.model.kwh_per_hdd, 1)} kWh</dd>
              <dt>R²</dt><dd>{num(x.model.r2, 2)}</dd>
              <dt>{L('Error on the last 14 days', '近 14 天误差')}</dt><dd>{num(x.model.mape_14d_pct, 1)} %</dd>
            </dl>
            <Table rows={x.forecast} rowKey={(r: any) => r.date} columns={[
              { key: 'date', label: L('Day', '日期'), render: (r: any) => r.date.slice(5) },
              { key: 'outdoor_c', label: L('Outdoor °C', '室外 °C'), num: true, render: (r: any) => num(r.outdoor_c, 1) },
              { key: 'kwh', label: 'kWh', num: true, render: (r: any) => <b>{num(r.kwh)}</b> },
              { key: 'net_cost', label: L('Cost', '费用'), num: true, render: (r: any) => num(r.net_cost) }
            ]} />
          </div>
        </div>
        <p className="dim" style={{ fontSize: 12.5, marginBottom: 0 }}>{x.note}</p>
      </Panel>}</Async>
  </>;
}
