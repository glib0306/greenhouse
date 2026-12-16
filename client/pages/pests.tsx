import React, { useState } from 'react';
import Link from 'next/link';
import { Bug, ShieldAlert, Ban, SprayCan, Plus, Gauge, XCircle, ClipboardCheck, Clock } from 'lucide-react';
import { useApp } from '../lib/app';
import { api, useApi } from '../lib/api';
import { num, d, dt, today, addDays } from '../lib/format';
import { Panel, Kpi, Async, Pill, Btn, Table, Tabs, Modal, Select, Empty } from '../components/ui';
import { ResourceForm, FieldDef } from '../components/ResourceForm';
import { ProgressionTab } from '../components/diseaseProgress';
import { AdviceTab } from '../components/treatmentAdvice';

const SEV: [string, string][] = [['None', '未发现'], ['Trace', '零星'], ['Light', '轻'], ['Moderate', '中'], ['Severe', '重']];
const SEV_COLOR = ['var(--text-2)', '#16a34a', '#e0a100', '#f26b1d', '#dc3c3d'];
const METHODS: [string, string, string][] = [['chemical', 'Chemical', '化学防治'], ['biological', 'Biological', '生物防治'], ['cultural', 'Cultural', '农业防治'], ['mechanical', 'Mechanical / physical', '物理防治']];
const DOSE_UNITS = ['ml/L', 'g/L', 'L/ha', 'kg/ha', 'ml/m2', 'g/m2', 'units/m2', 'other'];
const VERDICT: Record<string, [string, string, string]> = {
  effective: ['good', 'Effective', '有效'], partial: ['warning', 'Partial', '部分有效'], not_effective: ['critical', 'Not effective', '无效'],
  pending: ['neutral', 'Awaiting scouting', '待巡查'], no_follow_up: ['warning', 'No follow-up scouting', '无后续巡查'], no_baseline: ['neutral', 'No baseline', '无基线']
};

function Sev({ v }: { v: number | null }) {
  const { L } = useApp();
  if (v === null || v === undefined) return <span className="dim">—</span>;
  return <span style={{ color: SEV_COLOR[v], fontWeight: 700 }}>{v} · {L(SEV[v][0], SEV[v][1])}</span>;
}

