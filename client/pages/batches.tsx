import React, { useState } from 'react';
import Link from 'next/link';
import { Plus, Layers, PlayCircle, CheckCircle2, PauseCircle, Link2, QrCode, Search, Download, Sprout, ArrowRight, Truck, FlaskConical, Droplets, Package, Wrench, ClipboardCheck, Thermometer } from 'lucide-react';
import { useApp } from '../lib/app';
import { api, useApi, authUrl } from '../lib/api';
import { num, d, dt, today, addDays } from '../lib/format';
import { Panel, Kpi, Async, Pill, Btn, Table, SearchBox, Select, Pager, Modal, Tabs, Src, Empty } from '../components/ui';
import { ResourceForm, FieldDef } from '../components/ResourceForm';
import { METRIC } from '../components/common';
import { ClimateDetail, ClimateBadge } from '../components/chain';
import { BatchBeds, ActivitiesPanel } from '../components/cultivation';

const STAGE_ICON: Record<string, any> = { seeds: Sprout, inspection: ClipboardCheck, quality: ClipboardCheck, irrigation: Droplets, fertilization: FlaskConical, harvest: Package, packing: Package, cold_storage: Package, dispatch: Truck, delivery: Truck };
const STAGES = ['seeds', 'inspection', 'cleaning', 'soaking', 'germination', 'media_prep', 'tray_filling', 'sowing', 'planting', 'nursery', 'growing', 'irrigation', 'fertilization', 'quality', 'hardening', 'harvest', 'dispatch', 'transplanting'];

