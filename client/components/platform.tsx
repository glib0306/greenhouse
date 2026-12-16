import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Activity, Gauge, Timer, AlertTriangle, Cpu, Database, Radio, Plug, Download, RotateCcw, Undo2, History, Search, Thermometer, CheckCircle2 } from 'lucide-react';
import { useApp } from '../lib/app';
import { api, useApi, API_URL, getToken } from '../lib/api';
import { num, dt } from '../lib/format';
import { Panel, Kpi, Async, Table, Tabs, Btn, Select, SearchBox, Pill, Modal, Empty, Pager } from './ui';
import { BarChart, LineChart, SERIES } from './charts';

/** ISO time (UTC) -> local 'YYYY-MM-DD HH:MM', like the other times on screen. */
const lt = (iso: any) => { if (!iso) return '—'; const d = new Date(iso); if (isNaN(d.getTime())) return String(iso); const p = (n: number) => String(n).padStart(2, '0'); return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes()); };
const ms = (v: any) => (v === null || v === undefined ? '—' : num(v, v < 10 ? 1 : 0) + ' ms');

/* ---------------- Performance ---------------- */
function Performance() {
  const { L, can, toast } = useApp();
  const [sort, setSort] = useState('p95_ms');
  const q = useApi<any>('/system/metrics?limit=40&sort=' + sort, { refreshMs: 10000, deps: [sort] });
  return <Async q={q}>{(m) => {
    const pm = m.per_minute.slice(-30);
    const x = pm.map((p: any) => lt(p.t).slice(11));
    return <>
      <div className="kpis">
        <Kpi icon={<Activity size={24} />} color="var(--s1)" label={L('Requests', '请求数')} value={num(m.totals.requests)} sub={<span className="dim">{num(m.totals.rpm_5, 1)} / {L('min', '分')}</span>} />
        <Kpi icon={<Timer size={24} />} color="var(--s2)" label={L('Median time', '中位耗时')} value={ms(m.totals.p50_ms)} sub={<span className="dim">p95 {num(m.totals.p95_ms)} · p99 {ms(m.totals.p99_ms)}</span>} />
        <Kpi icon={<AlertTriangle size={24} />} color={m.totals.errors_5xx ? 'var(--critical)' : 'var(--good)'} label={L('Server errors', '服务器错误')} value={num(m.totals.errors_5xx)} sub={<span className="dim">{num(m.totals.slow_over_1s)} {L('slower than 1 s', '次超过 1 秒')}</span>} />
        <Kpi icon={<Gauge size={24} />} color="var(--s4)" label={L('Event loop', '事件循环')} value={ms(m.event_loop.p95_ms)} sub={<span className="dim">p95 · {L('max', '最大')} {ms(m.event_loop.max_ms)}</span>} />
        <Kpi icon={<Cpu size={24} />} color="var(--s5)" label={L('Memory', '内存')} value={num(m.memory_mb.rss)} unit="MB" sub={<span className="dim">heap {num(m.memory_mb.heap_used)} / {num(m.memory_mb.heap_total)} MB</span>} />
        <Kpi icon={<Database size={24} />} color="var(--s6)" label={L('Database', '数据库')} value={ms(m.database.ping_ms)} sub={<span className="dim">CPS tick {ms(m.cps.tick_ms)}</span>} />
      </div>
      <p className="dim" style={{ fontSize: 12.5, margin: '0 0 12px' }}>{m.supervisor
        ? L('Supervised: restarted automatically ' + (m.supervisor.restarts || 0) + ' time(s) since ' + lt(m.supervisor.since) + (m.supervisor.last_exit ? '; last stop ' + lt(m.supervisor.last_exit.at) + ' (' + (m.supervisor.last_restart_reason || 'exit') + ')' : '') + '.', '受监护运行：自 ' + lt(m.supervisor.since) + ' 起自动重启 ' + (m.supervisor.restarts || 0) + ' 次' + (m.supervisor.last_exit ? '；最近一次停止 ' + lt(m.supervisor.last_exit.at) + '（' + (m.supervisor.last_restart_reason || 'exit') + '）' : '') + '。')
        : L('Uptime ' + num(m.uptime_s / 3600, 1) + ' h. Not supervised: start the server with "npm run serve" to restart it automatically after a crash or hang.', '已运行 ' + num(m.uptime_s / 3600, 1) + ' 小时。未受监护：使用 “npm run serve” 启动服务器，崩溃或无响应时将自动重启。')}</p>
      <div className="grid" style={{ gridTemplateColumns: 'minmax(0,1fr) minmax(0,1fr)', alignItems: 'start' }}>
        <Panel title={L('Requests per Minute (last 30 min)', '每分钟请求（近 30 分钟）')}>
          <BarChart x={x} unit={L('requests', '次')} series={[{ name: L('Requests', '请求'), color: SERIES[0], values: pm.map((p: any) => p.requests) }, { name: L('Server errors', '服务器错误'), color: 'var(--critical)', values: pm.map((p: any) => p.errors) }]} stacked height={200} />
        </Panel>
        <Panel title={L('Average Response Time per Minute', '每分钟平均响应时间')}>
          <LineChart x={x} unit="ms" digits={1} series={[{ name: L('Average', '平均'), color: SERIES[1], values: pm.map((p: any) => p.avg_ms), area: true }]} height={200} />
        </Panel>
      </div>
      <Panel title={L('Slowest Routes', '最慢接口')} style={{ marginTop: 16 }} right={<>
        <Select value={sort} onChange={setSort} options={[{ value: 'p95_ms', label: L('By p95 time', '按 p95 耗时') }, { value: 'count', label: L('By calls', '按调用次数') }, { value: 'avg_ms', label: L('By average', '按平均耗时') }, { value: 'errors', label: L('By errors', '按错误数') }, { value: 'max_ms', label: L('By maximum', '按最大耗时') }]} />
        {can('settings:write') && <Btn size="sm" icon={<RotateCcw size={14} />} onClick={() => api('/system/metrics/reset', { method: 'POST' }).then(() => { toast(L('Counters reset', '计数已重置'), 'success'); q.reload(true); }).catch((e) => toast(e.message, 'error'))}>{L('Reset', '重置')}</Btn>}</>}>
        <p className="dim" style={{ marginTop: 0, fontSize: 12.5 }}>{L('Measured in this server since ' + lt(m.since) + ', over the last 500 calls of each route. The live stream is not counted. Nothing is sent outside.', '自 ' + lt(m.since) + ' 起在本服务器测量，每个接口取最近 500 次调用；实时推送流不计入。数据不外发。')}</p>
        <Table rows={m.routes} rowKey={(r: any) => r.method + r.path} columns={[
          { key: 'method', label: L('Method', '方法'), render: (r: any) => <span className="tag">{r.method}</span> },
          { key: 'path', label: L('Route', '接口'), render: (r: any) => <code style={{ fontSize: 12 }}>{r.path}</code> },
          { key: 'count', label: L('Calls', '调用'), num: true, render: (r: any) => num(r.count) },
          { key: 'p50_ms', label: 'p50', num: true, render: (r: any) => ms(r.p50_ms) },
          { key: 'p95_ms', label: 'p95', num: true, render: (r: any) => <b>{ms(r.p95_ms)}</b> },
          { key: 'p99_ms', label: 'p99', num: true, render: (r: any) => ms(r.p99_ms) },
          { key: 'max_ms', label: L('Max', '最大'), num: true, render: (r: any) => ms(r.max_ms) },
          { key: 'errors', label: L('Errors', '错误'), num: true, render: (r: any) => r.errors ? <span className="down">{r.errors}</span> : '0' }
        ]} />
      </Panel>
    </>;
  }}</Async>;
}

