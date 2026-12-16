import React, { useState } from 'react';
import { Power, PowerOff, ChevronsUp, ChevronsDown } from 'lucide-react';
import { api } from '../lib/api';
import { useApp } from '../lib/app';
import { Btn } from './ui';

export const ACTUATORS = ['ventilation_fan', 'circulation_fan', 'heater', 'cooling_pad', 'roof_vent', 'side_window', 'shade_curtain', 'grow_light', 'dehumidifier', 'mist_system', 'co2_doser', 'irrigation_pump', 'fertigation_pump', 'dosing_pump_a', 'dosing_pump_b', 'acid_pump', 'valve'];
const POSITIONAL = ['roof_vent', 'side_window', 'shade_curtain'];
const IRRIGATION = ['irrigation_pump', 'fertigation_pump', 'dosing_pump_a', 'dosing_pump_b', 'acid_pump', 'valve'];

export const SUBTYPE: Record<string, [string, string]> = {
  ventilation_fan: ['Ventilation Fan', '通风风机'], circulation_fan: ['Circulation Fan', '环流风机'], heater: ['Heater', '加热器'], cooling_pad: ['Cooling Pad', '湿帘'],
  roof_vent: ['Roof Vent', '天窗'], side_window: ['Side Window', '侧窗'], shade_curtain: ['Shade Curtain', '遮阳幕'], grow_light: ['Grow Light', '补光灯'],
  dehumidifier: ['Dehumidifier', '除湿机'], co2_doser: ['CO₂ Doser', 'CO₂ 施肥机'], irrigation_pump: ['Irrigation Pump', '灌溉水泵'], fertigation_pump: ['Fertigation Pump', '施肥泵'], dosing_pump_a: ['Dosing Pump A', 'A液加药泵'], dosing_pump_b: ['Dosing Pump B', 'B液加药泵'], acid_pump: ['Acid Pump', '加酸泵'], ec_supply: ['Supply EC Sensor', '供液EC传感器'], ph_supply: ['Supply pH Sensor', '供液pH传感器'], ec_drain: ['Drain EC Sensor', '回液EC传感器'], ph_drain: ['Drain pH Sensor', '回液pH传感器'], valve: ['Valve', '电磁阀'],
  temp_humidity: ['Temp./Humidity Sensor', '温湿度传感器'], co2: ['CO₂ Sensor', 'CO₂ 传感器'], light: ['Light Sensor', '光照传感器'], soil_moisture: ['Soil Moisture Sensor', '基质湿度传感器'],
  root_temp: ['Root-zone Temp. Sensor', '根区温度传感器'], water_temp: ['Water Temp. Sensor', '水温传感器'], nutrient_level_a: ['Nutrient Tank A Level', '营养液A液位'], nutrient_level_b: ['Nutrient Tank B Level', '营养液B液位'],
  water_level: ['Water Level', '水位计'], flow: ['Flow Meter', '流量计'], pressure: ['Pressure Sensor', '压力传感器'], power_meter: ['Power Meter', '电能表'], plc: ['PLC Controller', 'PLC 控制器'], watchdog: ['Server Heartbeat (watchdog)', '服务器心跳（看门狗）'], pyranometer: ['Pyranometer (W/m²)', '总辐射表'], par_sensor: ['PAR Quantum Sensor', '光量子传感器'], barometer: ['Barometer / Pressure Difference', '气压/压差传感器'], air_speed: ['Air Speed Sensor', '室内风速传感器'], wind_rain: ['Wind & Rain Sensor', '风雨传感器'], leaf_sensor: ['Leaf Wetness / Leaf Temp.', '叶面湿度/叶温传感器'], drain_meter: ['Drain Meter', '回液计量器'], pv_inverter: ['PV Inverter', '光伏逆变器'], mist_system: ['Misting / Fogging', '喷雾/弥雾系统'], camera: ['Camera', '摄像头'], weather_station: ['Weather Station', '气象站'], snow_load: ['Snow-load Sensor', '雪荷载传感器']
};
export function subtypeLabel(s: string, lang: string) { const x = SUBTYPE[s]; return x ? (lang === 'zh' ? x[1] : x[0]) : s.replace(/_/g, ' '); }

