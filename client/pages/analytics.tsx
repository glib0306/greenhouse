import React, { useState } from 'react';
import { Scale, Sprout, BadgeCheck, Droplets, Zap, Coins, TrendingUp, TrendingDown, Lightbulb, Leaf, Info } from 'lucide-react';
import { useApp } from '../lib/app';
import { useApi } from '../lib/api';
import { num, signed, fmtUnit, today, addDays } from '../lib/format';
import { Panel, Kpi, Async, Tabs, Table, Select, Src, Bar, Empty } from '../components/ui';
import { LineChart, BarChart, Donut, Scatter, SERIES, OTHER, Legend } from '../components/charts';
import { METRIC } from '../components/common';
import { GreenhousePerformance, LaborProductivity } from '../components/bi';

const pctChange = (a: number | null, b: number | null) => a === null || b === null || !b ? null : 100 * (a - b) / b;

export default function Analytics() {
  const { L, lang, units } = useApp();
  const [tab, setTab] = useState('overview'); const [days, setDays] = useState('30');
  const [from, setFrom] = useState(addDays(today(), -29)); const [to, setTo] = useState(today());
  const qs = days === 'custom' ? 'from=' + from + '&to=' + to : 'days=' + days;
  const ov = useApi<any>(tab === 'overview' ? '/analytics/overview?' + qs : null);
  const costs = useApi<any>(tab === 'costs' ? '/analytics/costs?' + qs : null);
  const envq = useApi<any>(tab === 'environment' ? '/analytics/environment?' + qs : null);
  const fc = useApi<any>(tab === 'forecast' ? '/analytics/forecast' : null);
  const hist = useApi<any>(tab === 'forecast' ? '/analytics/overview?days=90' : null);

  const insightText = (i: any) => {
    if (i.key === 'yield') return [i.change >= 0, L('Yield per m² ', '单位面积产量') + (i.change >= 0 ? L('increased ', '提高了 ') : L('decreased ', '下降了 ')) + num(Math.abs(i.change), 1) + L('% vs the previous period.', '%（较上一周期）。')];
    if (i.key === 'quality') return [i.value >= i.target, L('Quality pass rate ', '质检合格率 ') + num(i.value, 1) + '% ' + (i.value >= i.target ? L('meets', '达到') : L('is below', '低于')) + L(' the target of ', '目标 ') + num(i.target, 1) + '%.'];
    if (i.key === 'water') return [i.change <= 0, L('Water use ', '用水量') + (i.change <= 0 ? L('fell ', '减少 ') : L('rose ', '增加 ')) + num(Math.abs(i.change), 1) + L('% vs the previous period.', '%（较上一周期）。')];
    if (i.key === 'energy_per_kg') return [i.change <= 0, L('Energy per kg produced ', '单位产量能耗') + (i.change <= 0 ? L('fell ', '下降 ') : L('rose ', '上升 ')) + num(Math.abs(i.change), 1) + '%.'];
    return [true, i.key];
  };

  return (
    <>
      <div className="page-head"><h1 className="page-title">{L('Analytics', '数据分析')}</h1><div className="spacer" />
        {tab !== 'forecast' && <><Select value={days} onChange={setDays} options={[{ value: '7', label: L('Last 7 days', '近7天') }, { value: '30', label: L('Last 30 days', '近30天') }, { value: '90', label: L('Last 90 days', '近90天') }, { value: '365', label: L('Last 12 months', '近12个月') }, { value: 'custom', label: L('Custom range', '自定义') }]} />
          {days === 'custom' && <><input className="input" type="date" value={from} onChange={(e) => setFrom(e.target.value)} aria-label={L('From', '从')} /><span className="dim">→</span><input className="input" type="date" value={to} onChange={(e) => setTo(e.target.value)} aria-label={L('To', '至')} /></>}</>}
      </div>
      <Tabs value={tab} onChange={setTab} tabs={[{ key: 'overview', label: L('Overview', '概览') }, { key: 'greenhouses', label: L('Greenhouse Performance', '温室绩效') }, { key: 'labor', label: L('Labour Productivity', '劳动生产率') }, { key: 'costs', label: L('Batch Costs', '批次成本') }, { key: 'environment', label: L('Environment', '环境统计') }, { key: 'forecast', label: L('Forecast', '预测') }]} />

      {tab === 'overview' && <Async q={ov}>{(o) => {
        const k = o.kpi; const dProd = pctChange(k.production_kg, o.previous.production_kg); const dY = pctChange(k.yield_per_m2, o.previous.yield_per_m2);
        const top = o.crop_share.slice(0, 6); const rest = o.crop_share.slice(6).reduce((a: number, x: any) => a + x.kg, 0);
        const util = [['water', L('Water', '水'), 'L'], ['energy', L('Energy', '能源'), 'kWh'], ['nutrient', L('Nutrient', '营养液'), 'L']];
        return <>
          <div className="kpis">
            <Kpi icon={<Scale size={24} />} color="var(--s1)" label={L('Total Production', '总产量')} value={fmtUnit(k.production_kg, 'kg', units, 0)} sub={dProd !== null && <span className={dProd >= 0 ? 'up' : 'down'}>{signed(dProd)} {L('vs prev.', '环比')}</span>} />
            <Kpi icon={<Sprout size={24} />} color="var(--good)" label={L('Yield per m²', '单位面积产量')} value={k.yield_per_m2 === null ? '—' : num(k.yield_per_m2, 2)} unit={k.yield_per_m2 === null ? undefined : 'kg/m²'} sub={dY !== null && <span className={dY >= 0 ? 'up' : 'down'}>{signed(dY)}</span>} />
            <Kpi icon={<BadgeCheck size={24} />} color="var(--s3)" label={L('Quality Rate', '合格率')} value={k.quality_rate === null ? '—' : num(k.quality_rate, 1)} unit={k.quality_rate === null ? undefined : '%'} />
            <Kpi icon={<Droplets size={24} />} color="var(--s2)" label={L('Water Use', '用水量')} value={fmtUnit(k.water_l, 'L', units, 0)} sub={<Src source={k.sources.water} />} />
            <Kpi icon={<Zap size={24} />} color="var(--warning)" label={L('Energy Use', '能耗')} value={num(k.energy_kwh)} unit="kWh" sub={<Src source={k.sources.energy} />} />
            <Kpi icon={<Coins size={24} />} color="var(--s5)" label={L('Cost per kg', '单位成本')} value={k.cost_per_kg === null ? '—' : num(k.cost_per_kg, 2)} unit={k.cost_per_kg === null ? undefined : 'CNY/kg'} title={L('Materials + labor + prorated utilities of harvested batches', '已采收批次的物料+人工+分摊能源水费')} />
          </div>
          <div className="grid" style={{ gridTemplateColumns: 'minmax(0,1fr) minmax(0,1fr) minmax(0,0.9fr)' }}>
            <Panel title={L('Harvested Production (kg)', '采收产量 (kg)')}><BarChart x={o.trend.map((t: any) => String(t.d).slice(0, 10))} xFormat={(s) => s.slice(5)} series={[{ name: L('Production', '产量'), color: 'var(--s1)', values: o.trend.map((t: any) => t.kg) }]} unit="kg" height={210} /></Panel>
            <Panel title={L('Yield per m² by Harvest Date', '按采收日单位面积产量')}><LineChart x={o.trend.map((t: any) => String(t.d).slice(0, 10))} xFormat={(s) => s.slice(5)} series={[{ name: 'kg/m²', color: 'var(--s2)', values: o.trend.map((t: any) => t.ypa) }]} unit="kg/m²" digits={2} height={210} /></Panel>
            <Panel title={L('Production by Crop', '各作物产量')}>{o.crop_share.length ? <Donut size={150} data={top.map((c: any, i: number) => ({ label: lang === 'zh' && c.name_zh ? c.name_zh : c.name_en, value: c.kg, color: SERIES[i], display: num(c.kg) + ' kg' })).concat(rest ? [{ label: L('Other', '其他'), value: rest, color: OTHER, display: num(rest) + ' kg' }] : [])} center={num(k.production_kg)} sub="kg" /> : <Empty>{L('No harvests in this period', '该期间无采收')}</Empty>}</Panel>
          </div>
          <div className="grid mt" style={{ gridTemplateColumns: 'minmax(0,1.1fr) minmax(0,1fr) minmax(0,1fr)', alignItems: 'start' }}>
            <Panel title={L('Yield vs Mean Growing Temperature', '产量与平均生长温度')} right={o.correlation.length > 0 && <Src source={o.correlation[0].source} />}>
              <Scatter points={o.correlation.map((c: any) => ({ x: c.temp, y: c.ypa, label: c.batch_no }))} xLabel={L('Mean temperature (°C)', '平均温度 (°C)')} yLabel="kg/m²" height={230} />
              <p className="dim" style={{ fontSize: 12, marginBottom: 0 }}>{L('Association only — not evidence of cause. Harvested batches of the last 180 days.', '仅表示相关性，并非因果证据。范围：近180天已采收批次。')}</p>
            </Panel>
            <Panel title={L('Resource Use vs Budget', '资源用量与预算')}>
              {util.map(([key, label, unit]) => { const u = o.utilization[key]; return <div className="list-row" key={key} style={{ flexWrap: 'wrap' }}><span style={{ width: 80 }}>{label}</span><Bar value={u.rate} color={u.rate > 100 ? 'var(--critical)' : u.rate > 90 ? 'var(--warning)' : 'var(--good)'} /><span style={{ width: 70, textAlign: 'right' }}>{u.rate === null ? '—' : num(u.rate, 1) + '%'}</span><span className="dim" style={{ width: '100%', fontSize: 12 }}>{num(u.used)} / {u.budget === null ? L('no budget set', '未设置预算') : num(u.budget)} {unit}</span></div>; })}
              <div className="list-row"><Leaf size={16} color="var(--good)" /><span style={{ flex: 1 }}>{L('Estimated CO₂ from electricity', '电力碳排放估算')}</span><b>{num(o.carbon_kg)} kg</b></div>
              <p className="dim" style={{ fontSize: 12, marginBottom: 0 }}><Info size={12} style={{ verticalAlign: -2 }} /> {L('Emission factor ', '排放因子 ')}{o.carbon_factor === null ? '—' : num(o.carbon_factor, 4)} kg/kWh — {L('placeholder; set your grid factor in Settings.', '占位值，请在设置中填写本地电网因子。')}</p>
            </Panel>
            <Panel title={<span className="row"><Lightbulb size={17} />{L('Insights', '分析洞察')}</span>}>
              {o.insights.length ? o.insights.map((i: any) => { const [good, text] = insightText(i); return <div className="list-row" key={i.key}>{good ? <TrendingUp size={16} color="var(--good)" /> : <TrendingDown size={16} color="var(--critical)" />}<span>{text}</span></div>; }) : <Empty>{L('Not enough data for comparisons', '数据不足，无法比较')}</Empty>}
              <p className="dim" style={{ fontSize: 12, marginBottom: 0 }}>{L('Computed from recorded data; no automated recommendations are made.', '基于已记录数据计算，不提供自动化建议。')}</p>
            </Panel>
          </div>
        </>;
      }}</Async>}

      {tab === 'greenhouses' && <GreenhousePerformance qs={qs} />}
      {tab === 'labor' && <LaborProductivity qs={qs} />}

      {tab === 'costs' && <Panel title={L('Cost per Batch', '批次成本')} right={<span className="dim" style={{ fontSize: 12.5 }}>CNY</span>}>
        <Async q={costs}>{(c) => { const top = c.rows.slice(-12); const series = [{ name: L('Materials', '物料'), color: 'var(--s1)', key: 'materials' }, { name: L('Labor', '人工'), color: 'var(--s2)', key: 'labor' }, { name: L('Electricity', '电费'), color: 'var(--s3)', key: 'electricity' }, { name: L('Heating', '供暖'), color: 'var(--s4)', key: 'heating' }, { name: L('Water', '水费'), color: 'var(--s5)', key: 'water' }].map((s) => ({ name: s.name, color: s.color, values: top.map((r: any) => r[s.key]) }));
          return <>
            {top.length > 0 && <><Legend items={series} /><BarChart x={top.map((r: any) => r.batch_no)} series={series} stacked height={230} /></>}
            <Table rows={c.rows} rowKey={(r: any) => r.batch_no} columns={[
              { key: 'batch_no', label: L('Batch', '批次'), render: (r: any) => <b>{r.batch_no}</b> }, { key: 'crop', label: L('Crop', '作物') },
              { key: 'materials', label: L('Materials', '物料'), num: true, render: (r: any) => num(r.materials, 0) }, { key: 'labor', label: L('Labor', '人工'), num: true, render: (r: any) => num(r.labor, 0) + ' (' + num(r.labor_hours, 1) + 'h)' },
              { key: 'electricity', label: L('Electricity', '电费'), num: true, render: (r: any) => r.energy_prorated ? num(r.electricity, 0) : '—' }, { key: 'heating', label: L('Heating', '供暖'), num: true, render: (r: any) => r.energy_prorated ? num(r.heating, 0) : '—' }, { key: 'water', label: L('Water', '水费'), num: true, render: (r: any) => r.energy_prorated ? num(r.water, 0) : '—' },
              { key: 'total', label: L('Total', '合计'), num: true, render: (r: any) => <b>{num(r.total, 0)}</b> }, { key: 'per_unit', label: L('Per unit', '单位成本'), num: true, render: (r: any) => r.per_unit === null ? '—' : num(r.per_unit, 2) + '/' + r.unit },
              { key: 'per_kg', label: L('Per kg', '每公斤'), num: true, render: (r: any) => r.per_kg === null ? '—' : num(r.per_kg, 2) }, { key: 'per_hectare', label: L('Per ha', '每公顷'), num: true, render: (r: any) => r.per_hectare === null ? '—' : num(r.per_hectare, 0) }
            ]} empty={L('No batches in this period', '该期间无批次')} />
            <p className="dim" style={{ fontSize: 12, marginBottom: 0 }}>{L('Utilities are prorated by batch area share of the greenhouse; "—" means the batch has no area recorded. Rates come from Settings.', '能源与水费按批次面积占温室面积比例分摊；“—”表示批次未记录面积。单价取自设置。')}</p>
          </>; }}</Async>
      </Panel>}

      {tab === 'environment' && <Panel title={L('Environment Statistics', '环境统计')}>
        <Async q={envq}>{(e) => <Table rows={e.rows} rowKey={(r: any) => r.code + r.metric} columns={[
          { key: 'code', label: L('Greenhouse', '温室'), render: (r: any) => <b>{r.code}</b> }, { key: 'metric', label: L('Parameter', '参数'), render: (r: any) => METRIC[r.metric] ? (lang === 'zh' ? METRIC[r.metric].zh : METRIC[r.metric].en) + ' (' + METRIC[r.metric].unit + ')' : r.metric },
          { key: 'avg', label: L('Average', '平均'), num: true, render: (r: any) => num(r.avg, 1) }, { key: 'min', label: L('Min', '最低'), num: true, render: (r: any) => num(r.min, 1) }, { key: 'max', label: L('Max', '最高'), num: true, render: (r: any) => num(r.max, 1) },
          { key: 'samples', label: L('Samples', '样本'), num: true, render: (r: any) => num(r.samples) }, { key: 'src', label: L('Source', '来源'), render: (r: any) => String(r.sources || '').split(',').map((s: string) => <Src key={s} source={s} />) }
        ]} />}</Async>
      </Panel>}

      {tab === 'forecast' && <Async q={fc}>{(f) => !f.available ? <Panel title={L('Forecast', '预测')}><div className="empty" style={{ color: 'var(--critical)' }}>{f.error}</div></Panel> : <>
        <p className="dim" style={{ marginTop: 0, fontSize: 13 }}>{L('Method', '方法')}: {f.method}. {L('Based on', '基于')} {f.source_points} {L('harvest days in the last 90 days. Forecasts are statistical trends, not agronomic predictions.', '个近90天采收日。预测仅为统计趋势，并非农艺预测。')}</p>
        <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(360px, 1fr))' }}>
          {[['production_kg', L('Production (kg/day)', '产量 (kg/天)'), 'kg', 'production_kg'], ['yield_per_m2', L('Yield per m²', '单位面积产量'), 'kg/m²', 'ypa'], ['quality_rate', L('Quality pass rate', '质检合格率'), '%', null]].map(([key, title, unit, hk]) => {
            const fs = f.forecasts[key as string]; const h = hist.data && hk ? hist.data.trend : [];
            const hx = h.map((t: any) => String(t.d).slice(0, 10)); const hv = h.map((t: any) => hk === 'ypa' ? t.ypa : t.kg);
            const px = fs && fs.points ? fs.points.map((p: any) => p.date) : [];
            const x = hx.concat(px); const pad = (n: number) => Array(n).fill(null);
            return <Panel key={key as string} title={title} right={fs && fs.status === 'ok' ? <span className="dim" style={{ fontSize: 12 }}>n={fs.n} · R²={num(fs.r2, 2)} <Src source="derived" /></span> : undefined}>
              {!fs || fs.status !== 'ok' ? <Empty>{L('Insufficient data (needs ≥5 points)', '数据不足（需≥5个点）')}{fs ? ' — n=' + fs.n : ''}</Empty> : <>
                <Legend items={[{ name: L('Actual', '实际'), color: 'var(--s1)' }, { name: L('Forecast (90% interval)', '预测（90%区间）'), color: 'var(--s2)', dash: true }]} />
                <LineChart height={200} unit={unit as string} digits={unit === 'kg' ? 0 : 2} x={x} xFormat={(s) => s.slice(5)} markers={false} series={[
                  ...(hv.length ? [{ name: L('Actual', '实际'), color: 'var(--s1)', values: hv.concat(pad(px.length)) }] : []),
                  { name: L('Forecast', '预测'), color: 'var(--s2)', dash: true, values: pad(hv.length).concat(fs.points.map((p: any) => p.value)), band: { low: pad(hv.length).concat(fs.points.map((p: any) => p.low)), high: pad(hv.length).concat(fs.points.map((p: any) => p.high)) } }
                ]} />
              </>}
            </Panel>;
          })}
        </div>
      </>}</Async>}
    </>
  );
}