/* ---------------- Live channels ---------------- */
function wsUrl() {
  const base = API_URL || (typeof window !== 'undefined' ? window.location.origin : '');
  return base.replace(/^http/, 'ws') + '/api/ws';
}
function LiveChannels() {
  const { L } = useApp();
  const q = useApi<any>('/system/live', { refreshMs: 5000 });
  const [test, setTest] = useState<{ state: string; counts: Record<string, number>; last: string; rtt: number | null } | null>(null);
  const sock = useRef<WebSocket | null>(null);
  useEffect(() => () => { if (sock.current) sock.current.close(); }, []);
  const start = () => {
    if (sock.current) { sock.current.close(); sock.current = null; setTest(null); return; }
    const w = new WebSocket(wsUrl(), ['ghn.v1', 'bearer.' + (getToken() || '')]);
    sock.current = w; let sent = 0;
    const st = { state: 'connecting', counts: {} as Record<string, number>, last: '', rtt: null as number | null };
    setTest({ ...st });
    w.onopen = () => { st.state = 'open'; sent = performance.now(); w.send(JSON.stringify({ op: 'ping', id: 1 })); setTest({ ...st }); };
    w.onmessage = (e) => { const m = JSON.parse(String(e.data)); st.counts[m.type] = (st.counts[m.type] || 0) + 1; st.last = m.at; if (m.type === 'pong') st.rtt = Math.round(performance.now() - sent); setTest({ ...st, counts: { ...st.counts } }); };
    w.onclose = () => { st.state = 'closed'; setTest({ ...st }); sock.current = null; };
    w.onerror = () => { st.state = 'error'; setTest({ ...st }); };
  };
  return <div className="grid" style={{ gridTemplateColumns: 'minmax(0,1.3fr) minmax(0,1fr)', alignItems: 'start' }}>
    <Async q={q}>{(s) => <Panel title={L('Live Data Channels', '实时数据通道')}>
      <div className="kpis" style={{ gridTemplateColumns: 'repeat(3, minmax(0,1fr))' }}>
        <Kpi icon={<Radio size={24} />} color="var(--s1)" label="SSE" value={s.sse_clients} sub={<span className="dim">{L('browser sessions', '浏览器会话')}</span>} />
        <Kpi icon={<Plug size={24} />} color="var(--s2)" label="WebSocket" value={s.ws.clients} sub={<span className="dim">{L('of', '上限')} {s.ws.max_clients}</span>} />
        <Kpi icon={<Activity size={24} />} color="var(--s4)" label={L('Messages', '消息')} value={num(s.ws.messages_out)} sub={<span className="dim">{s.ws.opened} {L('opened', '次连接')} · {s.ws.refused} {L('refused', '次拒绝')}</span>} />
      </div>
      <p className="dim" style={{ fontSize: 12.5 }}>{L('Both channels carry the same events: tick (climate and device states every 5 s), alarm, device, irrigation and event. The web pages use Server-Sent Events; SCADA screens, wall displays and other programs can use the WebSocket.', '两个通道推送相同事件：tick（每 5 秒的环境与设备状态）、alarm、device、irrigation、event。网页使用 SSE；SCADA 画面、大屏及其他程序可使用 WebSocket。')}</p>
      <Table rows={s.ws.sessions} rowKey={(r: any, i: number) => r.user + i} empty={L('No WebSocket clients', '无 WebSocket 客户端')} columns={[
        { key: 'user', label: L('User', '用户'), render: (r: any) => <b>{r.user}</b> }, { key: 'since', label: L('Connected', '连接时间'), render: (r: any) => lt(r.since) },
        { key: 'topics', label: L('Topics', '订阅主题'), render: (r: any) => r.topics.map((t: string) => <span key={t} className="tag" style={{ marginRight: 4 }}>{t}</span>) }]} />
    </Panel>}</Async>
    <Panel title={L('WebSocket Interface', 'WebSocket 接口')} right={<Btn size="sm" kind={test ? 'default' : 'primary'} icon={<Plug size={14} />} onClick={start}>{test ? L('Disconnect', '断开') : L('Test connection', '测试连接')}</Btn>}>
      <div style={{ fontSize: 12.5, lineHeight: 1.65 }}>
        <div><b>URL</b> <code>{wsUrl()}</code></div>
        <div><b>{L('Sign-in', '认证')}</b> {L('subprotocols', '子协议')} <code>ghn.v1</code> + <code>bearer.&lt;token&gt;</code> {L('or', '或')} <code>?token=</code></div>
        <div style={{ marginTop: 6 }}><b>{L('Send', '发送')}</b></div>
        <pre style={{ fontSize: 11.5, margin: '4px 0', whiteSpace: 'pre-wrap', background: 'var(--panel-hover)', padding: 8, borderRadius: 6 }}>{'{"op":"subscribe","topics":["tick","alarm"]}\n{"op":"unsubscribe","topics":["tick"]}\n{"op":"ping","id":1}\n{"op":"snapshot"}'}</pre>
        <div><b>{L('Receive', '接收')}</b> <code>{'{"type":"tick","data":{…},"at":"…"}'}</code></div>
      </div>
      {test && <div style={{ marginTop: 10, padding: 10, borderRadius: 8, background: 'var(--panel-hover)', fontSize: 12.5 }}>
        <div className="row" style={{ gap: 8 }}><Pill status={test.state === 'open' ? 'online' : test.state === 'connecting' ? 'pending' : test.state === 'error' ? 'fault' : 'offline'} label={test.state} />{test.rtt !== null && <span>{L('round trip', '往返')} <b>{test.rtt} ms</b></span>}</div>
        <div style={{ marginTop: 6 }}>{Object.keys(test.counts).length ? Object.keys(test.counts).map((k) => <span key={k} className="tag" style={{ marginRight: 4 }}>{k} × {test.counts[k]}</span>) : <span className="dim">{L('Waiting for messages…', '等待消息…')}</span>}</div>
      </div>}
    </Panel>
  </div>;
}