function TraceView({ id, onClose, onChanged }: { id: number; onClose: () => void; onChanged: () => void }) {
  const { L, lang, can, toast } = useApp();
  const q = useApi<any>('/batches/' + id + '/trace');
  const [tab, setTab] = useState('timeline');
  const [form, setForm] = useState<string | null>(null);
  const w = can('production:write');
  return (
    <Modal wide title={<span className="row"><Link2 size={18} />{L('Batch Traceability', '批次追溯')}{q.data && ' — ' + q.data.batch.batch_no}</span>} onClose={onClose}>
      <Async q={q}>{(t) => {
        const b = t.batch;
        return <>
          <div className="grid" style={{ gridTemplateColumns: 'minmax(0,1fr) 170px', gap: 16 }}>
            <dl className="kv" style={{ gridTemplateColumns: 'auto 1fr auto 1fr' }}>
              <dt>{L('Crop / Variety', '作物 / 品种')}</dt><dd>{(lang === 'zh' && b.crop_name_zh ? b.crop_name_zh : b.crop_name) + (b.variety_name ? ' / ' + b.variety_name : '')}</dd>
              <dt>{L('Status', '状态')}</dt><dd><Pill status={b.status} /></dd>
              <dt>{L('Greenhouse / Zone', '温室 / 区域')}</dt><dd>{b.greenhouse_code + (b.zone_code ? ' / ' + b.zone_code : '')}</dd>
              <dt>{L('Production order', '生产订单')}</dt><dd>{b.order_no || '—'}</dd>
              <dt>{L('Seed lot', '种子批号')}</dt><dd>{b.seed_lot || <span className="down">{L('missing', '缺失')}</span>}</dd>
              <dt>{L('Supplier', '供应商')}</dt><dd>{b.supplier_name || <span className="down">{L('missing', '缺失')}</span>}</dd>
              <dt>{L('Started', '开始')}</dt><dd>{d(b.start_date)}</dd>
              <dt>{L('Quantity', '数量')}</dt><dd>{num(b.quantity)} {b.unit}</dd>
              <dt>{L('Harvest', '采收')}</dt><dd>{d(t.forward.harvest_date)}{t.forward.yield_kg ? ' · ' + num(t.forward.yield_kg, 1) + ' kg' : ''}</dd>
              <dt>{L('Dispatch', '发运')}</dt><dd>{t.forward.dispatch_destination ? t.forward.dispatch_destination + ' · ' + dt(t.forward.dispatched_at) : '—'}</dd>
              <dt>{L('Climate (CPS)', '环境（CPS）')}</dt><dd><ClimateBadge c={t.climate} /></dd>
              <dt>{L('Sold on', '销售订单')}</dt><dd>{t.sales.length ? t.sales.map((s: any) => s.so_no + ' · ' + s.customer_name).join('; ') : '—'}</dd>
            </dl>
            <div style={{ textAlign: 'center' }}>
              <img src={authUrl('/batches/' + id + '/qr')} alt={'QR ' + b.batch_no} style={{ width: 150, height: 150, background: '#fff', borderRadius: 8, padding: 4 }} />
              <a className="link-btn" href={authUrl('/batches/' + id + '/qr?download=1')}><Download size={14} />{L('Download label', '下载标签')}</a>
            </div>
          </div>
          {w && <div className="row wrap mt">
            <Btn size="sm" icon={<Plus size={14} />} onClick={() => setForm('event')}>{L('Record Event', '记录事件')}</Btn>
            {b.status !== 'completed' && b.status !== 'on_hold' && <Btn size="sm" icon={<PauseCircle size={14} />} onClick={() => api('/batches/' + id + '/status', { method: 'POST', body: { status: 'on_hold' } }).then(() => { q.reload(); onChanged(); }).catch((e) => toast(e.message, 'error'))}>{L('Put on Hold', '暂停')}</Btn>}
            {b.status === 'on_hold' && <Btn size="sm" icon={<PlayCircle size={14} />} onClick={() => api('/batches/' + id + '/status', { method: 'POST', body: { status: 'in_progress' } }).then(() => { q.reload(); onChanged(); }).catch((e) => toast(e.message, 'error'))}>{L('Resume', '恢复')}</Btn>}
            {b.status !== 'completed' && <Btn size="sm" kind="primary" icon={<CheckCircle2 size={14} />} onClick={() => setForm('complete')}>{L('Harvest / Complete', '采收 / 完成')}</Btn>}
            {b.status === 'completed' && !b.dispatch_destination && <Btn size="sm" icon={<Truck size={14} />} onClick={() => setForm('dispatch')}>{L('Dispatch', '发运')}</Btn>}
          </div>}
          <div className="mt"><Tabs value={tab} onChange={setTab} tabs={[{ key: 'timeline', label: L('Timeline', '时间线') + ' (' + t.events.length + ')' }, { key: 'beds', label: L('Beds', '种植畦') + ' (' + (t.plantings || []).length + ')' }, { key: 'work', label: L('Crop work', '农事') + ' (' + (t.activities || []).length + ')' }, { key: 'materials', label: L('Materials', '物料') + ' (' + t.materials.length + ')' }, { key: 'tasks', label: L('Operations', '作业') + ' (' + t.tasks.length + ')' }, { key: 'quality', label: L('Quality', '质量') + ' (' + t.inspections.length + ')' }, { key: 'climate', label: L('Climate compliance', '环境达标') }, { key: 'env', label: L('Environment', '环境') }, { key: 'irrigation', label: L('Irrigation', '灌溉') + ' (' + t.irrigation.length + ')' }, { key: 'equipment', label: L('Equipment', '设备') + ' (' + t.equipment.length + ')' }]} /></div>
          {tab === 'timeline' && (t.events.length ? <div>{t.events.map((e: any) => { const I = STAGE_ICON[e.stage] || ArrowRight; return <div className="list-row" key={e.id}><I size={16} color="var(--primary-2)" /><span className="tag" style={{ width: 96, textAlign: 'center' }}>{e.stage}</span><span style={{ flex: 1 }}>{e.description}{e.employee_name && <span className="dim"> · {e.employee_name}</span>}{e.device_code && <span className="dim"> · {e.device_code}</span>}</span><span className="dim" style={{ fontSize: 12.5 }}>{dt(e.occurred_at)}</span></div>; })}</div> : <Empty />)}
          {tab === 'materials' && <Table rows={t.materials} columns={[{ key: 'created_at', label: L('Date', '日期'), render: (r: any) => dt(r.created_at) }, { key: 'code', label: L('Code', '编码') }, { key: 'name', label: L('Material', '物料') }, { key: 'txn_type', label: L('Type', '类型') }, { key: 'quantity', label: L('Qty', '数量'), num: true, render: (r: any) => num(Math.abs(r.quantity), 2) + ' ' + r.unit }, { key: 'lot_no', label: L('Lot', '批号') }]} />}
          {tab === 'tasks' && <Table rows={t.tasks} rowKey={(r: any) => r.task_no} columns={[{ key: 'task_no', label: L('Work order', '作业单') }, { key: 'title', label: L('Task', '作业') }, { key: 'employee_name', label: L('Operator', '操作员') }, { key: 'actual_start', label: L('Start', '开始'), render: (r: any) => dt(r.actual_start) }, { key: 'labor_hours', label: L('Hours', '工时'), num: true }, { key: 'status', label: L('Status', '状态'), render: (r: any) => <Pill status={r.status} /> }]} />}
          {tab === 'quality' && <Table rows={t.inspections} columns={[{ key: 'inspection_no', label: L('Inspection', '检验单') }, { key: 'inspection_type', label: L('Type', '类型') }, { key: 'inspected_at', label: L('Date', '日期'), render: (r: any) => dt(r.inspected_at) }, { key: 'inspector_name', label: L('Inspector', '检验员') }, { key: 'result', label: L('Result', '结果'), render: (r: any) => <Pill status={r.result} /> }]} />}
          {tab === 'beds' && <BatchBeds batch={b} onChanged={() => { q.reload(); onChanged(); }} />}
          {tab === 'work' && <ActivitiesPanel batchId={b.id} />}
          {tab === 'climate' && <ClimateDetail c={t.climate} />}
          {tab === 'env' && <Table rows={t.environment} rowKey={(r: any) => r.metric} columns={[{ key: 'metric', label: L('Parameter', '参数'), render: (r: any) => { const m = METRIC[r.metric]; return m ? (lang === 'zh' ? m.zh : m.en) : r.metric; } }, { key: 'avg', conv: true, label: L('Average', '平均'), num: true, render: (r: any) => num(r.avg, 1) + ' ' + r.unit }, { key: 'min', conv: true, label: L('Min', '最低'), num: true, render: (r: any) => num(r.min, 1) + ' ' + r.unit }, { key: 'max', conv: true, label: L('Max', '最高'), num: true, render: (r: any) => num(r.max, 1) + ' ' + r.unit }, { key: 'samples', label: L('Samples', '样本数'), num: true }, { key: 'src', label: L('Source', '来源'), render: (r: any) => String(r.sources || '').split(',').map((s: string) => <Src key={s} source={s} />) }]} empty={L('No environment records in the batch period', '批次周期内无环境记录')} />}
          {tab === 'irrigation' && <Table rows={t.irrigation} rowKey={(r: any, i) => i} columns={[{ key: 'run_date', label: L('Date', '日期'), render: (r: any) => d(r.run_date) }, { key: 'trigger_type', label: L('Trigger', '触发') }, { key: 'water_l', label: L('Water (L)', '水量 (L)'), num: true, render: (r: any) => num(r.water_l) }, { key: 'nutrient_a_l', label: 'A (L)', num: true, render: (r: any) => num(r.nutrient_a_l, 1) }, { key: 'nutrient_b_l', label: 'B (L)', num: true, render: (r: any) => num(r.nutrient_b_l, 1) }, { key: 'status', label: L('Status', '状态'), render: (r: any) => <Pill status={r.status} /> }, { key: 'source', label: '', render: (r: any) => <Src source={r.source} /> }]} />}
          {tab === 'equipment' && <Table rows={t.equipment} rowKey={(r: any) => r.code} columns={[{ key: 'code', label: L('Code', '编码') }, { key: 'name', label: L('Device', '设备') }, { key: 'subtype', label: L('Type', '类型') }, { key: 'protocol', label: L('Protocol', '协议'), render: (r: any) => r.protocol === 'simulated' ? <span className="src sim">SIM</span> : r.protocol }]} />}
          {form === 'event' && <ResourceForm title={L('Record Batch Event', '记录批次事件')} path={'/batches/' + id + '/events'} method="POST" fields={[
            { name: 'stage', label: L('Stage', '阶段'), type: 'select', required: true, options: STAGES.map((s) => ({ value: s, label: s })) },
            { name: 'occurred_at', label: L('Occurred at', '发生时间'), type: 'datetime' },
            { name: 'employee_id', label: L('Employee', '员工'), type: 'select', optionsFrom: { path: '/employees?pageSize=200', label: (r) => r.code + ' · ' + r.name } },
            { name: 'description', label: L('Description', '描述'), type: 'textarea', required: true }
          ]} onClose={() => setForm(null)} onSaved={() => q.reload()} />}
          {form === 'complete' && <ResourceForm title={L('Harvest / Complete Batch', '采收 / 完成批次')} path={'/batches/' + id + '/status'} method="POST" initial={{ harvest_date: today() }} transform={(x) => Object.assign(x, { status: 'completed', override_quality: x.override_quality ? 1 : undefined })} fields={[
            { name: 'harvest_date', label: L('Harvest date', '采收日期'), type: 'date' }, { name: 'yield_kg', label: L('Yield (kg)', '产量 (kg)'), type: 'number' },
            { name: 'quality_grade', label: L('Quality grade', '质量等级'), type: 'select', options: ['A', 'B', 'C', 'Rejected'].map((x) => ({ value: x, label: x })) },
            { name: 'phi_override_reason', label: L('Pre-harvest interval override reason', '安全间隔期覆盖理由'), full: true, hint: L('Only while the pre-harvest interval of a pest treatment is still running (Pest & Disease page); audited. Partial harvests: Harvest page.', '仅当病虫害防治的安全间隔期尚未结束时填写（病虫害管理页面）；记入审计。分次采收：采收管理页面。') },
            { name: 'override_quality', label: L('Approve despite failed inspections', '尽管检验不合格仍批准'), type: 'bool', hint: L('Also needed when the CPS climate compliance is below the at-risk threshold and no final inspection has passed. Requires a documented reason; open NCRs still block completion.', '当 CPS 环境达标率低于风险阈值且无合格终检时也需要勾选。需书面理由；未关闭的不合格报告仍会阻止完成。') }
          ]} onClose={() => setForm(null)} onSaved={() => { q.reload(); onChanged(); }} />}
          {form === 'dispatch' && <ResourceForm title={L('Dispatch Batch', '批次发运')} path={'/batches/' + id + '/status'} method="POST" transform={(x) => Object.assign(x, { status: 'completed' })} fields={[{ name: 'dispatch_destination', label: L('Destination / customer', '目的地 / 客户'), required: true, full: true }]} onClose={() => setForm(null)} onSaved={() => { q.reload(); onChanged(); }} />}
        </>;
      }}</Async>
    </Modal>
  );
}

