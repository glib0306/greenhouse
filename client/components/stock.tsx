import React, { useEffect, useState } from 'react';
import { Plus, Pencil, Trash2, ArrowLeftRight, ClipboardList, Warehouse, CalendarX, Eye, Send, Ban } from 'lucide-react';
import { useApp } from '../lib/app';
import { api, useApi, ApiError } from '../lib/api';
import { num, d, dt, today, CUR } from '../lib/format';
import { Panel, Async, Pill, Btn, Table, Select, Modal, Pager, SearchBox, Empty } from './ui';
import { ResourceForm, FieldDef } from './ResourceForm';

const LOC_TYPES: [string, string, string][] = [['warehouse', 'Warehouse', '仓库'], ['store', 'Store', '库房'], ['chemical_store', 'Chemical store', '农药库'], ['cold_room', 'Cold room', '冷库'],
  ['greenhouse', 'Greenhouse store', '温室边库'], ['workshop', 'Workshop', '车间'], ['vehicle', 'Vehicle', '车辆'], ['other', 'Other', '其他']];

function useNames() {
  const { lang } = useApp();
  return {
    mat: (r: any) => r.code + ' · ' + (lang === 'zh' && r.name_zh ? r.name_zh : r.name),
    loc: (r: any) => (r.location_code || r.code) + ' · ' + (lang === 'zh' && (r.location_name_zh || r.name_zh) ? (r.location_name_zh || r.name_zh) : (r.location_name || r.name)),
    type: (t: string) => { const x = LOC_TYPES.filter((y) => y[0] === t)[0]; return x ? (lang === 'zh' ? x[2] : x[1]) : t; }
  };
}
function Expiry({ date, days }: { date: string | null; days: number | null }) {
  const { L } = useApp();
  if (!date) return <span className="dim">—</span>;
  const color = days !== null && days < 0 ? 'var(--critical)' : days !== null && days <= 30 ? 'var(--warning)' : undefined;
  return <span style={{ color }}>{d(date)}{days !== null ? ' (' + (days < 0 ? L('expired ', '已过期 ') + -days + L(' d', ' 天') : days + L(' d', ' 天')) + ')' : ''}</span>;
}
function Lot({ lot }: { lot: string }) { const { L } = useApp(); return lot ? <b>{lot}</b> : <span className="dim">{L('no lot', '无批号')}</span>; }

/* ---------------- Stock card of one material ---------------- */
export function StockCard({ id, onClose, onChanged }: { id: number; onClose: () => void; onChanged?: () => void }) {
  const { L, can } = useApp();
  const n = useNames();
  const q = useApi<any>('/stock/materials/' + id);
  const [wo, setWo] = useState<any>(null);
  return <Modal wide title={L('Stock card', '库存卡') + (q.data ? ' · ' + n.mat(q.data.material) : '')} onClose={onClose}><Async q={q}>{(x) => <>
    <dl className="kv"><dt>{L('In stock', '库存')}</dt><dd><b>{num(x.material.current_stock, 3)} {x.material.unit}</b></dd><dt>{L('Home location', '默认库位')}</dt><dd>{x.material.location_code ? x.material.location_code + ' · ' + x.material.location_name : '—'}</dd><dt>{L('Unit cost', '单位成本')}</dt><dd>{num(x.material.unit_cost, 2)} {CUR}</dd></dl>
    <h4 style={{ margin: '12px 0 6px' }}>{L('Lots by location', '按库位的批号')}</h4>
    <Table rows={x.lots} empty={L('Nothing in stock', '无库存')} columns={[
      { key: 'location_code', label: L('Location', '库位'), render: (r: any) => r.location_code + ' · ' + r.location_name },
      { key: 'lot_no', label: L('Lot', '批号'), render: (r: any) => <Lot lot={r.lot_no} /> },
      { key: 'expiry_date', label: L('Expiry', '有效期'), render: (r: any) => <Expiry date={r.expiry_date} days={r.days_left} /> },
      { key: 'qty', label: L('Quantity', '数量'), num: true, render: (r: any) => num(r.qty, 3) + ' ' + x.material.unit },
      { key: 'a', label: '', render: (r: any) => can('inventory:write') && <Btn size="sm" icon={<Trash2 size={13} />} onClick={() => setWo(Object.assign({ material_id: x.material.id, unit: x.material.unit }, r))}>{L('Write off', '报废')}</Btn> }
    ]} />
    <h4 style={{ margin: '12px 0 6px' }}>{L('Recent movements', '近期变动')}</h4>
    <Table rows={x.moves} empty={L('No movements', '暂无变动')} columns={[
      { key: 'created_at', label: L('Time', '时间'), render: (r: any) => dt(r.created_at) }, { key: 'txn_type', label: L('Type', '类型'), render: (r: any) => r.txn_type || '—' },
      { key: 'location_code', label: L('Location', '库位') }, { key: 'lot_no', label: L('Lot', '批号'), render: (r: any) => <Lot lot={r.lot_no} /> },
      { key: 'qty', label: L('Quantity', '数量'), num: true, render: (r: any) => <span className={r.qty > 0 ? 'up' : 'down'}>{(r.qty > 0 ? '+' : '') + num(r.qty, 3)}</span> },
      { key: 'ref', label: L('Reference', '关联'), render: (r: any) => [r.batch_no, r.notes].filter(Boolean).join(' · ') || '—' }, { key: 'username', label: L('User', '用户'), render: (r: any) => r.username || '—' }
    ]} />
    {wo && <WriteOff row={wo} onClose={() => setWo(null)} onSaved={() => { q.reload(true); if (onChanged) onChanged(); }} />}
  </>}</Async></Modal>;
}

