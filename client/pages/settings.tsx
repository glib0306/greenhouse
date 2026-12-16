import React, { useEffect, useState } from 'react';
import dynamic from 'next/dynamic';
import { Save, Plus, Pencil, Unlock, ShieldCheck, Database, HardDriveDownload, RotateCcw, Server, CheckCircle2, XCircle, Trash2, Warehouse, ScanFace, LifeBuoy, Copy, Download } from 'lucide-react';
import { useApp, LANGS } from '../lib/app';
import { api, useApi } from '../lib/api';
import { num, dt } from '../lib/format';
import { Panel, Async, Pill, Btn, Table, Tabs, Toggle, Modal, Confirm, SearchBox, Pager, Select } from '../components/ui';
import { PlatformTab } from '../components/platform';
import { ResourceForm, FieldDef } from '../components/ResourceForm';
import { ValueLists, PestCatalog, SensorRanges } from '../components/CatalogSettings';
import { AppearanceControls } from '../components/AppearancePanel';
import { CrudPanel } from '../components/crud';
import { NetworkSyncTab } from '../components/netsync';
import { IRRIGATION_METHODS } from '../components/rootzone';
import { UpdatesPanel } from '../components/updates';

/** Organisation -> farm -> site (SRS GHM-001..003). Greenhouses and zones below belong to a site. */
function OrgFarmSites({ canWrite }: { canWrite: boolean }) {
  const { L } = useApp();
  const [tick, setTick] = useState(0); const bump = () => setTick((x) => x + 1);
  return <>
    <div className="grid" style={{ gridTemplateColumns: 'minmax(0,1fr) minmax(0,1.6fr)', alignItems: 'start', marginBottom: 14 }}>
      <CrudPanel title={L('Organizations', '组织')} path="/organizations" noun={L('organization', '组织')} canWrite={canWrite} onChanged={bump} refreshKey={tick}
        columns={[{ key: 'code', label: L('Code', '编码'), render: (r: any) => <b>{r.code}</b> }, { key: 'name', label: L('Name', '名称') }, { key: 'farms', label: L('Farms', '农场'), num: true }]}
        fields={[{ name: 'code', label: L('Code', '编码'), required: true }, { name: 'name', label: L('Name', '名称'), required: true }, { name: 'name_zh', label: L('Name (ZH)', '中文名') }]} />
      <CrudPanel title={L('Farms', '农场')} path="/farms" noun={L('farm', '农场')} canWrite={canWrite} onChanged={bump} refreshKey={tick} initial={{ status: 'active' }}
        columns={[{ key: 'code', label: L('Code', '编码'), render: (r: any) => <b>{r.code}</b> }, { key: 'name', label: L('Name', '名称') }, { key: 'org_name', label: L('Organization', '组织') },
          { key: 'country', label: L('Country / region', '国家 / 地区'), render: (r: any) => [r.country, r.region].filter(Boolean).join(' · ') || '—' }, { key: 'manager', label: L('Manager', '负责人'), render: (r: any) => r.manager || '—' },
          { key: 'sites', label: L('Sites', '场地'), num: true }, { key: 'greenhouses', label: L('Greenhouses', '温室'), num: true }, { key: 'status', label: L('Status', '状态'), render: (r: any) => <Pill status={r.status} /> }]}
        fields={[{ name: 'org_id', label: L('Organization', '组织'), type: 'select', required: true, optionsFrom: { path: '/organizations?pageSize=200', label: (r) => r.code + ' · ' + r.name } },
          { name: 'code', label: L('Code', '编码'), required: true }, { name: 'name', label: L('Name', '名称'), required: true }, { name: 'name_zh', label: L('Name (ZH)', '中文名') },
          { name: 'country', label: L('Country', '国家') }, { name: 'region', label: L('Region', '地区') }, { name: 'manager', label: L('Manager', '负责人') }, { name: 'area_ha', label: L('Area (ha)', '面积 (公顷)'), type: 'number' },
          { name: 'status', label: L('Status', '状态'), type: 'select', options: [{ value: 'active', label: L('Active', '启用') }, { value: 'inactive', label: L('Inactive', '停用') }] }, { name: 'notes', label: L('Notes', '备注'), type: 'textarea', full: true }]} />
    </div>
    <div style={{ marginBottom: 14 }}><CrudPanel title={L('Sites', '场地')} path="/sites" noun={L('site', '场地')} canWrite={canWrite} onChanged={bump} refreshKey={tick} initial={{ unit_system: 'metric', is_local: 1, timezone: 'UTC', currency: 'USD' }}
      columns={[{ key: 'code', label: L('Code', '编码'), render: (r: any) => <b>{r.code}</b> }, { key: 'name', label: L('Name', '名称') }, { key: 'farm_name', label: L('Farm', '农场'), render: (r: any) => r.farm_name || <span className="down">{L('No farm', '未分配农场')}</span> },
        { key: 'loc', label: L('Location', '位置'), render: (r: any) => [r.location, r.region, r.country].filter(Boolean).join(', ') }, { key: 'timezone', label: L('Time zone', '时区') },
        { key: 'currency', label: L('Currency', '货币') }, { key: 'unit_system', label: L('Units', '单位'), render: (r: any) => r.unit_system === 'imperial' ? L('Imperial', '英制') : L('Metric', '公制') }]}
      fields={[{ name: 'farm_id', label: L('Farm', '农场'), type: 'select', required: true, optionsFrom: { path: '/farms?pageSize=200', label: (r) => r.code + ' · ' + r.name } },
        { name: 'code', label: L('Code', '编码'), required: true }, { name: 'name', label: L('Name', '名称'), required: true }, { name: 'name_zh', label: L('Name (ZH)', '中文名') },
        { name: 'country', label: L('Country', '国家'), required: true }, { name: 'region', label: L('Region', '地区') }, { name: 'location', label: L('Town / address', '城镇 / 地址') },
        { name: 'latitude', label: L('Latitude', '纬度'), type: 'number' }, { name: 'longitude', label: L('Longitude', '经度'), type: 'number' },
        { name: 'timezone', label: L('Time zone (IANA, e.g. Asia/Shanghai)', '时区（IANA，如 Asia/Shanghai）'), required: true }, { name: 'currency', label: L('Currency (ISO 4217, e.g. CNY)', '货币（ISO 4217，如 CNY）'), required: true },
        { name: 'unit_system', label: L('Units', '单位'), type: 'select', options: [{ value: 'metric', label: L('Metric', '公制') }, { value: 'imperial', label: L('Imperial', '英制') }] },
        { name: 'climate_type', label: L('Climate type', '气候类型') }]} /></div>
  </>;
}

const DOMAINS = ['production', 'crops', 'inventory', 'quality', 'labor', 'greenhouse', 'devices', 'climate', 'irrigation', 'maintenance', 'alarms', 'reports', 'analytics', 'sales', 'purchasing', 'finance', 'hr', 'compliance', 'ai', 'scouting', 'settings', 'users'];
const SPECIAL = ['alarms:ack', 'control:operate', 'control:mode', 'system:backup', 'compliance:approve'];

/** Edit a group of settings keys as a form; only whitelisted keys are accepted by the server. */
const OUT_DEF: Record<string, number | boolean> = { mean: 8.5, amplitude: 16, coldest_doy: 15, diurnal: 5, humidity: 65, daylen_amp: 2.7, lux_winter: 35000, lux_summer: 85000, snow: true };
const OUT_FIELDS: [string, string, string, number, number, string, string][] = [
  ['mean', 'Annual mean temperature (°C)', '年平均气温 (°C)', -30, 40, 'Average of the whole year.', '全年平均值。'],
  ['amplitude', 'Seasonal swing (± °C)', '季节变幅 (± °C)', 0, 40, 'Coldest day = mean − swing, warmest = mean + swing.', '最冷日 = 平均 − 变幅，最热日 = 平均 + 变幅。'],
  ['coldest_doy', 'Coldest day of the year (1–366)', '最冷日（一年中第几天）', 1, 366, 'e.g. 15 = 15 January.', '例如 15 = 1月15日。'],
  ['diurnal', 'Day–night swing (± °C)', '昼夜温差 (± °C)', 0, 25, 'Warmest about 14:00, coldest about 02:00.', '约 14:00 最热，约 02:00 最冷。'],
  ['humidity', 'Outdoor humidity (%)', '室外湿度 (%)', 5, 100, '', ''],
  ['daylen_amp', 'Day-length swing (± h around 12 h)', '日长变幅（12 小时 ± 小时）', 0, 12, '', ''],
  ['lux_winter', 'Midday light in winter (lx)', '冬季正午光照 (lx)', 0, 150000, '', ''],
  ['lux_summer', 'Midday light in summer (lx)', '夏季正午光照 (lx)', 0, 150000, 'Must not be below the winter value.', '不得低于冬季值。']
];
function doyOf(d: Date) { return Math.floor((d.getTime() - new Date(d.getFullYear(), 0, 0).getTime()) / 86400000); }

