import React, { useEffect, useMemo, useState } from 'react';
import dynamic from 'next/dynamic';
import { Map as MapIcon, Box, Play } from 'lucide-react';
import { useApp } from '../../lib/app';
import { num, fmtUnit } from '../../lib/format';
import { Panel, Btn, FullHeight } from '../ui';
import { IrrMapData, STATUS_COLOR, ZONE_STATUS, isOn, reading, zoneStatus } from './layout';

// Leaflet and three.js touch window at import time: load them on the client only.
const IrrMap2D = dynamic(() => import('./IrrMap2D'), { ssr: false, loading: () => null });
const IrrMap3D = dynamic(() => import('./IrrMap3D'), { ssr: false, loading: () => null });

function hasWebGL() { try { const c = document.createElement('canvas'); return !!(c.getContext('webgl2') || c.getContext('webgl')); } catch (e) { return false; } }

const LABEL: Record<string, [string, string]> = { running: ['Irrigating', '灌溉中'], completed: ['Done today', '今日已完成'], scheduled: ['Scheduled', '待灌溉'], aborted: ['Aborted', '已中止'], idle: ['No plan today', '今日无计划'] };

export type IrrigationMapProps = { data: IrrMapData; ghId: number; plans: any[]; onGreenhouse: (id: number) => void; onRun?: (zoneId: number) => void };

/** Irrigation map: 2D site plan (Leaflet) or 3D greenhouse (three.js), with the selected zone's details. */
export default function IrrigationMap(p: IrrigationMapProps) {
  const { L, units } = useApp();
  const [mode, setMode] = useState<'2d' | '3d'>('2d');
  const [gl, setGl] = useState(true);
  const [sel, setSel] = useState<string | null>(null);
  useEffect(() => { setGl(hasWebGL()); }, []);
  useEffect(() => { setSel(null); }, [p.ghId]);
  const statusLabel = (s: string) => { const l = LABEL[s]; return l ? L(l[0], l[1]) : s; };
  const zones = p.data.zones.filter((z) => Number(z.area_m2) > 0);
  const current = sel || (zones.filter((z) => z.status === 'running')[0] || zones[0] || { code: null }).code;
  const zone = zones.filter((z) => z.code === current)[0];
  const counts = useMemo(() => { const c: Record<string, number> = {}; zones.forEach((z) => { const s = zoneStatus(z, p.plans); c[s] = (c[s] || 0) + 1; }); return c; }, [p.data, p.plans]);
  const show3d = mode === '3d' && gl;

  const right = <span className="seg">
    <button className={mode === '2d' ? 'on' : ''} onClick={() => setMode('2d')}><MapIcon size={14} style={{ verticalAlign: -2 }} /> {L('Plan', '平面图')}</button>
    <button className={mode === '3d' ? 'on' : ''} onClick={() => setMode('3d')} disabled={!gl} title={gl ? '' : L('WebGL is not available on this computer', '此电脑不支持 WebGL')}><Box size={14} style={{ verticalAlign: -2 }} /> {L('3D', '三维')}</button>
  </span>;

  let detail: React.ReactNode = <div className="empty">{L('No irrigated zones', '无灌溉区域')}</div>;
  if (zone) {
    const st = zoneStatus(zone, p.plans);
    const valve = p.data.devices.filter((d) => d.subtype === 'valve' && d.zone_code === zone.code)[0];
    const soil = p.data.devices.filter((d) => d.subtype === 'soil_moisture' && d.zone_code === zone.code).map((d) => reading(d, 'soil_moisture')).filter(Boolean) as any[];
    const zp = p.plans.filter((x) => x.zone_code === zone.code);
    detail = <div className="irr-detail">
      <div className="irr-detail-head"><span className="irr-swatch" style={{ background: STATUS_COLOR[st] }} /><b>{zone.code}</b><span className="dim">{zone.name}</span></div>
      <div style={{ color: STATUS_COLOR[st], fontWeight: 700, margin: '2px 0 10px' }}>{statusLabel(st)}</div>
      <dl className="kv">
        <dt>{L('Area', '面积')}</dt><dd>{fmtUnit(zone.area_m2, 'm²', units, 0)}</dd>
        <dt>{L('Water today', '今日用水')}</dt><dd>{fmtUnit(zone.water_l, 'L', units, 0)}</dd>
        <dt>{L('Nutrient today', '今日营养液')}</dt><dd>{fmtUnit(zone.nutrient_l, 'L', units, 1)}</dd>
        <dt>{L('Runs today', '今日次数')}</dt><dd>{zone.runs}</dd>
        <dt>{L('Zone valve', '区域阀门')}</dt><dd>{valve ? <>{valve.code} · <span className={isOn(valve.state) ? 'up' : 'dim'}>{isOn(valve.state) ? L('Open', '开启') : L('Closed', '关闭')}</span></> : <span className="dim">{L('None', '无')}</span>}</dd>
        <dt>{L('Soil moisture', '土壤湿度')}</dt><dd>{soil.length ? soil.map((r) => num(r.value, 1) + ' ' + r.unit).join(', ') : <span className="dim">{L('No sensor', '无传感器')}</span>}</dd>
      </dl>
      <div className="dim" style={{ fontSize: 12.5, margin: '10px 0 4px', fontWeight: 600 }}>{L("Today's plans", '今日计划')}</div>
      {zp.length ? zp.map((x) => <div key={x.id} className="irr-plan"><b>{String(x.start_time).slice(0, 5)}</b><span>{x.duration_min} {L('min', '分钟')}</span><span className="dim">{x.enabled ? statusLabel(x.run_status === 'running' ? 'running' : x.run_status === 'completed' ? 'completed' : x.run_status === 'aborted' ? 'aborted' : 'scheduled') : L('Disabled', '已停用')}</span></div>) : <div className="dim" style={{ fontSize: 12.5 }}>{L('No plans for this zone', '此区域无计划')}</div>}
      {p.onRun && <div style={{ marginTop: 12 }}><Btn size="sm" icon={<Play size={14} />} onClick={() => p.onRun!(zone.id)}>{L('Run this zone', '灌溉此区域')}</Btn></div>}
    </div>;
  }

  return <Panel title={L('Irrigation Map', '灌溉地图')} right={right}>
    <div className="irr-wrap">
      <div style={{ minWidth: 0 }}>
        <FullHeight normal={440}>{(H) => show3d
          ? <IrrMap3D data={p.data} ghId={p.ghId} plans={p.plans} selected={current} onZone={setSel} height={H} statusLabel={statusLabel} onFail={() => { setGl(false); setMode('2d'); }} />
          : <IrrMap2D data={p.data} ghId={p.ghId} plans={p.plans} selected={current} onZone={setSel} onGreenhouse={p.onGreenhouse} height={H} statusLabel={statusLabel} />}</FullHeight>
        <div className="irr-legend">
          {ZONE_STATUS.map((s) => <span key={s}><i style={{ background: STATUS_COLOR[s] }} />{statusLabel(s)}{counts[s] ? ' (' + counts[s] + ')' : ''}</span>)}
          <span><i className="line" />{L('Water flowing', '管路供水中')}</span>
          <span className="dim">{show3d ? L('Drag to rotate · scroll to zoom · click a zone', '拖动旋转 · 滚轮缩放 · 点击区域') : L('Click a zone for details · click another greenhouse to switch', '点击区域查看详情 · 点击其他温室切换')}</span>
        </div>
      </div>
      {detail}
    </div>
  </Panel>;
}
