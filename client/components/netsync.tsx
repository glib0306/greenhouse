import React, { useState } from 'react';
import { Lock, Download, RefreshCw, Smartphone, GitMerge, ListOrdered, ShieldCheck, CheckCircle2, XCircle } from 'lucide-react';
import { useApp } from '../lib/app';
import { api, useApi, API_URL } from '../lib/api';
import { num, dt } from '../lib/format';
import { Panel, Kpi, Async, Pill, Btn, Table, Select, Modal } from './ui';
import { ReplicationSection } from './replication';

/** HTTPS on the local network: status, addresses, CA certificate download and renewal (server/src/lib/tls.js). */
function HttpsPanel() {
  const { L, can, toast } = useApp();
  const q = useApi<any>('/tls/info');
  const [busy, setBusy] = useState(false);
  const caUrl = (API_URL || (typeof window !== 'undefined' ? window.location.origin : '')) + '/api/tls/ca.crt';
  return (
    <Panel title={<span className="row"><Lock size={17} />{L('HTTPS on the local network', '局域网 HTTPS')}</span>} right={<>
      <a className="btn sm" href={caUrl} download="greenhouse-iims-ca.crt"><Download size={14} />{L('Download CA certificate', '下载 CA 证书')}</a>
      {can('settings:write') && <Btn size="sm" busy={busy} icon={<RefreshCw size={14} />} onClick={async () => { setBusy(true); try { await api('/tls/renew', { method: 'POST' }); toast(L('Server certificate renewed', '服务器证书已更新'), 'success'); q.reload(); } catch (e) { toast((e as Error).message, 'error'); } finally { setBusy(false); } }}>{L('Renew certificate', '更新证书')}</Btn>}
    </>}>
      <Async q={q}>{(t) => <>
        <div className="row wrap" style={{ gap: 10, marginBottom: 10 }}>
          {t.listening ? <Pill status="good" label={L('HTTPS listening on port ', 'HTTPS 监听端口 ') + t.https_port} /> : <Pill status="critical" label={t.enabled ? L('HTTPS not running', 'HTTPS 未运行') : L('HTTPS switched off (GHN_HTTPS=off)', 'HTTPS 已关闭 (GHN_HTTPS=off)')} />}
          {t.error && <span className="down">{t.error}</span>}
          <Pill status={t.http_lan ? 'warning' : 'good'} label={t.http_lan ? L('Plain HTTP also open to the network (port ', '普通 HTTP 也对网络开放（端口 ') + t.http_port + ')' : L('Plain HTTP only on this PC', '普通 HTTP 仅限本机')} />
        </div>
        <dl className="kv">
          <dt>{L('Addresses', '访问地址')}</dt><dd>{t.urls.length ? t.urls.map((u: string) => <div key={u}><code>{u}</code></div>) : '—'}</dd>
          <dt>{L('CA fingerprint (SHA-256)', 'CA 指纹 (SHA-256)')}</dt><dd><code style={{ fontSize: 11.5, wordBreak: 'break-all' }}>{t.ca ? t.ca.fingerprint_sha256 : '—'}</code></dd>
          <dt>{L('CA valid until', 'CA 有效期至')}</dt><dd>{t.ca ? t.ca.not_after : '—'}</dd>
          <dt>{L('Server certificate', '服务器证书')}</dt><dd>{t.server ? L('valid until ', '有效期至 ') + t.server.not_after + ' · ' + L('issued ', '签发于 ') + dt(t.server.issued_at) : '—'}</dd>
        </dl>
        <h4 style={{ margin: '14px 0 6px' }}>{L('Set up each client once', '每台客户端只需设置一次')}</h4>
        <ol className="dim" style={{ margin: 0, paddingLeft: 18, fontSize: 13, lineHeight: 1.65 }}>
          <li>{L('Download the CA certificate above and compare its fingerprint with the one shown here.', '下载上方的 CA 证书，并核对其指纹与此处显示的一致。')}</li>
          <li>{L('Windows: double-click the file → Install Certificate → Local Machine → "Trusted Root Certification Authorities". Android: Settings → Security → Encryption & credentials → Install a certificate → CA certificate.', 'Windows：双击文件 → 安装证书 → 本地计算机 → "受信任的根证书颁发机构"。Android：设置 → 安全 → 加密与凭据 → 安装证书 → CA 证书。')}</li>
          <li>{L('Open one of the https:// addresses. The certificate is renewed automatically when this PC gets a new network address; clients keep trusting it.', '打开上面任一 https:// 地址。本机网络地址变化时证书会自动更新，客户端无需重新设置。')}</li>
          <li>{L('When every client uses HTTPS, set GHN_HTTP_LAN=off in config.env so plain HTTP answers only on this PC. Field devices that post readings over HTTP need HTTPS first.', '所有客户端都改用 HTTPS 后，可在 config.env 中设置 GHN_HTTP_LAN=off，使普通 HTTP 仅限本机访问。通过 HTTP 上报数据的现场设备需先改用 HTTPS。')}</li>
        </ol>
      </>}</Async>
    </Panel>
  );
}

