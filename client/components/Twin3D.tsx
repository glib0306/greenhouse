import React, { useEffect, useState } from 'react';
import dynamic from 'next/dynamic';
import TwinCanvas from './TwinCanvas';

/**
 * Digital twin of one greenhouse. Uses the three.js scene (TwinGL) when WebGL is available and falls back
 * to the dependency-free canvas renderer otherwise (old GPUs, remote desktops, some kiosk browsers).
 * three.js cannot run during server rendering, so TwinGL is loaded on the client only.
 */
export type TwinReading = { metric: string; value: number; unit: string; source: string; quality?: string };
export type TwinDevice = { id: number; code: string; name: string; device_type: string; subtype: string; status: string; state: string | null; pos_x: number | null; pos_y: number | null; pos_z: number | null; zone_code?: string; readings?: TwinReading[] };
export type TwinZone = { code: string; name: string; zone_type: string; area_m2: number };
export type TwinProps = { length: number; width: number; height: number; devices: TwinDevice[]; zones: TwinZone[]; height_px?: number; onSelect?: (d: TwinDevice) => void; highlight?: number | null; compact?: boolean };

const TwinGL = dynamic(() => import('./TwinGL'), { ssr: false, loading: () => null });

function hasWebGL() {
  try { const c = document.createElement('canvas'); return !!(c.getContext('webgl2') || c.getContext('webgl')); } catch (e) { return false; }
}

export default function Twin3D(p: TwinProps) {
  const [mode, setMode] = useState<'pending' | 'gl' | 'canvas'>('pending');
  useEffect(() => { setMode(hasWebGL() ? 'gl' : 'canvas'); }, []);
  if (mode === 'pending') return <div className="chart" style={{ height: p.height_px || 360 }} />;
  if (mode === 'canvas') return <TwinCanvas {...p} />;
  return <TwinGL {...p} onFail={() => setMode('canvas')} />;
}