/* ---------------- Settings history ---------------- */
function SettingsHistory() {
  const { L, can, toast } = useApp();
  const [page, setPage] = useState(1); const [key, setKey] = useState('');
  const q = useApi<any>('/settings/changes?pageSize=15&page=' + page + '&key=' + encodeURIComponent(key), { deps: [page, key] });
  const [plan, setPlan] = useState<{ id: number; mode: string; data: any } | null>(null);
  const [busy, setBusy] = useState(false);
  const preview = (id: number, mode: string) => api('/settings/changes/' + id + '/rollback?mode=' + mode).then((d) => setPlan({ id, mode, data: d })).catch((e) => toast(e.message, 'error'));
  const apply = async () => {
    if (!plan) return; setBusy(true);
    try { const r = await api('/settings/changes/' + plan.id + '/rollback', { method: 'POST', body: { mode: plan.mode } }); toast(r.change_id ? L('Settings restored as change #', '已恢复设置，变更号 #') + r.change_id : L('Nothing to change', '无需更改'), 'success'); setPlan(null); q.reload(true); }
    catch (e) { toast((e as Error).message, 'error'); } finally { setBusy(false); }
  };
  const val = (v: any) => v === null || v === undefined ? <span className="muted">{L('(default)', '（默认）')}</span> : <code style={{ fontSize: 11.5, wordBreak: 'break-all' }}>{String(v).length > 60 ? String(v).slice(0, 60) + '…' : String(v)}</code>;
  return <Panel title={<span className="row"><History size={17} />{L('Settings History', '设置变更历史')}</span>} right={<SearchBox value={key} onChange={(v) => { setKey(v); setPage(1); }} placeholder={L('Setting key…', '设置项…')} />}>
    <p className="dim" style={{ marginTop: 0, fontSize: 12.5 }}>{L('Every save of the system settings is kept as a numbered change with the old and new values. Undo puts back the values of one change; Restore puts every setting changed since then back to how it was just before it. A rollback is itself a new change, so it can be undone too.', '每次保存系统设置都会记录为带编号的变更，含旧值与新值。“撤销”恢复该变更前的值；“恢复到此前”将此后改过的所有设置恢复到该变更之前的状态。回滚本身也是一次新变更，同样可撤销。')}</p>
    <Async q={q}>{(d) => <>
      <Table rows={d.rows} empty={L('No changes saved yet', '尚无设置变更')} columns={[
        { key: 'id', label: '#', render: (r: any) => <b>{r.id}</b> },
        { key: 'created_at', label: L('Time', '时间'), render: (r: any) => dt(r.created_at) },
        { key: 'username', label: L('User', '用户'), render: (r: any) => r.username || '—' },
        { key: 'action', label: L('Type', '类型'), render: (r: any) => r.action === 'rollback' ? <Pill status="warning" label={L('Rollback', '回滚') + (r.reverts_id ? ' #' + r.reverts_id : '')} /> : <Pill status="info" label={L('Save', '保存')} /> },
        { key: 'items', label: L('Changes', '变更内容'), render: (r: any) => <div style={{ whiteSpace: 'normal', fontSize: 12.5 }}>{r.items.slice(0, 4).map((i: any) => <div key={i.key}><b>{i.key}</b>: {val(i.old_value)} → {val(i.new_value)}{!i.is_current && <span className="muted"> · {L('now', '当前')} {val(i.current)}</span>}</div>)}{r.items.length > 4 && <div className="muted">+{r.items.length - 4} {L('more', '项')}</div>}{r.note && <div className="dim">{r.note}</div>}</div> },
        { key: 'a', label: '', render: (r: any) => can('settings:write') && <span className="actions" style={{ whiteSpace: 'nowrap' }}>
          <Btn size="sm" icon={<Undo2 size={14} />} onClick={() => preview(r.id, 'change')}>{L('Undo', '撤销')}</Btn>
          <Btn size="sm" icon={<History size={14} />} onClick={() => preview(r.id, 'before')}>{L('Restore', '恢复')}</Btn></span> }
      ]} />
      <Pager page={d.page} pageSize={d.pageSize} total={d.total} onPage={setPage} />
    </>}</Async>
    {plan && <Modal title={(plan.mode === 'before' ? L('Restore settings to before change #', '恢复到变更前 #') : L('Undo change #', '撤销变更 #')) + plan.id} onClose={() => setPlan(null)}
      footer={<><Btn onClick={() => setPlan(null)}>{L('Cancel', '取消')}</Btn><Btn kind="primary" busy={busy} disabled={!plan.data.set.length} onClick={apply}>{L('Apply', '应用')}</Btn></>}>
      {plan.data.set.length ? <Table rows={plan.data.set} rowKey={(r: any) => r.key} columns={[{ key: 'key', label: L('Setting', '设置项'), render: (r: any) => <b>{r.key}</b> }, { key: 'from', label: L('Now', '当前'), render: (r: any) => val(r.from) }, { key: 'to', label: L('After', '应用后'), render: (r: any) => val(r.to) }]} />
        : <Empty>{L('The settings already have these values.', '设置已是这些值。')}</Empty>}
      {plan.data.skipped.length > 0 && <p className="dim" style={{ fontSize: 12.5 }}>{L('Not changed (no longer editable here): ', '未更改（此处不可编辑）：')}{plan.data.skipped.map((s: any) => s.key).join(', ')}</p>}
    </Modal>}
  </Panel>;
}

