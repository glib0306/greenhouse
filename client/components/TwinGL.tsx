import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useApp } from '../lib/app';
import { num } from '../lib/format';
import { subtypeLabel, stateText } from './DeviceControl';
import { useFullHeight } from './ui';
import { GreenhouseScene, STATUS_COLOR, typeColor, ZoneOverlay } from './twin/GreenhouseScene';
import type { TwinDevice, TwinProps, TwinZone } from './Twin3D';

/** Overlay metrics: zone floors coloured by the average of the zone's current, valid sensor readings. */
const OVERLAYS: { key: string; en: string; zh: string; digits: number }[] = [
  { key: 'temperature', en: 'Temperature', zh: '温度', digits: 1 }, { key: 'humidity', en: 'Humidity', zh: '湿度', digits: 0 },
  { key: 'co2', en: 'CO₂', zh: 'CO₂', digits: 0 }, { key: 'soil_moisture', en: 'Soil moisture', zh: '土壤湿度', digits: 0 }
];
// Sequential blue ramp (steps 100 -> 700). Light theme: low = light; dark theme: low = dark, so low values recede.
const RAMP = ['#cce3fd', '#9dc8f7', '#6aabf1', '#338ced', '#2370cd', '#1757ac', '#0e3d7e'];
function lerpHex(a: string, b: string, t: number) {
  const pa = parseInt(a.slice(1), 16), pb = parseInt(b.slice(1), 16);
  const c = [16, 8, 0].map((s) => Math.round(((pa >> s) & 255) + (((pb >> s) & 255) - ((pa >> s) & 255)) * t));
  return '#' + c.map((x) => x.toString(16).padStart(2, '0')).join('');
}
function rampColor(t: number, dark: boolean) {
  const steps = dark ? RAMP.slice().reverse() : RAMP;
  const x = Math.max(0, Math.min(1, t)) * (steps.length - 1); const i = Math.min(steps.length - 2, Math.floor(x));
  return lerpHex(steps[i], steps[i + 1], x - i);
}

type ZoneStat = { code: string; value: number; unit: string; n: number; source: 'simulated' | 'measured' | 'mixed' };
function zoneStats(devices: TwinDevice[], zones: TwinZone[], metric: string): ZoneStat[] {
  const acc: Record<string, { s: number; n: number; unit: string; src: Set<string> }> = {};
  devices.forEach((d) => {
    if (!d.zone_code || d.status !== 'online') return;
    (d.readings || []).forEach((r) => {
      if (r.metric !== metric || (r.quality && r.quality !== 'good') || !isFinite(Number(r.value))) return;
      const a = acc[d.zone_code!] = acc[d.zone_code!] || { s: 0, n: 0, unit: r.unit, src: new Set() };
      a.s += Number(r.value); a.n++; a.src.add(r.source);
    });
  });
  return zones.filter((z) => acc[z.code]).map((z) => { const a = acc[z.code]; return { code: z.code, value: a.s / a.n, unit: a.unit, n: a.n, source: a.src.size > 1 ? 'mixed' : (Array.from(a.src)[0] === 'simulated' ? 'simulated' : 'measured') }; });
}