export default function Batches() {
  const { L, lang, can } = useApp();
  const [status, setStatus] = useState('all'); const [search, setSearch] = useState(''); const [page, setPage] = useState(1);
  const [from, setFrom] = useState(addDays(today(), -180)); const [to, setTo] = useState(today());
  const [open, setOpen] = useState<number | null>(null); const [create, setCreate] = useState(false);
  const [traceQ, setTraceQ] = useState(''); const trace = useApi<any>(traceQ ? '/trace/search?q=' + encodeURIComponent(traceQ) : null);
  const q = useApi<any>('/batches?page=' + page + '&pageSize=10&status=' + status + '&from=' + from + '&to=' + to + '&search=' + encodeURIComponent(search));
  const fields: FieldDef[] = [
    { name: 'production_order_id', label: L('Production order', '生产订单'), type: 'select', optionsFrom: { path: '/production-orders?pageSize=200&status=in_progress', label: (r) => r.order_no + ' · ' + r.crop_name + ' · ' + r.greenhouse_code } },
    { name: 'crop_id', label: L('Crop', '作物'), type: 'select', required: true, optionsFrom: { path: '/crops?pageSize=200', label: (r) => r.code + ' · ' + r.name_en } },
    { name: 'variety_id', label: L('Variety', '品种'), type: 'select', optionsFrom: { path: '/varieties?pageSize=500', label: (r) => r.crop_name + ' · ' + r.name } },
    { name: 'greenhouse_id', label: L('Greenhouse', '温室'), type: 'select', required: true, optionsFrom: { path: '/greenhouses?pageSize=100', label: (r) => r.code } },
    { name: 'zone_id', label: L('Zone', '区域'), type: 'select', optionsFrom: { path: '/zones?pageSize=200&zone_type=production', label: (r) => r.greenhouse_code + ' / ' + r.code } },
    { name: 'seed_material_id', label: L('Seed / planting material', '种子 / 种苗'), type: 'select', optionsFrom: { path: '/materials?pageSize=300&planting=1&status=active', label: (r) => r.code + ' · ' + r.name + (r.variety_name ? ' (' + r.variety_name + ')' : '') } },
    { name: 'seed_lot', label: L('Seed lot no.', '种子批号'), hint: L('Required for full traceability', '完整追溯所必需') },
    { name: 'supplier_id', label: L('Seed supplier', '种子供应商'), type: 'select', optionsFrom: { path: '/suppliers?pageSize=200', label: (r) => r.code + ' · ' + r.name } },
    { name: 'start_date', label: L('Start date', '开始日期'), type: 'date', required: true }, { name: 'quantity', label: L('Quantity', '数量'), type: 'number', required: true },
    { name: 'unit', label: L('Unit', '单位'), type: 'select', options: ['trays', 'plants', 'kg', 'units'].map((x) => ({ value: x, label: x })) }, { name: 'area_m2', label: L('Area (m²)', '面积 (m²)'), type: 'number' }
  ];
  return (
    <>
      <div className="page-head"><h1 className="page-title">{L('Batches & Traceability', '批次与追溯')}</h1><div className="spacer" />
        <Link href="/harvest">{L('Harvest management', '采收管理')}</Link>
        {can('production:write') && <Btn kind="accent" icon={<Plus size={16} />} onClick={() => setCreate(true)}>{L('New Batch', '新建批次')}</Btn>}
      </div>
      <Async q={q}>{(data) => <>
        <div className="kpis">
          <Kpi icon={<Layers size={24} />} color="var(--s2)" label={L('Total Batches', '批次总数')} value={data.stats.total} />
          <Kpi icon={<PlayCircle size={24} />} color="var(--good)" label={L('In Progress', '进行中')} value={data.stats.in_progress || 0} />
          <Kpi icon={<CheckCircle2 size={24} />} color="var(--info)" label={L('Completed', '已完成')} value={data.stats.completed || 0} />
          <Kpi icon={<PauseCircle size={24} />} color="var(--serious)" label={L('On Hold', '暂停')} value={data.stats.on_hold || 0} />
          <Kpi icon={<Link2 size={24} />} color="var(--s5)" label={L('Traceability', '可追溯率')} value={num(data.stats.traceability, 1)} unit="%" title={L('Share of batches with seed lot, supplier and production order recorded', '记录了种子批号、供应商和生产订单的批次占比')} />
        </div>
        <div className="grid" style={{ gridTemplateColumns: 'minmax(0,2fr) minmax(0,1fr)', alignItems: 'start' }}>
          <Panel title={L('Batch List', '批次列表')} right={<>
            <input className="input" type="date" value={from} onChange={(e) => { setFrom(e.target.value); setPage(1); }} aria-label={L('From', '从')} /><span className="dim">→</span><input className="input" type="date" value={to} onChange={(e) => { setTo(e.target.value); setPage(1); }} aria-label={L('To', '至')} />
            <Select value={status} onChange={(v) => { setStatus(v); setPage(1); }} options={[{ value: 'all', label: L('All Status', '全部状态') }, { value: 'in_progress', label: L('In Progress', '进行中') }, { value: 'completed', label: L('Completed', '已完成') }, { value: 'on_hold', label: L('On Hold', '暂停') }]} />
            <SearchBox value={search} onChange={(v) => { setSearch(v); setPage(1); }} placeholder={L('Batch, crop, lot…', '批次、作物、批号…')} /></>}>
            <Table rows={data.rows} onRowClick={(r: any) => setOpen(r.id)} columns={[
              { key: 'batch_no', label: L('Batch No.', '批次号'), render: (r: any) => <b style={{ color: 'var(--primary-2)' }}>{r.batch_no}</b> },
              { key: 'crop', label: L('Crop / Variety', '作物 / 品种'), render: (r: any) => (lang === 'zh' && r.crop_name_zh ? r.crop_name_zh : r.crop_name) + (r.variety_name ? ' / ' + r.variety_name : '') },
              { key: 'seed_lot', label: L('Seed Lot', '种子批号') }, { key: 'gh', label: L('Greenhouse', '温室'), render: (r: any) => r.greenhouse_code + (r.zone_code ? ' / ' + r.zone_code : '') },
              { key: 'start_date', label: L('Start', '开始'), render: (r: any) => d(r.start_date) }, { key: 'quantity', label: L('Quantity', '数量'), num: true, render: (r: any) => num(r.quantity) + ' ' + r.unit },
              { key: 'climate', label: L('Climate', '环境'), render: (r: any) => r.climate_score !== null && r.climate_score !== undefined ? <span title={L('CPS climate compliance at harvest', '采收时的 CPS 环境达标率')}>{num(r.climate_score, 0)}% <Pill status={r.climate_status} /></span> : <span className="dim">—</span> },
              { key: 'status', label: L('Status', '状态'), render: (r: any) => <Pill status={r.status} /> },
              { key: 'a', label: '', render: (r: any) => <span className="actions"><button className="act" title={L('Trace', '追溯')} onClick={(e) => { e.stopPropagation(); setOpen(r.id); }}><QrCode size={15} /></button></span> }
            ]} empty={L('No batches in this period', '该期间无批次')} />
            <Pager page={data.page} pageSize={data.pageSize} total={data.total} onPage={setPage} />
          </Panel>
          <Panel title={<span className="row"><Search size={17} />{L('Trace Search', '追溯查询')}</span>}>
            <p className="dim" style={{ marginTop: 0, fontSize: 13 }}>{L('Find every batch linked to a seed lot, material lot, supplier, order or batch number.', '查找与种子批号、物料批号、供应商、订单或批次号关联的所有批次。')}</p>
            <SearchBox value={traceQ} onChange={setTraceQ} placeholder={L('e.g. lot number or supplier', '如：批号或供应商')} />
            <div className="mt">{!traceQ ? null : <Async q={trace}>{(t) => t.rows.length ? t.rows.map((r: any) => <div className="list-row" key={r.id} style={{ cursor: 'pointer' }} onClick={() => setOpen(r.id)}><b style={{ color: 'var(--primary-2)' }}>{r.batch_no}</b><span style={{ flex: 1 }} className="dim">{r.crop_name} · {r.greenhouse_code} · {r.seed_lot || '—'}</span><Pill status={r.status} /></div>) : <Empty>{L('No linked batches', '无关联批次')}</Empty>}</Async>}</div>
          </Panel>
        </div>
      </>}</Async>
      {open !== null && <TraceView id={open} onClose={() => setOpen(null)} onChanged={() => q.reload(true)} />}
      {create && <ResourceForm title={L('New Batch', '新建批次')} path="/batches" fields={fields} initial={{ start_date: today(), unit: 'trays' }} onClose={() => setCreate(false)} onSaved={(r) => { q.reload(); if (r && r.id) setOpen(r.id); }} />}
    </>
  );
}
