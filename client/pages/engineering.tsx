import React, { useState } from 'react';
import { Calculator, Thermometer, Droplets, Boxes, Wallet, Play } from 'lucide-react';
import { useApp } from '../lib/app';
import { api, useApi } from '../lib/api';
import { num, today, addDays } from '../lib/format';
import { Panel, Kpi, Async, Btn, Table, Select, Tabs } from '../components/ui';

/** Engineering calculations (server lib/formulas.js): climate physics, inventory policy, finance ratios, reliability, formula calculator. */
const f = (v: any, d = 2) => (v === null || v === undefined ? '—' : num(v, d));

function ClimatePhysics() {
  const { L } = useApp();
  const ghs = useApi<any>('/greenhouses?pageSize=100'); const [gid, setGid] = useState<string>('');
  const id = gid || (ghs.data && ghs.data.rows && ghs.data.rows[0] ? String(ghs.data.rows[0].id) : '');
  const q = useApi<any>(id ? '/engineering/climate-physics/' + id : null, { refreshMs: 10000, deps: [id] });
  return <Panel title={L('Climate physics now', '当前环境物理量')} right={ghs.data && <Select value={id} onChange={setGid} options={(ghs.data.rows || []).map((g: any) => ({ value: String(g.id), label: g.code + ' ' + g.name }))} />}>
    <Async q={q}>{(p) => p.note ? <p className="dim">{L('No valid temperature and humidity reading - nothing can be derived.', '没有有效的温湿度读数，无法计算。')}</p> : <>
      <div className="kpis">
        <Kpi icon={<Thermometer size={22} />} color="var(--s1)" label={L('Air VPD', '空气饱和差')} value={f(p.vpd_kpa)} unit="kPa" sub={L('e(T)(1 − RH/100)', 'e(T)(1 − RH/100)')} />
        <Kpi icon={<Droplets size={22} />} color="var(--s2)" label={L('Dew point', '露点')} value={f(p.dew_point_c, 1)} unit="°C" sub={<span className={p.condensation_risk ? 'down' : 'up'}>{L('Margin ', '余量 ') + f(p.dew_margin_c, 1) + ' °C'}</span>} />
        <Kpi icon={<Droplets size={22} />} color="var(--s3)" label={L('Absolute humidity', '绝对湿度')} value={f(p.absolute_humidity_g_m3, 1)} unit="g/m³" />
        <Kpi icon={<Thermometer size={22} />} color="var(--s4)" label={L('Leaf VPD', '叶片饱和差')} value={f(p.leaf_vpd_kpa)} unit="kPa" sub={p.leaf_temperature === null ? L('no leaf sensor', '无叶温传感器') : L('leaf ', '叶温 ') + f(p.leaf_temperature, 1) + ' °C'} />
        <Kpi icon={<Droplets size={22} />} color="var(--good)" label={L('Indoor ET₀ (FAO-56)', '室内参考蒸散 ET₀')} value={f(p.et0_mm_d)} unit="mm/d" sub={p.et0_inputs ? 'Rn ' + f(p.et0_inputs.rn_mj_m2_d) + ' MJ/m²/d, u₂ ' + p.et0_inputs.u2_m_s + ' m/s' : '—'} />
      </div>
      <p className="dim" style={{ fontSize: 12.5 }}>{L('From the measured greenhouse means: T ', '根据实测温室均值：T ') + f(p.temperature, 1) + ' °C, RH ' + f(p.humidity, 0) + ' %. ' + L('ET₀ uses the current radiation as if held for a day; calibrate locally.', 'ET₀ 以当前辐射按全天计算，需本地校准。')}</p>
    </>}</Async>
  </Panel>;
}

