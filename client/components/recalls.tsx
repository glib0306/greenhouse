import React, { useState } from 'react';
import { Plus, Siren, PlayCircle, CheckCircle2, RefreshCw, Trash2, Users, PackageX, Percent } from 'lucide-react';
import { useApp } from '../lib/app';
import { api, useApi } from '../lib/api';
import { num, d, dt } from '../lib/format';
import { Panel, Kpi, Async, Pill, Btn, Table, Select, Modal, SearchBox, Toggle, Confirm } from './ui';

function classLabel(L: (e: string, z: string) => string, c: string) {
  return ({ I: L('Class I - serious health risk', 'I 级 - 严重健康风险'), II: L('Class II - possible health risk', 'II 级 - 可能的健康风险'), III: L('Class III - unlikely to harm', 'III 级 - 不太可能造成危害') } as any)[c] || c;
}

/** New recall or mock-recall drill: pick the batches, the trace finds every customer order line that carries them. */
function NewRecall({ onClose, onSaved }: { onClose: () => void; onSaved: (id: number) => void }) {
  const { L, lang, toast } = useApp();
  const [search, setSearch] = useState(''); const [sel, setSel] = useState<any[]>([]);
  const [title, setTitle] = useState(''); const [reason, setReason] = useState(''); const [cls, setCls] = useState('II'); const [drill, setDrill] = useState(false);
  const [busy, setBusy] = useState(false); const [err, setErr] = useState('');
  const bq = useApi<any>('/batches?pageSize=30&search=' + encodeURIComponent(search));
  const has = (b: any) => sel.some((x) => x.id === b.id);
  const save = async () => {
    setBusy(true); setErr('');
    try { const r = await api<any>('/recalls', { method: 'POST', body: { title, reason, recall_class: cls, is_drill: drill, batch_ids: sel.map((b) => b.id) } }); toast(r.recall_no + L(' created: ', ' 已创建：') + r.contacts + L(' customer lines traced', ' 条客户订单行已追溯'), 'success'); onSaved(r.id); onClose(); }
    catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <Modal wide title={L('New Recall', '新建召回')} onClose={onClose} footer={<><Btn onClick={onClose}>{L('Cancel', '取消')}</Btn><Btn kind="primary" busy={busy} disabled={!sel.length || !title.trim() || !reason.trim()} onClick={save}>{L('Create draft and trace', '创建草稿并追溯')}</Btn></>}>
      <div className="form-grid">
        <div className="field full"><label>{L('Title', '标题')}</label><input className="input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder={L('e.g. Lettuce batch with pesticide residue above limit', '如：农残超标的生菜批次')} /></div>
        <div className="field full"><label>{L('Reason', '原因')}</label><textarea className="input" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} /></div>
        <div className="field"><label>{L('Class', '级别')}</label><Select value={cls} onChange={setCls} options={['I', 'II', 'III'].map((c) => ({ value: c, label: classLabel(L, c) }))} /></div>
        <div className="field"><label>{L('Mock recall (drill)', '模拟召回（演练）')}</label><div className="row"><Toggle on={drill} onChange={setDrill} label={L('Mock recall', '模拟召回')} /><span className="dim" style={{ fontSize: 12.5 }}>{L('A drill tests how fast product can be traced; it is labelled as a drill everywhere.', '演练用于检验追溯速度，所有记录均标注为演练。')}</span></div></div>
      </div>
      <h4 style={{ margin: '14px 0 6px' }}>{L('Batches', '批次')} {sel.length > 0 && <span className="dim">· {sel.map((b) => b.batch_no).join(', ')}</span>}</h4>
      <SearchBox value={search} onChange={setSearch} placeholder={L('Batch, crop, variety or seed lot…', '批次、作物、品种或种子批号…')} />
      <div className="table-wrap mt" style={{ maxHeight: 260, overflow: 'auto' }}><Async q={bq}>{(b) => <Table rows={b.rows} onRowClick={(r: any) => setSel(has(r) ? sel.filter((x) => x.id !== r.id) : sel.concat([r]))} selectedId={undefined} columns={[
        { key: 'pick', label: '', render: (r: any) => <input type="checkbox" readOnly checked={has(r)} aria-label={r.batch_no} /> },
        { key: 'batch_no', label: L('Batch', '批次'), render: (r: any) => <b>{r.batch_no}</b> }, { key: 'crop', label: L('Crop', '作物'), render: (r: any) => (lang === 'zh' && r.crop_name_zh ? r.crop_name_zh : r.crop_name) + (r.variety_name ? ' · ' + r.variety_name : '') },
        { key: 'greenhouse_code', label: L('Greenhouse', '温室') }, { key: 'seed_lot', label: L('Seed lot', '种子批号'), render: (r: any) => r.seed_lot || '—' },
        { key: 'harvest_date', label: L('Harvest', '采收'), render: (r: any) => d(r.harvest_date) }, { key: 'status', label: L('Status', '状态'), render: (r: any) => <Pill status={r.status} /> }
      ]} />}</Async></div>
      {err && <p className="err-text">{err}</p>}
    </Modal>
  );
}

