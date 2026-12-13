/** Growth model helpers shared by the 3D view and the pages (no three.js import, safe for server rendering). */
import { addDays } from '../../lib/format';

export type GrowthRow = {
  batch_id: number; batch_no: string; greenhouse_id: number; crop_id: number; crop_code: string; plant_form: string; growing_system: string; photo_at: string | null; photo_credit: string | null; crop_name: string; crop_name_zh: string; category: string; variety_name: string | null; greenhouse_code: string; zone_code: string | null;
  start_date: string; planned_harvest: string | null; days: number; base_temp: number; opt_temp: number; gdd: number; target_gdd: number; target_source: string; target_n: number; progress: number;
  physiological_days: number; rate_7d: number; predicted_ready: string | null; delta_days: number | null; measured_days: number; stage: { seq: number; name: string; name_zh: string } | null;
  stages: { seq: number; name: string; name_zh: string; day_start: number; day_end: number }[]; series: { day: string; gdd: number; measured: boolean }[];
};

/** Model state on day k after sowing: measured degree-days up to today, then today's 7-day rate (forecast). */
export function stateAt(g: GrowthRow, k: number) {
  const gdd = k <= g.days ? (g.series[k] ? g.series[k].gdd : g.gdd) : g.gdd + (k - g.days) * g.rate_7d;
  const eq = gdd / Math.max(1, g.opt_temp - g.base_temp);
  const st = g.stages.filter((s) => eq >= s.day_start && eq < s.day_end)[0] || (g.stages.length && eq >= g.stages[g.stages.length - 1].day_end ? g.stages[g.stages.length - 1] : g.stages[0]) || null;
  return { gdd, progress: gdd / Math.max(1, g.target_gdd), stage: st, date: addDays(g.start_date, k), forecast: k > g.days };
}
