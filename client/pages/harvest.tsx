import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { Wheat, Scale, CheckCircle2, Timer, Users, CalendarClock, Plus, Trash2, ShieldAlert, BrainCircuit, AlertTriangle } from 'lucide-react';
import { useApp } from '../lib/app';
import { api, useApi, ApiError } from '../lib/api';
import { num, d, today, addDays } from '../lib/format';
import { Panel, Kpi, Async, Pill, Btn, Table, Tabs, Modal, Select, Toggle, Empty, Confirm } from '../components/ui';
import { BarChart, LineChart, Donut, SERIES } from '../components/charts';
import { CrudPanel } from '../components/crud';

const GRADES = ['A', 'B', 'C', 'Rejected'];
const GRADE_COLOR: Record<string, string> = { A: SERIES[0], B: SERIES[1], C: SERIES[2], Rejected: SERIES[3], ungraded: 'var(--s-other)' };

/* ---------------- Rejected products (PRM-008): reason codes, disposition, rejection rate ---------------- */
function RejectionsTab({ from, to }: { from: string; to: string }) {
  const { L, lang, can } = useApp();
  const [n, setN] = useState(0); const [reason, setReason] = useState('all');
  const REASONS: [string, string][] = [['pest_damage', L('Pest damage', '虫害')], ['disease', L('Disease', '病害')], ['mechanical_damage', L('Mechanical damage', '机械损伤')], ['size_out_of_spec', L('Size out of spec', '规格不符')], ['shape_defect', L('Misshapen', '畸形')], ['colour_defect', L('Colour defect', '着色不良')], ['overripe', L('Overripe', '过熟')], ['underripe', L('Underripe', '未熟')], ['cracking', L('Cracking', '裂果')], ['sunscald', L('Sunscald', '日灼')], ['residue_over_mrl', L('Residue over MRL', '农残超标')], ['contamination', L('Contamination', '污染')], ['decay', L('Decay / rot', '腐烂')], ['other', L('Other', '其他')]];
  const DISP: [string, string][] = [['discard', L('Discard', '销毁')], ['compost', L('Compost', '堆肥')], ['animal_feed', L('Animal feed', '饲料')], ['downgrade', L('Downgrade', '降级销售')], ['rework', L('Rework / re-sort', '返工分拣')], ['returned', L('Returned by customer', '客户退回')]];
  const lab = (list: [string, string][], k: string) => (list.find((x) => x[0] === k) || [k, k])[1];
  const sm = useApi<any>('/harvest/rejections/summary?from=' + from + '&to=' + to, { deps: [from, to, n] });
  const s = sm.data;
  return <>
    {s && <div className="kpis">
      <Kpi icon={<AlertTriangle size={24} />} color="var(--serious)" label={L('Rejected', '剔除量')} value={num(s.rejected_kg, 1)} unit="kg" sub={s.count + L(' records', ' 条记录')} />
      <Kpi icon={<Scale size={24} />} color="var(--warning)" label={L('Rejection rate', '剔除率')} value={s.rejection_pct !== null ? num(s.rejection_pct, 2) : '—'} unit="%" sub={L('of ', '占采收 ') + num(s.harvested_kg, 0) + ' kg'} />
      <Kpi icon={<CheckCircle2 size={24} />} color="var(--good)" label={L('Recovered (downgrade / rework)', '回收（降级/返工）')} value={num(s.recovered_kg, 1)} unit="kg" />
      <Kpi icon={<Trash2 size={24} />} color="var(--critical)" label={L('Lost', '损失')} value={num(s.lost_kg, 1)} unit="kg" />
    </div>}
    {s && s.count > 0 && <div className="grid2">
      <Panel title={L('Rejected kg by reason', '按原因剔除量')}><BarChart x={s.by_reason.map((r: any) => lab(REASONS, r.key))} series={[{ name: 'kg', color: SERIES[3], values: s.by_reason.map((r: any) => r.kg) }]} unit=" kg" digits={1} /></Panel>
      <Panel title={L('Disposition', '处置方式')}><Donut data={s.by_disposition.map((r: any, i: number) => ({ label: lab(DISP, r.key), value: r.kg, color: SERIES[i % SERIES.length] }))} center={num(s.rejected_kg, 0)} sub="kg" unit=" kg" /></Panel>
    </div>}
    <CrudPanel title={L('Rejected products', '剔除产品记录')} path="/product-rejections" noun={L('rejection', '剔除记录')} canWrite={can('production:write')} canDelete={can('production:write')}
      query={'reason_code=' + reason} refreshKey={n} onChanged={() => setN((x) => x + 1)} initial={{ rejected_on: today(), disposition: 'discard' }}
      right={<Select value={reason} onChange={setReason} options={[{ value: 'all', label: L('All reasons', '全部原因') }].concat(REASONS.map((r) => ({ value: r[0], label: r[1] })))} />}
      empty={L('No rejected products recorded', '暂无剔除记录')}
      columns={[
        { key: 'rejection_no', label: L('No.', '编号'), render: (r: any) => <b>{r.rejection_no}</b> },
        { key: 'rejected_on', label: L('Date', '日期'), render: (r: any) => d(r.rejected_on) },
        { key: 'batch_no', label: L('Batch', '批次'), render: (r: any) => <>{r.batch_no} <span className="dim">{r.greenhouse_code} · {lang === 'zh' && r.crop_name_zh ? r.crop_name_zh : r.crop_name}</span></> },
        { key: 'quantity_kg', conv: true, label: L('kg', '千克'), render: (r: any) => num(r.quantity_kg, 1) },
        { key: 'reason_code', label: L('Reason', '原因'), render: (r: any) => <span className="tag">{lab(REASONS, r.reason_code)}</span> },
        { key: 'disposition', label: L('Disposition', '处置'), render: (r: any) => lab(DISP, r.disposition) + (Number(r.recovered_kg) > 0 ? ' (' + num(r.recovered_kg, 1) + ' kg ' + L('recovered', '回收') + ')' : '') },
        { key: 'harvest_no', label: L('Harvest', '采收单'), render: (r: any) => r.harvest_no || '—' },
        { key: 'notes', label: L('Notes', '备注'), render: (r: any) => r.notes || '' }
      ]}
      fields={[
        { name: 'batch_id', label: L('Batch', '批次'), type: 'select', required: true, optionsFrom: { path: '/batches?pageSize=300', label: (r) => r.batch_no + ' · ' + (lang === 'zh' && r.crop_name_zh ? r.crop_name_zh : r.crop_name || '') } },
        { name: 'harvest_id', label: L('Harvest record (optional)', '采收单（可选）'), type: 'select', optionsFrom: { path: '/harvest/records?pageSize=200', label: (r) => r.harvest_no + ' · ' + r.batch_no + ' · ' + num(r.quantity_kg, 1) + ' kg' } },
        { name: 'rejected_on', label: L('Date', '日期'), type: 'date', required: true },
        { name: 'quantity_kg', label: L('Quantity (kg)', '数量 (kg)'), type: 'number', required: true, step: '0.01' },
        { name: 'reason_code', label: L('Reason', '原因'), type: 'select', required: true, options: REASONS.map((r) => ({ value: r[0], label: r[1] })) },
        { name: 'disposition', label: L('Disposition', '处置方式'), type: 'select', required: true, options: DISP.map((r) => ({ value: r[0], label: r[1] })) },
        { name: 'recovered_kg', label: L('Recovered kg', '回收量 (kg)'), type: 'number', step: '0.01', showIf: (v: any) => v.disposition === 'downgrade' || v.disposition === 'rework', hint: L('Sold as a lower grade or re-sorted into saleable product', '降级销售或重新分拣为可售产品') },
        { name: 'notes', label: L('Notes', '备注'), full: true }
      ]} />
  </>;
}