/* ---------------- API reference ---------------- */
const METHOD_COLOR: Record<string, string> = { get: 'var(--s2)', post: 'var(--s3)', put: 'var(--s5)', patch: 'var(--s5)', delete: 'var(--critical)' };
function ApiReference() {
  const { L } = useApp();
  const q = useApi<any>('/openapi.json');
  const [tag, setTag] = useState('all'); const [search, setSearch] = useState(''); const [limit, setLimit] = useState(60);
  const ops = useMemo(() => {
    const o = q.data; if (!o) return [] as any[];
    const out: any[] = [];
    Object.keys(o.paths).forEach((p) => Object.keys(o.paths[p]).forEach((m) => out.push({ path: p, method: m, ...o.paths[p][m] })));
    return out;
  }, [q.data]);
  const s = search.trim().toLowerCase();
  const shown = ops.filter((o) => (tag === 'all' || o.tags[0] === tag) && (!s || (o.path + ' ' + o.summary + ' ' + (o['x-permission'] || '') + ' ' + o.method).toLowerCase().indexOf(s) >= 0));
  const download = () => { const b = new Blob([JSON.stringify(q.data, null, 2)], { type: 'application/json' }); const a = document.createElement('a'); a.href = URL.createObjectURL(b); a.download = 'openapi.json'; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000); };
  return <Async q={q}>{(o) => <Panel title={L('API Reference', 'API 参考')} right={<>
    <Select value={tag} onChange={(v) => { setTag(v); setLimit(60); }} options={[{ value: 'all', label: L('All modules', '全部模块') + ' (' + o['x-operations'] + ')' }].concat(o.tags.map((t: any) => ({ value: t.name, label: t.name + ' (' + t['x-count'] + ')' })))} />
    <SearchBox value={search} onChange={(v) => { setSearch(v); setLimit(60); }} placeholder={L('Path, word or permission…', '路径、关键词或权限…')} />
    <Btn size="sm" icon={<Download size={14} />} onClick={download}>OpenAPI JSON</Btn></>}>
    <p className="dim" style={{ marginTop: 0, fontSize: 12.5 }}>{o.info.description}</p>
    <div className="dim" style={{ fontSize: 12.5, marginBottom: 8 }}>{L('Showing', '显示')} {Math.min(limit, shown.length)} / {shown.length} · OpenAPI {o.openapi} · {L('version', '版本')} {o.info.version}</div>
    <div>{shown.slice(0, limit).map((op) => <div key={op.method + op.path} style={{ display: 'grid', gridTemplateColumns: '64px minmax(0,1.1fr) minmax(0,1.4fr) 150px', gap: 10, padding: '6px 4px', borderBottom: '1px solid var(--border)', alignItems: 'baseline', fontSize: 12.5 }}>
      <span style={{ fontWeight: 700, color: METHOD_COLOR[op.method], fontSize: 11.5 }}>{op.method.toUpperCase()}</span>
      <code style={{ fontSize: 12, wordBreak: 'break-all' }}>{op.path}</code>
      <span title={op.description || ''}>{op.summary}</span>
      <span>{op['x-permission'] ? <span className="tag">{op['x-permission']}</span> : op.security && op.security.length ? <span className="muted">{L('signed in', '登录即可')}</span> : <span className="tag" style={{ color: 'var(--warning)' }}>{L('public', '公开')}</span>}</span>
    </div>)}</div>
    {shown.length > limit && <div style={{ textAlign: 'center', marginTop: 10 }}><Btn size="sm" onClick={() => setLimit(limit + 100)}>{L('Show more', '显示更多')}</Btn></div>}
    {!shown.length && <Empty>{L('No matching routes', '无匹配接口')}</Empty>}
  </Panel>}</Async>;
}

