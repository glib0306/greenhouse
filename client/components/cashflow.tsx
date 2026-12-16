import React from 'react';
import { ArrowDownToLine, ArrowUpFromLine, Scale, Landmark } from 'lucide-react';
import { useApp } from '../lib/app';
import { useApi } from '../lib/api';
import { num, d, CUR } from '../lib/format';
import { Panel, Kpi, Async, Table } from './ui';
import { BarChart, LineChart, Legend, SERIES } from './charts';
import { useLookup } from '../lib/catalogs';
import { money, RankBars } from './erp';

/** Finance → Cash Flow: money that moved in the period (direct method), with the ledger bank account beside it. */
export function CashFlowTab({ from, to }: { from: string; to: string }) {
  const { L } = useApp();
  const q = useApi<any>('/finance/cash-flow?from=' + from + '&to=' + to);
  const cats = useLookup('expense_category');
  const METHOD: Record<string, string> = { bank: L('Bank transfer', '银行转账'), cash: L('Cash', '现金'), wechat: L('WeChat Pay', '微信支付'), alipay: L('Alipay', '支付宝'), cheque: L('Cheque', '支票'), card: L('Card', '银行卡'), other: L('Other', '其他') };
  const LABEL: Record<string, string> = { receipts: L('Receipts from customers', '收到客户款项'), suppliers: L('Paid to suppliers', '支付供应商'), expenses: L('Operating expenses', '运营费用'), wages: L('Wages paid (net)', '支付工资（实发）') };
  return <Async q={q}>{(c) => { const t = c.totals; const out = t.suppliers + t.expenses + t.wages; return <>
    <div className="kpis">
      <Kpi icon={<ArrowDownToLine size={24} />} color="var(--good)" label={L('Cash in', '现金流入')} value={num(t.receipts)} unit={CUR} />
      <Kpi icon={<ArrowUpFromLine size={24} />} color="var(--warning)" label={L('Cash out', '现金流出')} value={num(out)} unit={CUR} sub={<span className="muted">{L('Suppliers', '供应商')} {num(t.suppliers)} · {L('Expenses', '费用')} {num(t.expenses)} · {L('Wages', '工资')} {num(t.wages)}</span>} />
      <Kpi icon={<Scale size={24} />} color={t.net >= 0 ? 'var(--good)' : 'var(--critical)'} label={L('Net cash flow', '净现金流')} value={<span className={t.net < 0 ? 'down' : ''}>{num(t.net)}</span>} unit={CUR} />
      <Kpi icon={<Landmark size={24} />} color="var(--s5)" label={L('Bank account (ledger)', '银行存款（总账）')} value={num(c.ledger_bank.closing)} unit={CUR} sub={<span className="muted">{L('Opening', '期初')} {num(c.ledger_bank.opening)}{c.ledger_bank.unposted ? ' · ' + c.ledger_bank.unposted + L(' documents not posted', ' 张单据未过账') : ''}</span>} title={L('Account 1000 in the posted general ledger', '已过账总账中的 1000 科目')} />
    </div>
    <div className="grid mt" style={{ gridTemplateColumns: 'minmax(0,1fr) minmax(0,1.4fr)', alignItems: 'start' }}>
      <Panel title={L('Cash Flow Statement', '现金流量表') + ' · ' + d(c.period.from) + ' – ' + d(c.period.to)}>
        <table className="tbl"><thead><tr><th>{L('Operating activities', '经营活动')}</th><th className="num">{CUR}</th></tr></thead><tbody>
          {c.operating.map((x: any) => <tr key={x.key}><td style={{ paddingLeft: 26 }}>{LABEL[x.key] || x.label}</td><td className="num"><span className={x.amount < 0 ? 'down' : ''}>{money(x.amount)}</span></td></tr>)}
          <tr><td><b>{L('Net cash from operations', '经营活动净现金流')}</b></td><td className="num"><b className={t.net < 0 ? 'down' : ''}>{money(t.net)}</b></td></tr>
          <tr><td className="dim">{L('Investing and financing activities', '投资与筹资活动')}</td><td className="num dim">—</td></tr>
        </tbody></table>
        <p className="dim" style={{ fontSize: 12, marginBottom: 0 }}>{L('Direct method from recorded payments, expenses and paid payroll, converted at each document\'s rate. Asset purchases, loans, capital and tax remittances are not recorded in this system. Bank movement in the ledger for the period: ', '直接法：按已记录的收付款、费用和已发放工资，以各单据汇率折算。本系统不记录资产购置、借款、资本和税费缴纳。期间总账银行变动：') + num(c.ledger_bank.movement) + ' ' + CUR + '.'}</p>
      </Panel>
      <Panel title={L('By month', '按月') + ' (k ' + CUR + ')'}>
        <Legend items={[{ name: L('In', '流入'), color: SERIES[0] }, { name: L('Out', '流出'), color: SERIES[3] }]} />
        <BarChart x={c.monthly.map((m: any) => m.month)} digits={1} height={190} series={[{ name: L('In', '流入'), color: SERIES[0], values: c.monthly.map((m: any) => m.receipts / 1000) }, { name: L('Out', '流出'), color: SERIES[3], values: c.monthly.map((m: any) => (m.suppliers + m.expenses + m.wages) / 1000) }]} />
        <div className="dim" style={{ fontSize: 12.5, margin: '10px 0 2px' }}>{L('Cumulative net cash flow', '累计净现金流')}</div>
        <LineChart x={c.monthly.map((m: any) => m.month)} height={110} digits={1} markers series={[{ name: L('Cumulative', '累计'), color: SERIES[1], values: c.monthly.map((m: any) => m.cumulative / 1000) }]} />
      </Panel>
    </div>
    <div className="grid mt" style={{ gridTemplateColumns: 'minmax(0,1fr) minmax(0,1fr)', alignItems: 'start' }}>
      <Panel title={L('Payments by method', '按支付方式')}>
        <Table rows={c.by_method} rowKey={(r: any) => r.method} empty={L('No payments in the period', '期间无收付款')} columns={[
          { key: 'method', label: L('Method', '方式'), render: (r: any) => METHOD[r.method] || r.method }, { key: 'count', label: L('Payments', '笔数'), num: true },
          { key: 'cash_in', label: L('In', '流入'), num: true, render: (r: any) => money(r.cash_in) }, { key: 'cash_out', label: L('Out', '流出'), num: true, render: (r: any) => money(r.cash_out) }]} />
      </Panel>
      <Panel title={L('Expenses paid by category', '按类别的费用支出')}>
        {c.expenses_by_category.length ? <RankBars color="var(--s4)" rows={c.expenses_by_category.map((x: any) => ({ label: cats.label(x.category), value: x.amount }))} /> : <p className="dim" style={{ margin: 0 }}>{L('No expenses in the period', '期间无费用')}</p>}
      </Panel>
    </div>
  </>; }}</Async>;
}

