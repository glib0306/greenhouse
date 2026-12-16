import React, { useState } from 'react';
import { Plus, Pencil, Trash2, Wallet, TrendingUp, Landmark, ArrowDownToLine, ArrowUpFromLine, Scale, Banknote } from 'lucide-react';
import { useApp } from '../lib/app';
import { api, useApi } from '../lib/api';
import { num, d, today } from '../lib/format';
import { Panel, Kpi, Async, Btn, Table, Select, Pager, Tabs, Confirm } from '../components/ui';
import { BarChart, LineChart, Legend, SERIES } from '../components/charts';
import { ResourceForm, FieldDef } from '../components/ResourceForm';
import { useLookup } from '../lib/catalogs';
import { money, CUR, Amt, useCurrencies, PeriodBar, InvoiceList, PaymentForm, RankBars } from '../components/erp';
import { CurrenciesTab } from '../components/currencies';
import { BudgetsTab } from '../components/budgets';
import { CashFlowTab, GreenhouseProfit } from '../components/cashflow';
import { LedgerTab } from '../components/ledger';


export default function Finance() {
  const { L, can } = useApp();
  const t = today();
  const [from, setFrom] = useState(t.slice(0, 8) + '01'); const [to, setTo] = useState(t);
  const [tab, setTab] = useState('overview'); const [page, setPage] = useState(1); const [cat, setCat] = useState('all');
  const [tick, setTick] = useState(0); const [prof, setProf] = useState('greenhouses');
  const [exp, setExp] = useState<any>(null); const [delExp, setDelExp] = useState<any>(null); const [inv, setInv] = useState<any>(null); const [pay, setPay] = useState<any>(null);
  const sum = useApi<any>('/finance/summary?from=' + from + '&to=' + to, { deps: [tick] });
  const pays = useApi<any>(tab === 'payments' ? '/payments?pageSize=20&page=' + page : null, { deps: [tick] });
  const exps = useApi<any>(tab === 'expenses' ? '/expenses?pageSize=20&page=' + page + '&category=' + cat : null, { deps: [tick] });
  const bc = useApi<any>(tab === 'batches' && prof === 'batches' ? '/finance/batch-costs' : null);
  const w = can('finance:write');
  const changed = () => setTick((x) => x + 1);
  const cats = useLookup('expense_category'); const catLabel = cats.label;
  const curs = useCurrencies();
  // Currency of a new document: empty = the party's default currency, else the base
  const curField: FieldDef[] = curs.multi ? [{ name: 'currency', label: L('Currency', '币种'), type: 'select', options: [{ value: '', label: L('Party default', '往来方默认') + ' / ' + CUR }].concat(curs.options), hint: L('Converted at the rate of the document date (Finance → Currencies).', '按单据日期的汇率折算（财务 → 币种）。') }] : [];

  const expFields: FieldDef[] = [
    { name: 'exp_date', label: L('Date', '日期'), type: 'date', required: true }, { name: 'category', label: L('Category', '类别'), type: 'select', required: true, options: cats.options },
    { name: 'description', label: L('Description', '说明'), required: true, full: true }, { name: 'amount', label: L('Amount', '金额'), type: 'number', required: true },
    ...curField,
    { name: 'greenhouse_id', label: L('Greenhouse (optional)', '温室（可选）'), type: 'select', optionsFrom: { path: '/greenhouses?pageSize=100', label: (r) => r.code + ' · ' + r.name } },
    { name: 'supplier_id', label: L('Supplier (optional)', '供应商（可选）'), type: 'select', optionsFrom: { path: '/suppliers?pageSize=200', label: (r) => r.code + ' · ' + r.name } }
  ];
  const invFields: FieldDef[] = [
    { name: 'kind', label: L('Type', '类型'), type: 'select', required: true, options: [{ value: 'ar', label: L('Customer invoice (receivable)', '客户发票（应收）') }, { value: 'ap', label: L('Supplier bill (payable)', '供应商账单（应付）') }] },
    { name: 'customer_id', label: L('Customer', '客户'), type: 'select', required: true, showIf: (v) => v.kind === 'ar', optionsFrom: { path: '/customers?pageSize=500&status=active', label: (r) => r.code + ' · ' + r.name } },
    { name: 'supplier_id', label: L('Supplier', '供应商'), type: 'select', required: true, showIf: (v) => v.kind === 'ap', optionsFrom: { path: '/suppliers?pageSize=200', label: (r) => r.code + ' · ' + r.name } },
    { name: 'issue_date', label: L('Issue date', '开票日期'), type: 'date', required: true }, { name: 'due_date', label: L('Due date', '到期日'), type: 'date', hint: L('Empty = default payment terms', '留空 = 默认账期') },
    ...curField,
    { name: 'subtotal', label: L('Amount excl. tax', '不含税金额'), type: 'number', required: true }, { name: 'tax_amount', label: L('Tax amount', '税额'), type: 'number', hint: L('Empty = default VAT rate', '留空 = 默认税率') },
    { name: 'notes', label: L('Notes', '备注'), type: 'textarea' }
  ];

  return (
    <>
      <div className="page-head"><h1 className="page-title">{L('Finance', '财务管理')}</h1><div className="spacer" />
        <PeriodBar from={from} to={to} onChange={(f, x) => { setFrom(f); setTo(x); }} />
        {w && <Btn icon={<Plus size={16} />} onClick={() => setInv({ kind: 'ar', issue_date: t })}>{L('Manual Invoice', '手工发票')}</Btn>}
        {w && <Btn kind="accent" icon={<Plus size={16} />} onClick={() => setExp({ exp_date: t, category: 'other' })}>{L('Record Expense', '登记费用')}</Btn>}
      </div>
      <Async q={sum}>{(s) => { const pl = s.pl; return <div className="kpis">
        <Kpi icon={<Wallet size={24} />} color="var(--good)" label={L('Revenue', '收入')} value={num(pl.revenue)} unit={CUR} title={L('Customer invoices issued in the period, excluding tax', '期间开具的客户发票，不含税')} />
        <Kpi icon={<TrendingUp size={24} />} color="var(--s2)" label={L('Gross Profit', '毛利')} value={num(pl.gross_profit)} unit={CUR} sub={pl.gross_margin_pct === null ? '—' : <span className={pl.gross_margin_pct >= 0 ? 'up' : 'down'}>{L('Margin', '毛利率')} {num(pl.gross_margin_pct, 1)}%</span>} />
        <Kpi icon={<Scale size={24} />} color={pl.net_profit >= 0 ? 'var(--good)' : 'var(--critical)'} label={L('Net Profit', '净利润')} value={<span className={pl.net_profit >= 0 ? '' : 'down'}>{num(pl.net_profit)}</span>} unit={CUR} />
        <Kpi icon={<ArrowDownToLine size={24} />} color="var(--info)" label={L('Cash In', '现金流入')} value={num(s.cash_in)} unit={CUR} title={L('Customer payments received in the period', '期间收到的客户付款')} />
        <Kpi icon={<ArrowUpFromLine size={24} />} color="var(--warning)" label={L('Cash Out (bills)', '现金流出（账单）')} value={num(s.cash_out)} unit={CUR} title={L('Supplier bills paid in the period. Payroll and expenses are not included.', '期间支付的供应商账单，不含工资和费用。')} />
        <Kpi icon={<Landmark size={24} />} color="var(--serious)" label={L('Open Receivables', '未收应收款')} value={num(s.ar_aging.total)} unit={CUR} sub={<span className="muted">{L('Payables', '应付')} {num(s.ap_aging.total)}</span>} title={L('Balances today, independent of the period', '当前余额，与所选期间无关')} />
      </div>; }}</Async>
      <Tabs value={tab} onChange={(k) => { setTab(k); setPage(1); }} tabs={[{ key: 'overview', label: L('Profit & Loss', '损益') }, { key: 'invoices', label: L('Invoices', '发票') }, { key: 'payments', label: L('Payments', '收付款') }, { key: 'expenses', label: L('Expenses', '费用') }, { key: 'cashflow', label: L('Cash Flow', '现金流量') }, { key: 'budgets', label: L('Budgets', '预算') }, { key: 'batches', label: L('Profitability', '盈利分析') }, { key: 'ledger', label: L('General Ledger', '总账') }, { key: 'currencies', label: L('Currencies', '币种') }]} />

      {tab === 'overview' && <Async q={sum}>{(s) => { const pl = s.pl; const line = (label: string, v: number, o?: { strong?: boolean; indent?: boolean; neg?: boolean }) => <tr><td style={{ paddingLeft: o && o.indent ? 26 : undefined }}>{o && o.strong ? <b>{label}</b> : label}</td><td className="num">{o && o.strong ? <b className={v < 0 ? 'down' : ''}>{money(v)}</b> : <span className={o && o.neg ? 'dim' : ''}>{o && o.neg && v ? '(' + money(v) + ')' : money(v)}</span>}</td><td className="num dim">{pl.revenue ? num(100 * v / pl.revenue, 1) + '%' : ''}</td></tr>;
        return <div className="grid" style={{ gridTemplateColumns: 'minmax(0,1.1fr) minmax(0,1.4fr)', alignItems: 'start' }}>
          <Panel title={L('Profit & Loss Statement', '损益表') + ' · ' + d(pl.from) + ' – ' + d(pl.to)}>
            <table className="tbl"><thead><tr><th>{L('Line', '项目')}</th><th className="num">{CUR}</th><th className="num">{L('% of revenue', '占收入')}</th></tr></thead><tbody>
              {line(L('Revenue (invoiced, excl. tax)', '收入（已开票，不含税）'), pl.revenue, { strong: true })}
              {line(L('Materials issued to production', '生产领用物料'), pl.cost_of_sales.materials, { indent: true, neg: true })}
              {line(L('Electricity', '电费'), pl.cost_of_sales.electricity, { indent: true, neg: true })}
              {line(L('Heating', '供暖'), pl.cost_of_sales.heating, { indent: true, neg: true })}
              {line(L('Water', '水费'), pl.cost_of_sales.water, { indent: true, neg: true })}
              {line(L('Gross profit', '毛利'), pl.gross_profit, { strong: true })}
              {line(L('Payroll (approved runs ending in period)', '工资（期间结束的已审批薪资）'), pl.payroll, { indent: true, neg: true })}
              {pl.expenses.map((e: any) => <React.Fragment key={e.category}>{line(catLabel(e.category), e.amount, { indent: true, neg: true })}</React.Fragment>)}
              {Number(pl.fx_difference) !== 0 && line(L('Exchange gains and losses (payments)', '汇兑损益（收付款）'), pl.fx_difference, { indent: true })}
              {line(L('Net profit', '净利润'), pl.net_profit, { strong: true })}
            </tbody></table>
            <p className="dim" style={{ fontSize: 12, marginBottom: 0 }}>{L('Management accounts on an accrual basis. Utility costs use metered (or simulated) consumption × the rates in Settings → Costs.', '权责发生制管理报表。公用事业成本 = 计量（或模拟）用量 × 设置 → 成本中的单价。')}</p>
          </Panel>
          <div className="grid">
            <Panel title={L('Six-month Trend', '近六个月趋势') + ' (k ' + CUR + ')'}>
              <Legend items={[{ name: L('Revenue', '收入'), color: SERIES[0] }, { name: L('Costs (cost of sales, payroll, expenses)', '成本费用（销售成本、工资、费用）'), color: SERIES[3] }]} />
              <BarChart x={s.trend.map((m: any) => m.month)} digits={1} height={200} series={[{ name: L('Revenue', '收入'), color: SERIES[0], values: s.trend.map((m: any) => m.revenue / 1000) }, { name: L('Costs', '成本费用'), color: SERIES[3], values: s.trend.map((m: any) => m.costs / 1000) }]} />
              <div className="dim" style={{ fontSize: 12.5, margin: '10px 0 2px' }}>{L('Net profit', '净利润')}</div>
              <LineChart x={s.trend.map((m: any) => m.month)} height={120} digits={1} yMin={0} yMax={0} markers series={[{ name: L('Net profit', '净利润'), color: SERIES[1], values: s.trend.map((m: any) => m.net / 1000) }]} />
            </Panel>
            <div className="grid" style={{ gridTemplateColumns: 'minmax(0,1fr) minmax(0,1fr)' }}>
              {[['ar', L('Receivables Aging', '应收账龄'), s.ar_aging, 'var(--s1)'], ['ap', L('Payables Aging', '应付账龄'), s.ap_aging, 'var(--s4)']].map((a: any) => <Panel key={a[0]} title={a[1]}>
                <RankBars color={a[3]} rows={[{ label: L('Not yet due', '未到期'), value: a[2].current }, { label: L('1–30 days overdue', '逾期 1–30 天'), value: a[2].d1_30 }, { label: L('31–60 days overdue', '逾期 31–60 天'), value: a[2].d31_60 }, { label: L('Over 60 days overdue', '逾期 60 天以上'), value: a[2].d60_plus }]} />
                <div className="row mt"><span className="dim">{L('Total', '合计')}</span><div style={{ flex: 1 }} /><b>{money(a[2].total)} {CUR}</b></div>
              </Panel>)}
            </div>
            <Panel title={L('Due in the Next 14 Days or Overdue', '14天内到期或已逾期')}>
              <Table rows={s.due_soon} empty={L('Nothing due', '无到期款项')} columns={[
                { key: 'inv_no', label: L('No.', '单号'), render: (r: any) => <b>{r.inv_no}</b> }, { key: 'kind', label: L('Type', '类型'), render: (r: any) => r.kind === 'ar' ? L('To collect', '待收') : L('To pay', '待付') },
                { key: 'party_name', label: L('Party', '往来方') }, { key: 'due_date', label: L('Due', '到期'), render: (r: any) => <span className={r.days < 0 ? 'down' : ''}>{d(r.due_date)} ({r.days < 0 ? -r.days + ' ' + L('d late', '天逾期') : r.days + ' ' + L('d', '天')})</span> },
                { key: 'balance', label: L('Balance', '余额'), num: true, render: (r: any) => <Amt v={r.balance} c={r.currency} strong /> },
                { key: 'a', label: '', render: (r: any) => w && <Btn size="sm" icon={<Banknote size={14} />} onClick={async () => setPay(await api('/invoices/' + r.id))}>{r.kind === 'ar' ? L('Receive', '收款') : L('Pay', '付款')}</Btn> }
              ]} />
            </Panel>
          </div>
        </div>; }}</Async>}

      {tab === 'invoices' && <Panel title={L('Invoices & Bills', '发票与账单')}><InvoiceList kind="all" canWrite={w} onChanged={changed} refreshKey={tick} /></Panel>}

      {tab === 'payments' && <Panel title={L('Payments', '收付款记录')}>
        <Async q={pays}>{(p) => <>
          <Table rows={p.rows} empty={L('No payments', '暂无收付款')} columns={[
            { key: 'pay_no', label: L('No.', '单号'), render: (r: any) => <b>{r.pay_no}</b> }, { key: 'pay_date', label: L('Date', '日期'), render: (r: any) => d(r.pay_date) },
            { key: 'dir', label: L('Direction', '方向'), render: (r: any) => r.kind === 'ar' ? <span className="up">{L('In', '收入')}</span> : <span className="down">{L('Out', '支出')}</span> },
            { key: 'inv_no', label: L('Invoice', '发票') }, { key: 'party_name', label: L('Party', '往来方') }, { key: 'method', label: L('Method', '方式') }, { key: 'reference', label: L('Reference', '参考号') },
            { key: 'amount', label: L('Amount', '金额') + ' (' + CUR + ')', num: true, render: (r: any) => <Amt v={r.amount} c={r.currency} strong /> }, { key: 'username', label: L('User', '用户') }
          ]} />
          <Pager page={p.page} pageSize={p.pageSize} total={p.total} onPage={setPage} />
        </>}</Async>
      </Panel>}

      {tab === 'expenses' && <Panel title={L('Operating Expenses', '运营费用')} right={<Select value={cat} onChange={(v) => { setCat(v); setPage(1); }} options={[{ value: 'all', label: L('All Categories', '全部类别') }].concat(cats.options)} />}>
        <p className="dim" style={{ marginTop: 0, fontSize: 12.5 }}>{L('Costs that do not come from stock issues, metered utilities or payroll (those are costed automatically).', '记录非物料领用、非计量公用事业、非工资类的成本（这些已自动核算）。')}</p>
        <Async q={exps}>{(x) => <>
          <Table rows={x.rows} empty={L('No expenses', '暂无费用')} columns={[
            { key: 'exp_no', label: L('No.', '单号'), render: (r: any) => <b>{r.exp_no}</b> }, { key: 'exp_date', label: L('Date', '日期'), render: (r: any) => d(r.exp_date) },
            { key: 'category', label: L('Category', '类别'), render: (r: any) => catLabel(r.category) }, { key: 'description', label: L('Description', '说明') },
            { key: 'greenhouse_code', label: L('Greenhouse', '温室'), render: (r: any) => r.greenhouse_code || '—' }, { key: 'supplier_name', label: L('Supplier', '供应商'), render: (r: any) => r.supplier_name || '—' },
            { key: 'amount', label: L('Amount', '金额') + ' (' + CUR + ')', num: true, render: (r: any) => <Amt v={r.amount} c={r.currency} strong /> },
            { key: 'a', label: '', render: (r: any) => w && <span className="actions"><button className="act" title={L('Edit', '编辑')} aria-label={L('Edit', '编辑')} onClick={() => setExp(r)}><Pencil size={15} /></button>{can('finance:delete') && <button className="act" title={L('Delete', '删除')} aria-label={L('Delete', '删除')} onClick={() => setDelExp(r)}><Trash2 size={15} /></button>}</span> }
          ]} />
          <Pager page={x.page} pageSize={x.pageSize} total={x.total} onPage={setPage} />
        </>}</Async>
      </Panel>}

      {tab === 'ledger' && <LedgerTab from={from} to={to} />}
      {tab === 'currencies' && <CurrenciesTab />}
      {tab === 'cashflow' && <CashFlowTab from={from} to={to} />}
      {tab === 'budgets' && <BudgetsTab />}
      {tab === 'batches' && <div className="row" style={{ marginBottom: 10 }}><Select value={prof} ariaLabel={L('Profitability by', '盈利维度')} onChange={setProf} options={[{ value: 'greenhouses', label: L('By greenhouse (selected period)', '按温室（所选期间）') }, { value: 'batches', label: L('By batch (last 180 days)', '按批次（近180天）') }]} /></div>}
      {tab === 'batches' && prof === 'greenhouses' && <GreenhouseProfit from={from} to={to} />}
      {tab === 'batches' && prof === 'batches' && <Panel title={L('Batch Profitability (last 180 days)', '批次盈利（近180天）')}>
        <p className="dim" style={{ marginTop: 0, fontSize: 12.5 }}>{L('Cost = materials issued + labour hours × rate + the batch’s area share of its greenhouse’s energy and water. Revenue = sales order lines that reference the batch.', '成本 = 领用物料 + 工时 × 工资率 + 按面积分摊的温室能耗和用水。收入 = 引用该批次的销售订单行。')}</p>
        <Async q={bc}>{(b) => <Table rows={b.rows} rowKey={(r: any) => r.batch_no} empty={L('No batches in the period', '期间无批次')} columns={[
          { key: 'batch_no', label: L('Batch', '批次'), render: (r: any) => <b>{r.batch_no}</b> }, { key: 'crop', label: L('Crop', '作物') },
          { key: 'yield_kg', conv: true, label: L('Yield', '产量'), num: true, render: (r: any) => r.yield_kg === null ? '—' : num(r.yield_kg) + ' kg' },
          { key: 'materials', label: L('Materials', '物料'), num: true, render: (r: any) => money(r.materials) }, { key: 'labor', label: L('Labour', '人工'), num: true, render: (r: any) => money(r.labor) },
          { key: 'energy', label: L('Energy & water', '能源与水'), num: true, render: (r: any) => money(r.electricity + r.heating + r.water) },
          { key: 'total', label: L('Total cost', '总成本'), num: true, render: (r: any) => <b>{money(r.total)}</b> },
          { key: 'revenue', label: L('Revenue', '收入'), num: true, render: (r: any) => r.revenue ? money(r.revenue) : <span className="muted">{L('not sold', '未销售')}</span> },
          { key: 'margin', label: L('Margin', '毛利'), num: true, render: (r: any) => r.margin === null ? '—' : <span className={r.margin >= 0 ? 'up' : 'down'}>{money(r.margin)}{r.margin_pct !== null ? ' (' + num(r.margin_pct, 1) + '%)' : ''}</span> }
        ]} />}</Async>
      </Panel>}

      {exp && <ResourceForm title={exp.id ? L('Edit Expense', '编辑费用') : L('Record Expense', '登记费用')} path="/expenses" id={exp.id} fields={expFields} initial={exp} onClose={() => setExp(null)} onSaved={changed} />}
      {delExp && <Confirm danger title={L('Delete expense', '删除费用')} message={L('Delete ' + delExp.exp_no + '?', '删除 ' + delExp.exp_no + '？')} confirmLabel={L('Delete', '删除')} onConfirm={async () => { await api('/expenses/' + delExp.id, { method: 'DELETE' }); changed(); }} onClose={() => setDelExp(null)} />}
      {inv && <ResourceForm title={L('Manual Invoice / Bill', '手工发票/账单')} path="/invoices" method="POST" fields={invFields} initial={inv} onClose={() => setInv(null)} onSaved={changed} />}
      {pay && <PaymentForm inv={pay} onClose={() => setPay(null)} onSaved={changed} />}
    </>
  );
}