/* ---------------- Data import ---------------- */
function DataImport() {
  const { L, lang, toast } = useApp();
  const tq = useApi<any>('/import/targets');
  const [target, setTarget] = useState('materials'); const [mode, setMode] = useState('create');
  const [file, setFile] = useState<{ name: string; b64: string } | null>(null);
  const [prev, setPrev] = useState<any>(null); const [result, setResult] = useState<any>(null); const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const pick = (f: File | undefined) => {
    if (!f) return;
    const rd = new FileReader();
    rd.onload = () => { setFile({ name: f.name, b64: String(rd.result).split(',')[1] || '' }); setPrev(null); setResult(null); };
    rd.readAsDataURL(f);
  };
  const send = async (path: string) => {
    if (!file) return; setBusy(true);
    try {
      const r = await api(path, { method: 'POST', body: { target, mode, file: file.b64, filename: file.name } });
      if (path === '/import/preview') { setPrev(r); setResult(null); } else { setResult(r); toast(L('Import finished', '导入完成'), r.counts.failed ? 'error' : 'success'); setPrev(null); }
    } catch (e) { toast((e as Error).message, 'error'); } finally { setBusy(false); }
  };
  return <Async q={tq}>{(t) => {
    const info = t.targets.find((x: any) => x.key === target) || t.targets[0];
    const template = () => {
      const cols = info.fields.map((f: any) => f.lookup || f.name);
      const b = new Blob(['﻿' + cols.join(',') + '\n'], { type: 'text/csv' }); const a = document.createElement('a'); a.href = URL.createObjectURL(b); a.download = info.key + '-template.csv'; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    };
    const ACTION: Record<string, [string, string, string]> = { create: ['info', 'New', '新增'], update: ['warning', 'Update', '更新'], skip: ['neutral', 'Exists, skipped', '已存在，跳过'], error: ['critical', 'Error', '错误'] };
    return <div className="grid" style={{ gridTemplateColumns: 'minmax(0,1fr) minmax(0,1.6fr)', alignItems: 'start' }}>
      <Panel title={L('Import from a File', '从文件导入')}>
        <div style={{ display: 'grid', gap: 10, fontSize: 13 }}>
          <label>{L('What to import', '导入内容')}<Select value={target} onChange={(v) => { setTarget(v); setPrev(null); setResult(null); }} options={t.targets.map((x: any) => ({ value: x.key, label: (lang === 'zh' ? x.zh : x.en) + (x.allowed ? '' : ' — ' + L('no permission', '无权限')) }))} style={{ width: '100%' }} /></label>
          {info.match && <label>{L('Existing codes', '已存在的编码')}<Select value={mode} onChange={(v) => { setMode(v); setPrev(null); }} options={[{ value: 'create', label: L('Skip them (add new records only)', '跳过（仅新增）') }, { value: 'upsert', label: L('Update them with the file', '用文件内容更新') }]} style={{ width: '100%' }} /></label>}
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <input ref={inputRef} type="file" accept=".csv,.xlsx,.xls,.txt,.json,.xml" style={{ display: 'none' }} onChange={(e) => pick(e.target.files ? e.target.files[0] : undefined)} />
            <Btn icon={<Download size={14} style={{ transform: 'rotate(180deg)' }} />} onClick={() => inputRef.current && inputRef.current.click()}>{file ? file.name : L('Choose CSV, XLSX, JSON or XML…', '选择 CSV、XLSX、JSON 或 XML…')}</Btn>
            <Btn size="sm" icon={<Download size={14} />} onClick={template}>{L('Template', '模板')}</Btn>
          </div>
          <div className="row" style={{ gap: 8 }}>
            <Btn kind="primary" busy={busy} disabled={!file} onClick={() => send('/import/preview')}>{L('Check file', '检查文件')}</Btn>
            <Btn kind="accent" busy={busy} disabled={!prev || !prev.allowed || prev.missing.length > 0 || prev.counts.create + prev.counts.update === 0} onClick={() => send('/import/run')}>{L('Import', '导入')}{prev ? ' ' + (prev.counts.create + prev.counts.update) : ''}</Btn>
          </div>
        </div>
        <div className="dim" style={{ fontSize: 12.5, marginTop: 12 }}>
          <b>{L('Columns', '列')}:</b> {info.fields.map((f: any) => <span key={f.name} className="tag" style={{ margin: '0 4px 4px 0', fontWeight: f.required ? 700 : 400 }}>{f.lookup ? f.lookup : f.name}{f.required ? ' *' : ''}</span>)}
          <p>{info.key === 'sensor_readings'
            ? L('Each row is one reading of a registered sensor: device_code, metric, value, unit, recorded_at (YYYY-MM-DD HH:MM). Imported readings are stored as source "imported", never shown as live measurements.', '每行为已登记传感器的一次读数：device_code、metric、value、unit、recorded_at（YYYY-MM-DD HH:MM）。导入的读数来源标记为“imported”，不会作为实时测量显示。')
            : L('First row: column names. * = required. Columns ending in _code are looked up (e.g. category_code → the category with that code). Each row is saved through the same checks, permissions and audit log as a record entered on screen. At most ' + t.max_rows + ' rows and ' + t.max_mb + ' MB per file.', '首行为列名，* 为必填。以 _code 结尾的列按编码查找（如 category_code → 对应编码的类别）。每行按与界面录入相同的校验、权限与审计日志保存。每个文件最多 ' + t.max_rows + ' 行、' + t.max_mb + ' MB。')}</p>
        </div>
      </Panel>
      <div>
        {prev && <Panel title={L('Check Result', '检查结果')} right={<span className="dim" style={{ fontSize: 12.5 }}>{prev.total} {L('rows', '行')}</span>}>
          <div className="row" style={{ gap: 6, flexWrap: 'wrap', marginBottom: 8 }}>{Object.keys(prev.counts).map((k) => prev.counts[k] ? <Pill key={k} status={ACTION[k][0]} label={L(ACTION[k][1], ACTION[k][2]) + ' ' + prev.counts[k]} /> : null)}</div>
          {!prev.allowed && <p className="down" style={{ fontSize: 12.5 }}>{L('You may check this file but not import it (missing permission ' + info.perm + ').', '可检查但无权导入（缺少权限 ' + info.perm + '）。')}</p>}
          {prev.missing.length > 0 && <p className="down" style={{ fontSize: 12.5 }}>{L('Required column missing: ', '缺少必填列：')}{prev.missing.join(', ')}</p>}
          <p className="dim" style={{ fontSize: 12.5 }}>{prev.columns.map((c: any) => c.column + ' → ' + c.field + (c.via === 'code' ? ' (' + L('by code', '按编码') + ')' : '')).join(' · ')}{prev.ignored.length > 0 && <> · <span className="muted">{L('ignored', '忽略')}: {prev.ignored.join(', ')}</span></>}</p>
          <Table rows={prev.rows} rowKey={(r: any) => r.row} columns={[
            { key: 'row', label: L('Row', '行'), num: true },
            { key: 'action', label: L('Result', '结果'), render: (r: any) => <Pill status={ACTION[r.action][0]} label={L(ACTION[r.action][1], ACTION[r.action][2])} /> },
            { key: 'data', label: L('Values', '值'), render: (r: any) => <span style={{ whiteSpace: 'normal', fontSize: 12 }}>{Object.keys(r.data).slice(0, 6).map((k) => k + ': ' + r.data[k]).join(' · ')}</span> },
            { key: 'errors', label: L('Problems', '问题'), render: (r: any) => r.errors.length ? <span className="down" style={{ whiteSpace: 'normal', fontSize: 12 }}>{r.errors.join('; ')}</span> : '' }]} />
          {prev.total > prev.rows.length && <p className="dim" style={{ fontSize: 12 }}>{L('First 200 rows shown.', '仅显示前 200 行。')}</p>}
        </Panel>}
        {result && <Panel title={L('Import Result', '导入结果')}>
          <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
            <Pill status="good" label={L('Created', '新增') + ' ' + result.counts.created} /><Pill status="warning" label={L('Updated', '更新') + ' ' + result.counts.updated} />
            <Pill status="neutral" label={L('Skipped', '跳过') + ' ' + result.counts.skipped} /><Pill status={result.counts.failed ? 'critical' : 'neutral'} label={L('Failed', '失败') + ' ' + result.counts.failed} />
          </div>
          {result.failures.length > 0 && <Table rows={result.failures} rowKey={(r: any) => r.row} columns={[{ key: 'row', label: L('Row', '行'), num: true }, { key: 'message', label: L('Reason', '原因'), render: (r: any) => <span style={{ whiteSpace: 'normal' }}>{r.message}</span> }]} />}
        </Panel>}
        {!prev && !result && <Panel title={L('Check Result', '检查结果')}><Empty>{L('Choose a file and press Check file. Nothing is saved until you press Import.', '选择文件后点击“检查文件”。点击“导入”前不会保存任何数据。')}</Empty></Panel>}
      </div>
    </div>;
  }}</Async>;
}

