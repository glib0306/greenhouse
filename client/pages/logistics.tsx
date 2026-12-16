import React, { useEffect, useState } from 'react';
import { Plus, Pencil, Package, Snowflake, Truck, Thermometer, AlertTriangle, CalendarX, Scale, MoveRight, Trash2, MapPin, CheckCircle2, XCircle, Play, Eye } from 'lucide-react';
import { useApp } from '../lib/app';
import { api, useApi, ApiError } from '../lib/api';
import { num, d, dt, today, CUR } from '../lib/format';
import { Panel, Kpi, Async, Pill, Btn, Table, Tabs, Modal, Select, SearchBox, Pager, Bar, Empty } from '../components/ui';
import { LineChart, SERIES } from '../components/charts';
import { ResourceForm, FieldDef } from '../components/ResourceForm';

const VEHICLE_TYPES = ['van', 'truck', 'reefer_truck', 'pickup', 'tricycle', 'other'];

/* ---------------- Pack a batch's harvest into a lot ---------------- */
function PackForm({ batchId, onClose, onSaved }: { batchId?: number; onClose: () => void; onSaved: () => void }) {
  const { L, lang, toast } = useApp();
  const batches = useApi<any[]>('/pack-lots/packable');
  const types = useApi<any>('/packaging-types?pageSize=100&status=active');
  const rooms = useApi<any>('/cold-rooms?pageSize=100&status=active');
  const [v, setV] = useState<any>({ batch_id: batchId || '', packed_on: today(), packs: '', grade: 'A' });
  const [busy, setBusy] = useState(false); const [err, setErr] = useState('');
  const set = (k: string, x: any) => setV((o: any) => Object.assign({}, o, { [k]: x }));
  const b = (batches.data || []).filter((x) => String(x.id) === String(v.batch_id))[0];
  const t = (types.data ? types.data.rows : []).filter((x: any) => String(x.id) === String(v.packaging_type_id))[0];
  const kg = t && v.packs ? Math.round(Number(v.packs) * Number(t.net_kg) * 100) / 100 : 0;
  const over = b && kg > b.packable_kg + 0.005;
  useEffect(() => { if (b && b.quality_grade && !v.gradeTouched) set('grade', b.quality_grade); }, [v.batch_id]);
  const fill = () => { if (b && t) set('packs', Math.floor(b.packable_kg / Number(t.net_kg))); };
  const save = async () => {
    setBusy(true); setErr('');
    try {
      const r = await api<any>('/pack-lots', { method: 'POST', body: { batch_id: Number(v.batch_id), packaging_type_id: Number(v.packaging_type_id), packs: Number(v.packs), packed_on: v.packed_on, grade: v.grade || null, cold_room_id: v.cold_room_id || null, notes: v.notes || null } });
      toast(L('Lot ', '批号 ') + r.lot_no + L(' packed', ' 已包装'), 'success');
      (r.warnings || []).forEach((w: string) => toast(w, 'error'));
      onSaved(); onClose();
    } catch (e) { setErr((e as ApiError).message); } finally { setBusy(false); }
  };
  return <Modal wide title={L('Pack Harvest', '包装入库')} onClose={onClose} footer={<><Btn onClick={onClose}>{L('Cancel', '取消')}</Btn><Btn kind="primary" busy={busy} disabled={!v.batch_id || !v.packaging_type_id || !v.packs || over} onClick={save}>{L('Create lot', '生成批号')}</Btn></>}>
    <div className="form-grid">
      <div className="field" style={{ gridColumn: '1 / -1' }}><label>{L('Batch (harvested, not yet packed)', '批次（已采收、未包装）')} *</label>
        <Select value={v.batch_id} onChange={(x) => set('batch_id', x)} options={[{ value: '', label: L('— select —', '— 请选择 —') }].concat((batches.data || []).map((x) => ({ value: x.id, label: x.batch_no + ' · ' + (lang === 'zh' && x.crop_name_zh ? x.crop_name_zh : x.crop_name) + ' · ' + num(x.packable_kg, 1) + ' kg ' + L('to pack', '待包装') })))} /></div>
      <div className="field"><label>{L('Pack format', '包装规格')} *</label><Select value={v.packaging_type_id || ''} onChange={(x) => set('packaging_type_id', x)} options={[{ value: '', label: L('— select —', '— 请选择 —') }].concat((types.data ? types.data.rows : []).map((x: any) => ({ value: x.id, label: (lang === 'zh' && x.name_zh ? x.name_zh : x.name) + ' (' + num(x.net_kg, 2) + ' kg)' })))} /></div>
      <div className="field"><label>{L('Packs', '件数')} *</label><div className="row"><input className="input" type="number" min={1} value={v.packs} onChange={(e) => set('packs', e.target.value)} />{b && t && <Btn size="sm" onClick={fill}>{L('All', '全部')}</Btn>}</div>
        {kg > 0 && <span className="hint" style={over ? { color: 'var(--critical)' } : undefined}>{num(kg, 2)} kg{b ? ' / ' + num(b.packable_kg, 1) + ' kg ' + L('available', '可包装') : ''}</span>}</div>
      <div className="field"><label>{L('Grade', '等级')}</label><Select value={v.grade} onChange={(x) => setV(Object.assign({}, v, { grade: x, gradeTouched: true }))} options={[{ value: '', label: '—' }].concat(['A', 'B', 'C'].map((g) => ({ value: g, label: g })))} /></div>
      <div className="field"><label>{L('Packed on', '包装日期')}</label><input className="input" type="date" max={today()} value={v.packed_on} onChange={(e) => set('packed_on', e.target.value)} /></div>
      <div className="field"><label>{L('Store in', '存放冷库')}</label><Select value={v.cold_room_id || ''} onChange={(x) => set('cold_room_id', x)} options={[{ value: '', label: L('— not yet stored —', '— 暂不入库 —') }].concat((rooms.data ? rooms.data.rows : []).map((x: any) => ({ value: x.id, label: x.code + ' · ' + (lang === 'zh' && x.name_zh ? x.name_zh : x.name) + ' (' + num(x.temp_min, 1) + '–' + num(x.temp_max, 1) + ' °C)' })))} /></div>
      <div className="field"><label>{L('Best before', '保质期至')}</label><input className="input" disabled value={t && t.shelf_life_days ? L('packed on + ', '包装日期 + ') + t.shelf_life_days + L(' days', ' 天') : '—'} /></div>
      <div className="field" style={{ gridColumn: '1 / -1' }}><label>{L('Notes', '备注')}</label><input className="input" maxLength={255} value={v.notes || ''} onChange={(e) => set('notes', e.target.value)} /></div>
    </div>
    {t && t.material_code && <p className="dim" style={{ fontSize: 12.5 }}>{L('Each pack takes one ', '每件消耗 1 个 ')}{t.material_code} · {t.material_name}{L(' from stock.', '（从库存扣减）。')}</p>}
    {err && <p style={{ color: 'var(--critical)' }}>{err}</p>}
  </Modal>;
}

