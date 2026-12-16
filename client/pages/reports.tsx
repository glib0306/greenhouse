import React, { useState } from 'react';
import { FileSpreadsheet, Download, Eye, Trash2, FilePlus2, Factory, Thermometer, Cpu, BadgeCheck, Boxes, Coins, Link2, Sparkles, Warehouse, Droplets, Zap, Users, Landmark, SlidersHorizontal } from 'lucide-react';
import { useApp, LANGS } from '../lib/app';
import { api, useApi, authUrl } from '../lib/api';
import { dt, d, today, addDays } from '../lib/format';
import { Panel, Async, Btn, Table, Select, SearchBox, Modal, Confirm, Tabs, Empty } from '../components/ui';
import { ResourceForm } from '../components/ResourceForm';
import { CustomReports } from '../components/reportBuilder';

const ICONS: Record<string, any> = { summary: Sparkles, greenhouse: Warehouse, water: Droplets, energy: Zap, labor: Users, financial: Landmark, custom: SlidersHorizontal, production: Factory, environmental: Thermometer, equipment: Cpu, quality: BadgeCheck, inventory: Boxes, cost: Coins, traceability: Link2 };

function Preview({ id, onClose }: { id: number; onClose: () => void }) {
  const { L } = useApp(); const q = useApi<any>('/reports/' + id + '/preview'); const [sheet, setSheet] = useState<string | null>(null);
  return <Modal wide title={L('Report Preview', '报告预览') + (q.data ? ' — ' + q.data.report.name : '')} onClose={onClose}>
    <Async q={q}>{(p) => { const names = Object.keys(p.sheets); const cur = sheet || names[0]; const rows: any[][] = p.sheets[cur] || [];
      return <>
        <Tabs value={cur} onChange={setSheet} tabs={names.map((n) => ({ key: n, label: n }))} />
        {rows.length ? <div className="table-wrap" style={{ maxHeight: '55vh' }}><table className="tbl"><thead><tr>{(rows[0] || []).map((h: any, i: number) => <th key={i}>{String(h)}</th>)}</tr></thead><tbody>{rows.slice(1).map((r, i) => <tr key={i}>{(rows[0] || []).map((_: any, j: number) => <td key={j}>{r[j] === undefined || r[j] === null ? '' : String(r[j])}</td>)}</tr>)}</tbody></table></div> : <Empty />}
        <p className="dim" style={{ fontSize: 12 }}>{L('Preview shows up to 100 rows per sheet. Download for the full report.', '预览每个工作表最多显示100行，完整内容请下载。')}</p>
      </>; }}</Async>
  </Modal>;
}

