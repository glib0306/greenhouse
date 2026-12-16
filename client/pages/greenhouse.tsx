import React, { useState } from 'react';
import Link from 'next/link';
import { Warehouse, Ruler, Sprout, Gauge, AlertOctagon, Droplets, Settings2, Cpu, ShieldAlert } from 'lucide-react';
import { useApp } from '../lib/app';
import { api, useApi, useLive } from '../lib/api';
import { num, dt, fmtUnit } from '../lib/format';
import { Panel, Kpi, Async, Pill, Btn, Table, Select, Confirm, Src, DemoBanner, Empty, Tabs } from '../components/ui';
import { useGreenhouses, GhSelect, EnvVal, METRIC } from '../components/common';
import Twin3D, { TwinDevice } from '../components/Twin3D';
import { DeviceControl, subtypeLabel, stateText } from '../components/DeviceControl';
import { LayoutTab, HistoryTab, StructureTab } from '../components/cultivation';

const MODE: Record<string, [string, string]> = { auto: ['Automatic', '自动'], manual: ['Manual', '手动'], maintenance: ['Maintenance', '维护'], schedule: ['Schedule', '定时'] };

export default function Greenhouse() {
  const { L, lang, can, units, toast } = useApp();
  const ghs = useGreenhouses(); const gid = ghs.sel; const gh = ghs.current;
  const devices = useApi<any>(gid ? '/greenhouses/' + gid + '/devices' : null, { refreshMs: 10000 });
  const zones = useApi<any>(gid ? '/zones?greenhouse_id=' + gid : null);
  const live = useApi<any>('/cps/live');
  const profiles = useApi<any>(can('control:mode') ? '/climate-profiles?pageSize=100' : null);
  const [env, setEnv] = useState<any>(null);
  useLive((type, d) => { if (type === 'tick' && d) setEnv(d.env); if (type === 'device') devices.reload(true); });
  const [sel, setSel] = useState<TwinDevice | null>(null);
  const [tab, setTab] = useState('overview');
  const [confirm, setConfirm] = useState<any>(null); const [leak, setLeak] = useState(false);
  const allEnv = env || (live.data && live.data.env) || {}; const genv = gid ? allEnv[gid] || {} : {};
  const firstDev = devices.data ? (devices.data.rows.filter((x: any) => x.device_type === 'actuator')[0] || devices.data.rows[0] || null) : null;
  const selDev = sel && devices.data ? devices.data.rows.filter((x: any) => x.id === sel.id)[0] || sel : (sel || firstDev);
  const ML = (m: string) => MODE[m] ? (lang === 'zh' ? MODE[m][1] : MODE[m][0]) : m;
  const setMode = async (body: any) => { await api('/greenhouses/' + gid + '/mode', { method: 'PUT', body }); toast(L('Mode updated', '模式已更新'), 'success'); ghs.reload(); };
  const counts = devices.data ? devices.data.rows.reduce((a: any, x: any) => { a[x.status] = (a[x.status] || 0) + 1; return a; }, {}) : {};

  return (
    <>
      <div className="page-head"><h1 className="page-title">{L('Greenhouse', '温室')}{gh ? ' — ' + gh.code + ' · ' + (lang === 'zh' && gh.name_zh ? gh.name_zh : gh.name) : ''}</h1><div className="spacer" /><GhSelect list={ghs.list} value={gid} onChange={(v) => { ghs.setSel(v); setSel(null); }} /></div>
      <DemoBanner />
      {gh && <Tabs value={tab} onChange={setTab} tabs={[{ key: 'overview', label: L('Overview & Control', '概览与控制') }, { key: 'layout', label: L('Layout & Beds', '布局与种植畦') }, { key: 'history', label: L('History', '运行历史') }, { key: 'structure', label: L('Structure', '结构') }]} />}
      {gh && tab === 'layout' && <LayoutTab key={gh.id} gh={gh} />}
      {gh && tab === 'history' && <HistoryTab key={gh.id} gh={gh} />}
      {gh && tab === 'structure' && <StructureTab key={gh.id} gh={gh} onSaved={() => ghs.reload()} />}
      {!gh ? <Empty /> : tab === 'overview' && <>
        <div className="kpis">
          <Kpi icon={<Ruler size={24} />} color="var(--s2)" label={L('Floor Area', '面积')} value={fmtUnit(gh.area_m2, 'm²', units, 0)} sub={<span className="dim">{num(gh.length_m)} × {num(gh.width_m)} × {num(gh.height_m)} m</span>} />
          <Kpi icon={<Gauge size={24} />} color="var(--good)" label={L('Status', '状态')} value={<Pill status={gh.status} />} />
          <Kpi icon={<Settings2 size={24} />} color="var(--s5)" label={L('Climate Control', '环境控制')} value={ML(gh.control_mode)} />
          <Kpi icon={<Droplets size={24} />} color="var(--info)" label={L('Irrigation Mode', '灌溉模式')} value={ML(gh.irrigation_mode)} />
          <Kpi icon={<Cpu size={24} />} color="var(--s3)" label={L('Devices Online', '在线设备')} value={(counts.online || 0) + ' / ' + (devices.data ? devices.data.rows.length : '—')} />
          <Kpi icon={<Sprout size={24} />} color="var(--accent)" label={L('Active Crops', '在产作物')} value={<span style={{ fontSize: 14, whiteSpace: 'normal' }}>{gh.active_crops || '—'}</span>} />
        </div>
        <div className="grid" style={{ gridTemplateColumns: 'minmax(0,2fr) minmax(0,1fr)', alignItems: 'start' }}>
          <Panel title={L('Digital Twin', '数字孪生')} right={<span className="dim" style={{ fontSize: 12.5 }}><Link href="/site-map">{L('Site map', '场区平面图')}</Link> · {L('Drag to rotate · scroll to zoom · click a device', '拖动旋转 · 滚轮缩放 · 点击设备')}</span>}>
            {devices.data && zones.data ? <Twin3D length={gh.length_m} width={gh.width_m} height={gh.height_m} devices={devices.data.rows} zones={zones.data.rows} height_px={430} onSelect={setSel} highlight={selDev ? selDev.id : null} /> : <div style={{ height: 430 }} />}
          </Panel>
          <div className="grid">
            <Panel title={selDev ? selDev.code + ' · ' + selDev.name : L('Selected Device', '所选设备')}>
              {!selDev ? <Empty>{L('Click a device in the twin to inspect or control it', '点击孪生模型中的设备以查看或控制')}</Empty> : <>
                <dl className="kv"><dt>{L('Type', '类型')}</dt><dd>{subtypeLabel(selDev.subtype, lang)}</dd><dt>{L('Zone', '区域')}</dt><dd>{selDev.zone_code || '—'}</dd><dt>{L('Status', '状态')}</dt><dd><Pill status={selDev.status} /></dd><dt>{L('State', '运行状态')}</dt><dd>{stateText(selDev.state, L)}</dd>
                  {(selDev.readings || []).map((r: any) => <React.Fragment key={r.metric}><dt>{METRIC[r.metric] ? (lang === 'zh' ? METRIC[r.metric].zh : METRIC[r.metric].en) : r.metric}</dt><dd>{fmtUnit(r.value, r.unit, units, METRIC[r.metric] ? METRIC[r.metric].digits : 1)} <Src source={r.source} /></dd></React.Fragment>)}
                </dl>
                <div className="mt"><DeviceControl device={selDev} mode={gh.control_mode} onDone={() => devices.reload(true)} /></div>
              </>}
            </Panel>
            <Panel title={L('Live Environment', '实时环境')}>
              {['temperature', 'humidity', 'co2', 'light', 'soil_moisture', 'root_temperature', 'tank_level', 'power'].map((m) => <div className="list-row" key={m}><span style={{ flex: 1 }} className="dim">{lang === 'zh' ? METRIC[m].zh : METRIC[m].en}</span><EnvVal env={genv} metric={m} /></div>)}
            </Panel>
          </div>
        </div>
        <div className="grid mt" style={{ gridTemplateColumns: 'minmax(0,1.3fr) minmax(0,1fr)', alignItems: 'start' }}>
          <Panel title={L('Zones', '区域')}>
            <Async q={zones}>{(z) => <Table rows={z.rows} columns={[{ key: 'code', label: L('Code', '编码'), render: (r: any) => <b>{r.code}</b> }, { key: 'name', label: L('Name', '名称') }, { key: 'zone_type', label: L('Type', '类型'), render: (r: any) => <span className="tag">{r.zone_type}</span> }, { key: 'area_m2', label: L('Area', '面积'), num: true, render: (r: any) => fmtUnit(r.area_m2, 'm²', units, 0) }, { key: 'dev', label: L('Devices', '设备'), num: true, render: (r: any) => devices.data ? devices.data.rows.filter((x: any) => x.zone_code === r.code).length : '—' }]} />}</Async>
          </Panel>
          <Panel title={<span className="row"><ShieldAlert size={18} />{L('Control Mode & Safety', '控制模式与安全')}</span>}>
            <p className="dim" style={{ marginTop: 0, fontSize: 12.5 }}>{L('This software supervises the greenhouse. Field controllers and hard-wired safety circuits must keep protecting crops and people if this system is unavailable.', '本软件仅用于监控管理。即使本系统不可用，现场控制器与硬接线安全回路也必须持续保护作物与人员。')}</p>
            <div className="form-grid">
              <div className="field"><label>{L('Climate control mode', '环境控制模式')}</label><Select value={gh.control_mode} onChange={(v) => setConfirm({ body: { control_mode: v }, text: L('Switch climate control to ', '将环境控制切换为') + ML(v) + '?' })} options={['auto', 'manual', 'maintenance'].map((m) => ({ value: m, label: ML(m) }))} /></div>
              <div className="field"><label>{L('Irrigation mode', '灌溉模式')}</label><Select value={gh.irrigation_mode} onChange={(v) => setConfirm({ body: { irrigation_mode: v }, text: L('Switch irrigation to ', '将灌溉切换为') + ML(v) + '?' })} options={['auto', 'schedule', 'manual'].map((m) => ({ value: m, label: ML(m) }))} /></div>
              <div className="field full"><label>{L('Climate profile', '气候方案')}</label>{profiles.data ? <Select value={gh.climate_profile_id || ''} onChange={(v) => setConfirm({ body: { climate_profile_id: v ? Number(v) : null }, text: L('Apply this climate profile? Automation setpoints follow the profile.', '应用该气候方案？自动控制设定值将随之改变。') })} options={[{ value: '', label: '—' }].concat(profiles.data.rows.map((p: any) => ({ value: p.id, label: p.code + ' · ' + p.name + (p.is_verified ? '' : ' (' + L('unverified', '未校验') + ')') })))} /> : <span>{gh.profile_name || '—'}</span>}</div>
            </div>
            {!can('control:mode') && <p className="dim" style={{ fontSize: 12.5 }}>{L('You do not have permission to change modes.', '您无权更改模式。')}</p>}
            <div className="row wrap mt">
              {can('control:operate') && <Btn kind="danger" icon={<AlertOctagon size={16} />} onClick={() => setConfirm({ estop: true })}>{L('Irrigation E-Stop', '灌溉急停')}</Btn>}
              {can('devices:write') && <Btn size="sm" onClick={async () => { try { const r = await api('/simulation/greenhouses/' + gid + '/leak', { method: 'POST', body: { on: !leak } }); setLeak(r.leak); toast(r.leak ? L('Simulated leak started', '已开始模拟漏水') : L('Simulated leak stopped', '已停止模拟漏水'), 'info'); } catch (e) { toast((e as Error).message, 'error'); } }}><span className="src sim">SIM</span> {leak ? L('Stop leak test', '停止漏水测试') : L('Leak test', '漏水测试')}</Btn>}
            </div>
          </Panel>
        </div>
      </>}
      {confirm && !confirm.estop && <Confirm title={L('Confirm mode change', '确认模式变更')} message={confirm.text} onConfirm={() => setMode(confirm.body)} onClose={() => setConfirm(null)} />}
      {confirm && confirm.estop && <Confirm danger title={L('Irrigation Emergency Stop', '灌溉紧急停止')} confirmLabel={L('STOP IRRIGATION', '停止灌溉')} message={<p>{L('Aborts every running irrigation run in ', '将中止 ')}{gh && gh.code}{L(' and switches off fertigation pumps, irrigation pumps and valves. Climate actuators are not changed. Hard-wired E-stop circuits remain the primary safety device.', ' 内所有正在进行的灌溉，并关闭施肥泵、灌溉泵和电磁阀。环境执行器不受影响。硬接线急停回路仍是首要安全装置。')}</p>} onConfirm={async () => { await api('/greenhouses/' + gid + '/emergency-stop', { method: 'POST' }); toast(L('Emergency stop executed', '已执行紧急停止'), 'error'); ghs.reload(); devices.reload(true); }} onClose={() => setConfirm(null)} />}
    </>
  );
}
