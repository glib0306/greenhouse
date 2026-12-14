import React from 'react';
import Link from 'next/link';
import { ClipboardList, PlayCircle, CheckCircle2, AlertTriangle, Package, BadgeCheck, CalendarClock, ArrowRight } from 'lucide-react';
import { useApp } from '../lib/app';
import { useApi } from '../lib/api';
import { num, d, today, addDays } from '../lib/format';
import { Panel, Kpi, Async, Pill } from '../components/ui';
import { Donut, SERIES, OTHER } from '../components/charts';

/** Plan timeline: one bar per order over a 6-week window, today marked. */
function Timeline({ rows }: { rows: any[] }) {
  const { L, lang } = useApp();
  if (!rows.length) return <div className="empty">{L('No active orders', '无进行中的订单')}</div>;
  const start = addDays(today(), -14), days = 42;
  const pos = (s: string) => (new Date(String(s).slice(0, 10) + 'T00:00:00').getTime() - new Date(start + 'T00:00:00').getTime()) / 864e5;
  const clamp = (x: number) => Math.max(0, Math.min(days, x));
  const color: Record<string, string> = { in_progress: 'var(--good)', planned: 'var(--s2)', delayed: 'var(--critical)', completed: 'var(--info)', cancelled: 'var(--text-3)' };
  const weeks = [0, 7, 14, 21, 28, 35];
  return (
    <div style={{ fontSize: 13 }}>
      <div style={{ display: 'grid', gridTemplateColumns: '220px 1fr', gap: 8, alignItems: 'end', marginBottom: 6 }}>
        <span className="dim">{L('Order', '订单')}</span>
        <div style={{ position: 'relative', height: 16 }}>{weeks.map((w) => <span key={w} className="muted" style={{ position: 'absolute', left: (100 * w / days) + '%', fontSize: 11.5 }}>{addDays(start, w).slice(5)}</span>)}</div>
      </div>
      {rows.map((r) => {
        const a = clamp(pos(r.plan_start)), b = clamp(pos(r.plan_end) + 1);
        return (
          <div key={r.id} style={{ display: 'grid', gridTemplateColumns: '220px 1fr', gap: 8, alignItems: 'center', padding: '5px 0', borderBottom: '1px solid var(--grid)' }}>
            <div style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}><b>{r.order_no}</b> <span className="dim">{lang === 'zh' && r.crop_name_zh ? r.crop_name_zh : r.crop_name} · {r.greenhouse_code}</span></div>
            <div style={{ position: 'relative', height: 20, background: 'var(--panel-hover)', borderRadius: 5 }} title={r.order_no + ': ' + d(r.plan_start) + ' → ' + d(r.plan_end) + ' · ' + num(r.progress || 0, 0) + '%'}>
              {weeks.map((w) => <span key={w} style={{ position: 'absolute', left: (100 * w / days) + '%', top: 0, bottom: 0, borderLeft: '1px solid var(--grid)' }} />)}
              {b > a && <div style={{ position: 'absolute', left: (100 * a / days) + '%', width: (100 * (b - a) / days) + '%', top: 3, bottom: 3, borderRadius: 4, background: 'color-mix(in srgb, ' + color[r.status] + ' 35%, transparent)', overflow: 'hidden' }}>
                <div style={{ width: Math.min(100, r.progress || 0) + '%', height: '100%', background: color[r.status] }} />
              </div>}
              <span style={{ position: 'absolute', left: (100 * 14 / days) + '%', top: -3, bottom: -3, borderLeft: '2px dashed var(--warning)' }} title={L('Today', '今天')} />
            </div>
          </div>
        );
      })}
      <div className="chart-legend mt">{['in_progress', 'planned', 'delayed', 'completed'].map((s) => <span key={s}><i style={{ background: color[s], height: 8, width: 12 }} /><Pill status={s} /></span>)}<span><i style={{ background: 'var(--warning)', width: 2, height: 12 }} />{L('Today', '今天')}</span></div>
    </div>
  );
}

