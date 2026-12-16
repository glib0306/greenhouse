import React, { useState } from 'react';
import { Building2, Network, Send, KeyRound, PauseCircle, PlayCircle, Unplug, Copy, Inbox, Pencil, Trash2, Plus, X } from 'lucide-react';
import { useApp } from '../lib/app';
import { api, useApi } from '../lib/api';
import { num, dt } from '../lib/format';
import { Panel, Async, Pill, Btn, Table, Modal, Select, Toggle } from './ui';

/** Outcome of a change sent from the head office to a site (server/src/lib/replication.js). */
function EditStatus({ st }: { st: string }) {
  const { L } = useApp();
  const m: any = { pending: ['info', L('Waiting for the site', '等待场站')], sent: ['info', L('Fetched by the site', '场站已获取')], applied: ['good', L('Applied', '已应用')],
    conflict: ['warning', L('Conflict: site kept its value', '冲突：保留场站的值')], refused: ['critical', L('Refused by the site', '场站拒绝')], error: ['critical', L('Error at the site', '场站出错')], cancelled: ['neutral', L('Cancelled', '已取消')] };
  const x = m[st] || ['neutral', st];
  return <Pill status={x[0]} label={x[1]} />;
}
const OP = (L: any, op: string) => op === 'insert' ? L('New record', '新建记录') : op === 'delete' ? L('Delete', '删除') : L('Change', '修改');
const show = (v: any) => v === null || v === undefined || v === '' ? '—' : String(v);
function Fields({ set }: { set: any }) {
  return <span style={{ fontSize: 12 }}>{Object.keys(set || {}).map((k) => <span key={k} style={{ marginRight: 8 }}><span className="dim">{k}</span> = {show(set[k]).slice(0, 40)}</span>)}</span>;
}
function Conflicts({ c }: { c: any[] }) {
  const { L } = useApp();
  if (!c || !c.length) return null;
  return <div style={{ fontSize: 12, marginTop: 2 }}>{c.map((x: any) => <div key={x.field}><b>{x.field}</b>: {L('site has ', '场站为 ')}<b>{show(x.site)}</b>{x.head_office_new !== undefined ? <> · {L('head office wanted ', '总部想改为 ')}{show(x.head_office_new)}</> : null} <span className="dim">({L('was ', '原为 ')}{show(x.head_office_saw)})</span></div>)}</div>;
}

/** Site: changes received from the head office, newest first. */
function ReceivedList({ tick }: { tick: number }) {
  const { L } = useApp();
  const q = useApi<any>('/replication/upstream/received', { deps: [tick] });
  return <Async q={q}>{(d) => d.rows.length ? <div className="mt">
    <div className="row" style={{ gap: 6, fontWeight: 600, fontSize: 13, marginBottom: 6 }}><Inbox size={15} />{L('Changes received from the head office', '从总部收到的修改')}</div>
    <div className="table-wrap" style={{ maxHeight: 260, overflow: 'auto' }}><Table rows={d.rows} rowKey={(r: any) => r.uid} columns={[
      { key: 'received_at', label: L('Received', '接收时间'), render: (r: any) => <span style={{ fontSize: 12 }}>{dt(r.received_at)}</span> },
      { key: 'tbl', label: L('Record', '记录'), render: (r: any) => <span>{OP(L, r.op)} · {r.tbl}{r.row_id ? ' #' + r.row_id : ''}</span> },
      { key: 'set', label: L('Values', '值'), render: (r: any) => <><Fields set={r.set} /><Conflicts c={r.conflicts} /></> },
      { key: 'status', label: L('Outcome', '结果'), render: (r: any) => <span><EditStatus st={r.status} />{r.message && r.status !== 'applied' ? <div className="dim" style={{ fontSize: 11.5 }}>{r.message}</div> : null}</span> }
    ]} /></div></div> : null}</Async>;
}