function WriteOff({ row, onClose, onSaved }: { row: any; onClose: () => void; onSaved: () => void }) {
  const { L } = useApp();
  return <ResourceForm title={L('Write off ', '报废 ') + (row.lot_no || L('(no lot)', '（无批号）')) + ' · ' + row.location_code} path="/stock/write-off" method="POST"
    initial={{ material_id: row.material_id, location_id: row.location_id, lot_no: row.lot_no, quantity: row.qty, reason: row.days_left !== null && row.days_left < 0 ? L('Past expiry date', '超过有效期') : '' }}
    transform={(v) => Object.assign(v, { material_id: row.material_id, location_id: row.location_id, lot_no: row.lot_no })}
    fields={[{ name: 'quantity', label: L('Quantity', '数量') + ' (' + row.unit + ')', type: 'number', required: true, hint: L('At most ', '最多 ') + num(row.qty, 3) }, { name: 'reason', label: L('Reason', '原因'), required: true, full: true }]}
    onClose={onClose} onSaved={onSaved} />;
}

/* ---------------- Locations ---------------- */
export function LocationsTab({ onOpen }: { onOpen: (locationId: number) => void }) {
  const { L, lang, can } = useApp();
  const n = useNames();
  const [tick, setTick] = useState(0);
  const q = useApi<any>('/stock/overview', { deps: [tick] });
  const [edit, setEdit] = useState<any>(null);
  const fields: FieldDef[] = [
    { name: 'code', label: L('Code', '编码'), required: true }, { name: 'location_type', label: L('Type', '类型'), type: 'select', options: LOC_TYPES.map((t) => ({ value: t[0], label: lang === 'zh' ? t[2] : t[1] })) },
    { name: 'name', label: L('Name (EN)', '名称（英文）'), required: true }, { name: 'name_zh', label: L('Name (ZH)', '名称（中文）') },
    { name: 'greenhouse_id', label: L('Greenhouse', '温室'), type: 'select', optionsFrom: { path: '/greenhouses?pageSize=100', label: (r) => r.code + ' · ' + r.name } },
    { name: 'status', label: L('Status', '状态'), type: 'select', options: [{ value: 'active', label: L('Active', '启用') }, { value: 'inactive', label: L('Inactive', '停用') }] },
    { name: 'notes', label: L('Notes', '备注'), full: true }
  ];
  return <Panel title={L('Stock Locations', '库位')} right={can('inventory:write') && <Btn size="sm" icon={<Plus size={14} />} onClick={() => setEdit({ status: 'active', location_type: 'store' })}>{L('Add Location', '新增库位')}</Btn>}>
    <Async q={q}>{(x) => <Table rows={x.locations} onRowClick={(r: any) => onOpen(r.id)} columns={[
      { key: 'code', label: L('Location', '库位'), render: (r: any) => <span><b>{r.code}</b> · {lang === 'zh' && r.name_zh ? r.name_zh : r.name}</span> },
      { key: 'location_type', label: L('Type', '类型'), render: (r: any) => n.type(r.location_type) + (r.greenhouse_code ? ' · ' + r.greenhouse_code : '') },
      { key: 'materials', label: L('Materials', '物料数'), num: true },
      { key: 'value', label: L('Value', '金额') + ' (' + CUR + ')', num: true, render: (r: any) => num(r.value) },
      { key: 'expiring', label: L('Lots expiring ≤30 d', '30天内到期批号'), num: true, render: (r: any) => r.expiring ? <span style={{ color: 'var(--warning)' }}>{r.expiring}</span> : '0' },
      { key: 'expired', label: L('Expired lots', '过期批号'), num: true, render: (r: any) => r.expired ? <span className="down">{r.expired}</span> : '0' },
      { key: 'status', label: L('Status', '状态'), render: (r: any) => <Pill status={r.status} /> },
      { key: 'a', label: '', render: (r: any) => can('inventory:write') && <button className="act" title={L('Edit', '编辑')} onClick={(e) => { e.stopPropagation(); setEdit(r); }}><Pencil size={15} /></button> }
    ]} />}</Async>
    {edit && <ResourceForm title={edit.id ? L('Edit Location', '编辑库位') : L('Add Location', '新增库位')} path="/stock-locations" id={edit.id} fields={fields} initial={edit} onClose={() => setEdit(null)} onSaved={() => setTick((t) => t + 1)} />}
  </Panel>;
}

