import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useApp } from '../../lib/app';
import { num } from '../../lib/format';
import { Pose, Pt, cornersOf, centerOf, rotateAbout, round2, niceLength, overlaps } from './geometry';
import { SiteHouse, Layer, houseColor, zoneStrips, zoneCrops, cropColor, NO_DATA, MODE_LABEL } from './layers';

/**
 * 2D site plan in plain SVG. World units are metres (x east, y south, plan north up); the viewBox follows a
 * centre + metres-per-pixel view, so the plan is always to scale. Wheel zooms, dragging the background pans.
 * Edit mode: drag a greenhouse to move it, drag its round handle to rotate it about its centre (5° steps, Shift = 1°),
 * arrow keys nudge the selected one (1 m, Shift 10 m), [ and ] rotate by 15°.
 */
type View = { cx: number; cy: number; mpp: number };
type Drag = { kind: 'pan'; sx: number; sy: number; v: View; moved: boolean } | { kind: 'move'; id: number; sx: number; sy: number; p: Pose; moved: boolean } | { kind: 'rot'; id: number; c: Pt; moved: boolean };

export function layerValue(g: SiteHouse, layer: Layer, L: (a: string, b: string) => string, lang: string, units: 'metric' | 'imperial'): string {
  const e = (m: string, d: number, u: string) => {
    const x = g.env[m]; if (!x) return L('no data', '无数据');
    if (m === 'temperature' && units === 'imperial') return num(x.value * 9 / 5 + 32, 1) + ' °F';
    return num(x.value, d) + ' ' + (x.unit || u);
  };
  if (layer === 'temperature') return e('temperature', 1, '°C');
  if (layer === 'humidity') return e('humidity', 0, '%');
  if (layer === 'co2') return e('co2', 0, 'ppm');
  if (layer === 'alarms') return g.status === 'offline' ? L('offline', '离线') : g.alarms ? g.alarms + ' ' + L('alarms', '报警') + (g.critical ? ' (' + g.critical + ' ' + L('critical', '严重') + ')' : '') : g.devices_down ? g.devices_down + ' ' + L('devices down', '设备离线') : L('normal', '正常');
  if (layer === 'mode') { const m = MODE_LABEL[g.control_mode]; return m ? (lang === 'zh' ? m[1] : m[0]) : g.control_mode; }
  const n = g.batches.length; return n ? n + ' ' + L('batches', '批次') : L('empty', '空置');
}