/** This server as a site: its connection to a head office (server/src/lib/replication.js). */
function UpstreamPanel() {
  const { L, can, toast } = useApp();
  const [tick, setTick] = useState(0); const [busy, setBusy] = useState('');
  const q = useApi<any>('/replication/upstream', { deps: [tick] });
  const [f, setF] = useState({ url: '', fingerprint: '', site_code: '', token: '', interval_min: '5' });
  const w = can('settings:write');
  const changed = () => setTick((x) => x + 1);
  const act = async (what: string, fn: () => Promise<any>, done?: (r: any) => string) => {
    setBusy(what);
    try { const r = await fn(); toast(done ? done(r) : L('Done', '完成'), 'success'); changed(); } catch (e) { toast((e as Error).message, 'error'); changed(); } finally { setBusy(''); }
  };
  const set = (k: string) => (e: any) => setF(Object.assign({}, f, { [k]: e.target.value }));
  return (
    <Panel title={<span className="row"><Send size={17} />{L('This site → head office', '本场 → 总部')}</span>}>
      <Async q={q}>{(s) => !s.configured ? <>
        <p className="dim" style={{ marginTop: 0, fontSize: 12.5 }}>{L('Connect this server to a head-office server to send it a copy of production, quality, stock, sales, finance and staff records every few minutes. The head office can send back changes to master and planning records (customers, suppliers, crops, materials, plans, staff); this site applies them itself and keeps its own value when it changed the same field. Control, stock movements and money stay on this site. On the head office, add this site under "Sites sending to this server" to get a site code and token.', '将本服务器连接到总部服务器后，每隔几分钟把生产、质量、库存、销售、财务和人员记录的副本发送到总部。总部可以回传对主数据和计划记录（客户、供应商、作物、物料、计划、人员）的修改；本场自行应用这些修改，如本场已改过同一字段则保留本场的值。控制、库存变动和资金仍由本场负责。请先在总部的“向本服务器发送数据的场站”中添加本场，获取场站代码和令牌。')}</p>
        {w && <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
          <input className="input" placeholder={L('Head-office address, e.g. https://10.0.0.5:48621', '总部地址，例如 https://10.0.0.5:48621')} value={f.url} onChange={set('url')} />
          <input className="input" placeholder={L('Site code (from the head office)', '场站代码（由总部提供）')} value={f.site_code} onChange={set('site_code')} />
          <input className="input" style={{ gridColumn: '1 / -1', fontFamily: 'monospace', fontSize: 12 }} placeholder={L('Head-office CA fingerprint (SHA-256), as shown on its Network & Sync page', '总部 CA 指纹（SHA-256），见总部“网络与同步”页面')} value={f.fingerprint} onChange={set('fingerprint')} />
          <input className="input" style={{ fontFamily: 'monospace', fontSize: 12 }} placeholder={L('Replication token', '复制令牌')} value={f.token} onChange={set('token')} />
          <Select value={f.interval_min} onChange={(v: string) => setF(Object.assign({}, f, { interval_min: v }))} options={['1', '5', '15', '60'].map((m) => ({ value: m, label: L('every ', '每 ') + m + L(' min', ' 分钟') }))} />
          <div style={{ gridColumn: '1 / -1' }}><Btn kind="primary" icon={<Network size={15} />} busy={busy === 'connect'} disabled={!f.url || !f.fingerprint || !f.site_code || !f.token}
            onClick={() => act('connect', () => api('/replication/upstream', { method: 'PUT', body: Object.assign({}, f, { interval_min: Number(f.interval_min) }) }), () => L('Connected to the head office', '已连接总部'))}>{L('Check and connect', '核对并连接')}</Btn></div>
        </div>}
      </> : <>
        <div className="row wrap" style={{ gap: 8, marginBottom: 10 }}>
          <Pill status="good" label={L('Connected: ', '已连接：') + (s.link_name || s.site_code)} />
          {s.enabled ? <Pill status="info" label={L('every ', '每 ') + s.interval_min + L(' min', ' 分钟')} /> : <Pill status="warning" label={L('Paused', '已暂停')} />}
          {s.last_error ? <Pill status="critical" label={L('Last attempt failed', '最近一次失败')} /> : s.last_ok_at ? <Pill status="good" label={L('Up to date ', '已同步 ') + dt(s.last_ok_at)} /> : <Pill status="warning" label={L('Nothing sent yet', '尚未发送')} />}
        </div>
        <dl className="kv">
          <dt>{L('Head office', '总部')}</dt><dd><code>{s.url}</code></dd>
          <dt>{L('Pinned CA fingerprint', '固定的 CA 指纹')}</dt><dd><code style={{ fontSize: 11, wordBreak: 'break-all' }}>{s.fingerprint}</code></dd>
          <dt>{L('Site code', '场站代码')}</dt><dd>{s.site_code}</dd>
          <dt>{L('Sent up to change', '已发送至变更')}</dt><dd>{s.cursor === null ? '—' : num(s.cursor)} · {L('copy ', '副本 ')}{s.generation}</dd>
          <dt>{L('Last run', '最近一次')}</dt><dd>{s.last_result ? dt(s.last_result.at) + ' · ' + num(s.last_result.rows) + L(' rows · ', ' 行 · ') + (s.last_result.ms / 1000).toFixed(1) + ' s' + (s.last_result.received ? ' · ' + num(s.last_result.received) + L(' changes received', ' 条修改已接收') : '') + (s.last_result.steps.some((x: any) => x.mode === 'full') ? ' · ' + L('full copy: ', '完整副本：') + s.last_result.steps.filter((x: any) => x.mode === 'full')[0].reason : '') : '—'}</dd>
          {s.last_error && <><dt>{L('Error', '错误')}</dt><dd className="down">{s.last_error} ({dt(s.last_error_at)})</dd></>}
          <dt>{L('Changes from the head office', '总部的修改')}</dt><dd className="row" style={{ gap: 8 }}>{w ? <Toggle on={s.accept_down} label={L('Accept changes from the head office', '接受总部的修改')} onChange={(v) => act('accept', () => api('/replication/upstream/accept', { method: 'POST', body: { accept: v } }))} /> : null}<span>{s.accept_down ? L('Accepted (site wins a conflict)', '接受（冲突时以本场为准）') : L('Refused', '拒绝')}</span></dd>
        </dl>
        {w && <div className="row wrap mt" style={{ gap: 8 }}>
          <Btn kind="primary" icon={<Send size={15} />} busy={busy === 'run'} onClick={() => act('run', () => api<any>('/replication/upstream/run', { method: 'POST', body: {} }), (r) => num(r.rows) + L(' rows sent', ' 行已发送'))}>{L('Replicate now', '立即复制')}</Btn>
          <Btn icon={<Send size={15} />} busy={busy === 'full'} onClick={() => act('full', () => api<any>('/replication/upstream/run', { method: 'POST', body: { full: true } }), (r) => num(r.rows) + L(' rows sent', ' 行已发送'))}>{L('Send a full copy', '发送完整副本')}</Btn>
          <Btn icon={s.enabled ? <PauseCircle size={15} /> : <PlayCircle size={15} />} onClick={() => act('pause', () => api('/replication/upstream/enabled', { method: 'POST', body: { enabled: !s.enabled } }))}>{s.enabled ? L('Pause', '暂停') : L('Resume', '恢复')}</Btn>
          <Btn kind="danger" icon={<Unplug size={15} />} onClick={() => { if (window.confirm(L('Disconnect from the head office? The copy held there stays until it is removed there.', '断开与总部的连接？总部保存的副本会保留，直至在总部删除。'))) act('disc', () => api('/replication/upstream', { method: 'DELETE' })); }}>{L('Disconnect', '断开')}</Btn>
        </div>}
        <ReceivedList tick={tick} />
      </>}</Async>
    </Panel>
  );
}

