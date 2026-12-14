/**
 * Irrigation map geometry shared by the 2D plan (Leaflet) and the 3D view (three.js).
 * Greenhouse metres: x along the length, y across the width (as stored on devices).
 * Zones are strips along the length proportional to their area, like the digital twin.
 * The pipe network is schematic: pump -> header along the valve line -> drip laterals in each valved zone.
 */
export type MapReading = { metric: string; value: number; unit: string; source: string; quality?: string };
export type MapDevice = { id: number; code: string; name: string; device_type: string; subtype: string; status: string; state: string | null; pos_x: number | null; pos_y: number | null; pos_z: number | null; zone_code: string | null; readings: MapReading[] };
export type MapZone = { id: number; code: string; name: string; zone_type: string; area_m2: number; runs: number; water_l: number; nutrient_l: number; status: string };
export type MapGh = { id: number; code: string; name: string; name_zh?: string; length_m: number; width_m: number; height_m: number; site_x_m: number | null; site_y_m: number | null; site_rotation_deg: number; irrigation_mode: string; running: number; water_l: number };
export type IrrMapData = { site: MapGh[]; zones: MapZone[]; devices: MapDevice[] };
export type Pt = [number, number];
export type Pipe = { kind: 'supply' | 'header' | 'lateral'; zone: string | null; pts: Pt[]; active: boolean };
export type ZoneRect = { zone: MapZone; x0: number; x1: number; y0: number; y1: number; status: string };

export const ZONE_STATUS = ['running', 'completed', 'scheduled', 'aborted', 'idle'];
/** Fixed status colours, readable on both themes. */
export const STATUS_COLOR: Record<string, string> = { running: '#2f8cf0', completed: '#16a34a', scheduled: '#8b7cf6', aborted: '#dc3c3d', idle: '#7d8aa0' };

export function isOn(state: string | null | undefined) { const s = String(state || '').toLowerCase(); return s === 'on' || s === 'open' || s === 'running' || (parseFloat(s) > 0); }
export function reading(d: MapDevice, metric?: string) { return (d.readings || []).filter((r) => (!metric || r.metric === metric) && (!r.quality || r.quality === 'good'))[0] || null; }

/** Zone status for today: the run status, or "scheduled" when an enabled plan has not run yet. */
export function zoneStatus(z: MapZone, plans: any[]) {
  if (z.status !== 'idle') return z.status;
  return plans.some((p) => p.zone_code === z.code && p.enabled && (!p.run_status || p.run_status === 'scheduled')) ? 'scheduled' : 'idle';
}

export function zoneRects(zones: MapZone[], plans: any[], L: number, W: number): ZoneRect[] {
  const prod = zones.filter((z) => Number(z.area_m2) > 0);
  const total = prod.reduce((a, z) => a + Number(z.area_m2), 0) || 1;
  let x0 = 0;
  return prod.map((z) => { const len = (Number(z.area_m2) / total) * L; const r = { zone: z, x0: x0, x1: x0 + len, y0: 0, y1: W, status: zoneStatus(z, plans) }; x0 += len; return r; });
}

/** Box around the irrigation station devices (pump, tanks, flow, pressure), or null when they have no position. */
export function stationBox(devices: MapDevice[]) {
  const st = devices.filter((d) => d.zone_code === 'IRR' && d.pos_x !== null && d.pos_y !== null);
  if (!st.length) return null;
  const xs = st.map((d) => Number(d.pos_x)), ys = st.map((d) => Number(d.pos_y));
  return { x0: Math.min.apply(null, xs) - 1.5, x1: Math.max.apply(null, xs) + 1.5, y0: Math.min.apply(null, ys) - 1.5, y1: Math.max.apply(null, ys) + 1.5 };
}

export function pipeNetwork(rects: ZoneRect[], devices: MapDevice[], W: number): Pipe[] {
  const pump = devices.filter((d) => d.subtype === 'irrigation_pump' && d.pos_x !== null)[0];
  const valves = devices.filter((d) => d.subtype === 'valve' && d.pos_x !== null && d.zone_code);
  if (!pump || !valves.length) return [];
  const pumpOn = isOn(pump.state);
  const px = Number(pump.pos_x), py = Number(pump.pos_y);
  const hy = Math.min.apply(null, valves.map((v) => Number(v.pos_y)));
  const vx = valves.map((v) => Number(v.pos_x));
  const pipes: Pipe[] = [{ kind: 'supply', zone: null, pts: [[px, py], [px, hy]], active: pumpOn }];
  const xMin = Math.min(px, Math.min.apply(null, vx)), xMax = Math.max(px, Math.max.apply(null, vx));
  pipes.push({ kind: 'header', zone: null, pts: [[xMin, hy], [xMax, hy]], active: pumpOn && valves.some((v) => isOn(v.state)) });
  rects.forEach((r) => {
    const v = valves.filter((x) => x.zone_code === r.zone.code)[0];
    if (!v) return;
    const active = pumpOn && isOn(v.state);
    const n = Math.max(2, Math.round((r.x1 - r.x0) / 5));
    const step = (r.x1 - r.x0) / n;
    const y0 = hy + 1, y1 = W - 1.5;
    // Sub-main along the valve line, then drip laterals across the width
    pipes.push({ kind: 'lateral', zone: r.zone.code, pts: [[r.x0 + step / 2, y0], [r.x1 - step / 2, y0]], active: active });
    for (let i = 0; i < n; i++) { const x = r.x0 + step * (i + 0.5); pipes.push({ kind: 'lateral', zone: r.zone.code, pts: [[x, y0], [x, y1]], active: active }); }
    pipes.push({ kind: 'lateral', zone: r.zone.code, pts: [[Number(v.pos_x), hy], [Number(v.pos_x), y0]], active: active });
  });
  return pipes;
}

/** Site placement: stored site coordinates, or a two-column grid when a greenhouse has none. */
export function sitePlacement(site: MapGh[]) {
  const gap = 15;
  const maxL = Math.max.apply(null, site.map((g) => Number(g.length_m)).concat([1])), maxW = Math.max.apply(null, site.map((g) => Number(g.width_m)).concat([1]));
  return site.map((g, i) => {
    const has = g.site_x_m !== null && g.site_y_m !== null && g.site_x_m !== undefined;
    return { gh: g, ox: has ? Number(g.site_x_m) : (i % 2) * (maxL + gap), oy: has ? Number(g.site_y_m) : Math.floor(i / 2) * (maxW + gap), rot: Number(g.site_rotation_deg || 0) };
  });
}

/** Greenhouse-local point to site metres. */
export function toSite(p: { ox: number; oy: number; rot: number }, x: number, y: number): Pt {
  const a = (p.rot * Math.PI) / 180; const c = Math.cos(a), s = Math.sin(a);
  return [p.ox + x * c - y * s, p.oy + x * s + y * c];
}
