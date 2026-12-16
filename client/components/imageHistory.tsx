import React, { useState } from 'react';
import { useApp } from '../lib/app';
import { useApi } from '../lib/api';
import { num, dt, d } from '../lib/format';
import { Panel, Async, Table, Select } from './ui';
import { LineChart, SERIES } from './charts';
import { useGreenhouses } from './common';

const TASK: Record<string, [string, string]> = { vision: ['Symptom segmentation', '症状分割'], diagnosis: ['Diagnosis', '诊断'], plant_id: ['Plant identification', '植物识别'], maturity: ['Maturity', '成熟度'], count: ['Count', '计数'], measure: ['Measurement', '测量'] };

/** Every model result recorded for one photo (AIH-009): a newer model never erases what an older one said. */
export function InferenceHistory({ id }: { id: number }) {
  const { L, lang } = useApp();
  const q = useApi<any>('/vision/images/' + id + '/inferences');
  return <Async q={q}>{(h: any) => h.rows.length ? <div style={{ marginTop: 10 }}>
    <div className="dim" style={{ fontSize: 12.5, marginBottom: 4 }}>{L('Result history', '结果历史')} ({h.rows.length})</div>
    <Table rows={h.rows} columns={[
      { key: 'created_at', label: L('When', '时间'), render: (r: any) => dt(r.created_at) },
      { key: 'task', label: L('Model task', '模型任务'), render: (r: any) => TASK[r.task] ? (lang === 'zh' ? TASK[r.task][1] : TASK[r.task][0]) : r.task },
      { key: 'model_ref', label: L('Model', '模型'), render: (r: any) => r.model_ref || '—' },
      { key: 'top_class', label: L('Result', '结果'), render: (r: any) => <>{r.top_class || (r.value !== null ? num(r.value, 2) : '—')}{r.confidence !== null ? <span className="dim"> ({num(100 * r.confidence, 0)} %)</span> : null}{r.uncertain ? <span className="dim"> · {L('uncertain', '不确定')}</span> : null}</> },
      { key: 'canopy_pct', label: L('Canopy / symptoms', '冠层 / 症状'), render: (r: any) => r.canopy_pct !== null ? num(r.canopy_pct, 1) + ' % / ' + num(r.symptom_pct, 1) + ' %' : '—' }
    ]} />
  </div> : null}</Async>;
}

/** Image-based crop health history and growth trend of a greenhouse (AIH-009). */
export function HealthHistoryPanel() {
  const { L } = useApp();
  const ghs = useGreenhouses(); const [gh, setGh] = useState('all'); const [days, setDays] = useState('90');
  const q = useApi<any>('/vision/health-history?days=' + days + (gh !== 'all' ? '&greenhouse_id=' + gh : ''), { deps: [gh, days] });
  return <Panel title={L('Crop health from photos', '照片中的作物健康')} style={{ marginTop: 14 }} right={<div className="row" style={{ gap: 8 }}>
    <Select value={gh} onChange={setGh} options={[{ value: 'all', label: L('All greenhouses', '全部温室') }].concat(ghs.list.map((g: any) => ({ value: String(g.id), label: g.code })))} />
    <Select value={days} onChange={setDays} options={[['30', L('30 days', '30 天')], ['90', L('90 days', '90 天')], ['180', L('180 days', '180 天')], ['365', L('1 year', '1 年')]].map((o) => ({ value: o[0], label: o[1] }))} />
  </div>}>
    <Async q={q}>{(h: any) => <>
      <div className="row wrap" style={{ gap: 16, fontSize: 13, marginBottom: 8 }}>
        <span>{L('Photos', '照片')} <b>{h.photos}</b> · {L('analysed', '已分析')} <b>{h.analysed}</b> · {L('model results stored', '已存模型结果')} <b>{h.inferences}</b></span>
        <span>{L('Canopy trend', '冠层趋势')} <b>{h.trend.canopy_pp_per_week === null ? '—' : (h.trend.canopy_pp_per_week > 0 ? '+' : '') + num(h.trend.canopy_pp_per_week, 1) + L(' points / week', ' 个百分点 / 周')}</b></span>
        <span>{L('Symptom trend', '症状趋势')} <b className={h.trend.symptom_pp_per_week > 0.5 ? 'down' : ''}>{h.trend.symptom_pp_per_week === null ? '—' : (h.trend.symptom_pp_per_week > 0 ? '+' : '') + num(h.trend.symptom_pp_per_week, 1) + L(' points / week', ' 个百分点 / 周')}</b></span>
        {h.diagnoses.length > 0 && <span>{L('Diagnoses', '诊断')}: {h.diagnoses.slice(0, 4).map((x: any) => x.name_en + ' ×' + x.n).join(', ')}</span>}
      </div>
      {h.series.filter((s: any) => s.canopy_pct !== null).length > 1 ? <LineChart x={h.series.map((s: any) => s.day)} xFormat={(s) => d(s)} unit=" %" digits={1} height={200} markers series={[
        { name: L('Canopy cover', '冠层覆盖'), color: SERIES[0], values: h.series.map((s: any) => s.canopy_pct) },
        { name: L('Symptom cover', '症状覆盖'), color: SERIES[3], values: h.series.map((s: any) => s.symptom_pct) }]} />
        : <div className="dim">{L('Fewer than two days with analysed photos in this period.', '此期间有分析结果的天数不足两天。')}</div>}
      <p className="dim" style={{ fontSize: 12 }}>{L('Daily means of the analysed photos. Trend = least-squares slope over the period; photos from different angles, distances or light add noise, so compare photos taken the same way.', '已分析照片的日均值。趋势 = 期间的最小二乘斜率；不同角度、距离或光照的照片会带来噪声，应比较相同方式拍摄的照片。')}</p>
    </>}</Async>
  </Panel>;
}