/* ---------------- Record a harvest (with the pre-harvest interval check) ---------------- */
function HarvestForm({ batchId, onClose, onSaved }: { batchId: number | null; onClose: () => void; onSaved: () => void }) {
  const { L, lang, toast } = useApp();
  const batches = useApi<any>('/batches?pageSize=100&status=in_progress');
  const held = useApi<any>('/batches?pageSize=100&status=on_hold');
  const emps = useApi<any>('/employees?pageSize=200');
  const [v, setV] = useState<any>({ batch_id: batchId || '', harvested_on: today(), grade: 'A', final: false, override_quality: false });
  const [phi, setPhi] = useState<any>(null); const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  const set = (k: string, x: any) => setV((o: any) => Object.assign({}, o, { [k]: x }));
  useEffect(() => {
    setPhi(null);
    if (!v.batch_id || !v.harvested_on) return;
    api<any>('/harvest/phi-check?batch_id=' + v.batch_id + '&date=' + v.harvested_on).then(setPhi).catch(() => setPhi(null));
  }, [v.batch_id, v.harvested_on]);
  const options = ([] as any[]).concat(batches.data ? batches.data.rows : [], held.data ? held.data.rows : []).map((b: any) => ({ value: b.id, label: b.batch_no + ' · ' + (lang === 'zh' && b.crop_name_zh ? b.crop_name_zh : b.crop_name) + ' · ' + b.greenhouse_code }));
  const blocked = phi && !phi.ok;
  const save = async () => {
    setBusy(true); setErr(null);
    try {
      const body: any = { batch_id: Number(v.batch_id), harvested_on: v.harvested_on, quantity_kg: v.quantity_kg === '' ? null : v.quantity_kg, grade: v.grade || null, employee_id: v.employee_id || null, crew_size: v.crew_size || null, labour_hours: v.labour_hours || null, destination: v.destination || null, notes: v.notes || null, final: v.final ? 1 : 0 };
      if (blocked) body.phi_override_reason = v.phi_override_reason || '';
      if (v.final && v.override_quality) body.override_quality = 1;
      const r = await api<any>('/harvest/records', { method: 'POST', body });
      toast(L('Harvest ', '采收 ') + r.harvest_no + L(' recorded', ' 已记录') + (r.completed ? L(' - batch completed', ' —— 批次已完成') : ''), 'success');
      if (r.rei_warning) toast(L('Re-entry interval still running in this greenhouse - check protective equipment', '该温室仍处于禁止进入期——请检查防护装备'), 'error');
      onSaved(); onClose();
    } catch (e) {
      const ae = e as ApiError; setErr(ae.message);
      if (ae.details && ae.details.phi) setPhi(ae.details.phi);
    } finally { setBusy(false); }
  };
  return <Modal wide title={L('Record Harvest', '记录采收')} onClose={onClose} footer={<><Btn onClick={onClose}>{L('Cancel', '取消')}</Btn><Btn kind="primary" busy={busy} onClick={save} disabled={!v.batch_id || (blocked && String(v.phi_override_reason || '').trim().length < 5)}>{v.final ? L('Record final harvest', '记录最终采收') : L('Record harvest', '记录采收')}</Btn></>}>
    <div className="form-grid">
      <div className="field"><label>{L('Batch', '批次')} *</label><Select value={v.batch_id} onChange={(x) => set('batch_id', x)} options={[{ value: '', label: L('— select —', '— 请选择 —') }].concat(options)} /></div>
      <div className="field"><label>{L('Harvest date', '采收日期')} *</label><input className="input" type="date" max={today()} value={v.harvested_on} onChange={(e) => set('harvested_on', e.target.value)} /></div>
      <div className="field"><label>{L('Quantity (kg)', '数量 (kg)')} *</label><input className="input" type="number" min={0} step="any" value={v.quantity_kg || ''} onChange={(e) => set('quantity_kg', e.target.value)} /></div>
      <div className="field"><label>{L('Grade', '等级')}</label><Select value={v.grade} onChange={(x) => set('grade', x)} options={[{ value: '', label: L('— none —', '— 无 —') }].concat(GRADES.map((g) => ({ value: g, label: g })))} /></div>
      <div className="field"><label>{L('Crew leader / picker', '采收负责人')}</label><Select value={v.employee_id || ''} onChange={(x) => set('employee_id', x)} options={[{ value: '', label: L('— none —', '— 无 —') }].concat((emps.data ? emps.data.rows : []).map((e: any) => ({ value: e.id, label: e.code + ' · ' + e.name })))} /></div>
      <div className="field"><label>{L('Crew size', '采收人数')}</label><input className="input" type="number" min={1} value={v.crew_size || ''} onChange={(e) => set('crew_size', e.target.value)} /></div>
      <div className="field"><label>{L('Labour hours (total)', '总工时')}</label><input className="input" type="number" min={0} step="any" value={v.labour_hours || ''} onChange={(e) => set('labour_hours', e.target.value)} /></div>
      <div className="field"><label>{L('Destination / storage', '去向 / 储存')}</label><input className="input" maxLength={150} value={v.destination || ''} onChange={(e) => set('destination', e.target.value)} placeholder={L('e.g. Cold store 1', '如：冷库 1')} /></div>
      <div className="field" style={{ gridColumn: '1 / -1' }}><label>{L('Notes', '备注')}</label><input className="input" maxLength={255} value={v.notes || ''} onChange={(e) => set('notes', e.target.value)} /></div>
      <div className="field" style={{ gridColumn: '1 / -1' }}><Toggle on={!!v.final} onChange={(x) => set('final', x)} label={L('Final harvest - complete the batch', '最终采收——完成批次')} />
        <span className="hint">{L('The final harvest runs the same quality gates as completing the batch (open NCRs, failed inspections, CPS climate compliance) and sets the harvest date.', '最终采收与完成批次执行相同的质量关卡（未关闭不合格报告、不合格检验、CPS 环境达标），并设置采收日期。')}</span></div>
      {v.final && <div className="field" style={{ gridColumn: '1 / -1' }}><Toggle on={!!v.override_quality} onChange={(x) => set('override_quality', x)} label={L('Approve despite failed inspections / climate risk', '尽管检验不合格或环境风险仍批准')} /></div>}
    </div>
    {phi && phi.ok && <p className="dim" style={{ fontSize: 12.5 }}><CheckCircle2 size={14} color="var(--good)" /> {L('No pre-harvest interval running for this batch on this date.', '该批次在此日期无安全间隔期限制。')}</p>}
    {blocked && <div className="mt" style={{ border: '1px solid var(--critical)', borderRadius: 8, padding: 12 }}>
      <b style={{ color: 'var(--critical)' }}><ShieldAlert size={16} /> {L('Pre-harvest interval - harvest not allowed before ', '安全间隔期——此日期前禁止采收：')}{phi.clear_on}</b>
      <ul style={{ margin: '6px 0', paddingLeft: 18, fontSize: 13 }}>{phi.phi.map((t: any) => <li key={t.id}>{t.treatment_no} · {t.product || t.pest_code} ({lang === 'zh' && t.pest_name_zh ? t.pest_name_zh : t.pest_name}) · {L('applied', '施用')} {d(t.applied_at)} · PHI {t.phi_days} {L('d', '天')}</li>)}</ul>
      <div className="field"><label>{L('Override reason (required, audited)', '覆盖理由（必填，记入审计）')}</label><input className="input" maxLength={255} value={v.phi_override_reason || ''} onChange={(e) => set('phi_override_reason', e.target.value)} placeholder={L('e.g. residue test passed, lab report no.', '如：残留检测合格，报告编号')} /></div>
    </div>}
    {phi && phi.rei && phi.rei.length > 0 && <p style={{ color: 'var(--serious)', fontSize: 13 }}><AlertTriangle size={14} /> {L('Re-entry interval running until ', '禁止进入期至 ')}{phi.rei.map((t: any) => t.rei_until.slice(0, 16)).join(', ')}</p>}
    {err && <p style={{ color: 'var(--critical)' }}>{err}</p>}
  </Modal>;
}