/* ---------------- Treatment form ---------------- */
function TreatmentForm({ initial, onClose, onSaved }: { initial: any; onClose: () => void; onSaved: () => void }) {
  const { L, lang } = useApp();
  const fields: FieldDef[] = [
    { name: 'greenhouse_id', label: L('Greenhouse', '温室'), type: 'select', required: true, optionsFrom: { path: '/greenhouses?pageSize=100', label: (r) => r.code + ' · ' + r.name } },
    { name: 'zone_id', label: L('Zone', '区域'), type: 'select', optionsFrom: { path: '/zones?pageSize=200', label: (r) => r.greenhouse_code + ' / ' + r.code }, hint: L('Empty = whole greenhouse', '空 = 整个温室') },
    { name: 'batch_id', label: L('Batch', '批次'), type: 'select', optionsFrom: { path: '/batches?pageSize=100&status=in_progress', label: (r) => r.batch_no + ' · ' + r.crop_name + ' · ' + r.greenhouse_code }, hint: L('Empty = all batches in the greenhouse / zone (PHI applies to all)', '空 = 温室 / 区域内所有批次（安全间隔期对全部适用）') },
    { name: 'pest_code', label: L('Pest / disease', '病虫害'), type: 'select', required: true, optionsFrom: { path: '/scouting/catalog', value: 'code', label: (r) => (lang === 'zh' ? r.zh || r.en : r.en) } },
    { name: 'method', label: L('Method', '防治方式'), type: 'select', required: true, options: METHODS.map((m) => ({ value: m[0], label: lang === 'zh' ? m[2] : m[1] })) },
    { name: 'applied_at', label: L('Applied at', '施用时间'), type: 'datetime' },
    { name: 'material_id', label: L('Product from stock', '库存产品'), type: 'select', optionsFrom: { path: '/materials?pageSize=300', label: (r) => r.code + ' · ' + r.name + ' (' + num(r.current_stock, 2) + ' ' + r.unit + ')' }, hint: L('Booked as a material consumption', '记为物料消耗') },
    { name: 'product_name', label: L('Product name (if not from stock)', '产品名称（非库存）') },
    { name: 'active_ingredient', label: L('Active ingredient', '有效成分') },
    { name: 'dose', label: L('Dose', '剂量'), type: 'number' },
    { name: 'dose_unit', label: L('Dose unit', '剂量单位'), type: 'select', options: DOSE_UNITS.map((u) => ({ value: u, label: u })) },
    { name: 'water_volume_l', label: L('Spray volume (L)', '药液量 (L)'), type: 'number' },
    { name: 'area_m2', label: L('Treated area (m²)', '处理面积 (m²)'), type: 'number', hint: L('Default: the batch area', '默认：批次面积') },
    { name: 'quantity_used', label: L('Quantity used (stock unit)', '用量（库存单位）'), type: 'number', hint: L('Derived from dose × volume / area when empty', '为空时按剂量 × 药液量 / 面积计算') },
    { name: 'lot_no', label: L('Product lot no.', '产品批号') },
    { name: 'operator_id', label: L('Operator', '操作员'), type: 'select', optionsFrom: { path: '/employees?pageSize=200', label: (r) => r.code + ' · ' + r.name } },
    { name: 'rei_hours', label: L('Re-entry interval (h)', '禁止进入间隔 (小时)'), type: 'number', hint: L('From the product label', '依据产品标签') },
    { name: 'phi_days', label: L('Pre-harvest interval (days)', '安全间隔期 (天)'), type: 'number', hint: L('Harvest is blocked until it has passed', '期满前禁止采收') },
    { name: 'temp_c', label: L('Temperature at application (°C)', '施用时温度 (°C)'), type: 'number', hint: L('Empty: taken from the greenhouse sensors', '为空：取自温室传感器') },
    { name: 'rh_pct', label: L('Humidity at application (%)', '施用时湿度 (%)'), type: 'number' },
    { name: 'weather', label: L('Weather / conditions', '天气 / 条件') },
    { name: 'notes', label: L('Notes', '备注'), type: 'textarea', full: true }
  ];
  return <ResourceForm title={L('Record Treatment', '记录防治措施')} path="/pest-treatments" fields={fields} initial={initial} transform={(x) => Object.assign(x, { scouting_id: initial.scouting_id || null })} onClose={onClose} onSaved={onSaved} />;
}

function CancelForm({ t, onClose, onSaved }: { t: any; onClose: () => void; onSaved: () => void }) {
  const { L, toast } = useApp(); const [reason, setReason] = useState(''); const [busy, setBusy] = useState(false);
  const go = async () => { setBusy(true); try { await api('/pest-treatments/' + t.id + '/cancel', { method: 'POST', body: { reason } }); toast(L('Cancelled', '已取消'), 'success'); onSaved(); onClose(); } catch (e) { toast((e as Error).message, 'error'); } finally { setBusy(false); } };
  return <Modal title={L('Cancel treatment ', '取消防治记录 ') + t.treatment_no} onClose={onClose} footer={<><Btn onClick={onClose}>{L('Back', '返回')}</Btn><Btn kind="danger" busy={busy} disabled={reason.trim().length < 3} onClick={go}>{L('Cancel entry', '取消记录')}</Btn></>}>
    <p className="dim" style={{ marginTop: 0 }}>{L('For entries made in error. A product booked from stock is returned by an adjustment; REI / PHI restrictions end.', '用于错误录入。已从库存扣除的产品将通过调整退回；禁入 / 安全间隔限制解除。')}</p>
    <div className="field"><label>{L('Reason', '原因')}</label><input className="input" maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} /></div>
  </Modal>;
}

