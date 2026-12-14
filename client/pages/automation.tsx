import React, { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { Network, Save, RotateCcw, LayoutGrid, Play, Plus, ChevronUp, ChevronDown, AlertTriangle, AlertCircle, Info, Maximize, FlaskConical } from 'lucide-react';
import { useApp } from '../lib/app';
import { api, useLive, ApiError } from '../lib/api';
import { num, dt } from '../lib/format';
import { Panel, Btn, Select, Toggle, Empty, Loading, ErrorBox, FullHeight, Pill } from '../components/ui';
import { useGreenhouses, GhSelect } from '../components/common';
import { subtypeLabel } from '../components/DeviceControl';
import FlowCanvas, { Sel, metricName, metricUnit, commandText } from '../components/studio/FlowCanvas';
import Inspector from '../components/studio/Inspector';
import { Graph, FNode, Issue, Catalog, DryRun, SIZE, newId, autoArrange, STATE_COLOR } from '../components/studio/model';

type Flow = { greenhouse: { id: number; code: string; name: string; name_zh: string | null; control_mode: string }; nodes: FNode[]; edges: any[]; issues: Issue[]; live: Record<string, any>; target: Record<string, number> | null; devices: any[]; catalog: Catalog; can_edit: boolean; can_delete: boolean; at: string | null };

const NOTE: Record<string, [string, string]> = {
  hold: ['hold - inside the hysteresis band or no data', '保持 — 位于回差区或无数据'], no_device: ['no device of this type', '无此类设备'], already: ['already in that state', '已处于该状态'],
  not_auto: ['greenhouse not in Automatic mode - engine would not act', '温室非自动模式 — 引擎不会执行'], dwell: ['minimum dwell time not elapsed', '最短驻留时间未到']
};

export default function AutomationStudio() {
  const { L, lang, can, toast } = useApp();
  const ghs = useGreenhouses(); const gid = ghs.sel;
  const [flow, setFlow] = useState<Flow | null>(null);
  const [err, setErr] = useState<any>(null);
  const [graph, setGraph] = useState<Graph>({ nodes: [], edges: [] });
  const [issues, setIssues] = useState<Issue[]>([]);
  const [dirty, setDirty] = useState(false);
  const [sel, setSel] = useState<Sel>(null);
  const [env, setEnv] = useState<Record<string, any>>({});
  const [dry, setDry] = useState<DryRun | null>(null);
  const [whatIf, setWhatIf] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState('');
  const [fitKey, setFitKey] = useState(0);
  const loaded = useRef<number | null>(null);
  const editable = !!(flow && flow.can_edit) && can('climate:write');

  const load = async (id: number) => {
    setErr(null);
    try {
      const f = await api<Flow>('/studio/flows/' + id);
      setFlow(f); setGraph({ nodes: f.nodes, edges: f.edges }); setIssues(f.issues); setEnv(f.live); setDirty(false); setSel((() => { const c = (f.nodes || []).filter((n: any) => n.type === 'condition'); return c.length ? { kind: 'node', id: c[0].id } as Sel : null; })()); setDry(null); setFitKey((k) => k + 1); loaded.current = id;
    } catch (e) { setErr(e); }
  };
  useEffect(() => { if (gid && loaded.current !== gid) load(gid); }, [gid]);
  useLive((type, d) => { if (type === 'tick' && d && d.env && gid && d.env[gid]) setEnv(d.env[gid]); });
  // warn before leaving with unsaved edits
  useEffect(() => { const f = (e: BeforeUnloadEvent) => { if (dirty) { e.preventDefault(); e.returnValue = ''; } }; window.addEventListener('beforeunload', f); return () => window.removeEventListener('beforeunload', f); }, [dirty]);
  // live validation of the draft with the server's rules (same checks as saving)
  useEffect(() => {
    if (!dirty || !gid) return;
    const t = setTimeout(async () => { try { const r = await api<any>('/studio/flows/' + gid + '/validate', { method: 'POST', body: graph }); setIssues(r.issues); } catch (e) { const a = e as ApiError; setIssues([{ level: 'error', node: null, code: 'invalid', en: a.message, zh: a.message }]); } }, 450);
    return () => clearTimeout(t);
  }, [graph, dirty, gid]);

  const change = (g: Graph) => { setGraph(g); setDirty(true); };
  const switchGh = (v: number) => { if (dirty && !window.confirm(L('Discard unsaved changes to this flow?', '放弃此流程未保存的更改？'))) return; loaded.current = null; ghs.setSel(v); };
  const onMove = (id: string, x: number, y: number) => change({ nodes: graph.nodes.map((n) => (n.id === id ? Object.assign({}, n, { x, y }) : n)), edges: graph.edges });
  const onConnect = (from: string, to: string) => {
    if (!editable) return;
    const a = graph.nodes.filter((n) => n.id === from)[0];
    // one sensor per condition, one actuator per condition: a new wire replaces the old one
    const edges = graph.edges.filter((e) => !(a.type === 'sensor' ? e.to === to : e.from === from));
    edges.push({ from, to });
    change({ nodes: graph.nodes, edges });
  };
  const onData = (id: string, patch: any) => { if (!editable) return; change({ nodes: graph.nodes.map((n) => (n.id === id ? Object.assign({}, n, { data: Object.assign({}, n.data, patch) }) : n)), edges: graph.edges }); };
  const onDelete = () => {
    if (!sel || !editable) return;
    if (sel.kind === 'edge') change({ nodes: graph.nodes, edges: graph.edges.filter((e) => e.from + '>' + e.to !== sel.id) });
    else change({ nodes: graph.nodes.filter((n) => n.id !== sel.id), edges: graph.edges.filter((e) => e.from !== sel.id && e.to !== sel.id) });
    setSel(null);
  };
  const visibleSpot = (type: 'sensor' | 'condition' | 'action') => {
    const col = type === 'sensor' ? 20 : type === 'condition' ? 300 : 610;
    const ys = graph.nodes.map((n) => n.y + SIZE[n.type].h); return { x: col, y: ys.length ? Math.max.apply(null, ys) + 30 : 30 };
  };
  const add = (type: 'sensor' | 'condition' | 'action') => {
    if (!flow) return;
    const data = type === 'sensor' ? { metric: 'temperature' } : type === 'condition' ? { name: L('New rule', '新规则'), operator: '>', threshold: '', hysteresis: null, priority: 10, enabled: 1, track_target: null, track_offset: 0 } : { target_subtype: flow.catalog.subtypes[0], command: 'on', command_value: null };
    const n: FNode = Object.assign({ id: newId(type[0]), type, data }, visibleSpot(type));
    // a new condition is wired to the selected sensor / actuator for convenience
    const edges = graph.edges.slice(); const s = sel && sel.kind === 'node' ? graph.nodes.filter((x) => x.id === sel.id)[0] : null;
    if (type === 'condition' && s && s.type === 'sensor') { edges.push({ from: s.id, to: n.id }); n.y = s.y; }
    if (type === 'condition' && s && s.type === 'action') edges.push({ from: n.id, to: s.id });
    change({ nodes: graph.nodes.concat([n]), edges }); setSel({ kind: 'node', id: n.id });
  };
  const duplicate = (id: string) => {
    const c = graph.nodes.filter((n) => n.id === id)[0]; if (!c) return;
    const n: FNode = { id: newId('c'), type: 'condition', x: c.x + 30, y: c.y + 110, data: Object.assign({}, c.data, { rule_id: null, name: (c.data.name || '') + ' ' + L('(copy)', '（副本）') }) };
    const src = graph.edges.filter((e) => e.to === id).map((e) => ({ from: e.from, to: n.id }));
    change({ nodes: graph.nodes.concat([n]), edges: graph.edges.concat(src) }); setSel({ kind: 'node', id: n.id });
  };
  const conds = graph.nodes.filter((n) => n.type === 'condition').slice().sort((a, b) => Number(a.data.priority || 0) - Number(b.data.priority || 0) || Number(a.data.rule_id || 1e9) - Number(b.data.rule_id || 1e9));
  const reorder = (id: string, dir: -1 | 1) => {
    const list = conds.slice(); const i = list.findIndex((n) => n.id === id); const j = i + dir; if (j < 0 || j >= list.length) return;
    const t = list[i]; list[i] = list[j]; list[j] = t;
    const pr: Record<string, number> = {}; list.forEach((n, k) => { pr[n.id] = (k + 1) * 10; });
    change({ nodes: graph.nodes.map((n) => (pr[n.id] !== undefined ? Object.assign({}, n, { data: Object.assign({}, n.data, { priority: pr[n.id] }) }) : n)), edges: graph.edges });
  };

  const save = async () => {
    if (!gid) return;
    const errs = issues.filter((i) => i.level === 'error');
    if (errs.length) { toast(L('Fix the errors before saving', '请先修正错误再保存') + ' (' + errs.length + ')', 'error'); return; }
    setBusy('save');
    try {
      const r = await api<any>('/studio/flows/' + gid, { method: 'PUT', body: graph });
      setGraph({ nodes: r.nodes, edges: r.edges }); setIssues(r.issues); setDirty(false); setSel(null);
      toast(L('Flow saved - rules created / updated / deleted: ', '流程已保存 — 规则新增/更新/删除：') + r.created + ' / ' + r.updated + ' / ' + r.deleted, 'success');
    } catch (e) {
      const a = e as ApiError; if (a.details && a.details.issues) setIssues(a.details.issues);
      toast(a.message, 'error');
    } finally { setBusy(''); }
  };
  const runDry = async () => {
    if (!gid) return; setBusy('dry');
    try {
      const ov: Record<string, number> = {}; Object.keys(whatIf).forEach((k) => { if (whatIf[k] !== '' && isFinite(Number(whatIf[k]))) ov[k] = Number(whatIf[k]); });
      setDry(await api<DryRun>('/studio/flows/' + gid + '/dry-run', { method: 'POST', body: { nodes: graph.nodes, edges: graph.edges, overrides: ov } }));
    } catch (e) { toast((e as Error).message, 'error'); } finally { setBusy(''); }
  };

  const counts = { error: issues.filter((i) => i.level === 'error').length, warning: issues.filter((i) => i.level === 'warning').length };
  const usedMetrics = flow ? flow.catalog.metrics.filter((m) => graph.nodes.some((n) => n.type === 'sensor' && n.data.metric === m)) : [];
  const nodeName = (id: string | null) => { const n = id && graph.nodes.filter((x) => x.id === id)[0]; if (!n) return ''; return n.type === 'condition' ? n.data.name : n.type === 'sensor' ? metricName(n.data.metric, lang) : subtypeLabel(n.data.target_subtype, lang); };

  return (
    <>
      <div className="page-head">
        <h1 className="page-title">{L('Automation Studio', '自动化工作室')}{flow ? ' — ' + flow.greenhouse.code : ''}</h1>
        <div className="spacer" />
        <GhSelect list={ghs.list} value={gid} onChange={(v) => switchGh(Number(v))} />
      </div>
      {err ? <ErrorBox error={err} onRetry={() => gid && load(gid)} /> : !flow ? <Loading /> : <>
        <div className="row wrap" style={{ marginBottom: 12, gap: 8 }}>
          <span className="dim" style={{ fontSize: 12.5 }}>{L('Palette', '组件')}:</span>
          {editable && <>
            <Btn size="sm" icon={<Plus size={14} />} onClick={() => add('sensor')} style={{ borderColor: '#2f8cf0' }}>{L('Sensor', '传感器')}</Btn>
            <Btn size="sm" icon={<Plus size={14} />} onClick={() => add('condition')} style={{ borderColor: '#8b7cf6' }}>{L('Condition', '条件')}</Btn>
            <Btn size="sm" icon={<Plus size={14} />} onClick={() => add('action')} style={{ borderColor: '#f26b1d' }}>{L('Actuator', '执行器')}</Btn>
          </>}
          {!editable && <span className="dim" style={{ fontSize: 12.5 }}>{L('Read-only: editing needs the climate:write permission.', '只读：编辑需要 climate:write 权限。')}</span>}
          <div className="spacer" />
          <span className="dim" style={{ fontSize: 12.5 }}>{L('Mode', '模式')}: <b>{flow.greenhouse.control_mode}</b>{flow.greenhouse.control_mode !== 'auto' ? ' — ' + L('the engine runs rules only in Automatic mode', '引擎仅在自动模式下执行规则') : ''}</span>
          <Btn size="sm" icon={<LayoutGrid size={14} />} onClick={() => { change(autoArrange(graph)); setFitKey((k) => k + 1); }} disabled={!editable}>{L('Auto-arrange', '自动排列')}</Btn>
          <Btn size="sm" icon={<Maximize size={14} />} onClick={() => setFitKey((k) => k + 1)}>{L('Fit', '适配')}</Btn>
          <Btn size="sm" icon={<RotateCcw size={14} />} onClick={() => { if (!dirty || window.confirm(L('Discard unsaved changes?', '放弃未保存的更改？'))) gid && load(gid); }}>{L('Reload', '重新加载')}</Btn>
          {editable && <Btn size="sm" kind="primary" icon={<Save size={14} />} busy={busy === 'save'} disabled={!dirty} onClick={save}>{L('Save rules', '保存规则')}{dirty ? ' *' : ''}</Btn>}
        </div>
        <div className="grid" style={{ gridTemplateColumns: 'minmax(0,3fr) minmax(300px,1fr)', alignItems: 'start' }}>
          <div className="grid">
            <Panel title={<span className="row"><Network size={18} />{L('Rule flow', '规则流程')} <span className="dim" style={{ fontSize: 12.5, fontWeight: 400 }}>{L('Sensor → Condition → Actuator', '传感器 → 条件 → 执行器')}</span></span>}
              right={<span className="row" style={{ fontSize: 12.5 }}>
                {counts.error > 0 && <span style={{ color: 'var(--critical)' }}><AlertCircle size={14} style={{ verticalAlign: -2 }} /> {counts.error}</span>}
                {counts.warning > 0 && <span style={{ color: 'var(--warning)' }}><AlertTriangle size={14} style={{ verticalAlign: -2 }} /> {counts.warning}</span>}
                {dirty && <span className="dim">{L('unsaved', '未保存')}</span>}
              </span>}>
              <FullHeight normal={560}>{(H) => <FlowCanvas graph={graph} sel={sel} editable={editable} height={H} env={env} target={flow.target} issues={issues} dry={dry} fitKey={fitKey}
                onSelect={setSel} onMove={onMove} onConnect={onConnect} onDelete={onDelete} />}</FullHeight>
              <p className="dim" style={{ fontSize: 12, margin: '8px 0 0' }}>{L('Drag nodes to arrange; drag from a right-hand port to a left-hand port to connect; Delete removes the selection; scroll to zoom. Saving writes ordinary automation rules - the live engine runs them unchanged (only node positions are stored separately).', '拖动节点排列；从右侧端口拖到左侧端口连接；Delete 删除所选；滚轮缩放。保存即写入普通自动控制规则 — 实时引擎原样执行（仅节点位置单独保存）。')}</p>
            </Panel>
            <Panel title={<span className="row"><FlaskConical size={18} />{L('Test / dry run', '测试 / 试运行')}</span>}
              right={<Btn size="sm" kind="accent" icon={<Play size={14} />} busy={busy === 'dry'} onClick={runDry}>{L('Run dry run', '运行试运行')}</Btn>}>
              <p className="dim" style={{ marginTop: 0, fontSize: 12.5 }}>{L('Evaluates the current draft against the live values with the engine\'s own decision code (control.decide / commandOf). No command is sent. Enter what-if values to override a live reading.', '使用引擎自身的决策代码（control.decide / commandOf）按实时数值评估当前草稿，不发送任何命令。可输入假设值覆盖实时读数。')}</p>
              <div className="form-grid" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))' }}>
                {(usedMetrics.length ? usedMetrics : flow.catalog.metrics).map((m) => <div className="field" key={m}><label>{metricName(m, lang)} ({metricUnit(m) || m})</label>
                  <input className="input" type="number" placeholder={env[m] ? L('live ', '实时 ') + num(env[m].value, 2) : L('no data', '无数据')} value={whatIf[m] || ''} onChange={(e) => setWhatIf(Object.assign({}, whatIf, { [m]: e.target.value }))} /></div>)}
              </div>
              {dry && <div className="mt">
                <div className="dim" style={{ fontSize: 12.5, marginBottom: 6 }}>{L('Evaluated at', '评估时间')} {dt(dry.at)} · {L('mode', '模式')} {dry.control_mode}{Object.keys(dry.overrides).length ? ' · ' + L('what-if: ', '假设：') + Object.keys(dry.overrides).map((k) => k + ' = ' + dry.overrides[k]).join(', ') : ''} · <b>{L('nothing was sent', '未发送任何命令')}</b></div>
                {!dry.groups.length ? <Empty>{L('No enabled, valid rules to evaluate', '没有可评估的启用规则')}</Empty> :
                  <div className="table-wrap"><table className="tbl"><thead><tr><th>{L('Actuator', '执行器')}</th><th>{L('Decision', '决策')}</th><th>{L('Winning rule', '生效规则')}</th><th>{L('Devices', '设备')}</th><th>{L('Outcome', '结果')}</th></tr></thead>
                    <tbody>{dry.groups.map((g) => <tr key={g.subtype} onClick={() => setSel({ kind: 'node', id: g.rule_node })} style={{ cursor: 'pointer' }}>
                      <td><b>{subtypeLabel(g.subtype, lang)}</b></td>
                      <td>{g.decision === 'hold' ? L('hold', '保持') : (g.decision === 'activate' ? L('activate', '激活') : L('release', '释放')) + ' → ' + commandText(g.cmd || '', g.value, L)}{g.inhibit && <div className="dim" style={{ fontSize: 12 }}>{L('inhibited: ', '抑制：')}{g.inhibit}</div>}</td>
                      <td style={{ fontSize: 12.5 }}>{g.rule_name}{g.rule_id ? ' #' + g.rule_id : ' (' + L('new', '新') + ')'}</td>
                      <td style={{ fontSize: 12.5 }}>{g.devices.map((x) => x.code + ' ' + (x.state || '—') + (x.would_change ? ' → ' + g.state : '')).join(', ') || '—'}</td>
                      <td>{g.would_switch ? <Pill status="running" label={L('would switch', '将切换')} /> : <span className="dim" style={{ fontSize: 12.5 }}>{g.note ? (lang === 'zh' ? NOTE[g.note][1] : NOTE[g.note][0]) + (g.note === 'dwell' ? ' (' + g.dwell_s + ' s)' : '') : ''}</span>}</td>
                    </tr>)}</tbody></table></div>}
                <div className="row wrap mt" style={{ gap: 6 }}>
                  {dry.rules.map((r) => <span key={r.node} className="tag" style={{ cursor: 'pointer', borderLeft: '3px solid ' + STATE_COLOR[r.state] }} onClick={() => setSel({ kind: 'node', id: r.node })}>{r.name}: {r.value === null ? '—' : num(r.value, 2)}{r.what_if ? '*' : ''} {r.operator} {num(r.threshold, 2)} → {r.state}</span>)}
                </div>
                <Btn size="sm" className="mt" onClick={() => setDry(null)}>{L('Clear results', '清除结果')}</Btn>
              </div>}
            </Panel>
          </div>
          <div className="grid">
            <Panel noFullscreen title={L('Inspector', '属性')}>
              <Inspector graph={graph} sel={sel} catalog={flow.catalog} editable={editable} env={env} target={flow.target} devices={flow.devices} issues={issues} onData={onData} onDelete={onDelete} onDuplicate={duplicate} />
            </Panel>
            <Panel noFullscreen title={L('Validation', '校验')} right={<span className="dim" style={{ fontSize: 12 }}>{counts.error} {L('errors', '错误')} · {counts.warning} {L('warnings', '警告')}</span>}>
              {!issues.length ? <p className="dim" style={{ margin: 0, fontSize: 12.5 }}>{L('No issues found.', '未发现问题。')}</p> :
                <div style={{ maxHeight: 260, overflow: 'auto' }}>{issues.slice().sort((a, b) => ['error', 'warning', 'info'].indexOf(a.level) - ['error', 'warning', 'info'].indexOf(b.level)).map((i, k) => (
                  <div key={k} className="list-row" style={{ cursor: i.node ? 'pointer' : 'default', alignItems: 'flex-start', fontSize: 12.5, padding: '6px 2px' }} onClick={() => i.node && setSel({ kind: 'node', id: i.node })}>
                    {i.level === 'error' ? <AlertCircle size={14} color="var(--critical)" style={{ flexShrink: 0, marginTop: 2 }} /> : i.level === 'warning' ? <AlertTriangle size={14} color="var(--warning)" style={{ flexShrink: 0, marginTop: 2 }} /> : <Info size={14} color="var(--text-3)" style={{ flexShrink: 0, marginTop: 2 }} />}
                    <span><b>{nodeName(i.node)}</b>{i.node ? ': ' : ''}{lang === 'zh' ? i.zh : i.en}</span>
                  </div>))}</div>}
            </Panel>
            <Panel noFullscreen title={L('Priority & enable', '优先级与启用')}>
              <p className="dim" style={{ marginTop: 0, fontSize: 12 }}>{L('Per actuator type the first active rule in this order wins.', '同类执行器按此顺序第一个激活的规则生效。')}</p>
              {!conds.length ? <Empty /> : <div style={{ maxHeight: 320, overflow: 'auto' }}>{conds.map((n, i) => (
                <div key={n.id} className="list-row" style={{ padding: '5px 2px', background: sel && sel.id === n.id ? 'var(--panel-hover)' : undefined }}>
                  <span className="dim" style={{ width: 34, fontSize: 12 }}>P{n.data.priority === undefined || n.data.priority === '' ? 10 : n.data.priority}</span>
                  <span style={{ flex: 1, fontSize: 12.5, cursor: 'pointer', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} onClick={() => setSel({ kind: 'node', id: n.id })} title={n.data.name}>{n.data.name || '—'}</span>
                  {editable && <><button className="act" aria-label={L('Move up', '上移')} disabled={i === 0} onClick={() => reorder(n.id, -1)}><ChevronUp size={14} /></button><button className="act" aria-label={L('Move down', '下移')} disabled={i === conds.length - 1} onClick={() => reorder(n.id, 1)}><ChevronDown size={14} /></button></>}
                  <Toggle on={!!Number(n.data.enabled === undefined ? 1 : n.data.enabled)} disabled={!editable} onChange={(v) => onData(n.id, { enabled: v ? 1 : 0 })} label={L('Enabled', '启用')} />
                </div>))}</div>}
              <p className="dim" style={{ fontSize: 12, marginBottom: 0 }}>{L('Moving a rule renumbers priorities 10, 20, 30… ', '移动规则会将优先级重新编号为 10、20、30… ')}<Link href="/climate">{L('Table view in Climate Control', '在环境控制中以表格查看')}</Link></p>
            </Panel>
          </div>
        </div>
      </>}
    </>
  );
}
