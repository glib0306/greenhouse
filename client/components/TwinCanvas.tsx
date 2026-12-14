import React, { useEffect, useRef, useState } from 'react';
import { useApp } from '../lib/app';
import { num } from '../lib/format';
import type { TwinDevice, TwinZone } from './Twin3D';
import { useFullHeight } from './ui';

/**
 * Fallback digital twin: dependency-free canvas renderer, used when WebGL is unavailable (Twin3D picks it).
 * Geometry comes from greenhouse dimensions; devices are placed at their registered pos_x/y/z.
 * Device markers show live status; readings carry their data-source label (SIM / LIVE).
 */

const TYPE_COLOR: Record<string, string> = { sensor: '#338ced', meter: '#338ced', actuator: '#0aac23', pump: '#00a888', controller: '#9887ef', camera: '#d28e05' };
const STATUS_COLOR: Record<string, string> = { offline: '#7d8aa0', fault: '#dc3c3d', maintenance: '#fbb315' };

export default function TwinCanvas(p: { length: number; width: number; height: number; devices: TwinDevice[]; zones: TwinZone[]; height_px?: number; onSelect?: (d: TwinDevice) => void; highlight?: number | null }) {
  const { L, theme } = useApp();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ yaw: -0.65, pitch: 0.55, zoom: 1 });
  const H = useFullHeight(p.height_px || 360);
  const [size, setSize] = useState({ w: 600, h: H });
  const [hover, setHover] = useState<{ d: TwinDevice; x: number; y: number } | null>(null);
  const drag = useRef<{ x: number; y: number; yaw: number; pitch: number } | null>(null);
  const markers = useRef<{ d: TwinDevice; x: number; y: number; r: number }[]>([]);

  useEffect(() => {
    if (!wrapRef.current) return;
    setSize({ w: wrapRef.current.clientWidth || 600, h: H });
    const ro = new (window as any).ResizeObserver((e: any) => setSize({ w: Math.floor(e[0].contentRect.width), h: H }));
    ro.observe(wrapRef.current); return () => ro.disconnect();
  }, [H]);

  useEffect(() => {
    const c = canvasRef.current; if (!c) return;
    const dpr = window.devicePixelRatio || 1; c.width = size.w * dpr; c.height = size.h * dpr;
    const ctx = c.getContext('2d')!; ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const Lm = Number(p.length) || 80, W = Number(p.width) || 40, H = Number(p.height) || 6;
    const scale = Math.min(size.w / (Lm * 1.25), size.h / (W * 1.1)) * view.zoom;
    const cy = Math.cos(view.yaw), sy = Math.sin(view.yaw), cp = Math.cos(view.pitch), sp = Math.sin(view.pitch);
    const proj = (x: number, y: number, z: number) => {
      const X = x - Lm / 2, Y = y - W / 2, Z = z * 1.6; // exaggerate height slightly for readability
      const rx = X * cy - Y * sy, ry = X * sy + Y * cy;
      const depth = ry * cp + Z * sp;
      return { x: size.w / 2 + rx * scale, y: size.h * 0.58 + (ry * sp - Z * cp) * scale, depth: depth };
    };
    const dark = theme === 'dark';
    ctx.clearRect(0, 0, size.w, size.h);
    const poly = (pts: number[][], fill: string | null, stroke: string | null, lw = 1) => {
      ctx.beginPath(); pts.forEach((q, i) => { const r = proj(q[0], q[1], q[2]); if (i) ctx.lineTo(r.x, r.y); else ctx.moveTo(r.x, r.y); }); ctx.closePath();
      if (fill) { ctx.fillStyle = fill; ctx.fill(); } if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = lw; ctx.stroke(); }
    };
    // ground & floor
    poly([[-6, -6, 0], [Lm + 6, -6, 0], [Lm + 6, W + 6, 0], [-6, W + 6, 0]], dark ? 'rgba(20,60,40,.35)' : 'rgba(60,140,80,.12)', null);
    // zones laid along the length, proportional to area
    const prod = p.zones.filter((z) => Number(z.area_m2) > 0);
    const totalA = prod.reduce((a, z) => a + Number(z.area_m2), 0) || 1;
    let x0 = 0;
    const zoneColors = ['rgba(10,172,35,.30)', 'rgba(0,168,136,.28)', 'rgba(51,140,237,.26)', 'rgba(152,135,239,.26)'];
    prod.forEach((z, i) => {
      const len = (Number(z.area_m2) / totalA) * Lm;
      poly([[x0, 0, 0.01], [x0 + len, 0, 0.01], [x0 + len, W, 0.01], [x0, W, 0.01]], zoneColors[i % zoneColors.length], dark ? 'rgba(120,200,160,.5)' : 'rgba(40,120,70,.5)');
      // crop rows
      ctx.strokeStyle = dark ? 'rgba(40,200,100,.35)' : 'rgba(20,140,60,.35)'; ctx.lineWidth = 2;
      for (let yy = 3; yy < W - 2; yy += 3) { const a = proj(x0 + 1.5, yy, 0.25), b = proj(x0 + len - 1.5, yy, 0.25); ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke(); }
      const c0 = proj(x0 + len / 2, W / 2, 0.05);
      ctx.fillStyle = dark ? 'rgba(230,240,255,.85)' : 'rgba(20,35,58,.8)'; ctx.font = '600 12px Segoe UI, sans-serif'; ctx.textAlign = 'center'; ctx.fillText(z.code, c0.x, c0.y);
      x0 += len;
    });
    // structure: walls (glass) and gable roof spans
    const glass = dark ? 'rgba(140,190,255,.07)' : 'rgba(80,140,220,.07)';
    const edge = dark ? 'rgba(150,200,255,.55)' : 'rgba(40,90,160,.45)';
    poly([[0, 0, 0], [Lm, 0, 0], [Lm, 0, H], [0, 0, H]], glass, edge);
    poly([[0, W, 0], [Lm, W, 0], [Lm, W, H], [0, W, H]], glass, edge);
    poly([[0, 0, 0], [0, W, 0], [0, W, H], [0, 0, H]], glass, edge);
    poly([[Lm, 0, 0], [Lm, W, 0], [Lm, W, H], [Lm, 0, H]], glass, edge);
    const spans = Math.max(1, Math.round(W / 8)); const sw = W / spans;
    for (let s = 0; s < spans; s++) {
      const ya = s * sw, yb = ya + sw / 2, yc = ya + sw;
      poly([[0, ya, H], [Lm, ya, H], [Lm, yb, H + 1.2], [0, yb, H + 1.2]], glass, edge, 0.8);
      poly([[0, yb, H + 1.2], [Lm, yb, H + 1.2], [Lm, yc, H], [0, yc, H]], glass, edge, 0.8);
    }
    for (let xx = 0; xx <= Lm; xx += Lm / 8) { poly([[xx, 0, 0], [xx, 0, H]], null, edge, 0.6); poly([[xx, W, 0], [xx, W, H]], null, edge, 0.6); }
    // devices, painter's order
    const ds = p.devices.filter((d) => d.pos_x !== null && d.pos_y !== null).map((d) => ({ d, q: proj(Number(d.pos_x), Number(d.pos_y), Number(d.pos_z || 0)) })).sort((a, b) => a.q.depth - b.q.depth);
    markers.current = [];
    ds.forEach(({ d, q }) => {
      const base = proj(Number(d.pos_x), Number(d.pos_y), 0);
      ctx.strokeStyle = dark ? 'rgba(200,220,255,.25)' : 'rgba(40,60,90,.25)'; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(base.x, base.y); ctx.lineTo(q.x, q.y); ctx.stroke();
      const col = STATUS_COLOR[d.status] || TYPE_COLOR[d.device_type] || '#338ced';
      const active = d.state && d.state !== 'off' && d.state !== 'closed' && d.state !== '0';
      const r = d.device_type === 'controller' ? 7 : 6;
      if (active && d.status === 'online') { ctx.beginPath(); ctx.arc(q.x, q.y, r + 5, 0, Math.PI * 2); ctx.fillStyle = 'rgba(10,172,35,.25)'; ctx.fill(); }
      ctx.beginPath(); ctx.arc(q.x, q.y, r, 0, Math.PI * 2); ctx.fillStyle = col; ctx.fill();
      ctx.lineWidth = p.highlight === d.id ? 3 : 2; ctx.strokeStyle = p.highlight === d.id ? '#fff' : (dark ? '#0b1d36' : '#fff'); ctx.stroke();
      markers.current.push({ d, x: q.x, y: q.y, r: r + 4 });
    });
  }, [size, view, p.devices, p.zones, p.length, p.width, p.height, theme, p.highlight]);

  const pick = (e: React.MouseEvent) => {
    const r = canvasRef.current!.getBoundingClientRect(); const x = e.clientX - r.left, y = e.clientY - r.top;
    for (let i = markers.current.length - 1; i >= 0; i--) { const m = markers.current[i]; if ((m.x - x) * (m.x - x) + (m.y - y) * (m.y - y) <= m.r * m.r) return { d: m.d, x, y }; }
    return null;
  };

  return (
    <div ref={wrapRef} className="chart" style={{ height: size.h, userSelect: 'none' }}>
      <canvas ref={canvasRef} style={{ width: size.w, height: size.h, cursor: drag.current ? 'grabbing' : hover ? 'pointer' : 'grab', display: 'block' }}
        onMouseDown={(e) => { drag.current = { x: e.clientX, y: e.clientY, yaw: view.yaw, pitch: view.pitch }; }}
        onMouseUp={(e) => { const moved = drag.current && Math.abs(e.clientX - drag.current.x) + Math.abs(e.clientY - drag.current.y) > 4; drag.current = null; if (!moved) { const h = pick(e); if (h && p.onSelect) p.onSelect(h.d); } }}
        onMouseLeave={() => { drag.current = null; setHover(null); }}
        onMouseMove={(e) => { if (drag.current) { const dx = e.clientX - drag.current.x, dy = e.clientY - drag.current.y; setView((v) => ({ ...v, yaw: drag.current!.yaw + dx * 0.008, pitch: Math.max(0.15, Math.min(1.35, drag.current!.pitch + dy * 0.006)) })); } else setHover(pick(e)); }}
        onWheel={(e) => setView((v) => ({ ...v, zoom: Math.max(0.5, Math.min(3, v.zoom * (e.deltaY < 0 ? 1.1 : 0.9))) }))}
        role="img" aria-label={L('3D digital twin of the greenhouse', '温室三维数字孪生')} />
      {hover && <div className="tip" style={{ left: Math.min(hover.x + 12, size.w - 230), top: hover.y + 8 }}>
        <div className="t">{hover.d.code} · {hover.d.zone_code || ''}</div>
        <div><b>{hover.d.name}</b></div>
        <div className="r">{L('Status', '状态')}: {hover.d.status}{hover.d.state ? ' · ' + hover.d.state : ''}</div>
        {(hover.d.readings || []).map((r) => <div className="r" key={r.metric}>{r.metric}: <b>{num(r.value, 1)} {r.unit}</b> <span className={'src ' + (r.source === 'simulated' ? 'sim' : 'meas')}>{r.source === 'simulated' ? 'SIM' : 'LIVE'}</span></div>)}
      </div>}
      <div className="chart-legend" style={{ position: 'absolute', left: 8, bottom: 6, fontSize: 11.5 }}>
        {[['sensor', L('Sensor', '传感器')], ['actuator', L('Actuator', '执行器')], ['pump', L('Pump', '水泵')], ['controller', L('Controller', '控制器')]].map(([k, n]) => <span key={k}><i style={{ background: TYPE_COLOR[k], width: 9, height: 9, borderRadius: 5 }} />{n}</span>)}
        <span><i style={{ background: STATUS_COLOR.offline, width: 9, height: 9, borderRadius: 5 }} />{L('Offline', '离线')}</span>
        <span><i style={{ background: STATUS_COLOR.maintenance, width: 9, height: 9, borderRadius: 5 }} />{L('Maintenance', '维护')}</span>
      </div>
      <div className="muted" style={{ position: 'absolute', right: 8, top: 6, fontSize: 11 }}>{L('Drag to rotate · scroll to zoom', '拖动旋转 · 滚轮缩放')}</div>
    </div>
  );
}