/** Outdoor climate model for the simulator, as labelled fields with ranges and a preview of what it produces. */
function OutdoorModel({ value, onSaved }: { value: string; onSaved: () => void }) {
  const { L, can, toast } = useApp();
  const w = can('settings:write');
  const parse = (): any => { let o: any = {}; try { o = JSON.parse(value || '{}') || {}; } catch (e) { o = {}; } const r: any = {}; Object.keys(OUT_DEF).forEach((k) => { r[k] = o[k] === undefined ? OUT_DEF[k] : o[k]; }); return r; };
  const [v, setV] = useState<any>(parse); const [busy, setBusy] = useState(false);
  useEffect(() => { setV(parse()); }, [value]);
  const n = (k: string) => Number(v[k]);
  const errs = OUT_FIELDS.filter((f) => !(v[f[0]] !== '' && isFinite(n(f[0])) && n(f[0]) >= f[3] && n(f[0]) <= f[4])).map((f) => f[0]);
  if (!errs.length && n('lux_summer') < n('lux_winter')) errs.push('lux_summer');
  const today = new Date(); const ph = 2 * Math.PI * (doyOf(today) - n('coldest_doy')) / 365;
  const seasonal = n('mean') - n('amplitude') * Math.cos(ph);
  const dayLen = 12 - n('daylen_amp') * Math.cos(ph);
  const save = async () => {
    if (errs.length) { toast(L('Check the highlighted fields', '请检查标红的字段'), 'error'); return; }
    setBusy(true);
    try {
      const body: any = {}; OUT_FIELDS.forEach((f) => { body[f[0]] = n(f[0]); }); body.snow = !!v.snow;
      await api('/settings', { method: 'PUT', body: { 'sim.outdoor': JSON.stringify(body) } });
      toast(L('Outdoor model saved; the simulator uses it from the next tick', '室外模型已保存；仿真器将在下一周期使用'), 'success'); onSaved();
    } catch (e) { toast((e as Error).message, 'error'); } finally { setBusy(false); }
  };
  return <>
    <div className="form-grid">{OUT_FIELDS.map((f) => <div className="field" key={f[0]}><label>{L(f[1], f[2])}</label>
      <input className={'input' + (errs.indexOf(f[0]) >= 0 ? ' invalid' : '')} style={errs.indexOf(f[0]) >= 0 ? { borderColor: 'var(--critical)' } : undefined} disabled={!w} type="number" step="any" min={f[3]} max={f[4]} value={v[f[0]]} onChange={(e) => setV(Object.assign({}, v, { [f[0]]: e.target.value }))} />
      <span className="hint">{L('Range', '范围') + ' ' + f[3] + ' – ' + f[4] + (f[5] ? ' · ' + L(f[5], f[6]) : '')}</span></div>)}
      <div className="field"><label>{L('Snow in winter', '冬季降雪')}</label><Toggle on={!!v.snow} disabled={!w} onChange={(b) => setV(Object.assign({}, v, { snow: b }))} label={L('Snow in winter', '冬季降雪')} /><span className="hint">{L('Builds snow load on the roof below 0 °C.', '低于 0 °C 时屋面积雪。')}</span></div>
    </div>
    {!errs.length && <p className="dim" style={{ fontSize: 12.5 }}>{L('Preview', '预览')}: {L('coldest day', '最冷日')} {(n('mean') - n('amplitude')).toFixed(1)} °C, {L('warmest day', '最热日')} {(n('mean') + n('amplitude')).toFixed(1)} °C; {L('today', '今天')} {(seasonal - n('diurnal')).toFixed(1)} … {(seasonal + n('diurnal')).toFixed(1)} °C, {L('day length', '日长')} {dayLen.toFixed(1)} h.</p>}
    {w && <div className="row mt"><Btn kind="primary" busy={busy} icon={<Save size={15} />} onClick={save}>{L('Save', '保存')}</Btn><Btn onClick={() => setV(Object.assign({}, OUT_DEF))}>{L('Defaults', '默认值')}</Btn></div>}
  </>;
}

/** Clocks of the greenhouses: site time zone, site time and the clock their time-of-day control follows (control.clock). */
function SiteClocks({ mode }: { mode: string }) {
  const { L } = useApp();
  const q = useApi<any>('/cps/clock?m=' + (mode || 'server'));
  const utc = (m: number) => 'UTC' + (m >= 0 ? '+' : '−') + Math.floor(Math.abs(m) / 60) + (Math.abs(m) % 60 ? ':' + String(Math.abs(m) % 60).padStart(2, '0') : '');
  return <Panel title={L('Site Clocks', '场区时钟')} style={{ marginTop: 16 }}><Async q={q}>{(c: any) => <>
    <p className="dim" style={{ marginTop: 0, fontSize: 12.5 }}>{L('Server time zone', '服务器时区')}: <b>{c.server_tz}</b> ({utc(c.server_offset_min)}), {c.server_time.slice(11, 16)}. {c.mode === 'site'
      ? L("Lighting window, day/night strategy, daily light integral and irrigation start times follow each greenhouse's site clock.", '补光窗口、昼夜策略、日累计光照和灌溉开始时间按各温室所在场区的时钟运行。')
      : L('Time-of-day control follows the server clock.', '按时段的控制按服务器时钟运行。')}</p>
    {c.mode !== 'site' && c.greenhouses.some((g: any) => g.differs) && <p style={{ fontSize: 12.5, color: 'var(--warning, #b45309)' }}>{L("Some sites are in another time zone than the server, so their lights and irrigation run on server time. Choose \"Site clock\" above, or set the server to the site's time zone.", '部分场区与服务器不在同一时区，其补光和灌溉按服务器时间运行。请在上方选择“场区时钟”，或将服务器设为场区时区。')}</p>}
    <Table rows={c.greenhouses} columns={[{ key: 'code', label: L('Greenhouse', '温室') }, { key: 'site_code', label: L('Site', '场区'), render: (g: any) => g.site_code || '—' },
      { key: 'timezone', label: L('Time zone', '时区'), render: (g: any) => g.timezone || '—' },
      { key: 'site_time', label: L('Site time', '场区时间'), render: (g: any) => g.site_time.slice(11, 16) + ' (' + utc(g.offset_min) + ')' },
      { key: 'control_clock', label: L('Control follows', '控制时钟'), render: (g: any) => <Pill status={g.control_clock === 'site' ? 'good' : g.differs ? 'watch' : 'no_bom'} label={g.control_clock === 'site' ? L('Site clock', '场区时钟') : L('Server clock', '服务器时钟')} /> }]} />
  </>}</Async></Panel>;
}

function SettingsForm({ all, keys, onSaved }: { all: any; keys: { k: string; label: string; type?: 'bool' | 'number' | 'text' | 'json' | 'select'; hint?: string; options?: { value: string; label: string }[] }[]; onSaved: () => void }) {
  const { L, can, toast } = useApp();
  const [v, setV] = useState<any>({}); const [busy, setBusy] = useState(false);
  useEffect(() => { const o: any = {}; keys.forEach((x) => { o[x.k] = all[x.k] === undefined ? '' : all[x.k]; }); setV(o); }, [all]);
  const w = can('settings:write');
  const save = async () => { setBusy(true); try { const body: any = {}; keys.forEach((x) => { if (String(v[x.k]) !== String(all[x.k] === undefined ? '' : all[x.k])) body[x.k] = v[x.k]; }); if (!Object.keys(body).length) { toast(L('No changes', '无更改'), 'info'); return; } await api('/settings', { method: 'PUT', body }); toast(L('Settings saved', '设置已保存'), 'success'); onSaved(); } catch (e) { toast((e as Error).message, 'error'); } finally { setBusy(false); } };
  return <>
    <div className="form-grid">{keys.map((x) => <div className={'field' + (x.type === 'json' ? ' full' : '')} key={x.k}><label>{x.label}</label>
      {x.type === 'bool' ? <Toggle on={v[x.k] === 'true'} disabled={!w} onChange={(b) => setV(Object.assign({}, v, { [x.k]: b ? 'true' : 'false' }))} label={x.label} />
        : x.type === 'json' ? <textarea className="input" rows={4} disabled={!w} value={v[x.k] || ''} onChange={(e) => setV(Object.assign({}, v, { [x.k]: e.target.value }))} style={{ fontFamily: 'monospace', fontSize: 12.5 }} />
        : x.type === 'select' ? <select className="input" disabled={!w} value={v[x.k] || ''} onChange={(e) => setV(Object.assign({}, v, { [x.k]: e.target.value }))}>{(x.options || []).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select>
        : <input className="input" disabled={!w} type={x.type === 'number' ? 'number' : 'text'} step="any" value={v[x.k] || ''} onChange={(e) => setV(Object.assign({}, v, { [x.k]: e.target.value }))} />}
      {x.hint && <span className="hint">{x.hint}</span>}</div>)}</div>
    {w && <div className="row mt"><Btn kind="primary" busy={busy} icon={<Save size={15} />} onClick={save}>{L('Save', '保存')}</Btn></div>}
  </>;
}

const FaceCapture = dynamic(() => import('../components/FaceCapture'), { ssr: false });

/** The signed-in user's own face template: enrol (after a password check), re-enrol or remove. */
function MyFace() {
  const { L, toast } = useApp();
  const q = useApi<any>('/auth/face');
  const [step, setStep] = useState<'idle' | 'password' | 'capture'>('idle');
  const [pw, setPw] = useState(''); const [busy, setBusy] = useState(false); const [del, setDel] = useState(false); const [attempt, setAttempt] = useState(0);
  const enrol = async (samples: number[][]) => {
    setBusy(true);
    try { await api('/auth/face/enroll', { method: 'POST', body: { password: pw, samples } }); toast(L('Face enrolled. You can now sign in with your face.', '人脸已录入，现在可以使用人脸登录。'), 'success'); setStep('idle'); setPw(''); q.reload(true); }
    catch (e) { toast((e as Error).message, 'error'); if ((e as any).code === 'invalid_password') { setStep('password'); } else setAttempt((n) => n + 1); }
    finally { setBusy(false); }
  };
  return <Async q={q}>{(f) => <>
    <div className="list-row">{f.enrolled ? <CheckCircle2 size={16} color="var(--good)" /> : <XCircle size={16} color="var(--text-3)" />}
      <span style={{ flex: 1 }}>{f.enrolled ? L('Your face is enrolled', '已录入您的人脸') + ' · ' + dt(f.enrolled_at) : L('No face enrolled', '尚未录入人脸')}</span>
      {!f.enabled && <Pill status="inactive" label={L('Face sign-in switched off', '人脸登录已关闭')} />}
    </div>
    {step === 'idle' && <div className="row mt">
      <Btn kind="primary" icon={<ScanFace size={15} />} onClick={() => setStep('password')}>{f.enrolled ? L('Enrol again', '重新录入') : L('Enrol my face', '录入我的人脸')}</Btn>
      {f.enrolled && <Btn icon={<Trash2 size={15} />} onClick={() => setDel(true)}>{L('Remove my face data', '删除我的人脸数据')}</Btn>}
    </div>}
    {step === 'password' && <div className="mt" style={{ maxWidth: 360 }}>
      <div className="field"><label>{L('Confirm with your current password', '请输入当前密码确认')}</label><input className="input" type="password" autoFocus value={pw} onChange={(e) => setPw(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && pw) setStep('capture'); }} /></div>
      <div className="row mt"><Btn onClick={() => { setStep('idle'); setPw(''); }}>{L('Cancel', '取消')}</Btn><Btn kind="primary" disabled={!pw} onClick={() => setStep('capture')}>{L('Continue', '继续')}</Btn></div>
    </div>}
    {step === 'capture' && <div className="mt" style={{ maxWidth: 420 }}>
      <p className="dim" style={{ marginTop: 0, fontSize: 13 }}>{L('Look straight at the camera in good light, blink once and hold still. Five samples are taken.', '请在光线充足处正对摄像头，眨一下眼并保持不动。将采集五个样本。')}</p>
      <FaceCapture key={attempt} mode="enroll" busy={busy} onDone={enrol} />
      <div className="row mt"><Btn onClick={() => { setStep('idle'); setPw(''); }}>{L('Cancel', '取消')}</Btn></div>
    </div>}
    {del && <Confirm danger title={L('Remove face data', '删除人脸数据')} message={L('Delete your face template? You will sign in with your password only.', '删除您的人脸模板？之后只能使用密码登录。')} onConfirm={async () => { await api('/auth/face', { method: 'DELETE' }); toast(L('Face data removed', '人脸数据已删除'), 'success'); q.reload(true); }} onClose={() => setDel(false)} />}
  </>}</Async>;
}