/* ---------------- Lots by location, expiry ---------------- */
export function LotsTab({ locationId, onLocation, onCard }: { locationId: string; onLocation: (v: string) => void; onCard: (materialId: number) => void }) {
  const { L, can } = useApp();
  const n = useNames();
  const [expiry, setExpiry] = useState('all'); const [search, setSearch] = useState(''); const [tick, setTick] = useState(0); const [wo, setWo] = useState<any>(null);
  const locs = useApi<any>('/stock-locations?pageSize=200');
  const q = useApi<any>('/stock/balances?expiry=' + expiry + '&days=30' + (locationId ? '&location_id=' + locationId : '') + '&search=' + encodeURIComponent(search), { deps: [tick] });
  return <Panel title={L('Lots by Location', '库位批号')} right={<>
    <Select value={locationId} onChange={onLocation} options={[{ value: '', label: L('All locations', '全部库位') }].concat((locs.data ? locs.data.rows : []).map((l: any) => ({ value: String(l.id), label: n.loc(l) })))} />
    <Select value={expiry} onChange={setExpiry} options={[{ value: 'all', label: L('All lots', '全部批号') }, { value: 'expiring', label: L('Expiring ≤30 d', '30天内到期') }, { value: 'expired', label: L('Expired', '已过期') }]} />
    <SearchBox value={search} onChange={setSearch} placeholder={L('Material or lot…', '物料或批号…')} /></>}>
    <Async q={q}>{(x) => <>
      <Table rows={x.rows} onRowClick={(r: any) => onCard(r.material_id)} empty={L('No stock here', '无库存')} columns={[
        { key: 'code', label: L('Material', '物料'), render: (r: any) => n.mat(r) },
        { key: 'location_code', label: L('Location', '库位') },
        { key: 'lot_no', label: L('Lot', '批号'), render: (r: any) => <Lot lot={r.lot_no} /> },
        { key: 'expiry_date', label: L('Expiry', '有效期'), render: (r: any) => <Expiry date={r.expiry_date} days={r.days_left} /> },
        { key: 'qty', label: L('Quantity', '数量'), num: true, render: (r: any) => num(r.qty, 3) + ' ' + r.unit },
        { key: 'value', label: L('Value', '金额'), num: true, render: (r: any) => num(r.value, 2) },
        { key: 'a', label: '', render: (r: any) => can('inventory:write') && r.days_left !== null && r.days_left < 0 && <Btn size="sm" icon={<Trash2 size={13} />} onClick={(e: any) => { e.stopPropagation(); setWo(r); }}>{L('Write off', '报废')}</Btn> }
      ]} />
      <p className="dim" style={{ fontSize: 12.5 }}>{x.rows.length} {L('lots', '个批号')} · {L('value', '金额')} {num(x.rows.reduce((s: number, r: any) => s + r.value, 0), 2)} {CUR} · {L('Issues take the lot that expires first unless a lot is named.', '出库时除非指定批号，否则先出最早到期的批号。')}</p>
    </>}</Async>
    {wo && <WriteOff row={wo} onClose={() => setWo(null)} onSaved={() => setTick((t) => t + 1)} />}
  </Panel>;
}

