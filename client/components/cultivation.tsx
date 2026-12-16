import React, { useEffect, useMemo, useState } from 'react';
import { Plus, Pencil, Trash2, Sprout, LayoutGrid, Building2, Wand2, LogOut, AlertTriangle, Download } from 'lucide-react';
import { useApp } from '../lib/app';
import { api, useApi } from '../lib/api';
import { num, d, today, CUR } from '../lib/format';
import { Panel, Async, Pill, Btn, Table, Select, Modal, Kpi, Empty, Confirm } from './ui';
import { ResourceForm, FieldDef } from './ResourceForm';
import { SERIES } from './charts';
import { subtypeLabel } from './DeviceControl';

type Tr = (en: string, zh: string) => string;
const BED_TYPES: [string, string, string][] = [['bed', 'Soil bed', '土壤畦'], ['bench', 'Bench', '苗床'], ['gutter', 'Gutter / slab row', '栽培槽'], ['trough', 'Trough', '种植槽'], ['nft_channel', 'NFT channel', 'NFT 管道'], ['pot_area', 'Pot area', '盆栽区'], ['other', 'Other', '其他']];
export const ACTIVITY_TYPES: [string, string, string][] = [['pruning', 'Pruning', '修剪'], ['training', 'Training / twisting', '吊蔓绕蔓'], ['pollination', 'Pollination', '授粉'], ['deleafing', 'Deleafing', '打叶'], ['topping', 'Topping', '打顶'],
  ['thinning', 'Thinning', '疏苗/疏果'], ['staking', 'Staking', '立支架'], ['disbudding', 'Disbudding', '抹芽'], ['spacing', 'Spacing', '拉开间距'], ['other', 'Other', '其他']];
const LOG_TYPES: [string, string, string][] = [['construction', 'Construction', '建造'], ['renovation', 'Renovation', '改造'], ['repair', 'Repair', '维修'], ['inspection', 'Inspection', '检查'], ['cleaning', 'Cleaning', '清洁'], ['disinfection', 'Disinfection', '消毒'], ['incident', 'Incident', '事件'], ['other', 'Other', '其他']];
const TL_TYPES: [string, string, string, string][] = [['log', 'Logbook', '日志', 'var(--s5)'], ['batch', 'Batches', '批次', 'var(--s1)'], ['planting', 'Planting', '定植', 'var(--s2)'], ['activity', 'Crop work', '农事', 'var(--s3)'], ['harvest', 'Harvest', '采收', 'var(--good)'],
  ['scouting', 'Scouting', '巡查', 'var(--s4)'], ['treatment', 'Treatments', '防治', 'var(--warning)'], ['maintenance', 'Maintenance', '维护', 'var(--s6)'], ['alarm', 'Alarms', '报警', 'var(--critical)'], ['control', 'Control', '控制', 'var(--s7)']];
const lbl = (list: [string, string, string, ...string[]][], k: string, lang: string) => { const x = list.filter((y) => y[0] === k)[0]; return x ? (lang === 'zh' ? x[2] : x[1]) : k; };
const opts = (list: [string, string, string, ...string[]][], lang: string) => list.map((x) => ({ value: x[0], label: lang === 'zh' ? x[2] : x[1] }));
/** Stable colour per crop (by id) from the chart palette. */
export const cropColor = (id: any) => SERIES[Math.abs(Number(id) || 0) % SERIES.length];
const cropName = (r: any, lang: string) => lang === 'zh' && r.crop_name_zh ? r.crop_name_zh : r.crop_name;

/* ---------------- Floor plan ---------------- */
function FloorPlan({ data, sel, onSelect }: { data: any; sel: number | null; onSelect: (id: number) => void }) {
  const { L, lang } = useApp();
  const g = data.greenhouse; const Lm = Number(g.length_m) || 1; const Wm = Number(g.width_m) || 1;
  const crops: Record<string, any> = {};
  data.beds.forEach((b: any) => b.plantings.forEach((p: any) => { crops[p.crop_id] = p; }));
  return <div>
    <svg viewBox={`-1 -1 ${Lm + 2} ${Wm + 2}`} style={{ width: '100%', height: 'auto', maxHeight: 460, display: 'block' }} role="img" aria-label={L('Floor plan', '平面图')}>
      <rect x={0} y={0} width={Lm} height={Wm} fill="var(--panel-2, rgba(127,127,127,.06))" stroke="var(--border)" strokeWidth={0.25} rx={0.4} />
      {data.zones.filter((z: any) => z.length_m !== null && z.width_m !== null).map((z: any) => <g key={z.id}>
        <rect x={Number(z.x_m)} y={Number(z.y_m)} width={Number(z.length_m)} height={Number(z.width_m)} fill="none" stroke="var(--text-dim, #889)" strokeDasharray="0.8 0.5" strokeWidth={0.15} />
        <text x={Number(z.x_m) + 0.6} y={Number(z.y_m) + Number(z.width_m) - 0.5} fontSize={1.3} fill="var(--text-dim, #889)">{z.code} · {z.zone_type}</text>
      </g>)}
      {data.beds.filter((b: any) => b.x_m !== null && b.length_m !== null).map((b: any) => {
        const p = b.plantings[0]; const out = b.status !== 'active';
        const fill = out ? 'rgba(220,60,60,.25)' : p ? cropColor(p.crop_id) : 'rgba(127,127,127,.18)';
        const vertical = Number(b.length_m) > Number(b.width_m) && Number(b.width_m) < 3;
        const w = vertical ? Number(b.width_m) : Number(b.length_m); const h = vertical ? Number(b.length_m) : Number(b.width_m);
        return <g key={b.id} style={{ cursor: 'pointer' }} onClick={() => onSelect(b.id)}>
          <title>{b.code + (p ? ' · ' + p.batch_no + ' · ' + cropName(p, lang) + ' · ' + p.days + L(' d', ' 天') : out ? ' · ' + L('out of service', '停用') : ' · ' + L('free', '空闲'))}</title>
          <rect x={Number(b.x_m)} y={Number(b.y_m)} width={w} height={h} fill={fill} fillOpacity={p ? 0.85 : 1} stroke={sel === b.id ? 'var(--primary-2, #2b6de8)' : out ? 'var(--critical)' : 'rgba(0,0,0,.25)'} strokeWidth={sel === b.id ? 0.45 : 0.08} rx={0.15} />
          {vertical && w >= 0.9 && h >= 6 && <text transform={`translate(${Number(b.x_m) + w / 2 + 0.35} ${Number(b.y_m) + 1}) rotate(90)`} fontSize={1} fill={p ? '#fff' : 'var(--text-dim, #667)'} style={{ pointerEvents: 'none', fontWeight: 600 }}>{b.code}{p ? ' · ' + p.batch_no : ''}</text>}
        </g>;
      })}
    </svg>
    <div className="row wrap" style={{ gap: 12, fontSize: 12.5, marginTop: 8 }}>
      {Object.keys(crops).map((k) => <span key={k} className="row" style={{ gap: 5 }}><span style={{ width: 12, height: 12, borderRadius: 3, background: cropColor(k) }} />{cropName(crops[k], lang)}</span>)}
      <span className="row" style={{ gap: 5 }}><span style={{ width: 12, height: 12, borderRadius: 3, background: 'rgba(127,127,127,.18)', border: '1px solid rgba(0,0,0,.2)' }} />{L('Free', '空闲')}</span>
      <span className="row" style={{ gap: 5 }}><span style={{ width: 12, height: 12, borderRadius: 3, background: 'rgba(220,60,60,.25)', border: '1px solid var(--critical)' }} />{L('Out of service', '停用检修')}</span>
    </div>
  </div>;
}

function bedFields(L: Tr, lang: string, ghId: number): FieldDef[] {
  return [
    { name: 'code', label: L('Code', '编码'), required: true },
    { name: 'zone_id', label: L('Zone', '区域'), type: 'select', optionsFrom: { path: '/zones?pageSize=100&greenhouse_id=' + ghId, label: (r) => r.code + ' · ' + r.name } },
    { name: 'bed_type', label: L('Type', '类型'), type: 'select', options: opts(BED_TYPES, lang) },
    { name: 'substrate', label: L('Substrate', '基质'), hint: L('Soil beds are checked for crop rotation; slabs, NFT and benches are not', '土壤畦会检查轮作；岩棉/椰糠、NFT 与苗床不检查') },
    { name: 'length_m', label: L('Length (m)', '长 (m)'), type: 'number' }, { name: 'width_m', label: L('Width (m)', '宽 (m)'), type: 'number' },
    { name: 'x_m', label: L('Position x (m)', '位置 x (m)'), type: 'number' }, { name: 'y_m', label: L('Position y (m)', '位置 y (m)'), type: 'number' },
    { name: 'plant_capacity', label: L('Plant capacity', '可种株数'), type: 'number' },
    { name: 'status', label: L('Status', '状态'), type: 'select', options: [{ value: 'active', label: L('Active', '启用') }, { value: 'out_of_service', label: L('Out of service', '停用检修') }, { value: 'inactive', label: L('Inactive', '停用') }] },
    { name: 'notes', label: L('Notes', '备注'), full: true }
  ];
}