/* ---------------- Board ---------------- */
function BoardTab({ onRecord, reload }: { onRecord: (id: number) => void; reload: number }) {
  const { L, lang, can } = useApp();
  const [days, setDays] = useState('14');
  const q = useApi<any>('/harvest/board?days=' + days, { deps: [days, reload] });
  return <Panel title={<span className="row"><CalendarClock size={17} />{L('Harvest-ready Board', '待采收看板')}</span>} right={<Select value={days} onChange={setDays} options={['7', '14', '30', '60'].map((x) => ({ value: x, label: L('Next ' + x + ' days', '未来 ' + x + ' 天') }))} />}>
    <Async q={q}>{(x) => <Table rows={x.rows} rowKey={(r: any) => r.batch_id} columns={[
      { key: 'batch_no', label: L('Batch', '批次'), render: (r: any) => <b style={{ color: 'var(--primary-2)' }}>{r.batch_no}</b> },
      { key: 'crop', label: L('Crop', '作物'), render: (r: any) => lang === 'zh' && r.crop_name_zh ? r.crop_name_zh : r.crop_name },
      { key: 'gh', label: L('Location', '位置'), render: (r: any) => r.greenhouse_code + (r.zone_code ? ' / ' + r.zone_code : '') },
      { key: 'age_days', label: L('Age (d)', '天数'), num: true },
      { key: 'expected', label: L('Expected harvest', '预计采收'), render: (r: any) => <span>{d(r.expected)} <span className="dim" style={{ fontSize: 12 }}>({r.expected_source === 'plan' ? L('plan', '计划') : r.expected_source === 'model' ? L('model estimate', '模型估计') : L('crop cycle', '作物周期')})</span></span> },
      { key: 'days_left', label: L('Days left', '剩余天数'), num: true, render: (r: any) => <span style={{ color: r.days_left < 0 ? 'var(--critical)' : r.ready ? 'var(--serious)' : undefined, fontWeight: r.ready ? 700 : undefined }}>{r.days_left}</span> },
      { key: 'model', label: L('Model estimate', '模型估计'), render: (r: any) => r.model_date ? <span className="dim">{d(r.model_date)}{r.model_kg !== null ? ' · ' + num(r.model_kg) + ' kg' : ''}</span> : <span className="dim">—</span> },
      { key: 'harvested_kg', label: L('Harvested', '已采收'), num: true, render: (r: any) => r.harvests ? num(r.harvested_kg, 1) + ' kg (' + r.harvests + ')' : '—' },
      { key: 'phi', label: L('PHI / REI', '安全间隔 / 禁入'), render: (r: any) => <span>{r.phi_ok ? <Pill status="good" label={L('Harvest allowed', '可采收')} /> : <span title={r.phi.map((t: any) => t.treatment_no + ' ' + (t.product || '')).join('; ')}><Pill status="critical" label={L('PHI until ', '安全期至 ') + r.phi_clear_on} /></span>}{r.rei.length > 0 && <> <Pill status="warning" label={L('No entry until ', '禁入至 ') + r.rei[0].rei_until.slice(5, 16)} /></>}</span> },
      { key: 'a', label: '', render: (r: any) => can('production:write') ? <Btn size="sm" icon={<Wheat size={14} />} onClick={() => onRecord(r.batch_id)}>{L('Harvest', '采收')}</Btn> : null }
    ]} empty={L('No growing batches', '没有在种批次')} />}</Async>
    <p className="dim" style={{ fontSize: 12, marginBottom: 0 }}>{L('Expected harvest: the batch plan; without a plan date the model estimate (Forecast tab), else the crop catalogue cycle. Rows within the horizon are highlighted.', '预计采收：批次计划日期；无计划日期时用模型估计（预测页），否则用作物目录周期。处于期限内的行高亮显示。')}</p>
  </Panel>;
}