/* ---------------- Transfers ---------------- */
function TransferForm({ onClose, onSaved }: { onClose: () => void; onSaved: (id: number) => void }) {
  const { L, toast } = useApp();
  const n = useNames();
  const locs = useApi<any>('/stock-locations?pageSize=200&status=active');
  const [from, setFrom] = useState(''); const [to, setTo] = useState(''); const [notes, setNotes] = useState('');
  const bal = useApi<any>(from ? '/stock/balances?location_id=' + from : null);
  const [pick, setPick] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false); const [err, setErr] = useState('');
  useEffect(() => setPick({}), [from]);
  const key = (r: any) => r.material_id + '|' + r.lot_no;
  const rows = bal.data ? bal.data.rows : [];
  const lines = rows.filter((r: any) => Number(pick[key(r)]) > 0).map((r: any) => ({ material_id: r.material_id, lot_no: r.lot_no, quantity: Number(pick[key(r)]) }));
  const save = async () => {
    setBusy(true); setErr('');
    try { const r = await api<any>('/stock/transfers', { method: 'POST', body: { from_location_id: Number(from), to_location_id: Number(to), lines, notes: notes || null } }); toast(r.transfer_no + L(' done', ' 已完成'), 'success'); onSaved(r.id); onClose(); }
    catch (e) { setErr((e as ApiError).message); } finally { setBusy(false); }
  };
  const opts = [{ value: '', label: L('— select —', '— 请选择 —') }].concat((locs.data ? locs.data.rows : []).map((l: any) => ({ value: String(l.id), label: n.loc(l) })));
  return <Modal wide title={L('Stock Transfer', '库存调拨')} onClose={onClose} footer={<>{err ? <span style={{ marginRight: 'auto', color: 'var(--critical)' }}>{err}</span> : <span className="dim" style={{ marginRight: 'auto' }}>{lines.length} {L('line(s)', '行')}</span>}<Btn onClick={onClose}>{L('Cancel', '取消')}</Btn><Btn kind="primary" busy={busy} disabled={!from || !to || from === to || !lines.length} onClick={save}>{L('Transfer', '调拨')}</Btn></>}>
    <div className="form-grid">
      <div className="field"><label>{L('From', '调出库位')} *</label><Select value={from} onChange={setFrom} options={opts} /></div>
      <div className="field"><label>{L('To', '调入库位')} *</label><Select value={to} onChange={setTo} options={opts.filter((o) => !o.value || o.value !== from)} /></div>
      <div className="field" style={{ gridColumn: '1 / -1' }}><label>{L('Notes', '备注')}</label><input className="input" maxLength={255} value={notes} onChange={(e) => setNotes(e.target.value)} /></div>
    </div>
    {from ? <Async q={bal}>{() => <div style={{ maxHeight: 320, overflow: 'auto' }}><Table rows={rows} rowKey={(r: any) => key(r)} empty={L('Nothing in stock at this location', '该库位无库存')} columns={[
      { key: 'code', label: L('Material', '物料'), render: (r: any) => n.mat(r) }, { key: 'lot_no', label: L('Lot', '批号'), render: (r: any) => <Lot lot={r.lot_no} /> },
      { key: 'expiry_date', label: L('Expiry', '有效期'), render: (r: any) => <Expiry date={r.expiry_date} days={r.days_left} /> },
      { key: 'qty', label: L('Available', '可调'), num: true, render: (r: any) => num(r.qty, 3) + ' ' + r.unit },
      { key: 'p', label: L('Move', '调拨数量'), render: (r: any) => <span className="row" style={{ gap: 4 }}><input className="input" style={{ width: 90 }} type="number" min={0} max={r.qty} step="any" value={pick[key(r)] || ''} onChange={(e) => setPick(Object.assign({}, pick, { [key(r)]: e.target.value }))} /><Btn size="sm" onClick={() => setPick(Object.assign({}, pick, { [key(r)]: String(r.qty) }))}>{L('All', '全部')}</Btn></span> }
    ]} /></div>}</Async> : <p className="dim">{L('Choose the location to move from.', '请选择调出库位。')}</p>}
  </Modal>;
}