export default function Production() {
  const { L, lang } = useApp();
  const q = useApi<any>('/production/stats', { refreshMs: 60000 });
  return (
    <>
      <div className="page-head"><h1 className="page-title">{L('Production Management', '生产管理')}</h1><div className="spacer" />
        <Link href="/production-orders"><a className="btn primary">{L('Production Orders', '生产订单')} <ArrowRight size={15} /></a></Link>
      </div>
      <Async q={q}>{(s) => {
        const top = s.by_crop.slice(0, 6); const rest = s.by_crop.slice(6).reduce((a: number, x: any) => a + x.qty, 0);
        const donut = top.map((c: any, i: number) => ({ label: lang === 'zh' && c.name_zh ? c.name_zh : c.name_en, value: c.qty, color: SERIES[i] })).concat(rest > 0 ? [{ label: L('Other', '其他'), value: rest, color: OTHER }] : []);
        const total = s.by_crop.reduce((a: number, x: any) => a + x.qty, 0);
        return <>
          <div className="kpis">
            <Kpi icon={<ClipboardList size={24} />} color="var(--s2)" label={L('Total Orders', '订单总数')} value={s.total} />
            <Kpi icon={<PlayCircle size={24} />} color="var(--good)" label={L('In Progress', '进行中')} value={s.by_status.in_progress || 0} />
            <Kpi icon={<AlertTriangle size={24} />} color="var(--critical)" label={L('Delayed', '延误')} value={s.by_status.delayed || 0} />
            <Kpi icon={<CheckCircle2 size={24} />} color="var(--info)" label={L('Completed This Month', '本月完成')} value={s.completed_this_month} />
            <Kpi icon={<Package size={24} />} color="var(--s5)" label={L('Output This Month', '本月产量')} value={num(s.output_trays_this_month)} unit={L('trays', '盘')} />
            <Kpi icon={<BadgeCheck size={24} />} color="var(--s3)" label={L('Quality Pass Rate', '质检合格率')} value={s.quality_pass_rate === null ? '—' : num(s.quality_pass_rate, 1)} unit={s.quality_pass_rate === null ? undefined : '%'} />
          </div>
          <div className="grid" style={{ gridTemplateColumns: 'minmax(0,1.8fr) minmax(0,1fr)' }}>
            <Panel title={L('Production Plan Timeline', '生产计划时间轴')}><Timeline rows={s.timeline} /></Panel>
            <Panel title={L('Planned Trays by Crop (this month)', '本月各作物计划盘数')}>
              {donut.length ? <Donut data={donut} center={num(total)} sub={L('trays', '盘')} size={170} /> : <div className="empty">{L('No tray orders this month', '本月无育苗盘订单')}</div>}
            </Panel>
          </div>
          <div className="grid mt" style={{ gridTemplateColumns: 'minmax(0,1fr) minmax(0,1fr)' }}>
            <Panel title={<span className="row"><CalendarClock size={18} />{L('Starting in the Next 7 Days', '未来7天开工')}</span>}>
              {s.upcoming.length ? s.upcoming.map((u: any) => <div className="list-row" key={u.id}><b style={{ width: 130 }}>{u.order_no}</b><span style={{ flex: 1 }}>{lang === 'zh' && u.crop_name_zh ? u.crop_name_zh : u.crop_name} · {u.greenhouse_code}</span><span className="dim">{d(u.plan_start)}</span></div>) : <div className="empty">{L('Nothing scheduled to start', '暂无即将开工的订单')}</div>}
            </Panel>
            <Panel title={L('Order Status Distribution', '订单状态分布')}>
              {['planned', 'in_progress', 'delayed', 'completed', 'cancelled'].map((k) => <div className="list-row" key={k}><span style={{ width: 120 }}><Pill status={k} /></span><div className="bar-track"><div className="bar-fill" style={{ width: (s.total ? 100 * (s.by_status[k] || 0) / s.total : 0) + '%', background: 'var(--s1)' }} /></div><b style={{ width: 40, textAlign: 'right' }}>{s.by_status[k] || 0}</b></div>)}
              <p className="dim" style={{ fontSize: 12.5, marginBottom: 0 }}>{L('Completion rate (excl. cancelled)', '完成率（不含取消）')}: <b>{num(s.completion_rate, 1)}%</b></p>
            </Panel>
          </div>
        </>;
      }}</Async>
    </>
  );
}