export default function SitePlan(p: {
  houses: SiteHouse[]; poses: Record<number, Pose>; layer: Layer; edit: boolean; selected: number | null; height: number;
  onSelect: (id: number | null) => void; onOpen: (id: number) => void; onPose: (id: number, pose: Pose) => void; fitKey: number;
}) {
  const { L, lang, theme, units } = useApp();
  const dark = theme !== 'light';
  const host = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 800, h: p.height });
  const [view, setView] = useState<View | null>(null);
  const [hover, setHover] = useState<{ id: number; x: number; y: number } | null>(null);
  const drag = useRef<Drag | null>(null);
  const cb = useRef(p); cb.current = p;

  useEffect(() => {
    if (!host.current) return;
    const el = host.current;
    const f = () => setSize({ w: Math.max(200, el.clientWidth), h: Math.max(200, el.clientHeight) });
    f();
    const RO = (window as any).ResizeObserver; if (!RO) return;
    const ro = new RO(f); ro.observe(el); return () => ro.disconnect();
  }, []);

  const placed = p.houses.filter((g) => p.poses[g.id]);
  const geo = useMemo(() => placed.map((g) => ({ g, pose: p.poses[g.id], pts: cornersOf(p.poses[g.id], g.length_m, g.width_m) })), [placed, p.poses]);
  const bad = useMemo(() => {
    const s = new Set<number>();
    for (let i = 0; i < geo.length; i++) for (let j = i + 1; j < geo.length; j++) if (overlaps(geo[i].pts, geo[j].pts)) { s.add(geo[i].g.id); s.add(geo[j].g.id); }
    return s;
  }, [geo]);
  const bounds = useMemo(() => {
    const pts: Pt[] = []; geo.forEach((x) => Array.prototype.push.apply(pts, x.pts));
    if (!pts.length) return { x0: -50, y0: -50, x1: 150, y1: 100 };
    return { x0: Math.min.apply(null, pts.map((q) => q[0])), y0: Math.min.apply(null, pts.map((q) => q[1])), x1: Math.max.apply(null, pts.map((q) => q[0])), y1: Math.max.apply(null, pts.map((q) => q[1])) };
  }, [geo]);

  const fit = useCallback(() => {
    const pad = 25; const w = bounds.x1 - bounds.x0 + pad * 2, h = bounds.y1 - bounds.y0 + pad * 2;
    setView({ cx: (bounds.x0 + bounds.x1) / 2, cy: (bounds.y0 + bounds.y1) / 2, mpp: Math.max(w / size.w, h / size.h, 0.02) });
  }, [bounds, size.w, size.h]);
  useEffect(() => { if (!view && geo.length) fit(); }, [geo.length]);
  useEffect(() => { if (view) fit(); }, [p.fitKey, size.w, size.h]);

  const v = view || { cx: 50, cy: 25, mpp: 0.3 };
  const vb = { x: v.cx - (size.w * v.mpp) / 2, y: v.cy - (size.h * v.mpp) / 2, w: size.w * v.mpp, h: size.h * v.mpp };
  const world = (clientX: number, clientY: number): Pt => {
    const r = host.current!.getBoundingClientRect();
    return [v.cx + (clientX - r.left - size.w / 2) * v.mpp, v.cy + (clientY - r.top - size.h / 2) * v.mpp];
  };

  // wheel zoom about the cursor (non-passive listener so the page does not scroll)
  useEffect(() => {
    const el = host.current; if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      setView((cur) => {
        const c = cur || v; const r = el.getBoundingClientRect();
        const px = e.clientX - r.left - el.clientWidth / 2, py = e.clientY - r.top - el.clientHeight / 2;
        const wx = c.cx + px * c.mpp, wy = c.cy + py * c.mpp;
        const mpp = Math.min(20, Math.max(0.02, c.mpp * Math.pow(1.0015, e.deltaY)));
        return { cx: wx - px * mpp, cy: wy - py * mpp, mpp };
      });
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  });

  const onDown = (e: React.PointerEvent, kind: 'bg' | 'house' | 'rot', id?: number) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    try { if (host.current) host.current.setPointerCapture(e.pointerId); } catch (err) { /* capture is optional */ }
    if (kind === 'bg') drag.current = { kind: 'pan', sx: e.clientX, sy: e.clientY, v, moved: false };
    else if (kind === 'house' && id !== undefined) {
      if (p.edit) p.onSelect(id);
      drag.current = { kind: 'move', id, sx: e.clientX, sy: e.clientY, p: p.poses[id], moved: false };
    } else if (kind === 'rot' && id !== undefined) {
      const g = p.houses.filter((x) => x.id === id)[0];
      drag.current = { kind: 'rot', id, c: centerOf(p.poses[id], g.length_m, g.width_m), moved: false };
    }
  };
  const onMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    if (d.kind === 'pan') {
      const dx = e.clientX - d.sx, dy = e.clientY - d.sy; if (Math.abs(dx) + Math.abs(dy) > 3) d.moved = true;
      setView({ cx: d.v.cx - dx * d.v.mpp, cy: d.v.cy - dy * d.v.mpp, mpp: d.v.mpp });
    } else if (d.kind === 'move') {
      const dx = (e.clientX - d.sx) * v.mpp, dy = (e.clientY - d.sy) * v.mpp;
      if (Math.abs(e.clientX - d.sx) + Math.abs(e.clientY - d.sy) > 3) d.moved = true;
      if (!p.edit || !d.moved) return;
      const snap = e.altKey ? 0.01 : 0.5;
      p.onPose(d.id, { x: round2(Math.round((d.p.x + dx) / snap) * snap), y: round2(Math.round((d.p.y + dy) / snap) * snap), rot: d.p.rot });
    } else if (d.kind === 'rot') {
      d.moved = true;
      const g = p.houses.filter((x) => x.id === d.id)[0];
      const w = world(e.clientX, e.clientY);
      const step = e.shiftKey ? 1 : 5;
      const ang = Math.round((Math.atan2(w[1] - d.c[1], w[0] - d.c[0]) * 180) / Math.PI / step) * step;
      p.onPose(d.id, rotateAbout(d.c, ang, g.length_m, g.width_m));
    }
  };
  const onUp = () => {
    const d = drag.current; drag.current = null;
    if (!d || d.moved) return;
    if (d.kind === 'move') { if (!p.edit) cb.current.onOpen(d.id); }
    else if (d.kind === 'pan' && p.edit) p.onSelect(null);
  };
  const onKey = (e: React.KeyboardEvent) => {
    if (!p.edit || p.selected === null || !p.poses[p.selected]) return;
    const g = p.houses.filter((x) => x.id === p.selected)[0]; if (!g) return;
    const pose = p.poses[p.selected]; const s = e.shiftKey ? 10 : 1;
    const mv: Record<string, Pt> = { ArrowLeft: [-s, 0], ArrowRight: [s, 0], ArrowUp: [0, -s], ArrowDown: [0, s] };
    if (mv[e.key]) { e.preventDefault(); p.onPose(g.id, { x: round2(pose.x + mv[e.key][0]), y: round2(pose.y + mv[e.key][1]), rot: pose.rot }); }
    else if (e.key === '[' || e.key === ']') { e.preventDefault(); p.onPose(g.id, rotateAbout(centerOf(pose, g.length_m, g.width_m), pose.rot + (e.key === ']' ? 15 : -15), g.length_m, g.width_m)); }
  };

  // grid
  const gs = niceLength(70 * v.mpp); const lines: React.ReactNode[] = [];
  const ink = dark ? '#c9d6ea' : '#33415c';
  for (let x = Math.floor(vb.x / gs) * gs, i = 0; x <= vb.x + vb.w && i < 400; x += gs, i++) lines.push(<line key={'x' + i} x1={x} y1={vb.y} x2={x} y2={vb.y + vb.h} stroke={ink} strokeOpacity={Math.round(x / gs) % 5 === 0 ? 0.16 : 0.07} vectorEffect="non-scaling-stroke" />);
  for (let y = Math.floor(vb.y / gs) * gs, i = 0; y <= vb.y + vb.h && i < 400; y += gs, i++) lines.push(<line key={'y' + i} x1={vb.x} y1={y} x2={vb.x + vb.w} y2={y} stroke={ink} strokeOpacity={Math.round(y / gs) % 5 === 0 ? 0.16 : 0.07} vectorEffect="non-scaling-stroke" />);
  const bar = niceLength(size.w * v.mpp / 5); const barPx = bar / v.mpp;
  const fs = 12 * v.mpp; // 12 px text in world units

  const hg = hover ? p.houses.filter((x) => x.id === hover.id)[0] : null;
  return (
    <div ref={host} tabIndex={0} onKeyDown={onKey} onPointerMove={onMove} onPointerUp={onUp} onPointerLeave={() => { setHover(null); }}
      style={{ position: 'relative', height: p.height, borderRadius: 10, overflow: 'hidden', background: dark ? '#0f1d31' : '#eef3ea', outline: 'none', touchAction: 'none', cursor: drag.current && drag.current.kind === 'pan' ? 'grabbing' : 'default', userSelect: 'none' }}
      aria-label={L('Site plan', '场区平面图')} role="img">
      <svg width={size.w} height={size.h} viewBox={vb.x + ' ' + vb.y + ' ' + vb.w + ' ' + vb.h} style={{ display: 'block' }} onPointerDown={(e) => onDown(e, 'bg')}>
        {lines}
        {geo.length > 0 && <rect x={bounds.x0 - 15} y={bounds.y0 - 15} width={bounds.x1 - bounds.x0 + 30} height={bounds.y1 - bounds.y0 + 30} fill="none" stroke={ink} strokeOpacity={0.35} strokeDasharray="6 6" vectorEffect="non-scaling-stroke" />}
        {geo.map(({ g, pose }) => {
          const c = houseColor(g, p.layer); const sel = p.selected === g.id; const over = bad.has(g.id);
          const strips = zoneStrips(g);
          const spans: React.ReactNode[] = []; for (let k = 8; k < g.length_m; k += 8) spans.push(<line key={k} x1={k} y1={0} x2={k} y2={g.width_m} stroke={ink} strokeOpacity={0.12} vectorEffect="non-scaling-stroke" />);
          return (
            <g key={g.id} transform={'translate(' + pose.x + ' ' + pose.y + ') rotate(' + pose.rot + ')'}
              onPointerDown={(e) => onDown(e, 'house', g.id)} onPointerMove={(e) => { const r = host.current!.getBoundingClientRect(); setHover({ id: g.id, x: e.clientX - r.left, y: e.clientY - r.top }); }} onPointerLeave={() => setHover(null)}
              style={{ cursor: p.edit ? 'move' : 'pointer' }}>
              <rect x={0} y={0} width={g.length_m} height={g.width_m} fill={p.layer === 'crops' ? (dark ? '#1b2a40' : '#f7f9f4') : c} fillOpacity={p.layer === 'crops' ? 1 : 0.42} />
              {strips.map((s) => {
                const crops = zoneCrops(g, s.zone);
                const zc = p.layer === 'crops' ? (crops.length ? cropColor(crops[0].crop_name) : NO_DATA) : 'none';
                return <g key={s.zone.id}>
                  {p.layer === 'crops' && <rect x={s.x0} y={0} width={s.x1 - s.x0} height={g.width_m} fill={zc} fillOpacity={crops.length ? 0.55 : 0.12} />}
                  {s.x0 > 0 && <line x1={s.x0} y1={0} x2={s.x0} y2={g.width_m} stroke={ink} strokeOpacity={0.55} strokeDasharray="4 3" vectorEffect="non-scaling-stroke" />}
                </g>;
              })}
              {spans}
              <rect x={0} y={0} width={g.length_m} height={g.width_m} fill="none" stroke={over ? '#dc3c3d' : sel ? (dark ? '#ffffff' : '#0b1d36') : (p.layer === 'crops' ? ink : c)} strokeWidth={sel || over ? 3 : 1.6} strokeDasharray={over ? '6 4' : g.default_layout && p.edit ? '2 3' : undefined} vectorEffect="non-scaling-stroke" />
              {/* zone codes along the strip centres (local frame, readable when the house is not upside-down) */}
              {g.width_m / v.mpp > 70 && strips.map((s) => (s.x1 - s.x0) / v.mpp > 26 && <text key={'t' + s.zone.id} x={(s.x0 + s.x1) / 2} y={g.width_m - fs * 0.6} fontSize={fs * 0.85} textAnchor="middle" fill={ink} fillOpacity={0.75} style={{ pointerEvents: 'none' }}>{s.zone.code}</text>)}
              {p.edit && sel && <>
                <line x1={g.length_m} y1={g.width_m / 2} x2={g.length_m + 18 * v.mpp} y2={g.width_m / 2} stroke={dark ? '#fff' : '#0b1d36'} vectorEffect="non-scaling-stroke" />
                <circle cx={g.length_m + 18 * v.mpp} cy={g.width_m / 2} r={7 * v.mpp} fill="var(--primary)" stroke="#fff" strokeWidth={1.5} vectorEffect="non-scaling-stroke" style={{ cursor: 'grab' }} onPointerDown={(e) => onDown(e, 'rot', g.id)}><title>{L('Drag to rotate', '拖动旋转')}</title></circle>
              </>}
            </g>
          );
        })}
        {/* labels in site frame (never rotated, so always readable) */}
        {geo.map(({ g, pose }) => {
          const ctr = centerOf(pose, g.length_m, g.width_m); const small = Math.min(g.length_m, g.width_m) / v.mpp < 46;
          return <g key={'l' + g.id} style={{ pointerEvents: 'none' }}>
            <text x={ctr[0]} y={ctr[1] - (small ? 0 : fs * 0.2)} fontSize={fs * 1.1} fontWeight={700} textAnchor="middle" fill={dark ? '#fff' : '#0b1d36'} stroke={dark ? '#0f1d31' : '#fff'} strokeWidth={fs * 0.25} paintOrder="stroke">{g.code}</text>
            {!small && <text x={ctr[0]} y={ctr[1] + fs * 1.05} fontSize={fs * 0.95} textAnchor="middle" fill={dark ? '#e6edf7' : '#1f2d44'} stroke={dark ? '#0f1d31' : '#fff'} strokeWidth={fs * 0.22} paintOrder="stroke">{layerValue(g, p.layer, L, lang, units)}{g.env.temperature && g.env.temperature.source === 'simulated' && ['temperature', 'humidity', 'co2'].indexOf(p.layer) >= 0 ? ' · SIM' : ''}</text>}
          </g>;
        })}
      </svg>
      {/* screen-space overlay: north arrow + scale bar */}
      <svg width={size.w} height={size.h} style={{ position: 'absolute', left: 0, top: 0, pointerEvents: 'none' }}>
        <g transform={'translate(' + (size.w - 34) + ' 40)'}>
          <title>{L('Plan north (site y axis points south)', '图北（场区 y 轴指向南）')}</title>
          <circle r={18} fill={dark ? 'rgba(15,29,49,.8)' : 'rgba(255,255,255,.85)'} stroke={ink} strokeOpacity={0.4} />
          <path d="M0,-14 L6,6 L0,2 L-6,6 Z" fill={ink} />
          <text y={-20} textAnchor="middle" fontSize={11} fontWeight={700} fill={ink}>N</text>
        </g>
        <g transform={'translate(16 ' + (size.h - 22) + ')'}>
          <rect x={-6} y={-16} width={barPx + 52} height={28} rx={6} fill={dark ? 'rgba(15,29,49,.8)' : 'rgba(255,255,255,.85)'} />
          <rect x={0} y={0} width={barPx / 2} height={5} fill={ink} /><rect x={barPx / 2} y={0} width={barPx / 2} height={5} fill="none" stroke={ink} />
          <text x={0} y={-4} fontSize={10.5} fill={ink}>0</text>
          <text x={barPx} y={-4} fontSize={10.5} fill={ink} textAnchor="middle">{bar >= 1000 ? bar / 1000 + ' km' : bar + ' m'}</text>
          <text x={barPx + 8} y={6} fontSize={10.5} fill={ink} fillOpacity={0.7}>{L('grid', '网格') + ' ' + gs + ' m'}</text>
        </g>
      </svg>
      {hg && !drag.current && <div style={{ position: 'absolute', left: Math.min(hover!.x + 14, size.w - 270), top: Math.min(hover!.y + 14, size.h - 170), width: 256, pointerEvents: 'none', background: 'var(--panel)', border: '1px solid var(--border)', borderRadius: 8, padding: '8px 10px', fontSize: 12.5, boxShadow: 'var(--shadow-pop)', zIndex: 3 }}>
        <div style={{ fontWeight: 700 }}>{hg.code} · {lang === 'zh' && hg.name_zh ? hg.name_zh : hg.name}</div>
        <div className="dim">{num(hg.length_m)} × {num(hg.width_m)} m · {(MODE_LABEL[hg.control_mode] ? (lang === 'zh' ? MODE_LABEL[hg.control_mode][1] : MODE_LABEL[hg.control_mode][0]) : hg.control_mode)}</div>
        <div style={{ marginTop: 4 }}>{L('Temp.', '温度')} {layerValue(hg, 'temperature', L, lang, units)} · {L('RH', '湿度')} {layerValue(hg, 'humidity', L, lang, units)} · CO₂ {layerValue(hg, 'co2', L, lang, units)}{hg.env.temperature && hg.env.temperature.source === 'simulated' ? <span className="src sim" style={{ marginLeft: 4 }}>SIM</span> : null}</div>
        <div>{L('Alarms', '报警')}: {layerValue(hg, 'alarms', L, lang, units)}</div>
        <div>{L('Growing', '在培')}: {hg.batches.length ? hg.batches.map((b) => (lang === 'zh' && b.crop_name_zh ? b.crop_name_zh : b.crop_name) + (b.zone_code ? ' (' + b.zone_code + ')' : '')).join(', ') : L('none', '无')}</div>
        {pPose(p.poses[hg.id])}
        <div className="dim" style={{ marginTop: 3 }}>{p.edit ? L('Drag to move · handle rotates', '拖动移动 · 拖动手柄旋转') : L('Click to open the greenhouse & 3D twin', '点击打开温室与三维孪生')}</div>
      </div>}
    </div>
  );
}
function pPose(pose: Pose | undefined) { return pose ? <div className="dim">x {num(pose.x, 1)} m · y {num(pose.y, 1)} m · {num(pose.rot, 1)}°</div> : null; }