/* ---------------- REI / PHI board ---------------- */
function BoardTab({ reload }: { reload: number }) {
  const { L, lang } = useApp();
  const q = useApi<any>('/pest-treatments/board', { deps: [reload], refreshMs: 60000 });
  return <Async q={q}>{(b) => <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))', alignItems: 'start' }}>
    {b.greenhouses.map((g: any) => <Panel key={g.id} title={<span className="row">{g.code} <span className="dim" style={{ fontWeight: 400 }}>{lang === 'zh' && g.name_zh ? g.name_zh : g.name}</span></span>} right={<span className="row">
      {g.no_entry_until ? <Pill status="critical" label={L('No entry until ', '禁止进入至 ') + g.no_entry_until.slice(5, 16)} /> : <Pill status="good" label={L('Entry allowed', '可进入')} />}
      {g.no_harvest_until ? <Pill status="warning" label={L('No harvest before ', '禁止采收至 ') + g.no_harvest_until} /> : <Pill status="good" label={L('Harvest allowed', '可采收')} />}</span>}>
      {!g.rei.length && !g.phi.length ? <Empty>{L('No active restriction', '无生效限制')}</Empty> : <>
        {g.rei.map((t: any) => <div className="list-row" key={'r' + t.id}><Ban size={16} color="var(--critical)" /><span style={{ flex: 1 }}><b>{L('Re-entry', '禁止进入')}</b> · {t.treatment_no} · {t.product_name || t.method} · {lang === 'zh' && t.pest_name_zh ? t.pest_name_zh : t.pest_name}{t.zone_code ? ' · ' + t.zone_code : ''}</span><span style={{ color: 'var(--critical)', fontWeight: 700 }}>{num(t.rei_hours_left, 1)} h</span></div>)}
        {g.phi.map((t: any) => <div key={'p' + t.id} className="list-row" style={{ alignItems: 'flex-start' }}><ShieldAlert size={16} color="var(--serious)" /><span style={{ flex: 1 }}>
          <b>PHI</b> · {t.treatment_no} · {t.product_name || t.method} ({t.phi_days} {L('d', '天')}) · {L('until', '至')} {t.phi_until}
          <div className="dim" style={{ fontSize: 12 }}>{t.batches.length ? t.batches.map((x: any) => x.batch_no + (x.planned_inside_phi ? L(' (planned harvest ' + x.planned_harvest + ' inside PHI)', '（计划采收 ' + x.planned_harvest + ' 在安全期内）') : '')).join(', ') : L('no growing batch affected', '无受影响的在种批次')}</div></span>
          <span style={{ color: 'var(--serious)', fontWeight: 700 }}>{t.phi_days_left} {L('d', '天')}</span></div>)}
      </>}
    </Panel>)}
  </div>}</Async>;
}