/** Settings → Platform. */
export function PlatformTab() {
  const { L } = useApp();
  const [sub, setSub] = useState('performance');
  return <>
    <Tabs value={sub} onChange={setSub} tabs={[{ key: 'performance', label: L('Performance', '性能') }, { key: 'live', label: L('Live Channels', '实时通道') }, { key: 'history', label: L('Settings History', '设置历史') }, { key: 'import', label: L('Data Import', '数据导入') }, { key: 'api', label: L('API Reference', 'API 参考') }]} />
    {sub === 'performance' && <Performance />}
    {sub === 'live' && <LiveChannels />}
    {sub === 'history' && <SettingsHistory />}
    {sub === 'import' && <DataImport />}
    {sub === 'api' && <ApiReference />}
  </>;
}

/* ---------------- Sensor health (Equipment page) ---------------- */
const FAULT_LABEL: Record<string, [string, string]> = { stuck: ['Stuck', '卡值'], spike: ['Spike', '跳变'], noise: ['Noisy', '噪声'], peer: ['Disagrees', '不一致'] };
export function SensorHealthPanel() {
  const { L, lang, can, toast } = useApp();
  const q = useApi<any>('/sensors/health', { refreshMs: 30000 });
  const [showAll, setShowAll] = useState(false);
  const [testDev, setTestDev] = useState(''); const [testFault, setTestFault] = useState('stuck');
  const setFault = (id: any, fault: string) => api('/simulation/devices/' + id + '/fault', { method: 'POST', body: { fault } }).then(() => { toast(fault === 'none' ? L('Test fault removed', '已移除测试故障') : L('Test fault set; detection needs a few minutes of readings', '已设置测试故障；检测需要几分钟的读数'), 'success'); q.reload(true); }).catch((e) => toast(e.message, 'error'));
  return <Async q={q}>{(h) => {
    const rows = showAll ? h.series : h.series.filter((r: any) => r.status !== 'ok');
    const sensors = Array.from(new Set(h.series.map((r: any) => r.device_id + '|' + r.device_code))) as string[];
    return <Panel title={<span className="row"><Thermometer size={17} />{L('Sensor Health', '传感器健康')}</span>} style={{ marginTop: 16 }} right={<>
      <span className="dim" style={{ fontSize: 12 }}>{L('Checked', '检查于')} {lt(h.evaluated_at)}</span>
      <Btn size="sm" onClick={() => setShowAll(!showAll)}>{showAll ? L('Problems only', '仅显示问题') : L('All series', '全部序列')}</Btn></>}>
      <div className="row" style={{ gap: 18, flexWrap: 'wrap', fontSize: 13, marginBottom: 8 }}>
        <span><CheckCircle2 size={14} color="var(--good)" style={{ verticalAlign: -2 }} /> <b>{h.summary.ok}</b> {L('series healthy', '个序列正常')}</span>
        <span><AlertTriangle size={14} color={h.summary.faulty_series ? 'var(--critical)' : 'var(--text-3)'} style={{ verticalAlign: -2 }} /> <b>{h.summary.faulty_series}</b> {L('with a fault', '个有故障')}</span>
        {Object.keys(FAULT_LABEL).map((k) => h.summary.by_type[k] ? <span key={k} className="tag">{L(FAULT_LABEL[k][0], FAULT_LABEL[k][1])} × {h.summary.by_type[k]}</span> : null)}
        <span className="dim">{h.summary.learning} {L('learning', '学习中')} · {h.summary.out_of_range} {L('out of range', '超出有效范围')} · {h.devices.offline} {L('offline', '离线')}</span>
      </div>
      {h.faults.length > 0 && <div style={{ marginBottom: 10 }}>{h.faults.map((f: any, i: number) => <div key={i} style={{ padding: '6px 0', borderBottom: '1px solid var(--border)', fontSize: 12.5 }}>
        <Pill status="minor" label={L(FAULT_LABEL[f.type][0], FAULT_LABEL[f.type][1])} /> <b>{lang === 'zh' ? f.message_zh : f.message_en}</b>
        <div className="dim" style={{ marginTop: 2 }}>{lang === 'zh' ? f.advice_zh : f.advice_en} · {L('since', '自')} {lt(f.since)}</div></div>)}</div>}
      <Table rows={rows} rowKey={(r: any) => r.device_id + r.metric} empty={L('All sensors look healthy', '所有传感器正常')} columns={[
        { key: 'device_code', label: L('Sensor', '传感器'), render: (r: any) => <b>{r.device_code}</b> }, { key: 'greenhouse_code', label: L('Greenhouse', '温室'), render: (r: any) => r.greenhouse_code || '—' },
        { key: 'metric', label: L('Metric', '指标') }, { key: 'readings', label: L('Readings (15 min)', '读数（15 分钟）'), num: true },
        { key: 'last', label: L('Last', '最新'), num: true, render: (r: any) => r.last === null ? '—' : num(r.last, 2) + ' ' + r.unit },
        { key: 'mean_10min', label: L('10-min mean', '10 分钟均值'), num: true, render: (r: any) => r.mean_10min === null ? '—' : num(r.mean_10min, 2) },
        { key: 'median_step', label: L('Typical step', '典型变化'), num: true, render: (r: any) => r.median_step === null ? '—' : num(r.median_step, 3) },
        { key: 'status', label: L('Status', '状态'), render: (r: any) => r.status === 'fault' ? <span className="row" style={{ gap: 4 }}>{r.faults.map((f: string) => <Pill key={f} status="minor" label={L(FAULT_LABEL[f][0], FAULT_LABEL[f][1])} />)}</span> : r.status === 'learning' ? <Pill status="pending" label={L('Learning', '学习中')} /> : <Pill status="ok" label={L('OK', '正常')} /> }
      ]} />
      <p className="dim" style={{ fontSize: 12, marginBottom: 0 }}>{L('Every reading is checked over the last 15 minutes: a value frozen for 8+ minutes (stuck), a jump larger than the greenhouse can change (spike), large reading-to-reading scatter (noisy), and 10-minute means that differ from the other sensors of the same metric in the greenhouse (disagrees). A fault opens a minor alarm that clears itself when the sensor recovers. Out-of-range values and offline devices are handled by the valid ranges and the communication watchdog.', '每个读数按最近 15 分钟检查：数值冻结 8 分钟以上（卡值）、超出温室可能变化的跳变（跳变）、相邻读数离散过大（噪声）、10 分钟均值与同温室同指标其他传感器不一致（不一致）。故障会产生次要报警，传感器恢复后自动清除。超范围值与离线设备由有效范围和通信看门狗处理。')}</p>
      {can('devices:write') && sensors.length > 0 && <div className="row" style={{ gap: 8, marginTop: 10, flexWrap: 'wrap', fontSize: 12.5 }}>
        <span className="dim">{L('Simulator test fault:', '仿真测试故障：')}</span>
        <Select value={testDev} onChange={setTestDev} options={[{ value: '', label: L('Sensor…', '传感器…') }].concat(sensors.map((s) => ({ value: s.split('|')[0], label: s.split('|')[1] })))} />
        <Select value={testFault} onChange={setTestFault} options={['stuck', 'drift', 'spike', 'noise', 'none'].map((f) => ({ value: f, label: f === 'none' ? L('Remove', '移除') : f }))} />
        <Btn size="sm" disabled={!testDev} onClick={() => setFault(testDev, testFault)}>{L('Apply', '应用')}</Btn>
        {h.test_faults.length > 0 && <span className="dim">{L('Active:', '当前：')} {h.test_faults.map((t: any) => { const s = sensors.find((x) => x.split('|')[0] === String(t.device_id)); return (s ? s.split('|')[1] : t.device_id) + ' ' + t.fault; }).join(', ')}</span>}
      </div>}
    </Panel>;
  }}</Async>;
}