function ContactRow({ c, open, onSaved }: { c: any; open: boolean; onSaved: () => void }) {
  const { L, toast } = useApp();
  const [qty, setQty] = useState(String(Number(c.qty_recovered))); const [busy, setBusy] = useState(false);
  const save = async (body: any) => { setBusy(true); try { await api('/recalls/' + c.recall_id + '/contacts/' + c.id, { method: 'PUT', body }); onSaved(); } catch (e) { toast((e as Error).message, 'error'); } finally { setBusy(false); } };
  return <div className="row" style={{ gap: 6 }}>
    {open ? <>
      <Select value={c.status} onChange={(v) => save({ status: v })} options={[{ value: 'pending', label: L('Pending', '待通知') }, { value: 'notified', label: L('Notified', '已通知') }, { value: 'recovered', label: L('Recovered', '已召回') }, { value: 'closed', label: L('Closed', '已关闭') }]} />
      <input className="input" type="number" min="0" step="any" style={{ width: 90, textAlign: 'right' }} value={qty} onChange={(e) => setQty(e.target.value)} aria-label={L('Recovered quantity', '召回数量')} />
      <Btn size="sm" busy={busy} disabled={Number(qty) === Number(c.qty_recovered)} onClick={() => save({ qty_recovered: Number(qty) })}>{L('Save', '保存')}</Btn>
    </> : <><Pill status={c.status} /><span className="dim">{num(c.qty_recovered, 2)} {c.unit}</span></>}
  </div>;
}

