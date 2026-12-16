import React, { useState } from 'react';
import { Plus, Pencil, Eye, Boxes, PackageCheck, PackageMinus, AlertTriangle, CalendarX, Wallet, ArrowDownToLine, ArrowUpFromLine, SlidersHorizontal } from 'lucide-react';
import { useApp } from '../lib/app';
import { useApi } from '../lib/api';
import { num, d, dt, CUR } from '../lib/format';
import { useCurrencies } from '../components/erp';
import { RequisitionsTab } from '../components/requisitions';
import { StockCard, LocationsTab, LotsTab, TransfersTab, CountsTab } from '../components/stock';
import { Panel, Kpi, Async, Pill, Btn, Table, SearchBox, Select, Pager, Tabs } from '../components/ui';
import { Donut, SERIES, OTHER } from '../components/charts';
import { ResourceForm, FieldDef } from '../components/ResourceForm';

export default function Inventory() {
  const { L, lang, can } = useApp();
  const [tab, setTab] = useState('stock');
  const [cat, setCat] = useState('all'); const [search, setSearch] = useState(''); const [page, setPage] = useState(1); const [txType, setTxType] = useState('all');
  const [form, setForm] = useState<{ kind: string; v: any } | null>(null);
  const [card, setCard] = useState<number | null>(null); const [lotLoc, setLotLoc] = useState('');
  const stats = useApi<any>('/inventory/stats', { refreshMs: 60000 });
  const mats = useApi<any>(tab === 'stock' ? '/materials?pageSize=15&page=' + page + '&category_id=' + cat + '&search=' + encodeURIComponent(search) : null);
  const txns = useApi<any>(tab === 'transactions' ? '/inventory/transactions?limit=200&txn_type=' + txType : null);
  const sups = useApi<any>(tab === 'suppliers' ? '/suppliers?pageSize=200&search=' + encodeURIComponent(search) : null);
  const cats = useApi<any>('/material-categories?pageSize=50');
  const w = can('inventory:write');
  const nm = (r: any) => lang === 'zh' && r.name_zh ? r.name_zh : r.name;
  const reloadAll = () => { stats.reload(true); mats.reload(true); txns.reload(true); };

  const matFields: FieldDef[] = [
    { name: 'code', label: L('Code', '编码'), required: true }, { name: 'category_id', label: L('Category', '类别'), type: 'select', required: true, optionsFrom: { path: '/material-categories?pageSize=50', label: (r) => lang === 'zh' && r.name_zh ? r.name_zh : r.name } },
    { name: 'name', label: L('Name (EN)', '名称（英文）'), required: true }, { name: 'name_zh', label: L('Name (ZH)', '名称（中文）') },
    { name: 'unit', label: L('Unit', '单位'), required: true }, { name: 'min_stock', label: L('Minimum stock', '最低库存'), type: 'number' },
    { name: 'unit_cost', label: L('Unit cost', '单位成本'), type: 'number' }, { name: 'supplier_id', label: L('Supplier', '供应商'), type: 'select', optionsFrom: { path: '/suppliers?pageSize=200', label: (r) => r.code + ' · ' + r.name } },
    { name: 'location_id', label: L('Home location', '默认库位'), type: 'select', optionsFrom: { path: '/stock-locations?pageSize=200&status=active', label: (r) => r.code + ' · ' + (lang === 'zh' && r.name_zh ? r.name_zh : r.name) }, hint: L('Receipts without a location go here. Expiry dates are kept per lot.', '未指定库位的入库进入此处。有效期按批号管理。') },
    { name: 'status', label: L('Status', '状态'), type: 'select', options: [{ value: 'active', label: L('Active', '启用') }, { value: 'inactive', label: L('Inactive', '停用') }] },
    { name: 'propagation', label: L('Propagation type', '繁殖材料类型'), type: 'select', hint: L('Seeds, seedlings and planting material only', '仅适用于种子、种苗和繁殖材料'), options: [['seed', L('Seed', '种子')], ['pelleted_seed', L('Pelleted seed', '丸粒化种子')], ['plug', L('Plug', '穴盘苗')], ['seedling', L('Seedling', '种苗')], ['grafted', L('Grafted plant', '嫁接苗')], ['cutting', L('Unrooted cutting', '插穗')], ['rooted_cutting', L('Rooted cutting', '生根插条')], ['tissue_culture', L('Tissue-culture plantlet', '组培苗')], ['bulb', L('Bulb', '种球')], ['tuber', L('Tuber', '块茎')], ['runner', L('Runner', '匍匐茎苗')], ['crown', L('Crown', '冠苗')]].map((o) => ({ value: o[0], label: o[1] })) },
    { name: 'variety_id', label: L('Crop variety', '作物品种'), type: 'select', showIf: (v) => !!v.propagation, optionsFrom: { path: '/varieties?pageSize=300', label: (r) => (r.crop_name || '') + ' · ' + r.name } },
    { name: 'germination_pct', label: L('Germination / take rate %', '发芽率 / 成活率 %'), type: 'number', showIf: (v) => !!v.propagation }
  ];
  const txFields: FieldDef[] = [
    { name: 'txn_type', label: L('Transaction type', '交易类型'), type: 'select', required: true, options: [{ value: 'receipt', label: L('Receipt (stock in)', '入库') }, { value: 'issue', label: L('Issue to production', '生产领用') }, { value: 'consumption', label: L('Consumption', '消耗') }, { value: 'adjustment', label: L('Adjustment (±)', '盘点调整 (±)') }] },
    { name: 'material_id', label: L('Material', '物料'), type: 'select', required: true, optionsFrom: { path: '/materials?pageSize=500&status=active', label: (r) => r.code + ' · ' + r.name + ' (' + num(r.current_stock, 2) + ' ' + r.unit + ')' } },
    { name: 'quantity', label: L('Quantity', '数量'), type: 'number', required: true, hint: L('Adjustments may be negative; other types are positive.', '调整可为负数，其他类型为正数。') },
    { name: 'location_id', label: L('Location', '库位'), type: 'select', optionsFrom: { path: '/stock-locations?pageSize=200&status=active', label: (r) => r.code + ' · ' + (lang === 'zh' && r.name_zh ? r.name_zh : r.name) }, hint: (v) => v.txn_type === 'receipt' ? L('Blank: the home location', '留空则入默认库位') : L('Blank: any location', '留空则不限库位') },
    { name: 'lot_no', label: L('Lot no.', '批号') },
    { name: 'expiry_date', label: L('Lot expiry date', '批号有效期'), type: 'date', showIf: (v) => v.txn_type === 'receipt' || v.txn_type === 'adjustment' },
    { name: 'from_lot', label: L('Take only from this lot', '仅从此批号出库'), type: 'bool', showIf: (v) => v.txn_type !== 'receipt' && !!v.lot_no, hint: L('Otherwise the lot that expires first is used.', '否则先出最早到期的批号。') },
    { name: 'unit_cost', label: L('Unit cost', '单位成本'), type: 'number', showIf: (v) => v.txn_type === 'receipt' },
    { name: 'supplier_id', label: L('Supplier', '供应商'), type: 'select', showIf: (v) => v.txn_type === 'receipt', optionsFrom: { path: '/suppliers?pageSize=200', label: (r) => r.code + ' · ' + r.name } },
    { name: 'production_order_id', label: L('Production order', '生产订单'), type: 'select', showIf: (v) => v.txn_type === 'issue' || v.txn_type === 'consumption', optionsFrom: { path: '/production-orders?pageSize=200', label: (r) => r.order_no + ' · ' + r.crop_name } },
    { name: 'batch_id', label: L('Batch', '批次'), type: 'select', showIf: (v) => v.txn_type === 'issue' || v.txn_type === 'consumption', optionsFrom: { path: '/batches?pageSize=200&status=in_progress', label: (r) => r.batch_no + ' · ' + r.crop_name } },
    { name: 'notes', label: L('Notes', '备注'), type: 'textarea' }
  ];
  const curs = useCurrencies();
  const supFields: FieldDef[] = [
    ...(curs.multi ? [{ name: 'currency', label: L('Default currency', '默认币种'), type: 'select', options: [{ value: '', label: CUR + ' (' + L('base', '本位币') + ')' }].concat(curs.options.filter((o) => o.value !== CUR)), hint: L('New purchase orders and bills for this supplier use it unless changed', '该供应商的新采购单和账单默认使用此币种') } as FieldDef] : []),
    { name: 'code', label: L('Code', '编码'), required: true }, { name: 'name', label: L('Name', '名称'), required: true },
    { name: 'supplier_type', label: L('Type', '类型'), type: 'select', options: ['seeds', 'materials', 'equipment', 'services'].map((x) => ({ value: x, label: x })) },
    { name: 'contact', label: L('Contact', '联系人') }, { name: 'phone', label: L('Phone', '电话') }, { name: 'country', label: L('Country', '国家') },
    { name: 'quality_rating', label: L('Quality rating (0–5)', '质量评分 (0–5)'), type: 'number' },
    { name: 'status', label: L('Status', '状态'), type: 'select', options: [{ value: 'active', label: L('Active', '启用') }, { value: 'inactive', label: L('Inactive', '停用') }] }
  ];
  const txIcon = (t: string) => t === 'receipt' ? <ArrowDownToLine size={15} color="var(--good)" /> : t === 'adjustment' ? <SlidersHorizontal size={15} color="var(--info)" /> : <ArrowUpFromLine size={15} color="var(--warning)" />;

  return (
    <>
      <div className="page-head"><h1 className="page-title">{L('Inventory & Materials', '库存与物料')}</h1><div className="spacer" />
        {w && <Btn icon={<ArrowDownToLine size={16} />} onClick={() => setForm({ kind: 'tx', v: { txn_type: 'receipt' } })}>{L('Stock In', '入库')}</Btn>}
        {w && <Btn icon={<ArrowUpFromLine size={16} />} onClick={() => setForm({ kind: 'tx', v: { txn_type: 'issue' } })}>{L('Issue', '领用')}</Btn>}
        {w && tab !== 'suppliers' && <Btn kind="accent" icon={<Plus size={16} />} onClick={() => setForm({ kind: 'mat', v: { status: 'active' } })}>{L('Add Material', '新增物料')}</Btn>}
        {w && tab === 'suppliers' && <Btn kind="accent" icon={<Plus size={16} />} onClick={() => setForm({ kind: 'sup', v: { status: 'active' } })}>{L('Add Supplier', '新增供应商')}</Btn>}
      </div>
      <Async q={stats}>{(s) => <div className="kpis">
        <Kpi icon={<Boxes size={24} />} color="var(--s2)" label={L('Active Materials', '在用物料')} value={s.items} />
        <Kpi icon={<PackageCheck size={24} />} color="var(--good)" label={L('Received This Month', '本月入库')} value={num(s.in_this_month)} unit={L('units', '单位')} title={L('Sum of quantities across mixed units', '不同单位数量合计')} />
        <Kpi icon={<PackageMinus size={24} />} color="var(--warning)" label={L('Issued This Month', '本月出库')} value={num(s.out_this_month)} unit={L('units', '单位')} />
        <Kpi icon={<AlertTriangle size={24} />} color="var(--critical)" label={L('Low Stock', '库存不足')} value={s.low_stock} />
        <Kpi icon={<CalendarX size={24} />} color="var(--serious)" label={L('Expiring ≤30 d', '30天内过期')} value={s.expiring} />
        <Kpi icon={<Wallet size={24} />} color="var(--s5)" label={L('Stock Value', '库存价值')} value={num(s.stock_value)} unit="CNY" />
      </div>}</Async>
      <Tabs value={tab} onChange={(k) => { setTab(k); setSearch(''); setPage(1); }} tabs={[{ key: 'stock', label: L('Stock', '库存') }, { key: 'lots', label: L('Lots & Expiry', '批号与有效期') }, { key: 'transactions', label: L('Transactions', '出入库记录') }, { key: 'transfers', label: L('Transfers', '调拨') }, { key: 'counts', label: L('Stock Counts', '盘点') }, { key: 'locations', label: L('Locations', '库位') }, { key: 'alerts', label: L('Alerts', '预警') }, { key: 'suppliers', label: L('Suppliers', '供应商') }, { key: 'requisitions', label: L('Requisitions', '采购申请') }]} />
      {tab === 'requisitions' && <RequisitionsTab />}
      {tab === 'lots' && <LotsTab locationId={lotLoc} onLocation={setLotLoc} onCard={setCard} />}
      {tab === 'transfers' && <TransfersTab />}
      {tab === 'counts' && <CountsTab />}
      {tab === 'locations' && <LocationsTab onOpen={(id) => { setLotLoc(String(id)); setTab('lots'); }} />}
      {card && <StockCard id={card} onClose={() => setCard(null)} onChanged={reloadAll} />}

      {tab === 'stock' && <div className="grid" style={{ gridTemplateColumns: 'minmax(0,2.2fr) minmax(0,1fr)', alignItems: 'start' }}>
        <Panel title={L('Material Stock', '物料库存')} right={<><Select value={cat} onChange={(v) => { setCat(v); setPage(1); }} options={[{ value: 'all', label: L('All Categories', '全部类别') }].concat(cats.data ? cats.data.rows.map((c: any) => ({ value: c.id, label: lang === 'zh' && c.name_zh ? c.name_zh : c.name })) : [])} /><SearchBox value={search} onChange={(v) => { setSearch(v); setPage(1); }} placeholder={L('Search material…', '搜索物料…')} /></>}>
          <Async q={mats}>{(m) => <>
            <Table rows={m.rows} onRowClick={(r: any) => setCard(r.id)} columns={[
              { key: 'code', label: L('Code', '编码') }, { key: 'name', label: L('Material', '物料'), render: (r: any) => <b>{nm(r)}</b> }, { key: 'category', label: L('Category', '类别'), render: (r: any) => lang === 'zh' && r.category_name_zh ? r.category_name_zh : r.category_name },
              { key: 'current_stock', label: L('Stock', '库存'), num: true, render: (r: any) => <span className={r.current_stock < r.min_stock ? 'down' : ''}>{num(r.current_stock, 2)}</span> }, { key: 'unit', label: L('Unit', '单位') },
              { key: 'min_stock', label: L('Min', '最低'), num: true, render: (r: any) => num(r.min_stock) }, { key: 'expiry_date', label: L('Expiry', '有效期'), render: (r: any) => d(r.expiry_date) },
              { key: 'location_code', label: L('Home', '库位'), render: (r: any) => r.location_code || '—' }, { key: 'stock_status', label: L('Status', '状态'), render: (r: any) => <Pill status={r.stock_status} /> },
              { key: 'a', label: '', render: (r: any) => <span className="row" style={{ gap: 2 }} onClick={(e) => e.stopPropagation()}><button className="act" title={L('Stock card', '库存卡')} onClick={() => setCard(r.id)}><Eye size={15} /></button>{w && <button className="act" title={L('Edit', '编辑')} onClick={() => setForm({ kind: 'mat', v: r })}><Pencil size={15} /></button>}</span> }
            ]} />
            <Pager page={m.page} pageSize={m.pageSize} total={m.total} onPage={setPage} />
          </>}</Async>
        </Panel>
        <Panel title={L('Materials by Category', '物料类别分布')}>
          <Async q={stats}>{(s) => { const rows = s.by_category.filter((c: any) => c.n > 0); const top = rows.slice(0, 6); const other = rows.slice(6).reduce((a: number, c: any) => a + c.n, 0);
            return <Donut data={top.map((c: any, i: number) => ({ label: lang === 'zh' && c.name_zh ? c.name_zh : c.name, value: c.n, color: SERIES[i] })).concat(other ? [{ label: L('Other', '其他'), value: other, color: OTHER }] : [])} center={s.items} sub={L('items', '种物料')} size={160} />; }}</Async>
        </Panel>
      </div>}

      {tab === 'transactions' && <Panel title={L('Stock Transactions', '出入库记录')} right={<Select value={txType} onChange={setTxType} options={[{ value: 'all', label: L('All Types', '全部类型') }, { value: 'receipt', label: L('Receipt', '入库') }, { value: 'issue', label: L('Issue', '领用') }, { value: 'consumption', label: L('Consumption', '消耗') }, { value: 'adjustment', label: L('Adjustment', '调整') }, { value: 'transfer', label: L('Transfer', '调拨') }]} />}>
        <Async q={txns}>{(t) => <Table rows={t.rows} columns={[
          { key: 'created_at', label: L('Time', '时间'), render: (r: any) => dt(r.created_at) }, { key: 'txn_type', label: L('Type', '类型'), render: (r: any) => <span className="row" style={{ gap: 6 }}>{txIcon(r.txn_type)}{r.txn_type}</span> },
          { key: 'name', label: L('Material', '物料'), render: (r: any) => r.code + ' · ' + nm(r) }, { key: 'quantity', label: L('Quantity', '数量'), num: true, render: (r: any) => r.txn_type === 'transfer' ? <span>{num(r.moved_qty, 2)} {r.unit}</span> : <span className={r.quantity > 0 ? 'up' : 'down'}>{(r.quantity > 0 ? '+' : '') + num(r.quantity, 2)} {r.unit}</span> },
          { key: 'location_code', label: L('Location', '库位'), render: (r: any) => r.txn_type === 'transfer' ? (r.location_code || '?') + ' → ' + (r.to_location_code || '?') : r.location_code || '—' },
          { key: 'lot_no', label: L('Lot', '批号') }, { key: 'ref', label: L('Reference', '关联'), render: (r: any) => r.batch_no || r.order_no || r.supplier_name || '—' }, { key: 'username', label: L('User', '用户') }, { key: 'notes', label: L('Notes', '备注') }
        ]} />}</Async>
      </Panel>}

      {tab === 'alerts' && <Panel title={L('Inventory Alerts', '库存预警')}>
        <Async q={stats}>{(s) => <Table rows={s.alerts} columns={[
          { key: 'alert', label: L('Alert', '预警'), render: (r: any) => <Pill status={r.alert} /> }, { key: 'code', label: L('Code', '编码') }, { key: 'name', label: L('Material', '物料'), render: (r: any) => <b>{nm(r)}</b> },
          { key: 'current_stock', label: L('Stock', '库存'), num: true, render: (r: any) => num(r.current_stock, 2) + ' ' + r.unit }, { key: 'min_stock', label: L('Min', '最低'), num: true, render: (r: any) => num(r.min_stock) },
          { key: 'expiry_date', label: L('Expiry', '有效期'), render: (r: any) => r.expiry_date ? d(r.expiry_date) + ' (' + r.days_left + ' ' + L('d', '天') + ')' : '—' },
          { key: 'a', label: '', render: (r: any) => w && r.alert === 'low_stock' && <Btn size="sm" icon={<ArrowDownToLine size={14} />} onClick={() => setForm({ kind: 'tx', v: { txn_type: 'receipt', material_id: r.id } })}>{L('Restock', '补货')}</Btn> }
        ]} empty={L('No inventory alerts', '无库存预警')} />}</Async>
      </Panel>}

      {tab === 'suppliers' && <Panel title={L('Suppliers', '供应商')} right={<SearchBox value={search} onChange={setSearch} placeholder={L('Search supplier…', '搜索供应商…')} />}>
        <Async q={sups}>{(sp) => <Table rows={sp.rows} columns={[
          { key: 'code', label: L('Code', '编码') }, { key: 'name', label: L('Supplier', '供应商'), render: (r: any) => <b>{r.name}</b> }, { key: 'supplier_type', label: L('Type', '类型') },
          { key: 'contact', label: L('Contact', '联系人') }, { key: 'phone', label: L('Phone', '电话') }, { key: 'country', label: L('Country', '国家') },
          { key: 'quality_rating', label: L('Rating', '评分'), num: true, render: (r: any) => num(r.quality_rating, 1) }, { key: 'status', label: L('Status', '状态'), render: (r: any) => <Pill status={r.status} /> },
          { key: 'a', label: '', render: (r: any) => w && <button className="act" title={L('Edit', '编辑')} onClick={() => setForm({ kind: 'sup', v: r })}><Pencil size={15} /></button> }
        ]} />}</Async>
      </Panel>}

      {form && form.kind === 'mat' && <ResourceForm title={form.v.id ? L('Edit Material', '编辑物料') : L('Add Material', '新增物料')} path="/materials" id={form.v.id} fields={matFields} initial={form.v} onClose={() => setForm(null)} onSaved={reloadAll} />}
      {form && form.kind === 'tx' && <ResourceForm title={L('Stock Transaction', '出入库')} path="/inventory/transactions" method="POST" fields={txFields} initial={form.v} onClose={() => setForm(null)} onSaved={reloadAll} />}
      {form && form.kind === 'sup' && <ResourceForm title={L('Supplier', '供应商')} path="/suppliers" id={form.v.id} fields={supFields} initial={form.v} onClose={() => setForm(null)} onSaved={() => sups.reload()} />}
    </>
  );
}
