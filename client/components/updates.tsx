import React, { useState } from 'react';
import { PackageCheck, ShieldCheck, ShieldAlert, KeyRound, Download, RefreshCw } from 'lucide-react';
import { useApp } from '../lib/app';
import { api, useApi } from '../lib/api';
import { num, dt } from '../lib/format';
import { Panel, Async, Pill, Btn, Table, Empty } from './ui';

/** Signed offline software updates (server/src/lib/updates.js): found on USB drives or in data/update-inbox. */
export function UpdatesPanel() {
  const { L, can, toast } = useApp();
  const [tick, setTick] = useState(0); const [path, setPath] = useState(''); const [busy, setBusy] = useState('');
  const [name, setName] = useState(''); const [pem, setPem] = useState(''); const [checked, setChecked] = useState<any>(null);
  const q = useApi<any>(can('system:backup') ? '/system/updates' : null, { deps: [tick] });
  if (!can('system:backup')) return null;
  const reload = () => setTick((x) => x + 1);
  const install = async (u: any, launch: boolean) => {
    setBusy(u.manifest + launch);
    try {
      const r = await api<any>('/system/updates/install', { method: 'POST', body: { path: u.manifest, launch } });
      toast(r.launched ? L('Installer started: follow its steps; the application will close.', '安装程序已启动：请按提示操作，应用将关闭。') : L('Installer copied and verified: ', '安装程序已复制并验证：') + r.installer, 'success');
    } catch (e) { toast((e as Error).message, 'error'); } finally { setBusy(''); }
  };
  const row = (u: any, k: string) => <div key={k} className="tile" style={{ marginBottom: 8 }}>
    <div className="row wrap" style={{ gap: 8 }}>
      <b>{u.product || L('Update', '更新')} {u.version || '?'}</b>
      {u.ok ? <Pill status="good" label={L('Signature and files verified', '签名与文件已验证')} /> : <Pill status="critical" label={L('Not verified', '未通过验证')} />}
      {u.ok && (u.newer ? <Pill status="info" label={L('Newer than ', '比当前版本新：') + u.current_version} /> : <Pill status="neutral" label={L('Not newer than ', '不比当前版本新：') + u.current_version} />)}
      {u.publisher && <span className="dim row" style={{ gap: 4 }}><ShieldCheck size={14} />{u.publisher}</span>}
    </div>
    <div className="dim" style={{ fontSize: 12, marginTop: 4 }}><code>{u.manifest}</code>{u.created ? ' · ' + dt(u.created) : ''}</div>
    {u.notes && <p style={{ margin: '6px 0 0', fontSize: 13 }}>{u.notes}</p>}
    {u.files && u.files.length > 0 && <div style={{ fontSize: 12.5, marginTop: 6 }}>{u.files.map((f: any) => <div key={f.name}>{f.ok ? '✓' : '✗'} {f.name} <span className="dim">{num(f.size / 1048576, 1)} MB{f.problem ? ' · ' + f.problem : ''}</span></div>)}</div>}
    {u.problems && u.problems.length > 0 && <div className="down" style={{ fontSize: 12.5, marginTop: 6 }}>{u.problems.map((p: string, i: number) => <div key={i}><ShieldAlert size={13} style={{ verticalAlign: -2 }} /> {p}</div>)}</div>}
    {u.ok && u.installer && <div className="row mt" style={{ gap: 8 }}>
      <Btn size="sm" busy={busy === u.manifest + 'false'} icon={<Download size={14} />} onClick={() => install(u, false)}>{L('Copy and verify', '复制并验证')}</Btn>
      {q.data && q.data.desktop && <Btn size="sm" kind="primary" busy={busy === u.manifest + 'true'} icon={<PackageCheck size={14} />} onClick={() => install(u, true)}>{L('Install', '安装')}</Btn>}
    </div>}
  </div>;
  return (
    <Panel title={<span className="row"><PackageCheck size={17} />{L('Software updates', '软件更新')}</span>} right={<Btn size="sm" icon={<RefreshCw size={14} />} onClick={reload}>{L('Look again', '重新查找')}</Btn>}>
      <Async q={q}>{(d) => <>
        <p className="dim" style={{ marginTop: 0, fontSize: 12.5 }}>{L('Installed version ', '当前版本 ')}<b>{d.current_version}</b>. {L('Put the installer and its RELEASE-MANIFEST.json on a USB stick (root, \\updates or \\ghn-updates) or in data\\update-inbox. Only updates signed with a trusted release key, with every file unchanged, can be installed.', '请将安装程序及其 RELEASE-MANIFEST.json 放在 U 盘（根目录、\\updates 或 \\ghn-updates）或 data\\update-inbox 中。只有使用受信任发布密钥签名、且所有文件未被改动的更新才能安装。')}</p>
        {d.updates.length ? d.updates.map((u: any, i: number) => row(u, String(i))) : <Empty>{L('No update found', '未找到更新')}</Empty>}
        <div className="row mt" style={{ gap: 6 }}>
          <input className="input" style={{ flex: 1 }} placeholder={L('…or the full path of a RELEASE-MANIFEST.json', '……或 RELEASE-MANIFEST.json 的完整路径')} value={path} onChange={(e) => setPath(e.target.value)} />
          <Btn size="sm" disabled={!path.trim()} onClick={async () => { try { setChecked(await api<any>('/system/updates/check', { method: 'POST', body: { path: path.trim() } })); } catch (e) { toast((e as Error).message, 'error'); } }}>{L('Check', '检查')}</Btn>
        </div>
        {checked && <div className="mt">{row(checked, 'checked')}</div>}
        <h4 style={{ margin: '14px 0 6px' }} className="row"><KeyRound size={15} />{L('Trusted release keys', '受信任的发布密钥')}</h4>
        <Table rows={d.release_keys} empty={L('None yet: no update can be installed', '暂无：无法安装任何更新')} columns={[
          { key: 'name', label: L('Name', '名称'), render: (p: any) => <b>{p.name}</b> }, { key: 'key_id', label: L('Key id', '密钥 ID'), render: (p: any) => <code style={{ fontSize: 11.5 }}>{p.key_id}</code> },
          { key: 'status', label: L('Status', '状态'), render: (p: any) => <Pill status={p.status === 'trusted' ? 'good' : 'neutral'} label={p.status} /> },
          { key: 'a', label: '', render: (p: any) => can('settings:write') && p.status === 'trusted' && <Btn size="sm" kind="danger" onClick={async () => { try { await api('/system/release-keys/' + p.id + '/revoke', { method: 'POST' }); reload(); } catch (e) { toast((e as Error).message, 'error'); } }}>{L('Revoke', '吊销')}</Btn> }]} />
        {can('settings:write') && <div className="mt">
          <input className="input" style={{ width: '100%' }} placeholder={L('Publisher name', '发布方名称')} value={name} onChange={(e) => setName(e.target.value)} />
          <textarea className="input mt" rows={3} style={{ width: '100%', fontFamily: 'monospace', fontSize: 11.5 }} placeholder="-----BEGIN PUBLIC KEY-----" value={pem} onChange={(e) => setPem(e.target.value)} />
          <Btn size="sm" kind="primary" disabled={!name.trim() || !pem.trim()} onClick={async () => { try { const r = await api<any>('/system/release-keys', { method: 'POST', body: { name, public_key_pem: pem } }); toast(L('Release key trusted, key id ', '已信任发布密钥，密钥 ID ') + r.key_id, 'success'); setName(''); setPem(''); reload(); } catch (e) { toast((e as Error).message, 'error'); } }}>{L('Trust this key', '信任此密钥')}</Btn>
          <p className="dim" style={{ fontSize: 12 }}>{L('Ed25519 public key of whoever builds the releases (server/tools/release-sign.js keygen). Check its key id with them by phone or in person.', '发布构建方的 Ed25519 公钥（server/tools/release-sign.js keygen）。请通过电话或当面核对密钥 ID。')}</p>
        </div>}
      </>}</Async>
    </Panel>
  );
}