/** One-time recovery codes for the "Forgot password?" form. Creating a new set needs the current password and replaces the old set. */
function MyRecovery() {
  const { L, toast, user } = useApp();
  const q = useApi<any>('/auth/recovery');
  const [step, setStep] = useState<'idle' | 'password'>('idle');
  const [pw, setPw] = useState(''); const [busy, setBusy] = useState(false); const [codes, setCodes] = useState<string[] | null>(null);
  const create = async () => {
    setBusy(true);
    try { const r = await api<any>('/auth/recovery/generate', { method: 'POST', body: { password: pw } }); setCodes(r.codes); setStep('idle'); setPw(''); q.reload(true); }
    catch (e) { toast((e as Error).message, 'error'); } finally { setBusy(false); }
  };
  const text = () => 'Greenhouse IIMS - recovery codes for ' + (user ? user.username : '') + '\nCreated ' + new Date().toLocaleString() + '\nEach code works once (Sign-in page -> Forgot password?).\n\n' + (codes || []).join('\n') + '\n';
  const copy = () => { navigator.clipboard.writeText(text()).then(() => toast(L('Codes copied', '已复制恢复码'), 'success'), () => toast(L('Copy failed - write the codes down', '复制失败，请手动抄写'), 'error')); };
  const download = () => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text()], { type: 'text/plain' })); a.download = 'greenhouse-recovery-codes-' + (user ? user.username : 'user') + '.txt'; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000); };
  return <Async q={q}>{(r) => <>
    <div className="list-row">{r.remaining > 2 ? <CheckCircle2 size={16} color="var(--good)" /> : <XCircle size={16} color={r.total ? 'var(--warn)' : 'var(--text-3)'} />}
      <span style={{ flex: 1 }}>{r.total ? L(r.remaining + ' of ' + r.total + ' codes unused', '剩余 ' + r.remaining + ' / ' + r.total + ' 个未使用') + ' · ' + dt(r.created_at) : L('No recovery codes yet', '尚未生成恢复码')}</span>
    </div>
    {step === 'idle' && !codes && <div className="row mt"><Btn kind="primary" icon={<LifeBuoy size={15} />} onClick={() => setStep('password')}>{r.total ? L('Create new codes', '重新生成恢复码') : L('Create recovery codes', '生成恢复码')}</Btn></div>}
    {step === 'password' && <div className="mt" style={{ maxWidth: 360 }}>
      <div className="field"><label>{L('Confirm with your current password', '请输入当前密码确认')}</label><input className="input" type="password" autoFocus value={pw} onChange={(e) => setPw(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && pw) create(); }} /></div>
      {r.total > 0 && <p className="dim" style={{ fontSize: 12.5 }}>{L('Your current codes will stop working.', '现有恢复码将失效。')}</p>}
      <div className="row mt"><Btn onClick={() => { setStep('idle'); setPw(''); }}>{L('Cancel', '取消')}</Btn><Btn kind="primary" busy={busy} disabled={!pw} onClick={create}>{L('Create', '生成')}</Btn></div>
    </div>}
    {codes && <div className="mt">
      <div className="warn-note">{L('Save these codes now: print them, download them or write them down and keep them somewhere safe, away from this PC. They are not shown again.', '请立即保存这些恢复码：打印、下载或抄写，并妥善保管（不要放在本机）。它们不会再次显示。')}</div>
      <div className="rec-codes">{codes.map((c) => <code key={c}>{c}</code>)}</div>
      <div className="row mt"><Btn icon={<Copy size={15} />} onClick={copy}>{L('Copy', '复制')}</Btn><Btn icon={<Download size={15} />} onClick={download}>{L('Download .txt', '下载 .txt')}</Btn><div className="spacer" /><Btn kind="primary" onClick={() => setCodes(null)}>{L('I have saved them', '我已保存')}</Btn></div>
    </div>}
  </>}</Async>;
}

function RoleEditor({ role, onClose, onSaved }: { role: any; onClose: () => void; onSaved: () => void }) {
  const { L, toast } = useApp();
  const [perms, setPerms] = useState<string[]>(role.permissions.slice()); const [busy, setBusy] = useState(false);
  const has = (p: string) => perms.indexOf(p) >= 0;
  const toggle = (p: string) => setPerms(has(p) ? perms.filter((x) => x !== p) : perms.concat([p]));
  const save = async () => { setBusy(true); try { await api('/roles/' + role.id + '/permissions', { method: 'PUT', body: { permissions: perms } }); toast(L('Permissions saved', '权限已保存'), 'success'); onSaved(); onClose(); } catch (e) { toast((e as Error).message, 'error'); } finally { setBusy(false); } };
  return <Modal title={L('Permissions — ', '权限 — ') + role.name} onClose={onClose} footer={<><Btn onClick={onClose}>{L('Cancel', '取消')}</Btn><Btn kind="primary" busy={busy} onClick={save}>{L('Save', '保存')}</Btn></>}>
    <table className="tbl"><thead><tr><th>{L('Area', '模块')}</th><th>{L('Read', '读取')}</th><th>{L('Write', '写入')}</th><th>{L('All', '全部')}</th></tr></thead>
      <tbody>{DOMAINS.map((dm) => <tr key={dm}><td>{dm}</td>{['read', 'write', '*'].map((a) => <td key={a}><input type="checkbox" checked={has(dm + ':' + a)} onChange={() => toggle(dm + ':' + a)} aria-label={dm + ':' + a} /></td>)}</tr>)}</tbody></table>
    <h4 style={{ margin: '14px 0 6px' }}>{L('Operational rights', '操作权限')}</h4>
    {SPECIAL.map((p) => <label key={p} className="row" style={{ padding: '4px 0' }}><input type="checkbox" checked={has(p)} onChange={() => toggle(p)} />{p}</label>)}
  </Modal>;
}