/* ---------------- Lots in stock ---------------- */
function LotsTab({ reload, onChanged }: { reload: number; onChanged: () => void }) {
  const { L, lang, can } = useApp();
  const w = can('production:write');
  const [status, setStatus] = useState('in_stock'); const [search, setSearch] = useState(''); const [page, setPage] = useState(1);
  const [act, setAct] = useState<{ kind: string; lot: any } | null>(null); const [pack, setPack] = useState<number | null | undefined>(undefined);
  const q = useApi<any>('/pack-lots?pageSize=20&page=' + page + '&status=' + status + '&search=' + encodeURIComponent(search), { deps: [reload] });
  const pb = useApi<any[]>('/pack-lots/packable', { deps: [reload] });
  const done = () => { q.reload(true); pb.reload(true); onChanged(); };
  const nm = (r: any) => lang === 'zh' && r.crop_name_zh ? r.crop_name_zh : r.crop_name;
  return <div className="grid" style={{ gridTemplateColumns: 'minmax(0,2.7fr) minmax(0,1fr)', alignItems: 'start' }}>
    <Panel title={L('Packed Lots', '包装批号')} right={<><Select value={status} onChange={(x) => { setStatus(x); setPage(1); }} options={[{ value: 'in_stock', label: L('In stock', '在库') }, { value: 'dispatched', label: L('Dispatched', '已发运') }, { value: 'discarded', label: L('Discarded', '已报废') }, { value: 'all', label: L('All', '全部') }]} /><SearchBox value={search} onChange={(x) => { setSearch(x); setPage(1); }} placeholder={L('Lot, batch or crop…', '批号、批次或作物…')} /></>}>
      <Async q={q}>{(x) => <>
        <Table rows={x.rows} empty={L('No lots', '暂无批号')} columns={[
          { key: 'lot_no', label: L('Lot', '批号'), render: (r: any) => <b style={{ color: 'var(--primary-2)' }}>{r.lot_no}</b> },
          { key: 'batch', label: L('Batch · crop', '批次 · 作物'), render: (r: any) => <span>{r.batch_no}<br /><span className="dim" style={{ fontSize: 12 }}>{nm(r)}{r.grade ? ' · ' + r.grade : ''} · {lang === 'zh' && r.pack_name_zh ? r.pack_name_zh : r.pack_name}</span></span> },
          { key: 'packs_left', label: L('Left', '剩余'), num: true, render: (r: any) => <span>{num(r.packs_left)} / {num(r.packs)}<br /><span className="dim" style={{ fontSize: 12 }}>{num(r.kg_left, 1)} kg</span></span> },
          { key: 'room_code', label: L('Store', '冷库'), render: (r: any) => r.room_code || '—' },
          { key: 'best_before', label: L('Best before', '保质期'), render: (r: any) => r.best_before ? <span style={{ color: r.days_left !== null && r.days_left < 0 ? 'var(--critical)' : r.days_left !== null && r.days_left <= 2 ? 'var(--warning)' : undefined }}>{d(r.best_before)}{r.days_left !== null && r.packs_left > 0 ? ' (' + r.days_left + ' ' + L('d', '天') + ')' : ''}</span> : '—' },
          { key: 'status', label: L('Status', '状态'), render: (r: any) => <Pill status={r.status} /> },
          { key: 'a', label: '', render: (r: any) => w && (r.status === 'packed' || r.status === 'stored') && r.packs_left > 0 && <span className="row" style={{ gap: 2 }}>
            <button className="act" title={L('Move to cold room', '移库')} onClick={() => setAct({ kind: 'move', lot: r })}><MoveRight size={15} /></button>
            <button className="act" title={L('Discard', '报废')} onClick={() => setAct({ kind: 'discard', lot: r })}><Trash2 size={15} /></button></span> }
        ]} />
        <Pager page={x.page} pageSize={x.pageSize} total={x.total} onPage={setPage} />
      </>}</Async>
    </Panel>
    <Panel title={L('Harvest to Pack', '待包装采收')} right={w && <Btn size="sm" kind="accent" icon={<Plus size={14} />} onClick={() => setPack(null)}>{L('Pack', '包装')}</Btn>}>
      <Async q={pb}>{(rows) => rows.length ? <Table rows={rows} columns={[
        { key: 'batch_no', label: L('Batch', '批次'), render: (r: any) => <span><b>{r.batch_no}</b><br /><span className="dim" style={{ fontSize: 12 }}>{nm(r)} · {r.greenhouse_code}</span></span> },
        { key: 'packable_kg', label: L('To pack', '待包装'), num: true, render: (r: any) => <span>{num(r.packable_kg, 1)} kg<br /><span className="dim" style={{ fontSize: 12 }}>{d(r.last_harvest)}</span></span> },
        { key: 'a', label: '', render: (r: any) => w && <button className="act" title={L('Pack', '包装')} onClick={() => setPack(r.id)}><Package size={15} /></button> }
      ]} /> : <Empty>{L('Everything harvested in the last 30 days is packed', '近30天采收的产品均已包装')}</Empty>}</Async>
    </Panel>
    {pack !== undefined && <PackForm batchId={pack || undefined} onClose={() => setPack(undefined)} onSaved={done} />}
    {act && act.kind === 'move' && <ResourceForm title={L('Move ', '移库 ') + act.lot.lot_no} path={'/pack-lots/' + act.lot.id + '/move'} method="POST" initial={{ cold_room_id: act.lot.cold_room_id || '' }} fields={[{ name: 'cold_room_id', label: L('Cold room', '冷库'), type: 'select', required: true, full: true, optionsFrom: { path: '/cold-rooms?pageSize=100&status=active', label: (r) => r.code + ' · ' + (lang === 'zh' && r.name_zh ? r.name_zh : r.name) } }]} onClose={() => setAct(null)} onSaved={done} />}
    {act && act.kind === 'discard' && <ResourceForm title={L('Discard from ', '报废 ') + act.lot.lot_no} path={'/pack-lots/' + act.lot.id + '/discard'} method="POST" initial={{ packs: act.lot.packs_left }} fields={[
      { name: 'packs', label: L('Packs', '件数'), type: 'number', required: true, hint: L('At most ', '最多 ') + act.lot.packs_left },
      { name: 'reason', label: L('Reason', '原因'), required: true, full: true, hint: L('e.g. past best-before, damaged in store', '如：超过保质期、储存中损坏') }
    ]} onClose={() => setAct(null)} onSaved={done} />}
  </div>;
}