function InventoryPolicy() {
  const { L, lang } = useApp(); const [days, setDays] = useState('90');
  const q = useApi<any>('/engineering/inventory-policy?days=' + days, { deps: [days] });
  return <Async q={q}>{(p) => <Panel title={L('Inventory policy (EOQ, safety stock, reorder point)', '库存策略（经济订货量、安全库存、再订货点）')} right={<Select value={days} onChange={setDays} options={['30', '90', '180', '365'].map((x) => ({ value: x, label: L('Last ', '近 ') + x + L(' days', ' 天') }))} />}>
    <p className="dim" style={{ fontSize: 12.5, marginTop: 0 }}>{L('Service level ', '服务水平 ') + Math.round(p.service_level * 1000) / 10 + ' % (z ' + p.z + '), ' + L('order cost ', '订货成本 ') + p.order_cost + ', ' + L('holding ', '持有费率 ') + Math.round(p.holding_rate * 100) + L(' %/year. ', ' %/年。') + L('Demand from issue and consumption transactions; EOQ = √(2DS/H), SS = z·σ·√L, ROP = μL + SS, IP = on hand + on order. Settings: inventory.service_level, inventory.order_cost, inventory.holding_rate, inventory.default_lead_days.', '需求取自领料与消耗记录；EOQ = √(2DS/H)，SS = z·σ·√L，ROP = μL + SS，库存位置 = 现有库存 + 在途订单。设置项：inventory.service_level、inventory.order_cost、inventory.holding_rate、inventory.default_lead_days。')}</p>
    <Table rows={p.rows.filter((x: any) => x.daily_mean > 0 || x.on_hand > 0)} columns={[
      { key: 'code', label: L('Material', '物料'), render: (r: any) => <span><b>{r.code}</b> {lang === 'zh' && r.name_zh ? r.name_zh : r.name}</span> },
      { key: 'abc', label: 'ABC/XYZ', render: (r: any) => (r.abc || '—') + '/' + (r.xyz || '—') },
      { key: 'daily_mean', label: L('Use/day μ ± σ', '日用量 μ ± σ'), render: (r: any) => f(r.daily_mean, 2) + ' ± ' + f(r.daily_sd, 2) + ' ' + r.unit },
      { key: 'lead_time_days', label: L('Lead time', '提前期'), render: (r: any) => { const m = /^receipts \((\d+)\)$/.exec(r.lead_time_source || ''); return f(r.lead_time_days, 1) + ' d (' + (m ? L(m[1] + ' receipts', m[1] + ' 次收货') : L('default', '默认')) + ')'; } },
      { key: 'eoq', label: 'EOQ', num: true, render: (r: any) => f(r.eoq, 1) },
      { key: 'safety_stock', label: L('Safety stock', '安全库存'), num: true, render: (r: any) => f(r.safety_stock, 1) },
      { key: 'reorder_point', label: L('Reorder point', '再订货点'), num: true, render: (r: any) => f(r.reorder_point, 1) },
      { key: 'inventory_position', label: L('Position', '库存位置'), num: true, render: (r: any) => f(r.inventory_position, 1) },
      { key: 'min_stock', label: L('Min stock (set)', '最低库存（设定）'), num: true, render: (r: any) => f(r.min_stock, 1) },
      { key: 'order_now', label: L('Order', '下单'), render: (r: any) => r.order_now ? <span className="tag warn">{L('Order ', '订购 ') + f(r.suggested_qty, 1)}</span> : <span className="dim">—</span> }
    ]} empty={L('No materials', '无物料')} />
  </Panel>}</Async>;
}

function FinanceKpis() {
  const { L } = useApp(); const t = today(); const [from, setFrom] = useState(addDays(t, -89)); const [to, setTo] = useState(t);
  const q = useApi<any>('/engineering/finance-kpis?from=' + from + '&to=' + to, { deps: [from, to] });
  return <Panel title={L('Working capital and margins', '营运资金与毛利')} right={<span className="row" style={{ gap: 6 }}><input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /><input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></span>}>
    <Async q={q}>{(p) => <>
      <div className="kpis">
        <Kpi icon={<Wallet size={22} />} color="var(--good)" label={L('Gross margin', '毛利率')} value={f(p.gross_margin_pct, 1)} unit="%" sub={L('Revenue ', '收入 ') + f(p.revenue, 0)} />
        <Kpi icon={<Boxes size={22} />} color="var(--s2)" label={L('Inventory turnover', '存货周转')} value={f(p.inventory_turnover)} unit="×" sub={'DIO ' + f(p.dio, 1) + ' d'} />
        <Kpi icon={<Wallet size={22} />} color="var(--s3)" label="DSO" value={f(p.dso, 1)} unit="d" sub={L('avg receivables ', '平均应收 ') + f(p.avg_receivables, 0)} />
        <Kpi icon={<Wallet size={22} />} color="var(--s4)" label="DPO" value={f(p.dpo, 1)} unit="d" sub={L('avg payables ', '平均应付 ') + f(p.avg_payables, 0)} />
        <Kpi icon={<Wallet size={22} />} color="var(--s1)" label={L('Cash conversion cycle', '现金转换周期')} value={f(p.ccc, 1)} unit="d" sub="DIO + DSO − DPO" />
      </div>
      <p className="dim" style={{ fontSize: 12.5 }}>{L('Revenue and cost of sales come from the P&L. Averages are the mean of the opening and closing balances; DIO = avg inventory / COGS × T, DSO = avg receivables / credit sales × T, DPO = avg payables / credit purchases × T (both invoice totals including tax, like the balances), CCC = DIO + DSO − DPO. An undefined ratio is shown empty.', '收入与销售成本取自损益表。平均值为期初与期末余额的平均；DIO = 平均存货 / 销售成本 × T，DSO = 平均应收 / 赊销额 × T，DPO = 平均应付 / 赊购额 × T（均按含税发票金额，与余额口径一致），CCC = DIO + DSO − DPO。无法计算的比率显示为空。')}</p>
    </>}</Async>
  </Panel>;
}