function RecallDetail({ id, canWrite, onClose, onChanged }: { id: number; canWrite: boolean; onClose: () => void; onChanged: () => void }) {
  const { L, lang, toast } = useApp();
  const [tick, setTick] = useState(0);
  const q = useApi<any>('/recalls/' + id, { deps: [tick] });
  const [rc, setRc] = useState(''); const [ca, setCa] = useState(''); const [busy, setBusy] = useState(''); const [del, setDel] = useState(false);
  const refresh = () => { setTick((x) => x + 1); onChanged(); };
  const act = async (name: string, path: string, body?: any, msg?: string) => {
    setBusy(name);
    try { const r = await api<any>(path, { method: 'POST', body: body || {} }); toast(msg || L('Done', '完成') + (r && r.added !== undefined ? ': ' + r.added : ''), 'success'); refresh(); }
    catch (e) { toast((e as Error).message, 'error'); } finally { setBusy(''); }
  };
  return (
    <Modal wide title={q.data ? q.data.recall_no + ' · ' + q.data.title : L('Recall', '召回')} onClose={onClose}>
      <Async q={q}>{(r) => { const open = r.status === 'open'; return <>
        <div className="row wrap" style={{ gap: 8, marginBottom: 10 }}>
          <Pill status={r.status} />{r.is_drill ? <Pill status="info" label={L('Mock recall (drill)', '模拟召回（演练）')} /> : null}<span className="tag">{classLabel(L, r.recall_class)}</span>
          <span className="dim" style={{ fontSize: 12.5 }}>{L('Created ', '创建 ') + dt(r.created_at)}{r.opened_at ? ' · ' + L('opened ', '启动 ') + dt(r.opened_at) : ''}{r.closed_at ? ' · ' + L('closed ', '关闭 ') + dt(r.closed_at) : ''}</span>
        </div>
        <p style={{ marginTop: 0 }}>{r.reason}</p>
        <div className="kpis">
          <Kpi icon={<Users size={22} />} color="var(--s2)" label={L('Customers', '客户')} value={r.stats.customers} sub={<span className="muted">{r.stats.lines} {L('order lines', '订单行')}</span>} />
          <Kpi icon={<Siren size={22} />} color={r.stats.pending ? 'var(--warning)' : 'var(--good)'} label={L('Not yet notified', '尚未通知')} value={r.stats.pending} />
          <Kpi icon={<PackageX size={22} />} color="var(--s3)" label={L('Recovered / traced qty', '已召回 / 追溯数量')} value={num(r.stats.qty_recovered, 1) + ' / ' + num(r.stats.qty_shipped, 1)} />
          <Kpi icon={<Percent size={22} />} color="var(--s5)" label={L('Effectiveness', '召回率')} value={r.stats.effectiveness_pct === null ? '—' : num(r.stats.effectiveness_pct, 1)} unit={r.stats.effectiveness_pct === null ? undefined : '%'} />
        </div>
        <h4 style={{ margin: '6px 0' }}>{L('Batches', '批次')}</h4>
        <Table rows={r.batches} columns={[{ key: 'batch_no', label: L('Batch', '批次'), render: (b: any) => <b>{b.batch_no}</b> }, { key: 'crop', label: L('Crop', '作物'), render: (b: any) => lang === 'zh' && b.crop_zh ? b.crop_zh : b.crop },
          { key: 'greenhouse', label: L('Greenhouse', '温室') }, { key: 'seed', label: L('Seed lot / supplier', '种子批号 / 供应商'), render: (b: any) => [b.seed_lot, b.seed_supplier].filter(Boolean).join(' · ') || '—' },
          { key: 'harvested_kg', label: L('Harvested kg', '采收 kg'), num: true, render: (b: any) => num(b.harvested_kg, 1) }, { key: 'status', label: L('Status', '状态'), render: (b: any) => <Pill status={b.status} /> }]} />
        <h4 style={{ margin: '14px 0 6px' }}>{L('Customers to contact', '需联系的客户')}</h4>
        <div className="table-wrap"><Table rows={r.contacts} empty={L('No customer order carries these batches. Nothing has left the site.', '没有客户订单包含这些批次，产品尚未出厂。')} columns={[
          { key: 'customer_name', label: L('Customer', '客户'), render: (c: any) => <span><b>{c.customer_name}</b><br /><span className="dim" style={{ fontSize: 12 }}>{[c.customer_contact, c.customer_phone].filter(Boolean).join(' · ')}</span></span> },
          { key: 'so_no', label: L('Order', '订单'), render: (c: any) => <span>{c.so_no} <Pill status={c.so_status} /></span> }, { key: 'batch_no', label: L('Batch', '批次') },
          { key: 'qty', label: L('Qty on order', '订单数量'), num: true, render: (c: any) => num(c.qty_shipped, 2) + ' ' + (c.unit || '') },
          { key: 'notified_at', label: L('Notified', '通知时间'), render: (c: any) => c.notified_at ? dt(c.notified_at) : '—' },
          { key: 'st', label: L('Status / recovered', '状态 / 召回数量'), render: (c: any) => <ContactRow c={c} open={open && canWrite} onSaved={refresh} /> }
        ]} /></div>
        {(r.treatments.length > 0 || r.materials.length > 0) && <>
          <h4 style={{ margin: '14px 0 6px' }}>{L('Inputs on these batches (backward trace)', '批次投入品（向上追溯）')}</h4>
          {r.treatments.length > 0 && <Table rows={r.treatments} rowKey={(x: any, i) => 't' + i} columns={[{ key: 'applied_at', label: L('Applied', '施用时间'), render: (x: any) => dt(x.applied_at) }, { key: 'batch_no', label: L('Batch', '批次') },
            { key: 'product_name', label: L('Treatment', '药剂'), render: (x: any) => [x.product_name, x.active_ingredient].filter(Boolean).join(' · ') }, { key: 'dose', label: L('Dose', '剂量'), render: (x: any) => x.dose ? x.dose + ' ' + (x.dose_unit || '') : '—' }, { key: 'phi_days', label: 'PHI', render: (x: any) => x.phi_days ? x.phi_days + ' d' : '—' }]} />}
          {r.materials.length > 0 && <div className="mt"><Table rows={r.materials} rowKey={(x: any, i) => 'm' + i} columns={[{ key: 'created_at', label: L('Date', '日期'), render: (x: any) => dt(x.created_at) }, { key: 'batch_no', label: L('Batch', '批次') },
            { key: 'name', label: L('Material', '物料'), render: (x: any) => x.code + ' · ' + x.name }, { key: 'lot_no', label: L('Lot', '批号'), render: (x: any) => x.lot_no || '—' }, { key: 'quantity', label: L('Qty', '数量'), num: true, render: (x: any) => num(x.quantity, 2) + ' ' + x.unit }]} /></div>}
        </>}
        {r.status !== 'draft' && <><h4 style={{ margin: '14px 0 6px' }}>{L('Root cause and corrective action', '根本原因与纠正措施')}</h4>
          {r.status === 'closed' ? <dl className="kv"><dt>{L('Root cause', '根本原因')}</dt><dd>{r.root_cause}</dd><dt>{L('Corrective action', '纠正措施')}</dt><dd>{r.corrective_action}</dd></dl>
            : canWrite && <div className="form-grid"><div className="field"><label>{L('Root cause', '根本原因')}</label><textarea className="input" rows={2} value={rc || r.root_cause || ''} onChange={(e) => setRc(e.target.value)} /></div>
              <div className="field"><label>{L('Corrective action', '纠正措施')}</label><textarea className="input" rows={2} value={ca || r.corrective_action || ''} onChange={(e) => setCa(e.target.value)} /></div></div>}</>}
        {canWrite && r.status !== 'closed' && <div className="row mt" style={{ justifyContent: 'flex-end', gap: 8 }}>
          {r.status === 'draft' && <Btn kind="danger" icon={<Trash2 size={15} />} onClick={() => setDel(true)}>{L('Delete draft', '删除草稿')}</Btn>}
          <Btn icon={<RefreshCw size={15} />} busy={busy === 'refresh'} onClick={() => act('refresh', '/recalls/' + id + '/refresh', {}, L('Trace refreshed', '已重新追溯'))}>{L('Re-run trace', '重新追溯')}</Btn>
          {r.status === 'draft' && <Btn kind="primary" icon={<PlayCircle size={15} />} busy={busy === 'open'} onClick={() => act('open', '/recalls/' + id + '/open', {}, L('Recall opened: notify every customer', '召回已启动：请通知每位客户'))}>{r.is_drill ? L('Start drill', '开始演练') : L('Open recall', '启动召回')}</Btn>}
          {open && <Btn kind="accent" icon={<CheckCircle2 size={15} />} busy={busy === 'close'} disabled={!!r.stats.pending}
            title={r.stats.pending ? L('Every customer line must be notified first', '须先通知所有客户订单行') : undefined}
            onClick={() => act('close', '/recalls/' + id + '/close', { root_cause: rc || r.root_cause, corrective_action: ca || r.corrective_action }, L('Recall closed', '召回已关闭'))}>{L('Close recall', '关闭召回')}</Btn>}
        </div>}
        {del && <Confirm danger title={L('Delete draft recall', '删除召回草稿')} message={r.recall_no} confirmLabel={L('Delete', '删除')} onConfirm={async () => { await api('/recalls/' + id, { method: 'DELETE' }); onChanged(); onClose(); }} onClose={() => setDel(false)} />}
      </>; }}</Async>
    </Modal>
  );
}