/* ---------------- Cold rooms ---------------- */
function RoomLog({ room, reload }: { room: any; reload: number }) {
  const { L } = useApp();
  const [days, setDays] = useState('14');
  const q = useApi<any>('/cold-rooms/' + room.id + '/logs?days=' + days, { deps: [reload, room.id] });
  return <Panel title={<span className="row"><Thermometer size={17} />{room.code} · {L('Temperature log', '温度记录')}</span>} right={<Select value={days} onChange={setDays} options={['7', '14', '30', '90'].map((x) => ({ value: x, label: L('Last ' + x + ' days', '最近 ' + x + ' 天') }))} />}>
    <Async q={q}>{(x) => x.rows.length ? <>
      <LineChart height={220} unit="°C" digits={1} markers x={x.rows.map((r: any) => dt(r.logged_at))} xFormat={(s) => s.slice(5, 10)}
        series={[{ name: L('Temperature', '温度'), color: SERIES[0], values: x.rows.map((r: any) => Number(r.temperature)) },
          { name: L('Max', '上限'), color: 'var(--critical)', dash: true, values: x.rows.map(() => Number(room.temp_max)) },
          { name: L('Min', '下限'), color: 'var(--info)', dash: true, values: x.rows.map(() => Number(room.temp_min)) }]} />
      <p className="dim" style={{ fontSize: 12.5 }}>{x.readings} {L('readings', '次读数')} · {x.out_of_range} {L('out of range', '次超限')} · {L('compliance', '达标率')} {x.compliance_pct === null ? '—' : num(x.compliance_pct, 1) + '%'}</p>
      <Table rows={x.rows.filter((r: any) => Number(r.out_of_range)).slice(-8).reverse()} empty={L('No out-of-range readings', '无超限读数')} columns={[
        { key: 'logged_at', label: L('Time', '时间'), render: (r: any) => dt(r.logged_at) }, { key: 'temperature', label: '°C', num: true, render: (r: any) => <span className="down">{num(r.temperature, 1)}</span> },
        { key: 'note', label: L('Action taken', '处理措施') }, { key: 'logged_by', label: L('By', '记录人'), render: (r: any) => r.logged_by || '—' }]} />
    </> : <Empty>{L('No readings in this period', '该时段无读数')}</Empty>}</Async>
  </Panel>;
}