function TokenModal({ t, onClose }: { t: any; onClose: () => void }) {
  const { L, toast } = useApp();
  return <Modal title={L('Replication token for ', '复制令牌：') + t.site_code} onClose={onClose}>
    <p style={{ marginTop: 0 }}>{L('Enter on the site server (Settings → Network & Sync → This site → head office), together with this server\'s https:// address and CA fingerprint. The token is shown only now; issue a new one if it is lost.', '请在场站服务器（系统设置 → 网络与同步 → 本场 → 总部）中输入，并同时输入本服务器的 https:// 地址和 CA 指纹。令牌仅显示这一次，丢失后请重新生成。')}</p>
    <div className="row" style={{ gap: 8 }}><code style={{ fontSize: 13, padding: '8px 10px', background: 'var(--surface-2)', borderRadius: 8, wordBreak: 'break-all', flex: 1 }}>{t.token}</code>
      <Btn size="sm" icon={<Copy size={14} />} onClick={() => { try { navigator.clipboard.writeText(t.token); toast(L('Copied', '已复制'), 'success'); } catch (e) { /* no clipboard */ } }}>{L('Copy', '复制')}</Btn></div>
  </Modal>;
}

/** Form for a change to one of a site's records; only fields that differ from the copy are sent. */
function RecordForm({ l, table, columns, row, onDone, onCancel }: { l: any; table: string; columns: string[]; row: any; onDone: () => void; onCancel: () => void }) {
  const { L, toast } = useApp();
  const init: any = {}; columns.forEach((c) => { init[c] = row && row[c] !== null && row[c] !== undefined ? String(row[c]) : ''; });
  const [v, setV] = useState<any>(init); const [note, setNote] = useState(''); const [busy, setBusy] = useState(false);
  const value = (c: string) => { const x = v[c]; if (x === '') return null; if (row && typeof row[c] === 'number' && x.trim() !== '' && Number.isFinite(Number(x))) return Number(x); return x; };
  const send = async () => {
    const set: any = {};
    columns.forEach((c) => { const nv = value(c); if (row ? String(nv === null ? '' : nv) !== String(row[c] === null || row[c] === undefined ? '' : row[c]) : nv !== null) set[c] = nv; });
    if (!Object.keys(set).length) { toast(L('Nothing changed', '没有修改'), 'error'); return; }
    setBusy(true);
    try {
      await api('/replication/links/' + l.id + '/edits', { method: 'POST', body: { table: table, op: row ? 'update' : 'insert', row_id: row ? row.id : undefined, set: set, note: note || undefined } });
      toast(L('Queued: the site applies it on its next run', '已排队：场站将在下次运行时应用'), 'success'); onDone();
    } catch (e) { toast((e as Error).message, 'error'); } finally { setBusy(false); }
  };
  return <div className="mt" style={{ border: '1px solid var(--border)', borderRadius: 10, padding: 12 }}>
    <div style={{ fontWeight: 600, marginBottom: 8 }}>{row ? L('Change ', '修改 ') + table + ' #' + row.id : L('New record in ', '新建记录：') + table} · {l.site_code}</div>
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(200px, 1fr))', gap: 8 }}>
      {columns.map((c) => <label key={c} style={{ fontSize: 12, display: 'flex', flexDirection: 'column', gap: 3 }}><span className="dim">{c}</span><input className="input" value={v[c]} onChange={(e) => setV(Object.assign({}, v, { [c]: e.target.value }))} /></label>)}
    </div>
    <input className="input mt" style={{ width: '100%' }} placeholder={L('Note for the site (optional)', '给场站的说明（可选）')} value={note} onChange={(e) => setNote(e.target.value)} />
    <div className="row mt" style={{ gap: 8 }}>
      <Btn kind="primary" icon={<Send size={14} />} busy={busy} onClick={send}>{L('Send to site', '发送到场站')}</Btn>
      <Btn icon={<X size={14} />} onClick={onCancel}>{L('Cancel', '取消')}</Btn>
    </div>
  </div>;
}