/** Finance → Profitability → Greenhouses: revenue, direct cost, shared overhead and profit per greenhouse. */
export function GreenhouseProfit({ from, to }: { from: string; to: string }) {
  const { L } = useApp();
  const q = useApi<any>('/finance/greenhouse-profit?from=' + from + '&to=' + to);
  return <Async q={q}>{(g) => <>
    <Panel title={L('Profitability by Greenhouse', '温室盈利') + ' · ' + d(g.period.from) + ' – ' + d(g.period.to)}>
      <Table rows={g.rows} rowKey={(r: any) => r.id} columns={[
        { key: 'code', label: L('Greenhouse', '温室'), render: (r: any) => <b>{r.code}</b> }, { key: 'area_m2', label: 'm²', num: true, render: (r: any) => num(r.area_m2) },
        { key: 'harvest_kg', conv: true, label: L('Harvest', '采收'), num: true, render: (r: any) => r.harvest_kg ? num(r.harvest_kg) + ' kg' : '—' },
        { key: 'revenue', label: L('Revenue', '收入') + ' (' + CUR + ')', num: true, render: (r: any) => <b>{money(r.revenue)}</b> },
        { key: 'materials', label: L('Materials', '物料'), num: true, render: (r: any) => money(r.materials) }, { key: 'labour', label: L('Labour', '人工'), num: true, render: (r: any) => money(r.labour) },
        { key: 'energy', label: L('Energy & water', '能源与水'), num: true, render: (r: any) => money(r.electricity + r.heating + r.water) }, { key: 'expenses', label: L('Expenses', '费用'), num: true, render: (r: any) => money(r.expenses) },
        { key: 'contribution', label: L('Contribution', '边际贡献'), num: true, render: (r: any) => <span className={r.contribution < 0 ? 'down' : ''}>{money(r.contribution)}</span> },
        { key: 'overhead', label: L('Overhead share', '分摊管理费'), num: true, render: (r: any) => money(r.overhead) },
        { key: 'profit', label: L('Profit', '利润'), num: true, render: (r: any) => <b className={r.profit < 0 ? 'down' : 'up'}>{money(r.profit)}</b> },
        { key: 'margin_pct', label: L('Margin', '利润率'), num: true, render: (r: any) => r.margin_pct === null ? '—' : num(r.margin_pct, 1) + '%' },
        { key: 'profit_per_m2', label: L('Profit / m²', '利润/m²'), num: true, render: (r: any) => r.profit_per_m2 === null ? '—' : money(r.profit_per_m2) },
        { key: 'cost_per_kg', label: L('Cost / kg', '成本/kg'), num: true, render: (r: any) => r.cost_per_kg === null ? '—' : money(r.cost_per_kg) }
      ]} />
      <div className="row mt wrap" style={{ gap: 18, fontSize: 13 }}>
        <span><span className="dim">{L('Total profit', '利润合计')} </span><b className={g.total.profit < 0 ? 'down' : ''}>{money(g.total.profit)} {CUR}</b></span>
        <span><span className="dim">{L('Revenue not traced to a greenhouse', '未追溯到温室的收入')} </span><b>{money(g.unallocated.revenue)}</b></span>
        <span><span className="dim">{L('Overhead shared by area', '按面积分摊的管理费')} </span><b>{money(g.unallocated.overhead)}</b> <span className="dim">({L('expenses without greenhouse', '未指定温室的费用')} {money(g.unallocated.expenses)} + {L('payroll not in task hours', '未计入工时的工资')} {money(g.unallocated.payroll_not_in_tasks)})</span></span>
      </div>
      <p className="dim" style={{ fontSize: 12, marginBottom: 0 }}>{L('Revenue: customer invoices issued in the period, traced line by line to the batch\'s greenhouse (lines without a batch and manual invoices are not traced). Direct cost: materials issued to its batches, completed task hours × the worker\'s rate, metered energy and water × the rates in Settings → Costs, and expenses booked to it. Overhead is shared by floor area.', '收入：期间开具的客户发票，按明细追溯到批次所在温室（无批次明细与手工发票不追溯）。直接成本：领用到其批次的物料、已完成任务工时 × 工资率、计量能耗与用水 × 设置 → 成本中的单价、记到该温室的费用。管理费按面积分摊。')}</p>
    </Panel>
    <div className="grid mt" style={{ gridTemplateColumns: 'minmax(0,1fr) minmax(0,1fr)' }}>
      <Panel title={L('Profit by greenhouse', '各温室利润') + ' (' + CUR + ')'}><RankBars color="var(--s1)" rows={g.rows.slice().sort((a: any, b: any) => b.profit - a.profit).map((r: any) => ({ label: r.code + ' · ' + r.name, value: r.profit }))} /></Panel>
      <Panel title={L('Revenue and direct cost', '收入与直接成本') + ' (k ' + CUR + ')'}>
        <Legend items={[{ name: L('Revenue', '收入'), color: SERIES[0] }, { name: L('Direct cost', '直接成本'), color: SERIES[3] }]} />
        <BarChart x={g.rows.map((r: any) => r.code)} digits={1} height={200} series={[{ name: L('Revenue', '收入'), color: SERIES[0], values: g.rows.map((r: any) => r.revenue / 1000) }, { name: L('Direct cost', '直接成本'), color: SERIES[3], values: g.rows.map((r: any) => r.direct / 1000) }]} />
      </Panel>
    </div>
  </>}</Async>;
}