function RoomsTab({ reload, onChanged }: { reload: number; onChanged: () => void }) {
  const { L, lang, can } = useApp();
  const w = can('production:write');
  const q = useApi<any[]>('/logistics/cold-rooms', { deps: [reload] });
  const [sel, setSel] = useState<any>(null); const [log, setLog] = useState<any>(null); const [edit, setEdit] = useState<any>(null); const [tick, setTick] = useState(0);
  const fields: FieldDef[] = [
    { name: 'code', label: L('Code', '编码'), required: true }, { name: 'location', label: L('Location', '位置') },
    { name: 'name', label: L('Name (EN)', '名称（英文）'), required: true }, { name: 'name_zh', label: L('Name (ZH)', '名称（中文）') },
    { name: 'temp_min', label: L('Min temperature (°C)', '最低温度 (°C)'), type: 'number', required: true }, { name: 'temp_max', label: L('Max temperature (°C)', '最高温度 (°C)'), type: 'number', required: true },
    { name: 'hum_min', label: L('Min humidity (%)', '最低湿度 (%)'), type: 'number' }, { name: 'hum_max', label: L('Max humidity (%)', '最高湿度 (%)'), type: 'number' },
    { name: 'capacity_kg', label: L('Capacity (kg)', '容量 (kg)'), type: 'number' },
    { name: 'status', label: L('Status', '状态'), type: 'select', options: [{ value: 'active', label: L('Active', '启用') }, { value: 'inactive', label: L('Inactive', '停用') }] },
    { name: 'notes', label: L('Notes', '备注'), full: true }
  ];
  const changed = () => { q.reload(true); setTick((t) => t + 1); onChanged(); };
  return <>
    <Panel title={L('Cold Rooms', '冷库')} right={w && <Btn size="sm" icon={<Plus size={14} />} onClick={() => setEdit({ status: 'active' })}>{L('Add Cold Room', '新增冷库')}</Btn>}>
      <Async q={q}>{(rooms) => rooms.length ? <Table rows={rooms} selectedId={sel ? sel.id : null} onRowClick={setSel} columns={[
        { key: 'code', label: L('Room', '冷库'), render: (r: any) => <span><b>{r.code}</b> · {lang === 'zh' && r.name_zh ? r.name_zh : r.name}</span> },
        { key: 'range', label: L('Set range', '设定范围'), render: (r: any) => num(r.temp_min, 1) + '–' + num(r.temp_max, 1) + ' °C' + (r.hum_min !== null && r.hum_max !== null ? ' · ' + num(r.hum_min) + '–' + num(r.hum_max) + ' %' : '') },
        { key: 'last', label: L('Last reading', '最近读数'), render: (r: any) => r.last ? <span className={Number(r.last.out_of_range) ? 'down' : ''}>{num(r.last.temperature, 1)} °C{r.last.humidity !== null ? ' · ' + num(r.last.humidity) + ' %' : ''} <span className="dim" style={{ fontSize: 12 }}>{dt(r.last.logged_at)}</span></span> : '—' },
        { key: 'state', label: L('State', '状态'), render: (r: any) => r.status !== 'active' ? <Pill status="inactive" /> : <Pill status={r.last && Number(r.last.out_of_range) ? 'alarm' : 'normal'} /> },
        { key: 'lots', label: L('Lots', '批号数'), num: true },
        { key: 'fill', label: L('Fill', '占用'), width: 150, render: (r: any) => r.fill_pct === null ? num(r.stored_kg) + ' kg' : <span className="row" style={{ gap: 6 }}><Bar value={Math.min(100, r.fill_pct)} color={r.fill_pct > 100 ? 'var(--critical)' : r.fill_pct > 85 ? 'var(--warning)' : 'var(--good)'} /><span style={{ fontSize: 12 }}>{num(r.fill_pct)}%</span></span> },
        { key: 'a', label: '', render: (r: any) => w && <span className="row" style={{ gap: 2 }} onClick={(e) => e.stopPropagation()}>
          <Btn size="sm" icon={<Thermometer size={14} />} onClick={() => setLog(r)}>{L('Log reading', '记录读数')}</Btn>
          <button className="act" title={L('Edit', '编辑')} onClick={() => setEdit(r)}><Pencil size={15} /></button></span> }
      ]} /> : <Empty>{L('No cold rooms yet', '尚无冷库')}</Empty>}</Async>
    </Panel>
    {sel ? <RoomLog room={sel} reload={tick} /> : <p className="dim" style={{ fontSize: 13 }}>{L('Select a room to see its temperature log.', '选择冷库查看温度记录。')}</p>}
    {log && <ResourceForm title={L('Temperature check · ', '温度检查 · ') + log.code} path={'/cold-rooms/' + log.id + '/logs'} method="POST" initial={{}} fields={[
      { name: 'temperature', label: L('Temperature (°C)', '温度 (°C)'), type: 'number', required: true, step: '0.1', hint: L('Set range ', '设定范围 ') + num(log.temp_min, 1) + '–' + num(log.temp_max, 1) + ' °C' },
      { name: 'humidity', label: L('Humidity (%)', '湿度 (%)'), type: 'number' },
      { name: 'note', label: L('Note / action taken', '备注 / 处理措施'), full: true, hint: (v: any) => v.temperature !== undefined && v.temperature !== '' && (Number(v.temperature) < Number(log.temp_min) || Number(v.temperature) > Number(log.temp_max)) ? <span style={{ color: 'var(--critical)' }}>{L('Out of range: say what was done. An alarm is raised.', '超出范围：请说明处理措施，系统将发出报警。')}</span> : '' }
    ]} onClose={() => setLog(null)} onSaved={(r) => { if (r && r.out_of_range) setSel(log); changed(); }} />}
    {edit && <ResourceForm title={edit.id ? L('Edit Cold Room', '编辑冷库') : L('Add Cold Room', '新增冷库')} path="/cold-rooms" id={edit.id} fields={fields} initial={edit} onClose={() => setEdit(null)} onSaved={changed} />}
  </>;
}