/* ---------------- Treatments ---------------- */
function TreatmentsTab({ reload, onChanged }: { reload: number; onChanged: () => void }) {
  const { L, lang, can } = useApp();
  const [gh, setGh] = useState(''); const [from, setFrom] = useState(addDays(today(), -90));
  const ghs = useApi<any>('/greenhouses?pageSize=100');
  const q = useApi<any>('/pest-treatments?from=' + from + (gh ? '&greenhouse_id=' + gh : ''), { deps: [gh, from, reload] });
  const [cancel, setCancel] = useState<any>(null);
  const method = (m: string) => { const x = METHODS.find((y) => y[0] === m); return x ? (lang === 'zh' ? x[2] : x[1]) : m; };
  return <Panel title={L('Treatment Records', '防治记录')} right={<><Select value={gh} onChange={setGh} options={[{ value: '', label: L('All greenhouses', '全部温室') }].concat((ghs.data ? ghs.data.rows : []).map((x: any) => ({ value: String(x.id), label: x.code })))} /><input className="input" type="date" value={from} onChange={(e) => setFrom(e.target.value)} aria-label={L('From', '从')} /></>}>
    <Async q={q}>{(x) => <Table rows={x.rows} columns={[
      { key: 'applied_at', label: L('Applied', '施用时间'), render: (r: any) => dt(r.applied_at) }, { key: 'treatment_no', label: L('No.', '编号') },
      { key: 'loc', label: L('Location', '位置'), render: (r: any) => r.greenhouse_code + (r.zone_code ? ' / ' + r.zone_code : '') + (r.batch_no ? ' · ' + r.batch_no : '') },
      { key: 'pest', label: L('Target', '防治对象'), render: (r: any) => lang === 'zh' && r.pest_name_zh ? r.pest_name_zh : r.pest_name || r.pest_code },
      { key: 'method', label: L('Method', '方式'), render: (r: any) => method(r.method) },
      { key: 'product', label: L('Product', '产品'), render: (r: any) => <span>{r.product_name || '—'}{r.active_ingredient && <span className="dim"> · {r.active_ingredient}</span>}</span> },
      { key: 'dose', label: L('Dose', '剂量'), render: (r: any) => r.dose === null ? '—' : num(r.dose, 2) + ' ' + (r.dose_unit || '') + (r.water_volume_l ? ' · ' + num(r.water_volume_l) + ' L' : '') },
      { key: 'stock', label: L('Stock used', '库存用量'), num: true, render: (r: any) => r.material_txn_id ? num(r.quantity_used, 3) + ' ' + (r.material_unit || '') : '—' },
      { key: 'operator_name', label: L('Operator', '操作员'), render: (r: any) => r.operator_name || '—' },
      { key: 'climate', label: L('At application', '施用时环境'), render: (r: any) => <span className="dim" style={{ fontSize: 12 }}>{r.temp_c !== null ? num(r.temp_c, 1) + '°C' : ''}{r.rh_pct !== null ? ' · ' + num(r.rh_pct, 0) + '%' : ''}{r.weather ? ' · ' + r.weather : ''}{r.climate_source === 'sensor' ? ' (' + L('sensors', '传感器') + ')' : ''}</span> },
      { key: 'rei', label: 'REI / PHI', render: (r: any) => <span>{r.status === 'cancelled' ? <Pill status="cancelled" /> : <>{r.rei_active ? <Pill status="critical" label={L('REI ', '禁入 ') + num(r.rei_hours_left, 1) + 'h'} /> : r.rei_hours ? <span className="dim">{r.rei_hours}h </span> : null}{r.phi_active ? <Pill status="warning" label={'PHI ' + r.phi_days_left + L('d', '天')} /> : r.phi_days ? <span className="dim"> PHI {r.phi_days}{L('d', '天')}</span> : null}</>}{r.demo ? <span className="tag" style={{ marginLeft: 4 }}>DEMO</span> : null}</span> },
      { key: 'a', label: '', render: (r: any) => can('scouting:write') && r.status === 'applied' ? <button className="act" title={L('Cancel entry', '取消记录')} onClick={() => setCancel(r)}><XCircle size={15} /></button> : null }
    ]} empty={L('No treatments in this period', '该期间无防治记录')} />}</Async>
    {cancel && <CancelForm t={cancel} onClose={() => setCancel(null)} onSaved={() => { q.reload(); onChanged(); }} />}
  </Panel>;
}