export default function TwinGL(p: TwinProps & { onFail: () => void }) {
  const { L, lang, theme } = useApp();
  const dark = theme !== 'light';
  const host = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<GreenhouseScene | null>(null);
  const [ready, setReady] = useState(false);
  const [overlay, setOverlay] = useState('none');
  const [roof, setRoof] = useState(true);
  const [view, setView] = useState<'iso' | 'top' | 'side'>('iso');
  const [hover, setHover] = useState<{ d: TwinDevice; x: number; y: number } | null>(null);
  const firstStructure = useRef(true);
  const devicesRef = useRef(p.devices); devicesRef.current = p.devices;
  const H = useFullHeight(p.height_px || 360);

  useEffect(() => {
    if (!host.current) return;
    let sc: GreenhouseScene;
    try { sc = new GreenhouseScene(host.current); } catch (e) { p.onFail(); return; }
    sceneRef.current = sc;
    if (process.env.NODE_ENV !== 'production') (window as any).__ghnTwin = sc; // test hook (development builds only)
    // Follows the host box in both directions, so full screen (a taller host) needs no scene rebuild.
    const ro = new (window as any).ResizeObserver((e: any) => sc.resize(Math.floor(e[0].contentRect.width), Math.floor(e[0].contentRect.height)));
    ro.observe(host.current);
    sc.resize(host.current.clientWidth, host.current.clientHeight || H);
    const lost = (ev: Event) => { ev.preventDefault(); p.onFail(); };
    sc.renderer.domElement.addEventListener('webglcontextlost', lost);
    setReady(true);
    return () => { ro.disconnect(); sc.renderer.domElement.removeEventListener('webglcontextlost', lost); sc.dispose(); sceneRef.current = null; };
  }, []);

  useEffect(() => {
    if (!ready || !sceneRef.current) return;
    sceneRef.current.setStructure({ length: p.length, width: p.width, height: p.height }, p.zones, dark, firstStructure.current);
    firstStructure.current = false;
  }, [ready, p.length, p.width, p.height, p.zones, dark]);

  useEffect(() => { if (ready && sceneRef.current) sceneRef.current.setDevices(p.devices, p.highlight === undefined ? null : p.highlight); }, [ready, p.devices, p.highlight, dark, p.zones, p.length, p.width, p.height]);
  useEffect(() => { if (ready && sceneRef.current) sceneRef.current.setRoofVisible(roof); }, [ready, roof, p.zones, dark]);
  useEffect(() => { if (ready && sceneRef.current) sceneRef.current.view(view); }, [ready, view]);

  const ov = OVERLAYS.find((o) => o.key === overlay);
  const stats = useMemo(() => (ov ? zoneStats(p.devices, p.zones, ov.key) : []), [p.devices, p.zones, overlay]);
  const range = useMemo(() => { if (!stats.length) return null; const v = stats.map((s) => s.value); return { min: Math.min.apply(null, v), max: Math.max.apply(null, v), unit: stats[0].unit }; }, [stats]);
  useEffect(() => {
    if (!ready || !sceneRef.current) return;
    if (!ov) { sceneRef.current.setZoneOverlay(null); return; }
    const items: ZoneOverlay[] = p.zones.map((z) => {
      const s = stats.find((x) => x.code === z.code);
      if (!s || !range) return { code: z.code, value: null, color: null, label: null };
      const t = range.max - range.min < 1e-9 ? 0.5 : (s.value - range.min) / (range.max - range.min);
      return { code: z.code, value: s.value, color: rampColor(t, dark), label: num(s.value, ov.digits) + ' ' + s.unit };
    });
    sceneRef.current.setZoneOverlay(items);
  }, [ready, stats, range, overlay, dark, p.zones]);

  const lastPick = useRef(0);
  const down = useRef<{ x: number; y: number } | null>(null);
  const findDev = (id: number | null) => (id === null ? null : devicesRef.current.find((d) => d.id === id) || null);
  const onMove = (e: React.PointerEvent) => {
    if (e.buttons) { if (hover) setHover(null); return; }
    const now = Date.now(); if (now - lastPick.current < 30) return; lastPick.current = now; // a raycast against ~50 spheres is cheap
    const sc = sceneRef.current; if (!sc || !host.current) return;
    const r = host.current.getBoundingClientRect();
    const d = findDev(sc.pick(e.clientX, e.clientY));
    setHover((h) => (d ? { d: d, x: e.clientX - r.left, y: e.clientY - r.top } : h ? null : h));
  };
  const onUp = (e: React.PointerEvent) => {
    const s = down.current; down.current = null;
    if (!s || Math.abs(e.clientX - s.x) + Math.abs(e.clientY - s.y) > 5 || !sceneRef.current) return;
    const d = findDev(sceneRef.current.pick(e.clientX, e.clientY));
    if (d && p.onSelect) p.onSelect(d);
  };
  const srcTag = (s: string) => <span className={'src ' + (s === 'simulated' ? 'sim' : s === 'mixed' ? 'derived' : 'meas')}>{s === 'simulated' ? 'SIM' : s === 'mixed' ? 'SIM+LIVE' : 'LIVE'}</span>;
  const overlaySource = stats.length ? (stats.every((s) => s.source === 'simulated') ? 'simulated' : stats.every((s) => s.source === 'measured') ? 'measured' : 'mixed') : null;
  const typeKeys: [string, string][] = [['sensor', L('Sensor', '传感器')], ['actuator', L('Actuator', '执行器')], ['pump', L('Pump', '水泵')], ['controller', L('Controller', '控制器')]];

  return (
    <div className="twin" style={{ height: H, cursor: hover ? 'pointer' : 'grab' }}
      onPointerDown={(e) => { down.current = { x: e.clientX, y: e.clientY }; }} onPointerUp={onUp} onPointerMove={onMove} onPointerLeave={() => setHover(null)}>
      <div ref={host} style={{ position: 'absolute', inset: 0 }} role="img" aria-label={L('3D digital twin of the greenhouse. Drag to rotate, scroll to zoom, right-drag to pan.', '温室三维数字孪生。拖动旋转，滚轮缩放，右键拖动平移。')} />
      {!p.compact && <div className="twin-bar" onPointerDown={(e) => e.stopPropagation()} onPointerUp={(e) => e.stopPropagation()}>
        <select className="input" value={overlay} onChange={(e) => setOverlay(e.target.value)} aria-label={L('Zone overlay', '区域叠加')}>
          <option value="none">{L('Overlay: none', '叠加：无')}</option>
          {OVERLAYS.map((o) => <option key={o.key} value={o.key}>{L('Overlay: ', '叠加：') + (lang === 'zh' ? o.zh : o.en)}</option>)}
        </select>
        <div className="seg">{(['iso', 'top', 'side'] as const).map((k) => <button key={k} className={view === k ? 'on' : ''} onClick={() => { setView(k); if (view === k && sceneRef.current) sceneRef.current.view(k); }}>{k === 'iso' ? '3D' : k === 'top' ? L('Top', '俯视') : L('Side', '侧视')}</button>)}</div>
        <div className="seg"><button className={roof ? 'on' : ''} onClick={() => setRoof(!roof)}>{L('Roof', '屋顶')}</button></div>
      </div>}
      <div className="twin-foot">
        <div className="chart-legend twin-legend">
          {typeKeys.map(([k, n]) => <span key={k}><i style={{ background: typeColor(k, dark), width: 9, height: 9, borderRadius: 5 }} />{n}</span>)}
          <span><i style={{ background: STATUS_COLOR.offline, width: 9, height: 9, borderRadius: 5 }} />{L('Offline', '离线')}</span>
          <span><i style={{ background: STATUS_COLOR.fault, width: 9, height: 9, borderRadius: 5 }} />{L('Fault', '故障')}</span>
          <span><i style={{ background: STATUS_COLOR.maintenance, width: 9, height: 9, borderRadius: 5 }} />{L('Maintenance', '维护')}</span>
        </div>
        <div style={{ flex: 1 }} />
        {ov && <div className="twin-ramp">
          <span>{(lang === 'zh' ? ov.zh : ov.en) + ' · ' + L('zone average of current readings', '区域当前读数平均值')} {overlaySource && srcTag(overlaySource)}</span>
          {range && num(range.min, ov.digits) !== num(range.max, ov.digits) ? <>
            <div className="bar" style={{ background: 'linear-gradient(90deg,' + [0, 0.25, 0.5, 0.75, 1].map((t) => rampColor(t, dark)).join(',') + ')' }} />
            <div className="ends"><span>{num(range.min, ov.digits)} {range.unit}</span><span>{num(range.max, ov.digits)} {range.unit}</span></div>
          </> : range ? <span className="ends" style={{ justifyContent: 'flex-start', gap: 6 }}><i className="twin-nodata" style={{ background: rampColor(0.5, dark) }} />{num(range.min, ov.digits)} {range.unit} · {L('same in all zones with data', '有数据的区域数值相同')}</span> : null}
          <span><i className="twin-nodata" style={{ background: dark ? '#3a3f44' : '#d9dcdf' }} />{range ? L('No valid reading in zone', '区域内无有效读数') : L('No valid readings for this metric', '该指标无有效读数')}</span>
        </div>}
      </div>
      {hover && <div className="tip" style={{ position: 'absolute', left: Math.min(hover.x + 14, (host.current ? host.current.clientWidth : 600) - 240), top: Math.min(hover.y + 10, H - 120) }}>
        <div className="t">{hover.d.code}{hover.d.zone_code ? ' · ' + hover.d.zone_code : ''} · {subtypeLabel(hover.d.subtype, lang)}</div>
        <div><b>{hover.d.name}</b></div>
        <div className="r">{L('Status', '状态')}: {hover.d.status}{hover.d.state ? ' · ' + stateText(hover.d.state, L) : ''}</div>
        {(hover.d.readings || []).map((r) => <div className="r" key={r.metric}>{r.metric}: <b>{r.quality && r.quality !== 'good' ? '—' : num(r.value, 1) + ' ' + r.unit}</b> {srcTag(r.source)}</div>)}
        {p.onSelect && <div className="t" style={{ marginTop: 3, marginBottom: 0 }}>{L('Click for details', '点击查看详情')}</div>}
      </div>}
    </div>
  );
}