/* ---------------- Harvest log ---------------- */
function LogTab({ reload }: { reload: number }) {
  const { L, lang, can, toast } = useApp();
  const [from, setFrom] = useState(addDays(today(), -90)); const [to, setTo] = useState(today());
  const q = useApi<any>('/harvest/records?from=' + from + '&to=' + to, { deps: [from, to, reload] });
  const [del, setDel] = useState<any>(null);
  return <Panel title={L('Harvest Log', '采收记录')} right={<><input className="input" type="date" value={from} onChange={(e) => setFrom(e.target.value)} aria-label={L('From', '从')} /><span className="dim">→</span><input className="input" type="date" value={to} onChange={(e) => setTo(e.target.value)} aria-label={L('To', '至')} /></>}>
    <Async q={q}>{(x) => <Table rows={x.rows} columns={[
      { key: 'harvested_on', label: L('Date', '日期'), render: (r: any) => d(r.harvested_on) }, { key: 'harvest_no', label: L('Harvest no.', '采收单号') },
      { key: 'batch_no', label: L('Batch', '批次'), render: (r: any) => <span>{r.batch_no} <span className="dim">{lang === 'zh' && r.crop_name_zh ? r.crop_name_zh : r.crop_name} · {r.greenhouse_code}</span></span> },
      { key: 'quantity_kg', conv: true, label: L('Quantity', '数量'), num: true, render: (r: any) => num(r.quantity_kg, 1) + ' kg' },
      { key: 'grade', label: L('Grade', '等级'), render: (r: any) => r.grade || '—' },
      { key: 'employee_name', label: L('Crew', '采收人员'), render: (r: any) => (r.employee_name || '—') + (r.crew_size ? ' ×' + r.crew_size : '') },
      { key: 'labour_hours', label: L('Labour h', '工时'), num: true, render: (r: any) => r.labour_hours === null ? '—' : num(r.labour_hours, 1) },
      { key: 'kgph', label: L('kg / h', 'kg/工时'), num: true, render: (r: any) => r.kg_per_labour_hour === null ? '—' : num(r.kg_per_labour_hour, 1) },
      { key: 'destination', label: L('Destination', '去向'), render: (r: any) => r.destination || '—' },
      { key: 'type', label: L('Type', '类型'), render: (r: any) => <span>{r.is_final ? <Pill status="completed" label={L('Final', '最终')} /> : <Pill status="partial" label={L('Partial', '部分')} />}{r.phi_override_reason && <span title={r.phi_override_reason}> <Pill status="critical" label={L('PHI override', 'PHI 覆盖')} /></span>}{r.demo ? <span className="tag" style={{ marginLeft: 4 }}>DEMO</span> : null}</span> },
      { key: 'a', label: '', render: (r: any) => can('production:write') && r.batch_status !== 'completed' ? <button className="act" title={L('Delete', '删除')} onClick={() => setDel(r)}><Trash2 size={15} /></button> : null }
    ]} empty={L('No harvests in this period', '该期间无采收记录')} />}</Async>
    {del && <Confirm danger title={L('Delete harvest record', '删除采收记录')} message={del.harvest_no + ' · ' + num(del.quantity_kg, 1) + ' kg'} onClose={() => setDel(null)} onConfirm={() => api('/harvest/records/' + del.id, { method: 'DELETE' }).then(() => { toast(L('Deleted', '已删除'), 'success'); q.reload(); }).catch((e) => toast(e.message, 'error'))} />}
  </Panel>;
}