/* ---------------- Shipments ---------------- */
function ShipmentForm({ onClose, onSaved }: { onClose: () => void; onSaved: (id: number) => void }) {
  const { L, lang, toast } = useApp();
  const orders = useApi<any>('/sales-orders?pageSize=200&status=confirmed');
  const custs = useApi<any>('/customers?pageSize=300&status=active');
  const vehicles = useApi<any>('/vehicles?pageSize=100&status=active');
  const lots = useApi<any>('/pack-lots?pageSize=200&status=in_stock');
  const [v, setV] = useState<any>({ ship_date: today() });
  const [pick, setPick] = useState<Record<number, string>>({});
  const [busy, setBusy] = useState(false); const [err, setErr] = useState('');
  const set = (k: string, x: any) => setV((o: any) => Object.assign({}, o, { [k]: x }));
  const lines = Object.keys(pick).filter((k) => Number(pick[Number(k)]) > 0).map((k) => ({ lot_id: Number(k), packs: Number(pick[Number(k)]) }));
  const lotRows = lots.data ? lots.data.rows : [];
  const kg = lines.reduce((s, l) => { const lot = lotRows.filter((x: any) => x.id === l.lot_id)[0]; return s + (lot ? l.packs * Number(lot.net_kg) / lot.packs : 0); }, 0);
  const save = async () => {
    setBusy(true); setErr('');
    try {
      const body: any = Object.assign({}, v, { lines });
      ['sales_order_id', 'customer_id', 'vehicle_id', 'distance_km', 'freight_cost'].forEach((k) => { if (body[k] === '') body[k] = null; });
      const r = await api<any>('/shipments', { method: 'POST', body });
      toast(L('Shipment ', '发运单 ') + r.ship_no + L(' planned', ' 已计划'), 'success');
      onSaved(r.id); onClose();
    } catch (e) { setErr((e as ApiError).message); } finally { setBusy(false); }
  };
  return <Modal wide title={L('New Shipment', '新建发运单')} onClose={onClose} footer={<>{err ? <span style={{ marginRight: 'auto', color: 'var(--critical)' }}>{err}</span> : <span className="dim" style={{ marginRight: 'auto' }}>{lines.length} {L('lot(s)', '个批号')} · {num(kg, 1)} kg</span>}<Btn onClick={onClose}>{L('Cancel', '取消')}</Btn><Btn kind="primary" busy={busy} disabled={!lines.length} onClick={save}>{L('Plan shipment', '计划发运')}</Btn></>}>
    <div className="form-grid">
      <div className="field"><label>{L('Sales order', '销售订单')}</label><Select value={v.sales_order_id || ''} onChange={(x) => set('sales_order_id', x)} options={[{ value: '', label: L('— none —', '— 无 —') }].concat((orders.data ? orders.data.rows : []).map((o: any) => ({ value: o.id, label: o.so_no + ' · ' + (lang === 'zh' && o.customer_name_zh ? o.customer_name_zh : o.customer_name) })))} /></div>
      {!v.sales_order_id && <div className="field"><label>{L('Customer', '客户')}</label><Select value={v.customer_id || ''} onChange={(x) => set('customer_id', x)} options={[{ value: '', label: L('— none —', '— 无 —') }].concat((custs.data ? custs.data.rows : []).map((c: any) => ({ value: c.id, label: c.code + ' · ' + c.name })))} /></div>}
      <div className="field"><label>{L('Destination', '目的地')}</label><input className="input" maxLength={200} value={v.destination || ''} onChange={(e) => set('destination', e.target.value)} placeholder={L('Blank: the customer\'s address', '留空则使用客户地址')} /></div>
      <div className="field"><label>{L('Ship date', '发运日期')}</label><input className="input" type="date" value={v.ship_date} onChange={(e) => set('ship_date', e.target.value)} /></div>
      <div className="field"><label>{L('Vehicle', '车辆')}</label><Select value={v.vehicle_id || ''} onChange={(x) => set('vehicle_id', x)} options={[{ value: '', label: L('— none —', '— 无 —') }].concat((vehicles.data ? vehicles.data.rows : []).map((x: any) => ({ value: x.id, label: x.code + ' · ' + x.plate + (Number(x.refrigerated) ? ' · ' + L('refrigerated', '冷藏') : '') })))} /></div>
      <div className="field"><label>{L('Driver', '司机')}</label><input className="input" maxLength={80} value={v.driver || ''} onChange={(e) => set('driver', e.target.value)} /></div>
      <div className="field"><label>{L('Carrier', '承运商')}</label><input className="input" maxLength={120} value={v.carrier || ''} onChange={(e) => set('carrier', e.target.value)} /></div>
      <div className="field"><label>{L('Distance (km)', '距离 (km)')}</label><input className="input" type="number" min={0} value={v.distance_km || ''} onChange={(e) => set('distance_km', e.target.value)} /></div>
      <div className="field"><label>{L('Freight cost', '运费')} ({CUR})</label><input className="input" type="number" min={0} value={v.freight_cost || ''} onChange={(e) => set('freight_cost', e.target.value)} /></div>
    </div>
    <h4 style={{ margin: '12px 0 6px' }}>{L('Lots to ship', '发运批号')}</h4>
    <Async q={lots}>{(x) => <div style={{ maxHeight: 280, overflow: 'auto' }}><Table rows={x.rows} empty={L('No packed lots in stock', '无在库包装批号')} columns={[
      { key: 'lot_no', label: L('Lot', '批号'), render: (r: any) => <b>{r.lot_no}</b> },
      { key: 'crop', label: L('Crop', '作物'), render: (r: any) => (lang === 'zh' && r.crop_name_zh ? r.crop_name_zh : r.crop_name) + (r.grade ? ' · ' + r.grade : '') },
      { key: 'room_code', label: L('Store', '冷库'), render: (r: any) => r.room_code || '—' },
      { key: 'best_before', label: L('Best before', '保质期'), render: (r: any) => <span style={{ color: r.days_left !== null && r.days_left < 0 ? 'var(--critical)' : undefined }}>{d(r.best_before)}</span> },
      { key: 'packs_left', label: L('Packs left', '剩余件数'), num: true },
      { key: 'p', label: L('Ship packs', '发运件数'), render: (r: any) => <span className="row" style={{ gap: 4 }}><input className="input" style={{ width: 80 }} type="number" min={0} max={r.packs_left} value={pick[r.id] || ''} onChange={(e) => setPick(Object.assign({}, pick, { [r.id]: e.target.value }))} /><Btn size="sm" onClick={() => setPick(Object.assign({}, pick, { [r.id]: String(r.packs_left) }))}>{L('All', '全部')}</Btn></span> }
    ]} /></div>}</Async>
  </Modal>;
}