export default function Settings() {
  const { L, lang, can, user, toast } = useApp();
  const [tab, setTab] = useState('general');
  const st = useApi<any>('/settings');
  const info = useApi<any>(tab === 'system' ? '/system/info' : null);
  const users = useApi<any>(tab === 'users' && can('users:read') ? '/users' : null);
  const roles = useApi<any>(tab === 'users' && can('users:read') ? '/roles' : null);
  const backups = useApi<any>(tab === 'backup' && can('system:backup') ? '/backups' : null);
  const schema = useApi<any>(tab === 'backup' ? '/system/schema' : null);
  const [auditSearch, setAuditSearch] = useState(''); const [auditPage, setAuditPage] = useState(1);
  const audit = useApi<any>(tab === 'audit' ? '/audit-logs?pageSize=25&page=' + auditPage + '&search=' + encodeURIComponent(auditSearch) : null);
  const ghq = useApi<any>(tab === 'facility' ? '/greenhouses?pageSize=100' : null);
  const zq = useApi<any>(tab === 'facility' ? '/zones?pageSize=300' : null);
  const [userForm, setUserForm] = useState<any>(null); const [roleEdit, setRoleEdit] = useState<any>(null);
  const [restore, setRestore] = useState<any>(null); const [confirmText, setConfirmText] = useState(''); const [busy, setBusy] = useState(false);
  const [clean, setClean] = useState(false); const [keyView, setKeyView] = useState<any>(null); const [fac, setFac] = useState<{ kind: string; v: any } | null>(null);

  const userFields: FieldDef[] = [
    { name: 'username', label: L('Username', '用户名'), required: true, showIf: (v) => !v.id }, { name: 'display_name', label: L('Display name', '显示名称'), required: true },
    { name: 'role_id', label: L('Role', '角色'), type: 'select', required: true, optionsFrom: { path: '/roles', label: (r) => r.name } },
    { name: 'site_id', label: L('Site', '场地'), type: 'select', optionsFrom: { path: '/sites?pageSize=200', label: (r) => r.code + ' · ' + r.name } },
    { name: 'access_scope', label: L('Sees greenhouses of', '可见温室范围'), type: 'select', options: [{ value: 'site', label: L('Their site', '本场地') }, { value: 'farm', label: L("All sites of the site's farm", '所属农场的全部场地') }, { value: 'all', label: L('All sites', '全部场地') }], hint: L('Administrators, organization administrators and auditors always see every site. Requests for a greenhouse outside the scope are refused.', '超级管理员、组织管理员和审计员始终可见全部场地。超出范围的温室请求将被拒绝。') },
    { name: 'language', label: L('Language', '语言'), type: 'select', required: true, showIf: (v) => !v.id, options: LANGS },
    { name: 'password', label: L('Password', '密码'), required: false, hint: L('At least 8 characters with letters and digits. Leave blank to keep the current password.', '至少8位，含字母与数字。留空则不修改。') },
    { name: 'is_active', label: L('Active', '启用'), type: 'bool', showIf: (v) => !!v.id }
  ];
  const ghFields: FieldDef[] = [
    { name: 'site_id', label: L('Site', '场地'), type: 'select', required: true, optionsFrom: { path: '/sites', label: (r) => r.code + ' · ' + r.name } },
    { name: 'code', label: L('Code', '编码'), required: true }, { name: 'name', label: L('Name', '名称'), required: true }, { name: 'name_zh', label: L('Name (ZH)', '中文名') }, { name: 'structure_type', label: L('Structure', '结构') },
    { name: 'length_m', label: L('Length (m)', '长 (m)'), type: 'number' }, { name: 'width_m', label: L('Width (m)', '宽 (m)'), type: 'number' }, { name: 'height_m', label: L('Height (m)', '高 (m)'), type: 'number' }, { name: 'area_m2', label: L('Area (m²)', '面积 (m²)'), type: 'number' },
    { name: 'snow_load_limit_kpa', label: L('Snow-load limit (kPa)', '雪荷载限值 (kPa)'), type: 'number', hint: L('Must come from the structural design documents.', '须取自结构设计文件。') }
  ];
  const zoneFields: FieldDef[] = [
    { name: 'greenhouse_id', label: L('Greenhouse', '温室'), type: 'select', required: true, optionsFrom: { path: '/greenhouses?pageSize=100', label: (r) => r.code } },
    { name: 'code', label: L('Code', '编码'), required: true }, { name: 'name', label: L('Name', '名称'), required: true },
    { name: 'zone_type', label: L('Type', '类型'), type: 'select', required: true, options: ['production', 'nursery', 'storage', 'equipment', 'irrigation', 'climate'].map((x) => ({ value: x, label: x })) }, { name: 'area_m2', label: L('Area (m²)', '面积 (m²)'), type: 'number' },
    { name: 'x_m', label: L('Floor plan: from x (m)', '平面图：起点 x (m)'), type: 'number', hint: L('Metres from the greenhouse corner along its length; empty = not on the plan', '沿温室长度方向距角点的米数；留空 = 不在平面图上') }, { name: 'y_m', label: L('Floor plan: from y (m)', '平面图：起点 y (m)'), type: 'number' },
    { name: 'length_m', label: L('Zone length (m)', '区域长度 (m)'), type: 'number' }, { name: 'width_m', label: L('Zone width (m)', '区域宽度 (m)'), type: 'number' },
    { name: 'irrigation_method', label: L('Irrigation method', '灌溉方式'), type: 'select', options: [{ value: '', label: '—' }].concat(Object.keys(IRRIGATION_METHODS).map((k) => ({ value: k, label: lang === 'zh' ? IRRIGATION_METHODS[k][1] : IRRIGATION_METHODS[k][0] }))) }
  ];
  const doRestore = async () => {
    setBusy(true);
    try { const r = await api('/backups/restore', { method: 'POST', body: { file_name: restore.file_name, confirm: confirmText } }); toast(L('Restored ', '已恢复 ') + r.restored + L('. Safety backup: ', '。安全备份：') + r.safety_backup, 'success'); setRestore(null); setConfirmText(''); backups.reload(); }
    catch (e) { toast((e as Error).message, 'error'); } finally { setBusy(false); }
  };
  const tabs = [{ key: 'general', label: L('General', '常规') }, { key: 'appearance', label: L('Appearance', '外观') }, { key: 'face', label: L('Sign-in & Recovery', '登录与恢复') }, { key: 'facility', label: L('Facilities', '设施') }, { key: 'costs', label: L('Costs & Budgets', '成本与预算') }, { key: 'energy', label: L('Light, Energy & Vision', '光照、能源与视觉') }, { key: 'catalogs', label: L('Catalogues', '目录') }, { key: 'simulation', label: L('Simulation', '仿真') }]
    .concat(can('users:read') ? [{ key: 'users', label: L('Users & Roles', '用户与角色') }] : [])
    .concat(can('system:backup') ? [{ key: 'backup', label: L('Backup & Restore', '备份与恢复') }] : [])
    .concat(can('settings:read') ? [{ key: 'network', label: L('Network & Sync', '网络与同步') }, { key: 'platform', label: L('Platform', '平台') }] : [])
    .concat([{ key: 'system', label: L('System Info', '系统信息') }, { key: 'audit', label: L('Audit Log', '审计日志') }]);
  const SVC: Record<string, [string, string]> = { api: ['API service', 'API 服务'], database: ['Database', '数据库'], device_communication: ['Device communication', '设备通信'], simulator: ['Simulator', '仿真器'], live_stream: ['Live stream', '实时推送'], analytics: ['Python analytics', 'Python 分析'] };

  return (
    <>
      <div className="page-head"><h1 className="page-title">{L('Settings', '系统设置')}</h1></div>
      <Tabs value={tab} onChange={setTab} tabs={tabs} />
      {tab === 'general' && <Async q={st}>{(s) => <Panel title={L('General Settings', '常规设置')}><SettingsForm all={s} onSaved={() => st.reload(true)} keys={[
        { k: 'system.name', label: L('System name', '系统名称') }, { k: 'system.timezone', label: L('Time zone', '时区') },
        { k: 'system.date_format', label: L('Date format', '日期格式'), type: 'select', options: ['YYYY-MM-DD', 'DD/MM/YYYY', 'MM/DD/YYYY'].map((x) => ({ value: x, label: x })) },
        { k: 'retention.days', label: L('Sensor data retention (days, ≥30)', '传感器数据保留天数（≥30）'), type: 'number' },
        { k: 'backup.auto', label: L('Automatic daily backup', '每日自动备份'), type: 'bool' }, { k: 'backup.time', label: L('Backup time (HH:MM)', '备份时间 (HH:MM)') },
        { k: 'notify.alarm', label: L('Alarm notifications (in-app)', '报警通知（应用内）'), type: 'bool' }, { k: 'notify.system_log', label: L('Record system log', '记录系统日志'), type: 'bool' }
      ]} /></Panel>}</Async>}
      {tab === 'face' && <div className="grid" style={{ gridTemplateColumns: 'minmax(0,1.2fr) minmax(0,1fr)', alignItems: 'start' }}>
        <div style={{ display: 'grid', gap: 16 }}>
          <Panel title={<span className="row"><LifeBuoy size={17} />{L('My Recovery Codes', '我的恢复码')}</span>}><MyRecovery /></Panel>
          <Panel title={<span className="row"><ScanFace size={17} />{L('My Face Sign-in', '我的人脸登录')}</span>}><MyFace /></Panel>
        </div>
        <Panel title={L('How it works', '工作原理')}>
          <h4 style={{ margin: '0 0 6px' }}>{L('Forgot password', '忘记密码')}</h4>
          <ul className="dim" style={{ margin: '0 0 12px', paddingLeft: 18, fontSize: 13, lineHeight: 1.6 }}>
            <li>{L('The system works offline, so there is no e-mail reset. Instead, create recovery codes here and keep them safe. On the sign-in page, "Forgot password?" takes your username, one code and a new password.', '系统离线运行，无法通过邮件重置。请在此生成恢复码并妥善保管。在登录页点击“忘记密码？”，输入用户名、一个恢复码和新密码即可。')}</li>
            <li>{L('Each code works once. Only a hash of each code is stored. Creating a new set cancels the old one.', '每个恢复码只能使用一次，服务器只保存其哈希值。重新生成会使旧恢复码失效。')}</li>
            <li>{L('No code? An administrator sets a new password under Users & Roles. If no administrator can sign in, run on the server PC: npm run user:reset-password -- <username>', '没有恢复码？请管理员在“用户与角色”中设置新密码。若没有管理员能登录，请在服务器电脑上运行：npm run user:reset-password -- <用户名>')}</li>
          </ul>
          <h4 style={{ margin: '0 0 6px' }}>{L('Face sign-in', '人脸登录')}</h4>
          <ul className="dim" style={{ margin: 0, paddingLeft: 18, fontSize: 13, lineHeight: 1.6 }}>
            <li>{L('The camera image is analysed on this computer; only a 128-value face template is sent to and stored on the server. No photo is kept.', '摄像头图像在本机分析，仅向服务器发送并保存128维人脸模板，不保存照片。')}</li>
            <li>{L('Enrolment needs your current password and five samples. A blink is required, which stops a printed photo from being used.', '录入需要当前密码和五个样本，并要求眨眼，以防止使用打印照片。')}</li>
            <li>{L('Sign-in is refused unless one enrolled person matches clearly better than everyone else. Password sign-in always remains available.', '只有当某一位已录入用户明显匹配时才允许登录。密码登录始终可用。')}</li>
            <li>{L('Face recognition is a convenience, not strong security: a video or mask of a person may defeat it. Administrators can switch it off below.', '人脸识别是便捷手段而非强安全措施：视频或面具可能骗过它。管理员可在下方关闭。')}</li>
            <li>{L('The camera works on this computer (http://127.0.0.1) and over HTTPS; other PCs on plain HTTP must use the password.', '摄像头可在本机 (http://127.0.0.1) 或 HTTPS 下使用；通过普通 HTTP 访问的其他电脑须使用密码。')}</li>
          </ul>
          {can('settings:write') && <Async q={st}>{(s) => <div className="mt"><SettingsForm all={Object.assign({ 'auth.face_login': 'true' }, s)} onSaved={() => st.reload(true)} keys={[{ k: 'auth.face_login', label: L('Allow face sign-in (all users)', '允许人脸登录（全部用户）'), type: 'bool' }]} /></div>}</Async>}
        </Panel>
      </div>}
      {tab === 'network' && <NetworkSyncTab />}
      {tab === 'platform' && <PlatformTab />}
      {tab === 'facility' && <OrgFarmSites canWrite={can('settings:write')} />}
      {tab === 'facility' && <div className="grid" style={{ gridTemplateColumns: 'minmax(0,1fr) minmax(0,1fr)', alignItems: 'start' }}>
        <Panel title={<span className="row"><Warehouse size={17} />{L('Greenhouses', '温室')}</span>} right={can('greenhouse:write') && <Btn size="sm" icon={<Plus size={14} />} onClick={() => setFac({ kind: 'gh', v: { site_id: 1, length_m: 80, width_m: 40, height_m: 6, area_m2: 3200 } })}>{L('Add', '新增')}</Btn>}>
          <Async q={ghq}>{(g) => <Table rows={g.rows} columns={[{ key: 'code', label: L('Code', '编码'), render: (r: any) => <b>{r.code}</b> }, { key: 'name', label: L('Name', '名称') }, { key: 'site_name', label: L('Site', '场地') }, { key: 'dim', label: L('L×W×H (m)', '长×宽×高 (m)'), render: (r: any) => num(r.length_m) + '×' + num(r.width_m) + '×' + num(r.height_m) }, { key: 'area_m2', label: L('Area m²', '面积 m²'), num: true, render: (r: any) => num(r.area_m2) }, { key: 'a', label: '', render: (r: any) => can('greenhouse:write') && <button className="act" onClick={() => setFac({ kind: 'gh', v: r })} title={L('Edit', '编辑')}><Pencil size={15} /></button> }]} />}</Async>
        </Panel>
        <Panel title={L('Zones', '区域')} right={can('greenhouse:write') && <Btn size="sm" icon={<Plus size={14} />} onClick={() => setFac({ kind: 'zone', v: { zone_type: 'production' } })}>{L('Add', '新增')}</Btn>}>
          <Async q={zq}>{(z) => <Table rows={z.rows} columns={[{ key: 'greenhouse_code', label: L('Greenhouse', '温室') }, { key: 'code', label: L('Code', '编码'), render: (r: any) => <b>{r.code}</b> }, { key: 'name', label: L('Name', '名称') }, { key: 'zone_type', label: L('Type', '类型'), render: (r: any) => <span className="tag">{r.zone_type}</span> }, { key: 'area_m2', label: L('Area m²', '面积 m²'), num: true, render: (r: any) => num(r.area_m2) }, { key: 'a', label: '', render: (r: any) => can('greenhouse:write') && <button className="act" onClick={() => setFac({ kind: 'zone', v: r })} title={L('Edit', '编辑')}><Pencil size={15} /></button> }]} />}</Async>
        </Panel>
      </div>}
      {tab === 'costs' && <Async q={st}>{(s) => <Panel title={L('Cost Rates, Budgets & Carbon', '成本单价、预算与碳排放')}><SettingsForm all={s} onSaved={() => st.reload(true)} keys={[
        { k: 'cost.electricity_per_kwh', label: L('Electricity (CNY/kWh)', '电价 (元/kWh)'), type: 'number' }, { k: 'cost.heating_per_kwh', label: L('Heating (CNY/kWh)', '供暖 (元/kWh)'), type: 'number' },
        { k: 'cost.water_per_m3', label: L('Water (CNY/m³)', '水价 (元/m³)'), type: 'number' },
        { k: 'budget.water_l_per_day', label: L('Water budget (L/day, all greenhouses)', '用水预算 (L/天，全部温室)'), type: 'number' }, { k: 'budget.energy_kwh_per_day', label: L('Energy budget (kWh/day)', '能耗预算 (kWh/天)'), type: 'number' },
        { k: 'budget.nutrient_l_per_day', label: L('Nutrient budget (L/day)', '营养液预算 (L/天)'), type: 'number' }, { k: 'budget.quality_target', label: L('Quality target (%)', '合格率目标 (%)'), type: 'number' },
        { k: 'carbon.kg_per_kwh', label: L('Grid emission factor (kg CO₂/kWh)', '电网排放因子 (kg CO₂/kWh)'), type: 'number', hint: L('Placeholder value — replace with the officially published factor for your regional grid.', '占位值 — 请替换为官方发布的本地区电网排放因子。') }
      ]} /></Panel>}</Async>}
      {tab === 'costs' && <Async q={st}>{(s) => <Panel title={L('ERP Defaults (Sales, Purchasing, Payroll)', 'ERP 默认值（销售、采购、薪资）')} style={{ marginTop: 16 }}><SettingsForm all={s} onSaved={() => st.reload(true)} keys={[
        { k: 'erp.tax_rate', label: L('Default VAT rate (%)', '默认增值税率 (%)'), type: 'number', hint: L('Pre-filled on new sales and purchase orders; can be changed per order.', '新建销售和采购订单时的默认值，可按单修改。') },
        { k: 'erp.terms_days', label: L('Default payment terms (days)', '默认付款期限（天）'), type: 'number', hint: L('Used for supplier bills and manual invoices. Customer invoices use the customer’s own terms.', '用于供应商账单和手工发票；客户发票使用客户自身的账期。') },
        { k: 'erp.std_hours', label: L('Standard working day (h)', '标准工作日（小时）'), type: 'number', hint: L('Hours above this on a time card count as overtime.', '考勤超过该时长的部分计为加班。') },
        { k: 'erp.ot_multiplier', label: L('Overtime pay multiplier', '加班工资倍数'), type: 'number' },
        { k: 'erp.deduction_rate', label: L('Employee deductions (% of gross)', '员工扣款（占应发 %）'), type: 'number', hint: L('Social insurance and housing fund withheld from gross pay. Set it to your local rates.', '从应发工资中代扣的社保和公积金，请按当地比例设置。') }
      ]} /></Panel>}</Async>}
      {tab === 'costs' && <Async q={st}>{(s) => <Panel title={L('Climate Compliance (CPS → Quality)', '环境达标（CPS → 质量）')} style={{ marginTop: 16 }}><SettingsForm all={s} onSaved={() => st.reload(true)} keys={[
        { k: 'cps.climate_tolerance_temp', label: L('Temperature tolerance (± °C)', '温度容差 (± °C)'), type: 'number', hint: L('Hourly greenhouse temperature within the crop / growth-stage range plus this tolerance counts as in range. Default 2.', '温室每小时温度在作物/生长阶段范围加此容差内即为达标。默认 2。') },
        { k: 'cps.climate_tolerance_hum', label: L('Humidity tolerance (± %RH)', '湿度容差 (± %RH)'), type: 'number', hint: L('Hourly humidity within the range plus this tolerance counts as in range. Default 5.', '每小时湿度在范围加此容差内即视为达标。默认 5。') },
        { k: 'cps.climate_good_pct', label: L('"Good" from (% of hours in range)', '“良好”下限（达标小时 %）'), type: 'number', hint: L('A batch at or above this share of growing hours in range is rated good (a critical alarm lowers it to watch). Default 90.', '达标小时占比不低于此值的批次评为良好（有严重告警则降为关注）。默认 90。') },
        { k: 'cps.climate_watch_pct', label: L('"Watch" from (% of hours in range)', '“关注”下限（达标小时 %）'), type: 'number', hint: L('Below this the batch is at risk and needs a passed final inspection before harvest. Must be lower than the good cut-off. Default 75.', '低于此值的批次为有风险，采收前须通过终检。须低于良好下限。默认 75。') }
      ]} /></Panel>}</Async>}
      {tab === 'costs' && <Async q={st}>{(s) => <Panel title={L('Closed-Loop Automation', '闭环自动化')} style={{ marginTop: 16 }}><p className="dim" style={{ marginTop: 0, fontSize: 12.5 }}>{L('Climate rules follow the crop and growth stage in each greenhouse (see Climate Control). These settings tune irrigation, disease response and supply automation.', '环境规则跟随各温室作物及生长阶段（见环境控制）。以下设置调节灌溉、病害响应与供应自动化。')}</p><SettingsForm all={s} onSaved={() => st.reload(true)} keys={[
        { k: 'control.min_dwell_s', label: L('Minimum time between automatic switches (s)', '自动切换最短间隔（秒）'), type: 'number', hint: L('An actuator switched by a rule stays on or off for at least this long, so it cannot cycle every few seconds. 0 turns it off. Default 300.', '规则切换的执行器至少保持此时长，避免数秒内反复启停。0 为关闭。默认 300。') },
        { k: 'control.heartbeat_s', label: L('Heartbeat to field controllers every (s)', '向现场控制器发送心跳间隔（秒）'), type: 'number', hint: L('A rolling counter written to every "Server Heartbeat (watchdog)" device and sent with edge-controller polls. Program each controller to fall back to its local safe program when the counter stops changing for 3 × this period. 0 turns it off. Default 10.', '滚动计数写入每个“服务器心跳（看门狗）”设备，并随边缘控制器轮询下发。请在控制器中编程：计数在 3 倍周期内不变时切换到本地安全程序。0 为关闭。默认 10。') },
        { k: 'irrigation.moisture_min', label: L('Default substrate moisture min (%)', '默认基质湿度下限 (%)'), type: 'number', hint: L('Below this a scheduled run is lengthened by 25 %. A crop’s own band overrides it.', '低于此值时计划灌溉延长 25%。作物自身范围优先。') },
        { k: 'irrigation.moisture_max', label: L('Default substrate moisture max (%)', '默认基质湿度上限 (%)'), type: 'number', hint: L('At or above this a scheduled run is skipped; a running one stops early 5 points above.', '达到此值时跳过计划灌溉；运行中超过 5 个百分点提前停止。') },
        { k: 'irrigation.deviation_pct', label: L('Abnormal run: water off plan by more than (%)', '异常灌溉：用水偏离计划超过 (%)'), type: 'number', hint: L('Default 25', '默认 25') },
        { k: 'substrate.drain_min_pct', label: L('Drain % target: minimum', '回液率目标：下限 (%)'), type: 'number' }, { k: 'substrate.drain_max_pct', label: L('Drain % target: maximum', '回液率目标：上限 (%)'), type: 'number' },
        { k: 'substrate.drain_ec_rise', label: L('Salinity alert: drain EC above supply by (mS/cm)', '盐分告警：回液 EC 高于供液 (mS/cm)'), type: 'number' }, { k: 'substrate.drain_ph_drift', label: L('Drain pH drift flagged above', '回液 pH 偏移超过'), type: 'number' },
        { k: 'irrigation.skip_empty', label: L('Skip irrigation where nothing is growing', '无在种作物时跳过灌溉'), type: 'bool' },
        { k: 'irrigation.stage_scaling', label: L('Scale run length by growth stage', '按生长阶段调整灌溉时长'), type: 'bool', hint: L('Young crops get 50 % of the planned run, rising to 100 % at 40 % of the cycle.', '幼苗按计划的 50%，至周期 40% 时升至 100%。') },
        { k: 'ai.action_risk_pct', label: L('Pest risk that triggers action (%)', '触发行动的病虫害风险 (%)'), type: 'number', hint: L('Creates a scouting task for the next morning, once per pest and greenhouse while it is open.', '为次日早晨创建巡查任务；每种病虫害每温室仅一项未完成任务。') },
        { k: 'ai.risk_auto_adjust', label: L('Allow the AI to lower the humidity target on disease risk', '允许 AI 在病害风险时下调湿度目标'), type: 'bool', hint: L('Off by default: the change is only suggested (AI Insights). When on, the climate targets change without asking; who switched it on is kept in the settings history.', '默认关闭：仅给出建议（AI 洞察）。开启后环境目标会自动调整；由谁开启记录在设置历史中。') },
        { k: 'ai.disease_hum_delta', label: L('Humidity cut for disease risk (%RH)', '病害风险时湿度下调 (%RH)'), type: 'number', hint: L('Humidity-driven diseases above the trigger lower the humidity ceiling by this much for 48 h.', '湿度相关病害超过触发值时，湿度上限下调此值 48 小时。') },
        { k: 'erp.auto_plan_production', label: L('Plan production when a short order is confirmed', '确认缺货订单时自动安排生产'), type: 'bool' },
        { k: 'inventory.costing', label: L('Stock valuation', '库存计价'), type: 'select', options: [{ value: 'average', label: L('Moving weighted average', '移动加权平均') }, { value: 'last', label: L('Latest receipt price', '最近入库价') }], hint: L('Unit cost of a material after each receipt; used for stock value, consumption cost and batch cost. Default: moving weighted average.', '每次入库后的物料单价；用于库存价值、消耗成本和批次成本。默认：移动加权平均。') },
        { k: 'erp.auto_purchase_drafts', label: L('Draft purchase orders for production shortfalls hourly', '每小时为生产缺料生成采购草稿'), type: 'bool', hint: L('Drafts are never sent automatically; review them in Purchasing.', '草稿不会自动发送，请在采购中审核。') }
      ]} /></Panel>}</Async>}
      {tab === 'costs' && <Async q={st}>{(s) => <Panel title={L('Fertigation Dosing Safety', '施肥加药安全')} style={{ marginTop: 16 }}><p className="dim" style={{ marginTop: 0, fontSize: 12.5 }}>{L('Limits of the EC/pH dosing loop. Crossing one stops all dosing pumps for the rest of the run and raises a major alarm. After a sensor or EC/pH stop an operator may resume with a reason once the cause has cleared; volume and time limits cannot be resumed. These limits are a software layer: the dosing unit must still have its own interlocks.', 'EC/pH 加药回路的限值。超限即停止本次所有加药泵并发出重要报警。传感器或 EC/pH 停止后，原因消除时操作员可填写原因恢复；用量与时长限值不可恢复。这些限值是软件层保护，加药设备仍须有自身联锁。')}</p><SettingsForm all={s} onSaved={() => st.reload(true)} keys={[
        { k: 'fert.ec_cutoff_margin', label: L('EC cut-off above the recipe maximum (mS/cm)', 'EC 切断：高于配方上限 (mS/cm)'), type: 'number', hint: L('0.2–3. Default 1.5.', '0.2–3。默认 1.5。') },
        { k: 'fert.ph_low_margin', label: L('pH cut-off below the recipe target', 'pH 切断：低于配方目标'), type: 'number', hint: L('Acid over-dosing. 0.3–2.5. Default 1.0.', '防酸过量。0.3–2.5。默认 1.0。') },
        { k: 'fert.ph_low_delay_s', label: L('pH below the cut-off for (s)', 'pH 低于切断值持续（秒）'), type: 'number', hint: L('0–300. Default 20.', '0–300。默认 20。') },
        { k: 'fert.max_stock_l_run', label: L('Maximum stock A+B per run (L)', '每次 A+B 母液上限 (L)'), type: 'number', hint: L('Default 60.', '默认 60。') },
        { k: 'fert.max_acid_l_run', label: L('Maximum acid per run (L)', '每次酸液上限 (L)'), type: 'number', hint: L('Default 5.', '默认 5。') },
        { k: 'fert.max_dose_factor', label: L('Maximum stock per m³ of water (× recipe)', '每立方米水母液上限（配方倍数）'), type: 'number', hint: L('Checked after 200 L of water. 1.2–10. Default 2.5.', '用水 200 L 后检查。1.2–10。默认 2.5。') },
        { k: 'fert.max_dosing_min', label: L('Maximum dosing time per run (min)', '每次加药时长上限（分钟）'), type: 'number', hint: L('Default 150.', '默认 150。') },
        { k: 'fert.max_resumes', label: L('Operator resumes allowed per run', '每次运行允许操作员恢复次数'), type: 'number', hint: L('0 disables resuming. Default 2.', '0 为不允许恢复。默认 2。') },
        { k: 'fert.alarm_delay_s', label: L('Out-of-tolerance alarm after (s)', '超出容差报警延时（秒）'), type: 'number', hint: L('Default 120.', '默认 120。') },
        { k: 'fert.mpc', label: L('Let the root-zone model choose the EC setpoint', '由根区模型选择 EC 设定值'), type: 'bool', hint: L('Off by default: the loop follows the recipe target EC. The model is trained on synthetic data; switch it on only after checking its predictions against your own runs.', '默认关闭：回路跟踪配方目标 EC。模型基于合成数据训练；须先用本场运行数据核对其预测再开启。') }
      ]} /></Panel>}</Async>}
      {tab === 'costs' && <Async q={st}>{(s) => <SensorRanges all={s} onSaved={() => st.reload(true)} />}</Async>}
      {tab === 'energy' && <Async q={st}>{(s) => <Panel title={L('Light & CO₂ Control', '补光与 CO₂ 控制')}><p className="dim" style={{ marginTop: 0, fontSize: 12.5 }}>{L('Used by the automation rules, the climate targets and the scenario / energy simulations. A crop’s own stage targets take precedence where they set a value.', '用于自动化规则、环境目标以及情景/能源仿真。作物生长阶段目标有设定时优先。')}</p><SettingsForm all={s} onSaved={() => st.reload(true)} keys={[
        { k: 'control.lights_start', label: L('Lights-on hour (0–23)', '补光开始时刻 (0–23)'), type: 'number', hint: L('Start of the photoperiod. The energy optimiser may move it to the cheapest window. Default 6.', '光周期开始时刻。能源优化可将其移至最便宜时段。默认 6。') },
        { k: 'control.clock', label: L('Time-of-day control follows', '按时段控制所用时钟'), type: 'select', options: [{ value: 'server', label: L('Server clock', '服务器时钟') }, { value: 'site', label: L("Site clock (each greenhouse's site time zone)", '场区时钟（各温室所在场区时区）') }], hint: L('Lighting window, day/night strategy, daily light integral and irrigation start times. Use the site clock when this server runs sites in other time zones.', '补光窗口、昼夜策略、日累计光照与灌溉开始时间。本服务器管理其他时区的场区时使用场区时钟。') },
        { k: 'control.photoperiod_h', label: L('Default photoperiod (h, 1–24)', '默认光周期（小时，1–24）'), type: 'number', hint: L('Used when the growth stage sets none. Default 16.', '生长阶段未设定时使用。默认 16。') },
        { k: 'control.lux_to_ppfd', label: L('Lux → PPFD factor (µmol/m²/s per lux)', '照度 → PPFD 系数（µmol/m²/s 每 lux）'), type: 'number', hint: L('Converts light-sensor lux to PAR for the DLI. 0.0185 suits sunlight; LED and HPS lamps differ (0.005–0.05).', '将光照传感器 lux 换算为 PAR 以计算 DLI。0.0185 适用于日光；LED 与高压钠灯不同（0.005–0.05）。') },
        { k: 'control.co2_min_lux', label: L('CO₂ dosing needs at least (lux)', 'CO₂ 施肥最低照度 (lux)'), type: 'number', hint: L('No dosing below this light level, because the crop takes up little CO₂. Default 5000.', '低于此照度不施 CO₂，因作物吸收很少。默认 5000。') },
        { k: 'control.co2_vent_inhibit', label: L('Stop CO₂ dosing above vent opening (0–1)', '通风开度超过此值停止施 CO₂ (0–1)'), type: 'number', hint: L('Fraction of full vent / fan output; above it the gas would leave the house. Default 0.25.', '占通风/风机满开度的比例；超过时 CO₂ 会散失。默认 0.25。') }
      ]} /></Panel>}</Async>}
      {tab === 'energy' && <Async q={st}>{(s) => <SiteClocks mode={s['control.clock'] || 'server'} />}</Async>}
      {tab === 'energy' && <Async q={st}>{(s) => <Panel title={L('Energy Optimiser', '能源优化')} style={{ marginTop: 16 }}><p className="dim" style={{ marginTop: 0, fontSize: 12.5 }}>{L('Prices and values used by the Energy page and the daily optimiser. Results are model estimates from the greenhouse simulation, not measurements.', '能源页面与每日优化使用的价格与价值。结果为温室仿真模型估算，非实测。')}</p><SettingsForm all={s} onSaved={() => st.reload(true)} keys={[
        { k: 'energy.auto_apply', label: L('Run the optimiser daily and apply the result', '每日运行优化并应用结果'), type: 'bool', hint: L('Only greenhouses in automatic mode with a crop growing. Applied corrections expire after 26 h.', '仅限自动模式且有在种作物的温室。应用的修正 26 小时后失效。') },
        { k: 'energy.optimise_hour', label: L('Daily run hour (0–23)', '每日运行时刻 (0–23)'), type: 'number', hint: L('Default 22, so the plan covers the next day.', '默认 22，计划覆盖次日。') },
        { k: 'energy.max_dli_cut_pct', label: L('Largest allowed DLI cut (%, 0–50)', '允许的最大 DLI 削减（%，0–50）'), type: 'number', hint: L('How far the optimiser may lower the daily light target to save lighting energy. 0 keeps the full DLI. Default 15.', '优化可降低每日光照目标以节省补光能耗的上限。0 为保持完整 DLI。默认 15。') },
        { k: 'energy.co2_price_kg', label: L('CO₂ gas price (CNY/kg)', 'CO₂ 气价（元/kg）'), type: 'number' },
        { k: 'energy.co2_kg_h', label: L('CO₂ dosing rate (kg/h per greenhouse)', 'CO₂ 施放速率（kg/h 每温室）'), type: 'number' },
        { k: 'energy.produce_value_kg', label: L('Produce value (CNY/kg fresh weight)', '产品价值（元/kg 鲜重）'), type: 'number', hint: L('Values the extra growth from heat, light and CO₂ in the crop model.', '用于在作物模型中评估加温、补光与 CO₂ 带来的增产价值。') },
        { k: 'energy.tariff', label: L('Time-of-use electricity tariff (JSON)', '分时电价 (JSON)'), type: 'json', hint: L('A list of hour bands covering 0–24 h, e.g. [{"from":0,"to":7,"price":0.35},{"from":7,"to":24,"price":0.7}]. Prices in CNY/kWh.', '覆盖 0–24 小时的时段列表，例如 [{"from":0,"to":7,"price":0.35},{"from":7,"to":24,"price":0.7}]。价格单位 元/kWh。') },
        { k: 'energy.peak_limit_kw', label: L('Site peak demand limit (kW, 0 = none)', '场区需量上限（kW，0 = 不限）'), type: 'number', hint: L('Above it an alert is raised and the battery shaves the peak.', '超过时告警，并由储能电池削峰。') },
        { k: 'energy.demand_charge_per_kw', label: L('Demand charge (CNY per kW per month)', '需量电费（元/kW/月）'), type: 'number' },
        { k: 'energy.export_price', label: L('Solar export price (CNY/kWh)', '光伏上网电价（元/kWh）'), type: 'number' },
        { k: 'energy.battery_grid_charge', label: L('Charge the battery from the grid in the cheapest band', '在最低电价时段从电网为电池充电'), type: 'bool' },
        { k: 'energy.hdd_base_c', label: L('Degree-day base temperature (°C)', '度日基准温度 (°C)'), type: 'number' }
      ]} /></Panel>}</Async>}
      {tab === 'energy' && <Async q={st}>{(s) => <Panel title={L('Crop Vision', '作物视觉')} style={{ marginTop: 16 }}><SettingsForm all={s} onSaved={() => st.reload(true)} keys={[
        { k: 'vision.alert_pct', label: L('Symptom alert from (% of leaf area, 0–100)', '症状告警阈值（叶面积 %，0–100）'), type: 'number', hint: L('An analysed image at or above this share of symptomatic leaf area is flagged and proposes a scouting record. Default 3.', '分析后症状叶面积占比达到此值的图像会被标记，并建议创建巡查记录。默认 3。') }
      ]} /></Panel>}</Async>}
      {tab === 'appearance' && <Panel title={L('Appearance: Colour Theme and Layout', '外观：配色与布局')} style={{ maxWidth: 980 }}><AppearanceControls /></Panel>}
      {tab === 'catalogs' && <><ValueLists /><div style={{ marginTop: 16 }}><PestCatalog /></div></>}
      {tab === 'simulation' && <Async q={st}>{(s) => <Panel title={L('Simulator', '仿真器')}>
        <p className="dim" style={{ marginTop: 0, fontSize: 13 }}>{L('Devices with protocol "simulated" are driven by a lumped greenhouse model. Their readings are stored with source = simulated and are labelled SIM everywhere. The outdoor model below is an approximation, not verified climate data.', '协议为 "simulated" 的设备由集总温室模型驱动，其读数以 source = simulated 存储，并在各处标记为 SIM。下方室外模型为近似值，并非经验证的气候数据。')}</p>
        <OutdoorModel value={s['sim.outdoor']} onSaved={() => st.reload(true)} />
      </Panel>}</Async>}
      {tab === 'users' && <div className="grid" style={{ gridTemplateColumns: 'minmax(0,1.6fr) minmax(0,1fr)', alignItems: 'start' }}>
        <Panel title={L('Users', '用户')} right={can('users:write') && <Btn size="sm" icon={<Plus size={14} />} onClick={() => setUserForm({ language: lang })}>{L('Add User', '新增用户')}</Btn>}>
          <Async q={users}>{(u) => <Table rows={u.rows} columns={[
            { key: 'username', label: L('Username', '用户名'), render: (r: any) => <b>{r.username}</b> }, { key: 'display_name', label: L('Name', '姓名') }, { key: 'role_name', label: L('Role', '角色') }, { key: 'access_scope', label: L('Sees', '可见范围'), render: (r: any) => ['admin', 'org_admin', 'auditor'].indexOf(r.role) >= 0 || !r.site_id || r.access_scope === 'all' ? L('All sites', '全部场地') : (r.access_scope === 'farm' ? L('Farm of ', '农场：') : L('Site ', '场地 ')) + (r.site_code || r.site_id) },
            { key: 'last_login_at', label: L('Last login', '最近登录'), render: (r: any) => dt(r.last_login_at) },
            { key: 'face', label: L('Face', '人脸'), render: (r: any) => Number(r.face_enrolled) ? <span className="row" style={{ gap: 6 }}><ScanFace size={15} color="var(--good)" />{can('users:write') && <button className="act" title={L('Remove face data', '删除人脸数据')} onClick={() => api('/users/' + r.id + '/face', { method: 'DELETE' }).then(() => { toast(L('Face data removed', '人脸数据已删除'), 'success'); users.reload(true); }).catch((e) => toast(e.message, 'error'))}><Trash2 size={14} /></button>}</span> : <span className="muted">—</span> },
            { key: 'recovery', label: L('Recovery codes', '恢复码'), render: (r: any) => Number(r.recovery_left) ? <span className="row" style={{ gap: 6 }}><LifeBuoy size={15} color="var(--good)" />{r.recovery_left}</span> : <span className="muted">—</span> },
            { key: 'status', label: L('Status', '状态'), render: (r: any) => r.locked_until && new Date(String(r.locked_until).replace(' ', 'T')) > new Date() ? <Pill status="critical" label={L('Locked', '已锁定')} /> : <Pill status={r.is_active ? 'active' : 'inactive'} /> },
            { key: 'a', label: '', render: (r: any) => can('users:write') && <span className="actions"><button className="act" title={L('Edit', '编辑')} onClick={() => setUserForm(r)}><Pencil size={15} /></button>{r.locked_until && <button className="act" title={L('Unlock', '解锁')} onClick={() => api('/users/' + r.id, { method: 'PUT', body: { unlock: true } }).then(() => { toast(L('Account unlocked', '账户已解锁'), 'success'); users.reload(true); }).catch((e) => toast(e.message, 'error'))}><Unlock size={15} /></button>}</span> }
          ]} />}</Async>
        </Panel>
        <Panel title={<span className="row"><ShieldCheck size={17} />{L('Roles & Permissions', '角色与权限')}</span>}>
          <Async q={roles}>{(r) => r.rows.map((ro: any) => <div className="list-row" key={ro.id} style={{ alignItems: 'flex-start' }}><div style={{ flex: 1 }}><b>{lang === 'zh' && ro.name_zh ? ro.name_zh : ro.name}</b><div className="dim" style={{ fontSize: 12, whiteSpace: 'normal' }}>{ro.permissions.join(', ')}</div></div>{can('users:write') && ro.code !== 'admin' && <button className="act" title={L('Edit permissions', '编辑权限')} onClick={() => setRoleEdit(ro)}><Pencil size={15} /></button>}</div>)}</Async>
        </Panel>
      </div>}
      {tab === 'backup' && <Panel title={<span className="row"><Database size={17} />{L('Database Backups', '数据库备份')}</span>} right={<><Btn size="sm" icon={<Trash2 size={14} />} onClick={() => setClean(true)}>{L('Purge old data', '清理过期数据')}</Btn><Btn kind="primary" size="sm" busy={busy} icon={<HardDriveDownload size={14} />} onClick={async () => { setBusy(true); try { const r = await api('/backups', { method: 'POST' }); toast(L('Backup created: ', '备份已创建：') + r.file_name, 'success'); backups.reload(); } catch (e) { toast((e as Error).message, 'error'); } finally { setBusy(false); } }}>{L('Back Up Now', '立即备份')}</Btn></>}>
        <p className="dim" style={{ marginTop: 0, fontSize: 12.5 }}>{L('Backups are mysqldump files in data/backups with a SHA-256 integrity file. Restore verifies the hash and takes a safety backup first. Copy backups to separate media regularly.', '备份为 data/backups 中的 mysqldump 文件，并附 SHA-256 校验文件。恢复前会校验哈希并先创建安全备份。请定期将备份复制到独立介质。')}</p>
        <Async q={backups}>{(b) => <>
          {b.encryption && <div className="tile row wrap" style={{ marginBottom: 12, gap: 10 }}>
            <ShieldCheck size={18} color={b.encryption.enabled ? 'var(--good)' : 'var(--warning)'} />
            <span>{b.encryption.enabled ? L('New backups are encrypted (AES-256-GCM).', '新备份已加密（AES-256-GCM）。') : L('Encryption is off: new backups are plain SQL.', '加密已关闭：新备份为明文 SQL。')}</span>
            {b.encryption.key_id && <span className="dim">{L('Key id ', '密钥 ID ')}<code>{b.encryption.key_id}</code> ({b.encryption.key_source === 'env' ? 'GHN_BACKUP_KEY' : 'data/.backup_key'})</span>}
            {b.encryption.error && <span className="down">{b.encryption.error}</span>}
            <div className="spacer" />
            {can('settings:write') && <Btn size="sm" onClick={async () => { try { await api('/settings', { method: 'PUT', body: { 'backup.encrypt': b.encryption.enabled ? 'false' : 'true' } }); backups.reload(); } catch (e) { toast((e as Error).message, 'error'); } }}>{b.encryption.enabled ? L('Turn off', '关闭加密') : L('Turn on', '开启加密')}</Btn>}
            <Btn size="sm" icon={<Download size={14} />} onClick={async () => { try { const k = await api<any>('/backups/key'); setKeyView(k); } catch (e) { toast((e as Error).message, 'error'); } }}>{L('Show backup key', '查看备份密钥')}</Btn>
          </div>}
          <Table rows={b.rows} rowKey={(r: any) => r.file_name} columns={[
            { key: 'file_name', label: L('File', '文件'), render: (r: any) => <b>{r.file_name}</b> }, { key: 'created_at', label: L('Created', '创建时间'), render: (r: any) => dt(r.created_at) },
            { key: 'size_bytes', label: L('Size', '大小'), num: true, render: (r: any) => num(r.size_bytes / 1048576, 1) + ' MB' },
            { key: 'sha256', label: 'SHA-256', render: (r: any) => r.sha256 ? <code style={{ fontSize: 11.5 }}>{r.sha256.slice(0, 16)}…</code> : '—' },
            { key: 'status', label: L('Integrity', '完整性'), render: (r: any) => <Pill status={r.status} /> },
            { key: 'encrypted', label: L('Encrypted', '加密'), render: (r: any) => r.encrypted ? <span className="up row"><ShieldCheck size={14} />{L('Yes', '是')}</span> : <span className="muted">{L('No', '否')}</span> },
            { key: 'a', label: '', render: (r: any) => r.sha256 && <Btn size="sm" icon={<RotateCcw size={14} />} onClick={() => { setRestore(r); setConfirmText(''); }}>{L('Restore', '恢复')}</Btn> }
          ]} empty={L('No backups yet', '暂无备份')} />
          {b.failed.length > 0 && <><h4 style={{ margin: '14px 0 6px' }} className="down">{L('Failed backups', '失败的备份')}</h4><Table rows={b.failed} rowKey={(r: any, i) => i} columns={[{ key: 'created_at', label: L('Time', '时间'), render: (r: any) => dt(r.created_at) }, { key: 'message', label: L('Error', '错误') }]} /></>}
        </>}</Async>
      </Panel>}
      {tab === 'backup' && <Panel title={<span className="row"><Database size={17} />{L('Database Schema History', '数据库结构变更历史')}</span>}>
        <Async q={schema}>{(s) => <>
          <p className="dim" style={{ marginTop: 0, fontSize: 12.5 }}>{L('Each start-up checks the database structure and records a row when the program version or the schema changes. Schema id ', '每次启动都会检查数据库结构，程序版本或结构变化时记录一行。结构标识 ')}<code>{s.schema_id}</code> · v{s.app_version} · {s.tables_known} {L('managed tables', '张受管表')} · {s.columns_known} {L('managed columns', '个受管列')}</p>
          <Table rows={s.rows} rowKey={(r: any) => r.id} columns={[
            { key: 'applied_at', label: L('Time', '时间'), render: (r: any) => dt(r.applied_at) },
            { key: 'app_version', label: L('Version', '版本'), render: (r: any) => <b>{r.app_version}</b> },
            { key: 'schema_id', label: L('Schema id', '结构标识'), render: (r: any) => <code style={{ fontSize: 11.5 }}>{r.schema_id}</code> },
            { key: 'status', label: L('Result', '结果'), render: (r: any) => <Pill status={r.status === 'ok' ? 'ok' : 'failed'} /> },
            { key: 'n_changes', label: L('Changes', '变更'), num: true },
            { key: 'duration_ms', label: L('Took', '耗时'), num: true, render: (r: any) => r.duration_ms == null ? '—' : num(r.duration_ms) + ' ms' },
            { key: 'note', label: L('Detail', '说明'), render: (r: any) => <span className="dim" style={{ fontSize: 12 }} title={r.changes ? r.changes.join(', ') : ''}>{r.note || (r.changes && r.changes.length ? r.changes.slice(0, 4).join(', ') + (r.changes.length > 4 ? ' …' : '') : '—')}</span> }
          ]} empty={L('No history yet', '暂无记录')} />
        </>}</Async>
      </Panel>}
      {tab === 'system' && <Async q={info}>{(i) => <div className="grid" style={{ gridTemplateColumns: 'minmax(0,1fr) minmax(0,1fr)', alignItems: 'start' }}>
        <Panel title={<span className="row"><Server size={17} />{L('System Information', '系统信息')}</span>}>
          <dl className="kv">
            <dt>{L('System', '系统')}</dt><dd>{lang === 'zh' && i.system_full_name_zh ? i.system_full_name_zh + '（' + i.system_name + '）' : i.system_name + (i.system_full_name ? ' - ' + i.system_full_name : '')} · v{i.version}</dd><dt>{L('Deployment', '部署方式')}</dt><dd>{i.deployment}</dd>
            <dt>{L('Host', '主机')}</dt><dd>{i.host} · {i.platform}</dd><dt>Node.js</dt><dd>{i.node}</dd><dt>Next.js</dt><dd>{i.next}</dd>
            <dt>{L('Database', '数据库')}</dt><dd>{i.database || '—'}</dd><dt>Python</dt><dd>{i.python || L('not found', '未找到')}</dd>
            <dt>{L('Uptime', '运行时长')}</dt><dd>{num(i.uptime_seconds / 3600, 1)} h</dd>
            <dt>{L('Records', '记录')}</dt><dd>{num(i.counts.readings)} {L('readings', '条读数')} · {i.counts.devices} {L('devices', '台设备')} · {i.counts.users} {L('users', '个用户')}</dd>
            <dt>{L('Last backup', '最近备份')}</dt><dd>{i.last_backup ? dt(i.last_backup.created_at) + ' (' + i.last_backup.status + ')' : '—'}</dd>
          </dl>
        </Panel>
        <Panel title={L('Service Status', '服务状态')}>
          {i.services.map((s: any) => <div className="list-row" key={s.key}>{s.ok ? <CheckCircle2 size={16} color="var(--good)" /> : <XCircle size={16} color="var(--critical)" />}<span style={{ flex: 1 }}>{SVC[s.key] ? (lang === 'zh' ? SVC[s.key][1] : SVC[s.key][0]) : s.key}</span><span className="dim">{s.detail || ''}</span><Pill status={s.ok ? 'ok' : 'critical'} label={s.ok ? L('Running', '运行中') : L('Down', '异常')} /></div>)}
        </Panel>
      </div>}</Async>}
      {tab === 'system' && <div className="mt"><UpdatesPanel /></div>}
      {tab === 'audit' && <Panel title={L('Audit Log', '审计日志')} right={<SearchBox value={auditSearch} onChange={(v) => { setAuditSearch(v); setAuditPage(1); }} placeholder={L('User, entity, action…', '用户、对象、操作…')} />}>
        <Async q={audit}>{(a) => <><Table rows={a.rows} columns={[{ key: 'created_at', label: L('Time', '时间'), render: (r: any) => dt(r.created_at) }, { key: 'username', label: L('User', '用户') }, { key: 'action', label: L('Action', '操作'), render: (r: any) => <span className="tag">{r.action}</span> }, { key: 'entity', label: L('Entity', '对象') }, { key: 'entity_id', label: 'ID' }, { key: 'ip', label: 'IP' }, { key: 'details', label: L('Details', '详情'), render: (r: any) => <span className="dim" style={{ fontSize: 12, maxWidth: 420, display: 'inline-block', overflow: 'hidden', textOverflow: 'ellipsis', verticalAlign: 'bottom' }} title={r.details || ''}>{r.details || ''}</span> }]} /><Pager page={a.page} pageSize={a.pageSize} total={a.total} onPage={setAuditPage} /></>}</Async>
      </Panel>}
      {tab === 'audit' && can('settings:read') && <SecurityEvents />}
      {userForm && <ResourceForm title={userForm.id ? L('Edit User', '编辑用户') + ' ' + userForm.username : L('Add User', '新增用户')} path="/users" id={userForm.id} fields={userFields.map((f) => f.name === 'password' && !userForm.id ? Object.assign({}, f, { required: true, hint: L('At least 8 characters with letters and digits.', '至少8位，含字母与数字。') }) : f)} initial={userForm.id ? { display_name: userForm.display_name, email: userForm.email, role_id: userForm.role_id, site_id: userForm.site_id, access_scope: userForm.access_scope || 'site', is_active: userForm.is_active } : Object.assign({ access_scope: 'site' }, userForm)} transform={(b) => { if (!b.password) delete b.password; return b; }} onClose={() => setUserForm(null)} onSaved={() => users.reload()} />}
      {roleEdit && <RoleEditor role={roleEdit} onClose={() => setRoleEdit(null)} onSaved={() => roles.reload()} />}
      {keyView && <Modal title={L('Backup encryption key', '备份加密密钥')} onClose={() => setKeyView(null)} footer={<><Btn icon={<Copy size={14} />} onClick={() => { navigator.clipboard.writeText(keyView.key_hex).then(() => toast(L('Copied', '已复制'), 'success'), () => {}); }}>{L('Copy', '复制')}</Btn><Btn kind="primary" onClick={() => setKeyView(null)}>{L('Done', '完成')}</Btn></>}>
        <p style={{ marginTop: 0 }}>{L('Keep this key somewhere safe away from this PC (printed, or in a password manager). Without it an encrypted backup cannot be restored, also not on a new PC.', '请将此密钥保存在本机以外的安全位置（打印或密码管理器）。没有它，加密备份无法恢复，在新电脑上也一样。')}</p>
        <code style={{ display: 'block', wordBreak: 'break-all', padding: 10, background: 'var(--panel-2)', borderRadius: 8, fontSize: 13 }}>{keyView.key_hex}</code>
        <p className="dim" style={{ fontSize: 12.5 }}>{L('Key id ', '密钥 ID ')}{keyView.key_id}. {L('To restore on another PC, set GHN_BACKUP_KEY to this value in config.env (or put it in data/.backup_key). Showing the key is recorded in the audit log.', '在其他电脑上恢复时，请在 config.env 中将 GHN_BACKUP_KEY 设为此值（或写入 data/.backup_key）。查看密钥会记录在审计日志中。')}</p>
      </Modal>}
      {fac && fac.kind === 'gh' && <ResourceForm title={L('Greenhouse', '温室')} path="/greenhouses" id={fac.v.id} fields={ghFields} initial={fac.v} onClose={() => setFac(null)} onSaved={() => ghq.reload()} />}
      {fac && fac.kind === 'zone' && <ResourceForm title={L('Zone', '区域')} path="/zones" id={fac.v.id} fields={zoneFields} initial={fac.v} onClose={() => setFac(null)} onSaved={() => zq.reload()} />}
      {restore && <Modal title={L('Restore Database', '恢复数据库')} onClose={() => setRestore(null)} footer={<><Btn onClick={() => setRestore(null)}>{L('Cancel', '取消')}</Btn><Btn kind="danger" busy={busy} disabled={confirmText !== 'RESTORE'} onClick={doRestore}>{L('Restore', '恢复')}</Btn></>}>
        <p>{L('This replaces ALL current data with the contents of ', '这将用以下备份替换当前全部数据：')}<b>{restore.file_name}</b> ({dt(restore.created_at)}).</p>
        <p className="dim" style={{ fontSize: 13 }}>{L('A safety backup of the current database is taken first. Changes made after the backup was taken will be lost from the live database.', '恢复前会先备份当前数据库。备份之后的更改将从当前数据库中丢失。')}</p>
        <div className="field"><label>{L('Type RESTORE to confirm', '输入 RESTORE 以确认')}</label><input className="input" value={confirmText} onChange={(e) => setConfirmText(e.target.value)} autoFocus /></div>
      </Modal>}
      {clean && <Confirm danger title={L('Purge old data', '清理过期数据')} message={L('Delete sensor readings, events and command logs older than the retention period (', '删除早于保留期限（') + (st.data ? st.data['retention.days'] : '—') + L(' days)? Back up first if you need them.', ' 天）的传感器读数、事件和命令日志？如需保留请先备份。')} onConfirm={async () => { const r = await api('/system/clean-data', { method: 'POST' }); toast(L('Deleted ', '已删除 ') + r.readings_deleted + L(' readings, ', ' 条读数，') + r.events_deleted + L(' events', ' 条事件'), 'success'); }} onClose={() => setClean(false)} />}
    </>
  );
}

