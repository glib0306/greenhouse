import React, { useState } from 'react';
import { TrendingUp, TrendingDown, Minus, CheckCircle2, EyeOff } from 'lucide-react';
import { useApp } from '../lib/app';
import { useApi } from '../lib/api';
import { num, d } from '../lib/format';
import { Panel, Kpi, Async, Pill, Table, Select, Empty } from './ui';
import { LineChart } from './charts';
import { useGreenhouses, GhSelect } from './common';

const TREND: Record<string, [string, string, string]> = {
  rising: ['critical', 'Rising', '上升'], new: ['warning', 'New', '新发现'], unchecked: ['warning', 'Not checked recently', '近期未巡查'], stable: ['info', 'Stable', '稳定'], falling: ['good', 'Falling', '下降'], resolved: ['neutral', 'Resolved', '已消退']
};
const METHOD: Record<string, [string, string]> = { chemical: ['Chemical', '化学'], biological: ['Biological', '生物'], cultural: ['Cultural', '农业'], mechanical: ['Mechanical', '物理'] };
const signed = (v: number | null, digits: number) => v === null || v === undefined ? '—' : (v > 0 ? '+' : '') + num(v, digits);

function Detail({ o }: { o: any }) {
  const { L, lang } = useApp();
  const dates = Array.from(new Set(o.series.map((s: any) => s.date).concat(o.photos.map((p: any) => p.date)))).sort() as string[];
  const at = (arr: any[], k: string) => dates.map((dd) => { const x = arr.find((y: any) => y.date === dd); return x && x[k] !== null && x[k] !== undefined ? Number(x[k]) : null; });
  const hasInc = o.series.some((s: any) => s.incidence !== null);
  return <div className="grid" style={{ gridTemplateColumns: 'minmax(0,2fr) minmax(0,1fr)', alignItems: 'start' }}>
    <div>
      <b>{o.greenhouse_code} · {lang === 'zh' ? o.pest_name_zh : o.pest_name}</b> <Pill status={TREND[o.trend][0]} label={L(TREND[o.trend][1], TREND[o.trend][2])} />
      {hasInc && <div className="mt"><LineChart x={dates} xFormat={(s) => s.slice(5)} unit="%" yMin={0} height={210} markers series={[
        { name: L('Incidence (scouting)', '发生率（巡查）'), color: 'var(--critical)', values: at(o.series, 'incidence') },
        ...(o.photos.length ? [{ name: L('Leaf symptoms on photos (model)', '照片叶片症状（模型）'), color: 'var(--s4)', values: at(o.photos, 'symptom_pct') }] : [])]} /></div>}
      <div className="mt"><LineChart x={dates} xFormat={(s) => s.slice(5)} unit={L('severity 0-4', '严重度 0-4')} yMin={0} yMax={4} height={150} markers digits={0} series={[
        { name: L('Highest severity', '最高严重度'), color: 'var(--warning)', values: at(o.series, 'severity') }, { name: L('Zones affected', '受影响区域'), color: 'var(--s2)', values: at(o.series, 'zones') }]} /></div>
      <h4 style={{ margin: '12px 0 6px' }}>{L('Treatments and incidence before / after', '防治措施及前后发生率')}</h4>
      <Table rows={o.treatments} empty={L('No treatment recorded in the period', '期间无防治记录')} columns={[
        { key: 'date', label: L('Applied', '施用日期'), render: (t: any) => d(t.date) }, { key: 'treatment_no', label: L('No.', '编号') },
        { key: 'method', label: L('Method', '方式'), render: (t: any) => METHOD[t.method] ? L(METHOD[t.method][0], METHOD[t.method][1]) : t.method }, { key: 'product_name', label: L('Product', '产品'), render: (t: any) => t.product_name || '—' },
        { key: 'before', label: L('Before', '之前'), render: (t: any) => t.before ? (t.before.incidence !== null ? num(t.before.incidence, 1) + '%' : 'S' + t.before.severity) + ' · ' + d(t.before.date) : '—' },
        { key: 'after', label: L('After (3-14 d)', '之后（3-14 天）'), render: (t: any) => t.after ? (t.after.incidence !== null ? num(t.after.incidence, 1) + '%' : 'S' + t.after.severity) + ' · ' + d(t.after.date) : L('not scouted yet', '尚未巡查') },
        { key: 'change_pp', label: L('Change', '变化'), num: true, render: (t: any) => t.change_pp === null ? '—' : <span className={t.change_pp < 0 ? 'up' : t.change_pp > 0 ? 'down' : ''}>{signed(t.change_pp, 1)} pp</span> }]} />
    </div>
    <dl className="kv">
      <dt>{L('Found since', '本次发现于')}</dt><dd>{d(o.first_seen)} ({o.duration_days} {L('days', '天')}){o.earlier_episodes > 0 ? ' · ' + o.earlier_episodes + L(' earlier episode(s) in the period', ' 次此前发生（期间内）') : ''}</dd>
      <dt>{L('Last checked', '最近巡查')}</dt><dd>{d(o.last_checked)}{o.days_since_check > 0 ? ' · ' + o.days_since_check + L(' days ago', ' 天前') : ''}</dd>
      <dt>{L('Now', '当前')}</dt><dd>{L('severity ', '严重度 ')}{o.latest.severity}{o.latest.incidence !== null ? ' · ' + num(o.latest.incidence, 1) + '%' : ''} · {o.latest.zones} {L('zones', '个区域')}</dd>
      <dt>{L('Peak', '峰值')}</dt><dd>{L('severity ', '严重度 ')}{o.peak.severity}{o.peak.incidence !== null ? ' · ' + num(o.peak.incidence, 1) + '%' : ''} · {d(o.peak.date)}</dd>
      <dt>{L('Rate (last 3 weeks)', '速率（近 3 周）')}</dt><dd>{signed(o.incidence_per_week, 1)} pp / {L('week', '周')} · {L('severity ', '严重度 ')}{signed(o.severity_per_week, 2)} / {L('week', '周')}</dd>
      <dt>{L('Spread', '扩散')}</dt><dd>{o.zones_first} → {o.zones_latest} {L('zones', '个区域')}</dd>
      <dt>AUDPC</dt><dd>{o.audpc_incidence !== null ? num(o.audpc_incidence, 0) + ' %·' + L('days', '天') + ' · ' : ''}{num(o.audpc_severity, 0)} {L('severity-days', '严重度·天')} · {L('relative ', '相对 ')}{num(o.relative_audpc, 3)}</dd>
      <dt>{L('Scouting days', '巡查天数')}</dt><dd>{o.checks}</dd>
    </dl>
  </div>;
}

