/** Site map data types and the colour of each live layer. Missing data is always grey "no data", never a guess. */
import { tempColor } from '../ai/colors';

export type EnvV = { value: number; unit: string; source: string; at?: string };
export type SiteZone = { id: number; code: string; name: string; zone_type: string; area_m2: number };
export type SiteBatch = { id: number; batch_no: string; status: string; zone_id: number | null; zone_code: string | null; crop_name: string; crop_name_zh: string | null; variety: string | null; start_date: string | null; harvest_date: string | null; area_m2: number | null };
export type SiteHouse = {
  id: number; site_id: number; code: string; name: string; name_zh: string | null; status: string; control_mode: string; irrigation_mode: string; structure_type: string;
  length_m: number; width_m: number; height_m: number; area_m2: number; site_x_m: number | null; site_y_m: number | null; site_rotation_deg: number; profile_name: string | null;
  alarms: number; critical: number; major: number; devices_down: number; devices: number; placed: boolean; default_layout: boolean;
  env: Record<string, EnvV>; zones: SiteZone[]; batches: SiteBatch[];
};
export type SiteData = { at: string | null; sites: { id: number; code: string; name: string; name_zh: string | null; location: string | null }[]; greenhouses: SiteHouse[]; overlaps: any[]; can_edit: boolean };
export type Layer = 'temperature' | 'humidity' | 'co2' | 'alarms' | 'crops' | 'mode';

export const NO_DATA = '#7d8aa0';
export const LAYERS: { key: Layer; en: string; zh: string }[] = [
  { key: 'temperature', en: 'Temperature', zh: '温度' }, { key: 'humidity', en: 'Humidity', zh: '湿度' }, { key: 'co2', en: 'CO₂', zh: 'CO₂' },
  { key: 'alarms', en: 'Alarms', zh: '报警' }, { key: 'crops', en: 'Crops & batches', zh: '作物与批次' }, { key: 'mode', en: 'Control mode', zh: '控制模式' }
];

function steps(v: number | null | undefined, stops: [number, string][]) {
  if (v === null || v === undefined || !isFinite(v)) return NO_DATA;
  for (let i = 0; i < stops.length; i++) if (v < stops[i][0]) return stops[i][1];
  return stops[stops.length - 1][1];
}
export const HUM_STOPS: [number, string][] = [[50, '#f26b1d'], [60, '#e0a100'], [85, '#16a34a'], [92, '#2fa7d6'], [Infinity, '#2f6fd6']];
export const CO2_STOPS: [number, string][] = [[350, '#2f6fd6'], [400, '#2fa7d6'], [1000, '#16a34a'], [1500, '#e0a100'], [Infinity, '#dc3c3d']];
export const MODE_COLOR: Record<string, string> = { auto: '#16a34a', manual: '#f26b1d', maintenance: '#8b7cf6', schedule: '#2f8cf0' };
export const MODE_LABEL: Record<string, [string, string]> = { auto: ['Automatic', '自动'], manual: ['Manual', '手动'], maintenance: ['Maintenance', '维护'], schedule: ['Schedule', '定时'] };
const CROP_PALETTE = ['#16a34a', '#2f8cf0', '#e0a100', '#8b7cf6', '#d9468f', '#0ea5a4', '#f26b1d', '#6b8e23', '#b45309', '#4f46e5'];

export function cropColor(name: string) { let h = 0; for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) >>> 0; return CROP_PALETTE[h % CROP_PALETTE.length]; }
export function alarmColor(g: SiteHouse) { return g.status === 'offline' ? NO_DATA : g.critical ? '#dc3c3d' : g.major ? '#f26b1d' : g.alarms ? '#e0a100' : g.devices_down ? '#e0a100' : '#16a34a'; }

/** Fill colour of a whole greenhouse for a layer (crops are coloured per zone, see zoneCrop). */
export function houseColor(g: SiteHouse, layer: Layer) {
  const v = (m: string) => (g.env[m] ? g.env[m].value : null);
  if (layer === 'temperature') return tempColor(v('temperature'));
  if (layer === 'humidity') return steps(v('humidity'), HUM_STOPS);
  if (layer === 'co2') return steps(v('co2'), CO2_STOPS);
  if (layer === 'alarms') return alarmColor(g);
  if (layer === 'mode') return MODE_COLOR[g.control_mode] || NO_DATA;
  return NO_DATA;
}
/** Crops in a zone: batches placed in it plus batches of the house without a zone. */
export function zoneCrops(g: SiteHouse, z: SiteZone | null) {
  return g.batches.filter((b) => (z ? b.zone_id === z.id : true) || b.zone_id === null);
}
/** Production strips along the length proportional to zone area (as the twin and irrigation map draw them). */
export function zoneStrips(g: SiteHouse) {
  const prod = g.zones.filter((z) => Number(z.area_m2) > 0);
  const total = prod.reduce((a, z) => a + Number(z.area_m2), 0) || 1;
  let x0 = 0;
  return prod.map((z) => { const len = (Number(z.area_m2) / total) * g.length_m; const r = { zone: z, x0, x1: x0 + len }; x0 += len; return r; });
}