export default function Reports() {
  const { L, lang, can } = useApp();
  const [type, setType] = useState('all'); const [search, setSearch] = useState(''); const [tab, setTab] = useState('generated');
  const [gen, setGen] = useState<any>(null); const [preview, setPreview] = useState<number | null>(null); const [del, setDel] = useState<any>(null);
  const q = useApi<any>('/reports?report_type=' + type + '&search=' + encodeURIComponent(search));
  const w = can('reports:write');
  const typeName = (k: string) => { const t = q.data && q.data.types.filter((x: any) => x.key === k)[0]; return t ? (lang === 'zh' ? t.zh : t.en) : k; };
  return (
    <>
      <div className="page-head"><h1 className="page-title">{L('Reports', '报表')}</h1><div className="spacer" />
        {w && <Btn kind="accent" icon={<FilePlus2 size={16} />} onClick={() => setGen({ report_type: 'production', period_start: addDays(today(), -29), period_end: today(), format: 'xlsx', language: lang })}>{L('Generate Report', '生成报表')}</Btn>}
      </div>
      <Tabs value={tab} onChange={setTab} tabs={[{ key: 'generated', label: L('Generated Reports', '已生成报表') }, { key: 'custom', label: L('Custom & Scheduled', '自定义与定时报表') }]} />
      {tab === 'custom' && <CustomReports onReport={(id) => { q.reload(); setPreview(id); }} />}
      {tab === 'generated' && <Async q={q}>{(data) => <>
        <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', marginBottom: 14 }}>
          {data.types.filter((t: any) => !t.custom).map((t: any) => { const I = ICONS[t.key] || FileSpreadsheet; const n = data.rows.filter((r: any) => r.report_type === t.key).length; const ok = w && t.allowed; return (
            <div key={t.key} className={'tile' + (ok ? ' click' : '')} style={t.allowed ? undefined : { opacity: 0.55 }} onClick={ok ? () => setGen({ report_type: t.key, period_start: addDays(today(), -29), period_end: today(), format: 'xlsx', language: lang }) : undefined} title={!t.allowed ? L('Needs another permission', '需要其他权限') : w ? L('Generate this report', '生成此报表') : undefined}>
              <div className="row"><I size={20} color="var(--primary-2)" /><b>{lang === 'zh' ? t.zh : t.en}</b></div>
              <div className="dim" style={{ fontSize: 12.5, marginTop: 6 }}>{n} {L('generated', '份已生成')}</div>
            </div>); })}
        </div>
        <Panel title={L('Generated Reports', '已生成报表')} right={<><Select value={type} onChange={setType} options={[{ value: 'all', label: L('All Types', '全部类型') }].concat(data.types.map((t: any) => ({ value: t.key, label: lang === 'zh' ? t.zh : t.en })))} /><SearchBox value={search} onChange={setSearch} placeholder={L('Search report…', '搜索报表…')} /></>}>
          <Table rows={data.rows} columns={[
            { key: 'name', label: L('Report', '报表'), render: (r: any) => <span className="row" style={{ gap: 6 }}><FileSpreadsheet size={16} color="var(--good)" /><b>{r.name}</b></span> },
            { key: 'report_type', label: L('Type', '类型'), render: (r: any) => typeName(r.report_type) },
            { key: 'period', label: L('Period', '期间'), render: (r: any) => d(r.period_start) + ' ~ ' + d(r.period_end) },
            { key: 'format', label: L('Format', '格式'), render: (r: any) => <span className="tag">{r.format}</span> }, { key: 'language', label: L('Language', '语言'), render: (r: any) => r.language === 'zh' ? '中文' : 'EN' },
            { key: 'created_at', label: L('Generated', '生成时间'), render: (r: any) => dt(r.created_at) }, { key: 'username', label: L('By', '生成人') },
            { key: 'a', label: '', render: (r: any) => <span className="actions">
              <button className="act" title={L('Preview', '预览')} onClick={() => setPreview(r.id)}><Eye size={15} /></button>
              <a className="act" title={L('Download', '下载')} href={authUrl('/reports/' + r.id + '/download')}><Download size={15} /></a>
              {w && <button className="act del" title={L('Delete', '删除')} onClick={() => setDel(r)}><Trash2 size={15} /></button>}
            </span> }
          ]} empty={L('No reports generated yet', '尚未生成报表')} />
        </Panel>
        {gen && <ResourceForm title={L('Generate Report', '生成报表')} path="/reports" method="POST" initial={gen} fields={[
          { name: 'report_type', label: L('Report type', '报表类型'), type: 'select', required: true, options: data.types.filter((t: any) => t.allowed && !t.custom).map((t: any) => ({ value: t.key, label: lang === 'zh' ? t.zh : t.en })) },
          { name: 'name', label: L('Name (optional)', '名称（可选）') },
          { name: 'period_start', label: L('From', '开始日期'), type: 'date', required: true }, { name: 'period_end', label: L('To', '结束日期'), type: 'date', required: true },
          { name: 'format', label: L('Format', '格式'), type: 'select', options: [{ value: 'xlsx', label: 'Excel (.xlsx)' }, { value: 'csv', label: L('CSV (first sheet)', 'CSV（首个工作表）') }, { value: 'pdf', label: L('PDF (print layout)', 'PDF（打印版式）') }, { value: 'json', label: 'JSON' }, { value: 'xml', label: 'XML' }] },
          { name: 'language', label: L('Language', '语言'), type: 'select', required: true, options: LANGS }
        ]} onClose={() => setGen(null)} onSaved={(r) => { q.reload(); if (r && r.id) setPreview(r.id); }} />}
      </>}</Async>}
      {preview !== null && <Preview id={preview} onClose={() => setPreview(null)} />}
      {del && <Confirm danger title={L('Delete report', '删除报表')} message={L('Delete ', '删除 ') + del.name + L(' and its file?', ' 及其文件？')} onConfirm={async () => { await api('/reports/' + del.id, { method: 'DELETE' }); q.reload(); }} onClose={() => setDel(null)} />}
    </>
  );
}