function SiteTables({ l, onClose, onChanged }: { l: any; onClose: () => void; onChanged: () => void }) {
  const { L, can, toast } = useApp();
  const q = useApi<any>('/replication/links/' + l.id + '/tables');
  const [tbl, setTbl] = useState(''); const [tick, setTick] = useState(0); const [form, setForm] = useState<any>(null);
  const rows = useApi<any>(tbl ? '/replication/links/' + l.id + '/rows?table=' + tbl + '&limit=50' : null, { deps: [tbl, tick] });
  const w = can('settings:write');
  const done = () => { setForm(null); setTick((x) => x + 1); onChanged(); };
  const del = async (r: any) => {
    if (!window.confirm(L('Ask the site to delete ', '请场站删除 ') + tbl + ' #' + r.id + '?')) return;
    try { await api('/replication/links/' + l.id + '/edits', { method: 'POST', body: { table: tbl, op: 'delete', row_id: r.id } }); toast(L('Queued: the site applies it on its next run', '已排队：场站将在下次运行时应用'), 'success'); done(); } catch (e) { toast((e as Error).message, 'error'); }
  };
  return <Modal wide title={l.name + ' (' + l.site_code + ')'} onClose={onClose}>
    <p className="dim" style={{ marginTop: 0, fontSize: 12.5 }}>{L('Copy of what this site sent. Tables marked ✎ hold master and planning records the head office may change: the change is sent to the site, which applies it on its next run and keeps its own value for any field it changed in the meantime. All other records belong to the site and are read-only here.', '该场站发送的副本。标有 ✎ 的数据表是总部可修改的主数据和计划记录：修改会发送到场站，由场站在下次运行时应用；如场站在此期间改过同一字段，则保留场站的值。其他记录归场站所有，在此只读。')}</p>
    <Async q={q}>{(d) => <div className="row wrap" style={{ gap: 6 }}>{d.rows.map((r: any) => <button key={r.tbl} className={'tag' + (tbl === r.tbl ? ' on' : '')} onClick={() => { setTbl(r.tbl); setForm(null); }}>{r.editable ? '✎ ' : ''}{r.tbl} · {num(r.n)}</button>)}</div>}</Async>
    {tbl && <Async q={rows}>{(d) => <>
      {w && d.editable && !form && <div className="row mt" style={{ gap: 8 }}><Btn size="sm" icon={<Plus size={13} />} onClick={() => setForm({ row: null })}>{L('New record at the site', '在场站新建记录')}</Btn></div>}
      {form && <RecordForm l={l} table={tbl} columns={d.columns} row={form.row} onDone={done} onCancel={() => setForm(null)} />}
      {d.rows.length ? <div className="table-wrap mt" style={{ maxHeight: 360, overflow: 'auto' }}><Table rows={d.rows} rowKey={(r: any) => r.id} columns={Object.keys(d.rows[0]).filter((k) => k[0] !== '_').slice(0, 8).map((k) => ({ key: k, label: k, render: (r: any) => <span style={{ fontSize: 12 }}>{r[k] === null ? '—' : String(r[k]).slice(0, 40)}</span> })).concat(w && d.editable ? [{ key: '_a', label: '', render: (r: any) => r._pending ? <Pill status="info" label={L('Change waiting', '修改待处理')} /> : <span className="row" style={{ gap: 4 }}>
        <Btn size="sm" icon={<Pencil size={13} />} onClick={() => setForm({ row: r })}>{L('Change', '修改')}</Btn>
        <Btn size="sm" kind="danger" icon={<Trash2 size={13} />} onClick={() => del(r)} aria-label={L('Delete', '删除')} />
      </span> }] : [])} /></div> : <p className="dim">{L('No rows', '无数据')}</p>}
    </>}</Async>}
  </Modal>;
}