function TransferView({ id, onClose }: { id: number; onClose: () => void }) {
  const { L } = useApp();
  const n = useNames();
  const q = useApi<any>('/stock/transfers/' + id);
  return <Modal wide title={L('Transfer', '调拨单') + (q.data ? ' ' + q.data.transfer_no : '')} onClose={onClose}><Async q={q}>{(t) => <>
    <dl className="kv"><dt>{L('From → to', '调出 → 调入')}</dt><dd>{t.from_code} · {t.from_name} → {t.to_code} · {t.to_name}</dd><dt>{L('When', '时间')}</dt><dd>{dt(t.created_at)} · {t.created_by_name || '—'}</dd>{t.notes && <><dt>{L('Notes', '备注')}</dt><dd>{t.notes}</dd></>}</dl>
    <Table rows={t.lines} columns={[{ key: 'code', label: L('Material', '物料'), render: (r: any) => n.mat(r) }, { key: 'lot_no', label: L('Lot', '批号'), render: (r: any) => <Lot lot={r.lot_no} /> },
      { key: 'expiry_date', label: L('Expiry', '有效期'), render: (r: any) => d(r.expiry_date) }, { key: 'quantity', label: L('Quantity', '数量'), num: true, render: (r: any) => num(r.quantity, 3) + ' ' + r.unit }]} />
  </>}</Async></Modal>;
}

export function TransfersTab() {
  const { L, can } = useApp();
  const [page, setPage] = useState(1); const [tick, setTick] = useState(0); const [create, setCreate] = useState(false); const [view, setView] = useState<number | null>(null);
  const q = useApi<any>('/stock/transfers?pageSize=20&page=' + page, { deps: [tick] });
  return <Panel title={L('Stock Transfers', '库存调拨')} right={can('inventory:write') && <Btn size="sm" kind="accent" icon={<ArrowLeftRight size={14} />} onClick={() => setCreate(true)}>{L('New Transfer', '新建调拨')}</Btn>}>
    <Async q={q}>{(x) => <>
      <Table rows={x.rows} onRowClick={(r: any) => setView(r.id)} empty={L('No transfers yet', '暂无调拨')} columns={[
        { key: 'transfer_no', label: L('Transfer', '调拨单'), render: (r: any) => <b style={{ color: 'var(--primary-2)' }}>{r.transfer_no}</b> }, { key: 'created_at', label: L('When', '时间'), render: (r: any) => dt(r.created_at) },
        { key: 'from_code', label: L('From', '调出'), render: (r: any) => r.from_code + ' · ' + r.from_name }, { key: 'to_code', label: L('To', '调入'), render: (r: any) => r.to_code + ' · ' + r.to_name },
        { key: 'line_count', label: L('Lines', '行数'), num: true }, { key: 'created_by_name', label: L('By', '操作人'), render: (r: any) => r.created_by_name || '—' }, { key: 'notes', label: L('Notes', '备注'), render: (r: any) => r.notes || '' },
        { key: 'a', label: '', render: () => <Eye size={15} className="dim" /> }
      ]} />
      <Pager page={x.page} pageSize={x.pageSize} total={x.total} onPage={setPage} />
    </>}</Async>
    {create && <TransferForm onClose={() => setCreate(false)} onSaved={(id) => { setTick((t) => t + 1); setView(id); }} />}
    {view && <TransferView id={view} onClose={() => setView(null)} />}
  </Panel>;
}

