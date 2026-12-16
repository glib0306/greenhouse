import React, { useEffect, useState } from 'react';
import { useApi } from '../lib/api';
import { useApp } from '../lib/app';
import { fmtUnit, num, unitize } from '../lib/format';
import { Select, Src } from './ui';

export type GH = { id: number; code: string; name: string; name_zh: string; status: string; control_mode: string; irrigation_mode: string; area_m2: number; length_m: number; width_m: number; height_m: number; climate_profile_id: number | null; profile_name?: string; active_crops?: string };

/** Greenhouse list + persisted selection shared across pages. */
export function useGreenhouses() {
  const q = useApi<{ rows: GH[] }>('/greenhouses?pageSize=200');
  const [sel, setSelState] = useState<number | null>(null);
  useEffect(() => {
    if (!q.data || !q.data.rows.length) return;
    const saved = Number(window.localStorage.getItem('ghn_gh'));
    setSelState(q.data.rows.some((g) => g.id === saved) ? saved : q.data.rows[0].id);
  }, [q.data]);
  const setSel = (id: number) => { setSelState(id); window.localStorage.setItem('ghn_gh', String(id)); };
  const list = q.data ? q.data.rows : [];
  return { list, sel, setSel, current: list.filter((g) => g.id === sel)[0] || null, reload: q.reload };
}

export function GhSelect({ list, value, onChange, all }: { list: GH[]; value: any; onChange: (id: any) => void; all?: boolean }) {
  const { L } = useApp();
  return <Select ariaLabel={L('Greenhouse', '温室')} value={value === null ? '' : value} onChange={(v) => onChange(v === 'all' ? 'all' : Number(v))} options={(all ? [{ value: 'all', label: L('All Greenhouses', '全部温室') }] as { value: any; label: string }[] : []).concat(list.map((g) => ({ value: g.id, label: g.code + ' · ' + g.name })))} style={{ minWidth: 170 }} />;
}

export const METRIC: Record<string, { en: string; zh: string; unit: string; digits: number }> = {
  temperature: { en: 'Temperature', zh: '温度', unit: '°C', digits: 1 }, humidity: { en: 'Humidity', zh: '湿度', unit: '%', digits: 1 },
  co2: { en: 'CO₂', zh: 'CO₂', unit: 'ppm', digits: 0 }, light: { en: 'Light', zh: '光照', unit: 'lx', digits: 0 },
  soil_moisture: { en: 'Soil Moisture', zh: '基质湿度', unit: '%', digits: 1 }, root_temperature: { en: 'Root-zone Temp.', zh: '根区温度', unit: '°C', digits: 1 },
  tank_level: { en: 'Water Tank', zh: '水箱', unit: '%', digits: 0 }, water_flow: { en: 'Water Flow', zh: '水流量', unit: 'L/min', digits: 1 },
  irrigation_pressure: { en: 'Pressure', zh: '压力', unit: 'bar', digits: 2 }, power: { en: 'Power', zh: '功率', unit: 'kW', digits: 1 },
  nutrient_a_level: { en: 'Nutrient Tank A', zh: '营养液A', unit: '%', digits: 0 }, nutrient_b_level: { en: 'Nutrient Tank B', zh: '营养液B', unit: '%', digits: 0 },
  water_temperature: { en: 'Water Temp.', zh: '水温', unit: '°C', digits: 1 }, snow_load: { en: 'Snow Load', zh: '雪荷载', unit: 'kPa', digits: 2 }, outdoor_temperature: { en: 'Outdoor Temp.', zh: '室外温度', unit: '°C', digits: 1 },
  par: { en: 'PAR', zh: '光合有效辐射', unit: 'µmol/m²/s', digits: 0 }, dli_lag: { en: 'DLI behind schedule', zh: 'DLI 落后计划', unit: 'mol/m²', digits: 2 },
  supply_ec: { en: 'Supply EC', zh: '供液EC', unit: 'mS/cm', digits: 2 }, supply_ph: { en: 'Supply pH', zh: '供液pH', unit: 'pH', digits: 2 },
  drain_ec: { en: 'Drain EC', zh: '回液EC', unit: 'mS/cm', digits: 2 }, drain_ph: { en: 'Drain pH', zh: '回液pH', unit: 'pH', digits: 2 },
  solar_radiation: { en: 'Solar Radiation', zh: '太阳辐射', unit: 'W/m²', digits: 0 }, outdoor_radiation: { en: 'Outdoor Radiation', zh: '室外辐射', unit: 'W/m²', digits: 0 },
  air_pressure: { en: 'Air Pressure', zh: '气压', unit: 'hPa', digits: 1 }, pressure_diff: { en: 'Pressure Difference', zh: '室内外压差', unit: 'Pa', digits: 1 },
  air_speed: { en: 'Air Speed', zh: '风速（室内）', unit: 'm/s', digits: 2 }, wind_speed: { en: 'Wind Speed', zh: '室外风速', unit: 'm/s', digits: 1 }, wind_direction: { en: 'Wind Direction', zh: '风向', unit: '°', digits: 0 },
  rain: { en: 'Rain', zh: '降雨', unit: 'mm/h', digits: 1 }, leaf_wetness: { en: 'Leaf Wetness', zh: '叶面湿润', unit: '%', digits: 0 }, leaf_temperature: { en: 'Leaf Temp.', zh: '叶温', unit: '°C', digits: 1 },
  drain_flow: { en: 'Drain Flow', zh: '回液流量', unit: 'L/min', digits: 2 }, drain_volume: { en: 'Drain Volume', zh: '回液累计', unit: 'L', digits: 1 },
  energy_kwh: { en: 'Energy Counter', zh: '电能累计', unit: 'kWh', digits: 1 }, pv_power: { en: 'PV Power', zh: '光伏功率', unit: 'kW', digits: 1 }, pv_energy_kwh: { en: 'PV Energy Counter', zh: '光伏累计', unit: 'kWh', digits: 1 }
};

/** A live environment value with unit conversion and its data-source label. Missing data shows "—", never a placeholder number. */
export function EnvVal({ env, metric, big }: { env: any; metric: string; big?: boolean }) {
  const { units, L } = useApp();
  const m = env && env[metric]; const def = METRIC[metric] || { unit: '', digits: 1 } as any;
  if (!m) return <span className="muted" title={L('No valid reading available', '暂无有效读数')}>—</span>;
  const [v, u] = unitize(m.value, m.unit || def.unit, units);
  return <span style={{ whiteSpace: 'nowrap' }}><b style={{ fontSize: big ? 22 : undefined }}>{num(v, def.digits)}</b> <span className="dim" style={{ fontSize: big ? 14 : 12.5 }}>{u}</span> <Src source={m.source} /></span>;
}
export function envText(env: any, metric: string, units: 'metric' | 'imperial') { const m = env && env[metric]; return m ? fmtUnit(m.value, m.unit, units, (METRIC[metric] || { digits: 1 }).digits) : '—'; }
