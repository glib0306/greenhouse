import React, { useState } from 'react';
import { Plus, Pencil, Trash2 } from 'lucide-react';
import { useApp } from '../lib/app';
import { api, useApi } from '../lib/api';
import { Panel, Async, Btn, Table, Pager, Confirm, Column } from './ui';
import { ResourceForm, FieldDef } from './ResourceForm';

/**
 * List, add, edit and delete for one backend resource (server/src/routes/resources.js).
 * `query` is appended to the list request (filters); `initial` pre-fills a new record.
 */
export function CrudPanel(p: {
  title: React.ReactNode; path: string; columns: Column<any>[]; fields: FieldDef[]; noun: string;
  canWrite: boolean; canDelete?: boolean; initial?: any; query?: string; right?: React.ReactNode; empty?: React.ReactNode;
  pageSize?: number; refreshKey?: number; onChanged?: () => void; editable?: (r: any) => boolean; header?: (d: any) => React.ReactNode;
}) {
  const { L, toast } = useApp();
  const [page, setPage] = useState(1);
  const [tick, setTick] = useState(0);
  const [form, setForm] = useState<any>(null);
  const [del, setDel] = useState<any>(null);
  const size = p.pageSize || 20;
  const q = useApi<any>(p.path + '?pageSize=' + size + '&page=' + page + (p.query ? '&' + p.query : ''), { deps: [tick, p.refreshKey, p.query] });
  const changed = () => { setTick((x) => x + 1); if (p.onChanged) p.onChanged(); };
  const can = (r: any) => p.canWrite && (!p.editable || p.editable(r));
  const cols: Column<any>[] = p.columns.concat(p.canWrite || p.canDelete ? [{
    key: '_act', label: '', render: (r: any) => <div className="actions">
      {can(r) && <button className="act" title={L('Edit', '编辑')} aria-label={L('Edit', '编辑')} onClick={(e) => { e.stopPropagation(); setForm(r); }}><Pencil size={15} /></button>}
      {p.canDelete && can(r) && <button className="act del" title={L('Delete', '删除')} aria-label={L('Delete', '删除')} onClick={(e) => { e.stopPropagation(); setDel(r); }}><Trash2 size={15} /></button>}
    </div>
  }] : []);
  return (
    <Panel title={p.title} right={<>{p.right}{p.canWrite && <Btn size="sm" kind="primary" icon={<Plus size={14} />} onClick={() => setForm(Object.assign({}, p.initial || {}))}>{L('Add', '新增')}</Btn>}</>}>
      <Async q={q}>{(d) => <>
        {p.header && p.header(d)}
        <div className="table-wrap"><Table rows={d.rows} columns={cols} empty={p.empty} onRowClick={p.canWrite ? (r: any) => { if (can(r)) setForm(r); } : undefined} /></div>
        {d.total > size && <Pager page={page} pageSize={size} total={d.total} onPage={setPage} />}
      </>}</Async>
      {form && <ResourceForm title={(form.id ? L('Edit ', '编辑') : L('New ', '新建')) + p.noun} path={p.path} id={form.id} fields={p.fields} initial={form} onClose={() => setForm(null)} onSaved={changed} />}
      {del && <Confirm danger title={L('Delete ', '删除') + p.noun} message={L('Delete this record? This cannot be undone.', '确定删除此记录？此操作不可撤销。')} confirmLabel={L('Delete', '删除')}
        onConfirm={async () => { try { await api(p.path + '/' + del.id, { method: 'DELETE' }); toast(L('Deleted', '已删除'), 'success'); changed(); } catch (e) { toast((e as Error).message, 'error'); } }} onClose={() => setDel(null)} />}
    </Panel>
  );
}