/* ---------------- Analytics ---------------- */
function AnalyticsTab({ ov }: { ov: any }) {
  const { L, lang } = useApp();
  if (!ov) return <Empty />;
  const nm = (r: any) => lang === 'zh' && r.name_zh ? r.name_zh : r.name;
  return <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(380px, 1fr))', alignItems: 'start' }}>
    <Panel title={L('Yield per m² by crop (completed batches)', '各作物单位面积产量（已完成批次）')}>{ov.by_crop.length ? <BarChart x={ov.by_crop.map(nm)} series={[{ name: L('kg/m²', 'kg/m²'), color: SERIES[0], values: ov.by_crop.map((r: any) => r.kg_m2) }]} unit=" kg/m²" digits={2} /> : <Empty />}</Panel>
    <Panel title={L('Yield per m² by greenhouse', '各温室单位面积产量')}>{ov.by_greenhouse.length ? <BarChart x={ov.by_greenhouse.map(nm)} series={[{ name: L('kg/m²', 'kg/m²'), color: SERIES[1], values: ov.by_greenhouse.map((r: any) => r.kg_m2) }]} unit=" kg/m²" digits={2} /> : <Empty />}</Panel>
    <Panel title={L('Harvested per week', '每周采收量')}>{ov.by_week.length ? <BarChart x={ov.by_week.map((r: any) => r.week)} xFormat={(s) => s.slice(5)} series={[{ name: L('kg', 'kg'), color: SERIES[2], values: ov.by_week.map((r: any) => r.kg) }]} unit=" kg" /> : <Empty />}</Panel>
    <Panel title={L('Weekly yield per m² of the batches harvested', '每周采收批次的单位面积产量')}>{ov.by_week.length ? <LineChart x={ov.by_week.map((r: any) => r.week)} xFormat={(s) => s.slice(5)} series={[{ name: L('kg/m²', 'kg/m²'), color: SERIES[3], values: ov.by_week.map((r: any) => r.kg_m2) }]} unit=" kg/m²" digits={2} markers /> : <Empty />}</Panel>
    <Panel title={L('Grade distribution (by weight)', '等级分布（按重量）')}>{ov.grades.length ? <Donut data={ov.grades.map((g: any) => ({ label: g.grade === 'ungraded' ? L('Ungraded', '未分级') : g.grade, value: g.kg, color: GRADE_COLOR[g.grade], display: num(g.kg) + ' kg · ' + num(g.pct, 1) + '%' }))} center={num(ov.kpis.harvested_kg)} sub="kg" legend /> : <Empty />}</Panel>
    <Panel title={L('Notes', '说明')}><p className="dim" style={{ fontSize: 13, marginTop: 0 }}>{L('Per-m² yields use the completed batches harvested in the period (batch yield / planted area). Weekly figures use every harvest record (and batches completed before partial harvests were recorded) in the week; their per-m² value divides by the area of the batches harvested that week.', '单位面积产量按期间内已完成批次计算（批次产量 / 种植面积）。每周数据包括该周所有采收记录（以及启用分次采收前完成的批次）；其单位面积值除以该周采收批次的面积。')}</p></Panel>
  </div>;
}

