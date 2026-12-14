import React from 'react';
import { Trash2, Copy } from 'lucide-react';
import { useApp } from '../../lib/app';
import { num } from '../../lib/format';
import { Btn, Select, Toggle, Empty } from '../ui';
import { subtypeLabel, stateText } from '../DeviceControl';
import { FNode, Graph, Catalog, Issue, effective } from './model';
import { Sel, metricName, metricUnit, commandText } from './FlowCanvas';

/** Property editor for the selected node or connection. */
export default function Inspector(p: {
  graph: Graph; sel: Sel; catalog: Catalog; editable: boolean; env: Record<string, any>; target: Record<string, number> | null; devices: any[]; issues: Issue[];
  onData: (id: string, patch: any) => void; onDelete: () => void; onDuplicate: (id: string) => void;
}) {
  const { L, lang } = useApp();
  if (!p.sel) return <Empty>{L('Select a node or connection on the canvas', '在画布上选择节点或连线')}</Empty>;
  if (p.sel.kind === 'edge') {
    const [a, b] = p.sel.id.split('>');
    return <div>
      <p style={{ marginTop: 0 }}>{L('Connection', '连线')}: <b>{a}</b> → <b>{b}</b></p>
      {p.editable && <Btn size="sm" kind="danger" icon={<Trash2 size={14} />} onClick={p.onDelete}>{L('Remove connection', '删除连线')}</Btn>}
    </div>;
  }
  const n: FNode | undefined = p.graph.nodes.filter((x) => x.id === p.sel!.id)[0];
  if (!n) return <Empty />;
  const d = n.data || {}; const ro = !p.editable;
  const set = (k: string, v: any) => p.onData(n.id, { [k]: v });
  const field = (label: string, el: React.ReactNode, hint?: string) => <div className="field"><label>{label}</label>{el}{hint && <span className="hint">{hint}</span>}</div>;
  const mine = p.issues.filter((i) => i.node === n.id);
  const sensorOf = () => { const e = p.graph.edges.filter((x) => x.to === n.id)[0]; const s = e && p.graph.nodes.filter((x) => x.id === e.from)[0]; return s ? s.data.metric : null; };
  const actOf = () => { const e = p.graph.edges.filter((x) => x.from === n.id)[0]; return e ? p.graph.nodes.filter((x) => x.id === e.to)[0] || null : null; };

  let body: React.ReactNode = null;
  if (n.type === 'sensor') {
    const m = p.env[d.metric];
    body = <>
      {field(L('Metric', '指标'), <Select value={d.metric} onChange={(v) => set('metric', v)} options={p.catalog.metrics.map((x) => ({ value: x, label: metricName(x, lang) + ' (' + x + ')' }))} />, L('Rules read the greenhouse average of all valid sensors of this metric; par and dli_lag are derived from the light sensors.', '规则读取本温室该指标所有有效传感器的平均值；par 与 dli_lag 由光照传感器计算。'))}
      <p>{L('Live value', '实时值')}: <b>{m ? num(m.value, 2) + ' ' + (m.unit || metricUnit(d.metric)) : '—'}</b>{m && m.source ? <span className="dim"> · {m.source}</span> : null}</p>
    </>;
  } else if (n.type === 'condition') {
    const metric = sensorOf(); const tr = Object.keys(p.catalog.trackable).filter((k) => !metric || p.catalog.trackable[k] === metric);
    const eff = effective(d, p.target); const hy = Number(d.hysteresis); const act = actOf();
    const unit = metric ? metricUnit(metric) : '';
    body = <>
      {field(L('Rule name', '规则名称'), <input className="input" disabled={ro} value={d.name || ''} maxLength={150} onChange={(e) => set('name', e.target.value)} />)}
      <div className="form-grid" style={{ gridTemplateColumns: '72px minmax(0,1fr) minmax(0,1fr)' }}>
        {field(L('Operator', '比较'), <Select value={d.operator || '>'} onChange={(v) => set('operator', v)} options={[{ value: '>', label: '>' }, { value: '<', label: '<' }]} />)}
        {field(L('Threshold', '阈值') + (unit ? ' (' + unit + ')' : ''), <input className="input" type="number" disabled={ro} value={d.threshold === null || d.threshold === undefined ? '' : d.threshold} onChange={(e) => set('threshold', e.target.value === '' ? '' : Number(e.target.value))} />)}
        {field(L('Hysteresis', '回差'), <input className="input" type="number" min={0} step="0.1" disabled={ro} value={d.hysteresis === null || d.hysteresis === undefined ? '' : d.hysteresis} onChange={(e) => set('hysteresis', e.target.value === '' ? null : Number(e.target.value))} />)}
      </div>
      <div className="form-grid" style={{ gridTemplateColumns: 'minmax(0,1fr) minmax(0,1fr)' }}>
        {field(L('Follow crop target', '跟随作物目标'), <Select value={d.track_target || ''} onChange={(v) => set('track_target', v || null)} options={[{ value: '', label: L('— fixed threshold —', '— 固定阈值 —') }].concat(tr.map((k) => ({ value: k, label: k + (p.target && p.target[k] !== undefined ? ' = ' + p.target[k] : '') })))} />)}
        {field(L('Offset', '偏移'), <input className="input" type="number" disabled={ro || !d.track_target} value={d.track_offset === null || d.track_offset === undefined ? 0 : d.track_offset} onChange={(e) => set('track_offset', e.target.value === '' ? 0 : Number(e.target.value))} />)}
      </div>
      <div className="form-grid" style={{ gridTemplateColumns: 'minmax(0,1fr) minmax(0,1fr)' }}>
        {field(L('Priority (lower first)', '优先级（小者优先）'), <input className="input" type="number" step="1" disabled={ro} value={d.priority === undefined ? 10 : d.priority} onChange={(e) => set('priority', e.target.value === '' ? '' : Math.round(Number(e.target.value)))} />)}
        <div className="field"><label>{L('Enabled', '启用')}</label><Toggle on={!!Number(d.enabled === undefined ? 1 : d.enabled)} disabled={ro} onChange={(v) => set('enabled', v ? 1 : 0)} label={L('Enabled', '启用')} /></div>
      </div>
      <div className="dim" style={{ fontSize: 12.5, marginTop: 8, lineHeight: 1.5 }}>
        {eff === null || !metric ? L('Connect a sensor and set a threshold.', '请连接传感器并设置阈值。') : <>
          {L('Active when ', '激活条件：')}<b>{metricName(metric, lang)} {d.operator} {num(eff, 2)} {unit}</b>{d.track_target && p.target && p.target[d.track_target] !== undefined ? ' (' + d.track_target + ' ' + p.target[d.track_target] + (Number(d.track_offset) ? ' ' + (Number(d.track_offset) > 0 ? '+' : '') + d.track_offset : '') + ')' : ''};
          {' '}{L('released when ', '释放条件：')}<b>{d.operator === '>' ? '< ' + num(eff - (isFinite(hy) ? hy : 0), 2) : '> ' + num(eff + (isFinite(hy) ? hy : 0), 2)} {unit}</b>.
          {act ? <> {L('Then ', '则 ')}<b>{subtypeLabel(act.data.target_subtype, lang)} {commandText(act.data.command, act.data.command_value, L)}</b>.</> : null}
        </>}
      </div>
      <p className="dim" style={{ fontSize: 12 }}>{L('Rules have no time window in this engine - for timed actions use irrigation schedules or the DLI-driven grow-light metric (dli_lag).', '本引擎的规则不支持时间窗口 — 定时操作请使用灌溉计划，或基于 DLI 的补光指标 (dli_lag)。')}</p>
    </>;
  } else {
    const devs = p.devices.filter((x) => x.subtype === d.target_subtype);
    body = <>
      {field(L('Actuator type', '执行器类型'), <Select value={d.target_subtype} onChange={(v) => set('target_subtype', v)} options={p.catalog.subtypes.map((x) => ({ value: x, label: subtypeLabel(x, lang) }))} />)}
      <div className="form-grid" style={{ gridTemplateColumns: 'minmax(0,1fr) minmax(0,1fr)' }}>
        {field(L('Command', '命令'), <Select value={d.command} onChange={(v) => p.onData(n.id, { command: v, command_value: v === 'set' ? (d.command_value || 50) : null })} options={p.catalog.commands.map((x) => ({ value: x, label: commandText(x, '…', L) }))} />)}
        {d.command === 'set' && field(L('Level %', '开度 %'), <input className="input" type="number" min={0} max={100} disabled={ro} value={d.command_value === null || d.command_value === undefined ? '' : d.command_value} onChange={(e) => set('command_value', e.target.value)} />)}
      </div>
      <p className="dim" style={{ fontSize: 12.5 }}>{L('When every rule driving this actuator type is released the engine sends the reverse command', '当驱动该类执行器的所有规则都释放时，引擎发送反向命令')} ({d.command === 'set' ? '0 %' : commandText(({ on: 'off', off: 'on', open: 'close', close: 'open' } as any)[d.command] || '?', null, L)}).</p>
      <div style={{ fontWeight: 600, fontSize: 12.5, marginTop: 6 }}>{L('Devices in this greenhouse', '本温室设备')}</div>
      {!devs.length ? <p className="dim" style={{ fontSize: 12.5 }}>{L('None - this rule would switch nothing', '无 — 此规则不会控制任何设备')}</p> : devs.map((x) => <div key={x.id} className="list-row" style={{ padding: '5px 2px' }}><b style={{ fontSize: 12.5 }}>{x.code}</b><span className="dim" style={{ flex: 1, fontSize: 12 }}>{x.status}</span><span style={{ fontSize: 12.5 }}>{stateText(x.state, L)}</span></div>)}
    </>;
  }
  return <div>
    {body}
    {mine.length > 0 && <div className="mt">{mine.map((i, k) => <div key={k} style={{ fontSize: 12.5, color: i.level === 'error' ? 'var(--critical)' : i.level === 'warning' ? 'var(--warning)' : 'var(--text-2)', marginBottom: 4 }}>• {lang === 'zh' ? i.zh : i.en}</div>)}</div>}
    {p.editable && <div className="row wrap mt">
      {n.type === 'condition' && <Btn size="sm" icon={<Copy size={14} />} onClick={() => p.onDuplicate(n.id)}>{L('Duplicate', '复制')}</Btn>}
      <Btn size="sm" kind="danger" icon={<Trash2 size={14} />} onClick={p.onDelete}>{n.type === 'condition' && d.rule_id ? L('Delete rule', '删除规则') : L('Delete node', '删除节点')}</Btn>
    </div>}
  </div>;
}
