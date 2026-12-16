import React, { useState } from 'react';
import { Plus, Pencil, Cpu, Camera, Wifi, WifiOff, AlertOctagon, Wrench, KeyRound, Unplug, PlugZap, Eye, Layers, Activity } from 'lucide-react';
import { useApp } from '../lib/app';
import { api, useApi } from '../lib/api';
import { num, dt, d } from '../lib/format';
import { Panel, Kpi, Async, Pill, Btn, Table, SearchBox, Select, Pager, Modal, Tabs, Src, Confirm } from '../components/ui';
import { SensorHealthPanel } from '../components/platform';
import { Donut, LineChart, SERIES, OTHER } from '../components/charts';
import { ResourceForm, FieldDef } from '../components/ResourceForm';
import { useGreenhouses, GhSelect, METRIC } from '../components/common';
import { DeviceControl, subtypeLabel, stateText, SUBTYPE } from '../components/DeviceControl';

const TYPES = ['sensor', 'actuator', 'controller', 'pump', 'camera', 'meter', 'robot', 'other'];
const PROTOCOLS = ['simulated', 'modbus_tcp', 'modbus_rtu', 'mqtt', 'http', 'opcua', 'serial', 'camera'];
const PROTO_NOTE: Record<string, [string, string]> = { serial: ['text lines over USB / RS232', 'USB / RS232 文本行'], camera: ['IP camera still images', 'IP 摄像头抓图'] };
const FIELD_PROTOCOLS = ['modbus_tcp', 'modbus_rtu', 'mqtt', 'opcua', 'serial', 'camera'];

/** Address format and a register_map example for each protocol (shown under the form fields). */
const PROTO_HELP: Record<string, { address: [string, string]; map?: string }> = {
  simulated: { address: ['Not used', '不使用'] },
  http: { address: ['Not used — the device POSTs to /api/ingest with its API key', '不使用 — 设备携带 API 密钥向 /api/ingest 推送'] },
  modbus_tcp: { address: ['host:port, e.g. 192.168.1.30:502', 'host:port，如 192.168.1.30:502'],
    map: '{"unit":1,"read":[{"metric":"temperature","register":0,"type":"int16","scale":0.1,"unit":"°C"},{"metric":"co2","register":10,"fc":4,"unit":"ppm"}],"write":{"type":"coil","address":0}}' },
  modbus_rtu: { address: ['Serial port (COM3, /dev/ttyUSB0) or rtu-tcp://host:port for a transparent RS485 gateway', '串口（COM3、/dev/ttyUSB0），或透明 RS485 网关 rtu-tcp://host:port'],
    map: '{"unit":3,"baud":9600,"parity":"none","timeout_ms":1000,"read":[{"metric":"humidity","register":1,"type":"float32","unit":"%"}],"write":{"type":"register","address":5,"scale":1}}' },
  mqtt: { address: ['Not used — broker is register_map.broker or GHN_MQTT_URL', '不使用 — 代理地址取自 register_map.broker 或 GHN_MQTT_URL'],
    map: '{"broker":"mqtt://192.168.1.10:1883","max_age_s":60,"read":[{"metric":"temperature","topic":"gh01/z1/th1","json_path":"temp","unit":"°C"}],"write":{"topic":"gh01/fan1/set","values":{"on":"ON","off":"OFF"}}}' },
  opcua: { address: ['Not used — endpoint is register_map.endpoint', '不使用 — 端点取自 register_map.endpoint'],
    map: '{"endpoint":"opc.tcp://192.168.1.20:4840","read":[{"metric":"temperature","node_id":"ns=2;s=GH01.Z1.Temp","unit":"°C"}],"write":{"node_id":"ns=2;s=GH01.Fan1.Cmd","data_type":"Boolean"}}' },
  serial: { address: ['Serial port, e.g. COM5 or /dev/ttyUSB0 (USB-serial instrument, Arduino, ESP32). RS485 Modbus devices: use modbus_rtu', '串口，如 COM5 或 /dev/ttyUSB0（USB 串口仪表、Arduino、ESP32）。RS485 Modbus 设备请用 modbus_rtu'],
    map: '{"baud":9600,"poll":"READ\\r\\n","format":"kv","fields":[{"metric":"temperature","key":"T","unit":"°C"},{"metric":"humidity","key":"H","unit":"%"}],"write":{"on":"RELAY ON\\r\\n","off":"RELAY OFF\\r\\n"}}' },
  camera: { address: ['Snapshot URL of the IP camera (one JPEG/PNG still image, max 1 MB), e.g. http://192.168.1.64/ISAPI/Streaming/channels/102/picture. RTSP video streams are not supported. Login: GHN_CAMERA_USERNAME / GHN_CAMERA_PASSWORD on the server (HTTP Basic).', 'IP 摄像头的抓图 URL（单张 JPEG/PNG，最大 1 MB），如 http://192.168.1.64/ISAPI/Streaming/channels/102/picture。不支持 RTSP 视频流。登录：在服务器上设置 GHN_CAMERA_USERNAME / GHN_CAMERA_PASSWORD（HTTP Basic）。'],
    map: '{"interval_min":60,"hours":[6,20],"analyse":true}' }
};