/* ---------------- Forecast (ONNX model) ---------------- */
function ForecastTab() {
  const { L, lang } = useApp();
  const q = useApi<any>('/harvest/forecast');
  return <Async q={q}>{(f) => !f.model ? <Panel title={L('Yield & Harvest-date Forecast', '产量与采收期预测')}><Empty>{f.note}</Empty></Panel> : <>
    <Panel title={<span className="row"><BrainCircuit size={17} />{L('Yield & Harvest-date Forecast', '产量与采收期预测')} <span className="tag">{L('Model estimate', '模型估计')}</span></span>}>
      <Table rows={f.rows} rowKey={(r: any) => r.batch_id} columns={[
        { key: 'batch_no', label: L('Batch', '批次'), render: (r: any) => <b>{r.batch_no}</b> },
        { key: 'crop', label: L('Crop', '作物'), render: (r: any) => (lang === 'zh' && r.crop_name_zh ? r.crop_name_zh : r.crop_name) + ' · ' + r.greenhouse_code },
        { key: 'start_date', label: L('Start', '开始'), render: (r: any) => d(r.start_date) + ' (' + r.age_days + ' ' + L('d', '天') + ')' },
        { key: 'planned_harvest', label: L('Planned harvest', '计划采收'), render: (r: any) => d(r.planned_harvest) },
        { key: 'predicted_date', label: L('Estimated harvest', '估计采收'), render: (r: any) => <span>{d(r.predicted_date)}{r.days_range && <span className="dim" style={{ fontSize: 12 }}> ({L('day', '第')} {r.days_range[0]}–{r.days_range[1]}{L('', ' 天')})</span>}</span> },
        { key: 'predicted_kg_m2', label: L('Est. yield kg/m²', '估计 kg/m²'), num: true, render: (r: any) => <span>{num(r.predicted_kg_m2, 2)}{r.kg_m2_range && <span className="dim" style={{ fontSize: 12 }}> ({num(r.kg_m2_range[0], 2)}–{num(r.kg_m2_range[1], 2)})</span>}</span> },
        { key: 'predicted_kg', label: L('Est. yield kg', '估计产量 kg'), num: true, render: (r: any) => r.predicted_kg === null ? '—' : num(r.predicted_kg) },
        { key: 'harvested_kg', label: L('Harvested', '已采收'), num: true, render: (r: any) => r.harvests ? num(r.harvested_kg, 1) : '—' },
        { key: 'climate', label: L('Climate inputs', '环境输入'), render: (r: any) => <span className="dim" style={{ fontSize: 12 }} title={L('Climate source: ', '环境来源：') + r.climate.source + ' · ' + L('compliance: ', '达标率来源：') + r.climate.compliance_source}>{num(r.climate.t_mean, 1)}°C · DLI {num(r.climate.dli_mean, 1)} · CO₂ {num(r.climate.co2_mean)} · {num(r.climate.compliance, 0)}%{r.climate.source !== 'measured' && ' · ' + (r.climate.source === 'recent' ? L('recent days', '近期数据') : L('assumed', '假设值'))}</span> },
        { key: 'flags', label: '', render: (r: any) => (r.out_of_range.length || r.clamped) ? <span title={L('Inputs outside the training range: ', '超出训练范围的输入：') + r.out_of_range.join(', ') + (r.clamped ? L(' · days limited to the crop cycle', ' · 天数已限制在作物周期内') : '')}><Pill status="warning" label={L('Low confidence', '置信度低')} /></span> : null }
      ]} empty={L('No growing batches', '没有在种批次')} />
      <p className="dim" style={{ fontSize: 12, marginBottom: 0 }}>{L('Every figure here is a model estimate, not a measurement. Ranges: ± the mean absolute error on held-out simulated batches. Climate inputs: the batch\'s measured days so far (else the greenhouse\'s recent days) and its CPS climate compliance.', '此处所有数值均为模型估计，并非实测。区间：留出模拟批次上的平均绝对误差。环境输入：该批次迄今的实测日数据（否则用温室近期数据）及其 CPS 环境达标率。')}</p>
    </Panel>
    <div className="grid mt" style={{ gridTemplateColumns: 'minmax(0,1fr) minmax(0,1fr)', alignItems: 'start' }}>
      <Panel title={L('Model card', '模型卡')}>
        <dl className="kv">
          <dt>{L('Model', '模型')}</dt><dd>harvest · v{f.model.version} · ONNX MLP {f.model.demo_data ? '· DEMO' : ''}</dd>
          <dt>{L('Trained on', '训练数据')}</dt><dd>{f.card ? f.card.trained_on : f.model.trained_on}</dd>
          {f.card && <><dt>{L('Validation', '验证')}</dt><dd>{f.card.validation}</dd>
            <dt>{L('Yield (held out)', '产量（留出集）')}</dt><dd>MAE {num(f.card.metrics.val.kg_m2_mae, 3)} kg/m² · R² {num(f.card.metrics.val.kg_m2_r2, 3)}</dd>
            <dt>{L('Days (held out)', '天数（留出集）')}</dt><dd>MAE {num(f.card.metrics.val.days_mae, 1)} d · R² {num(f.card.metrics.val.days_r2, 3)}</dd>
            {f.card.metrics.db_in_sample && <><dt>{L('Database harvests', '数据库采收')}</dt><dd>MAE {num(f.card.metrics.db_in_sample.kg_m2_mae, 3)} kg/m² · {num(f.card.metrics.db_in_sample.days_mae, 1)} d <span className="dim">({L('in-sample', '样本内')}, n={f.card.metrics.db_in_sample.n})</span></dd></>}
            <dt>{L('Algorithm', '算法')}</dt><dd>{f.card.algorithm}</dd>
            <dt>{L('Trained', '训练时间')}</dt><dd>{f.card.trained_at}</dd></>}
        </dl>
        {f.card && <p className="dim" style={{ fontSize: 12 }}>{f.card.simulation}</p>}
      </Panel>
      <Panel title={L('Estimate vs actual (completed batches)', '估计与实际对比（已完成批次）')}>
        <Table rows={f.accuracy.rows} rowKey={(r: any) => r.batch_id + '-' + r.model_version} columns={[
          { key: 'batch_no', label: L('Batch', '批次') }, { key: 'model_version', label: L('Model', '模型'), render: (r: any) => 'v' + r.model_version },
          { key: 'kg', label: 'kg/m²', num: true, render: (r: any) => num(r.predicted_kg_m2, 2) + ' → ' + num(r.actual_kg_m2, 2) },
          { key: 'days', label: L('Days', '天数'), num: true, render: (r: any) => num(r.predicted_days, 0) + ' → ' + r.actual_days },
          { key: 'made_on', label: L('Estimated on', '估计日期'), render: (r: any) => <>{d(r.made_on)}{r.hindcast && <span className="tag" style={{ marginLeft: 6 }} title={L('Predicted afterwards from the information available on that date (climate up to then), then compared with the harvest. The demo harvests are also part of the training data of the model, so this is not an independent test', '事后按该日期可得信息（截至当日的环境）预测，再与实际采收对比。演示采收数据也在模型训练集中，因此不是独立检验')}>{L('hindcast', '回测')}</span>}</> }
        ]} empty={L('No batch completed since it was forecast', '尚无预测后完成的批次')} />
        {f.accuracy.n > 0 && <p className="dim" style={{ fontSize: 12.5 }}>{L('Live error', '实际误差')}: MAE {num(f.accuracy.mae_kg_m2, 3)} kg/m² · {num(f.accuracy.mae_days, 1)} {L('days', '天')} (n={f.accuracy.n})</p>}
      </Panel>
    </div>
  </>}</Async>;
}