/** Sign-in and account-recovery events (security_events): failed and locked sign-ins, recovery attempts. */
function SecurityEvents() {
  const { L } = useApp();
  const [type, setType] = useState(''); const [page, setPage] = useState(1);
  const q = useApi<any>('/security-events?pageSize=25&page=' + page + (type ? '&event_type=' + type : ''), { deps: [type, page] });
  const TYPES: Record<string, [string, string]> = { login_ok: ['Signed in', '登录成功'], login_failed: ['Wrong password', '密码错误'], login_locked: ['Account locked', '账户锁定'], login_inactive: ['Inactive account', '账户停用'], face_login_failed: ['Face sign-in failed', '人脸登录失败'], password_recovered: ['Password recovered', '密码已找回'], recovery_failed: ['Recovery failed', '找回失败'] };
  const bad = (t: string) => t !== 'login_ok' && t !== 'password_recovered';
  return <Panel title={L('Security Events', '安全事件')} style={{ marginTop: 16 }} right={<Select value={type} onChange={(v) => { setType(v); setPage(1); }} options={[{ value: '', label: L('All events', '全部事件') }].concat(Object.keys(TYPES).map((k) => ({ value: k, label: L(TYPES[k][0], TYPES[k][1]) })))} />}>
    <Async q={q}>{(x) => <><Table rows={x.rows} columns={[{ key: 'created_at', label: L('Time', '时间'), render: (r: any) => dt(r.created_at) }, { key: 'event_type', label: L('Event', '事件'), render: (r: any) => <Pill status={bad(r.event_type) ? 'warning' : 'ok'} label={TYPES[r.event_type] ? L(TYPES[r.event_type][0], TYPES[r.event_type][1]) : r.event_type} /> }, { key: 'username', label: L('User', '用户'), render: (r: any) => r.username || '—' }, { key: 'ip', label: 'IP' }, { key: 'details', label: L('Details', '详情'), render: (r: any) => <span className="dim" style={{ fontSize: 12 }}>{r.details || ''}</span> }]} /><Pager page={x.page} pageSize={x.pageSize} total={x.total} onPage={setPage} /></>}</Async>
  </Panel>;
}