function Reliability() {
  const { L } = useApp(); const q = useApi<any>('/engineering/reliability');
  return <Async q={q}>{(p) => { const wb = p.weibull.filter((r: any) => r.failures > 0); const quiet = p.weibull.length - wb.length; return <>
    <Panel title={L('Failure model per device type (Weibull)', '按设备类型的故障模型（威布尔）')}>
      {quiet > 0 && <p className="dim" style={{ marginTop: 0 }}>{L(quiet + ' device types had no failures in the period and are not listed.', quiet + ' 种设备类型在本期间无故障，未列出。')}</p>}
      <Table rows={wb} rowKey={(r: any) => r.subtype} columns={[
        { key: 'subtype', label: L('Type', '类型') }, { key: 'devices', label: L('Devices', '设备数'), num: true }, { key: 'failures', label: L('Failures', '故障'), num: true },
        { key: 'beta', label: 'β', num: true, render: (r: any) => f(r.beta, 2) }, { key: 'eta_days', label: 'η (d)', num: true, render: (r: any) => f(r.eta_days, 0) },
        { key: 'trend', label: L('Hazard', '故障率趋势'), render: (r: any) => r.beta === null ? L('fewer than 2 failures - no fit', '故障少于 2 次，无法拟合') : r.beta > 1.05 ? L('wear-out (increasing hazard)', '耗损期（故障率上升）') : r.beta < 0.95 ? L('infant mortality (decreasing hazard)', '早期故障（故障率下降）') : L('random (constant hazard)', '随机故障（故障率恒定）') }, { key: 'p_fail_30d', label: L('P(fail) 30 d', '30天故障概率'), num: true, render: (r: any) => r.p_fail_30d === null ? '—' : f(r.p_fail_30d * 100, 1) + ' %' },
        { key: 'expected_cost_30d', label: L('Expected cost 30 d', '30天期望成本'), num: true, render: (r: any) => f(r.expected_cost_30d, 2) }
      ]} empty={L('No device failures in the period', '期间无设备故障')} />
    </Panel>
    <Panel title={L('MTBF, MTTR and availability per device', '各设备 MTBF、MTTR 与可用率') + ' (' + p.from + ' ~ ' + p.to + ')'}>
      <Table rows={p.rows.filter((r: any) => r.failures > 0)} columns={[
        { key: 'code', label: L('Device', '设备'), render: (r: any) => <span><b>{r.code}</b> {r.name}</span> }, { key: 'failures', label: L('Failures', '故障'), num: true },
        { key: 'mtbf_h', label: 'MTBF (h)', num: true, render: (r: any) => f(r.mtbf_h, 0) }, { key: 'mttr_h', label: 'MTTR (h)', num: true, render: (r: any) => f(r.mttr_h, 1) },
        { key: 'availability_pct', label: L('Availability', '可用率'), num: true, render: (r: any) => r.availability_pct === null ? <span className="dim" title={L('No completed repair yet', '尚无已完成的维修')}>—</span> : f(r.availability_pct, 2) + ' %' }, { key: 'repair_cost', label: L('Repair cost', '维修成本'), num: true, render: (r: any) => f(r.repair_cost, 2) }
      ]} empty={L('No corrective work orders in the period', '期间无故障维修单')} />
    </Panel>
  </>; }}</Async>;
}