/* ---------------- Stock counts ---------------- */
function CountSheet({ id, onClose, onChanged }: { id: number; onClose: () => void; onChanged: () => void }) {
  const { L, can, toast } = useApp();
  const n = useNames();
  const q = useApi<any>('/stock/counts/' + id);
  const [vals, setVals] = useState<Record<number, { c: string; n: string }>>({});
  const [busy, setBusy] = useState(''); const [err, setErr] = useState('');
  const [add, setAdd] = useState<any>(null);
  const mats = useApi<any>(add ? '/materials?pageSize=500&status=active' : null);
  useEffect(() => { if (q.data) { const v: any = {}; q.data.lines.forEach((x: any) => { v[x.id] = { c: x.counted_qty === null ? '' : String(x.counted_qty), n: x.note || '' }; }); setVals(v); } }, [q.data]);
  const s = q.data; const draft = s && s.status === 'draft' && can('inventory:write');
  const saveLines = async (extra?: any[]) => {
    await api('/stock/counts/' + id + '/lines', { method: 'PUT', body: { lines: Object.keys(vals).map((k) => ({ id: Number(k), counted_qty: vals[Number(k)].c === '' ? null : Number(vals[Number(k)].c), note: vals[Number(k)].n || null })), add: extra || [] } });
  };
  const run = async (what: string) => {
    setBusy(what); setErr('');
    try {
      if (what === 'save') { await saveLines(); toast(L('Counts saved', '盘点数已保存'), 'success'); }
      if (what === 'add') { await saveLines([{ material_id: Number(add.material_id), lot_no: add.lot_no || '', expiry_date: add.expiry_date || null, counted_qty: Number(add.counted_qty), note: add.note || null }]); setAdd(null); }
      if (what === 'post') { await saveLines(); const r = await api<any>('/stock/counts/' + id + '/post', { method: 'POST', body: {} }); toast(L('Count posted: ', '盘点已过账：') + r.adjustments + L(' adjustment(s)', ' 项调整'), 'success'); }
      if (what === 'cancel') { await api('/stock/counts/' + id + '/cancel', { method: 'POST', body: {} }); }
      q.reload(true); onChanged();
    } catch (e) { setErr((e as ApiError).message); } finally { setBusy(''); }
  };
  const fillSystem = () => { const v: any = {}; (s ? s.lines : []).forEach((x: any) => { v[x.id] = { c: vals[x.id] && vals[x.id].c !== '' ? vals[x.id].c : String(x.system_qty), n: vals[x.id] ? vals[x.id].n : '' }; }); setVals(v); };
  return <Modal wide title={L('Stock count', '库存盘点') + (s ? ' ' + s.count_no + ' · ' + s.location_code : '')} onClose={onClose}
    footer={<>{err ? <span style={{ marginRight: 'auto', color: 'var(--critical)' }}>{err}</span> : <span className="dim" style={{ marginRight: 'auto' }}>{s ? s.counted_lines + ' / ' + s.line_count + ' ' + L('counted', '已盘') : ''}</span>}
      {draft && <Btn kind="danger" icon={<Ban size={14} />} busy={busy === 'cancel'} onClick={() => run('cancel')}>{L('Cancel count', '作废盘点')}</Btn>}
      {draft && <Btn busy={busy === 'save'} onClick={() => run('save')}>{L('Save', '保存')}</Btn>}
      {draft && <Btn kind="primary" icon={<Send size={14} />} busy={busy === 'post'} onClick={() => run('post')}>{L('Post differences', '过账差异')}</Btn>}</>}>
    <Async q={q}>{(x) => <>
      <div className="row" style={{ gap: 8, marginBottom: 8 }}><Pill status={x.status === 'draft' ? 'open' : x.status} label={x.status === 'draft' ? L('Counting', '盘点中') : undefined} />
        <span className="dim">{d(x.count_date)}{x.category_name ? ' · ' + x.category_name : ''}{x.notes ? ' · ' + x.notes : ''}</span><div className="spacer" />
        {draft && <Btn size="sm" onClick={fillSystem}>{L('Fill empty with system quantity', '空白处填入系统数')}</Btn>}
        {draft && <Btn size="sm" icon={<Plus size={13} />} onClick={() => setAdd({ counted_qty: '' })}>{L('Found item', '盘盈物料')}</Btn>}</div>
      <Table rows={x.lines} empty={L('Nothing at this location', '该库位无库存')} columns={[
        { key: 'code', label: L('Material', '物料'), render: (r: any) => n.mat(r) }, { key: 'lot_no', label: L('Lot', '批号'), render: (r: any) => <Lot lot={r.lot_no} /> },
        { key: 'expiry_date', label: L('Expiry', '有效期'), render: (r: any) => d(r.expiry_date) },
        { key: 'system_qty', label: L('System', '系统数'), num: true, render: (r: any) => num(r.system_qty, 3) + ' ' + r.unit },
        { key: 'counted', label: L('Counted', '实盘数'), render: (r: any) => draft ? <input className="input" style={{ width: 100 }} type="number" min={0} step="any" value={vals[r.id] ? vals[r.id].c : ''} onChange={(e) => setVals(Object.assign({}, vals, { [r.id]: { c: e.target.value, n: vals[r.id] ? vals[r.id].n : '' } }))} /> : (r.counted_qty === null ? '—' : num(r.counted_qty, 3)) },
        { key: 'diff', label: L('Difference', '差异'), num: true, render: (r: any) => { const c = draft ? (vals[r.id] && vals[r.id].c !== '' ? Number(vals[r.id].c) : null) : r.counted_qty; if (c === null) return '—'; const df = Math.round((c - r.system_qty) * 1000) / 1000; return <span className={df < 0 ? 'down' : df > 0 ? 'up' : ''}>{(df > 0 ? '+' : '') + num(df, 3)}</span>; } },
        { key: 'note', label: L('Note', '说明'), render: (r: any) => draft ? <input className="input" maxLength={200} value={vals[r.id] ? vals[r.id].n : ''} onChange={(e) => setVals(Object.assign({}, vals, { [r.id]: { c: vals[r.id] ? vals[r.id].c : '', n: e.target.value } }))} /> : (r.note || '') }
      ]} />
      {x.status === 'posted' && <p className="dim" style={{ fontSize: 12.5 }}>{L('Posted ', '过账于 ')}{dt(x.posted_at)} · {x.posted_by_name} · {L('difference value ', '差异金额 ')}<b className={x.diff_value < 0 ? 'down' : ''}>{num(x.diff_value, 2)} {CUR}</b></p>}
      {draft && <p className="dim" style={{ fontSize: 12.5 }}>{L('System quantities were taken when the count started. Posting books each difference as an adjustment of that lot at this location; movements since the start are kept.', '系统数取自盘点开始时。过账时，每项差异作为该库位该批号的调整入账；开始后的出入库保留。')}</p>}
    </>}</Async>
    {add && <Modal title={L('Found item', '盘盈物料')} onClose={() => setAdd(null)} footer={<><Btn onClick={() => setAdd(null)}>{L('Cancel', '取消')}</Btn><Btn kind="primary" busy={busy === 'add'} disabled={!add.material_id || add.counted_qty === ''} onClick={() => run('add')}>{L('Add', '添加')}</Btn></>}>
      <div className="form-grid">
        <div className="field" style={{ gridColumn: '1 / -1' }}><label>{L('Material', '物料')} *</label><Select value={add.material_id || ''} onChange={(v) => setAdd(Object.assign({}, add, { material_id: v }))} options={[{ value: '', label: L('— select —', '— 请选择 —') }].concat((mats.data ? mats.data.rows : []).map((m: any) => ({ value: m.id, label: n.mat(m) })))} /></div>
        <div className="field"><label>{L('Lot', '批号')}</label><input className="input" maxLength={60} value={add.lot_no || ''} onChange={(e) => setAdd(Object.assign({}, add, { lot_no: e.target.value }))} /></div>
        <div className="field"><label>{L('Expiry', '有效期')}</label><input className="input" type="date" value={add.expiry_date || ''} onChange={(e) => setAdd(Object.assign({}, add, { expiry_date: e.target.value }))} /></div>
        <div className="field"><label>{L('Counted', '实盘数')} *</label><input className="input" type="number" min={0} step="any" value={add.counted_qty} onChange={(e) => setAdd(Object.assign({}, add, { counted_qty: e.target.value }))} /></div>
        <div className="field"><label>{L('Note', '说明')}</label><input className="input" maxLength={200} value={add.note || ''} onChange={(e) => setAdd(Object.assign({}, add, { note: e.target.value }))} /></div>
      </div>
    </Modal>}
  </Modal>;
}