function ShipmentDetail({ id, onClose, onChanged }: { id: number; onClose: () => void; onChanged: () => void }) {
  const { L, lang, can, toast } = useApp();
  const w = can('sales:write');
  const q = useApi<any>('/shipments/' + id);
  const [act, setAct] = useState<string | null>(null);
  const done = (r?: any) => { if (r && r.warnings) r.warnings.forEach((x: string) => toast(x, 'error')); if (r && r.sales_order) toast(L('Sales order delivered', '销售订单已交货'), 'success'); q.reload(true); onChanged(); };
  const depart = async () => { try { await api('/shipments/' + id + '/depart', { method: 'POST', body: {} }); done(); } catch (e) { toast((e as Error).message, 'error'); } };
  return <Modal wide title={L('Shipment', '发运单') + (q.data ? ' ' + q.data.ship_no : '')} onClose={onClose}><Async q={q}>{(s) => <>
    <div className="row" style={{ gap: 8, marginBottom: 10, flexWrap: 'wrap' }}>
      <Pill status={s.status} />
      <div className="spacer" />
      {w && s.status === 'planned' && <Btn size="sm" kind="primary" icon={<Package size={14} />} onClick={() => setAct('load')}>{L('Load', '装车')}</Btn>}
      {w && s.status === 'loaded' && <Btn size="sm" kind="primary" icon={<Play size={14} />} onClick={depart}>{L('Depart', '出发')}</Btn>}
      {w && (s.status === 'loaded' || s.status === 'in_transit') && <Btn size="sm" icon={<MapPin size={14} />} onClick={() => setAct('event')}>{L('Tracking update', '在途更新')}</Btn>}
      {w && (s.status === 'loaded' || s.status === 'in_transit') && <Btn size="sm" kind="accent" icon={<CheckCircle2 size={14} />} onClick={() => setAct('deliver')}>{L('Delivered', '确认送达')}</Btn>}
      {w && ['planned', 'loaded', 'in_transit'].indexOf(s.status) >= 0 && <Btn size="sm" kind="danger" icon={<XCircle size={14} />} onClick={() => setAct('cancel')}>{L('Cancel', '取消')}</Btn>}
    </div>
    <dl className="kv">
      <dt>{L('Destination', '目的地')}</dt><dd>{s.destination}</dd>
      <dt>{L('Customer / order', '客户 / 订单')}</dt><dd>{(s.customer_name || '—') + (s.so_no ? ' · ' + s.so_no : '')}</dd>
      <dt>{L('Ship date', '发运日期')}</dt><dd>{d(s.ship_date)}</dd>
      <dt>{L('Vehicle', '车辆')}</dt><dd>{s.vehicle_code ? s.vehicle_code + ' · ' + s.plate + (Number(s.refrigerated) ? ' · ' + L('refrigerated', '冷藏') : '') : '—'}</dd>
      <dt>{L('Driver / carrier', '司机 / 承运商')}</dt><dd>{[s.driver, s.carrier].filter(Boolean).join(' · ') || '—'}</dd>
      <dt>{L('Load / arrival temp.', '装车 / 到达温度')}</dt><dd>{(s.load_temp === null ? '—' : num(s.load_temp, 1) + ' °C') + ' / ' + (s.arrival_temp === null ? '—' : num(s.arrival_temp, 1) + ' °C')}</dd>
      <dt>{L('Departed / delivered', '出发 / 送达')}</dt><dd>{dt(s.departed_at) + ' / ' + dt(s.delivered_at)}{s.received_by ? ' · ' + L('received by ', '签收人 ') + s.received_by : ''}</dd>
      <dt>{L('Distance · freight', '距离 · 运费')}</dt><dd>{(s.distance_km === null ? '—' : num(s.distance_km) + ' km') + ' · ' + (s.freight_cost === null ? '—' : num(s.freight_cost, 2) + ' ' + CUR)}</dd>
    </dl>
    <h4 style={{ margin: '12px 0 6px' }}>{L('Lots', '批号')} · {num(s.packs)} {L('packs', '件')} · {num(s.kg, 1)} kg</h4>
    <Table rows={s.lines} columns={[
      { key: 'lot_no', label: L('Lot', '批号'), render: (r: any) => <b>{r.lot_no}</b> }, { key: 'batch_no', label: L('Batch', '批次') },
      { key: 'crop', label: L('Crop', '作物'), render: (r: any) => (lang === 'zh' && r.crop_name_zh ? r.crop_name_zh : r.crop_name) + (r.grade ? ' · ' + r.grade : '') },
      { key: 'pack_name', label: L('Format', '规格') }, { key: 'packs', label: L('Packs', '件数'), num: true }, { key: 'kg', label: 'kg', num: true, render: (r: any) => num(r.kg, 1) },
      { key: 'best_before', label: L('Best before', '保质期'), render: (r: any) => d(r.best_before) }
    ]} />
    <h4 style={{ margin: '12px 0 6px' }}>{L('Tracking', '运输跟踪')}</h4>
    <Table rows={s.events} columns={[
      { key: 'occurred_at', label: L('Time', '时间'), render: (r: any) => dt(r.occurred_at) }, { key: 'status', label: L('Status', '状态'), render: (r: any) => <Pill status={r.status} /> },
      { key: 'location', label: L('Place', '地点'), render: (r: any) => r.location || '—' }, { key: 'temperature', label: '°C', num: true, render: (r: any) => r.temperature === null ? '—' : num(r.temperature, 1) },
      { key: 'note', label: L('Note', '备注'), render: (r: any) => r.note || '' }, { key: 'by_name', label: L('By', '记录人'), render: (r: any) => r.by_name || '—' }
    ]} />
    {s.notes && <p className="dim">{s.notes}</p>}
    {act === 'load' && <ResourceForm title={L('Load ', '装车 ') + s.ship_no} path={'/shipments/' + id + '/load'} method="POST" initial={{}} fields={[
      { name: 'load_temp', label: L('Product temperature at loading (°C)', '装车时产品温度 (°C)'), type: 'number', step: '0.1' }, { name: 'location', label: L('Place', '地点'), hint: L('Default: Packhouse dock', '默认：包装车间月台') }
    ]} onClose={() => setAct(null)} onSaved={done} />}
    {act === 'event' && <ResourceForm title={L('Tracking update', '在途更新')} path={'/shipments/' + id + '/events'} method="POST" initial={{}} fields={[
      { name: 'location', label: L('Place', '地点') }, { name: 'temperature', label: L('Temperature (°C)', '温度 (°C)'), type: 'number', step: '0.1' }, { name: 'note', label: L('Note', '备注'), full: true }
    ]} onClose={() => setAct(null)} onSaved={done} />}
    {act === 'deliver' && <ResourceForm title={L('Confirm delivery', '确认送达')} path={'/shipments/' + id + '/deliver'} method="POST" initial={{}} fields={[
      { name: 'received_by', label: L('Received by', '签收人'), required: true }, { name: 'arrival_temp', label: L('Arrival temperature (°C)', '到达温度 (°C)'), type: 'number', step: '0.1' },
      { name: 'note', label: L('Note', '备注'), full: true, hint: s.so_no && s.so_status === 'confirmed' ? L('Sales order ' + s.so_no + ' is delivered with it.', '销售订单 ' + s.so_no + ' 将同时交货。') : '' }
    ]} onClose={() => setAct(null)} onSaved={done} />}
    {act === 'cancel' && <ResourceForm title={L('Cancel ', '取消 ') + s.ship_no} path={'/shipments/' + id + '/cancel'} method="POST" initial={{}} fields={[
      { name: 'reason', label: L('Reason', '原因'), required: true, full: true, hint: s.status !== 'planned' ? L('Loaded packs go back to their lots.', '已装车的件数将退回原批号。') : '' }
    ]} onClose={() => setAct(null)} onSaved={done} />}
  </>}</Async></Modal>;
}