function ConflictView({ c, onClose, onDone }: { c: any; onClose: () => void; onDone: () => void }) {
  const { L, toast } = useApp();
  const [note, setNote] = useState(''); const [busy, setBusy] = useState('');
  const keys = Object.keys(c.payload || {});
  const resolve = async (action: string) => {
    setBusy(action);
    try { await api('/sync/conflicts/' + c.id + '/resolve', { method: 'POST', body: { action, note } }); toast(action === 'apply' ? L('Device change applied', '已采用设备上的修改') : L('Server version kept', '已保留服务器版本'), 'success'); onDone(); onClose(); }
    catch (e) { toast((e as Error).message, 'error'); } finally { setBusy(''); }
  };
  return (
    <Modal wide title={L('Sync conflict #', '同步冲突 #') + c.id + ' · ' + c.tbl + ' #' + c.row_id} onClose={onClose} footer={c.status === 'open' ? <>
      <Btn busy={busy === 'discard'} icon={<XCircle size={15} />} onClick={() => resolve('discard')}>{L('Keep server version', '保留服务器版本')}</Btn>
      <Btn kind="primary" busy={busy === 'apply'} icon={<CheckCircle2 size={15} />} onClick={() => resolve('apply')}>{L('Apply device change', '采用设备修改')}</Btn></> : undefined}>
      <p className="dim" style={{ marginTop: 0 }}>{c.device_name} ({c.username || '—'}) · {c.method} {c.path} · {L('device saw version ', '设备所见版本 ')}{c.base_seq}, {L('server changed at ', '服务器修改于版本 ')}{c.server_seq} · {dt(c.created_at)}</p>
      <Table rows={keys.map((k) => ({ k, dev: c.payload[k], srv: c.server_row ? c.server_row[k] : undefined }))} rowKey={(r: any) => r.k} columns={[
        { key: 'k', label: L('Field', '字段'), render: (r: any) => <b>{r.k}</b> },
        { key: 'dev', label: L('Device wants', '设备修改为'), render: (r: any) => String(r.dev === null ? '—' : r.dev) },
        { key: 'srv', label: L('Server version (at the conflict)', '服务器版本（冲突时）'), render: (r: any) => <span className={String(r.srv) !== String(r.dev) ? 'down' : ''}>{r.srv === undefined || r.srv === null ? '—' : String(r.srv)}</span> }
      ]} />
      {c.status === 'open' ? <div className="field mt"><label>{L('Note (optional)', '备注（可选）')}</label><input className="input" value={note} onChange={(e) => setNote(e.target.value)} /></div>
        : <p className="mt"><Pill status={c.status === 'applied' ? 'good' : 'neutral'} label={c.status === 'applied' ? L('Device change applied', '已采用设备修改') : L('Server version kept', '已保留服务器版本')} /> {c.note}</p>}
      <p className="dim" style={{ fontSize: 12.5 }}>{L('Applying runs the device change now through the normal checks, under your account.', '采用后，设备修改会以您的账户、经过正常校验立即执行。')}</p>
    </Modal>
  );
}