function TestConnection({ id }: { id: number }) {
  const { L } = useApp();
  const [busy, setBusy] = useState(false); const [res, setRes] = useState<any>(null);
  const run = async () => { setBusy(true); setRes(null); try { setRes(await api('/devices/' + id + '/test', { method: 'POST' })); } catch (e) { setRes({ ok: false, error: (e as Error).message }); } finally { setBusy(false); } };
  return <>
    <Btn size="sm" icon={<Activity size={14} />} busy={busy} onClick={run}>{L('Test connection', '测试连接')}</Btn>
    {res && <div className="tile mt" style={{ flexBasis: '100%', borderColor: res.ok ? 'var(--good)' : 'var(--critical)' }}>
      <b>{res.ok ? L('Device answered', '设备已响应') : L('No valid answer', '无有效响应')}</b>{res.ms !== undefined && <span className="dim"> · {res.ms} ms</span>}
      {res.ok && res.readings && res.readings.length > 0 && <div style={{ marginTop: 4 }}>{res.readings.map((r: any) => <span key={r.metric} style={{ marginRight: 14 }}>{r.metric} = <b>{r.value}</b> {r.unit}</span>)}</div>}
      {res.ok && res.readings && res.readings.length === 0 && res.protocol !== 'camera' && <div className="dim" style={{ marginTop: 4 }}>{L('Connected; no read entries configured (actuator).', '已连接；未配置读取项（执行器）。')}</div>}
      {res.note && <div className="dim" style={{ marginTop: 4 }}>{res.note}</div>}
      {res.ok && res.image && <img src={res.image} alt="" style={{ display: 'block', maxWidth: 360, maxHeight: 240, marginTop: 6, borderRadius: 6 }} />}
      {!res.ok && <div className="down" style={{ marginTop: 4, whiteSpace: 'normal' }}>{res.error}</div>}
      {res.protocol !== 'camera' && <div className="dim" style={{ fontSize: 12, marginTop: 4 }}>{L('One read only; nothing is stored. The engine polls the device every tick.', '仅读取一次，不保存数据。引擎每个周期轮询该设备。')}</div>}
    </div>}
  </>;
}

/** Last exchanges with the device (reads, writes, pushes) with timing and errors; kept in server memory. */
function CommLog({ id }: { id: number }) {
  const { L, can, toast } = useApp();
  const [errors, setErrors] = useState(false); const [dir, setDir] = useState('');
  const q = useApi<any>('/devices/' + id + '/comm-log?limit=100' + (errors ? '&errors=1' : '') + (dir ? '&dir=' + dir : ''), { refreshMs: 5000 });
  const DIR: Record<string, [string, string]> = { read: ['Read', '读取'], write: ['Write', '写入'], push: ['Push', '推送'] };
  const lt = (s: string | null) => s ? new Date(s).toLocaleTimeString() : '—';
  const clear = async () => { try { await api('/devices/' + id + '/comm-log', { method: 'DELETE' }); q.reload(true); toast(L('Log cleared', '日志已清空'), 'success'); } catch (e) { toast((e as Error).message, 'error'); } };
  return <Async q={q}>{(c: any) => <>
    <div className="row wrap" style={{ gap: 14, marginBottom: 8, fontSize: 13 }}>
      <span>{L('OK', '成功')}: <b>{c.stats.ok}</b></span><span>{L('Failed', '失败')}: <b className={c.stats.fail ? 'down' : ''}>{c.stats.fail}</b></span>
      <span>{L('Average', '平均')}: <b>{c.stats.avg_ms === null ? '—' : num(c.stats.avg_ms, 1) + ' ms'}</b></span>
      <span className="dim">{L('Last OK', '最近成功')} {lt(c.stats.last_ok)} · {L('last failure', '最近失败')} {lt(c.stats.last_fail)}</span>
      <div className="spacer" />
      <Select value={dir} onChange={setDir} options={[{ value: '', label: L('All directions', '全部方向') }, { value: 'read', label: L('Reads', '读取') }, { value: 'write', label: L('Writes', '写入') }, { value: 'push', label: L('Pushes', '推送') }]} />
      <label className="row" style={{ gap: 4 }}><input type="checkbox" checked={errors} onChange={(e) => setErrors(e.target.checked)} />{L('Errors only', '仅错误')}</label>
      {can('devices:write') && <Btn size="sm" onClick={clear}>{L('Clear', '清空')}</Btn>}
    </div>
    <Table rows={c.entries} rowKey={(r: any, i: number) => r.at + i} empty={L('No exchanges recorded since the server started.', '自服务器启动以来无通信记录。')} columns={[
      { key: 'at', label: L('Time', '时间'), render: (r: any) => new Date(r.at).toLocaleTimeString() },
      { key: 'dir', label: L('Direction', '方向'), render: (r: any) => DIR[r.dir] ? L(DIR[r.dir][0], DIR[r.dir][1]) : r.dir },
      { key: 'ok', label: L('Result', '结果'), render: (r: any) => <Pill status={r.ok ? 'good' : 'at_risk'} label={r.ok ? L('OK', '成功') : L('Failed', '失败')} /> },
      { key: 'ms', label: 'ms', render: (r: any) => r.ms === null ? '—' : num(r.ms, 1) },
      { key: 'detail', label: L('Data / error', '数据 / 错误'), render: (r: any) => <span style={{ whiteSpace: 'normal', fontSize: 12.5 }}>{r.detail}{r.error && <span className="down">{r.detail ? ' — ' : ''}{r.error}</span>}</span> }]} />
    <div className="dim" style={{ fontSize: 12, marginTop: 6 }}>{L('The last ' + c.kept + ' exchanges per device, kept in memory since ' + lt(c.stats.since) + '; cleared when the server restarts.', '每台设备保留最近 ' + c.kept + ' 次通信，自 ' + lt(c.stats.since) + ' 起保存在内存中；服务器重启后清空。')}</div>
  </>}</Async>;
}