function ShipmentsTab({ reload, onChanged }: { reload: number; onChanged: () => void }) {
  const { L, can } = useApp();
  const [status, setStatus] = useState('open'); const [search, setSearch] = useState(''); const [page, setPage] = useState(1);
  const [open, setOpen] = useState<number | null>(null); const [create, setCreate] = useState(false);
  const q = useApi<any>('/shipments?pageSize=20&page=' + page + '&status=' + status + '&search=' + encodeURIComponent(search), { deps: [reload] });
  const changed = () => { q.reload(true); onChanged(); };
  return <Panel title={L('Shipments', '发运单')} right={<>
    <Select value={status} onChange={(x) => { setStatus(x); setPage(1); }} options={[{ value: 'open', label: L('Open', '进行中') }, { value: 'delivered', label: L('Delivered', '已送达') }, { value: 'cancelled', label: L('Cancelled', '已取消') }, { value: 'all', label: L('All', '全部') }]} />
    <SearchBox value={search} onChange={(x) => { setSearch(x); setPage(1); }} placeholder={L('Number, customer, order…', '单号、客户、订单…')} />
    {can('sales:write') && <Btn size="sm" kind="accent" icon={<Plus size={14} />} onClick={() => setCreate(true)}>{L('New Shipment', '新建发运单')}</Btn>}</>}>
    <Async q={q}>{(x) => <>
      <Table rows={x.rows} onRowClick={(r: any) => setOpen(r.id)} empty={L('No shipments', '暂无发运单')} columns={[
        { key: 'ship_no', label: L('Shipment', '发运单'), render: (r: any) => <b style={{ color: 'var(--primary-2)' }}>{r.ship_no}</b> },
        { key: 'ship_date', label: L('Date', '日期'), render: (r: any) => d(r.ship_date) },
        { key: 'destination', label: L('Destination', '目的地') },
        { key: 'so_no', label: L('Order', '订单'), render: (r: any) => r.so_no || '—' },
        { key: 'vehicle', label: L('Vehicle', '车辆'), render: (r: any) => r.vehicle_code ? <span>{r.vehicle_code}{Number(r.refrigerated) ? <Snowflake size={13} style={{ marginLeft: 4, color: 'var(--info)' }} /> : null}</span> : '—' },
        { key: 'packs', label: L('Packs', '件数'), num: true, render: (r: any) => num(r.packs) },
        { key: 'kg', label: 'kg', num: true, render: (r: any) => num(r.kg, 1) },
        { key: 'status', label: L('Status', '状态'), render: (r: any) => <Pill status={r.status} /> },
        { key: 'a', label: '', render: () => <Eye size={15} className="dim" /> }
      ]} />
      <Pager page={x.page} pageSize={x.pageSize} total={x.total} onPage={setPage} />
    </>}</Async>
    {create && <ShipmentForm onClose={() => setCreate(false)} onSaved={(id) => { changed(); setOpen(id); }} />}
    {open && <ShipmentDetail id={open} onClose={() => setOpen(null)} onChanged={changed} />}
  </Panel>;
}

/* ---------------- Master data: vehicles, pack formats ---------------- */
function VehiclesTab() {
  const { L, can } = useApp();
  const q = useApi<any>('/vehicles?pageSize=200');
  const [edit, setEdit] = useState<any>(null);
  const w = can('sales:write');
  const fields: FieldDef[] = [
    { name: 'code', label: L('Code', '编码'), required: true }, { name: 'plate', label: L('Plate', '车牌'), required: true },
    { name: 'vehicle_type', label: L('Type', '类型'), type: 'select', options: VEHICLE_TYPES.map((x) => ({ value: x, label: x.replace('_', ' ') })) },
    { name: 'refrigerated', label: L('Refrigerated', '冷藏'), type: 'bool' }, { name: 'capacity_kg', label: L('Capacity (kg)', '载重 (kg)'), type: 'number' },
    { name: 'carrier', label: L('Carrier (blank: own vehicle)', '承运商（留空为自有车辆）') },
    { name: 'status', label: L('Status', '状态'), type: 'select', options: [{ value: 'active', label: L('Active', '启用') }, { value: 'inactive', label: L('Inactive', '停用') }] },
    { name: 'notes', label: L('Notes', '备注'), full: true }
  ];
  return <Panel title={L('Vehicles', '车辆')} right={w && <Btn size="sm" icon={<Plus size={14} />} onClick={() => setEdit({ status: 'active', vehicle_type: 'van' })}>{L('Add Vehicle', '新增车辆')}</Btn>}>
    <Async q={q}>{(x) => <Table rows={x.rows} empty={L('No vehicles', '暂无车辆')} columns={[
      { key: 'code', label: L('Code', '编码'), render: (r: any) => <b>{r.code}</b> }, { key: 'plate', label: L('Plate', '车牌') },
      { key: 'vehicle_type', label: L('Type', '类型'), render: (r: any) => String(r.vehicle_type).replace('_', ' ') },
      { key: 'refrigerated', label: L('Refrigerated', '冷藏'), render: (r: any) => Number(r.refrigerated) ? <Snowflake size={15} color="var(--info)" /> : '—' },
      { key: 'capacity_kg', label: L('Capacity (kg)', '载重 (kg)'), num: true, render: (r: any) => num(r.capacity_kg) },
      { key: 'carrier', label: L('Carrier', '承运商'), render: (r: any) => r.carrier || L('Own', '自有') },
      { key: 'status', label: L('Status', '状态'), render: (r: any) => <Pill status={r.status} /> },
      { key: 'a', label: '', render: (r: any) => w && <button className="act" title={L('Edit', '编辑')} onClick={() => setEdit(r)}><Pencil size={15} /></button> }
    ]} />}</Async>
    {edit && <ResourceForm title={edit.id ? L('Edit Vehicle', '编辑车辆') : L('Add Vehicle', '新增车辆')} path="/vehicles" id={edit.id} fields={fields} initial={edit} onClose={() => setEdit(null)} onSaved={() => q.reload()} />}
  </Panel>;
}