/** Offline synchronisation administration (server/src/routes/sync.js). */
function SyncPanel() {
  const { L, can, toast } = useApp();
  const [tick, setTick] = useState(0); const [cst, setCst] = useState('open'); const [open, setOpen] = useState<any>(null);
  const st = useApi<any>('/sync/status', { deps: [tick] });
  const cf = useApi<any>('/sync/conflicts?status=' + cst, { deps: [tick] });
  const w = can('settings:write');
  const changed = () => setTick((x) => x + 1);
  const setStatus = async (d: any, status: string) => { try { await api('/sync/devices/' + d.id + '/status', { method: 'POST', body: { status } }); changed(); } catch (e) { toast((e as Error).message, 'error'); } };
  return (
    <Async q={st}>{(s) => <>
      <div className="kpis">
        <Kpi icon={<ListOrdered size={22} />} color="var(--s2)" label={L('Change-log version', '变更日志版本')} value={num(s.seq)} sub={<span className="muted">{num(s.changes_24h)} {L('changes in 24 h', '条变更 / 24 小时')}</span>} />
        <Kpi icon={<Smartphone size={22} />} color="var(--s5)" label={L('Devices', '设备')} value={s.devices.filter((d: any) => d.status === 'active').length} sub={<span className="muted">{s.devices.length} {L('registered', '已注册')}</span>} />
        <Kpi icon={<GitMerge size={22} />} color={s.open_conflicts ? 'var(--warning)' : 'var(--good)'} label={L('Open conflicts', '未处理冲突')} value={s.open_conflicts} />
        <Kpi icon={<ShieldCheck size={22} />} color="var(--s1)" label={L('Protocol', '协议版本')} value={'v' + s.protocol} sub={<span className="muted">{L('log kept ', '日志保留 ')}{s.retention_days} {L('days', '天')}</span>} />
      </div>
      <div className="grid" style={{ gridTemplateColumns: 'minmax(0,1.3fr) minmax(0,1fr)', alignItems: 'start' }}>
        <Panel title={<span className="row"><Smartphone size={17} />{L('Devices', '同步设备')}</span>}>
          <div className="table-wrap"><Table rows={s.devices} empty={L('No device has synced yet. A field device registers itself the first time it signs in.', '尚无设备同步。现场设备首次登录时会自动注册。')} columns={[
            { key: 'name', label: L('Device', '设备'), render: (d: any) => <span><b>{d.name}</b><br /><span className="dim" style={{ fontSize: 11.5 }}>{d.platform} · {d.app_version || '—'} · <code>{String(d.device_uid).slice(0, 12)}…</code></span></span> },
            { key: 'username', label: L('Last user', '最近用户'), render: (d: any) => d.username || '—' }, { key: 'last_seen', label: L('Last seen', '最近同步'), render: (d: any) => dt(d.last_seen) },
            { key: 'last_seq', label: L('At version', '已同步至'), num: true }, { key: 'open_conflicts', label: L('Conflicts', '冲突'), num: true, render: (d: any) => Number(d.open_conflicts) ? <span className="down">{d.open_conflicts}</span> : '0' },
            { key: 'status', label: L('Status', '状态'), render: (d: any) => <Pill status={d.status === 'active' ? 'active' : 'critical'} label={d.status === 'active' ? L('Active', '启用') : L('Revoked', '已吊销')} /> },
            { key: 'a', label: '', render: (d: any) => w && (d.status === 'active' ? <Btn size="sm" kind="danger" onClick={() => setStatus(d, 'revoked')}>{L('Revoke', '吊销')}</Btn> : <Btn size="sm" onClick={() => setStatus(d, 'active')}>{L('Re-activate', '恢复')}</Btn>) }
          ]} /></div>
        </Panel>
        <Panel title={<span className="row"><GitMerge size={17} />{L('Conflicts', '同步冲突')}</span>} right={<Select value={cst} onChange={setCst} options={[{ value: 'open', label: L('Open', '未处理') }, { value: 'all', label: L('All', '全部') }]} />}>
          <Async q={cf}>{(c) => <div className="table-wrap"><Table rows={c.rows} onRowClick={(r: any) => setOpen(r)} empty={L('No conflicts', '没有冲突')} columns={[
            { key: 'id', label: '#', render: (r: any) => <b>{r.id}</b> }, { key: 'tbl', label: L('Record', '记录'), render: (r: any) => r.tbl + ' #' + r.row_id },
            { key: 'device_name', label: L('Device', '设备') }, { key: 'created_at', label: L('When', '时间'), render: (r: any) => dt(r.created_at) },
            { key: 'status', label: L('Status', '状态'), render: (r: any) => <Pill status={r.status === 'open' ? 'warning' : r.status === 'applied' ? 'good' : 'neutral'} label={r.status === 'open' ? L('Open', '未处理') : r.status === 'applied' ? L('Applied', '已采用') : L('Discarded', '已丢弃')} /> }
          ]} /></div>}</Async>
        </Panel>
      </div>
      <div className="grid mt" style={{ gridTemplateColumns: 'minmax(0,1.3fr) minmax(0,1fr)', alignItems: 'start' }}>
        <Panel title={L('Sync log', '同步日志')}>
          <div className="table-wrap" style={{ maxHeight: 360, overflow: 'auto' }}><Table rows={s.logs} empty={L('Nothing synced yet', '尚无同步记录')} columns={[
            { key: 'created_at', label: L('Time', '时间'), render: (r: any) => dt(r.created_at) }, { key: 'site_code', label: L('Device', '设备'), render: (r: any) => <code style={{ fontSize: 11.5 }}>{String(r.site_code).slice(0, 12)}</code> },
            { key: 'direction', label: L('Direction', '方向') }, { key: 'entity', label: L('What', '内容') }, { key: 'records', label: L('Records', '条数'), num: true },
            { key: 'status', label: L('Result', '结果'), render: (r: any) => <Pill status={r.status === 'ok' ? 'good' : 'warning'} label={r.status} /> }, { key: 'message', label: '', render: (r: any) => <span className="dim">{r.message || ''}</span> }
          ]} /></div>
        </Panel>
        <Panel title={L('What devices receive and send', '设备接收与上传的内容')}>
          <p className="dim" style={{ marginTop: 0, fontSize: 12.5 }}>{L('Devices download these tables (only those the signed-in user may read; hidden columns are never sent). Changes made offline are sent back as the operations on the right and pass the same checks as online. Equipment commands are never synced.', '设备下载以下数据表（仅限登录用户有权读取的表；隐藏字段不会发送）。离线修改以右侧的操作上传，并经过与在线时相同的校验。设备控制命令永不同步。')}</p>
          <div className="row wrap" style={{ gap: 6, marginBottom: 10 }}>{s.tables.map((t: any) => <span key={t.table} className="tag" title={t.perm + (t.hidden.length ? ' · ' + L('hidden: ', '隐藏：') + t.hidden.join(', ') : '')}>{t.table}{t.hidden.length ? ' *' : ''}</span>)}</div>
          {s.push_routes.map((p: any) => <div key={p.method + p.path} style={{ fontSize: 12.5 }}><code>{p.method} {p.path}</code> <span className="dim">→ {p.table}</span></div>)}
        </Panel>
      </div>
      {open && <ConflictView c={open} onClose={() => setOpen(null)} onDone={changed} />}
    </>}</Async>
  );
}

export function NetworkSyncTab() {
  return <><HttpsPanel /><div className="mt"><SyncPanel /></div><div className="mt"><ReplicationSection /></div></>;
}
