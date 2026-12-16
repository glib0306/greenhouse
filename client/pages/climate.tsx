import React, { useState } from 'react';
import Link from 'next/link';
import { Plus, Pencil, Thermometer, Droplets, Wind, Sun, Gauge, ShieldAlert } from 'lucide-react';
import { useApp } from '../lib/app';
import { api, useApi, useLive } from '../lib/api';
import { num } from '../lib/format';
import { Panel, Async, Pill, Btn, Table, Select, Toggle, Src, Empty, DemoBanner } from '../components/ui';
import { LineChart } from '../components/charts';
import { ResourceForm, FieldDef } from '../components/ResourceForm';
import { useGreenhouses, GhSelect, EnvVal, METRIC } from '../components/common';
import { DeviceControl, subtypeLabel, stateText, isActive, manualAllowed } from '../components/DeviceControl';
import { StrategyPanel } from '../components/rootzone';

const TARGETS = ['ventilation_fan', 'heater', 'cooling_pad', 'roof_vent', 'shade_curtain', 'grow_light', 'dehumidifier', 'circulation_fan', 'co2_doser', 'mist_system', 'side_window'];

export default function Climate() {
  const { L, lang, can, toast } = useApp();
  const ghs = useGreenhouses(); const gid = ghs.sel;
  const q = useApi<any>(gid ? '/climate/' + gid : null, { refreshMs: 15000 });
  const [hours, setHours] = useState('24');
  const hist = useApi<any>(gid ? '/greenhouses/' + gid + '/history?hours=' + hours + '&metrics=temperature,humidity,co2,light' : null, { refreshMs: 300000 });
  const tq = useApi<any>('/climate-targets', { refreshMs: 60000 });
  const [env, setEnv] = useState<any>(null);
  useLive((type, d) => { if (type === 'tick' && d && gid) setEnv(d.env[gid] || null); if (type === 'device') q.reload(true); });
  const [form, setForm] = useState<any>(null);
  const w = can('climate:write');
  const ruleFields: FieldDef[] = [
    { name: 'name', label: L('Rule name', '规则名称'), required: true, full: true },
    { name: 'metric', label: L('When', '当'), type: 'select', required: true, options: ['temperature', 'humidity', 'co2', 'light', 'soil_moisture', 'dli_lag', 'par'].map((m) => ({ value: m, label: lang === 'zh' ? METRIC[m].zh : METRIC[m].en })), hint: L('DLI behind schedule: mol/m² the day\'s light integral lags the stage target (−1 outside the photoperiod)', 'DLI 落后计划：当日累计光照落后于阶段目标的量（光周期外为 −1）') },
    { name: 'operator', label: L('is', '为'), type: 'select', required: true, options: [{ value: '>', label: L('above', '高于') }, { value: '<', label: L('below', '低于') }] },
    { name: 'threshold', label: L('Threshold', '阈值'), type: 'number', required: true }, { name: 'hysteresis', label: L('Hysteresis (release band)', '回差（释放区间）'), type: 'number', hint: L('Prevents rapid on/off cycling', '防止频繁启停') },
    { name: 'target_subtype', label: L('Then drive', '则驱动'), type: 'select', required: true, options: TARGETS.map((t) => ({ value: t, label: subtypeLabel(t, lang) })) },
    { name: 'command', label: L('Command', '命令'), type: 'select', required: true, options: ['on', 'off', 'open', 'close', 'set'].map((c) => ({ value: c, label: c })) },
    { name: 'command_value', label: L('Value (for set, 0–100)', '数值（set 用，0–100）'), showIf: (v) => v.command === 'set' }, { name: 'priority', label: L('Priority (lower first)', '优先级（小者优先）'), type: 'number' },
    { name: 'track_target', label: L('Follow crop target', '跟随作物目标'), type: 'select', options: [{ value: '', label: L('No — fixed threshold', '否 — 固定阈值') }, { value: 'temp_max', label: L('Temperature max', '温度上限') }, { value: 'temp_min', label: L('Temperature min', '温度下限') }, { value: 'hum_max', label: L('Humidity max', '湿度上限') }, { value: 'hum_min', label: L('Humidity min', '湿度下限') }, { value: 'co2_min', label: L('CO₂ min (stage)', 'CO₂ 下限（阶段）') }, { value: 'co2_max', label: L('CO₂ max (stage)', 'CO₂ 上限（阶段）') }, { value: 'light_max', label: L('Light max (crop)', '光照上限（作物）') }], hint: L('The rule fires at the crop-stage target plus the offset; the threshold is the fallback when nothing is growing', '规则在作物阶段目标加偏移时触发；无在种作物时使用阈值') },
    { name: 'track_offset', label: L('Offset from target', '相对目标偏移'), type: 'number', showIf: (v) => !!v.track_target, hint: L('e.g. +1 opens the roof vent 1 °C above the fan', '例如 +1：比风机高 1 °C 时开天窗') },
    { name: 'enabled', label: L('Enabled', '启用'), type: 'bool' }
  ];
  const toggleRule = async (r: any) => { try { await api('/automation-rules/' + r.id, { method: 'PUT', body: { enabled: r.enabled ? 0 : 1 } }); q.reload(true); } catch (e) { toast((e as Error).message, 'error'); } };
  return (
    <>
      <div className="page-head"><h1 className="page-title">{L('Climate Control', '环境控制')}</h1><div className="spacer" /><GhSelect list={ghs.list} value={gid} onChange={ghs.setSel} /></div>
      <DemoBanner />
      <Async q={q}>{(c) => {
        const g = c.greenhouse; const e = env || c.env;
        const ct = tq.data && tq.data.rows ? tq.data.rows.filter((x: any) => String(x.greenhouse_id) === String(gid))[0] : null;
        const crop = ct && ct.source !== 'none' && ct.temp_min !== null;
        const eff: Record<string, number> = {}; if (ct) ct.rules.forEach((r: any) => { eff[r.id] = r.effective; });
        const tiles = [
          crop ? { m: 'temperature', icon: <Thermometer size={20} />, sp: num(ct.temp_min, 1) + ' – ' + num(ct.temp_max, 1) + ' °C', lo: Number(ct.temp_min), hi: Number(ct.temp_max) } : { m: 'temperature', icon: <Thermometer size={20} />, sp: g.temp_min !== null ? num(g.temp_min, 1) + ' – ' + num(g.temp_max, 1) + ' °C' : null, lo: g.temp_min, hi: g.temp_max },
          crop ? { m: 'humidity', icon: <Droplets size={20} />, sp: num(ct.hum_min) + ' – ' + num(ct.hum_max) + ' %', lo: Number(ct.hum_min), hi: Number(ct.hum_max) } : { m: 'humidity', icon: <Droplets size={20} />, sp: g.hum_min !== null ? num(g.hum_min) + ' – ' + num(g.hum_max) + ' %' : null, lo: g.hum_min, hi: g.hum_max },
          ct && ct.co2_min !== null && ct.co2_min !== undefined ? { m: 'co2', icon: <Wind size={20} />, sp: num(ct.co2_min) + ' – ' + num(ct.co2_max) + ' ppm', lo: Number(ct.co2_min), hi: Number(ct.co2_max) } : { m: 'co2', icon: <Wind size={20} />, sp: g.co2_min ? num(g.co2_min) + ' – ' + num(g.co2_max) + ' ppm' : null, lo: g.co2_min, hi: g.co2_max },
          { m: 'light', icon: <Sun size={20} />, sp: ct && ct.dli_target ? 'DLI ' + num(ct.dli_today, 1) + ' / ' + num(ct.dli_target, 1) + ' mol/m²' + (ct.light_max ? ' · ≤ ' + num(ct.light_max) + ' lx' : '') : g.light_min ? num(g.light_min) + ' – ' + num(g.light_max) + ' lx' : null, lo: ct && ct.dli_target ? null : g.light_min, hi: ct && ct.light_max ? Number(ct.light_max) : g.light_max }
        ];
        const inBand = (t: any) => { const v = e && e[t.m] ? e[t.m].value : null; if (v === null || t.lo === null || t.lo === undefined) return null; return v < t.lo ? 'low' : v > t.hi ? 'high' : 'ok'; };
        return <>
          <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', marginBottom: 14 }}>
            {tiles.map((t) => { const b = inBand(t); return <div className="tile" key={t.m}><div className="row dim" style={{ gap: 6 }}>{t.icon}{lang === 'zh' ? METRIC[t.m].zh : METRIC[t.m].en}<div className="spacer" />{b && <Pill status={b === 'ok' ? 'normal' : 'warning'} label={b === 'ok' ? L('In range', '范围内') : b === 'low' ? L('Below', '偏低') : L('Above', '偏高')} />}</div><div style={{ marginTop: 6 }}><EnvVal env={e} metric={t.m} big /></div><div className="dim" style={{ fontSize: 12.5, marginTop: 4 }}>{L('Target', '目标')}: {t.sp || '—'}</div></div>; })}
            <div className="tile"><div className="row dim" style={{ gap: 6 }}><Gauge size={20} />VPD</div><div style={{ marginTop: 6 }}>{c.vpd ? <span><b style={{ fontSize: 22 }}>{num(c.vpd.value, 2)}</b> <span className="dim">kPa</span> <Src source="derived" /></span> : <span className="muted">—</span>}</div><div className="dim" style={{ fontSize: 12.5, marginTop: 4 }}>{L('Derived from temperature & humidity', '由温度与湿度计算')}</div></div>
          </div>
          {ct && <Panel title={L('Active Climate Target', '当前环境目标')} style={{ marginBottom: 14 }} right={<Pill status={crop ? 'active' : 'warning'} label={ct.source === 'crop' ? L('From growing crops', '来自在种作物') : ct.source === 'profile' ? L('From setpoint profile', '来自设定值方案') : L('No target', '无目标')} />}>
            <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 10 }}>
              <div><div className="dim" style={{ fontSize: 12.5 }}>{L('Temperature', '温度')}</div><b>{ct.temp_min === null ? '—' : num(ct.temp_min, 1) + ' – ' + num(ct.temp_max, 1) + ' °C'}</b></div>
              <div><div className="dim" style={{ fontSize: 12.5 }}>{L('Humidity', '湿度')}</div><b>{ct.hum_min === null ? '—' : num(ct.hum_min) + ' – ' + num(ct.hum_max) + ' %'}</b></div>
              <div><div className="dim" style={{ fontSize: 12.5 }}>{L('Substrate moisture', '基质湿度')}</div><b>{ct.soil_min === null ? '—' : num(ct.soil_min) + ' – ' + num(ct.soil_max) + ' %'}</b>{ct.now && ct.now.soil_moisture !== null && <span className="dim"> · {L('now', '当前')} {num(ct.now.soil_moisture)} %</span>}</div>
              <div><div className="dim" style={{ fontSize: 12.5 }}>{L('Irrigation water factor', '灌溉需水系数')}</div><b>{ct.water_factor === null ? '—' : '× ' + num(ct.water_factor, 2)}</b></div>
              <div><div className="dim" style={{ fontSize: 12.5 }}>{L('Daily light integral', '日累计光照 DLI')}</div><b>{ct.dli_target === null || ct.dli_target === undefined ? '—' : num(ct.dli_today, 1) + ' / ' + num(ct.dli_target, 1) + ' mol/m²'}</b>{ct.photoperiod_h ? <span className="dim"> · {num(ct.photoperiod_h, 1)} h {L('from', '自')} {String(Math.floor(ct.lights_start)).padStart(2, '0')}:{String(Math.round((ct.lights_start % 1) * 60)).padStart(2, '0')}</span> : null}{ct.par !== null && ct.par !== undefined ? <span className="dim"> · PAR {num(ct.par, 0)} µmol/m²/s</span> : null}</div>
              <div><div className="dim" style={{ fontSize: 12.5 }}>{L('CO₂ band', 'CO₂ 范围')}</div><b>{ct.co2_min === null || ct.co2_min === undefined ? '—' : num(ct.co2_min) + ' – ' + num(ct.co2_max) + ' ppm'}</b>{ct.inhibit && ct.inhibit.co2_doser ? <span className="dim"> · {L('dosing held off', '暂停施肥')}: {ct.inhibit.co2_doser}</span> : null}</div>
            </div>
            {ct.detail && <p className="dim" style={{ fontSize: 12.5, marginBottom: 0 }}>{ct.detail}</p>}
            {ct.conflict && <p className="warn-note">{L('Crops in this greenhouse need ranges that do not overlap — the target is their average. Consider moving a batch.', '本温室作物所需范围不重叠，目标取平均值。建议调整批次所在温室。')}</p>}
            {ct.corrections && ct.corrections.length > 0 && <p style={{ fontSize: 12.5, marginBottom: 0 }}><ShieldAlert size={14} style={{ verticalAlign: -2 }} /> {L('Disease-risk corrections active until', '病害风险修正生效至')} {String(ct.corrections[ct.corrections.length - 1].expires_at).slice(0, 16)}: {ct.corrections.map((a: any) => a.field + ' ' + (a.delta > 0 ? '+' : '') + num(a.delta)).join(', ')}</p>}
          </Panel>}
          <StrategyPanel gid={gid} target={ct} onSaved={() => tq.reload(true)} />
          <div className="grid" style={{ gridTemplateColumns: 'minmax(0,1.4fr) minmax(0,1fr)', alignItems: 'start' }}>
            <Panel title={L('Climate Actuators', '环境执行器')} right={<span className="row" style={{ gap: 6 }}>{L('Mode', '模式')}: <Pill status={g.control_mode === 'auto' ? 'active' : 'warning'} label={g.control_mode === 'auto' ? L('Automatic', '自动') : g.control_mode === 'manual' ? L('Manual', '手动') : L('Maintenance', '维护')} /></span>}>
              {g.control_mode === 'auto' && can('control:operate') && <p className="dim" style={{ marginTop: 0, fontSize: 12.5 }}><ShieldAlert size={14} style={{ verticalAlign: -2 }} /> {L('Automation rules drive these actuators. Switch the greenhouse to Manual on the Greenhouse page to operate them by hand.', '自动规则正在驱动这些执行器。如需手动操作，请在温室页面切换到手动模式。')}</p>}
              <Table rows={c.actuators} columns={[
                { key: 'code', label: L('Device', '设备'), render: (r: any) => <span><b>{r.code}</b> <span className="dim">{r.name}</span></span> },
                { key: 'subtype', label: L('Type', '类型'), render: (r: any) => subtypeLabel(r.subtype, lang) },
                { key: 'state', label: L('State', '运行'), render: (r: any) => <span className={isActive(r.state) ? 'up' : 'dim'} style={{ fontWeight: 600 }}>{stateText(r.state, L)}</span> },
                { key: 'status', label: L('Status', '状态'), render: (r: any) => <Pill status={r.status} /> },
                { key: 'ctl', label: L('Control', '控制'), render: (r: any) => manualAllowed(r.subtype, g.control_mode) ? <DeviceControl device={r} mode={g.control_mode} compact onDone={() => q.reload(true)} /> : <span className="muted" style={{ fontSize: 12.5 }}>{L('Auto', '自动')}</span> }
              ]} empty={L('No climate actuators registered', '未注册环境执行器')} />
            </Panel>
            <Panel title={L('Setpoint Profile', '设定值方案')}>
              {g.profile_code ? <>
                <dl className="kv"><dt>{L('Profile', '方案')}</dt><dd>{g.profile_code} · {g.profile_name}</dd><dt>{L('Review', '审核')}</dt><dd><Pill status={g.is_verified ? 'ok' : 'unverified'} label={g.is_verified ? L('Verified', '已验证') : undefined} /></dd><dt>{L('Frost protection', '防冻温度')}</dt><dd>{g.frost_protect_temp === null ? '—' : num(g.frost_protect_temp, 1) + ' °C'}</dd></dl>
                {!g.is_verified && <p className="dim" style={{ fontSize: 12.5 }}>{L('Unverified profile — confirm setpoints with a local agronomist before relying on them.', '未校验方案 — 请在使用前与当地农艺师确认设定值。')}</p>}
              </> : <Empty>{L('No climate profile assigned', '未分配气候方案')}</Empty>}
            </Panel>
          </div>
          <Panel title={L('Automation Rules', '自动控制规则')} style={{ marginTop: 14 }} right={<span className="row"><Link href="/automation">{L('Open in Automation Studio', '在自动化工作室中打开')}</Link>{w && <Btn size="sm" icon={<Plus size={14} />} onClick={() => setForm({ greenhouse_id: gid, operator: '>', command: 'on', hysteresis: 1, priority: 10, enabled: 1 })}>{L('Add Rule', '新增规则')}</Btn>}</span>}>
            <Table rows={c.rules} columns={[
              { key: 'name', label: L('Rule', '规则'), render: (r: any) => <b>{r.name}</b> },
              { key: 'cond', label: L('Condition', '条件'), render: (r: any) => (lang === 'zh' ? (METRIC[r.metric] || { zh: r.metric }).zh : (METRIC[r.metric] || { en: r.metric }).en) + ' ' + r.operator + ' ' + (r.track_target && eff[r.id] !== undefined ? num(eff[r.id], 1) : num(r.threshold, 1)) + ' (±' + num(r.hysteresis, 1) + ')' },
              { key: 'track', label: L('Follows', '跟随'), render: (r: any) => r.track_target ? <span title={L('Fixed fallback', '固定回退值') + ': ' + num(r.threshold, 1)}>{r.track_target}{Number(r.track_offset) ? ' ' + (Number(r.track_offset) > 0 ? '+' : '') + num(r.track_offset, 1) : ''}</span> : <span className="muted">{L('fixed', '固定')}</span> },
              { key: 'action', label: L('Action', '动作'), render: (r: any) => subtypeLabel(r.target_subtype, lang) + ' → ' + r.command + (r.command_value ? ' ' + r.command_value : '') },
              { key: 'priority', label: L('Priority', '优先级'), num: true },
              { key: 'enabled', label: L('Enabled', '启用'), render: (r: any) => <Toggle on={!!r.enabled} disabled={!w} onChange={() => toggleRule(r)} label={r.name} /> },
              { key: 'a', label: '', render: (r: any) => w && <button className="act" onClick={() => setForm(r)} title={L('Edit', '编辑')}><Pencil size={15} /></button> }
            ]} empty={L('No automation rules', '无自动控制规则')} />
          </Panel>
          <Panel title={L('Environment History', '环境历史')} style={{ marginTop: 14 }} right={<Select value={hours} onChange={setHours} options={[{ value: '24', label: L('24 hours', '24小时') }, { value: '168', label: L('7 days', '7天') }, { value: '720', label: L('30 days', '30天') }]} />}>
            <Async q={hist}>{(h) => <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))' }}>
              {['temperature', 'humidity', 'co2', 'light'].map((m) => { const s = h.series[m] || []; const t = tiles.filter((x) => x.m === m)[0];
                return <div className="tile" key={m}><div className="row" style={{ marginBottom: 4 }}><b>{lang === 'zh' ? METRIC[m].zh : METRIC[m].en}</b><span className="dim">({METRIC[m].unit})</span><div className="spacer" />{s.length > 0 && <Src source={s[s.length - 1].source} />}</div>
                  <LineChart height={180} markers={false} unit={METRIC[m].unit} digits={METRIC[m].digits} x={s.map((p: any) => p.t)} xFormat={(x) => hours === '24' ? String(x).slice(11, 16) : String(x).slice(5, 10)}
                    series={[{ name: lang === 'zh' ? METRIC[m].zh : METRIC[m].en, color: 'var(--s1)', values: s.map((p: any) => p.v), band: t && t.lo !== null && t.lo !== undefined ? { low: s.map(() => t.lo), high: s.map(() => t.hi) } : undefined }]} /></div>; })}
            </div>}</Async>
            <p className="dim" style={{ fontSize: 12, marginBottom: 0 }}>{crop ? L('Shaded band = crop-stage target range.', '阴影区间 = 作物阶段目标范围。') : L('Shaded band = profile target range.', '阴影区间 = 方案目标范围。')}</p>
          </Panel>
        </>;
      }}</Async>
      {form && <ResourceForm title={L('Automation Rule', '自动控制规则')} path="/automation-rules" id={form.id} fields={ruleFields} initial={form} transform={(b) => Object.assign(b, { greenhouse_id: form.greenhouse_id || gid })} onClose={() => setForm(null)} onSaved={() => { q.reload(); tq.reload(true); }} />}
    </>
  );
}
