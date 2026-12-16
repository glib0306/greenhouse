import React from 'react';
import { useApp } from '../../lib/app';
import { useApi } from '../../lib/api';
import { num, d } from '../../lib/format';
import { Panel, Async, Table, Kpi } from '../ui';
import { Coins, Wallet, Target } from 'lucide-react';

/** Production cost prediction for growing batches: cost to date, expected total at harvest and cost per kg. */
export function CostForecastTab() {
  const { L, lang } = useApp();
  const q = useApi<any>('/ai/cost-forecast');
  return <Async q={q}>{(f: any) => <>
    <div className="kpis">
      <Kpi icon={<Wallet size={24} />} color="var(--s1)" label={L('Spent so far', '已发生成本')} value={num(f.totals.cost_to_date, 0)} unit={f.currency || ''} sub={f.totals.batches + L(' growing batches', ' 个在产批次')} />
      <Kpi icon={<Coins size={24} />} color="var(--s2)" label={L('Expected to spend until harvest', '至采收预计还需')} value={num(f.totals.to_spend, 0)} unit={f.currency || ''} />
      <Kpi icon={<Target size={24} />} color="var(--s5)" label={L('Prediction error (backtest)', '预测误差（回测）')} value={f.backtest ? num(f.backtest.mape_pct, 1) : '—'} unit={f.backtest ? '%' : undefined} sub={f.backtest ? L('leave-one-out over ', '留一法，') + f.backtest.batches + L(' completed batches', ' 个已完成批次') : L('needs completed batches', '需要已完成批次')} />
    </div>
    <Panel title={L('Predicted production cost at harvest', '采收时预计生产成本')}>
      <div className="table-wrap"><Table rows={f.rows} empty={L('No growing batches', '无在产批次')} columns={[
        { key: 'batch_no', label: L('Batch', '批次'), render: (r: any) => <><b>{r.batch_no}</b> <span className="dim">{r.greenhouse_code} · {lang === 'zh' && r.crop_name_zh ? r.crop_name_zh : r.crop_name}</span></> },
        { key: 'area_m2', label: 'm²', render: (r: any) => r.area_m2 === null ? '—' : num(r.area_m2, 0) },
        { key: 'expected_harvest', label: L('Expected harvest', '预计采收'), render: (r: any) => r.expected_harvest ? <>{d(r.expected_harvest)} <span className="dim">({r.remaining_days} {L('d', '天')}, {r.expected_source})</span></> : '—' },
        { key: 'cost_to_date', label: L('Spent', '已发生'), render: (r: any) => num(r.cost_to_date, 0) },
        { key: 'predicted_total', label: L('Predicted total', '预计总成本'), render: (r: any) => r.predicted_total === null ? '—' : <b>{num(r.predicted_total, 0)}</b> },
        { key: 'predicted_kg', label: L('Predicted kg', '预计产量 kg'), render: (r: any) => r.predicted_kg === null ? '—' : <>{num(r.predicted_kg, 0)} <span className="dim">({r.kg_source})</span></> },
        { key: 'predicted_cost_per_kg', label: L('Cost / kg', '单位成本 / kg'), render: (r: any) => r.predicted_cost_per_kg === null ? '—' : <b>{num(r.predicted_cost_per_kg, 2)}</b> },
        { key: 'rate_basis', label: L('Run-rate basis', '日成本依据'), render: (r: any) => <span className="dim" style={{ fontSize: 12 }}>{r.rate_basis || '—'}</span> }
      ]} /></div>
      <p className="dim" style={{ fontSize: 12 }}>{L('Predicted total = cost so far (materials issued, labour of completed tasks, the batch\u2019s share of metered energy and water) + remaining days \u00d7 area \u00d7 a daily cost per m\u00b2. That rate blends the batch\u2019s own spending with completed batches of the same crop, weighted by how far the batch is through its cycle. Estimates only; with few completed batches the error above is large.', '预计总成本 = 已发生成本（已领用物料、已完成任务的人工、按面积分摊的计量能耗和用水）+ 剩余天数 \u00d7 面积 \u00d7 每平方米日成本。该日成本按批次进度加权混合本批次实际支出与同作物已完成批次的历史。仅为估计；已完成批次较少时误差较大。')}</p>
    </Panel>
  </>}</Async>;
}
