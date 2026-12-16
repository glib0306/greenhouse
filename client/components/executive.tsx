import React from 'react';
import Link from 'next/link';
import { Building2, Sprout, Scale, Zap, Coins, ShieldAlert, ArrowRight, Droplets, Wrench, Factory, Thermometer } from 'lucide-react';
import { useApp } from '../lib/app';
import { useApi } from '../lib/api';
import { num, signed, dt } from '../lib/format';
import { Panel, Kpi, Async, Pill, Bar, Empty, Src } from './ui';
import { LineChart, BarChart, Donut, Legend, SERIES, OTHER } from './charts';

/** Executive dashboard (SRS 9.1 / 9.2 interface 1): the whole operation on one screen. */
const ORDER_COLOR: Record<string, string> = { planned: 'var(--s4)', in_progress: 'var(--s1)', delayed: 'var(--critical)', completed: 'var(--s2)', cancelled: 'var(--text-3)' };
const DEV_COLOR: Record<string, string> = { online: 'var(--good)', maintenance: 'var(--warning)', offline: 'var(--critical)', fault: 'var(--critical)' };

function Change({ v, lowerIsBetter }: { v: number | null; lowerIsBetter?: boolean }) {
  const { L } = useApp();
  if (v === null || v === undefined) return null;
  const good = lowerIsBetter ? v <= 0 : v >= 0;
  return <><span className={good ? 'up' : 'down'}>{signed(v)}</span> <span className="muted">{L('vs last month', '较上月同期')}</span></>;
}
const Open = ({ href }: { href: string }) => { const { L } = useApp(); return <Link href={href}><a className="link-btn" title={L('Open', '打开')} aria-label={L('Open', '打开')}><ArrowRight size={15} /></a></Link>; };