/* ---------------- Efficacy ---------------- */
function EfficacyTab({ reload }: { reload: number }) {
  const { L, lang, can } = useApp();
  const [days, setDays] = useState('14');
  const q = useApi<any>('/pest-treatments/efficacy?days=' + days, { deps: [days, reload] });
  const [edit, setEdit] = useState<any>(null);
  const verdict = (v: string) => { const x = VERDICT[v] || ['neutral', v, v]; return <Pill status={x[0]} label={lang === 'zh' ? x[2] : x[1]} />; };
  return <Async q={q}>{(x) => <div className="grid" style={{ gridTemplateColumns: 'minmax(0,3fr) minmax(0,1fr)', alignItems: 'start' }}>
    <Panel title={L('Treatment Efficacy', '防治效果')} right={<Select value={days} onChange={setDays} options={['7', '14', '21', '28'].map((n) => ({ value: n, label: L('Follow-up within ' + n + ' days', n + ' 天内复查') }))} />}>
      <Table rows={x.rows} columns={[
        { key: 'applied_at', label: L('Applied', '施用'), render: (r: any) => d(r.applied_at) }, { key: 'treatment_no', label: L('No.', '编号') },
        { key: 'loc', label: L('Location', '位置'), render: (r: any) => r.greenhouse_code + (r.zone_code ? ' / ' + r.zone_code : '') },
        { key: 'pest', label: L('Target', '防治对象'), render: (r: any) => lang === 'zh' && r.pest_name_zh ? r.pest_name_zh : r.pest_name },
        { key: 'product', label: L('Treatment', '措施'), render: (r: any) => r.product_name || r.method },
        { key: 'before', label: L('Severity before', '防治前严重度'), render: (r: any) => <Sev v={r.severity_before} /> },
        { key: 'after', label: L('Severity after', '防治后严重度'), render: (r: any) => <Sev v={r.severity_after} /> },
        { key: 'efficacy_pct', label: L('Efficacy', '防效'), num: true, render: (r: any) => r.efficacy_pct === null ? '—' : num(r.efficacy_pct, 0) + '%' },
        { key: 'verdict', label: '', render: (r: any) => <span>{verdict(r.verdict)}{r.source === 'manual' && <span className="dim" style={{ fontSize: 11.5 }}> {L('manual', '手工')}</span>}</span> },
        { key: 'a', label: '', render: (r: any) => can('scouting:write') ? <button className="link-btn" onClick={() => setEdit(r)}>{L('Follow-up', '复查')}</button> : null }
      ]} empty={L('No treatments yet', '暂无防治记录')} />
      <p className="dim" style={{ fontSize: 12, marginBottom: 0 }}>{L('Before: the linked scouting record, else the worst severity of the same pest in the greenhouse (zone) in the 7 days up to the application. After: the latest scouting 3 to N days after it. Efficacy = (before − after) / before. Record scouting rounds in AI Insights → Scouting Log, or enter the follow-up by hand.', '防治前：关联的巡查记录，否则为施用前 7 天内该温室（区域）同一病虫害的最高严重度。防治后：施用后 3 至 N 天内最近一次巡查。防效 =（前 − 后）/ 前。可在智能分析 → 巡查记录中录入巡查，或手工录入复查结果。')}</p>
    </Panel>
    <Panel title={L('Mean efficacy by target and method', '按对象与方式的平均防效')}>
      <Table rows={x.summary} rowKey={(r: any) => r.pest_code + r.method} columns={[
        { key: 'pest', label: L('Target', '对象'), render: (r: any) => lang === 'zh' && r.pest_name_zh ? r.pest_name_zh : r.pest_name },
        { key: 'method', label: L('Method', '方式'), render: (r: any) => { const m = METHODS.find((y) => y[0] === r.method); return m ? (lang === 'zh' ? m[2] : m[1]) : r.method; } },
        { key: 'mean_efficacy', label: L('Mean', '平均'), num: true, render: (r: any) => num(r.mean_efficacy, 0) + '%' }, { key: 'n', label: 'n', num: true }
      ]} empty={L('No measured efficacy yet', '暂无已测防效')} />
    </Panel>
    {edit && <ResourceForm title={L('Efficacy follow-up ', '防效复查 ') + edit.treatment_no} path={'/pest-treatments/' + edit.id + '/efficacy'} method="PUT" initial={{ severity_before: edit.severity_before, severity_after: edit.severity_after }} fields={[
      { name: 'severity_before', label: L('Severity before (0-4)', '防治前严重度 (0-4)'), type: 'select', options: SEV.map((s, i) => ({ value: i, label: i + ' · ' + L(s[0], s[1]) })) },
      { name: 'severity_after', label: L('Severity after (0-4)', '防治后严重度 (0-4)'), type: 'select', required: true, options: SEV.map((s, i) => ({ value: i, label: i + ' · ' + L(s[0], s[1])  })) },
      { name: 'efficacy_pct', label: L('Efficacy % (optional)', '防效 %（可选）'), type: 'number', hint: L('Empty: computed from the severities', '为空：按严重度计算') }
    ]} onClose={() => setEdit(null)} onSaved={() => q.reload()} />}
  </div>}</Async>;
}