export function CountsTab() {
  const { L, can, toast } = useApp();
  const n = useNames();
  const [status, setStatus] = useState('all'); const [tick, setTick] = useState(0); const [view, setView] = useState<number | null>(null); const [create, setCreate] = useState(false);
  const q = useApi<any>('/stock/counts?status=' + status, { deps: [tick] });
  return <Panel title={L('Stock Counts', '库存盘点')} right={<>
    <Select value={status} onChange={setStatus} options={[{ value: 'all', label: L('All', '全部') }, { value: 'draft', label: L('Counting', '盘点中') }, { value: 'posted', label: L('Posted', '已过账') }, { value: 'cancelled', label: L('Cancelled', '已作废') }]} />
    {can('inventory:write') && <Btn size="sm" kind="accent" icon={<ClipboardList size={14} />} onClick={() => setCreate(true)}>{L('Start Count', '开始盘点')}</Btn>}</>}>
    <Async q={q}>{(x) => <Table rows={x.rows} onRowClick={(r: any) => setView(r.id)} empty={L('No stock counts yet', '暂无盘点')} columns={[
      { key: 'count_no', label: L('Count', '盘点单'), render: (r: any) => <b style={{ color: 'var(--primary-2)' }}>{r.count_no}</b> }, { key: 'count_date', label: L('Date', '日期'), render: (r: any) => d(r.count_date) },
      { key: 'location_code', label: L('Location', '库位'), render: (r: any) => n.loc(r) }, { key: 'category_name', label: L('Category', '类别'), render: (r: any) => r.category_name || L('All', '全部') },
      { key: 'progress', label: L('Counted', '已盘'), num: true, render: (r: any) => r.counted_lines + ' / ' + r.line_count },
      { key: 'status', label: L('Status', '状态'), render: (r: any) => <Pill status={r.status === 'draft' ? 'open' : r.status} label={r.status === 'draft' ? L('Counting', '盘点中') : undefined} /> },
      { key: 'posted_at', label: L('Posted', '过账'), render: (r: any) => r.posted_at ? dt(r.posted_at) + ' · ' + (r.posted_by_name || '') : '—' }
    ]} />}</Async>
    {create && <ResourceForm title={L('Start Stock Count', '开始盘点')} path="/stock/counts" method="POST" initial={{ count_date: today() }} fields={[
      { name: 'location_id', label: L('Location', '库位'), type: 'select', required: true, optionsFrom: { path: '/stock-locations?pageSize=200&status=active', label: (r) => r.code + ' · ' + r.name } },
      { name: 'category_id', label: L('Only this category', '仅此类别'), type: 'select', optionsFrom: { path: '/material-categories?pageSize=50', label: (r) => r.name } },
      { name: 'count_date', label: L('Count date', '盘点日期'), type: 'date' }, { name: 'notes', label: L('Notes', '备注'), full: true }
    ]} onClose={() => setCreate(false)} onSaved={(r) => { setTick((t) => t + 1); if (r && r.id) { setView(r.id); toast(r.count_no + ': ' + r.lines + L(' lines to count', ' 行待盘'), 'success'); } }} />}
    {view && <CountSheet id={view} onClose={() => setView(null)} onChanged={() => setTick((t) => t + 1)} />}
  </Panel>;
}
