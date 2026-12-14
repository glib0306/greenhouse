/** Automation Studio graph model: Sensor -> Condition -> Actuator nodes that map 1:1 to automation_rules rows. */
export type NodeType = 'sensor' | 'condition' | 'action';
export type FNode = { id: string; type: NodeType; x: number; y: number; data: any };
export type FEdge = { from: string; to: string };
export type Graph = { nodes: FNode[]; edges: FEdge[] };
export type Issue = { level: 'error' | 'warning' | 'info'; node: string | null; code: string; en: string; zh: string };
export type Catalog = { metrics: string[]; subtypes: string[]; commands: string[]; trackable: Record<string, string>; openable: string[] };
export type DryGroup = { subtype: string; decision: 'activate' | 'release' | 'hold'; inhibit: string | null; rule_node: string; rule_id: number | null; rule_name: string; cmd: string | null; value: string | null; state: string | null; level: number; devices: { id: number; code: string; status: string; state: string | null; would_change: boolean }[]; would_switch: boolean; dwell_s: number; note: string | null };
export type DryRule = { node: string; rule_id: number | null; name: string; enabled: boolean; metric: string; value: number | null; what_if: boolean; operator: string; threshold: number; hysteresis: number; state: 'active' | 'band' | 'released' | 'no_data' | 'disabled'; target_subtype: string };
export type DryRun = { at: string | null; control_mode: string; env: Record<string, any>; overrides: Record<string, number>; rules: DryRule[]; groups: DryGroup[]; issues: Issue[]; sent: boolean };

export const SIZE: Record<NodeType, { w: number; h: number }> = { sensor: { w: 190, h: 60 }, condition: { w: 236, h: 96 }, action: { w: 204, h: 64 } };
export const COLOR: Record<NodeType, string> = { sensor: '#2f8cf0', condition: '#8b7cf6', action: '#f26b1d' };
export const STATE_COLOR: Record<string, string> = { active: '#16a34a', band: '#e0a100', released: '#7d8aa0', no_data: '#dc3c3d', disabled: '#56657d' };

export function inPort(n: FNode): [number, number] { return [n.x, n.y + SIZE[n.type].h / 2]; }
export function outPort(n: FNode): [number, number] { return [n.x + SIZE[n.type].w, n.y + SIZE[n.type].h / 2]; }
export function canConnect(a: FNode, b: FNode) { return (a.type === 'sensor' && b.type === 'condition') || (a.type === 'condition' && b.type === 'action'); }

let seq = 0;
export function newId(prefix: string) { seq++; return prefix + Date.now().toString(36) + seq; }

/** Effective threshold of a condition for the greenhouse's current climate target (same rule as control.thresholdFor). */
export function effective(d: any, target: Record<string, number> | null): number | null {
  if (d.track_target && target && target[d.track_target] !== undefined && target[d.track_target] !== null) return Number(target[d.track_target]) + Number(d.track_offset || 0);
  const t = Number(d.threshold); return d.threshold === '' || d.threshold === null || d.threshold === undefined || !isFinite(t) ? null : t;
}

/** Columns layout: sensors | conditions (grouped by sensor, then priority) | actuators. */
export function autoArrange(g: Graph): Graph {
  const by: Record<string, FNode> = {}; g.nodes.forEach((n) => { by[n.id] = n; });
  const srcOf = (c: string) => { const e = g.edges.filter((x) => x.to === c)[0]; return e ? by[e.from] : null; };
  const dstOf = (c: string) => { const e = g.edges.filter((x) => x.from === c)[0]; return e ? by[e.to] : null; };
  const conds = g.nodes.filter((n) => n.type === 'condition').slice().sort((a, b) => {
    const sa = srcOf(a.id), sb = srcOf(b.id); const ma = sa ? sa.data.metric : '~', mb = sb ? sb.data.metric : '~';
    return ma < mb ? -1 : ma > mb ? 1 : Number(a.data.priority || 0) - Number(b.data.priority || 0);
  });
  const pos: Record<string, [number, number]> = {}; const ys: Record<string, number[]> = {};
  conds.forEach((c, i) => {
    const y = 30 + i * 118; pos[c.id] = [300, y];
    const s = srcOf(c.id), a = dstOf(c.id);
    if (s) (ys[s.id] = ys[s.id] || []).push(y);
    if (a) (ys[a.id] = ys[a.id] || []).push(y);
  });
  const used: Record<string, number[]> = { sensor: [], action: [] };
  let extra = 30 + conds.length * 118;
  g.nodes.forEach((n) => {
    if (n.type === 'condition') return;
    let y = ys[n.id] ? ys[n.id].reduce((s, v) => s + v, 0) / ys[n.id].length : (extra += 0, extra);
    if (!ys[n.id]) extra += 92;
    while (used[n.type].some((u) => Math.abs(u - y) < 86)) y += 88;
    used[n.type].push(y); pos[n.id] = [n.type === 'sensor' ? 20 : 610, y];
  });
  return { nodes: g.nodes.map((n) => Object.assign({}, n, { x: Math.round(pos[n.id][0]), y: Math.round(pos[n.id][1]) })), edges: g.edges };
}