/* ---------------- Scouting log (AI Insights API) ---------------- */
function ScoutingTab({ onTreat }: { onTreat: (r: any) => void }) {
  const { L, lang, can } = useApp();
  const [gh, setGh] = useState('');
  const ghs = useApi<any>('/greenhouses?pageSize=100'); const cat = useApi<any>('/scouting/catalog');
  const q = useApi<any>('/scouting-records?pageSize=200' + (gh ? '&greenhouse_id=' + gh : ''), { deps: [gh] });
  const name = (code: string) => { const c = cat.data ? cat.data.rows.filter((x: any) => x.code === code)[0] : null; return c ? (lang === 'zh' ? c.zh || c.en : c.en) : code; };
  return <Panel title={L('Scouting Log', '巡查记录')} right={<><Select value={gh} onChange={setGh} options={[{ value: '', label: L('All greenhouses', '全部温室') }].concat((ghs.data ? ghs.data.rows : []).map((x: any) => ({ value: String(x.id), label: x.code })))} /><Link href="/ai?tab=scouting">{L('New scouting round (AI Insights)', '新建巡查（智能分析）')}</Link></>}>
    <Async q={q}>{(x) => <Table rows={x.rows.filter((r: any) => r.severity > 0)} columns={[
      { key: 'observed_on', label: L('Date', '日期'), render: (r: any) => d(r.observed_on) }, { key: 'round_no', label: L('Round', '轮次') },
      { key: 'gh', label: L('Location', '位置'), render: (r: any) => r.greenhouse_code + (r.zone_code ? ' / ' + r.zone_code : '') + (r.batch_no ? ' · ' + r.batch_no : '') },
      { key: 'pest', label: L('Pest / disease', '病虫害'), render: (r: any) => name(r.pest_code) },
      { key: 'severity', label: L('Severity', '严重度'), render: (r: any) => <Sev v={r.severity} /> },
      { key: 'incidence_pct', label: L('Incidence', '发生率'), num: true, render: (r: any) => r.incidence_pct === null ? '—' : num(r.incidence_pct, 1) + '%' },
      { key: 'action_taken', label: L('Action', '措施'), render: (r: any) => <span className="dim" style={{ whiteSpace: 'normal' }}>{r.action_taken || ''}</span> },
      { key: 'a', label: '', render: (r: any) => can('scouting:write') ? <Btn size="sm" icon={<SprayCan size={14} />} onClick={() => onTreat(r)}>{L('Treat', '防治')}</Btn> : null }
    ]} empty={L('No pest or disease found in the scouting log', '巡查记录中未发现病虫害')} />}</Async>
    <p className="dim" style={{ fontSize: 12, marginBottom: 0 }}>{L('Findings (severity ≥ 1). "Treat" records a treatment linked to the observation; its severity is the efficacy baseline.', '已发现记录（严重度 ≥ 1）。“防治”将记录与该观测关联的防治措施，其严重度作为防效基线。')}</p>
  </Panel>;
}

