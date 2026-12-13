import React, { useEffect, useRef, useState } from 'react';
import { useApp } from '../../lib/app';
import { IrrigationScene } from './IrrScene';
import type { IrrMapData } from './layout';

export type Map3DProps = { data: IrrMapData; ghId: number; plans: any[]; selected: string | null; onZone: (code: string) => void; height: number; statusLabel: (s: string) => string; onFail: () => void };

/** React host for the three.js irrigation scene (client only). */
export default function IrrMap3D(p: Map3DProps) {
  const { L, theme } = useApp();
  const dark = theme !== 'light';
  const host = useRef<HTMLDivElement>(null);
  const sc = useRef<IrrigationScene | null>(null);
  const [ready, setReady] = useState(false);
  const cb = useRef(p); cb.current = p;

  useEffect(() => {
    if (!host.current) return;
    let s: IrrigationScene;
    try { s = new IrrigationScene(host.current); } catch (e) { cb.current.onFail(); return; }
    sc.current = s; s.onSelect = (z) => cb.current.onZone(z);
    if (process.env.NODE_ENV !== 'production') (window as any).__ghnIrr = s; // test hook (development builds only)
    const ro = new (window as any).ResizeObserver((e: any) => s.resize(Math.floor(e[0].contentRect.width), Math.floor(e[0].contentRect.height)));
    ro.observe(host.current); s.resize(host.current.clientWidth, host.current.clientHeight || p.height);
    const lost = (ev: Event) => { ev.preventDefault(); cb.current.onFail(); };
    s.renderer.domElement.addEventListener('webglcontextlost', lost);
    setReady(true);
    return () => { ro.disconnect(); s.renderer.domElement.removeEventListener('webglcontextlost', lost); s.dispose(); sc.current = null; };
  }, []);

  useEffect(() => { if (ready && sc.current) sc.current.build(p.data, p.ghId, p.plans, p.selected, dark, L, p.statusLabel); }, [ready, p.data, p.ghId, p.plans, p.selected, dark, L]);

  return <div style={{ position: 'relative' }}>
    <div ref={host} className="irr-3d" style={{ height: p.height }} />
    <div className="twin-bar"><span className="seg"><button onClick={() => sc.current && sc.current.view('iso')}>{L('3D', '三维')}</button><button onClick={() => sc.current && sc.current.view('top')}>{L('Top', '俯视')}</button></span></div>
  </div>;
}
