/** Site map colours and types, kept free of Leaflet so pages can import them during server rendering. */
export type SiteLayer = 'status' | 'temperature' | 'pest' | 'irrigation';
export type SiteGh = { id: number; code: string; name: string; name_zh: string | null; status: string; length_m: number; width_m: number; site_x_m: number | null; site_y_m: number | null; site_rotation_deg: number;
  alarms: number; critical: number; irrigating: number; devices_down: number; env: Record<string, { value: number; unit: string; source: string }>;
  batches: { id: number; batch_no: string; crop_name: string; crop_name_zh: string; zone_code: string | null }[]; top_risk: { code: string; en: string; zh: string; risk: number; level: string } | null };

const RISK = ['#16a34a', '#e0a100', '#f26b1d', '#dc3c3d'];
export function riskColor(r: number) { return r >= 65 ? RISK[3] : r >= 40 ? RISK[2] : r >= 20 ? RISK[1] : RISK[0]; }
export function tempColor(t: number | null) {
  if (t === null || t === undefined) return '#7d8aa0';
  const stops: [number, string][] = [[10, '#2f6fd6'], [16, '#2fa7d6'], [20, '#16a34a'], [26, '#e0a100'], [32, '#dc3c3d']];
  for (let i = 0; i < stops.length - 1; i++) if (t < stops[i + 1][0]) return t < stops[i][0] ? stops[i][1] : stops[i + 1][0] - t > t - stops[i][0] ? stops[i][1] : stops[i + 1][1];
  return stops[stops.length - 1][1];
}
export function layerColor(g: SiteGh, layer: SiteLayer) {
  if (layer === 'temperature') return tempColor(g.env.temperature ? g.env.temperature.value : null);
  if (layer === 'pest') return g.top_risk ? riskColor(g.top_risk.risk) : '#7d8aa0';
  if (layer === 'irrigation') return g.irrigating ? '#2f8cf0' : '#7d8aa0';
  return g.critical ? '#dc3c3d' : g.alarms || g.devices_down ? '#f26b1d' : '#16a34a';
}