/** Stored communication history (IOT-010): failures, recoveries and hourly counters, kept for retention.days. */
function CommHistory({ id }: { id: number }) {
  const { L } = useApp();
  const [days, setDays] = useState('7');
  const q = useApi<any>('/devices/' + id + '/comm-history?days=' + days, { deps: [days] });
  return <div className="mt">
    <div className="row" style={{ marginBottom: 8, gap: 8 }}><b>{L('Stored history', '历史记录')}</b><div className="spacer" />
      <Select value={days} onChange={setDays} options={[['1', L('24 hours', '24 小时')], ['7', L('7 days', '7 天')], ['30', L('30 days', '30 天')], ['90', L('90 days', '90 天')]].map((o) => ({ value: o[0], label: o[1] }))} /></div>
    <Async q={q}>{(h: any) => <>
      <div className="row wrap" style={{ gap: 14, marginBottom: 8, fontSize: 13 }}>
        <span>{L('OK', '成功')}: <b>{num(h.totals.ok, 0)}</b></span><span>{L('Failed', '失败')}: <b className={h.totals.fail ? 'down' : ''}>{num(h.totals.fail, 0)}</b>{h.totals.fail_pct !== null && <span className="dim"> ({num(h.totals.fail_pct, 1)} %)</span>}</span>
        <span>{L('Average', '平均')}: <b>{h.totals.avg_ms === null ? '—' : num(h.totals.avg_ms, 1) + ' ms'}</b></span><span>{L('Outages recovered', '已恢复中断')}: <b>{h.totals.outages}</b></span>
      </div>
      {h.hourly.length > 1 && <LineChart x={h.hourly.map((r: any) => String(r.hour).slice(5, 13).replace('T', ' ') + 'h')} series={[{ name: L('Failures', '失败'), color: 'var(--critical)', values: h.hourly.map((r: any) => r.fail) }, { name: L('OK', '成功'), color: SERIES[0], values: h.hourly.map((r: any) => r.ok) }]} height={160} />}
      <Table rows={h.events} rowKey={(r: any, i: number) => r.at + r.kind + i} empty={L('No failures stored in this period.', '此期间无失败记录。')} columns={[
        { key: 'at', label: L('Time', '时间'), render: (r: any) => dt(r.at) },
        { key: 'kind', label: L('Event', '事件'), render: (r: any) => <Pill status={r.kind === 'error' ? 'at_risk' : 'good'} label={r.kind === 'error' ? L('Failure', '失败') : L('Recovered', '恢复')} /> },
        { key: 'repeats', label: L('Count', '次数'), render: (r: any) => r.repeats },
        { key: 'dir', label: L('Direction', '方向'), render: (r: any) => r.dir || '—' },
        { key: 'error', label: L('Error / detail', '错误 / 详情'), render: (r: any) => <span style={{ whiteSpace: 'normal', fontSize: 12.5 }}>{r.error ? <span className="down">{r.error}</span> : r.detail}</span> }]} />
      <div className="dim" style={{ fontSize: 12, marginTop: 6 }}>{L('Stored in the database: at most one failure row per minute (Count = failures it stands for), a row when the device answers again, and hourly totals. Kept for the data retention period.', '保存在数据库中：每分钟最多一条失败记录（次数 = 其代表的失败次数），设备恢复应答时记一条，并按小时汇总。保留期同数据保留设置。')}</div>
    </>}</Async>
  </div>;
}

