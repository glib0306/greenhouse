import React, { useEffect, useState } from 'react';
import dynamic from 'next/dynamic';
import { Save, Plus, Pencil, Unlock, ShieldCheck, Database, HardDriveDownload, RotateCcw, Server, CheckCircle2, XCircle, Trash2, Warehouse, ScanFace } from 'lucide-react';
import { useApp, LANGS } from '../lib/app';
import { api, useApi } from '../lib/api';
import { num, dt } from '../lib/format';
import { Panel, Async, Pill, Btn, Table, Tabs, Toggle, Modal, Confirm, SearchBox, Pager } from '../components/ui';
import { ResourceForm, FieldDef } from '../components/ResourceForm';

const DOMAINS = ['production', 'crops', 'inventory', 'quality', 'labor', 'greenhouse', 'devices', 'climate', 'irrigation', 'maintenance', 'alarms', 'reports', 'analytics', 'sales', 'purchasing', 'finance', 'hr', 'settings', 'users'];
const SPECIAL = ['alarms:ack', 'control:operate', 'control:mode', 'system:backup'];

/** Edit a group of settings keys as a form; only whitelisted keys are accepted by the server. */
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
  const [auditSearch, setAuditSearch] = useState(''); const [auditPage, setAuditPage] = useState(1);
  const audit = useApi<any>(tab === 'audit' ? '/audit-logs?pageSize=25&page=' + auditPage + '&search=' + encodeURIComponent(auditSearch) : null);
  const ghq = useApi<any>(tab === 'facility' ? '/greenhouses?pageSize=100' : null);
  const zq = useApi<any>(tab === 'facility' ? '/zones?pageSize=300' : null);
  const [userForm, setUserForm] = useState<any>(null); const [roleEdit, setRoleEdit] = useState<any>(null);
  const [restore, setRestore] = useState<any>(null); const [confirmText, setConfirmText] = useState(''); const [busy, setBusy] = useState(false);
  const [clean, setClean] = useState(false); const [fac, setFac] = useState<{ kind: string; v: any } | null>(null);

  const userFields: FieldDef[] = [
    { name: 'username', label: L('Username', '用户名'), required: true, showIf: (v) => !v.id }, { name: 'display_name', label: L('Display name', '显示名称'), required: true },
    { name: 'email', label: L('Email', '邮箱') }, { name: 'role_id', label: L('Role', '角色'), type: 'select', required: true, optionsFrom: { path: '/roles', label: (r) => r.name } },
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
    { name: 'zone_type', label: L('Type', '类型'), type: 'select', required: true, options: ['production', 'nursery', 'storage', 'equipment', 'irrigation', 'climate'].map((x) => ({ value: x, label: x })) }, { name: 'area_m2', label: L('Area (m²)', '面积 (m²)'), type: 'number' }
  ];
  const doRestore = async () => {
    setBusy(true);
    try { const r = await api('/backups/restore', { method: 'POST', body: { file_name: restore.file_name, confirm: confirmText } }); toast(L('Restored ', '已恢复 ') + r.restored + L('. Safety backup: ', '。安全备份：') + r.safety_backup, 'success'); setRestore(null); setConfirmText(''); backups.reload(); }
    catch (e) { toast((e as Error).message, 'error'); } finally { setBusy(false); }
  };
  const tabs = [{ key: 'general', label: L('General', '常规') }, { key: 'face', label: L('Face Sign-in', '人脸登录') }, { key: 'facility', label: L('Facilities', '设施') }, { key: 'costs', label: L('Costs & Budgets', '成本与预算') }, { key: 'simulation', label: L('Simulation', '仿真') }]
    .concat(can('users:read') ? [{ key: 'users', label: L('Users & Roles', '用户与角色') }] : [])
    .concat(can('system:backup') ? [{ key: 'backup', label: L('Backup & Restore', '备份与恢复') }] : [])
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
        { k: 'notify.alarm', label: L('Alarm notifications (in-app)', '报警通知（应用内）'), type: 'bool' }, { k: 'notify.system_log', label: L('Record system log', '记录系统日志'), type: 'bool' },
        { k: 'notify.email', label: L('Email notifications', '邮件通知'), type: 'bool', hint: L('Not implemented in this release — no mail server integration.', '本版本未实现 — 无邮件服务器集成。') }
      ]} /></Panel>}</Async>}
      {tab === 'face' && <div className="grid" style={{ gridTemplateColumns: 'minmax(0,1.2fr) minmax(0,1fr)', alignItems: 'start' }}>
        <Panel title={<span className="row"><ScanFace size={17} />{L('My Face Sign-in', '我的人脸登录')}</span>}><MyFace /></Panel>
        <Panel title={L('How it works', '工作原理')}>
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
      {tab === 'simulation' && <Async q={st}>{(s) => <Panel title={L('Simulator', '仿真器')}>
        <p className="dim" style={{ marginTop: 0, fontSize: 13 }}>{L('Devices with protocol "simulated" are driven by a lumped greenhouse model. Their readings are stored with source = simulated and are labelled SIM everywhere. The outdoor model below is an approximation, not verified climate data.', '协议为 "simulated" 的设备由集总温室模型驱动，其读数以 source = simulated 存储，并在各处标记为 SIM。下方室外模型为近似值，并非经验证的气候数据。')}</p>
        <SettingsForm all={s} onSaved={() => st.reload(true)} keys={[{ k: 'sim.outdoor', label: L('Outdoor model (JSON)', '室外模型 (JSON)'), type: 'json', hint: 'mean / amplitude (°C), coldest_doy, diurnal (°C), humidity (%), daylen_amp (h), lux_winter / lux_summer, snow' }]} />
      </Panel>}</Async>}
      {tab === 'users' && <div className="grid" style={{ gridTemplateColumns: 'minmax(0,1.6fr) minmax(0,1fr)', alignItems: 'start' }}>
        <Panel title={L('Users', '用户')} right={can('users:write') && <Btn size="sm" icon={<Plus size={14} />} onClick={() => setUserForm({ language: lang })}>{L('Add User', '新增用户')}</Btn>}>
          <Async q={users}>{(u) => <Table rows={u.rows} columns={[
            { key: 'username', label: L('Username', '用户名'), render: (r: any) => <b>{r.username}</b> }, { key: 'display_name', label: L('Name', '姓名') }, { key: 'role_name', label: L('Role', '角色') },
            { key: 'last_login_at', label: L('Last login', '最近登录'), render: (r: any) => dt(r.last_login_at) },
            { key: 'face', label: L('Face', '人脸'), render: (r: any) => Number(r.face_enrolled) ? <span className="row" style={{ gap: 6 }}><ScanFace size={15} color="var(--good)" />{can('users:write') && <button className="act" title={L('Remove face data', '删除人脸数据')} onClick={() => api('/users/' + r.id + '/face', { method: 'DELETE' }).then(() => { toast(L('Face data removed', '人脸数据已删除'), 'success'); users.reload(true); }).catch((e) => toast(e.message, 'error'))}><Trash2 size={14} /></button>}</span> : <span className="muted">—</span> },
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
          <Table rows={b.rows} rowKey={(r: any) => r.file_name} columns={[
            { key: 'file_name', label: L('File', '文件'), render: (r: any) => <b>{r.file_name}</b> }, { key: 'created_at', label: L('Created', '创建时间'), render: (r: any) => dt(r.created_at) },
            { key: 'size_bytes', label: L('Size', '大小'), num: true, render: (r: any) => num(r.size_bytes / 1048576, 1) + ' MB' },
            { key: 'sha256', label: 'SHA-256', render: (r: any) => r.sha256 ? <code style={{ fontSize: 11.5 }}>{r.sha256.slice(0, 16)}…</code> : '—' },
            { key: 'status', label: L('Integrity', '完整性'), render: (r: any) => <Pill status={r.status} /> },
            { key: 'a', label: '', render: (r: any) => r.sha256 && <Btn size="sm" icon={<RotateCcw size={14} />} onClick={() => { setRestore(r); setConfirmText(''); }}>{L('Restore', '恢复')}</Btn> }
          ]} empty={L('No backups yet', '暂无备份')} />
          {b.failed.length > 0 && <><h4 style={{ margin: '14px 0 6px' }} className="down">{L('Failed backups', '失败的备份')}</h4><Table rows={b.failed} rowKey={(r: any, i) => i} columns={[{ key: 'created_at', label: L('Time', '时间'), render: (r: any) => dt(r.created_at) }, { key: 'message', label: L('Error', '错误') }]} /></>}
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
      {tab === 'audit' && <Panel title={L('Audit Log', '审计日志')} right={<SearchBox value={auditSearch} onChange={(v) => { setAuditSearch(v); setAuditPage(1); }} placeholder={L('User, entity, action…', '用户、对象、操作…')} />}>
        <Async q={audit}>{(a) => <><Table rows={a.rows} columns={[{ key: 'created_at', label: L('Time', '时间'), render: (r: any) => dt(r.created_at) }, { key: 'username', label: L('User', '用户') }, { key: 'action', label: L('Action', '操作'), render: (r: any) => <span className="tag">{r.action}</span> }, { key: 'entity', label: L('Entity', '对象') }, { key: 'entity_id', label: 'ID' }, { key: 'ip', label: 'IP' }, { key: 'details', label: L('Details', '详情'), render: (r: any) => <span className="dim" style={{ fontSize: 12, maxWidth: 420, display: 'inline-block', overflow: 'hidden', textOverflow: 'ellipsis', verticalAlign: 'bottom' }} title={r.details || ''}>{r.details || ''}</span> }]} /><Pager page={a.page} pageSize={a.pageSize} total={a.total} onPage={setAuditPage} /></>}</Async>
      </Panel>}
      {userForm && <ResourceForm title={userForm.id ? L('Edit User', '编辑用户') + ' ' + userForm.username : L('Add User', '新增用户')} path="/users" id={userForm.id} fields={userFields.map((f) => f.name === 'password' && !userForm.id ? Object.assign({}, f, { required: true, hint: L('At least 8 characters with letters and digits.', '至少8位，含字母与数字。') }) : f)} initial={userForm.id ? { display_name: userForm.display_name, email: userForm.email, role_id: userForm.role_id, is_active: userForm.is_active } : userForm} transform={(b) => { if (!b.password) delete b.password; return b; }} onClose={() => setUserForm(null)} onSaved={() => users.reload()} />}
      {roleEdit && <RoleEditor role={roleEdit} onClose={() => setRoleEdit(null)} onSaved={() => roles.reload()} />}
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