export function ExecutiveDashboard() {
  const { L, lang } = useApp();
  const q = useApi<any>('/dashboard/executive', { refreshMs: 60000 });
  return <Async q={q}>{(x) => {
    const t = x.totals; const p = x.production; const zh = lang === 'zh';
    const alarmsOpen = x.equipment.alarms.reduce((s: number, a: any) => s + a.n, 0);
    return <>
      <p className="dim" style={{ margin: '0 0 12px', fontSize: 13 }}>{L('Month to date', '本月至今')}: {x.month_from} ~ {x.as_of.slice(0, 10)} · {L('updated', '更新于')} {dt(x.as_of).slice(11, 16)}</p>
      <div className="kpis">
        <Kpi icon={<Building2 size={24} />} color="var(--s1)" label={L('Greenhouses', '温室')} value={t.greenhouses} sub={<span className="dim">{t.farms} {L('farms', '个农场')} · {t.sites} {L('sites', '个基地')} · {num(t.area_m2 / 10000, 2)} ha</span>} />
        <Kpi icon={<Sprout size={24} />} color="var(--good)" label={L('Crop cycles', '在种批次')} value={t.active_cycles} sub={<span className="dim">{t.crops_growing} {L('crops', '种作物')} · {num(t.planted_m2)} m²</span>} />
        <Kpi icon={<Scale size={24} />} color="var(--s2)" label={L('Harvest', '本月采收')} value={num(p.harvest_kg_month)} unit="kg" sub={<Change v={p.harvest_change_pct} />} />
        {x.energy && <Kpi icon={<Zap size={24} />} color="var(--warning)" label={L('Energy', '本月能耗')} value={num(x.energy.month_kwh)} unit="kWh" sub={<><Change v={x.energy.kwh_change_pct} lowerIsBetter /> <Src source="simulated" /></>} />}
        {x.finance && <Kpi icon={<Coins size={24} />} color="var(--s5)" label={L('Revenue', '本月收入')} value={num(x.finance.revenue)} sub={<span className={x.finance.net_profit >= 0 ? 'up' : 'down'}>{L('net', '净利')} {num(x.finance.net_profit)}{x.finance.gross_margin_pct !== null ? ' · ' + L('margin', '毛利率') + ' ' + num(x.finance.gross_margin_pct, 1) + '%' : ''}</span>} />}
        <Kpi icon={<ShieldAlert size={24} />} color="var(--critical)" label={L('Alerts', '预警')} value={(x.health ? x.health.high : 0) + alarmsOpen} sub={<span className="dim">{x.health ? x.health.high + ' ' + L('high crop-health risks', '项高病虫害风险') + ' · ' : ''}{alarmsOpen} {L('alarms', '个报警')}</span>} />
      </div>

      <div className="grid" style={{ gridTemplateColumns: 'minmax(0,1.1fr) minmax(0,1fr) minmax(0,1fr)', alignItems: 'start' }}>
        <Panel title={<span className="row"><Thermometer size={17} />{L('Greenhouse Climate Now', '温室当前气候')}</span>} right={<Open href="/climate" />}>
          <table className="tbl"><thead><tr><th>{L('Greenhouse', '温室')}</th><th>{L('Status', '状态')}</th><th className="n">°C</th><th className="n">RH %</th><th className="n">CO₂</th><th className="n" title={L('Hours a day too hot, too cold or at 95 % RH and above (last 7 days)', '近7天每天过热、过冷或湿度≥95%的小时数')}>{L('Stress h', '胁迫 h')}</th></tr></thead>
            <tbody>{x.climate.map((c: any) => <tr key={c.greenhouse_id}><td><b>{c.code}</b></td><td><Pill status={c.status === 'alarm' ? 'critical' : c.status === 'warning' ? 'attention' : 'ok'} /></td><td className="n">{num(c.temperature, 1)}</td><td className="n">{num(c.humidity, 0)}</td><td className="n">{num(c.co2, 0)}</td><td className={'n' + (c.stress_h_day >= 1 ? ' down' : '')}>{c.stress_h_day === null ? '—' : num(c.stress_h_day, 1)}</td></tr>)}</tbody></table>
          <div className="dim" style={{ fontSize: 12, marginTop: 6 }}><Src source="simulated" /> {L('Live values from the control engine.', '来自控制引擎的实时值。')}</div>
        </Panel>
        <Panel title={L('Harvest Forecast (6 weeks)', '采收预测（6周）')} right={<Open href="/harvest" />}>
          {x.forecast ? <>
            <BarChart height={150} x={x.forecast.weeks.map((w: any) => w.week)} xFormat={(s) => s.slice(5)} unit="kg" series={[{ name: L('Expected kg', '预计 kg'), color: 'var(--s2)', values: x.forecast.weeks.map((w: any) => w.kg) }]} />
            {x.forecast.batches.length ? x.forecast.batches.slice(0, 4).map((b: any) => <div className="list-row" key={b.batch_id} style={{ fontSize: 13 }}><b style={{ width: 120 }}>{b.batch_no}</b><span style={{ flex: 1 }}>{zh ? b.crop_name_zh || b.crop_name : b.crop_name} · {b.greenhouse_code}</span><span className={b.overdue ? 'down' : 'dim'}>{b.predicted_date.slice(5)}</span><b style={{ width: 80, textAlign: 'right' }}>{num(b.remaining_kg)} kg</b></div>) : <Empty>{L('No batch expected in 6 weeks', '6周内无预计采收')}</Empty>}
            <div className="dim" style={{ fontSize: 12, marginTop: 4 }}>{L('Yield model', '产量模型')}{x.forecast.model ? ' v' + x.forecast.model.version : ''}{x.forecast.accuracy && x.forecast.accuracy.n ? ' · ' + L('past error', '历史误差') + ' ±' + num(x.forecast.accuracy.mae_days, 1) + ' ' + L('days', '天') : ''} · {L('model estimate', '模型估计')}</div>
          </> : <Empty>{L('No access to the harvest forecast', '无权查看采收预测')}</Empty>}
        </Panel>
        <Panel title={L('Crop Health (AI risk)', '作物健康（AI 风险）')} right={<Open href="/ai" />}>
          {x.health ? <>
            {x.health.greenhouses.map((g: any) => <div className="list-row" key={g.greenhouse_id} style={{ flexWrap: 'wrap' }}><b style={{ width: 56 }}>{g.code}</b><div style={{ flex: 1 }}><Bar value={g.max_risk} color={g.max_risk >= 60 ? 'var(--critical)' : g.max_risk >= 35 ? 'var(--warning)' : 'var(--good)'} /></div><span style={{ width: 42, textAlign: 'right' }}>{num(g.max_risk)}%</span><span className="dim" style={{ width: '100%', fontSize: 12, paddingLeft: 56 }}>{g.top ? (zh ? g.top.zh : g.top.en) : '—'}</span></div>)}
            <div className="dim" style={{ fontSize: 12, marginTop: 6 }}>{x.health.alerts_7d} {L('crop-health warnings in the last 7 days', '条近7天作物健康预警')}</div>
            {x.health.recent.slice(0, 2).map((e: any, i: number) => <div key={i} className="dim" style={{ fontSize: 12, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>· {zh && e.message_zh ? e.message_zh : e.message_en}</div>)}
          </> : <Empty>{L('No access to AI crop health', '无权查看 AI 作物健康')}</Empty>}
        </Panel>
      </div>

      <div className="grid mt" style={{ gridTemplateColumns: 'minmax(0,1.1fr) minmax(0,1fr) minmax(0,1fr)', alignItems: 'start' }}>
        <Panel title={<span className="row"><Droplets size={17} />{L('Water & Nutrients (14 days)', '水与营养液（14天）')}</span>} right={<Open href="/irrigation" />}>
          <LineChart height={160} x={x.water.days} xFormat={(s) => s.slice(5)} unit="m³" yMin={0} markers={false} series={[{ name: L('Water (m³)', '用水 (m³)'), color: 'var(--s2)', values: x.water.water_m3, area: true }]} />
          <div className="grid" style={{ gridTemplateColumns: 'repeat(3, minmax(0,1fr))', gap: 8, marginTop: 8, fontSize: 13 }}>
            <div><div className="dim">{L('Water, month', '本月用水')}</div><b>{num(x.water.month.water_m3, 1)} m³</b> <div style={{ fontSize: 12 }}><Change v={x.water.month.water_change_pct} lowerIsBetter /></div></div>
            <div><div className="dim">{L('Nutrient solution', '营养液')}</div><b>{num(x.water.month.nutrient_l, 0)} L</b> <div style={{ fontSize: 12 }}><Change v={x.water.month.nutrient_change_pct} lowerIsBetter /></div></div>
            <div><div className="dim">{L('Fertigation cost', '施肥成本')}</div><b>{num(x.water.month.fertigation_cost)}</b><div className="dim" style={{ fontSize: 12 }}>{num(x.water.month.stock_solution_l, 1)} L {L('stock', '母液')}</div></div>
          </div>
        </Panel>
        <Panel title={<span className="row"><Factory size={17} />{L('Production Status', '生产状态')}</span>} right={<Open href="/production-orders" />}>
          <div className="row" style={{ gap: 14, alignItems: 'center' }}>
            <Donut size={124} legend={false} data={p.orders.map((o: any) => ({ label: o.status, value: o.n, color: ORDER_COLOR[o.status] || OTHER, display: String(o.n) }))} center={p.orders.reduce((s: number, o: any) => s + o.n, 0)} sub={L('orders', '订单')} />
            <div style={{ flex: 1, fontSize: 13 }}>{p.orders.map((o: any) => <div className="row" key={o.status} style={{ justifyContent: 'space-between', padding: '2px 0' }}><Pill status={o.status} /><b>{o.n}</b></div>)}</div>
          </div>
          <div className="grid" style={{ gridTemplateColumns: 'repeat(3, minmax(0,1fr))', gap: 8, marginTop: 8, fontSize: 13 }}>
            <div><div className="dim">{L('Late orders', '逾期订单')}</div><b className={p.late_orders ? 'down' : ''}>{p.late_orders}</b></div>
            <div><div className="dim">{L('Tasks today', '今日任务')}</div><b>{p.tasks.done_today} / {p.tasks.due_today + p.tasks.done_today}</b>{p.tasks.overdue > 0 && <div className="down" style={{ fontSize: 12 }}>{p.tasks.overdue} {L('overdue', '逾期')}</div>}</div>
            <div><div className="dim">{L('QC pass (30 d)', '质检合格率（30天）')}</div><b>{p.quality_rate_30d === null ? '—' : num(p.quality_rate_30d, 1) + '%'}</b></div>
          </div>
        </Panel>
        <Panel title={<span className="row"><Wrench size={17} />{L('Equipment', '设备')}</span>} right={<Open href="/equipment" />}>
          {(() => { const tot = x.equipment.devices.reduce((s: number, d: any) => s + d.n, 0); const on = x.equipment.devices.filter((d: any) => d.status === 'online').reduce((s: number, d: any) => s + d.n, 0); return <>
            <div className="row" style={{ alignItems: 'baseline', gap: 8 }}><span style={{ fontSize: 26, fontWeight: 700 }}>{tot ? num(100 * on / tot, 1) : '—'}%</span><span className="dim">{L('of', '/')} {tot} {L('devices online', '台设备在线')}</span></div>
            <div style={{ display: 'flex', height: 10, borderRadius: 5, overflow: 'hidden', margin: '8px 0' }}>{x.equipment.devices.map((d: any) => <div key={d.status} title={d.status + ': ' + d.n} style={{ width: (100 * d.n / Math.max(1, tot)) + '%', background: DEV_COLOR[d.status] || OTHER }} />)}</div>
            <Legend items={x.equipment.devices.map((d: any) => ({ name: d.status + ' ' + d.n, color: DEV_COLOR[d.status] || OTHER }))} />
          </>; })()}
          <div className="list-row"><span style={{ flex: 1 }}>{L('Open work orders', '未完成工单')}</span><b>{x.equipment.work_orders.open}</b>{x.equipment.work_orders.overdue > 0 && <span className="down" style={{ marginLeft: 8, fontSize: 12 }}>{x.equipment.work_orders.overdue} {L('overdue', '逾期')}</span>}</div>
          <div className="list-row"><span style={{ flex: 1 }}>{L('Active alarms', '活动报警')}</span>{x.equipment.alarms.length ? x.equipment.alarms.map((a: any) => <span key={a.level} style={{ marginLeft: 6 }}><Pill status={a.level} label={a.level + ' ' + a.n} /></span>) : <b>0</b>}</div>
        </Panel>
      </div>

      <div className="grid mt" style={{ gridTemplateColumns: x.finance ? 'minmax(0,1.3fr) minmax(0,1fr) minmax(0,0.8fr)' : 'minmax(0,1fr) minmax(0,0.8fr)', alignItems: 'start' }}>
        {x.finance && <Panel title={<span className="row"><Coins size={17} />{L('Financial Performance (6 months)', '财务表现（6个月）')}</span>} right={<Open href="/finance" />}>
          <Legend items={[{ name: L('Revenue', '收入'), color: 'var(--s1)' }, { name: L('Costs', '成本'), color: 'var(--s4)' }]} />
          <BarChart height={170} x={x.finance.trend.map((m: any) => m.month)} series={[{ name: L('Revenue', '收入'), color: 'var(--s1)', values: x.finance.trend.map((m: any) => m.revenue) }, { name: L('Costs', '成本'), color: 'var(--s4)', values: x.finance.trend.map((m: any) => m.costs) }]} />
          <div className="grid" style={{ gridTemplateColumns: 'repeat(3, minmax(0,1fr))', gap: 8, marginTop: 6, fontSize: 13 }}>
            <div><div className="dim">{L('Gross profit', '毛利')}</div><b className={x.finance.gross_profit >= 0 ? '' : 'down'}>{num(x.finance.gross_profit)}</b></div>
            <div><div className="dim">{L('Net profit', '净利润')}</div><b className={x.finance.net_profit >= 0 ? 'up' : 'down'}>{num(x.finance.net_profit)}</b></div>
            <div><div className="dim">{L('Receivables', '应收账款')}</div><b>{x.finance.ar && x.finance.ar.total !== undefined ? num(x.finance.ar.total) : '—'}</b></div>
          </div>
        </Panel>}
        {x.energy && <Panel title={<span className="row"><Zap size={17} />{L('Energy (14 days)', '能耗（14天）')}</span>} right={<Open href="/energy" />}>
          <LineChart height={160} x={x.water.days} xFormat={(s) => s.slice(5)} unit="kWh" yMin={0} markers={false} series={[{ name: 'kWh', color: 'var(--warning)', values: x.energy.daily_kwh, area: true }]} />
          <div className="grid" style={{ gridTemplateColumns: 'repeat(3, minmax(0,1fr))', gap: 8, marginTop: 8, fontSize: 13 }}>
            <div><div className="dim">{L('Net cost, month', '本月净电费')}</div><b>{num(x.energy.month_cost)}</b><div style={{ fontSize: 12 }}><Change v={x.energy.cost_change_pct} lowerIsBetter /></div></div>
            <div><div className="dim">{L('Solar share', '光伏占比')}</div><b>{x.energy.solar_pct === null ? '—' : num(x.energy.solar_pct, 1) + '%'}</b></div>
            <div><div className="dim">{L('Peak import', '最高需量')}</div><b>{num(x.energy.peak_kw)} kW</b></div>
          </div>
        </Panel>}
        <Panel title={L('Crop Cycles by Crop', '各作物在种批次')} right={<Open href="/batches" />}>
          {x.cycles_by_crop.length ? <Donut size={130} data={x.cycles_by_crop.slice(0, 6).map((c: any, i: number) => ({ label: zh ? c.name_zh || c.name_en : c.name_en, value: c.cycles, color: SERIES[i], display: c.cycles + ' · ' + num(c.area_m2) + ' m²' }))} center={t.active_cycles} sub={L('cycles', '批次')} /> : <Empty />}
          <div className="dim" style={{ fontSize: 12, marginTop: 6 }}>{x.farms.map((f: any) => (zh && f.name_zh ? f.name_zh : f.name) + ': ' + f.greenhouses + ' ' + L('greenhouses', '个温室')).join(' · ')}</div>
        </Panel>
      </div>
    </>;
  }}</Async>;
}