export default function HarvestPage() {
  const { L, can } = useApp();
  const [tab, setTab] = useState('board'); const [form, setForm] = useState<{ id: number | null } | null>(null); const [n, setN] = useState(0);
  const [from, setFrom] = useState(addDays(today(), -180)); const [to, setTo] = useState(today());
  const ov = useApi<any>('/harvest/overview?from=' + from + '&to=' + to, { deps: [from, to, n] });
  const k = ov.data ? ov.data.kpis : null;
  return <>
    <div className="page-head"><h1 className="page-title">{L('Harvest Management', '采收管理')}</h1><div className="spacer" />
      <input className="input" type="date" value={from} onChange={(e) => setFrom(e.target.value)} aria-label={L('From', '从')} /><span className="dim">→</span><input className="input" type="date" value={to} onChange={(e) => setTo(e.target.value)} aria-label={L('To', '至')} />
      <Link href="/batches">{L('Batches & traceability', '批次与追溯')}</Link>
      {can('production:write') && <Btn kind="accent" icon={<Plus size={16} />} onClick={() => setForm({ id: null })}>{L('Record Harvest', '记录采收')}</Btn>}
    </div>
    <div className="kpis">
      <Kpi icon={<Wheat size={24} />} color="var(--s1)" label={L('Harvested', '采收量')} value={k ? num(k.harvested_kg) : '—'} unit="kg" sub={k ? k.harvests + L(' harvests', ' 次采收') : undefined} />
      <Kpi icon={<CheckCircle2 size={24} />} color="var(--info)" label={L('Batches completed', '完成批次')} value={k ? k.batches_completed : '—'} />
      <Kpi icon={<Scale size={24} />} color="var(--s2)" label={L('Yield per m²', '单位面积产量')} value={k && k.kg_m2 !== null ? num(k.kg_m2, 2) : '—'} unit="kg/m²" />
      <Kpi icon={<CheckCircle2 size={24} />} color="var(--good)" label={L('Grade A share', 'A 级占比')} value={k && k.grade_a_pct !== null ? num(k.grade_a_pct, 1) : '—'} unit="%" />
      <Kpi icon={<Users size={24} />} color="var(--s5)" label={L('kg per labour hour', '每工时采收量')} value={k && k.kg_per_labour_hour !== null ? num(k.kg_per_labour_hour, 1) : '—'} title={L('Harvests with labour hours recorded', '已记录工时的采收')} />
      <Kpi icon={<Timer size={24} />} color="var(--serious)" label={L('Planned in 7 days', '7 天内计划采收')} value={k ? k.ready_7d : '—'} />
    </div>
    <div className="mb-tabs"><Tabs value={tab} onChange={setTab} tabs={[{ key: 'board', label: L('Harvest-ready', '待采收') }, { key: 'log', label: L('Harvest log', '采收记录') }, { key: 'analytics', label: L('Yield & grades', '产量与等级') }, { key: 'rejections', label: L('Rejected products', '剔除产品') }, { key: 'forecast', label: L('Forecast (model)', '预测（模型）') }]} /></div>
    {tab === 'board' && <BoardTab reload={n} onRecord={(id) => setForm({ id })} />}
    {tab === 'log' && <LogTab reload={n} />}
    {tab === 'analytics' && <AnalyticsTab ov={ov.data} />}
    {tab === 'rejections' && <RejectionsTab from={from} to={to} />}
    {tab === 'forecast' && <ForecastTab />}
    {form && <HarvestForm batchId={form.id} onClose={() => setForm(null)} onSaved={() => setN((x) => x + 1)} />}
  </>;
}
