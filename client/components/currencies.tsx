import React, { useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { useApp } from '../lib/app';
import { api, useApi } from '../lib/api';
import { num, d, today } from '../lib/format';
import { Panel, Async, Btn, Table, Select, Toggle, Confirm } from './ui';
import { ResourceForm, FieldDef } from './ResourceForm';

/** Finance → Currencies: base currency, activated currencies and the exchange rates documents take (SRS 8.4). */
export function CurrenciesTab() {
  const { L, can, toast, refreshUser } = useApp();
  const w = can('finance:write');
  const [tick, setTick] = useState(0); const changed = () => setTick((x) => x + 1);
  const [show, setShow] = useState<'active' | 'all'>('active'); const [cur, setCur] = useState('all');
  const [rate, setRate] = useState<any>(null); const [del, setDel] = useState<any>(null); const [base, setBase] = useState<string | null>(null);
  const cq = useApi<any>('/finance/currencies', { deps: [tick] });
  const bq = useApi<any>('/finance/base-currency', { deps: [tick] });
  const rq = useApi<any>('/finance/rates?limit=300' + (cur !== 'all' ? '&currency=' + cur : ''), { deps: [tick] });
  const activate = async (code: string, on: boolean) => {
    try { await api('/finance/currencies/' + code, { method: 'PUT', body: { is_active: on } }); changed(); } catch (e) { toast((e as Error).message, 'error'); }
  };
  const all: any[] = cq.data ? cq.data.currencies : [];
  const baseCode = cq.data ? cq.data.base : '';
  const foreign = all.filter((c) => !c.is_base);
  const rateFields: FieldDef[] = [
    { name: 'currency', label: L('Currency', '币种'), type: 'select', required: true, options: foreign.map((c) => ({ value: c.code, label: c.code + ' · ' + c.name + (c.is_active ? '' : ' (' + L('activated on save', '保存时启用') + ')') })) },
    { name: 'rate_date', label: L('Date', '日期'), type: 'date', required: true, hint: L('Documents dated on or after this day take this rate, until a later one is entered.', '该日及之后的单据采用此汇率，直到录入更新的汇率。') },
    { name: 'rate', label: L('Rate', '汇率') + ' (1 ' + L('unit', '单位') + ' = ? ' + baseCode + ')', type: 'number', required: true, step: 'any' },
    { name: 'source', label: L('Source', '来源'), hint: L('e.g. bank, central bank fixing', '如：银行、央行中间价') }
  ];
  return <div className="grid" style={{ gridTemplateColumns: 'minmax(0,1fr) minmax(0,1.3fr)', alignItems: 'start' }}>
    <div className="grid">
      <Panel title={L('Base Currency', '记账本位币')}>
        <Async q={bq}>{(b) => <>
          <p style={{ marginTop: 0 }}><b style={{ fontSize: 20 }}>{b.base}</b> <span className="dim">{(all.find((c) => c.code === b.base) || {}).name}</span></p>
          <p className="dim" style={{ fontSize: 12.5 }}>{L('The ledger, reports, stock values and credit limits are kept in the base currency. Orders, invoices and expenses can be in any active currency; each keeps the rate of its date.', '总账、报表、库存价值和信用额度以本位币记账。订单、发票和费用可使用任何已启用币种，并保留其日期的汇率。')}</p>
          {b.can_change ? (w && <Btn size="sm" onClick={() => setBase(b.base)}>{L('Change base currency', '更改本位币')}</Btn>)
            : <p className="dim" style={{ fontSize: 12.5, marginBottom: 0 }}>{L('Fixed: ', '已固定：')}{b.reasons.join('; ')}.</p>}
        </>}</Async>
      </Panel>
      <Panel title={L('Currencies', '币种')} right={<Select value={show} onChange={(v) => setShow(v as any)} options={[{ value: 'active', label: L('Active', '已启用') }, { value: 'all', label: L('All', '全部') }]} />}>
        <Async q={cq}>{() => <Table rows={all.filter((c) => show === 'all' || c.is_active)} rowKey={(r: any) => r.code} empty={L('No active currency', '无已启用币种')} columns={[
          { key: 'code', label: L('Code', '代码'), render: (r: any) => <b>{r.code}</b> }, { key: 'name', label: L('Name', '名称'), render: (r: any) => r.name + (r.is_base ? ' · ' + L('base', '本位币') : '') },
          { key: 'last_rate', label: L('Latest rate', '最新汇率'), num: true, render: (r: any) => r.is_base ? '1' : r.last_rate === null ? <span className="muted">—</span> : <span title={d(r.last_rate_date)}>{num(r.last_rate, 4)}</span> },
          { key: 'last_rate_date', label: L('Since', '起始'), render: (r: any) => r.is_base ? '—' : d(r.last_rate_date) },
          { key: 'a', label: L('Active', '启用'), render: (r: any) => r.is_base ? <span className="dim">{L('always', '始终')}</span> : <Toggle on={!!r.is_active} label={r.code} disabled={!w} onChange={(v) => activate(r.code, v)} /> }
        ]} />}</Async>
      </Panel>
    </div>
    <Panel title={L('Exchange Rates', '汇率')} right={<div className="row" style={{ gap: 8 }}>
      <Select value={cur} ariaLabel={L('Currency', '币种')} onChange={setCur} options={[{ value: 'all', label: L('All currencies', '全部币种') }].concat(foreign.filter((c) => c.rates > 0).map((c) => ({ value: c.code, label: c.code })))} />
      {w && <Btn kind="accent" size="sm" icon={<Plus size={14} />} onClick={() => setRate({ rate_date: today(), currency: cur !== 'all' ? cur : (foreign.find((c) => c.is_active) || {}).code })}>{L('Enter Rate', '录入汇率')}</Btn>}
    </div>}>
      <p className="dim" style={{ marginTop: 0, fontSize: 12.5 }}>{L('A document in a foreign currency is refused when no rate exists on or before its date. Entering a rate for a day that already has one replaces it; documents already saved keep their rate. A payment can use the bank’s actual rate; the difference to the invoice rate is booked to 4950 Exchange gains and losses.', '外币单据在其日期及之前没有汇率时将被拒绝。同一天重复录入会替换原汇率；已保存的单据保留原汇率。付款可使用银行实际汇率，与发票汇率的差额记入 4950 汇兑损益。')}</p>
      <Async q={rq}>{(rows) => <Table rows={rows} empty={L('No rates entered', '尚未录入汇率')} columns={[
        { key: 'rate_date', label: L('Date', '日期'), render: (r: any) => d(r.rate_date) }, { key: 'currency', label: L('Currency', '币种'), render: (r: any) => <b>{r.currency}</b> },
        { key: 'rate', label: '1 = ? ' + baseCode, num: true, render: (r: any) => num(r.rate, 6) },
        { key: 'inv', label: '1 ' + baseCode + ' = ?', num: true, render: (r: any) => <span className="dim">{num(1 / Number(r.rate), 6)}</span> },
        { key: 'source', label: L('Source', '来源'), render: (r: any) => r.source || '—' }, { key: 'created_by_name', label: L('By', '录入人'), render: (r: any) => r.created_by_name || '—' },
        { key: 'a', label: '', render: (r: any) => w && <button className="act" title={L('Delete', '删除')} aria-label={L('Delete', '删除')} onClick={() => setDel(r)}><Trash2 size={15} /></button> }
      ]} />}</Async>
    </Panel>
    {rate && <ResourceForm title={L('Enter Exchange Rate', '录入汇率')} path="/finance/rates" method="POST" fields={rateFields} initial={rate} onClose={() => setRate(null)} onSaved={changed} />}
    {del && <Confirm danger title={L('Delete rate', '删除汇率')} message={L('Delete the ' + del.currency + ' rate of ' + d(del.rate_date) + '? Saved documents keep their rate; new ones take the previous rate.', '删除 ' + del.currency + ' 在 ' + d(del.rate_date) + ' 的汇率？已保存单据保留原汇率；新单据采用之前的汇率。')} confirmLabel={L('Delete', '删除')}
      onConfirm={async () => { await api('/finance/rates/' + del.id, { method: 'DELETE' }); changed(); }} onClose={() => setDel(null)} />}
    {base && <ResourceForm title={L('Change Base Currency', '更改本位币')} path="/finance/base-currency" method="PUT" initial={{ code: base }} onClose={() => setBase(null)} onSaved={() => { changed(); refreshUser(); }}
      fields={[{ name: 'code', label: L('Base currency', '本位币'), type: 'select', required: true, options: all.map((c) => ({ value: c.code, label: c.code + ' · ' + c.name })), hint: L('Possible only before any foreign document or rate exists. Existing amounts are relabelled, not converted.', '仅在尚无外币单据或汇率时可更改。现有金额只更改币种标记，不做换算。') }]} />}
  </div>;
}