/** Head office: changes sent to sites and what each site answered. */
function EditsPanel({ tick, onChanged }: { tick: number; onChanged: () => void }) {
  const { L, can, toast } = useApp();
  const [st, setSt] = useState('');
  const q = useApi<any>('/replication/edits' + (st ? '?status=' + st : ''), { deps: [tick, st] });
  const w = can('settings:write');
  const cancel = async (id: number) => { try { await api('/replication/edits/' + id + '/cancel', { method: 'POST', body: {} }); onChanged(); } catch (e) { toast((e as Error).message, 'error'); } };
  return <Panel className="mt" title={<span className="row"><Inbox size={17} />{L('Changes sent to sites', '发送到场站的修改')}</span>}
    right={<Select value={st} onChange={setSt} options={[{ value: '', label: L('All', '全部') }, { value: 'open', label: L('Waiting', '等待中') }, { value: 'conflict', label: L('Conflicts', '冲突') }, { value: 'applied', label: L('Applied', '已应用') }, { value: 'refused', label: L('Refused', '已拒绝') }, { value: 'error', label: L('Errors', '出错') }]} />}>
    <Async q={q}>{(d) => <div className="table-wrap" style={{ maxHeight: 380, overflow: 'auto' }}><Table rows={d.rows} empty={L('No changes sent yet. Open a site above and choose a table marked ✎.', '尚未发送修改。请打开上方的场站，选择标有 ✎ 的数据表。')} columns={[
      { key: 'created_at', label: L('Sent', '发送'), render: (r: any) => <span style={{ fontSize: 12 }}>{dt(r.created_at)}<br /><span className="dim">{r.created_by || '—'}</span></span> },
      { key: 'site_code', label: L('Site', '场站'), render: (r: any) => <b>{r.site_code}</b> },
      { key: 'tbl', label: L('Record', '记录'), render: (r: any) => <span>{OP(L, r.op)} · {r.tbl}{r.row_id ? ' #' + r.row_id : r.result_row_id ? ' → #' + r.result_row_id : ''}</span> },
      { key: 'set', label: L('Values', '值'), render: (r: any) => <><Fields set={r.set} />{r.note ? <div className="dim" style={{ fontSize: 11.5 }}>{r.note}</div> : null}</> },
      { key: 'status', label: L('Outcome', '结果'), render: (r: any) => <span><EditStatus st={r.status} />{r.result && r.result.message && r.status !== 'applied' ? <div className="dim" style={{ fontSize: 11.5 }}>{r.result.message}</div> : null}<Conflicts c={r.result && r.result.conflicts} /></span> },
      { key: 'a', label: '', render: (r: any) => w && r.status === 'pending' ? <Btn size="sm" onClick={() => cancel(r.id)}>{L('Cancel', '取消')}</Btn> : null }
    ]} /></div>}</Async>
  </Panel>;
}