/** ResourceForm posts to a fixed path; this one needs the zone in the URL. */
function GenerateBedsForm(p: { ghId: number; zones: any[]; onClose: () => void; onDone: () => void }) {
  const { L, lang, toast } = useApp();
  const usable = p.zones.filter((z) => z.length_m !== null && z.width_m !== null && ['production', 'nursery'].indexOf(z.zone_type) >= 0);
  const [v, setV] = useState<any>({ zone_id: usable[0] ? String(usable[0].id) : '', pitch_m: '3', bed_width_m: '1.2', margin_m: '1.5', bed_type: 'bed', substrate: 'Soil', plants_per_m: '4', prefix: '' });
  const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  const set = (k: string) => (e: any) => setV(Object.assign({}, v, { [k]: e && e.target ? e.target.value : e }));
  const save = async () => {
    setBusy(true); setErr('');
    try {
      const body: any = { bed_type: v.bed_type, substrate: v.substrate || null, prefix: v.prefix || null };
      ['pitch_m', 'bed_width_m', 'margin_m', 'plants_per_m'].forEach((k) => { if (v[k] !== '') body[k] = Number(v[k]); });
      const r = await api('/zones/' + v.zone_id + '/beds/generate', { method: 'POST', body });
      toast(L('Beds created: ', '已生成种植畦：') + r.created, 'success'); p.onDone(); p.onClose();
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  const F = (k: string, label: string, type = 'text', hint?: string) => <div className="field"><label>{label}</label><input className="input" type={type} value={v[k]} onChange={set(k)} />{hint && <div className="hint">{hint}</div>}</div>;
  return <Modal title={L('Generate beds for a zone', '为区域生成种植畦')} onClose={p.onClose} footer={<><span className="down" style={{ flex: 1, fontSize: 13 }}>{err}</span><Btn onClick={p.onClose}>{L('Cancel', '取消')}</Btn><Btn kind="primary" busy={busy} disabled={!v.zone_id} onClick={save}>{L('Generate', '生成')}</Btn></>}>
    {!usable.length ? <Empty>{L('No production or nursery zone has a position on the floor plan. Set it in Settings → Facilities → Zones.', '没有设置平面位置的生产/育苗区域。请在 设置 → 设施 → 区域 中设置。')}</Empty> : <div className="form-grid">
      <div className="field full"><label>{L('Zone', '区域')} *</label><Select value={v.zone_id} onChange={set('zone_id')} options={usable.map((z) => ({ value: String(z.id), label: z.code + ' · ' + z.name + ' (' + num(z.length_m) + ' × ' + num(z.width_m) + ' m)' }))} /></div>
      {F('pitch_m', L('Bed pitch: bed + path (m)', '畦距：畦+走道 (m)'), 'number')}{F('bed_width_m', L('Bed width (m)', '畦宽 (m)'), 'number')}
      {F('margin_m', L('Headland at each end (m)', '两端留空 (m)'), 'number')}{F('plants_per_m', L('Plants per metre of bed', '每米株数'), 'number', L('Sets each bed’s plant capacity', '用于计算每畦可种株数'))}
      <div className="field"><label>{L('Type', '类型')}</label><Select value={v.bed_type} onChange={set('bed_type')} options={opts(BED_TYPES, lang)} /></div>
      {F('substrate', L('Substrate', '基质'))}
      {F('prefix', L('Code prefix', '编码前缀'), 'text', L('Empty = zone code + "-B" (Z1-B01 …)', '留空 = 区域编码 + "-B"（Z1-B01 …）'))}
    </div>}
  </Modal>;
}

/* ---------------- Plant / transplant ---------------- */
export function PlantForm({ batch, ghId, beds, transplant, onClose, onDone }: { batch?: any; ghId?: number; beds?: number[]; transplant?: boolean; onClose: () => void; onDone: () => void }) {
  const { L, lang, toast } = useApp();
  const [batchId, setBatchId] = useState<string>(batch ? String(batch.id) : '');
  const [gh, setGh] = useState<string>(String(ghId || (batch && batch.greenhouse_id) || ''));
  const [method, setMethod] = useState(transplant ? 'transplanting' : 'planting');
  const [on, setOn] = useState(today()); const [plants, setPlants] = useState(''); const [notes, setNotes] = useState('');
  const [pick, setPick] = useState<number[]>(beds || []); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  const ghs = useApi<any>('/greenhouses?pageSize=100');
  const batches = useApi<any>(batch ? null : '/batches?status=in_progress&pageSize=200');
  const layout = useApi<any>(gh ? '/greenhouses/' + gh + '/layout' : null);
  const b = batch || (batches.data ? batches.data.rows.filter((x: any) => String(x.id) === batchId)[0] : null);
  const [warn, setWarn] = useState<any[]>([]);
  useEffect(() => {
    if (!b || !pick.length) { setWarn([]); return; }
    let live = true;
    api('/rotation/check?crop_id=' + b.crop_id + '&start_date=' + on + '&bed_ids=' + pick.join(',') + '&batch_id=' + b.id).then((r: any) => { if (live) setWarn(r.warnings); }).catch(() => { if (live) setWarn([]); });
    return () => { live = false; };
  }, [b && b.id, pick.join(','), on]);
  const free = layout.data ? layout.data.beds.filter((x: any) => x.status === 'active' && !x.plantings.length) : [];
  const byZone: Record<string, any[]> = {}; free.forEach((x: any) => { (byZone[x.zone_code || '—'] = byZone[x.zone_code || '—'] || []).push(x); });
  const toggle = (id: number) => setPick(pick.indexOf(id) >= 0 ? pick.filter((x) => x !== id) : pick.concat([id]));
  const cap = free.filter((x: any) => pick.indexOf(x.id) >= 0).reduce((s: number, x: any) => s + Number(x.plant_capacity || 0), 0);
  const save = async () => {
    if (!b) { setErr(L('Choose a batch', '请选择批次')); return; }
    setBusy(true); setErr('');
    try {
      const r = await api('/batches/' + b.id + '/plant', { method: 'POST', body: { method, planted_on: on, bed_ids: pick, plants: plants === '' ? null : Number(plants), notes: notes || null } });
      toast((method === 'transplanting' ? L('Transplanted to ', '已移栽到 ') : L('Planted in ', '已定植到 ')) + pick.length + L(' bed(s)', ' 个畦'), 'success');
      if (r.warnings && r.warnings.length) toast(r.warnings[0].message + (r.warnings.length > 1 ? ' (+' + (r.warnings.length - 1) + ')' : ''), 'info');
      onDone(); onClose();
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  return <Modal wide title={(method === 'transplanting' ? L('Transplant', '移栽') : L('Plant in beds', '定植到种植畦')) + (b ? ' · ' + b.batch_no : '')} onClose={onClose}
    footer={<><span className="down" style={{ flex: 1, fontSize: 13 }}>{err}</span><span className="dim" style={{ fontSize: 13 }}>{pick.length} {L('bed(s)', '个畦')}{cap ? ' · ' + L('capacity ', '容量 ') + num(cap) : ''}</span><Btn onClick={onClose}>{L('Cancel', '取消')}</Btn><Btn kind="primary" busy={busy} disabled={!pick.length || !b} onClick={save}>{L('Save', '保存')}</Btn></>}>
    <div className="form-grid">
      {!batch && <div className="field full"><label>{L('Batch', '批次')} *</label><Select value={batchId} onChange={(v) => { setBatchId(v); const x = batches.data && batches.data.rows.filter((y: any) => String(y.id) === v)[0]; if (x && !ghId) setGh(String(x.greenhouse_id)); }} options={[{ value: '', label: L('— select —', '— 请选择 —') }].concat(batches.data ? batches.data.rows.filter((x: any) => !ghId || x.greenhouse_id === ghId).map((x: any) => ({ value: String(x.id), label: x.batch_no + ' · ' + (lang === 'zh' && x.crop_name_zh ? x.crop_name_zh : x.crop_name) + (x.variety_name ? ' / ' + x.variety_name : '') + ' · ' + x.greenhouse_code + (x.zone_code ? '/' + x.zone_code : '') })) : [])} /></div>}
      <div className="field"><label>{L('Method', '方式')}</label><Select value={method} onChange={setMethod} options={[{ value: 'planting', label: L('Planting', '定植') }, { value: 'sowing', label: L('Direct sowing', '直播') }, { value: 'transplanting', label: L('Transplanting (moves the batch)', '移栽（批次转移）') }]} /></div>
      <div className="field"><label>{L('Date', '日期')}</label><input className="input" type="date" value={on} max={today()} onChange={(e) => setOn(e.target.value)} /></div>
      <div className="field"><label>{L('Greenhouse', '温室')}</label><Select value={gh} onChange={(v) => { setGh(v); setPick([]); }} options={ghs.data ? ghs.data.rows.filter((x: any) => method === 'transplanting' || !b || x.id === b.greenhouse_id).map((x: any) => ({ value: String(x.id), label: x.code + ' · ' + x.name })) : []} /></div>
      <div className="field"><label>{L('Plants (total)', '株数（合计）')}</label><input className="input" type="number" min={0} value={plants} onChange={(e) => setPlants(e.target.value)} placeholder={L('empty = bed capacity', '留空 = 畦容量')} /></div>
      <div className="field full"><label>{L('Notes', '备注')}</label><input className="input" value={notes} onChange={(e) => setNotes(e.target.value)} /></div>
    </div>
    <h4 style={{ margin: '12px 0 6px' }}>{L('Free beds', '空闲种植畦')}</h4>
    <Async q={layout}>{() => !free.length ? <Empty>{L('No free bed in this greenhouse', '该温室没有空闲种植畦')}</Empty> : <div style={{ maxHeight: 220, overflow: 'auto' }}>
      {Object.keys(byZone).sort().map((z) => <div key={z} style={{ marginBottom: 8 }}>
        <div className="row" style={{ gap: 8, fontSize: 12.5, marginBottom: 4 }}><b>{z}</b><span className="dim">{byZone[z][0].substrate || ''}</span><button className="link" style={{ fontSize: 12 }} onClick={() => { const ids = byZone[z].map((x) => x.id); const allIn = ids.every((i) => pick.indexOf(i) >= 0); setPick(allIn ? pick.filter((i) => ids.indexOf(i) < 0) : pick.concat(ids.filter((i) => pick.indexOf(i) < 0))); }}>{L('all / none', '全选/取消')}</button></div>
        <div className="row wrap" style={{ gap: 6 }}>{byZone[z].map((x) => <button key={x.id} type="button" className={'chip' + (pick.indexOf(x.id) >= 0 ? ' on' : '')} onClick={() => toggle(x.id)} title={num(x.length_m) + ' × ' + num(x.width_m) + ' m' + (x.plant_capacity ? ' · ' + x.plant_capacity + L(' plants', ' 株') : '')}
          style={{ padding: '4px 9px', borderRadius: 7, fontSize: 12.5, border: '1px solid ' + (pick.indexOf(x.id) >= 0 ? 'var(--primary-2)' : 'var(--border)'), background: pick.indexOf(x.id) >= 0 ? 'var(--primary-2)' : 'transparent', color: pick.indexOf(x.id) >= 0 ? '#fff' : 'inherit', cursor: 'pointer' }}>{x.code}</button>)}</div>
      </div>)}
    </div>}</Async>
    {warn.length > 0 && <div className="mt" style={{ border: '1px solid var(--warning)', borderRadius: 8, padding: '8px 10px', fontSize: 13 }}>
      <div className="row" style={{ gap: 6, color: 'var(--warning)', fontWeight: 600 }}><AlertTriangle size={15} />{L('Crop rotation advice', '轮作提示')}</div>
      {warn.slice(0, 6).map((w, i) => <div key={i} style={{ marginTop: 4 }}>{w.message}</div>)}
      {warn.length > 6 && <div className="dim">+{warn.length - 6}</div>}
      <div className="dim" style={{ marginTop: 4 }}>{L('This is advice; you can still plant.', '仅为提示，仍可定植。')}</div>
    </div>}
  </Modal>;
}

function RemovePlanting({ row, onClose, onDone }: { row: any; onClose: () => void; onDone: () => void }) {
  const { L } = useApp();
  return <ResourceForm title={L('End planting', '结束定植') + ' · ' + row.bed_code + ' · ' + row.batch_no} path={'/plantings/' + (row.planting_id || row.id) + '/remove'} method="POST"
    initial={{ removed_on: today(), reason: 'cleared' }}
    fields={[
      { name: 'removed_on', label: L('Date', '日期'), type: 'date', required: true },
      { name: 'reason', label: L('Reason', '原因'), type: 'select', required: true, options: [{ value: 'harvested', label: L('Harvested', '已采收') }, { value: 'failed', label: L('Crop failed', '作物失败') }, { value: 'cleared', label: L('Cleared', '清园') }], hint: L('Completing the batch ends its plantings automatically.', '批次完成时会自动结束其定植。') },
      { name: 'notes', label: L('Notes', '备注'), full: true }
    ]} onClose={onClose} onSaved={onDone} />;
}

/* ---------------- Layout tab (Greenhouse page) ---------------- */
export function LayoutTab({ gh }: { gh: any }) {
  const { L, lang, can, units } = useApp();
  const [tick, setTick] = useState(0); const reload = () => setTick((t) => t + 1);
  const q = useApi<any>('/greenhouses/' + gh.id + '/layout', { deps: [tick] });
  const [sel, setSel] = useState<number | null>(null);
  const hist = useApi<any>(sel ? '/plantings?bed_id=' + sel : null, { deps: [tick] });
  const [edit, setEdit] = useState<any>(null); const [gen, setGen] = useState(false); const [plant, setPlant] = useState<any>(null); const [rm, setRm] = useState<any>(null);
  const w = can('greenhouse:write'); const pw = can('production:write');
  return <Async q={q}>{(x) => {
    const s = x.summary; const bed = sel ? x.beds.filter((b: any) => b.id === sel)[0] : null;
    return <>
      <div className="kpis">
        <Kpi icon={<LayoutGrid size={24} />} color="var(--s2)" label={L('Beds', '种植畦')} value={s.beds} sub={<span className="dim">{num(s.bed_area_m2)} m²</span>} />
        <Kpi icon={<Sprout size={24} />} color="var(--good)" label={L('Occupied', '已占用')} value={s.occupied} sub={<span className="dim">{s.occupancy_pct === null ? '—' : num(s.occupancy_pct, 1) + '%'} {L('of bed area', '畦面积')}</span>} />
        <Kpi icon={<LayoutGrid size={24} />} color="var(--info)" label={L('Free', '空闲')} value={s.free} />
        <Kpi icon={<AlertTriangle size={24} />} color="var(--critical)" label={L('Out of service', '停用检修')} value={s.out_of_service} />
        <Kpi icon={<Sprout size={24} />} color="var(--s5)" label={L('Plants', '株数')} value={num(s.plants)} sub={s.plant_capacity ? <span className="dim">{L('of ', '容量 ')}{num(s.plant_capacity)}</span> : undefined} />
      </div>
      <div className="grid" style={{ gridTemplateColumns: 'minmax(0,2fr) minmax(0,1fr)', alignItems: 'start' }}>
        <Panel title={L('Floor Plan', '平面布局') + ' · ' + num(gh.length_m) + ' × ' + num(gh.width_m) + ' m'} right={<>{w && <Btn size="sm" icon={<Wand2 size={14} />} onClick={() => setGen(true)}>{L('Generate beds', '生成种植畦')}</Btn>}{w && <Btn size="sm" icon={<Plus size={14} />} onClick={() => setEdit({ greenhouse_id: gh.id, bed_type: 'bed', status: 'active' })}>{L('Add bed', '新增种植畦')}</Btn>}</>}>
          {!x.beds.length && !x.zones.some((z: any) => z.length_m !== null) ? <Empty>{L('No zones or beds are placed on the plan yet. Give the zones a position in Settings → Facilities, then generate beds.', '尚未在平面图上放置区域或种植畦。请先在 设置 → 设施 中设置区域位置，再生成种植畦。')}</Empty>
            : <FloorPlan data={x} sel={sel} onSelect={setSel} />}
        </Panel>
        <div className="grid">
          <Panel title={bed ? bed.code : L('Bed', '种植畦')} right={bed && w && <button className="act" title={L('Edit bed', '编辑种植畦')} onClick={() => setEdit(bed)}><Pencil size={15} /></button>}>
            {!bed ? <Empty>{L('Click a bed on the plan', '点击平面图中的种植畦')}</Empty> : <>
              <dl className="kv">
                <dt>{L('Zone', '区域')}</dt><dd>{bed.zone_code || '—'}</dd><dt>{L('Type', '类型')}</dt><dd>{lbl(BED_TYPES, bed.bed_type, lang)}</dd>
                <dt>{L('Size', '尺寸')}</dt><dd>{num(bed.length_m)} × {num(bed.width_m)} m ({num(bed.area_m2, 1)} m²)</dd><dt>{L('Substrate', '基质')}</dt><dd>{bed.substrate || '—'}</dd>
                <dt>{L('Capacity', '容量')}</dt><dd>{bed.plant_capacity ? num(bed.plant_capacity) + L(' plants', ' 株') : '—'}</dd><dt>{L('Status', '状态')}</dt><dd><Pill status={bed.status} /></dd>
              </dl>
              {bed.plantings.map((p: any) => <div key={p.planting_id} className="tile mt" style={{ borderLeft: '4px solid ' + cropColor(p.crop_id) }}>
                <div className="row" style={{ justifyContent: 'space-between' }}><b>{p.batch_no}</b><span className="dim">{p.days} {L('days', '天')}</span></div>
                <div>{cropName(p, lang)}{p.variety_name ? ' / ' + p.variety_name : ''} <span className="dim">· {p.family || ''}</span></div>
                <div className="dim" style={{ fontSize: 12.5 }}>{L('Planted ', '定植于 ')}{d(p.planted_on)}{p.plants ? ' · ' + num(p.plants) + L(' plants', ' 株') : ''}</div>
                {pw && <div className="row mt" style={{ gap: 6 }}><Btn size="sm" icon={<LogOut size={13} />} onClick={() => setRm(Object.assign({ bed_code: bed.code }, p))}>{L('End', '结束')}</Btn><Btn size="sm" icon={<Sprout size={13} />} onClick={() => setPlant({ batch: { id: p.batch_id, batch_no: p.batch_no, crop_id: p.crop_id, greenhouse_id: gh.id }, transplant: true })}>{L('Transplant', '移栽')}</Btn></div>}
              </div>)}
              {!bed.plantings.length && bed.status === 'active' && pw && <div className="mt"><Btn size="sm" kind="primary" icon={<Sprout size={14} />} onClick={() => setPlant({ beds: [bed.id] })}>{L('Plant a batch here', '在此定植批次')}</Btn></div>}
              <h4 style={{ margin: '12px 0 6px' }}>{L('Bed history', '种植历史')}</h4>
              <Async q={hist}>{(h) => <Table rows={h.rows.slice(0, 8)} empty={L('Nothing planted yet', '尚无种植记录')} columns={[
                { key: 'planted_on', label: L('From', '起'), render: (r: any) => d(r.planted_on) }, { key: 'removed_on', label: L('To', '止'), render: (r: any) => r.removed_on ? d(r.removed_on) : <Pill status="in_progress" /> },
                { key: 'crop', label: L('Crop', '作物'), render: (r: any) => <span title={r.batch_no}>{cropName(r, lang)}</span> }
              ]} />}</Async>
            </>}
          </Panel>
          {x.unbedded_batches.length > 0 && <Panel title={L('Batches not in beds', '未定植到畦的批次')}>
            {x.unbedded_batches.map((b: any) => <div key={b.id} className="list-row"><span style={{ flex: 1 }}><b>{b.batch_no}</b> · {cropName(b, lang)}{b.zone_code ? ' · ' + b.zone_code : ''}</span>{pw && <Btn size="sm" icon={<Sprout size={13} />} onClick={() => setPlant({ batch: { id: b.id, batch_no: b.batch_no, crop_id: null, greenhouse_id: gh.id }, fetch: true })}>{L('Plant', '定植')}</Btn>}</div>)}
          </Panel>}
        </div>
      </div>
      <Panel title={L('Beds', '种植畦')} className="mt">
        <Table rows={x.beds} onRowClick={(r: any) => setSel(r.id)} selectedId={sel} empty={L('No beds', '暂无种植畦')} columns={[
          { key: 'code', label: L('Bed', '种植畦'), render: (r: any) => <b>{r.code}</b> }, { key: 'zone_code', label: L('Zone', '区域'), render: (r: any) => r.zone_code || '—' },
          { key: 'bed_type', label: L('Type', '类型'), render: (r: any) => lbl(BED_TYPES, r.bed_type, lang) }, { key: 'size', label: L('Size (m)', '尺寸 (m)'), render: (r: any) => r.length_m ? num(r.length_m) + ' × ' + num(r.width_m) : '—' },
          { key: 'substrate', label: L('Substrate', '基质'), render: (r: any) => r.substrate || '—' }, { key: 'plant_capacity', label: L('Capacity', '容量'), num: true, render: (r: any) => r.plant_capacity ? num(r.plant_capacity) : '—' },
          { key: 'now', label: L('Growing now', '当前作物'), render: (r: any) => r.plantings.length ? r.plantings.map((p: any) => p.batch_no + ' · ' + cropName(p, lang)).join(', ') : <span className="dim">—</span> },
          { key: 'status', label: L('Status', '状态'), render: (r: any) => <Pill status={r.plantings.length && r.status === 'active' ? 'occupied' : r.status === 'active' ? 'free' : r.status} /> }
        ]} />
      </Panel>
      {edit && <ResourceForm title={edit.id ? L('Edit bed', '编辑种植畦') : L('Add bed', '新增种植畦')} path="/growing-beds" id={edit.id} fields={bedFields(L, lang, gh.id)} initial={edit} transform={(v) => Object.assign(v, { greenhouse_id: gh.id })} onClose={() => setEdit(null)} onSaved={reload} />}
      {gen && <GenerateBedsForm ghId={gh.id} zones={x.zones} onClose={() => setGen(false)} onDone={reload} />}
      {plant && <PlantFetch spec={plant} ghId={gh.id} onClose={() => setPlant(null)} onDone={reload} />}
      {rm && <RemovePlanting row={rm} onClose={() => setRm(null)} onDone={reload} />}
    </>;
  }}</Async>;
}

/** PlantForm for a batch known only by id (loads its crop and greenhouse first). */
function PlantFetch({ spec, ghId, onClose, onDone }: { spec: any; ghId: number; onClose: () => void; onDone: () => void }) {
  const q = useApi<any>(spec.batch ? '/batches/' + spec.batch.id + '/trace' : null);
  if (!spec.batch) return <PlantForm ghId={ghId} beds={spec.beds} onClose={onClose} onDone={onDone} />;
  if (!q.data) return null;
  return <PlantForm batch={q.data.batch} ghId={spec.transplant ? undefined : ghId} transplant={spec.transplant} beds={spec.beds} onClose={onClose} onDone={onDone} />;
}

/* ---------------- Crop activities ---------------- */
function activityFields(L: Tr, lang: string, batchId: number | null): FieldDef[] {
  const f: FieldDef[] = [];
  if (!batchId) f.push({ name: 'batch_id', label: L('Batch', '批次'), type: 'select', required: true, optionsFrom: { path: '/batches?status=in_progress&pageSize=200', label: (r) => r.batch_no + ' · ' + (lang === 'zh' && r.crop_name_zh ? r.crop_name_zh : r.crop_name) + ' · ' + r.greenhouse_code } });
  f.push(
    { name: 'activity_type', label: L('Work', '农事'), type: 'select', required: true, options: opts(ACTIVITY_TYPES, lang) },
    { name: 'performed_on', label: L('Date', '日期'), type: 'date', required: true }
  );
  if (batchId) f.push({ name: 'bed_id', label: L('Bed', '种植畦'), type: 'select', optionsFrom: { path: '/plantings?batch_id=' + batchId, value: 'bed_id', label: (r) => r.bed_code + (r.removed_on ? '' : ' ●') } });
  f.push(
    { name: 'plants_count', label: L('Plants', '株数'), type: 'number' }, { name: 'labour_hours', label: L('Labour hours', '用工 (小时)'), type: 'number' },
    { name: 'employee_id', label: L('Done by', '执行人'), type: 'select', optionsFrom: { path: '/employees?pageSize=200&status=active', label: (r) => r.emp_no ? r.emp_no + ' · ' + r.name : r.name } },
    { name: 'notes', label: L('Notes', '备注'), full: true }
  );
  return f;
}

export function ActivitiesPanel({ batchId, ghId, title }: { batchId?: number; ghId?: number; title?: string }) {
  const { L, lang, can } = useApp();
  const [tick, setTick] = useState(0); const [type, setType] = useState('');
  const q = useApi<any>('/crop-activities?' + (batchId ? 'batch_id=' + batchId : '') + (ghId ? '&greenhouse_id=' + ghId : '') + (type ? '&activity_type=' + type : ''), { deps: [tick] });
  const [edit, setEdit] = useState<any>(null); const [del, setDel] = useState<any>(null);
  const w = can('production:write');
  const body = <Async q={q}>{(x) => <>
    {!batchId && x.by_type.length > 0 && <div className="row wrap" style={{ gap: 8, marginBottom: 10 }}>{x.by_type.map((t: any) => <span key={t.activity_type} className="tag">{lbl(ACTIVITY_TYPES, t.activity_type, lang)} · {t.n}{t.hours ? ' · ' + num(t.hours, 1) + ' h' : ''}</span>)}</div>}
    <Table rows={x.rows} empty={L('No crop work recorded', '暂无农事记录')} columns={[
      { key: 'performed_on', label: L('Date', '日期'), render: (r: any) => d(r.performed_on) },
      { key: 'activity_type', label: L('Work', '农事'), render: (r: any) => <span className="tag">{lbl(ACTIVITY_TYPES, r.activity_type, lang)}</span> },
      ...(batchId ? [] : [{ key: 'batch_no', label: L('Batch', '批次'), render: (r: any) => <span><b>{r.batch_no}</b> · {cropName(r, lang)}</span> }, { key: 'greenhouse_code', label: L('Greenhouse', '温室') }]),
      { key: 'bed_code', label: L('Bed', '种植畦'), render: (r: any) => r.bed_code || '—' },
      { key: 'plants_count', label: L('Plants', '株数'), num: true, render: (r: any) => r.plants_count ? num(r.plants_count) : '—' },
      { key: 'labour_hours', label: L('Hours', '工时'), num: true, render: (r: any) => r.labour_hours !== null ? num(r.labour_hours, 1) : '—' },
      { key: 'employee_name', label: L('Done by', '执行人'), render: (r: any) => r.employee_name || '—' },
      { key: 'notes', label: L('Notes', '备注'), render: (r: any) => r.notes || '' },
      { key: 'a', label: '', render: (r: any) => w && <span className="actions"><button className="act" title={L('Edit', '编辑')} onClick={() => setEdit(r)}><Pencil size={15} /></button><button className="act" title={L('Delete', '删除')} onClick={() => setDel(r)}><Trash2 size={15} /></button></span> }
    ] as any} />
  </>}</Async>;
  const right = <><Select value={type} onChange={setType} options={[{ value: '', label: L('All work', '全部农事') }].concat(opts(ACTIVITY_TYPES, lang))} />{w && <Btn size="sm" kind={batchId ? undefined : 'accent'} icon={<Plus size={14} />} onClick={() => setEdit({ performed_on: today(), activity_type: 'pruning', batch_id: batchId })}>{L('Record work', '记录农事')}</Btn>}</>;
  return <>
    {title ? <Panel title={title} right={right}>{body}</Panel> : <><div className="row" style={{ justifyContent: 'flex-end', gap: 8, marginBottom: 8 }}>{right}</div>{body}</>}
    {edit && <ResourceForm title={edit.id ? L('Edit crop work', '编辑农事') : L('Record crop work', '记录农事')} path="/crop-activities" id={edit.id} fields={activityFields(L, lang, batchId || (edit.id ? edit.batch_id : null))} initial={edit}
      transform={(v) => { if (batchId) v.batch_id = batchId; if (edit.id) delete v.batch_id; return v; }} onClose={() => setEdit(null)} onSaved={() => setTick((t) => t + 1)} />}
    {del && <Confirm danger title={L('Delete crop work', '删除农事')} message={lbl(ACTIVITY_TYPES, del.activity_type, lang) + ' · ' + d(del.performed_on)} onConfirm={async () => { await api('/crop-activities/' + del.id, { method: 'DELETE' }); setTick((t) => t + 1); }} onClose={() => setDel(null)} />}
  </>;
}

/* ---------------- Plantings of a batch (Batches page) ---------------- */
export function BatchBeds({ batch, onChanged }: { batch: any; onChanged?: () => void }) {
  const { L, can } = useApp();
  const [tick, setTick] = useState(0); const reload = () => { setTick((t) => t + 1); if (onChanged) onChanged(); };
  const q = useApi<any>('/plantings?batch_id=' + batch.id, { deps: [tick] });
  const [plant, setPlant] = useState<any>(null); const [rm, setRm] = useState<any>(null);
  const w = can('production:write') && batch.status !== 'completed';
  return <Async q={q}>{(x) => {
    const active = x.rows.filter((r: any) => !r.removed_on);
    return <>
      {w && <div className="row" style={{ justifyContent: 'flex-end', gap: 8, marginBottom: 8 }}>
        <Btn size="sm" icon={<Sprout size={14} />} onClick={() => setPlant({ transplant: false })}>{L('Plant in beds', '定植到畦')}</Btn>
        {active.length > 0 && <Btn size="sm" icon={<Sprout size={14} />} onClick={() => setPlant({ transplant: true })}>{L('Transplant', '移栽')}</Btn>}
      </div>}
      <Table rows={x.rows} empty={L('Not planted in any bed', '尚未定植到种植畦')} columns={[
        { key: 'bed_code', label: L('Bed', '种植畦'), render: (r: any) => <b>{r.greenhouse_code} / {r.bed_code}</b> }, { key: 'zone_code', label: L('Zone', '区域'), render: (r: any) => r.zone_code || '—' },
        { key: 'method', label: L('Method', '方式'), render: (r: any) => r.method + (r.from_bed_code ? ' ← ' + r.from_bed_code : '') },
        { key: 'planted_on', label: L('Planted', '定植'), render: (r: any) => d(r.planted_on) }, { key: 'plants', label: L('Plants', '株数'), num: true, render: (r: any) => r.plants ? num(r.plants) : '—' },
        { key: 'removed_on', label: L('Ended', '结束'), render: (r: any) => r.removed_on ? d(r.removed_on) + ' · ' + r.removal_reason : <Pill status="in_progress" /> },
        { key: 'a', label: '', render: (r: any) => w && !r.removed_on && <Btn size="sm" icon={<LogOut size={13} />} onClick={() => setRm(r)}>{L('End', '结束')}</Btn> }
      ]} />
      {plant && <PlantForm batch={batch} transplant={plant.transplant} onClose={() => setPlant(null)} onDone={reload} />}
      {rm && <RemovePlanting row={rm} onClose={() => setRm(null)} onDone={reload} />}
    </>;
  }}</Async>;
}

/* ---------------- History tab (Greenhouse page) ---------------- */
export function HistoryTab({ gh }: { gh: any }) {
  const { L, lang, can } = useApp();
  const [days, setDays] = useState('365'); const [types, setTypes] = useState<string[]>(['log', 'batch', 'planting', 'activity', 'harvest', 'treatment', 'maintenance', 'alarm', 'control']);
  const [tick, setTick] = useState(0);
  const from = useMemo(() => { const x = new Date(); x.setDate(x.getDate() - Number(days)); return x.toISOString().slice(0, 10); }, [days]);
  const q = useApi<any>('/greenhouses/' + gh.id + '/timeline?from=' + from + '&types=' + types.join(','), { deps: [tick] });
  const counts = useApi<any>('/greenhouses/' + gh.id + '/timeline?from=' + from, { deps: [tick] });
  const [edit, setEdit] = useState<any>(null);
  const fields: FieldDef[] = [
    { name: 'entry_date', label: L('Date', '日期'), type: 'date', required: true }, { name: 'entry_type', label: L('Type', '类型'), type: 'select', required: true, options: opts(LOG_TYPES, lang) },
    { name: 'title', label: L('Title', '标题'), required: true, full: true }, { name: 'description', label: L('Description', '说明'), type: 'textarea' }, { name: 'cost', label: L('Cost', '费用') + ' (' + CUR + ')', type: 'number' }
  ];
  const col = (t: string) => (TL_TYPES.filter((x) => x[0] === t)[0] || [])[3] || 'var(--s1)';
  return <Panel title={L('Operational History', '运行历史') + ' · ' + gh.code} right={<><Select value={days} onChange={setDays} options={[{ value: '30', label: L('30 days', '30 天') }, { value: '90', label: L('90 days', '90 天') }, { value: '365', label: L('1 year', '1 年') }, { value: '1095', label: L('3 years', '3 年') }, { value: '3650', label: L('10 years', '10 年') }]} />{can('greenhouse:write') && <Btn size="sm" kind="accent" icon={<Plus size={14} />} onClick={() => setEdit({ entry_date: today(), entry_type: 'inspection' })}>{L('Logbook entry', '新增日志')}</Btn>}</>}>
    <div className="row wrap" style={{ gap: 6, marginBottom: 10 }}>
      {TL_TYPES.map((t) => { const on = types.indexOf(t[0]) >= 0; const n = counts.data ? counts.data.counts[t[0]] : null; return <button key={t[0]} type="button" onClick={() => setTypes(on ? types.filter((x) => x !== t[0]) : types.concat([t[0]]))}
        style={{ padding: '4px 10px', borderRadius: 999, fontSize: 12.5, cursor: 'pointer', border: '1px solid ' + (on ? t[3] : 'var(--border)'), background: on ? t[3] : 'transparent', color: on ? '#fff' : 'inherit' }}>{lang === 'zh' ? t[2] : t[1]}{n !== null ? ' · ' + n : ''}</button>; })}
    </div>
    <Async q={q}>{(x) => !x.rows.length ? <Empty>{L('Nothing recorded in this period', '该期间无记录')}</Empty> : <div>
      {x.rows.map((r: any, i: number) => <div key={r.type + r.id + '-' + i} className="row" style={{ gap: 10, padding: '7px 0', borderBottom: '1px solid var(--border)', alignItems: 'flex-start', cursor: r.type === 'log' && can('greenhouse:write') ? 'pointer' : undefined }}
        onClick={r.type === 'log' && can('greenhouse:write') ? async () => { const e = await api('/greenhouse-log/' + r.id); setEdit(e); } : undefined}>
        <span style={{ width: 92, flex: '0 0 auto', fontSize: 12.5 }} className="dim">{String(r.at).slice(0, 10)}</span>
        <span style={{ flex: '0 0 auto', width: 9, height: 9, borderRadius: 9, marginTop: 5, background: col(r.type) }} />
        <span style={{ flex: '0 0 auto', width: 96, fontSize: 12.5 }}>{lbl(TL_TYPES as any, r.type, lang)}</span>
        <span style={{ flex: 1, minWidth: 0 }}><b style={{ fontWeight: 600 }}>{r.title}</b>{r.type === 'log' && <span className="tag" style={{ marginLeft: 6 }}>{lbl(LOG_TYPES, r.kind, lang)}</span>}{r.detail ? <div className="dim" style={{ fontSize: 12.5, whiteSpace: 'normal' }}>{r.detail}</div> : null}</span>
        <span style={{ flex: '0 0 auto', fontSize: 12.5 }} className="dim">{r.ref || ''}{r.cost ? ' · ' + num(r.cost) + ' ' + CUR : ''}</span>
      </div>)}
      {x.truncated && <div className="dim mt" style={{ fontSize: 12.5 }}>{L('Showing the newest 600 of ', '显示最新 600 条，共 ')}{x.total}</div>}
    </div>}</Async>
    {edit && <ResourceForm title={edit.id ? L('Edit logbook entry', '编辑日志') : L('Logbook entry', '新增日志')} path="/greenhouse-log" id={edit.id} fields={fields} initial={edit} transform={(v) => Object.assign(v, { greenhouse_id: gh.id })} onClose={() => setEdit(null)} onSaved={() => setTick((t) => t + 1)} />}
  </Panel>;
}

/* ---------------- Structure tab (Greenhouse page) ---------------- */
export function StructureTab({ gh, onSaved }: { gh: any; onSaved: () => void }) {
  const { L, lang, can } = useApp();
  const [edit, setEdit] = useState(false);
  const zones = useApi<any>('/zones?pageSize=100&greenhouse_id=' + gh.id);
  const devices = useApi<any>('/greenhouses/' + gh.id + '/devices');
  const fields: FieldDef[] = [
    { name: 'structure_type', label: L('Structure type', '结构类型') }, { name: 'year_built', label: L('Year built', '建造年份'), type: 'number' },
    { name: 'covering_material', label: L('Covering', '覆盖材料') }, { name: 'frame_material', label: L('Frame', '骨架材料') },
    { name: 'length_m', label: L('Length (m)', '长 (m)'), type: 'number' }, { name: 'width_m', label: L('Width (m)', '宽 (m)'), type: 'number' },
    { name: 'height_m', label: L('Ridge height (m)', '脊高 (m)'), type: 'number' }, { name: 'gutter_height_m', label: L('Gutter height (m)', '檐高 (m)'), type: 'number' },
    { name: 'area_m2', label: L('Floor area (m²)', '面积 (m²)'), type: 'number' }, { name: 'plant_capacity', label: L('Plant capacity', '可种株数'), type: 'number' },
    { name: 'heating_system', label: L('Heating', '加温系统'), full: true }, { name: 'cooling_system', label: L('Cooling / ventilation', '降温/通风'), full: true },
    { name: 'snow_load_limit_kpa', label: L('Snow-load limit (kPa)', '雪荷载限值 (kPa)'), type: 'number', hint: L('Must come from the structural design documents.', '须取自结构设计文件。') },
    { name: 'structure_notes', label: L('Notes', '备注'), full: true }
  ];
  const vol = gh.length_m && gh.width_m && gh.height_m ? Number(gh.length_m) * Number(gh.width_m) * ((Number(gh.gutter_height_m || gh.height_m) + Number(gh.height_m)) / 2) : null;
  const byType: Record<string, number> = {}; (devices.data ? devices.data.rows : []).forEach((x: any) => { byType[x.subtype] = (byType[x.subtype] || 0) + 1; });
  return <div className="grid" style={{ gridTemplateColumns: 'minmax(0,1.2fr) minmax(0,1fr)', alignItems: 'start' }}>
    <Panel title={<span className="row"><Building2 size={18} />{L('Structure', '结构')}</span>} right={can('greenhouse:write') && <Btn size="sm" icon={<Pencil size={14} />} onClick={() => setEdit(true)}>{L('Edit', '编辑')}</Btn>}>
      <dl className="kv">
        <dt>{L('Structure type', '结构类型')}</dt><dd>{gh.structure_type || '—'}</dd><dt>{L('Year built', '建造年份')}</dt><dd>{gh.year_built || '—'}</dd>
        <dt>{L('Covering', '覆盖材料')}</dt><dd>{gh.covering_material || '—'}</dd><dt>{L('Frame', '骨架材料')}</dt><dd>{gh.frame_material || '—'}</dd>
        <dt>{L('Dimensions', '尺寸')}</dt><dd>{num(gh.length_m)} × {num(gh.width_m)} m · {L('ridge ', '脊高 ')}{num(gh.height_m, 1)} m{gh.gutter_height_m ? ' · ' + L('gutter ', '檐高 ') + num(gh.gutter_height_m, 1) + ' m' : ''}</dd>
        <dt>{L('Floor area', '面积')}</dt><dd>{num(gh.area_m2)} m²</dd><dt>{L('Air volume (approx.)', '空气体积（约）')}</dt><dd>{vol ? num(vol) + ' m³' : '—'}</dd>
        <dt>{L('Plant capacity', '可种株数')}</dt><dd>{gh.plant_capacity ? num(gh.plant_capacity) : '—'}</dd>
        <dt>{L('Heating', '加温系统')}</dt><dd style={{ whiteSpace: 'normal' }}>{gh.heating_system || '—'}</dd><dt>{L('Cooling / ventilation', '降温/通风')}</dt><dd style={{ whiteSpace: 'normal' }}>{gh.cooling_system || '—'}</dd>
        <dt>{L('Snow-load limit', '雪荷载限值')}</dt><dd>{gh.snow_load_limit_kpa ? num(gh.snow_load_limit_kpa, 2) + ' kPa' : '—'}</dd>
        {gh.structure_notes && <><dt>{L('Notes', '备注')}</dt><dd style={{ whiteSpace: 'normal' }}>{gh.structure_notes}</dd></>}
      </dl>
    </Panel>
    <div className="grid">
      <Panel title={L('Zones', '区域')}><Async q={zones}>{(z) => <Table rows={z.rows} columns={[{ key: 'code', label: L('Zone', '区域'), render: (r: any) => <b>{r.code}</b> }, { key: 'name', label: L('Name', '名称') }, { key: 'zone_type', label: L('Type', '类型'), render: (r: any) => <span className="tag">{r.zone_type}</span> }, { key: 'area_m2', label: 'm²', num: true, render: (r: any) => num(r.area_m2) }, { key: 'pos', label: L('On plan', '平面位置'), render: (r: any) => r.length_m !== null ? num(r.x_m) + ' m, ' + num(r.length_m) + ' × ' + num(r.width_m) : '—' }]} />}</Async></Panel>
      <Panel title={L('Installed equipment', '已安装设备')}><Async q={devices}>{(dv) => !dv.rows.length ? <Empty /> : <div className="row wrap" style={{ gap: 8 }}>{Object.keys(byType).sort().map((k) => <span key={k} className="tag">{subtypeLabel(k, lang)} × {byType[k]}</span>)}</div>}</Async></Panel>
    </div>
    {edit && <ResourceForm title={L('Greenhouse structure', '温室结构') + ' · ' + gh.code} path="/greenhouses" id={gh.id} fields={fields} initial={gh} onClose={() => setEdit(false)} onSaved={onSaved} />}
  </div>;
}

/* ---------------- Rotation & succession (Crops page) ---------------- */
export function SuccessionTab() {
  const { L, lang } = useApp();
  const ghs = useApi<any>('/greenhouses?pageSize=100');
  const [gh, setGh] = useState(''); const [ahead, setAhead] = useState('180');
  useEffect(() => { if (!gh && ghs.data && ghs.data.rows.length) setGh(String(ghs.data.rows[0].id)); }, [ghs.data]);
  const to = useMemo(() => { const x = new Date(); x.setDate(x.getDate() + Number(ahead)); return x.toISOString().slice(0, 10); }, [ahead]);
  const from = useMemo(() => { const x = new Date(); x.setDate(x.getDate() - 540); return x.toISOString().slice(0, 10); }, []);
  const q = useApi<any>(gh ? '/cultivation/succession?greenhouse_id=' + gh + '&from=' + from + '&to=' + to : null);
  const ms = (s: string) => new Date(String(s).slice(0, 10) + 'T00:00:00Z').getTime();
  const fam: Record<string, string> = {};
  const famColor = (f: string) => { if (!f) return 'rgba(127,127,127,.5)'; if (!fam[f]) fam[f] = SERIES[Object.keys(fam).length % SERIES.length]; return fam[f]; };
  return <>
    <Panel title={L('Crop Rotation & Succession', '轮作与茬口')} right={<><Select value={gh} onChange={setGh} options={ghs.data ? ghs.data.rows.map((x: any) => ({ value: String(x.id), label: x.code + ' · ' + x.name })) : []} /><Select value={ahead} onChange={setAhead} options={[{ value: '90', label: L('+3 months plan', '计划 +3 个月') }, { value: '180', label: L('+6 months plan', '计划 +6 个月') }, { value: '365', label: L('+12 months plan', '计划 +12 个月') }]} /></>}>
      <p className="dim" style={{ marginTop: 0, fontSize: 12.5 }}>{L('Each row is a bed (or a zone when the greenhouse has no beds): past and current crops from the planting records, planned crops from production plans. A red outline marks a crop that follows the same family in soil sooner than the family’s rotation gap (set on the crop). Slabs, NFT and benches are not checked.', '每行为一个种植畦（无种植畦时为区域）：历史和当前作物来自定植记录，计划作物来自生产计划。红框表示同科作物在土壤中未满轮作间隔（在作物上设置）即再次种植。岩棉/椰糠、NFT 与苗床不检查。')}</p>
      <Async q={q}>{(x) => {
        const A = ms(x.from), B = ms(x.to), span = B - A; const pos = (s: string) => Math.max(0, Math.min(100, (ms(s) - A) / span * 100));
        const months: string[] = []; { const c = new Date(x.from.slice(0, 7) + '-01T00:00:00Z'); while (c.getTime() <= B) { if (c.getTime() >= A) months.push(c.toISOString().slice(0, 10)); c.setUTCMonth(c.getUTCMonth() + 1); } }
        return !x.rows.length ? <Empty /> : <div style={{ overflowX: 'auto' }}><div style={{ minWidth: 820 }}>
          <div className="row" style={{ marginLeft: 110, position: 'relative', height: 18, fontSize: 11 }}>{months.map((m) => <span key={m} className="dim" style={{ position: 'absolute', left: pos(m) + '%', borderLeft: '1px solid var(--border)', paddingLeft: 2 }}>{m.slice(5, 7) === '01' || m === months[0] ? m.slice(0, 7) : m.slice(5, 7)}</span>)}</div>
          {x.rows.map((r: any) => <div key={r.place} className="row" style={{ height: 22, alignItems: 'center' }}>
            <span style={{ width: 110, flex: '0 0 auto', fontSize: 12 }} title={r.substrate || ''}><b>{r.place}</b>{!r.soil && <span className="dim"> ·{L('subst.', '基质')}</span>}</span>
            <div style={{ flex: 1, position: 'relative', height: 16, background: 'rgba(127,127,127,.07)', borderRadius: 3 }}>
              <span style={{ position: 'absolute', left: pos(x.today) + '%', top: -3, bottom: -3, width: 1, background: 'var(--critical)' }} />
              {r.items.map((it: any, i: number) => { const a = pos(it.a), b = pos(it.b || x.to); return <span key={i} title={(lang === 'zh' && it.crop_zh ? it.crop_zh : it.crop) + ' (' + (it.family || '—') + ') · ' + (it.batch_no || it.plan_code) + ' · ' + it.a + ' → ' + (it.b || '') + (it.conflict ? ' · ' + L('rotation conflict', '轮作冲突') : '')}
                style={{ position: 'absolute', left: a + '%', width: Math.max(0.4, b - a) + '%', top: 2, bottom: 2, borderRadius: 3, background: famColor(it.family), opacity: it.kind === 'planned' ? 0.45 : 0.9, border: it.conflict ? '2px solid var(--critical)' : it.kind === 'planned' ? '1px dashed rgba(0,0,0,.4)' : 'none' }} />; })}
            </div>
          </div>)}
          <div className="row wrap mt" style={{ gap: 12, fontSize: 12.5 }}>{x.families.map((f: any) => <span key={f.family} className="row" style={{ gap: 5 }}><span style={{ width: 12, height: 12, borderRadius: 3, background: famColor(f.family) }} />{f.family}{f.gap ? ' · ' + f.gap + L(' d gap', ' 天间隔') : ''}</span>)}<span className="dim">{L('Faded, dashed = planned', '浅色虚线 = 计划')}</span></div>
        </div></div>;
      }}</Async>
    </Panel>
    <Async q={q}>{(x) => <Panel className="mt" title={L('Rotation conflicts', '轮作冲突') + ' (' + x.conflicts.length + ')'}>
      <Table rows={x.conflicts.slice().reverse()} rowKey={(r: any, i) => i} empty={L('No rotation conflicts in this window', '该期间无轮作冲突')} columns={[
        { key: 'place', label: L('Place', '位置'), render: (r: any) => <b>{r.place}</b> }, { key: 'crop', label: L('Crop', '作物'), render: (r: any) => r.crop + ' · ' + r.ref },
        { key: 'start', label: L('Started', '开始'), render: (r: any) => d(r.start) }, { key: 'previous', label: L('After', '前茬'), render: (r: any) => r.previous + ' · ' + r.previous_ref },
        { key: 'previous_end', label: L('Previous ended', '前茬结束'), render: (r: any) => r.previous_end ? d(r.previous_end) : '—' }, { key: 'family', label: L('Family', '科') },
        { key: 'allowed_from', label: L('Same family allowed from', '同科可种日期'), render: (r: any) => <span className="down">{d(r.allowed_from)}</span> }
      ]} />
    </Panel>}</Async>
  </>;
}

/* ---------------- Crop performance (Crops page) ---------------- */
export function PerformanceTab() {
  const { L, lang } = useApp();
  const [days, setDays] = useState('365'); const [gh, setGh] = useState('');
  const ghs = useApi<any>('/greenhouses?pageSize=100');
  const from = useMemo(() => { const x = new Date(); x.setDate(x.getDate() - Number(days)); return x.toISOString().slice(0, 10); }, [days]);
  const q = useApi<any>('/crops/performance?from=' + from + (gh ? '&greenhouse_id=' + gh : ''));
  const pct = (v: any) => v === null || v === undefined ? '—' : num(v, 0) + '%';
  return <Panel title={L('Crop Performance', '作物表现')} right={<><Select value={gh} onChange={setGh} options={[{ value: '', label: L('All greenhouses', '全部温室') }].concat(ghs.data ? ghs.data.rows.map((x: any) => ({ value: String(x.id), label: x.code })) : [])} /><Select value={days} onChange={setDays} options={[{ value: '90', label: L('Last 90 days', '近 90 天') }, { value: '180', label: L('Last 6 months', '近 6 个月') }, { value: '365', label: L('Last 12 months', '近 12 个月') }, { value: '730', label: L('Last 2 years', '近 2 年') }]} /></>}>
    <p className="dim" style={{ marginTop: 0, fontSize: 12.5 }}>{L('Batches completed in the period. Yield per m² uses only batches with both yield and area. Cycle vs plan compares the average days from start to harvest with the crop’s longest planned cycle.', '统计期内完成的批次。单位面积产量仅计入同时有产量和面积的批次。周期对比为从开始到采收的平均天数与作物最长计划周期之比。')}</p>
    <Async q={q}>{(x) => <Table rows={x.rows} rowKey={(r: any, i) => i} empty={L('No completed batches in this period', '该期间无完成批次')} columns={[
      { key: 'crop', label: L('Crop / variety', '作物 / 品种'), render: (r: any) => <span><b>{lang === 'zh' && r.name_zh ? r.name_zh : r.name_en}</b>{r.variety_name ? ' / ' + r.variety_name : ''}</span> },
      { key: 'family', label: L('Family', '科'), render: (r: any) => r.family || '—' },
      { key: 'batches', label: L('Batches', '批次'), num: true }, { key: 'area_m2', label: 'm²', num: true, render: (r: any) => num(r.area_m2) },
      { key: 'yield_kg', label: L('Yield kg', '产量 kg'), num: true, render: (r: any) => r.yield_kg !== null ? num(r.yield_kg) : '—' },
      { key: 'yield_kg_m2', label: 'kg/m²', num: true, render: (r: any) => r.yield_kg_m2 !== null ? num(r.yield_kg_m2, 2) : '—' },
      { key: 'cycle_days', label: L('Cycle (d)', '周期 (天)'), num: true, render: (r: any) => r.cycle_days !== null ? num(r.cycle_days, 0) + (r.cycle_plan_max ? ' / ' + r.cycle_plan_max : '') : '—' },
      { key: 'cycle_vs_plan_pct', label: L('vs plan', '对计划'), num: true, render: (r: any) => r.cycle_vs_plan_pct === null ? '—' : <span style={{ color: r.cycle_vs_plan_pct > 110 ? 'var(--critical)' : undefined }}>{pct(r.cycle_vs_plan_pct)}</span> },
      { key: 'grade_a_pct', label: L('Grade A', 'A 级'), num: true, render: (r: any) => pct(r.grade_a_pct) },
      { key: 'climate_score', label: L('Climate', '环境达标'), num: true, render: (r: any) => pct(r.climate_score) },
      { key: 'pest_high', label: L('Pest ≥3', '虫害≥3'), num: true }, { key: 'treatments', label: L('Treatm.', '防治'), num: true },
      { key: 'activity_hours', label: L('Crop work h', '农事工时'), num: true, render: (r: any) => r.activity_hours ? num(r.activity_hours, 1) : '—' }
    ]} />}</Async>
  </Panel>;
}

/* ---------------- Reference crop library (Crops page) ---------------- */
export function LibraryTab({ onImported }: { onImported: () => void }) {
  const { L, lang, can, toast } = useApp();
  const [tick, setTick] = useState(0); const [cat, setCat] = useState(''); const [pick, setPick] = useState<string[]>([]); const [busy, setBusy] = useState(false);
  const q = useApi<any>('/crops/library', { deps: [tick] });
  const w = can('crops:write');
  const CATS: [string, string, string][] = [['vegetables', 'Vegetables', '蔬菜'], ['fruits', 'Fruits', '水果'], ['herbs', 'Herbs', '香草'], ['flowers', 'Cut flowers', '切花'], ['ornamentals', 'Ornamentals', '观赏植物'], ['specialty', 'Specialty', '特色作物']];
  const imp = async () => {
    setBusy(true);
    try { const r = await api('/crops/library/import', { method: 'POST', body: { keys: pick } }); toast(L('Crops added: ', '已添加作物：') + r.created + (r.skipped.length ? ' · ' + L('already there: ', '已存在：') + r.skipped.join(', ') : ''), 'success'); setPick([]); setTick((t) => t + 1); onImported(); }
    catch (e: any) { toast(e.message, 'error'); } finally { setBusy(false); }
  };
  return <Panel title={L('Crop Library', '作物参考库')} right={<><Select value={cat} onChange={setCat} options={[{ value: '', label: L('All categories', '全部类别') }].concat(opts(CATS, lang))} />{w && <Btn size="sm" kind="accent" icon={<Download size={14} />} busy={busy} disabled={!pick.length} onClick={imp}>{L('Add selected to my crops', '添加所选到作物')} ({pick.length})</Btn>}</>}>
    <p className="dim" style={{ marginTop: 0, fontSize: 12.5 }}>{L('Typical greenhouse ranges for common crops, to start a crop record from. They are general values, not advice for your site: check them with a local agronomist before they drive climate or fertigation.', '常见作物的典型温室参数，可作为建立作物档案的起点。均为通用值而非针对本场的建议：用于环境或水肥控制前请经当地农艺师核实。')}</p>
    <Async q={q}>{(x) => <Table rows={x.rows.filter((r: any) => !cat || r.category === cat)} rowKey={(r: any) => r.key} columns={[
      { key: 'sel', label: '', render: (r: any) => r.in_use ? <span className="dim" title={r.crop_code}>✓</span> : w && <input type="checkbox" checked={pick.indexOf(r.key) >= 0} onChange={() => setPick(pick.indexOf(r.key) >= 0 ? pick.filter((k) => k !== r.key) : pick.concat([r.key]))} aria-label={r.name_en} /> },
      { key: 'name', label: L('Crop', '作物'), render: (r: any) => <span><b>{lang === 'zh' ? r.name_zh : r.name_en}</b> <span className="dim">{lang === 'zh' ? r.name_en : r.name_zh}</span></span> },
      { key: 'category', label: L('Category', '类别'), render: (r: any) => <span className="tag">{lbl(CATS, r.category, lang)}</span> }, { key: 'family', label: L('Family', '科') },
      { key: 't', label: L('Temp. °C', '温度 °C'), render: (r: any) => r.temp_min + '–' + r.temp_max }, { key: 'h', label: L('RH %', '湿度 %'), render: (r: any) => r.hum_min + '–' + r.hum_max },
      { key: 'ec', label: 'EC', render: (r: any) => num(r.ec_min, 1) + '–' + num(r.ec_max, 1) }, { key: 'c', label: L('Cycle (d)', '周期 (天)'), render: (r: any) => r.cycle_days_min + '–' + r.cycle_days_max },
      { key: 'in_use', label: L('In my crops', '已在作物中'), render: (r: any) => r.in_use ? <Pill status="active" label={r.crop_code} /> : <span className="dim">—</span> }
    ]} />}</Async>
  </Panel>;
}

/* ---------------------------------------------------------------- cultivation schedules (CRM-007) */
const ACT_LABEL: Record<string, [string, string]> = { pruning: ['Pruning', '修剪'], training: ['Training', '绕蔓/整枝'], pollination: ['Pollination', '授粉'], deleafing: ['De-leafing', '打叶'], topping: ['Topping', '打顶'], thinning: ['Thinning', '疏果/疏苗'], staking: ['Staking', '搭架'], disbudding: ['Disbudding', '抹芽'], spacing: ['Spacing', '间距调整'], other: ['Other', '其他'] };
export function SchedulesTab() {
  const { L, lang, can, toast } = useApp() as any;
  const q = useApi<any>('/crop-schedules');
  const [form, setForm] = useState<any>(null); const [del, setDel] = useState<any>(null); const [busy, setBusy] = useState(false);
  const fields: FieldDef[] = [
    { name: 'crop_id', label: L('Crop', '作物'), type: 'select', required: true, optionsFrom: { path: '/crops?pageSize=500', label: (r: any) => r.code + ' · ' + (lang === 'zh' && r.name_zh ? r.name_zh : r.name_en) } },
    { name: 'activity_type', label: L('Work', '农事'), type: 'select', required: true, options: Object.keys(ACT_LABEL).map((k) => ({ value: k, label: L(ACT_LABEL[k][0], ACT_LABEL[k][1]) })) },
    { name: 'title', label: L('Task title', '任务名称'), required: true },
    { name: 'first_day', label: L('First on day (after batch start)', '首次（批次开始后第几天）'), type: 'number', required: true },
    { name: 'every_days', label: L('Repeat every (days)', '重复间隔（天）'), type: 'number', hint: L('Empty: once.', '留空：仅一次。') },
    { name: 'last_day', label: L('Last on day', '最后一天'), type: 'number', hint: L('Empty: until harvest or the end of the crop cycle.', '留空：至采收或作物周期结束。') },
    { name: 'labour_hours', label: L('Labour hours', '工时'), type: 'number' },
    { name: 'notes', label: L('Notes', '备注') }, { name: 'is_active', label: L('Active', '启用'), type: 'bool' }
  ];
  const gen = () => { setBusy(true); api<any>('/crop-schedules/generate', { method: 'POST', body: { horizon_days: 14 } }).then((r) => { toast(r.created.length + L(' crop-work tasks created for the next 14 days', ' 项未来 14 天农事任务已创建'), 'success'); q.reload(true); }).catch((e: any) => toast(e.message, 'error')).finally(() => setBusy(false)); };
  return <Panel title={L('Cultivation Schedules', '栽培计划')} right={<span className="row" style={{ gap: 8 }}>
    {can('production:write') && <Btn size="sm" busy={busy} onClick={gen}>{L('Create tasks now', '立即生成任务')}</Btn>}
    {can('crops:write') && <Btn size="sm" kind="accent" icon={<Plus size={14} />} onClick={() => setForm({ first_day: 14, every_days: 7, is_active: 1 })}>{L('Add', '新增')}</Btn>}</span>}>
    <p className="dim" style={{ marginTop: 0, fontSize: 12.5 }}>{L('Recurring crop work per crop, counted from the batch start. Every 6 hours the tasks due in the next 14 days are created for each growing batch (once per occurrence; a cancelled task is not created again). They appear under Operations.', '按作物设定的周期性农事，从批次开始日计算。每 6 小时为各在种批次生成未来 14 天的任务（每次仅一项；取消的任务不会重建），显示于作业管理。')}</p>
    <Async q={q}>{(x) => x.rows.length ? <Table rows={x.rows} columns={[
      { key: 'crop', label: L('Crop', '作物'), render: (r: any) => <b>{lang === 'zh' && r.crop_name_zh ? r.crop_name_zh : r.crop_name}</b> },
      { key: 'activity_type', label: L('Work', '农事'), render: (r: any) => ACT_LABEL[r.activity_type] ? L(ACT_LABEL[r.activity_type][0], ACT_LABEL[r.activity_type][1]) : r.activity_type },
      { key: 'title', label: L('Task', '任务') },
      { key: 'when', label: L('When', '时间'), render: (r: any) => L('day ', '第 ') + r.first_day + (r.every_days ? L(', every ', '天起，每 ') + r.every_days + L(' d', ' 天') : L('', ' 天')) + (r.last_day !== null && r.last_day !== undefined ? L(' until day ', '，至第 ') + r.last_day + L('', ' 天') : '') },
      { key: 'labour_hours', label: L('Hours', '工时'), num: true, render: (r: any) => r.labour_hours === null ? '—' : num(r.labour_hours, 1) },
      { key: 'tasks', label: L('Tasks created', '已生成任务'), num: true },
      { key: 'is_active', label: L('Status', '状态'), render: (r: any) => <Pill status={r.is_active ? 'active' : 'inactive'} /> },
      { key: 'a', label: '', render: (r: any) => can('crops:write') && <span className="actions"><button className="act" title={L('Edit', '编辑')} onClick={() => setForm(r)}><Pencil size={15} /></button><button className="act" title={L('Delete', '删除')} onClick={() => setDel(r)}><Trash2 size={15} /></button></span> }
    ]} /> : <Empty>{L('No schedules yet', '暂无栽培计划')}</Empty>}</Async>
    {form && <ResourceForm title={form.id ? L('Edit Schedule', '编辑计划') : L('Add Schedule', '新增计划')} path="/crop-schedules" id={form.id} fields={form.id ? fields.filter((f) => f.name !== 'crop_id') : fields} initial={form} onClose={() => setForm(null)} onSaved={() => q.reload(true)} />}
    {del && <Confirm title={L('Delete schedule', '删除计划')} message={L('Tasks already created stay. Delete this schedule?', '已生成的任务会保留。确定删除此计划？')} onConfirm={async () => { await api('/crop-schedules/' + del.id, { method: 'DELETE' }); setDel(null); q.reload(true); }} onClose={() => setDel(null)} />}
  </Panel>;
}
