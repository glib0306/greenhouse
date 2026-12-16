import React, { useState } from 'react';
import Link from 'next/link';
import { Sprout, HeartPulse, Zap, Droplet, Cloud, Bell, Flame, Snowflake, Fan, PanelTop, Blinds, Wind, Lightbulb, CloudFog, Gauge, PanelLeftOpen, AlertTriangle, CheckCircle2, Info, ArrowRight } from 'lucide-react';
import { useApp } from '../lib/app';
import { useApi, useLive } from '../lib/api';
import { num, pct, dt, time, signed } from '../lib/format';
import { Panel, Kpi, Async, Pill, Bar, DemoBanner, Src, Tabs } from '../components/ui';
import { ExecutiveDashboard } from '../components/executive';
import { LineChart, Donut } from '../components/charts';
import { useGreenhouses, GhSelect, EnvVal, METRIC } from '../components/common';
import Twin3D from '../components/Twin3D';
import { SitePanel, GrowthPanel } from '../components/ai/DashboardAi';

function Clock() {
  const [t, setT] = useState(new Date());
  React.useEffect(() => { const i = setInterval(() => setT(new Date()), 1000); return () => clearInterval(i); }, []);
  const p = (n: number) => String(n).padStart(2, '0');
  return <div style={{ fontSize: 20, fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>{t.getFullYear()}-{p(t.getMonth() + 1)}-{p(t.getDate())} {p(t.getHours())}:{p(t.getMinutes())}:{p(t.getSeconds())}</div>;
}

export default function Dashboard() {
  const { L } = useApp();
  const [view, setViewS] = useState('operations');
  React.useEffect(() => { try { const v = localStorage.getItem('ghn.dash.view'); if (v === 'executive') setViewS(v); } catch (e) { /* private mode */ } }, []);
  const setView = (v: string) => { setViewS(v); try { localStorage.setItem('ghn.dash.view', v); } catch (e) { /* private mode */ } };
  const tabs = <Tabs value={view} onChange={setView} tabs={[{ key: 'operations', label: L('Operations', '运营') }, { key: 'executive', label: L('Executive', '管理层') }]} />;
  if (view === 'executive') return <>
    <div className="page-head"><h1 className="page-title">{L('Executive Dashboard', '管理层仪表盘')}</h1><div className="spacer" /><Clock /></div>
    <DemoBanner />
    {tabs}
    <ExecutiveDashboard />
  </>;
  return <OperationsDashboard tabs={tabs} />;
}

function OperationsDashboard({ tabs }: { tabs: React.ReactNode }) {
  const { L, lang, units } = useApp();
  const ghs = useGreenhouses();
  const dash = useApi<any>('/dashboard', { refreshMs: 30000 });
  const [env, setEnv] = useState<any>(null);
  useLive((type, d) => { if (type === 'tick' && d) setEnv(d.env); });
  const gid = ghs.sel;
  const devices = useApi<any>(gid ? '/greenhouses/' + gid + '/devices' : null, { refreshMs: 15000 });
  const zones = useApi<any>(gid ? '/zones?greenhouse_id=' + gid : null);
  const hist = useApi<any>(gid ? '/greenhouses/' + gid + '/history?hours=24&metrics=temperature,humidity,co2' : null, { refreshMs: 300000 });
  const liveEnv = env || (dash.data && dash.data.env) || {};
  const genv = gid ? liveEnv[gid] || {} : {};
  const gh = ghs.current;

  return (
    <>
      <div className="page-head"><h1 className="page-title">{L('Smart Greenhouse Operations Dashboard', '智慧温室运营仪表盘')}</h1><div className="spacer" /><GhSelect list={ghs.list} value={gid} onChange={ghs.setSel} /><Clock /></div>
      <DemoBanner />
      {tabs}
      <Async q={dash}>{(d) => {
        const r = d.resources || {};
        const delta = (k: string) => r[k] && r[k].yesterday ? 100 * (r[k].today - r[k].yesterday) / r[k].yesterday : null;
        const co2 = Object.keys(liveEnv).map((k) => liveEnv[k].co2).filter(Boolean);
        const co2avg = co2.length ? co2.reduce((a: number, x: any) => a + x.value, 0) / co2.length : null;
        return (
          <div className="kpis">
            <Kpi icon={<Sprout size={24} />} color="var(--s1)" label={L('Production (month)', '本月产量')} value={num(d.production_trays_month)} unit={L('Trays', '盘')} />
            <Kpi icon={<HeartPulse size={24} />} color="var(--s5)" label={L('Seedling Health (QC 30d)', '秧苗健康（30天质检）')} value={d.quality_rate_30d === null ? '—' : num(d.quality_rate_30d, 1)} unit="%" />
            <Kpi icon={<Zap size={24} />} color="var(--s6)" label={L('Energy Use (today)', '今日能耗')} value={num(r.energy_kwh ? r.energy_kwh.today : null)} unit="kWh" sub={<><span className={delta('energy_kwh') !== null && delta('energy_kwh')! <= 0 ? 'up' : 'down'}>{signed(delta('energy_kwh'))}</span> <span className="muted">{L('vs yesterday', '较昨日')}</span> <Src source={r.energy_kwh && r.energy_kwh.source} /></>} />
            <Kpi icon={<Droplet size={24} />} color="var(--s2)" label={L('Water Use (today)', '今日用水')} value={num(r.water_l ? r.water_l.today / 1000 : null, 2)} unit="m³" sub={<><span className={delta('water_l') !== null && delta('water_l')! <= 0 ? 'up' : 'down'}>{signed(delta('water_l'))}</span> <span className="muted">{L('vs yesterday', '较昨日')}</span> <Src source={r.water_l && r.water_l.source} /></>} />
            <Kpi icon={<Cloud size={24} />} color="var(--s4)" label={L('CO₂ (avg, all houses)', 'CO₂（全部温室平均）')} value={co2avg === null ? '—' : num(co2avg)} unit="ppm" />
            <Link href="/alarms"><a style={{ color: 'inherit' }}><Kpi icon={<Bell size={24} />} color="var(--critical)" label={L('Active Alarms', '活动报警')} value={d.alarms.open} sub={<span className="down">{d.alarms.critical} {L('critical', '严重')} · {L('View details', '查看详情')} →</span>} /></a></Link>
          </div>
        );
      }}</Async>

      <div className="grid" style={{ gridTemplateColumns: 'minmax(0,1.25fr) minmax(0,1fr)', marginBottom: 16 }}>
        <SitePanel selected={gid} onSelect={ghs.setSel} />
        <GrowthPanel ghId={gid} />
      </div>

      <div className="grid" style={{ gridTemplateColumns: 'minmax(0,1.6fr) minmax(0,.9fr) minmax(0,1fr)' }}>
        <Panel title={<>{L('Digital Twin', '数字孪生')} {gh ? '· ' + gh.code : ''}</>} right={gh && <><Pill status={gh.status} /><span className="tag">{L('Mode', '模式')}: {gh.control_mode}</span></>}>
          {gh && devices.data && zones.data ? <Twin3D length={gh.length_m} width={gh.width_m} height={gh.height_m} devices={devices.data.rows} zones={zones.data.rows} height_px={250} compact /> : <div style={{ height: 250 }} />}
          <div className="row wrap" style={{ gap: 6, marginTop: 6 }}>{ghs.list.map((g) => <button key={g.id} className={'btn sm' + (g.id === gid ? ' primary' : '')} onClick={() => ghs.setSel(g.id)}><span className="pill" style={{ padding: 0, background: 'none', color: g.status === 'normal' ? 'var(--good)' : g.status === 'warning' ? 'var(--warning)' : g.status === 'alarm' ? 'var(--critical)' : 'var(--text-3)' }}><span className="dot" /></span>{g.code}</button>)}</div>
        </Panel>
        <Panel title={L('Environment', '环境') + (gh ? ' (' + gh.code + ')' : '')}>
          {['temperature', 'humidity', 'light', 'co2', 'soil_moisture'].map((m) => <div className="list-row" key={m}><span className="dim" style={{ flex: 1 }}>{lang === 'zh' ? METRIC[m].zh : METRIC[m].en}</span><EnvVal env={genv} metric={m} /></div>)}
        </Panel>
        <Panel title={L('Temperature (24 h)', '温度（24小时）')}>
          {hist.data ? <LineChart x={hist.data.series.temperature.map((p: any) => p.t)} xFormat={time} series={[{ name: L('Temperature', '温度'), color: 'var(--s1)', values: hist.data.series.temperature.map((p: any) => p.v), area: true }]} height={210} unit="°C" markers={false} /> : <div style={{ height: 210 }} />}
        </Panel>
      </div>

      <div className="grid mt" style={{ gridTemplateColumns: 'minmax(0,1.25fr) minmax(0,1fr) minmax(0,1fr)' }}>
        <Panel title={L('Climate Control Status', '环境控制状态') + (gh ? ' (' + gh.code + ')' : '')} right={<Link href="/climate"><a className="link-btn">{L('Open', '打开')} <ArrowRight size={14} /></a></Link>}>
          <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(104px, 1fr))', gap: 8 }}>
            {([['heater', Flame, L('Heating', '加热')], ['cooling_pad', Snowflake, L('Cooling', '降温')], ['ventilation_fan', Fan, L('Ventilation', '通风')], ['roof_vent', PanelTop, L('Roof Window', '天窗')],
              ['side_window', PanelLeftOpen, L('Side Window', '侧窗')], ['shade_curtain', Blinds, L('Shade Curtain', '遮阳帘')], ['circulation_fan', Wind, L('Circulation', '环流')], ['dehumidifier', CloudFog, L('Dehumidifier', '除湿')],
              ['grow_light', Lightbulb, L('Grow Light', '补光灯')], ['co2_doser', Gauge, L('CO₂ Dosing', 'CO₂ 施放')]] as any[]).map(([st, I, label]: any) => {
              const ds = devices.data ? devices.data.rows.filter((x: any) => x.subtype === st) : [];
              if (!ds.length) return null; // the greenhouse has no such device
              const online = ds.filter((x: any) => x.status === 'online');
              const lvl = (x: any) => { const v = String(x.state || ''); if (v === 'on' || v === 'open' || v === 'running') return 100; const n = parseFloat(v); return isFinite(n) ? n : 0; };
              const onDev = online.filter((x: any) => lvl(x) > 0);
              const pct = st === 'shade_curtain' || st === 'roof_vent' || st === 'side_window';
              const level = online.length ? Math.round(online.reduce((t: number, x: any) => t + lvl(x), 0) / online.length) : 0;
              const word = st === 'roof_vent' || st === 'side_window' ? [L('OPEN', '开启'), L('CLOSED', '关闭')] : [L('ON', '开'), L('OFF', '关')];
              const stateTxt = !online.length ? (ds.some((x: any) => x.status === 'maintenance') ? L('MAINTENANCE', '维护') : L('OFFLINE', '离线'))
                : pct && level > 0 && level < 100 ? level + '%' : onDev.length ? word[0] + (online.length > 1 && onDev.length < online.length ? ' ' + onDev.length + '/' + online.length : '') : word[1];
              const down = ds.length - online.length;
              return <div key={st} className={'tile' + (onDev.length ? ' on' : '')} style={{ textAlign: 'center', padding: '10px 4px' }} title={ds.map((x: any) => x.code + ': ' + x.status + ' · ' + (x.state || '—')).join(String.fromCharCode(10))}>
                <I size={26} color={!online.length ? 'var(--warning)' : onDev.length ? 'var(--good)' : 'var(--text-2)'} />
                <div style={{ fontSize: 12.5, marginTop: 5 }}>{label}</div>
                <div style={{ fontSize: 12, fontWeight: 700, color: !online.length ? 'var(--warning)' : onDev.length ? 'var(--good)' : 'var(--text-3)' }}>{stateTxt}</div>
                {online.length > 0 && down > 0 && <div style={{ fontSize: 11, color: 'var(--warning)' }}>{down} {L('not online', '台不在线')}</div>}
              </div>;
            })}
          </div>
        </Panel>
        <Panel title={L('Irrigation & Fertigation (Today)', '灌溉与施肥（今日）')} right={<Link href="/irrigation"><a className="link-btn">{L('Open', '打开')} <ArrowRight size={14} /></a></Link>}>
          {dash.data && (() => {
            const ir = (dash.data.irrigation || []).filter((x: any) => x.greenhouse_id === gid)[0] || { planned: 0, done: 0, fert_planned: 0, fert_done: 0 };
            return <>
              <div className="list-row"><Droplet size={20} color="var(--s2)" /><div style={{ flex: 1 }}><div className="row"><span>{L('Irrigation', '灌溉')} {num(ir.done)} / {num(ir.planned)} {L('cycles', '次')}</span><div className="spacer" /><b>{pct(ir.planned ? 100 * ir.done / ir.planned : null, 0)}</b></div><Bar value={ir.planned ? 100 * ir.done / ir.planned : 0} color="var(--s2)" /></div></div>
              <div className="list-row"><Sprout size={20} color="var(--s5)" /><div style={{ flex: 1 }}><div className="row"><span>{L('Fertigation', '施肥')} {num(ir.fert_done)} / {num(ir.fert_planned)} {L('cycles', '次')}</span><div className="spacer" /><b>{pct(ir.fert_planned ? 100 * ir.fert_done / ir.fert_planned : null, 0)}</b></div><Bar value={ir.fert_planned ? 100 * ir.fert_done / ir.fert_planned : 0} color="var(--s5)" /></div></div>
            </>;
          })()}
        </Panel>
        <Panel title={L('Production Progress', '生产进度')} right={<Link href="/production-orders"><a className="link-btn"><ArrowRight size={14} /></a></Link>}>
          {dash.data && (dash.data.current_order ? (() => {
            const o = dash.data.current_order; const p = o.quantity ? Math.min(100, 100 * o.completed_qty / o.quantity) : 0;
            return <div className="row" style={{ gap: 16 }}>
              <Donut size={130} legend={false} data={[{ label: L('Completed', '已完成'), value: p, color: 'var(--s1)', display: num(p, 0) + '%' }, { label: L('Remaining', '剩余'), value: 100 - p, color: 'var(--panel-hover)', display: num(100 - p, 0) + '%' }]} center={num(p, 0) + '%'} />
              <dl className="kv" style={{ fontSize: 13 }}><dt>{L('Order', '订单')}</dt><dd>{o.order_no}</dd><dt>{L('Crop', '作物')}</dt><dd>{lang === 'zh' ? o.crop_name_zh : o.crop_name}{o.variety_name ? ' / ' + o.variety_name : ''}</dd><dt>{L('Batch', '批次')}</dt><dd>{o.batch_no || '—'}</dd><dt>{L('Plan', '计划')}</dt><dd>{num(o.quantity)} {o.unit}</dd><dt>{L('Completed', '已完成')}</dt><dd>{num(o.completed_qty)} {o.unit}</dd></dl>
            </div>;
          })() : <div className="empty">{L('No order in production', '暂无生产中的订单')}</div>)}
        </Panel>
      </div>

      <div className="grid mt" style={{ gridTemplateColumns: 'minmax(0,1.6fr) minmax(0,1fr)' }}>
        <Panel title={L('Environmental Trend', '环境趋势') + (gh ? ' (' + gh.code + ', ' + L('last 24 h', '最近24小时') + ')' : '')}>
          {hist.data ? <div className="grid" style={{ gridTemplateColumns: 'repeat(3, minmax(0,1fr))' }}>
            {[['temperature', 'var(--s1)', '°C'], ['humidity', 'var(--s2)', '%'], ['co2', 'var(--s6)', 'ppm']].map(([m, c, u]) => <div key={m}><div className="dim" style={{ fontSize: 12.5, marginBottom: 2 }}>{lang === 'zh' ? METRIC[m].zh : METRIC[m].en} ({u}) <Src source={hist.data.series[m][0] && hist.data.series[m][0].source} /></div><LineChart x={hist.data.series[m].map((p: any) => p.t)} xFormat={time} series={[{ name: lang === 'zh' ? METRIC[m].zh : METRIC[m].en, color: c, values: hist.data.series[m].map((p: any) => p.v) }]} height={170} markers={false} /></div>)}
          </div> : <div style={{ height: 170 }} />}
        </Panel>
        <Panel title={L('Recent Alarms & Events', '最近报警与事件')} right={<Link href="/alarms"><a className="link-btn">{L('View All', '查看全部')} <ArrowRight size={14} /></a></Link>}>
          {dash.data && dash.data.events.map((e: any, i: number) => (
            <div className="list-row" key={i} style={e.kind === 'alarm' && e.severity === 'critical' ? { background: 'var(--critical-bg)', borderRadius: 8, paddingLeft: 8 } : undefined}>
              {e.kind === 'alarm' ? <AlertTriangle size={17} color={e.severity === 'critical' ? 'var(--critical)' : 'var(--warning)'} /> : e.severity === 'success' ? <CheckCircle2 size={17} color="var(--good)" /> : <Info size={17} color="var(--info)" />}
              <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{lang === 'zh' && e.message_zh ? e.message_zh : e.message_en}</span><span className="muted" style={{ fontSize: 12 }}>{dt(e.at).slice(5)}</span>
            </div>
          ))}
        </Panel>
      </div>
    </>
  );
}