function FormatsTab() {
  const { L, lang, can } = useApp();
  const q = useApi<any>('/packaging-types?pageSize=200');
  const [edit, setEdit] = useState<any>(null);
  const w = can('production:write');
  const fields: FieldDef[] = [
    { name: 'code', label: L('Code', '编码'), required: true }, { name: 'net_kg', label: L('Net kg per pack', '每件净重 (kg)'), type: 'number', required: true, step: '0.001' },
    { name: 'name', label: L('Name (EN)', '名称（英文）'), required: true }, { name: 'name_zh', label: L('Name (ZH)', '名称（中文）') },
    { name: 'shelf_life_days', label: L('Shelf life (days)', '保质期 (天)'), type: 'number' },
    { name: 'material_id', label: L('Packaging material used', '消耗包装物料'), type: 'select', optionsFrom: { path: '/materials?pageSize=500&status=active', label: (r) => r.code + ' · ' + (lang === 'zh' && r.name_zh ? r.name_zh : r.name) }, hint: L('One unit is taken from stock per pack', '每件从库存扣减一个单位') },
    { name: 'status', label: L('Status', '状态'), type: 'select', options: [{ value: 'active', label: L('Active', '启用') }, { value: 'inactive', label: L('Inactive', '停用') }] },
    { name: 'notes', label: L('Notes', '备注'), full: true }
  ];
  return <Panel title={L('Pack Formats', '包装规格')} right={w && <Btn size="sm" icon={<Plus size={14} />} onClick={() => setEdit({ status: 'active' })}>{L('Add Format', '新增规格')}</Btn>}>
    <Async q={q}>{(x) => <Table rows={x.rows} empty={L('No pack formats', '暂无包装规格')} columns={[
      { key: 'code', label: L('Code', '编码'), render: (r: any) => <b>{r.code}</b> }, { key: 'name', label: L('Name', '名称'), render: (r: any) => lang === 'zh' && r.name_zh ? r.name_zh : r.name },
      { key: 'net_kg', label: L('Net kg', '净重 kg'), num: true, render: (r: any) => num(r.net_kg, 2) }, { key: 'shelf_life_days', label: L('Shelf life (d)', '保质期 (天)'), num: true, render: (r: any) => r.shelf_life_days === null ? '—' : r.shelf_life_days },
      { key: 'material', label: L('Packaging material', '包装物料'), render: (r: any) => r.material_code ? r.material_code + ' · ' + r.material_name : '—' },
      { key: 'status', label: L('Status', '状态'), render: (r: any) => <Pill status={r.status} /> },
      { key: 'a', label: '', render: (r: any) => w && <button className="act" title={L('Edit', '编辑')} onClick={() => setEdit(r)}><Pencil size={15} /></button> }
    ]} />}</Async>
    {edit && <ResourceForm title={edit.id ? L('Edit Pack Format', '编辑包装规格') : L('Add Pack Format', '新增包装规格')} path="/packaging-types" id={edit.id} fields={fields} initial={edit} onClose={() => setEdit(null)} onSaved={() => q.reload()} />}
  </Panel>;
}

export default function Logistics() {
  const { L, can } = useApp();
  const [tab, setTab] = useState('lots'); const [tick, setTick] = useState(0);
  const ov = useApi<any>('/logistics/overview', { deps: [tick], refreshMs: 60000 });
  const bump = () => setTick((t) => t + 1);
  const tabs = [{ key: 'lots', label: L('Packing & Stock', '包装与库存') }, { key: 'rooms', label: L('Cold Rooms', '冷库') }]
    .concat(can('sales:read') ? [{ key: 'shipments', label: L('Shipments', '发运与配送') }, { key: 'vehicles', label: L('Vehicles', '车辆') }] : [])
    .concat([{ key: 'formats', label: L('Pack Formats', '包装规格') }]);
  return <>
    <div className="page-head"><h1 className="page-title">{L('Packing & Logistics', '包装与物流')}</h1></div>
    <Async q={ov}>{(o) => <div className="kpis">
      <Kpi icon={<Scale size={24} />} color="var(--s1)" label={L('Harvest to Pack', '待包装')} value={num(o.to_pack_kg)} unit="kg" />
      <Kpi icon={<Package size={24} />} color="var(--s2)" label={L('Packed Stock', '包装库存')} value={num(o.stock.kg)} unit="kg" sub={o.stock.lots + ' ' + L('lots', '个批号') + ' · ' + num(o.stock.packs) + ' ' + L('packs', '件')} />
      <Kpi icon={<CalendarX size={24} />} color="var(--serious)" label={L('Expiring', '临期')} value={o.stock.expiring} sub={L('≤ 2 days · ', '≤2天 · ') + o.stock.expired + L(' past date', ' 已过期')} />
      <Kpi icon={<Snowflake size={24} />} color={o.rooms_out_of_range ? 'var(--critical)' : 'var(--info)'} label={L('Cold Alarms', '冷库报警')} value={o.rooms_out_of_range} sub={L('rooms out of range, of ', '个冷库超限，共 ') + o.rooms.length} />
      <Kpi icon={<Truck size={24} />} color="var(--s4)" label={L('On the Road', '在途发运')} value={o.shipments.on_road} sub={o.shipments.planned + ' ' + L('planned', '已计划') + ' · ' + o.shipments.delivered_7d + ' ' + L('delivered in 7 d', '7天内送达')} />
      <Kpi icon={<AlertTriangle size={24} />} color={o.food_safety_30d.open_fails ? 'var(--critical)' : 'var(--good)'} label={L('Food Safety Fails', '食品安全不合格')} value={o.food_safety_30d.fails} sub={o.food_safety_30d.checks + ' ' + L('checks in 30 d', '次检查（30天）')} />
    </div>}</Async>
    <Tabs value={tab} onChange={setTab} tabs={tabs} />
    {tab === 'lots' && <LotsTab reload={tick} onChanged={bump} />}
    {tab === 'rooms' && <RoomsTab reload={tick} onChanged={bump} />}
    {tab === 'shipments' && <ShipmentsTab reload={tick} onChanged={bump} />}
    {tab === 'vehicles' && <VehiclesTab />}
    {tab === 'formats' && <FormatsTab />}
  </>;
}