/** Recall management (SRS 3.17). */
export function RecallsTab({ canWrite }: { canWrite: boolean }) {
  const { L } = useApp();
  const [st, setSt] = useState('all'); const [tick, setTick] = useState(0); const [nw, setNw] = useState(false); const [open, setOpen] = useState<number | null>(null);
  const q = useApi<any>('/recalls?status=' + st, { deps: [tick] });
  const changed = () => setTick((x) => x + 1);
  return (
    <Panel title={L('Recalls & Mock Recalls', '召回与模拟召回')} right={<>
      <Select value={st} onChange={setSt} options={[{ value: 'all', label: L('All', '全部') }, { value: 'draft', label: L('Draft', '草稿') }, { value: 'open', label: L('Open', '进行中') }, { value: 'closed', label: L('Closed', '已关闭') }]} />
      {canWrite && <Btn size="sm" kind="primary" icon={<Plus size={14} />} onClick={() => setNw(true)}>{L('New recall', '新建召回')}</Btn>}
    </>}>
      <p className="dim" style={{ marginTop: 0, fontSize: 12.5 }}>{L('Pick the affected batches; the system traces every customer order line that carries them, and the seed lots, treatments and materials that went into them. Run a mock recall regularly to check how fast this works.', '选择受影响的批次，系统会追溯所有包含这些批次的客户订单行，以及投入的种子批号、药剂和物料。建议定期进行模拟召回以检验追溯速度。')}</p>
      <Async q={q}>{(x) => <div className="table-wrap"><Table rows={x.rows} onRowClick={(r: any) => setOpen(r.id)} empty={L('No recalls', '暂无召回')} columns={[
        { key: 'recall_no', label: L('No.', '编号'), render: (r: any) => <b>{r.recall_no}</b> }, { key: 'title', label: L('Title', '标题'), render: (r: any) => <span>{r.title}{r.is_drill ? <> <span className="tag">{L('drill', '演练')}</span></> : null}</span> },
        { key: 'recall_class', label: L('Class', '级别') }, { key: 'batches', label: L('Batches', '批次'), num: true }, { key: 'customers', label: L('Customers', '客户'), num: true },
        { key: 'pending', label: L('Not notified', '未通知'), num: true, render: (r: any) => Number(r.pending) ? <span className="down">{r.pending}</span> : '0' },
        { key: 'eff', label: L('Effectiveness', '召回率'), num: true, render: (r: any) => r.effectiveness_pct === null ? '—' : num(r.effectiveness_pct, 1) + '%' },
        { key: 'created_at', label: L('Created', '创建'), render: (r: any) => d(r.created_at) }, { key: 'status', label: L('Status', '状态'), render: (r: any) => <Pill status={r.status} /> }
      ]} /></div>}</Async>
      {nw && <NewRecall onClose={() => setNw(false)} onSaved={(id) => { changed(); setOpen(id); }} />}
      {open && <RecallDetail id={open} canWrite={canWrite} onClose={() => setOpen(null)} onChanged={changed} />}
    </Panel>
  );
}