/** IP camera: capture a photo now and show the latest photos it stored in Crop Vision. */
function CameraPhotos({ id, canWrite }: { id: number; canWrite: boolean }) {
  const { L, toast } = useApp();
  const q = useApi<any>('/vision/images?device_id=' + id);
  const [busy, setBusy] = useState(false);
  const shoot = async () => {
    setBusy(true);
    try { const r = await api<any>('/devices/' + id + '/capture', { method: 'POST' }); toast(L('Photo #' + r.id + ' stored', '照片 #' + r.id + ' 已保存') + (r.analysis ? ' · ' + L('canopy', '冠层') + ' ' + num(r.analysis.canopy_pct, 1) + ' %' : r.analysis_error ? ' · ' + r.analysis_error : ''), 'success'); q.reload(true); }
    catch (e) { toast((e as Error).message, 'error'); } finally { setBusy(false); }
  };
  return <div className="mt">
    <div className="row" style={{ marginBottom: 8 }}><b>{L('Photos from this camera', '此摄像头的照片')}</b><div className="spacer" />{canWrite && <Btn size="sm" kind="accent" icon={<Camera size={14} />} busy={busy} onClick={shoot}>{L('Capture now', '立即抓拍')}</Btn>}</div>
    <Async q={q}>{(c: any) => c.rows.length ? <Table rows={c.rows.slice(0, 10)} columns={[
      { key: 'taken_at', label: L('Taken', '拍摄时间'), render: (r: any) => dt(r.taken_at) },
      { key: 'size', label: L('Size', '尺寸'), render: (r: any) => r.width ? r.width + '×' + r.height : '—' },
      { key: 'canopy_pct', label: L('Canopy', '冠层'), render: (r: any) => r.canopy_pct === null ? '—' : num(r.canopy_pct, 1) + ' %' },
      { key: 'symptom_pct', label: L('Symptoms', '症状'), render: (r: any) => r.symptom_pct === null ? '—' : num(r.symptom_pct, 1) + ' %' + (r.top_class ? ' · ' + r.top_class : '') },
      { key: 'id', label: '', render: (r: any) => <a href={'/vision?image=' + r.id}>{L('Open in Crop Vision', '在作物视觉中打开')}</a> }]} />
      : <div className="dim">{L('No photos yet. Set interval_min in the options to capture on a schedule, or use Capture now.', '暂无照片。在选项中设置 interval_min 可定时抓拍，或点击立即抓拍。')}</div>}</Async>
  </div>;
}