function AlarmStates() {
  const { L } = useApp(); const q = useApi<any>('/engineering/alarm-states', { refreshMs: 5000 });
  return <Panel title={L('Alarm state machine', '报警状态机')}><Async q={q}>{(p) => <>
    <p className="dim" style={{ fontSize: 12.5, marginTop: 0 }}>{L('normal → pending → active → acknowledged → cleared. On-delay ', '正常 → 待定 → 激活 → 已确认 → 已清除。触发延时 ') + p.on_delay_s + ' s, ' + L('off-delay ', '清除延时 ') + p.off_delay_s + ' s ' + L('(settings control.alarm_on_delay_s / control.alarm_off_delay_s).', '（设置 control.alarm_on_delay_s / control.alarm_off_delay_s）。')}</p>
    <Table rows={p.rows} rowKey={(r: any) => r.key} columns={[{ key: 'key', label: L('Alarm', '报警') }, { key: 'state', label: L('State', '状态'), render: (r: any) => <span className={'tag' + (r.state === 'pending' ? ' warn' : '')}>{({ normal: L('normal', '正常'), pending: L('pending', '待定'), active: L('active', '激活'), acknowledged: L('acknowledged', '已确认'), cleared: L('cleared', '已清除') } as any)[r.state] || r.state}</span> }, { key: 'since', label: L('Since', '起始') }, { key: 'clearing_since', label: L('Clearing since', '清除计时') }]} empty={L('No rule alarm is pending or active', '没有待定或激活的规则报警')} />
  </>}</Async></Panel>;
}

function CalculatorTab() {
  const { L } = useApp(); const cat = useApi<any>('/engineering/formulas');
  const [name, setName] = useState('climate.vpd'); const [args, setArgs] = useState('[25, 70]'); const [out, setOut] = useState<any>(null); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  const run = async () => {
    setErr(''); setOut(null); let a: any;
    try { a = JSON.parse(args); } catch (e) { setErr(L('Arguments must be JSON, e.g. [25, 70]', '参数须为 JSON，例如 [25, 70]')); return; }
    setBusy(true); try { setOut((await api<any>('/engineering/calc', { method: 'POST', body: { name: name, args: a } })).result); } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  return <Async q={cat}>{(c) => { const all: any[] = [].concat(...Object.keys(c.groups).map((g) => c.groups[g])); const cur = all.filter((x) => x.name === name)[0];
    return <Panel title={L('Formula calculator', '公式计算器') + ' (' + c.count + ')'}>
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <Select value={name} onChange={setName} options={all.map((x) => ({ value: x.name, label: x.name }))} />
        <input style={{ flex: 1, minWidth: 260, fontFamily: 'monospace' }} value={args} onChange={(e) => setArgs(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') run(); }} />
        <Btn kind="primary" icon={<Play size={15} />} busy={busy} onClick={run}>{L('Calculate', '计算')}</Btn>
      </div>
      {cur && <p className="dim" style={{ fontSize: 12.5 }}>{L('Arguments: ', '参数：') + cur.args.join(', ') + ' — ' + cur.ref}</p>}
      {err && <p className="down">{err}</p>}
      {out !== null && <pre style={{ maxHeight: 360, overflow: 'auto', fontSize: 12.5 }}>{JSON.stringify(out, null, 2)}</pre>}
    </Panel>; }}</Async>;
}

export default function Engineering() {
  const { L, can } = useApp(); const [tab, setTab] = useState('climate');
  const tabs = [{ key: 'climate', label: L('Climate physics', '环境物理'), ok: can('climate:read') }, { key: 'inventory', label: L('Inventory policy', '库存策略'), ok: can('inventory:read') },
    { key: 'finance', label: L('Finance ratios', '财务比率'), ok: can('finance:read') }, { key: 'reliability', label: L('Reliability', '可靠性'), ok: can('maintenance:read') },
    { key: 'alarms', label: L('Alarm states', '报警状态'), ok: can('alarms:read') }, { key: 'calc', label: L('Calculator', '计算器'), ok: can('reports:read') }].filter((t) => t.ok);
  const cur = tabs.some((t) => t.key === tab) ? tab : tabs[0] ? tabs[0].key : '';
  return <>
    <div className="page-head"><h1 className="page-title"><Calculator size={22} style={{ verticalAlign: -3, marginRight: 8 }} />{L('Engineering Calculations', '工程计算')}</h1><div className="spacer" /></div>
    <Tabs value={cur} onChange={setTab} tabs={tabs} />
    {cur === 'climate' && <ClimatePhysics />}
    {cur === 'inventory' && <InventoryPolicy />}
    {cur === 'finance' && <FinanceKpis />}
    {cur === 'reliability' && <Reliability />}
    {cur === 'alarms' && <AlarmStates />}
    {cur === 'calc' && <CalculatorTab />}
  </>;
}
