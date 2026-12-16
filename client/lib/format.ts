/** Formatting & unit conversion. Values are stored metric; imperial is display-only. */
export function num(v: any, digits = 0): string {
  if (v === null || v === undefined || v === '' || !isFinite(Number(v))) return '—';
  return Number(v).toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
}
/** Base currency of the books (from /auth/me): ledger, reports and stock values. Documents may carry their own. */
export let CUR = 'CNY';
export function setBaseCurrency(code: any) { if (/^[A-Z]{3}$/.test(String(code || ''))) CUR = String(code); }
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
/** The imperial unit shown for a metric unit, or null when it is not converted (%, ppm, pH, kWh ...). */
export function imperialUnit(unit: string): string | null { return CONV[unit] ? CONV[unit].unit : null; }
const UNIT_KEYS = Object.keys(CONV).sort((a, b) => b.length - a.length).map((u) => u.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')).join('|');
const LABEL_UNIT = new RegExp('\\((' + UNIT_KEYS + ')\\)');
const CELL = new RegExp('^(-?[\\d,]+(?:\\.(\\d+))?)(?:\\s*(' + UNIT_KEYS + '))?$');
/** A table header's metric unit, as in "Yield (kg/m²)": [unit, header with the imperial unit], or null. */
export function labelUnit(label: string): [string, string] | null {
  const m = LABEL_UNIT.exec(label); if (!m) return null;
  return [m[1], label.replace(LABEL_UNIT, '(' + CONV[m[1]].unit + ')')];
}
/**
 * Convert a table cell shown as text for imperial display. Handles "1,234.5", "1,234.5 kg" and plain numbers;
 * keeps the number of decimals. Anything else (a badge, a range, a signed difference in °C) is returned unchanged.
 * delta: the column holds differences, so °C converts by the factor only (no +32).
 */
export function convertCell(v: any, colUnit: string | null, system: 'metric' | 'imperial', delta = false): any {
  if (system !== 'imperial') return v;
  if (typeof v === 'number') { if (!colUnit || !CONV[colUnit] || !isFinite(v)) return v; const d = Number.isInteger(v) ? 0 : 1; return num(conv(v, colUnit, delta), d); }
  if (typeof v !== 'string') return v;
  const m = CELL.exec(v.trim()); if (!m) return v;
  const unit = m[3] || colUnit; if (!unit || !CONV[unit]) return v;
  if (unit === '°C' && /^[+-]/.test(v.trim()) && !delta) return v;
  const x = conv(Number(m[1].replace(/,/g, '')), unit, delta);
  return num(x, m[2] ? m[2].length : 0) + (m[3] ? ' ' + CONV[unit].unit : '');
}
/** True when convertCell can convert this cell of a column in `unit` (empty cells count as convertible). */
export function convertible(v: any, unit: string): boolean {
  if (v === null || v === undefined || v === '' || v === '—') return true;
  if (typeof v === 'number') return isFinite(v);
  if (typeof v !== 'string') return false;
  const m = CELL.exec(v.trim()); if (!m) return false;
  return !m[3] || m[3] === unit;
}
function conv(x: number, unit: string, delta: boolean) { return delta && unit === '°C' ? x * 9 / 5 : CONV[unit].f(x); }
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