function DeviceDetail({ id, onClose, onChanged }: { id: number; onClose: () => void; onChanged: () => void }) {
  const { L, lang, can, toast } = useApp();
  const dev = useApi<any>('/devices/' + id, { refreshMs: 10000 });
  const [tab, setTab] = useState('readings'); const [hours, setHours] = useState('24');
  const rd = useApi<any>(tab === 'readings' ? '/devices/' + id + '/readings?hours=' + hours : null);
  const cmds = useApi<any>(tab === 'commands' ? '/devices/' + id + '/commands' : null, { refreshMs: 10000 });
  const gh = useApi<any>(dev.data && dev.data.greenhouse_id ? '/greenhouses/' + dev.data.greenhouse_id : null);
  const [key, setKey] = useState<string | null>(null); const [confirmKey, setConfirmKey] = useState(false);
  const sim = async (what: string) => { try { await api('/simulation/devices/' + id + '/' + what, { method: 'POST' }); toast(what === 'disconnect' ? L('Simulated link loss — the device goes offline after 3 failed polls', '已模拟通信中断 — 连续3次轮询失败后设备离线') : L('Link restored', '通信已恢复'), 'info'); } catch (e) { toast((e as Error).message, 'error'); } };
  return (
    <Modal wide title={<span className="row"><Cpu size={18} />{dev.data ? dev.data.code + ' · ' + dev.data.name : L('Device', '设备')}</span>} onClose={onClose}>
      <Async q={dev}>{(x) => {
        const series: Record<string, any[]> = {};
        if (rd.data) rd.data.rows.slice().reverse().forEach((r: any) => { if (r.quality !== 'good') return; (series[r.metric] = series[r.metric] || []).push(r); });
        return <>
          <div className="grid" style={{ gridTemplateColumns: 'minmax(0,1fr) minmax(0,1fr)', gap: 16 }}>
            <dl className="kv">
              <dt>{L('Type', '类型')}</dt><dd>{x.device_type} · {subtypeLabel(x.subtype, lang)}</dd>
              <dt>{L('Location', '位置')}</dt><dd>{x.greenhouse_code || '—'}{x.zone_code ? ' / ' + x.zone_code : ''}</dd>
              <dt>{L('Protocol', '协议')}</dt><dd>{x.protocol === 'simulated' ? <span className="src sim">SIM</span> : x.protocol}{x.address ? ' · ' + x.address : ''}{x.ip_address ? ' · ' + x.ip_address : ''}{PROTO_NOTE[x.protocol] && <span className="down" style={{ fontWeight: 500 }}> ({L(PROTO_NOTE[x.protocol][0], PROTO_NOTE[x.protocol][1])})</span>}</dd>
              <dt>{L('Manufacturer / Model', '厂商 / 型号')}</dt><dd>{(x.manufacturer || '—') + ' / ' + (x.model || '—')}</dd>
              <dt>{L('Serial no.', '序列号')}</dt><dd>{x.serial_no || '—'}</dd>
            </dl>
            <dl className="kv">
              <dt>{L('Status', '状态')}</dt><dd><Pill status={x.status} /></dd>
              <dt>{L('State', '运行状态')}</dt><dd>{stateText(x.state, L)}</dd>
              <dt>{L('Last seen', '最后通信')}</dt><dd>{dt(x.last_seen_at)}</dd>
              <dt>{L('Operating hours', '运行小时')}</dt><dd>{num(x.operating_hours, 1)} h</dd>
              <dt>{L('Calibration due', '校准到期')}</dt><dd>{d(x.calibration_due)}</dd>
            </dl>
          </div>
          <div className="row wrap mt">
            {gh.data && <DeviceControl device={x} mode={gh.data.control_mode} onDone={() => { dev.reload(true); onChanged(); }} />}
            <div className="spacer" />
            {can('devices:write') && x.protocol === 'simulated' && <><Btn size="sm" icon={<Unplug size={14} />} onClick={() => sim('disconnect')}>{L('Simulate link loss', '模拟通信中断')}</Btn><Btn size="sm" icon={<PlugZap size={14} />} onClick={() => sim('reconnect')}>{L('Restore link', '恢复通信')}</Btn></>}
            {can('devices:write') && FIELD_PROTOCOLS.indexOf(x.protocol) >= 0 && <TestConnection id={id} />}
            {can('devices:write') && x.protocol === 'http' && <Btn size="sm" icon={<KeyRound size={14} />} onClick={() => setConfirmKey(true)}>{x.has_api_key ? L('Rotate API key', '更换 API 密钥') : L('Generate API key', '生成 API 密钥')}</Btn>}
          </div>
          {key && <div className="tile mt" style={{ borderColor: 'var(--warning)' }}><b>{L('Device API key (shown once):', '设备 API 密钥（仅显示一次）：')}</b><code style={{ display: 'block', marginTop: 6, wordBreak: 'break-all', userSelect: 'all' }}>{key}</code><span className="dim" style={{ fontSize: 12.5 }}>{L('Send it in the X-Device-Key header to POST /api/ingest.', '设备在 X-Device-Key 请求头中携带该密钥调用 POST /api/ingest。')}</span></div>}
          {x.protocol === 'camera' && <CameraPhotos id={id} canWrite={can('devices:write')} />}
          {x.subtype === 'watchdog' && <HeartbeatInfo id={id} />}
          <div className="mt"><Tabs value={x.protocol === 'camera' ? 'comm' : tab} onChange={setTab} tabs={(x.protocol === 'camera' ? [] : [{ key: 'readings', label: L('Readings', '读数') }, { key: 'commands', label: L('Command Log', '命令记录') }]).concat([{ key: 'comm', label: L('Communication', '通信记录') }, { key: 'service', label: L('Service History', '维修记录') }])} /></div>
          {(tab === 'comm' || (x.protocol === 'camera' && tab !== 'service')) && <CommLog id={id} />}
          {tab === 'comm' && <CommHistory id={id} />}
          {tab === 'service' && <ServiceHistory id={id} />}
          {tab === 'readings' && x.protocol !== 'camera' && <>
            <div className="row" style={{ marginBottom: 8 }}><Select value={hours} onChange={setHours} options={[{ value: '6', label: L('Last 6 h', '近6小时') }, { value: '24', label: L('Last 24 h', '近24小时') }, { value: '168', label: L('Last 7 days', '近7天') }]} /><span className="dim" style={{ fontSize: 12.5 }}>{L('Only readings that passed range validation are plotted.', '仅绘制通过范围校验的读数。')}</span></div>
            <Async q={rd}>{() => Object.keys(series).length ? <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))' }}>{Object.keys(series).map((m) => { const def = METRIC[m]; const rows = series[m]; return <div key={m} className="tile"><div className="row" style={{ marginBottom: 6 }}><b>{def ? (lang === 'zh' ? def.zh : def.en) : m}</b><div className="spacer" /><Src source={rows[rows.length - 1].source} /></div><LineChart height={170} x={rows.map((r: any) => r.recorded_at)} xFormat={(s) => String(s).slice(11, 16)} series={[{ name: def ? (lang === 'zh' ? def.zh : def.en) : m, color: 'var(--s1)', values: rows.map((r: any) => Number(r.value)) }]} unit={rows[0].unit} markers={false} digits={def ? def.digits : 1} /></div>; })}</div> : <div className="empty">{L('No readings in this period (actuators report state, not readings).', '该期间无读数（执行器仅上报状态）。')}</div>}</Async>
          </>}
          {tab === 'commands' && <Async q={cmds}>{(c) => <Table rows={c.rows} columns={[{ key: 'created_at', label: L('Time', '时间'), render: (r: any) => dt(r.created_at) }, { key: 'command', label: L('Command', '命令'), render: (r: any) => r.command + (r.value ? ' ' + r.value : '') }, { key: 'origin', label: L('Origin', '来源') }, { key: 'username', label: L('User', '用户') }, { key: 'status', label: L('Result', '结果'), render: (r: any) => <Pill status={r.status === 'acknowledged' ? 'ok' : r.status} label={r.status === 'acknowledged' ? L('Acknowledged', '已确认') : undefined} /> }, { key: 'reason', label: L('Reason', '原因'), render: (r: any) => <span style={{ whiteSpace: 'normal' }}>{r.reason || ''}</span> }]} empty={L('No commands', '无命令记录')} />}</Async>}
          {confirmKey && <Confirm title={L('Generate device API key', '生成设备 API 密钥')} message={L('Any previous key for this device stops working immediately. Continue?', '该设备原有密钥将立即失效。是否继续？')} onConfirm={async () => { const r = await api('/devices/' + id + '/api-key', { method: 'POST' }); setKey(r.api_key); dev.reload(true); }} onClose={() => setConfirmKey(false)} />}
        </>;
      }}</Async>
    </Modal>
  );
}