/** This server as head office: sites that send to it, and figures across all sites. */
function SitesPanel() {
  const { L, can, toast } = useApp();
  const [tick, setTick] = useState(0);
  const q = useApi<any>('/replication/links', { deps: [tick] });
  const sm = useApi<any>('/replication/summary', { deps: [tick] });
  const [code, setCode] = useState(''); const [name, setName] = useState(''); const [tok, setTok] = useState<any>(null); const [view, setView] = useState<any>(null);
  const w = can('settings:write');
  const changed = () => setTick((x) => x + 1);
  const post = async (p: string, body?: any, show?: boolean) => { try { const r = await api<any>(p, { method: 'POST', body: body || {} }); if (show) setTok(r); changed(); } catch (e) { toast((e as Error).message, 'error'); } };
  const fig = (v: any, d?: number) => v === null || v === undefined ? '—' : num(v, d || 0);
  return (
    <Async q={q}>{(d) => <>
      <Panel title={<span className="row"><Building2 size={17} />{L('Sites sending to this server (head office)', '向本服务器发送数据的场站（总部）')}</span>}>
        <p className="dim" style={{ marginTop: 0, fontSize: 12.5 }}>{L('Each site keeps working on its own and sends a copy every few minutes; a site that was offline catches up when it is reachable again. Click a site to see its records and to change its master and planning records. Give a site this server\'s https:// address, its CA fingerprint ', '每个场站独立运行，每隔几分钟发送一次副本；离线的场站恢复连接后会自动补发。点击场站可查看其记录并修改其主数据和计划记录。请把本服务器的 https:// 地址、CA 指纹 ')}<code style={{ fontSize: 11 }}>{d.ca_fingerprint || '—'}</code>{L(', its site code and the token issued below.', '、场站代码以及下面生成的令牌提供给场站。')}</p>
        <div className="table-wrap"><Table rows={d.rows} onRowClick={(l: any) => setView(l)} empty={L('No sites yet', '尚无场站')} columns={[
          { key: 'site_code', label: L('Site', '场站'), render: (l: any) => <span><b>{l.site_code}</b><br /><span className="dim" style={{ fontSize: 11.5 }}>{l.name}{l.source_host ? ' · ' + l.source_host : ''}{l.source_version ? ' · v' + l.source_version : ''}</span></span> },
          { key: 'last_contact', label: L('Last contact', '最近联系'), render: (l: any) => l.last_contact ? dt(l.last_contact) : <span className="muted">{L('never', '从未')}</span> },
          { key: 'rows_held', label: L('Rows held', '保存行数'), num: true, render: (l: any) => num(l.rows_held) },
          { key: 'last_seq', label: L('At change', '已至变更'), num: true, render: (l: any) => num(l.last_seq) + (l.full_gen ? ' · ' + L('full copy arriving', '完整副本接收中') : '') },
          { key: 'edits_open', label: L('Changes to send', '待发送修改'), num: true, render: (l: any) => <span>{num(l.edits_open)}{Number(l.edits_conflict) ? <span className="down"> · {num(l.edits_conflict)} {L('conflicts', '冲突')}</span> : null}</span> },
          { key: 'status', label: L('Status', '状态'), render: (l: any) => <Pill status={l.status === 'active' ? 'active' : 'critical'} label={l.status === 'active' ? L('Active', '启用') : L('Revoked', '已吊销')} /> },
          { key: 'a', label: '', render: (l: any) => w && <span className="row" style={{ gap: 4 }} onClick={(e) => e.stopPropagation()}>
            <Btn size="sm" icon={<KeyRound size={13} />} onClick={() => post('/replication/links/' + l.id + '/token', {}, true)}>{L('New token', '新令牌')}</Btn>
            {l.status === 'active' ? <Btn size="sm" kind="danger" onClick={() => post('/replication/links/' + l.id + '/status', { status: 'revoked' })}>{L('Revoke', '吊销')}</Btn> : <Btn size="sm" onClick={() => post('/replication/links/' + l.id + '/status', { status: 'active' })}>{L('Re-activate', '恢复')}</Btn>}
          </span> }
        ]} /></div>
        {w && <div className="row wrap mt" style={{ gap: 8 }}>
          <input className="input" style={{ width: 160 }} placeholder={L('Site code, e.g. NORTH-01', '场站代码，如 NORTH-01')} value={code} onChange={(e) => setCode(e.target.value)} />
          <input className="input" style={{ flex: 1, minWidth: 180 }} placeholder={L('Site name', '场站名称')} value={name} onChange={(e) => setName(e.target.value)} />
          <Btn kind="primary" disabled={!code.trim() || !name.trim()} onClick={async () => { await post('/replication/links', { site_code: code.trim(), name: name.trim() }, true); setCode(''); setName(''); }}>{L('Add site and issue token', '添加场站并生成令牌')}</Btn>
        </div>}
      </Panel>
      {d.rows.length > 0 && <EditsPanel tick={tick} onChanged={changed} />}
      {d.rows.length > 0 && <Panel className="mt" title={L('All sites (last 30 days)', '全部场站（近 30 天）')}>
        <Async q={sm}>{(s) => <div className="table-wrap"><Table rows={s.rows.concat([{ name: L('Total', '合计'), total: true, figures: s.total }])} rowKey={(r: any) => r.site_code || r.name} columns={[
          { key: 'name', label: L('Site', '场站'), render: (r: any) => r.total ? <b>{r.name}</b> : <span><b>{r.local ? L('This server', '本服务器') : r.site_code}</b>{r.local ? '' : <span className="dim"> · {r.name}</span>}{!r.local && r.last_contact ? <div className="dim" style={{ fontSize: 11 }}>{L('as of ', '截至 ')}{dt(r.last_contact)}</div> : null}</span> },
          { key: 'gh', label: L('Greenhouses', '温室'), num: true, render: (r: any) => fig(r.figures.greenhouses) },
          { key: 'ab', label: L('Active batches', '在产批次'), num: true, render: (r: any) => fig(r.figures.active_batches) },
          { key: 'hk', label: L('Harvest kg', '采收 kg'), num: true, render: (r: any) => fig(r.figures.harvest_kg_30d) },
          { key: 'sa', label: L('Sales', '销售额'), num: true, render: (r: any) => fig(r.figures.sales_30d) },
          { key: 'oo', label: L('Open orders', '未完成订单'), num: true, render: (r: any) => fig(r.figures.open_orders) },
          { key: 'rc', label: L('Receivables', '应收'), num: true, render: (r: any) => fig(r.figures.receivables) },
          { key: 'al', label: L('Active alarms', '活动报警'), num: true, render: (r: any) => <span className={r.figures.active_alarms ? 'down' : ''}>{fig(r.figures.active_alarms)}</span> },
          { key: 'nc', label: L('Open NCRs', '未关闭 NCR'), num: true, render: (r: any) => fig(r.figures.open_ncrs) }
        ]} /></div>}</Async>
      </Panel>}
      {tok && <TokenModal t={tok} onClose={() => setTok(null)} />}
      {view && <SiteTables l={view} onClose={() => setView(null)} onChanged={changed} />}
    </>}</Async>
  );
}

export function ReplicationSection() {
  return <><UpstreamPanel /><div className="mt"><SitesPanel /></div></>;
}
