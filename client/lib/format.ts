/** Formatting & unit conversion. Values are stored metric; imperial is display-only. */
export function num(v: any, digits = 0): string {
  if (v === null || v === undefined || v === '' || !isFinite(Number(v))) return '—';
  return Number(v).toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
}
export function pct(v: any, digits = 1) { return v === null || v === undefined ? '—' : num(v, digits) + '%'; }

const CONV: Record<string, { unit: string; f: (x: number) => number }> = {
  '°C': { unit: '°F', f: (x) => x * 9 / 5 + 32 },
  'm²': { unit: 'ft²', f: (x) => x * 10.7639 },
  L: { unit: 'gal', f: (x) => x * 0.264172 },
  'L/min': { unit: 'gpm', f: (x) => x * 0.264172 },
  kg: { unit: 'lb', f: (x) => x * 2.20462 },
  bar: { unit: 'psi', f: (x) => x * 14.5038 },
  'm/s': { unit: 'ft/s', f: (x) => x * 3.28084 },
  kPa: { unit: 'psi', f: (x) => x * 0.145038 },
  'kg/m²': { unit: 'lb/ft²', f: (x) => x * 0.204816 }
};
/** Convert a metric value for display. Returns [value, unit]. */
export function unitize(v: number | null | undefined, unit: string, system: 'metric' | 'imperial'): [number | null, string] {
  if (v === null || v === undefined || !isFinite(Number(v))) return [null, system === 'imperial' && CONV[unit] ? CONV[unit].unit : unit];
  if (system === 'imperial' && CONV[unit]) return [CONV[unit].f(Number(v)), CONV[unit].unit];
  return [Number(v), unit];
}
export function fmtUnit(v: any, unit: string, system: 'metric' | 'imperial', digits = 1) {
  const [x, u] = unitize(v, unit, system);
  return x === null ? '—' : num(x, digits) + ' ' + u;
}
export function dt(v: any) { if (!v) return '—'; return String(v).replace('T', ' ').slice(0, 16); }
export function d(v: any) { if (!v) return '—'; return String(v).slice(0, 10); }
export function time(v: any) { if (!v) return '—'; return String(v).replace('T', ' ').slice(11, 16); }
export function today() { const x = new Date(); return x.getFullYear() + '-' + String(x.getMonth() + 1).padStart(2, '0') + '-' + String(x.getDate()).padStart(2, '0'); }
export function addDays(date: string, n: number) { const x = new Date(date + 'T00:00:00'); x.setDate(x.getDate() + n); return x.getFullYear() + '-' + String(x.getMonth() + 1).padStart(2, '0') + '-' + String(x.getDate()).padStart(2, '0'); }
export function deltaClass(v: number | null | undefined, goodWhenUp = true) { if (v === null || v === undefined) return 'muted'; return (v >= 0) === goodWhenUp ? 'up' : 'down'; }
export function signed(v: number | null | undefined, digits = 1) { if (v === null || v === undefined) return '—'; return (v >= 0 ? '+' : '') + num(v, digits) + '%'; }