/** Is the device's reported state "running/open"? */
export function isActive(state: string | null) { if (!state) return false; const s = String(state).toLowerCase(); if (s === 'on' || s === 'open') return true; const n = Number(s); return isFinite(n) && n > 0; }
export function stateText(state: string | null, L: (a: string, b: string) => string) {
  if (state === null || state === undefined || state === '') return '—';
  const s = String(state).toLowerCase();
  if (s === 'on') return L('ON', '开启'); if (s === 'off') return L('OFF', '关闭'); if (s === 'open') return L('Open', '打开'); if (s === 'closed') return L('Closed', '关闭');
  return isFinite(Number(s)) ? s + '%' : state;
}
/** Whether manual commands are accepted in the greenhouse's current mode (irrigation devices are always manual-capable). */
export function manualAllowed(subtype: string, mode: string) { return mode !== 'auto' || IRRIGATION.indexOf(subtype) >= 0; }

/**
 * Operator command buttons. The server is authoritative: it enforces mode, interlocks and device status,
 * and a rejected command is shown to the operator with its reason.
 */
export function DeviceControl({ device, mode, onDone, compact }: { device: { id: number; subtype: string; status: string; state: string | null }; mode: string; onDone?: () => void; compact?: boolean }) {
  const { L, can, toast } = useApp();
  const [busy, setBusy] = useState<string | null>(null);
  const [pos, setPos] = useState<string>(isFinite(Number(device.state)) ? String(device.state) : '50');
  if (ACTUATORS.indexOf(device.subtype) < 0 || !can('control:operate')) return null;
  const blocked = device.status !== 'online' ? L('Device is ', '设备') + device.status : !manualAllowed(device.subtype, mode) ? L('Automatic mode — switch to Manual for manual control', '自动模式 — 切换到手动模式后可手动控制') : '';
  const send = async (command: string, value?: string) => {
    setBusy(command);
    try { await api('/devices/' + device.id + '/command', { method: 'POST', body: { command, value } }); toast(L('Command acknowledged', '命令已确认'), 'success'); onDone && onDone(); }
    catch (e) { toast((e as Error).message, 'error'); } finally { setBusy(null); }
  };
  const active = isActive(device.state);
  const positional = POSITIONAL.indexOf(device.subtype) >= 0;
  const valve = device.subtype === 'valve';
  return (
    <div className="row" style={{ gap: 6, flexWrap: 'wrap' }} title={blocked || undefined}>
      {positional ? <>
        <Btn size="sm" disabled={!!blocked} busy={busy === 'open'} icon={<ChevronsUp size={14} />} onClick={() => send('open')}>{L('Open', '打开')}</Btn>
        <Btn size="sm" disabled={!!blocked} busy={busy === 'close'} icon={<ChevronsDown size={14} />} onClick={() => send('close')}>{L('Close', '关闭')}</Btn>
        {!compact && <><input className="input" type="number" min={0} max={100} value={pos} onChange={(e) => setPos(e.target.value)} style={{ width: 70 }} aria-label={L('Position %', '开度 %')} disabled={!!blocked} /><Btn size="sm" disabled={!!blocked} busy={busy === 'set'} onClick={() => send('set', pos)}>{L('Set %', '设定 %')}</Btn></>}
      </> : valve ? <>
        <Btn size="sm" kind={active ? 'default' : 'primary'} disabled={!!blocked || active} busy={busy === 'open'} onClick={() => send('open')}>{L('Open', '打开')}</Btn>
        <Btn size="sm" disabled={!!blocked || !active} busy={busy === 'close'} onClick={() => send('close')}>{L('Close', '关闭')}</Btn>
      </> : <>
        <Btn size="sm" kind={active ? 'default' : 'primary'} disabled={!!blocked || active} busy={busy === 'on'} icon={<Power size={14} />} onClick={() => send('on')}>{L('On', '开')}</Btn>
        <Btn size="sm" disabled={!!blocked || !active} busy={busy === 'off'} icon={<PowerOff size={14} />} onClick={() => send('off')}>{L('Off', '关')}</Btn>
      </>}
    </div>
  );
}