export default function PestsPage() {
  const { L, can } = useApp();
  const [tab, setTab] = useState('board'); const [form, setForm] = useState<any>(null); const [n, setN] = useState(0);
  const board = useApi<any>('/pest-treatments/board', { deps: [n], refreshMs: 60000 });
  const recent = useApi<any>('/pest-treatments?from=' + addDays(today(), -30), { deps: [n] });
  const eff = useApi<any>('/pest-treatments/efficacy?days=14', { deps: [n] });
  const measured = eff.data ? eff.data.rows.filter((r: any) => r.efficacy_pct !== null) : [];
  return <>
    <div className="page-head"><h1 className="page-title">{L('Pest & Disease', '病虫害管理')}</h1><div className="spacer" />
      <Link href="/harvest">{L('Harvest board', '采收看板')}</Link>
      {can('scouting:write') && <Btn kind="accent" icon={<Plus size={16} />} onClick={() => setForm({ method: 'chemical', applied_at: today() + ' ' + new Date().toTimeString().slice(0, 5) })}>{L('Record Treatment', '记录防治')}</Btn>}
    </div>
    <div className="kpis">
      <Kpi icon={<Ban size={24} />} color="var(--critical)" label={L('Re-entry intervals running', '生效中的禁入期')} value={board.data ? board.data.rei_active : '—'} />
      <Kpi icon={<ShieldAlert size={24} />} color="var(--serious)" label={L('Pre-harvest intervals running', '生效中的安全间隔期')} value={board.data ? board.data.phi_active : '—'} />
      <Kpi icon={<SprayCan size={24} />} color="var(--s2)" label={L('Treatments (30 days)', '防治次数（30 天）')} value={recent.data ? recent.data.rows.filter((r: any) => r.status === 'applied').length : '—'} />
      <Kpi icon={<Gauge size={24} />} color="var(--good)" label={L('Mean efficacy', '平均防效')} value={measured.length ? num(measured.reduce((s: number, r: any) => s + r.efficacy_pct, 0) / measured.length, 0) : '—'} unit={measured.length ? '%' : undefined} sub={measured.length ? 'n=' + measured.length : L('needs follow-up scouting', '需后续巡查')} />
    </div>
    <div className="mb-tabs"><Tabs value={tab} onChange={setTab} tabs={[{ key: 'board', label: L('REI / PHI board', '禁入 / 安全间隔看板') }, { key: 'treatments', label: L('Treatments', '防治记录') }, { key: 'efficacy', label: L('Efficacy', '防治效果') }, { key: 'progression', label: L('Progression', '发展进程') }, { key: 'advice', label: L('Treatment advice', '防治建议') }, { key: 'scouting', label: L('Scouting log', '巡查记录') }]} /></div>
    {tab === 'board' && <BoardTab reload={n} />}
    {tab === 'treatments' && <TreatmentsTab reload={n} onChanged={() => setN((x) => x + 1)} />}
    {tab === 'efficacy' && <EfficacyTab reload={n} />}
    {tab === 'progression' && <ProgressionTab reload={n} />}
    {tab === 'advice' && <AdviceTab onUse={(p) => setForm(Object.assign({}, p, { applied_at: today() + ' ' + new Date().toTimeString().slice(0, 5) }))} />}
    {tab === 'scouting' && <ScoutingTab onTreat={(r) => setForm({ scouting_id: r.id, greenhouse_id: r.greenhouse_id, zone_id: r.zone_id, batch_id: r.batch_id, pest_code: r.pest_code, method: 'chemical', applied_at: today() + ' ' + new Date().toTimeString().slice(0, 5) })} />}
    {form && <TreatmentForm initial={form} onClose={() => setForm(null)} onSaved={() => setN((x) => x + 1)} />}
    <p className="dim" style={{ fontSize: 12 }}><Clock size={12} /> {L('REI: nobody enters the treated area without protective equipment until it ends. PHI: the crop of the treated greenhouse / zone / batch may not be harvested before it ends - the Harvest page and batch completion refuse it unless overridden with a documented reason.', 'REI：期满前未穿戴防护装备不得进入处理区域。PHI：期满前不得采收处理温室 / 区域 / 批次的作物——采收页面和批次完成将拒绝，除非填写书面理由覆盖。')} <ClipboardCheck size={12} /></p>
  </>;
}