/** Work orders, parts, preventive plans and lifecycle of one device (GET /devices/:id/service-history). */
function ServiceHistory({ id }: { id: number }) {
  const { L } = useApp();
  const q = useApi<any>('/devices/' + id + '/service-history');
  return <Async q={q}>{(h) => <>
    <div className="row wrap" style={{ gap: 18, fontSize: 13, marginBottom: 8 }}>
      <span>{L('Work orders', '工单')}: <b>{h.totals.orders}</b> ({L('breakdowns', '故障')} {h.totals.corrective})</span>
      <span>{L('Downtime', '停机')}: <b>{num(h.totals.downtime_hours, 1)} h</b></span><span>{L('Cost', '费用')}: <b>{num(h.totals.cost, 0)}</b></span>
      <span>MTBF: <b>{h.totals.mtbf_days === null ? '—' : num(h.totals.mtbf_days, 1) + ' d'}</b></span>
      <span>{L('Age', '使用年限')}: <b>{h.device.age_years === null ? '—' : num(h.device.age_years, 1) + ' y'}</b>{h.device.expected_life_years ? ' / ' + num(h.device.expected_life_years, 1) + ' y' : ''}</span>
    </div>
    <Table rows={h.orders} columns={[{ key: 'wo_no', label: L('Work order', '工单'), render: (r: any) => <b>{r.wo_no}</b> }, { key: 'created_at', label: L('Opened', '开立'), render: (r: any) => dt(r.created_at) }, { key: 'mtype', label: L('Type', '类型'), render: (r: any) => <span className="tag">{r.mtype}</span> }, { key: 'issue', label: L('Issue', '问题') }, { key: 'technician_name', label: L('Technician', '技术员'), render: (r: any) => r.technician_name || '—' }, { key: 'parts', label: L('Parts', '备件'), num: true }, { key: 'downtime_hours', label: L('Downtime h', '停机 h'), num: true, render: (r: any) => num(r.downtime_hours, 1) }, { key: 'cost', label: L('Cost', '费用'), num: true, render: (r: any) => num(r.cost, 0) }, { key: 'status', label: L('Status', '状态'), render: (r: any) => <Pill status={r.status} /> }]} />
    {h.plans.length > 0 && <p className="dim" style={{ fontSize: 12.5 }}>{L('Preventive plans', '预防性维护')}: {h.plans.map((p: any) => p.task + ' (' + L('next ', '下次 ') + String(p.next_due).slice(0, 10) + ')').join(' · ')}</p>}
  </>}</Async>;
}

/** Server heartbeat delivered to this watchdog device (cps/heartbeat.js). */
function HeartbeatInfo({ id }: { id: number }) {
  const { L } = useApp();
  const q = useApi<any>('/cps/heartbeat', { refreshMs: 5000 });
  return <Async q={q}>{(h) => { const e = (h.devices || []).filter((x: any) => x.device_id === id)[0];
    return <div className="tile mt" style={{ fontSize: 13 }}>
      <b>{L('Server heartbeat', '服务器心跳')}</b>: {h.enabled ? L('every ', '每 ') + h.period_s + ' s' : L('off (Settings → Costs & Budgets)', '已关闭（设置 → 成本与预算）')}
      {e && <> · {e.pull ? L('sent with each command poll', '随每次命令轮询下发') : <>{L('last delivered', '最近送达')} {e.last_ok_at ? e.last_ok_at.slice(11, 19) + ' (' + e.last_seq + ')' : '—'}{e.fails ? <span className="down"> · {e.fails} {L('failed', '次失败')}: {e.last_error}</span> : null}</>}</>}
      <div className="dim" style={{ marginTop: 4 }}>{L('Program the controller to ignore server commands and run its local safe program when the counter has not changed for ', '请在控制器中编程：计数在 ')}{h.recommended_timeout_s || '—'} s{L('.', ' 秒内未变化时，忽略服务器命令并运行本地安全程序。')}</div>
    </div>; }}</Async>;
}