/** Pest & Disease → Progression (SRS 3.7 AIH-007): outbreaks from scouting over time, rate, AUDPC, treatments. */
export function ProgressionTab({ reload }: { reload: number }) {
  const { L, lang } = useApp();
  const ghs = useGreenhouses();
  const [days, setDays] = useState('90'); const [gh, setGh] = useState<any>('all'); const [resolved, setResolved] = useState('1'); const [sel, setSel] = useState<string | null>(null);
  const q = useApi<any>('/disease-progression?days=' + days + (gh !== 'all' ? '&greenhouse_id=' + gh : '') + '&include_resolved=' + (resolved === '1' ? '1' : '0'), { deps: [days, gh, resolved, reload] });
  return <Async q={q}>{(x) => { const s = x.summary; const key = (o: any) => o.greenhouse_id + '|' + o.pest_code; const cur = x.outbreaks.find((o: any) => key(o) === sel) || x.outbreaks[0]; return <>
    <div className="grid kpis" style={{ gridTemplateColumns: 'repeat(5, minmax(0,1fr))' }}>
      <Kpi icon={<TrendingUp size={20} />} color="var(--critical)" label={L('Rising', '上升')} value={s.rising} sub={s.new ? L(s.new + ' new', s.new + ' 个新发现') : undefined} title={L('New: found again after a clean check, too few checks for a rate yet', '新发现：在未发现后再次出现，巡查次数尚不足以计算速率')} />
      <Kpi icon={<EyeOff size={20} />} color="var(--warning)" label={L('Not checked recently', '近期未巡查')} title={L('Found, but no scouting for ' + x.rules.unchecked_days + ' days', '已发现，但 ' + x.rules.unchecked_days + ' 天未巡查')} value={s.unchecked} />
      <Kpi icon={<Minus size={20} />} color="var(--s1)" label={L('Stable', '稳定')} value={s.stable} />
      <Kpi icon={<TrendingDown size={20} />} color="var(--good)" label={L('Falling', '下降')} value={s.falling} />
      <Kpi icon={<CheckCircle2 size={20} />} color="var(--text-3)" label={L('Resolved', '已消退')} value={s.resolved} />
    </div>
    <Panel className="mt" title={L('Disease and pest progression', '病虫害发展进程')} right={<div className="row" style={{ gap: 8 }}>
      <GhSelect list={ghs.list} value={gh} all onChange={setGh} />
      <Select value={days} onChange={setDays} options={[{ value: '30', label: L('Last 30 days', '近 30 天') }, { value: '90', label: L('Last 90 days', '近 90 天') }, { value: '180', label: L('Last 180 days', '近 180 天') }, { value: '365', label: L('Last 365 days', '近 365 天') }]} />
      <Select value={resolved} onChange={setResolved} options={[{ value: '1', label: L('With resolved', '含已消退') }, { value: '0', label: L('Active only', '仅未消退') }]} />
    </div>}>
      <p className="dim" style={{ marginTop: 0, fontSize: 12.5 }}>{L('One line per greenhouse and pest found by scouting; figures describe the current episode (a check that finds nothing ends an episode). Rising: incidence up ' + x.rules.rising_pp_week + ' points or severity up half a class per week over the last ' + x.rules.rate_days + ' days. AUDPC is the area under the disease progress curve; the relative value (0-1) compares outbreaks of different length. Photo symptoms are a model estimate, shown for comparison only.',
        '每个温室与病虫害一行，来自巡查记录；数值描述本次发生（某次巡查未发现即结束一次发生）。上升：近 ' + x.rules.rate_days + ' 天发生率每周上升 ' + x.rules.rising_pp_week + ' 个百分点或严重度每周上升半级。AUDPC 为病害进程曲线下面积；相对值（0-1）可比较不同时长的发生。照片症状为模型估计，仅供对照。')}</p>
      {x.outbreaks.length ? <Table rows={x.outbreaks} rowKey={key} selectedId={cur ? key(cur) : null} onRowClick={(o: any) => setSel(key(o))} columns={[
        { key: 'greenhouse_code', label: L('Greenhouse', '温室') }, { key: 'pest', label: L('Pest / disease', '病虫害'), render: (o: any) => <b>{lang === 'zh' ? o.pest_name_zh : o.pest_name}</b> },
        { key: 'trend', label: L('Trend', '趋势'), render: (o: any) => <Pill status={TREND[o.trend][0]} label={L(TREND[o.trend][1], TREND[o.trend][2])} /> },
        { key: 'now', label: L('Now', '当前'), render: (o: any) => 'S' + o.latest.severity + (o.latest.incidence !== null ? ' · ' + num(o.latest.incidence, 1) + '%' : '') },
        { key: 'rate', label: L('Per week', '每周'), num: true, render: (o: any) => <span className={o.incidence_per_week > 0 ? 'down' : o.incidence_per_week < 0 ? 'up' : ''}>{signed(o.incidence_per_week, 1)} pp</span> },
        { key: 'zones', label: L('Zones', '区域'), render: (o: any) => o.zones_first + ' → ' + o.zones_latest },
        { key: 'relative_audpc', label: L('Rel. AUDPC', '相对 AUDPC'), num: true, render: (o: any) => num(o.relative_audpc, 3) },
        { key: 'first_seen', label: L('Found since', '本次发现于'), render: (o: any) => <span>{d(o.first_seen)}{o.earlier_episodes > 0 ? <span className="dim"> (+{o.earlier_episodes})</span> : null}</span> },
        { key: 'last_checked', label: L('Last checked', '最近巡查'), render: (o: any) => <span className={o.trend === 'unchecked' ? 'down' : ''}>{d(o.last_checked)}</span> },
        { key: 'treatments', label: L('Treatments', '防治'), num: true, render: (o: any) => o.treatments.length }]} />
        : <Empty>{L('Nothing found by scouting in this period.', '此期间巡查未发现病虫害。')}</Empty>}
    </Panel>
    {cur && <Panel className="mt" title={L('Progress curve', '发展曲线')}><Detail o={cur} /></Panel>}
  </>; }}</Async>;
}
