import React, { useState } from 'react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { ArrowRight } from 'lucide-react';
import { useApp } from '../../lib/app';
import { useApi } from '../../lib/api';
import { num } from '../../lib/format';
import { Panel, Async, Select, FullHeight } from '../ui';
import type { SiteLayer } from './colors';
import type { GrowthRow } from './growthModel';

// Leaflet and three.js need the browser: client-only chunks.
const SiteMap = dynamic(() => import('./SiteMap'), { ssr: false, loading: () => null });
const Growth3D = dynamic(() => import('./Growth3D'), { ssr: false, loading: () => null });

const LAYERS: { key: SiteLayer; en: string; zh: string }[] = [{ key: 'status', en: 'Status', zh: '状态' }, { key: 'temperature', en: 'Temperature', zh: '温度' }, { key: 'pest', en: 'Pest risk', zh: '病虫害' }, { key: 'irrigation', en: 'Irrigation', zh: '灌溉' }];
const LEGEND: Record<SiteLayer, [string, string, string][]> = {
  status: [['#16a34a', 'Normal', '正常'], ['#f26b1d', 'Alarm / device down', '报警/设备离线'], ['#dc3c3d', 'Critical', '严重']],
  temperature: [['#2f6fd6', '< 16 °C', '< 16 °C'], ['#16a34a', '20 °C', '20 °C'], ['#e0a100', '26 °C', '26 °C'], ['#dc3c3d', '> 30 °C', '> 30 °C']],
  pest: [['#16a34a', 'Low', '低'], ['#e0a100', 'Moderate', '中'], ['#f26b1d', 'High', '高'], ['#dc3c3d', 'Very high', '很高']],
  irrigation: [['#2f8cf0', 'Irrigating', '灌溉中'], ['#7d8aa0', 'Idle', '空闲']]
};

export function SitePanel({ selected, onSelect }: { selected: number | null; onSelect: (id: number) => void }) {
  const { L, lang } = useApp();
  const q = useApi<any>('/ai/site', { refreshMs: 30000 });
  const [layer, setLayer] = useState<SiteLayer>('status');
  return <Panel title={<>{L('Site Map', '园区地图')}{q.data && q.data.site ? <span className="dim" style={{ fontWeight: 400, fontSize: 13 }} title={q.data.site.latitude ? num(q.data.site.latitude, 3) + '°N ' + num(q.data.site.longitude, 3) + '°E' : undefined}> · {lang === 'zh' && q.data.site.name_zh ? q.data.site.name_zh : q.data.site.name}</span> : null}</>}
    right={<span className="seg">{LAYERS.map((l) => <button key={l.key} className={layer === l.key ? 'on' : ''} onClick={() => setLayer(l.key)}>{L(l.en, l.zh)}</button>)}</span>}>
    <Async q={q}>{(d) => <>
      <FullHeight normal={300}>{(H) => <SiteMap site={d.site} greenhouses={d.greenhouses} layer={layer} selected={selected} onSelect={onSelect} height={H} />}</FullHeight>
      <div className="irr-legend">{LEGEND[layer].map((x) => <span key={x[1]}><i style={{ background: x[0] }} />{L(x[1], x[2])}</span>)}<span className="dim">{L('Click a greenhouse for details', '点击温室查看详情')}</span></div>
    </>}</Async>
  </Panel>;
}

export function GrowthPanel({ ghId }: { ghId: number | null }) {
  const { L, lang, can } = useApp();
  const q = useApi<{ rows: GrowthRow[] }>(can('ai:read') ? '/ai/growth' : null, { refreshMs: 600000 });
  const [sel, setSel] = useState<number | null>(null);
  if (!can('ai:read')) return null;
  return <Panel title={L('Crop Growth (3D)', '作物生长（三维）')} right={<Link href="/ai?tab=growth"><a className="link-btn">{L('AI Insights', '智能分析')} <ArrowRight size={14} /></a></Link>}>
    <Async q={q}>{(d) => {
      if (!d.rows.length) return <div className="empty">{L('No batch is growing', '暂无在培批次')}</div>;
      const g = d.rows.filter((r) => r.batch_id === sel)[0] || d.rows.filter((r) => r.greenhouse_id === ghId)[0] || d.rows[0];
      return <>
        <div className="row" style={{ gap: 8, marginBottom: 8 }}>
          <Select value={g.batch_id} onChange={(v) => setSel(Number(v))} options={d.rows.map((r) => ({ value: r.batch_id, label: r.batch_no + ' · ' + (lang === 'zh' ? r.crop_name_zh : r.crop_name) + ' · ' + r.greenhouse_code + (r.zone_code ? '/' + r.zone_code : '') }))} ariaLabel={L('Batch', '批次')} />
          <span className="dim" style={{ fontSize: 12.5 }}>{L('Ready', '预计就绪')}: <b>{g.predicted_ready || '—'}</b>{g.delta_days !== null && g.delta_days !== 0 ? <span className={g.delta_days > 0 ? 'down' : 'up'}> ({g.delta_days > 0 ? '+' : ''}{g.delta_days} {L('d vs plan', '天 对比计划')})</span> : null}</span>
        </div>
        <FullHeight normal={258}>{(H) => <Growth3D g={g} height={H} compact />}</FullHeight>
      </>;
    }}</Async>
  </Panel>;
}