export default function Equipment() {
  const { L, lang, can } = useApp();
  const ghs = useGreenhouses();
  const [gh, setGh] = useState<any>('all'); const [type, setType] = useState('all'); const [status, setStatus] = useState('all'); const [search, setSearch] = useState(''); const [page, setPage] = useState(1); const [pageSize, setPageSize] = useState(20);
  const [open, setOpen] = useState<number | null>(null); const [form, setForm] = useState<any>(null);
  const stats = useApi<any>('/devices-stats', { refreshMs: 30000 });
  const q = useApi<any>('/devices?page=' + page + '&pageSize=' + pageSize + '&greenhouse_id=' + gh + '&device_type=' + type + '&status=' + status + '&search=' + encodeURIComponent(search), { refreshMs: 15000 });
  const fields: FieldDef[] = [
    { name: 'code', label: L('Device code', '设备编码'), required: true }, { name: 'name', label: L('Name', '名称'), required: true },
    { name: 'device_type', label: L('Device type', '设备类型'), type: 'select', required: true, options: TYPES.map((t) => ({ value: t, label: t })) },
    { name: 'subtype', label: L('Subtype', '子类型'), type: 'select', required: true, options: Object.keys(SUBTYPE).map((s) => ({ value: s, label: subtypeLabel(s, lang) })) },
    { name: 'greenhouse_id', label: L('Greenhouse', '温室'), type: 'select', optionsFrom: { path: '/greenhouses?pageSize=100', label: (r) => r.code } },
    { name: 'zone_id', label: L('Zone', '区域'), type: 'select', optionsFrom: { path: '/zones?pageSize=300', label: (r) => r.greenhouse_code + ' / ' + r.code } },
    { name: 'protocol', label: L('Protocol', '通信协议'), type: 'select', required: true, options: PROTOCOLS.map((p) => ({ value: p, label: p + (PROTO_NOTE[p] ? ' — ' + L(PROTO_NOTE[p][0], PROTO_NOTE[p][1]) : '') })) },
    { name: 'address', label: L('Address', '地址'), hint: (v: any) => { const h = PROTO_HELP[v.protocol]; return h ? L(h.address[0], h.address[1]) : ''; } },
    { name: 'ip_address', label: L('IP address (inventory only)', 'IP 地址（仅登记）') },
    { name: 'register_map', label: L('Register / point map (JSON)', '寄存器 / 点位映射 (JSON)'), type: 'textarea', rows: 5, showIf: (v: any) => FIELD_PROTOCOLS.indexOf(v.protocol) >= 0,
      hint: (v: any) => { const h = PROTO_HELP[v.protocol]; return h && h.map ? <>{L('Example', '示例')}: <code style={{ wordBreak: 'break-all' }}>{h.map}</code><br />{L('Credentials never go here: set GHN_MQTT_USERNAME/PASSWORD or GHN_OPCUA_USERNAME/PASSWORD on the server. Checked when saved.', '凭据不可写在此处：请在服务器上设置 GHN_MQTT_USERNAME/PASSWORD 或 GHN_OPCUA_USERNAME/PASSWORD。保存时会校验。')}</> : ''; } },
    { name: 'manufacturer', label: L('Manufacturer', '厂商') }, { name: 'model', label: L('Model', '型号') }, { name: 'serial_no', label: L('Serial no.', '序列号') },
    { name: 'install_date', label: L('Install date', '安装日期'), type: 'date' }, { name: 'calibration_due', label: L('Calibration due', '校准到期'), type: 'date' },
    { name: 'poll_interval_s', label: L('Read every (s)', '读取间隔（秒）'), type: 'number', hint: L('Empty: every engine cycle (5 s). Longer for slow meters or metered links; offline after 3 missed reads.', '空：每个引擎周期（5 秒）。慢速仪表或计量链路可设更长；连续 3 次读取失败判为离线。') },
    { name: 'expected_life_years', label: L('Expected life (years)', '预期寿命（年）'), type: 'number' }, { name: 'replacement_cost', label: L('Replacement cost', '更换成本'), type: 'number' }, { name: 'retired_on', label: L('Retired on', '退役日期'), type: 'date' },
    { name: 'pos_x', label: L('Position X (m)', '位置 X (m)'), type: 'number' }, { name: 'pos_y', label: L('Position Y (m)', '位置 Y (m)'), type: 'number' }, { name: 'pos_z', label: L('Height Z (m)', '高度 Z (m)'), type: 'number' },
    { name: 'is_critical', label: L('Critical device', '关键设备'), type: 'bool' },
    { name: 'valid_ranges', label: L('Valid ranges (override, JSON)', '有效范围（覆盖，JSON）'), type: 'textarea', rows: 2, showIf: (v: any) => v.device_type === 'sensor' || v.device_type === 'meter',
      hint: L('Only for metrics where this device differs from the site ranges (Settings → Costs & Budgets → Valid Sensor Ranges), e.g. {"temperature": [-10, 50]}. Leave empty to use the site ranges.', '仅填写与站点范围（设置 → 成本与预算 → 传感器有效范围）不同的指标，如 {"temperature": [-10, 50]}。留空则使用站点范围。') }
  ];
  return (
    <>
      <div className="page-head"><h1 className="page-title">{L('Equipment & Devices', '设备与装置')}</h1><div className="spacer" />
        {can('devices:write') && <Btn kind="accent" icon={<Plus size={16} />} onClick={() => setForm({ protocol: 'modbus_tcp', device_type: 'sensor' })}>{L('Register Device', '注册设备')}</Btn>}
      </div>
      <Async q={stats}>{(s) => <div className="kpis">
        <Kpi icon={<Cpu size={24} />} color="var(--s2)" label={L('Total Devices', '设备总数')} value={s.by_status.total} />
        <Kpi icon={<Wifi size={24} />} color="var(--good)" label={L('Online', '在线')} value={s.by_status.online || 0} sub={<span className="dim">{num(s.by_status.total ? 100 * (s.by_status.online || 0) / s.by_status.total : 0, 1)}%</span>} />
        <Kpi icon={<WifiOff size={24} />} color="var(--text-3)" label={L('Offline', '离线')} value={s.by_status.offline || 0} />
        <Kpi icon={<AlertOctagon size={24} />} color="var(--critical)" label={L('Fault', '故障')} value={s.by_status.fault || 0} />
        <Kpi icon={<Wrench size={24} />} color="var(--warning)" label={L('Maintenance', '维护中')} value={s.by_status.maintenance || 0} />
        <Kpi icon={<Layers size={24} />} color="var(--s5)" label={L('Zones', '区域')} value={s.groups} />
      </div>}</Async>
      <div className="grid" style={{ gridTemplateColumns: 'minmax(0,2.4fr) minmax(0,1fr)', alignItems: 'start' }}>
        <Panel title={L('Device List', '设备列表')} right={<>
          <GhSelect list={ghs.list} value={gh} all onChange={(v) => { setGh(v); setPage(1); }} />
          <Select value={type} onChange={(v) => { setType(v); setPage(1); }} options={[{ value: 'all', label: L('All Types', '全部类型') }].concat(TYPES.map((t) => ({ value: t, label: t })))} />
          <Select value={status} onChange={(v) => { setStatus(v); setPage(1); }} options={[{ value: 'all', label: L('All Status', '全部状态') }].concat(['online', 'offline', 'fault', 'maintenance'].map((t) => ({ value: t, label: t })))} />
          <SearchBox value={search} onChange={(v) => { setSearch(v); setPage(1); }} placeholder={L('Code, name, IP…', '编码、名称、IP…')} /></>}>
          <Async q={q}>{(data) => <>
            <Table rows={data.rows} onRowClick={(r: any) => setOpen(r.id)} columns={[
              { key: 'code', label: L('Code', '编码'), render: (r: any) => <b>{r.code}</b> }, { key: 'name', label: L('Name', '名称') },
              { key: 'subtype', label: L('Type', '类型'), render: (r: any) => subtypeLabel(r.subtype, lang) }, { key: 'loc', label: L('Location', '位置'), render: (r: any) => (r.greenhouse_code || '—') + (r.zone_code ? ' / ' + r.zone_code : '') },
              { key: 'protocol', label: L('Protocol', '协议'), render: (r: any) => r.protocol === 'simulated' ? <span className="src sim">SIM</span> : <span className="tag">{r.protocol}</span> },
              { key: 'state', label: L('State', '运行'), render: (r: any) => stateText(r.state, L) }, { key: 'status', label: L('Status', '状态'), render: (r: any) => <Pill status={r.status} /> },
              { key: 'last_seen_at', label: L('Last seen', '最后通信'), render: (r: any) => dt(r.last_seen_at) },
              { key: 'a', label: '', render: (r: any) => <span className="actions"><button className="act" title={L('Details', '详情')} onClick={(e) => { e.stopPropagation(); setOpen(r.id); }}><Eye size={15} /></button>{can('devices:write') && <button className="act" title={L('Edit', '编辑')} onClick={(e) => { e.stopPropagation(); setForm(r); }}><Pencil size={15} /></button>}</span> }
            ]} />
            <Pager page={data.page} pageSize={data.pageSize} total={data.total} onPage={setPage} onPageSize={(n) => { setPageSize(n); setPage(1); }} />
          </>}</Async>
        </Panel>
        <Panel title={L('Devices by Type', '设备类型分布')}>
          <Async q={stats}>{(s) => { const top = s.by_type.slice(0, 6); const rest = s.by_type.slice(6).reduce((a: number, x: any) => a + x.n, 0);
            return <Donut data={top.map((t: any, i: number) => ({ label: t.device_type, value: t.n, color: SERIES[i] })).concat(rest ? [{ label: L('Other', '其他'), value: rest, color: OTHER }] : [])} center={s.by_status.total} sub={L('devices', '台设备')} size={160} />; }}</Async>
        </Panel>
      </div>
      {can('devices:read') && <SensorHealthPanel />}
      {open !== null && <DeviceDetail id={open} onClose={() => setOpen(null)} onChanged={() => q.reload(true)} />}
      {form && <ResourceForm title={form.id ? L('Edit Device', '编辑设备') + ' ' + form.code : L('Register Device', '注册设备')} path="/devices" id={form.id} fields={fields} initial={form} onClose={() => setForm(null)} onSaved={() => { q.reload(); stats.reload(); }} />}
    </>
  );
}
