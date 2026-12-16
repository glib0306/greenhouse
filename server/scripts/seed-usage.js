'use strict';
/**
 * DEMO activity through a running API, so that the tables that only fill while the system is used are not empty in
 * the demo database: ledger journals, budgets, exchange rates, purchase requisitions, a recall drill, training and
 * safety records, spare parts on work orders, device commands, settings history, sign-in security events, recovery
 * codes, face sign-in samples, a field-device sync session, a replication link with a copy, reports and a backup.
 *
 * Everything goes through the same API checks, permissions and audit log as the screens. Texts say DEMO.
 * Run it on a freshly seeded demo database only (it signs in as the seeded "admin" with the demo password):
 *
 *   npm run db:seed-usage -- --port=4000          (API base http://127.0.0.1:<port>)
 *
 * Steps that fail are reported and skipped; the script exits 1 if any failed.
 */
const http = require('http');
const crypto = require('crypto');

const arg = function (k, d) { const a = process.argv.find(function (x) { return x.indexOf('--' + k + '=') === 0; }); return a ? a.slice(k.length + 3) : d; };
const PORT = Number(arg('port', process.env.GHN_API_PORT || 4000));
const PW = arg('password', 'Admin@2025');
const ADMIN = arg('user', 'admin');

let TOKEN = null;
function call(method, path, body, tok, headers) {
  return new Promise(function (resolve, reject) {
    const data = body !== undefined ? Buffer.from(JSON.stringify(body)) : null;
    const h = Object.assign({ 'Content-Type': 'application/json' }, data ? { 'Content-Length': data.length } : {}, (tok || TOKEN) ? { Authorization: 'Bearer ' + (tok || TOKEN) } : {}, headers || {});
    const req = http.request({ host: '127.0.0.1', port: PORT, method: method, path: '/api' + path, headers: h }, function (res) {
      const chunks = []; res.on('data', function (c) { chunks.push(c); });
      res.on('end', function () { const raw = Buffer.concat(chunks).toString(); let j = null; try { j = raw ? JSON.parse(raw) : null; } catch (e) { j = raw; } resolve({ status: res.statusCode, body: j }); });
    });
    req.on('error', reject); if (data) req.write(data); req.end();
  });
}
const ok = function (r) { return r && r.status >= 200 && r.status < 300; };
async function must(label, p) { const r = await p; if (!ok(r)) throw new Error(label + ': HTTP ' + r.status + ' ' + JSON.stringify(r.body).slice(0, 300)); return r.body; }
const sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
const pad = function (n) { return String(n).padStart(2, '0'); };
const day = function (n) { const d = new Date(); d.setDate(d.getDate() + n); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); };
let seed = 20261216;
const rnd = function () { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
const pick = function (a) { return a[Math.floor(rnd() * a.length)]; };
const login = async function (u, p) { return (await must('sign in ' + u, call('POST', '/auth/login', { username: u, password: p || PW }, 'none'))).token; };

const done = [], failed = [];
async function step(name, fn) {
  try { const r = await fn(); done.push(name + (r !== undefined ? ': ' + r : '')); console.log('  ok   ' + name + (r !== undefined ? ': ' + r : '')); }
  catch (e) { failed.push(name); console.log('  FAIL ' + name + ': ' + e.message); }
}
const rows = async function (path) { const b = await must(path, call('GET', path)); return b.rows || b; };

(async function () {
  console.log('[usage] API http://127.0.0.1:' + PORT);
  TOKEN = await login(ADMIN);
  const ghs = await rows('/greenhouses?pageSize=100');
  const emps = await rows('/employees?pageSize=100');
  const mats = (await rows('/materials?pageSize=200&status=active')).filter(function (m) { return Number(m.current_stock) > 0; });
  const devices = await rows('/devices?pageSize=300');
  const acc = await rows('/gl-accounts?pageSize=200');
  const A = function (code) { const a = acc.filter(function (x) { return x.code === code; })[0]; return a && a.id; };

  await step('sign-in security events (wrong passwords, unknown user)', async function () {
    const tries = [['operator', 'operator123'], ['operator', 'Operator2025'], ['viewer', 'password'], ['admin1', 'admin'], ['technician', 'Tech@2024']];
    for (const t of tries) await call('POST', '/auth/login', { username: t[0], password: t[1] }, 'none');
    return tries.length + ' failed sign-ins';
  });

  await step('device commands (manual control in one greenhouse, then back to automatic)', async function () {
    // manual commands are refused in automatic mode: a grower switches the greenhouse to manual first
    const g = ghs[ghs.length - 1];
    await must('manual mode', call('PUT', '/greenhouses/' + g.id + '/mode', { control_mode: 'manual' }));
    await sleep(6500);
    const acts = (await rows('/greenhouses/' + g.id + '/devices')).filter(function (d) { return d.device_type === 'actuator' && d.status === 'online'; }).slice(0, 5);
    let n = 0; const why = [];
    for (const d of acts) {
      const a = await call('POST', '/devices/' + d.id + '/command', { command: 'on' });
      if (ok(a)) n++; else why.push(a.body && a.body.message);
      await sleep(700);
      if (ok(await call('POST', '/devices/' + d.id + '/command', { command: 'off' }))) n++;
    }
    await must('auto mode', call('PUT', '/greenhouses/' + g.id + '/mode', { control_mode: 'auto' }));
    if (!n) throw new Error('no command accepted: ' + why.join('; '));
    return n + ' commands in ' + g.code;
  });

  await step('settings changes with history and one rollback', async function () {
    const s = await must('settings', call('GET', '/settings'));
    const flat = s.settings || s;
    const val = function (k, d) { const v = flat[k]; return v === undefined ? d : (v && typeof v === 'object' && 'value' in v ? v.value : v); };
    const c1 = await must('save 1', call('PUT', '/settings', { 'cps.climate_good_pct': String(Number(val('cps.climate_good_pct', 90)) - 5), 'irrigation.moisture_min': String(Number(val('irrigation.moisture_min', 30)) + 2) }));
    const c2 = await must('save 2', call('PUT', '/settings', { 'vision.alert_pct': String(Number(val('vision.alert_pct', 20)) + 5) }));
    if (c2.change_id) await must('rollback', call('POST', '/settings/changes/' + c2.change_id + '/rollback', { note: 'DEMO: alert level back to the previous value' }));
    return 'changes ' + [c1.change_id, c2.change_id].join(', ');
  });

  await step('exchange rates (USD, EUR, JPY, monthly for 6 months)', async function () {
    const base = { USD: 7.18, EUR: 7.82, JPY: 0.0489 };
    let n = 0;
    for (const cur of Object.keys(base)) for (let m = 5; m >= 0; m--) {
      const rate = Math.round(base[cur] * (1 + (rnd() - 0.5) * 0.03) * 1e6) / 1e6;
      if (ok(await call('POST', '/finance/rates', { currency: cur, rate_date: day(-30 * m), rate: rate, source: 'DEMO bank rate' }))) n++;
    }
    if (!n) throw new Error('no rate accepted');
    return n + ' rates';
  });

  await step('ledger: post all operations, manual journals', async function () {
    const p = await must('post operations', call('POST', '/gl/post-operations', {}));
    const exp = acc.filter(function (a) { return a.acct_type === 'expense'; });
    const liab = acc.filter(function (a) { return a.acct_type === 'liability'; })[0];
    let n = 0;
    if (A('1000') && A('3000') && ok(await call('POST', '/gl/journals', { entry_date: day(-150), memo: 'DEMO owner capital contribution', lines: [{ account_id: A('1000'), debit: 200000 }, { account_id: A('3000'), credit: 200000 }] }))) n++;
    if (liab) for (let m = 3; m >= 1; m--) {
      const e = exp[m % exp.length]; const amt = Math.round(2500 + rnd() * 1500);
      if (ok(await call('POST', '/gl/journals', { entry_date: day(-30 * m), memo: 'DEMO month-end accrual: ' + e.name, lines: [{ account_id: e.id, debit: amt, greenhouse_id: ghs[m % ghs.length].id }, { account_id: liab.id, credit: amt }] }))) n++;
    }
    const v = await call('POST', '/gl/journals', { entry_date: day(-2), memo: 'DEMO entered twice by mistake', lines: [{ account_id: A('1000'), debit: 300 }, { account_id: A('3000'), credit: 300 }] });
    if (ok(v)) { await call('POST', '/gl/journals/' + v.body.id + '/void', { reason: 'DEMO: duplicate entry' }); n++; }
    return JSON.stringify(p).slice(0, 120) + '; manual ' + n;
  });

  await step('budgets (this year approved, next year draft from actuals)', async function () {
    const yr = new Date().getFullYear();
    const b1 = await must('budget', call('POST', '/finance/budgets', { code: 'BUD-' + yr, name: 'DEMO operating budget ' + yr, fiscal_year: yr, notes: 'DEMO figures' }));
    const twelve = function (v) { const a = []; for (let i = 0; i < 12; i++) a.push(Math.round(v * (0.85 + 0.3 * Math.sin((i + 2) / 12 * Math.PI)))); return a; };
    const rev = acc.filter(function (a) { return a.acct_type === 'revenue'; }).slice(0, 2);
    const exp = acc.filter(function (a) { return a.acct_type === 'expense'; }).slice(0, 6);
    const lines = rev.map(function (a, i) { return { account_id: a.id, months: twelve(i ? 8000 : 60000) }; })
      .concat(exp.map(function (a, i) { return { account_id: a.id, months: twelve(3000 + i * 1500) }; }))
      .concat(ghs.slice(0, 3).map(function (g, i) { return { account_id: exp[exp.length - 1].id === exp[0].id ? exp[0].id : exp[1].id, greenhouse_id: g.id, months: twelve(800 + i * 200) }; }));
    // one account is either farm-wide or per greenhouse, not both
    const perGh = lines.filter(function (l) { return l.greenhouse_id; }).map(function (l) { return l.account_id; });
    const clean = lines.filter(function (l) { return l.greenhouse_id || perGh.indexOf(l.account_id) < 0; });
    await must('lines', call('PUT', '/finance/budgets/' + b1.id + '/lines', { lines: clean }));
    await must('approve', call('POST', '/finance/budgets/' + b1.id + '/approve'));
    const b2 = await must('budget 2', call('POST', '/finance/budgets', { code: 'BUD-' + (yr + 1), name: 'DEMO operating budget ' + (yr + 1) + ' (draft)', fiscal_year: yr + 1 }));
    const f = await call('POST', '/finance/budgets/' + b2.id + '/fill', { year: yr, uplift_pct: 5 });
    if (!ok(f) || !f.body.cells) await must('lines 2', call('PUT', '/finance/budgets/' + b2.id + '/lines', { lines: clean.map(function (l) { return { account_id: l.account_id, greenhouse_id: l.greenhouse_id, months: l.months.map(function (x) { return Math.round(x * 1.05); }) }; }) }));
    return '2 budgets';
  });

  await step('purchase requisitions (ordered, approved, submitted, rejected, draft)', async function () {
    const sups = await rows('/suppliers?pageSize=50');
    const m = mats.slice(0, 12);
    const mk = async function (i, reason, n) { return must('PR', call('POST', '/purchase-requisitions', { department: pick(['Growing', 'Maintenance', 'Packhouse']), greenhouse_id: ghs[i % ghs.length].id, need_date: day(5 + i * 3), reason: 'DEMO: ' + reason, lines: m.slice(i, i + n).map(function (x, k) { return { material_id: x.id, quantity: 5 + k * 5, supplier_id: x.supplier_id || sups[(i + k) % sups.length].id, notes: k ? null : 'DEMO' }; }) })); };
    const p1 = await mk(0, 'substrate and clips for the next tomato cycle', 3);
    await must('submit', call('POST', '/purchase-requisitions/' + p1.id + '/submit'));
    await must('approve', call('POST', '/purchase-requisitions/' + p1.id + '/approve', { note: 'DEMO approved' }));
    await must('order', call('POST', '/purchase-requisitions/' + p1.id + '/order'));
    const p2 = await mk(3, 'spare nozzles for the misting line', 2);
    await must('submit', call('POST', '/purchase-requisitions/' + p2.id + '/submit'));
    await must('approve', call('POST', '/purchase-requisitions/' + p2.id + '/approve', { note: 'DEMO approved, order next week' }));
    const p3 = await mk(5, 'biological control agents for whitefly', 2);
    await must('submit', call('POST', '/purchase-requisitions/' + p3.id + '/submit'));
    const p4 = await mk(7, 'extra fertiliser stock', 2);
    await must('submit', call('POST', '/purchase-requisitions/' + p4.id + '/submit'));
    await must('reject', call('POST', '/purchase-requisitions/' + p4.id + '/reject', { note: 'DEMO: enough stock on hand' }));
    await mk(9, 'packaging for the spring season', 3);
    return '5 requisitions';
  });

  await step('training records', async function () {
    const courses = [['Pesticide handling and PPE', 'pesticide', 730, 8], ['Forklift operation', 'machinery', 1095, 16], ['First aid at work', 'first_aid', 1095, 12], ['Food hygiene for packhouse staff', 'hygiene', 365, 4], ['Fire warden', 'fire', 730, 6], ['Greenhouse safety induction', 'safety', null, 3], ['Integrated pest management', 'crop', null, 10]];
    let n = 0;
    for (let i = 0; i < emps.length; i++) for (let k = 0; k < 2 + (i % 2); k++) {
      const c = courses[(i * 2 + k) % courses.length]; const doneOn = day(-30 - Math.floor(rnd() * 600));
      const exp = c[2] ? (function () { const d = new Date(doneOn); d.setDate(d.getDate() + c[2]); return d.toISOString().slice(0, 10); })() : null;
      const r = await call('POST', '/training-records', { employee_id: emps[i].id, course: c[0], category: c[1], provider: pick(['DEMO Training Centre', 'In-house', 'DEMO Safety Institute']), completed_on: doneOn, expires_on: exp, hours: c[3], certificate_no: 'DEMO-' + c[1].slice(0, 3).toUpperCase() + '-' + (100 + n), result: rnd() < 0.08 ? 'attended' : 'passed' });
      if (ok(r)) n++;
    }
    return n + ' records';
  });

  await step('safety incidents', async function () {
    const list = [['near_miss', 'minor', 'Wet floor next to the fertigation room after a tank overflow', 'Area dried and signposted', 'Overflow alarm checked; drip tray added', 0, 'closed'],
      ['injury', 'moderate', 'Cut to the hand while changing a knife on the leaf-cutting tool', 'First aid, wound dressed', 'Cut-resistant gloves made compulsory for this job', 2, 'closed'],
      ['chemical_exposure', 'minor', 'Spray drift felt by a worker entering before the re-entry interval ended', 'Worker washed and checked; no symptoms', 'Re-entry signs at every door; REI shown on the task list', 0, 'closed'],
      ['equipment', 'minor', 'Pipe-rail trolley brake failed on a slope', 'Trolley taken out of use', 'Brakes added to the monthly checklist', 0, 'investigating'],
      ['ergonomic', 'minor', 'Back strain reported after a long day of crate lifting', 'Rest and light duties', null, 1, 'open'],
      ['electrical', 'moderate', 'Tripped breaker in the grow-light panel during cleaning', 'Panel isolated, electrician called', 'Cleaning procedure updated: isolate first', 0, 'closed']];
    let n = 0;
    for (let i = 0; i < list.length; i++) {
      const x = list[i];
      const r = await call('POST', '/safety-incidents', { occurred_at: day(-10 - i * 23) + ' ' + pad(8 + i) + ':' + pad(i * 7 % 60), incident_type: x[0], severity: x[1], greenhouse_id: ghs[i % ghs.length].id, employee_id: emps[i % emps.length].id, description: 'DEMO: ' + x[2], immediate_action: x[3], corrective_action: x[4], lost_days: x[5], status: x[6] });
      if (ok(r)) n++; else throw new Error(JSON.stringify(r.body).slice(0, 200));
    }
    return n + ' incidents';
  });

  await step('spare parts issued to work orders', async function () {
    const wos = (await rows('/maintenance-orders?pageSize=100')).filter(function (w) { return ['open', 'in_progress', 'assigned', 'scheduled'].indexOf(w.status) >= 0; }).slice(0, 5);
    const spares = mats.filter(function (m) { return Number(m.current_stock) >= 10; });
    let n = 0;
    for (let i = 0; i < wos.length; i++) for (let k = 0; k < 2; k++) {
      const m = spares[(i * 2 + k) % spares.length];
      if (ok(await call('POST', '/maintenance-orders/' + wos[i].id + '/parts', { material_id: m.id, quantity: 1 + k }))) n++;
    }
    if (!n) throw new Error('no open work order or no stock');
    return n + ' parts on ' + wos.length + ' orders';
  });

  await step('recall drill (traced, opened, closed) and one draft', async function () {
    // a lot that was sold, so the trace reaches customers
    let sold = null;
    for (const so of await rows('/sales-orders?pageSize=60')) {
      if (so.status === 'draft' || so.status === 'cancelled') continue;
      const d = (await call('GET', '/sales-orders/' + so.id + '/lines')).body || {};
      const l = (d.rows || []).filter(function (x) { return x.batch_id; })[0];
      if (l) { sold = l.batch_id; break; }
    }
    const bs = (await rows('/batches?pageSize=300')).filter(function (b) { return b.harvest_date || b.status === 'harvested' || b.status === 'completed'; });
    if (sold) bs.unshift({ id: sold });
    if (!bs.length) throw new Error('no harvested batch');
    const rc = await must('recall', call('POST', '/recalls', { title: 'DEMO recall drill: tomato lot', reason: 'DEMO drill - a residue result above the limit is assumed for a sample of this lot', recall_class: 'II', is_drill: true, batch_ids: [bs[0].id] }));
    await must('open', call('POST', '/recalls/' + rc.id + '/open'));
    const rd = await must('detail', call('GET', '/recalls/' + rc.id));
    for (const c of rd.contacts || []) await call('PUT', '/recalls/' + rc.id + '/contacts/' + c.id, { status: 'recovered', qty_recovered: Number(c.qty_shipped), notes: 'DEMO: customer informed by phone' });
    await must('close', call('POST', '/recalls/' + rc.id + '/close', { root_cause: 'DEMO drill: no real cause', corrective_action: 'DEMO drill: trace took 25 minutes; customer phone list updated' }));
    const rc2 = await call('POST', '/recalls', { title: 'DEMO draft recall: lettuce', reason: 'DEMO - foreign matter reported by a customer, under review', recall_class: 'III', is_drill: true, batch_ids: [bs[Math.min(1, bs.length - 1)].id] });
    return '2 recalls, ' + (rd.contacts || []).length + ' contacts' + (ok(rc2) ? '' : ' (draft refused)');
  });

  await step('model publisher key (example, private key not kept)', async function () {
    const kp = crypto.generateKeyPairSync('ed25519');
    const pem = kp.publicKey.export({ type: 'spki', format: 'pem' });
    await must('publisher', call('POST', '/diagnosis/publishers', { name: 'DEMO agronomy lab (example key)', public_key_pem: pem }));
    return 'trusted';
  });

  await step('reports', async function () {
    const specs = [['production', 'xlsx', 'en', -90], ['quality', 'pdf', 'zh', -30], ['inventory', 'xlsx', 'en', -30], ['finance', 'pdf', 'en', -90], ['energy', 'csv', 'en', -30], ['period', 'pdf', 'en', -30]];
    let n = 0;
    for (const s of specs) if (ok(await call('POST', '/reports', { report_type: s[0], period_start: day(s[3]), period_end: day(0), format: s[1], language: s[2] }))) n++;
    if (!n) throw new Error('no report generated');
    return n + ' reports';
  });

  await step('recovery codes (manager)', async function () {
    const t = await login('manager');
    const g = await must('generate', call('POST', '/auth/recovery/generate', { password: PW }, t));
    return (g.codes ? g.codes.length : '?') + ' codes (not kept)';
  });

  await step('face sign-in samples (operator, technician; synthetic vectors)', async function () {
    let n = 0;
    for (const u of ['operator', 'technician']) {
      const t = await login(u);
      const base = []; for (let i = 0; i < 128; i++) base.push((rnd() - 0.5) * 0.3);
      const samples = [0, 1, 2].map(function () { return base.map(function (x) { return Math.round((x + (rnd() - 0.5) * 0.01) * 1e6) / 1e6; }); });
      if (ok(await call('POST', '/auth/face/enroll', { password: PW, samples: samples }, t))) n++;
    }
    if (!n) throw new Error('no enrolment accepted');
    return n + ' users';
  });

  await step('field-device sync session (tablet: changes, a conflict, a resolution)', async function () {
    const t = await login('operator');
    const uid = 'DEMO-TAB-0001';
    const s = function (m, p, b) { return call(m, p, b, t, { 'X-Device-Id': uid }); };
    await must('register', s('POST', '/sync/devices', { device_uid: uid, name: 'DEMO field tablet (GH-1)', platform: 'android', app_version: '1.0.0' }));
    const snap = await must('snapshot', s('GET', '/sync/snapshot?table=operation_tasks&limit=20'));
    const tasks = snap.rows || [];
    if (tasks.length < 2) throw new Error('no tasks to sync');
    const seq0 = snap.seq;
    // an edit made in the office meanwhile makes the first offline edit a conflict
    await call('PUT', '/operation-tasks/' + tasks[0].id, { notes: 'DEMO: changed in the office' });
    const p = await must('pull', s('GET', '/sync/pull?since=' + seq0));
    const ch = (p.changes || []).filter(function (c) { return c.table === 'operation_tasks' && c.id === tasks[0].id; })[0];
    const push = await must('push', s('POST', '/sync/push', { ops: [
      { client_uid: uid + '-1', method: 'PUT', path: '/operation-tasks/' + tasks[0].id, base_seq: seq0, body: { notes: 'DEMO: edited offline in the greenhouse' } },
      { client_uid: uid + '-2', method: 'PUT', path: '/operation-tasks/' + tasks[1].id, base_seq: ch ? ch.seq : seq0, body: { notes: 'DEMO: done, photos on the tablet' } }] }));
    const cf = push.results.filter(function (x) { return x.conflict_id; })[0];
    if (cf) await call('POST', '/sync/conflicts/' + cf.conflict_id + '/resolve', { action: 'keep_server', note: 'DEMO: office version kept' });
    // a second tablet keeps one open conflict
    const uid2 = 'DEMO-TAB-0002';
    const s2 = function (m, pth, b) { return call(m, pth, b, t, { 'X-Device-Id': uid2 }); };
    await must('register 2', s2('POST', '/sync/devices', { device_uid: uid2, name: 'DEMO field tablet (GH-2)', platform: 'android', app_version: '1.0.0' }));
    await call('PUT', '/operation-tasks/' + tasks[1].id, { notes: 'DEMO: rescheduled by the grower' });
    await s2('POST', '/sync/push', { ops: [{ client_uid: uid2 + '-1', method: 'PUT', path: '/operation-tasks/' + tasks[1].id, base_seq: seq0, body: { notes: 'DEMO: offline note from GH-2' } }] });
    return push.results.map(function (x) { return x.outcome; }).join(', ');
  });

  await step('replication: this server as its own satellite site (copy, a head-office edit)', async function () {
    const ti = await must('tls', call('GET', '/tls/info'));
    const l0 = await must('links', call('GET', '/replication/links'));
    const lk = await must('link', call('POST', '/replication/links', { site_code: 'DEMO-SITE-B', name: 'DEMO satellite site B' }));
    await must('upstream', call('PUT', '/replication/upstream', { url: 'https://127.0.0.1:' + ti.https_port, fingerprint: l0.ca_fingerprint, site_code: 'DEMO-SITE-B', token: lk.token, interval_min: 60 }));
    const r1 = await must('run', call('POST', '/replication/upstream/run', {}));
    const cust = (await rows('/customers?pageSize=5'))[0];
    if (cust) {
      await call('POST', '/replication/links/' + lk.id + '/edits', { table: 'customers', op: 'update', row_id: cust.id, set: { payment_terms_days: Number(cust.payment_terms_days || 30) + 15 }, note: 'DEMO: terms agreed at head office' });
      await call('POST', '/replication/upstream/run', {});
    }
    await call('DELETE', '/replication/upstream');
    await call('POST', '/replication/links/' + lk.id + '/status', { status: 'paused' });
    return (r1.rows || 0) + ' rows copied';
  });

  await step('master data: customers, suppliers, vehicles, packaging, cold rooms', async function () {
    const st = String(Date.now()).slice(-4); let n = 0;
    const custs = [['Fresh Market Co-op (DEMO)', 'wholesale', 50000, 30], ['Green Leaf Restaurant (DEMO)', 'restaurant', 8000, 14], ['City Supermarket Chain (DEMO)', 'retail', 120000, 45], ['Farm Gate Shop (DEMO)', 'farm', 0, 0], ['Pacific Produce Export (DEMO)', 'export', 200000, 60]];
    for (let i = 0; i < custs.length; i++) { const c = custs[i]; if (ok(await call('POST', '/customers', { code: 'CUS-D' + st + i, name: c[0], customer_type: c[1], credit_limit: c[2], payment_terms_days: c[3], contact: 'DEMO contact', country: c[1] === 'export' ? 'Singapore' : 'China' }))) n++; }
    const sups = [['Coco Substrates Ltd (DEMO)', 'materials', 4.2], ['Bio Control Agents (DEMO)', 'materials', 4.6], ['Greenhouse Tech Service (DEMO)', 'services', 3.9], ['Seed House Asia (DEMO)', 'seeds', 4.4]];
    for (let i = 0; i < sups.length; i++) { const s = sups[i]; if (ok(await call('POST', '/suppliers', { code: 'SUP-D' + st + i, name: s[0], supplier_type: s[1], quality_rating: s[2], contact: 'DEMO contact', country: 'China' }))) n++; }
    const vs = [['DEMO-A101', 'reefer_truck', true, 3000], ['DEMO-B202', 'van', false, 900], ['DEMO-C303', 'pickup', false, 600]];
    for (let i = 0; i < vs.length; i++) { const v = vs[i]; if (ok(await call('POST', '/vehicles', { code: 'VH-D' + st + i, plate: v[0], vehicle_type: v[1], refrigerated: v[2], capacity_kg: v[3], carrier: i ? 'Own fleet' : 'DEMO Cold Logistics' }))) n++; }
    const pk = [['Tomato carton 6 kg (DEMO)', 6, 12], ['Cucumber crate 10 kg (DEMO)', 10, 10], ['Lettuce tray 12 heads 3 kg (DEMO)', 3, 7]];
    for (let i = 0; i < pk.length; i++) { const p = pk[i]; if (ok(await call('POST', '/packaging-types', { code: 'PK-D' + st + i, name: p[0], net_kg: p[1], shelf_life_days: p[2] }))) n++; }
    const cr = [['Cold room 2 - leafy greens (DEMO)', 1, 4, 4000], ['Ripening room (DEMO)', 12, 16, 2500]];
    for (let i = 0; i < cr.length; i++) { const c = cr[i]; if (ok(await call('POST', '/cold-rooms', { code: 'CR-D' + st + i, name: c[0], temp_min: c[1], temp_max: c[2], hum_min: 85, hum_max: 95, capacity_kg: c[3], location: 'Packhouse' }))) n++; }
    if (n < 15) throw new Error('only ' + n + ' of 17 records saved');
    return n + ' records';
  });

  await step('second farm and site', async function () {
    const farms = await rows('/farms?pageSize=20');
    const f = await must('farm', call('POST', '/farms', { org_id: farms[0].org_id, code: 'FARM-B', name: 'DEMO hillside farm B', country: 'China', region: 'DEMO region', manager: 'DEMO manager', area_ha: 12.5, status: 'active', notes: 'DEMO: second farm, no greenhouses registered yet' }));
    await must('site', call('POST', '/sites', { farm_id: f.id, code: 'SITE-B', name: 'DEMO site B (nursery)', country: 'China', timezone: 'Asia/Shanghai', currency: 'CNY', unit_system: 'metric', climate_type: 'subtropical' }));
    return 'FARM-B / SITE-B';
  });

  await step('purchase orders sent and received (goods receipts)', async function () {
    const sups = await rows('/suppliers?pageSize=50&status=active');
    let n = 0;
    for (let i = 0; i < 3; i++) {
      const ms = mats.slice(i * 3, i * 3 + 2);
      const po = await must('PO', call('POST', '/purchase-orders', { supplier_id: sups[i % sups.length].id, order_date: day(-40 + i * 12), tax_rate: 9, notes: 'DEMO order', lines: ms.map(function (m, k) { return { material_id: m.id, quantity: 20 + k * 10, unit_price: Math.round((Number(m.unit_cost) || 8 + k) * 100) / 100 || 10 }; }) }));
      await must('send', call('POST', '/purchase-orders/' + po.id + '/send'));
      const pl = (await must('lines', call('GET', '/purchase-orders/' + po.id + '/lines'))).rows;
      // the last order is only partly received
      const r = await call('POST', '/purchase-orders/' + po.id + '/receive', { lines: pl.map(function (l) { return { line_id: l.id, quantity: i === 2 ? Math.floor(Number(l.quantity) / 2) : Number(l.quantity), lot_no: 'DEMO-LOT-' + po.id + '-' + l.id }; }) });
      if (ok(r)) n++;
    }
    return n + ' receipts';
  });

  await step('payroll runs for the two months before', async function () {
    const runs = await rows('/payroll-runs?pageSize=20');
    const first = runs.map(function (r) { return String(r.period_start).slice(0, 10); }).sort()[0] || day(0).slice(0, 8) + '01';
    let n = 0;
    for (let k = 1; k <= 2; k++) {
      const d = new Date(first + 'T00:00:00'); d.setMonth(d.getMonth() - k);
      const s = d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-01'; const e = new Date(d.getFullYear(), d.getMonth() + 1, 0);
      if (ok(await call('POST', '/payroll-runs', { period_start: s, period_end: e.getFullYear() + '-' + pad(e.getMonth() + 1) + '-' + pad(e.getDate()) }))) n++;
    }
    return n + ' runs';
  });

  await step('packing, cold-room checks and shipments (delivered, in transit, planned)', async function () {
    const pk = (await rows('/packaging-types?pageSize=50')).filter(function (p) { return p.status !== 'inactive'; });
    const rooms = await rows('/cold-rooms?pageSize=20');
    const vehs = await rows('/vehicles?pageSize=20');
    const custs = await rows('/customers?pageSize=20&status=active');
    for (const r of rooms) for (let h = 0; h < 3; h++) await call('POST', '/cold-rooms/' + r.id + '/logs', { temperature: Math.round(((Number(r.temp_min) + Number(r.temp_max)) / 2 + (rnd() - 0.5)) * 10) / 10, humidity: 90 });
    const packable = (await must('packable', call('GET', '/pack-lots/packable'))).slice().sort(function (a, b) { return b.packable_kg - a.packable_kg; }).slice(0, 3);
    const lots = [];
    for (let i = 0; i < packable.length; i++) {
      const p = pk[i % pk.length]; const packs = Math.max(1, Math.min(40, Math.floor(packable[i].packable_kg / Number(p.net_kg) / 2)));
      const l = await call('POST', '/pack-lots', { batch_id: packable[i].batch_id || packable[i].id, packaging_type_id: p.id, packs: packs, grade: i ? 'B' : 'A', cold_room_id: rooms[0] && rooms[0].id, packed_on: day(-1) });
      if (ok(l)) lots.push({ id: l.body.id, packs: packs });
    }
    if (!lots.length) throw new Error('nothing to pack');
    let n = 0;
    for (let i = 0; i < Math.min(3, lots.length); i++) {
      const sh = await call('POST', '/shipments', { customer_id: custs[i % custs.length].id, vehicle_id: vehs[i % vehs.length].id, driver: 'DEMO driver ' + (i + 1), ship_date: day(0), distance_km: 25 + i * 30, lines: [{ lot_id: lots[i].id, packs: Math.max(1, Math.floor(lots[i].packs / 2)) }] });
      if (!ok(sh)) continue; n++;
      if (i === 2) continue; // planned
      await call('POST', '/shipments/' + sh.body.id + '/load', { load_temp: 4 });
      await call('POST', '/shipments/' + sh.body.id + '/depart', {});
      await call('POST', '/shipments/' + sh.body.id + '/events', { location: 'DEMO ring road', temperature: 4.8 });
      if (i === 0) await call('POST', '/shipments/' + sh.body.id + '/deliver', { received_by: 'DEMO goods-in clerk', arrival_temp: 5.2 });
    }
    return lots.length + ' lots, ' + n + ' shipments';
  });

  await step('production plan for next year (draft)', async function () {
    const y = new Date().getFullYear() + 1;
    await must('plan', call('POST', '/planning/plans', { name: 'DEMO season plan ' + y, year: y, season: 'annual', start_date: y + '-01-01', end_date: y + '-12-31' }));
    return 'draft ' + y;
  });

  await step('stock transfers and a stock count', async function () {
    const locs = await rows('/stock-locations?pageSize=20');
    const main = locs.filter(function (l) { return l.code === 'MAIN'; })[0] || locs[0];
    const others = locs.filter(function (l) { return l.id !== main.id; });
    let n = 0;
    for (let i = 0; i < Math.min(2, others.length); i++) {
      const ms = mats.filter(function (m) { return Number(m.current_stock) >= 20; }).slice(i * 2, i * 2 + 2);
      if (ok(await call('POST', '/stock/transfers', { from_location_id: main.id, to_location_id: others[i].id, notes: 'DEMO: weekly top-up of the ' + others[i].code + ' store', lines: ms.map(function (m) { return { material_id: m.id, quantity: 5 }; }) }))) n++;
    }
    const sc = await call('POST', '/stock/counts', { location_id: others[0] ? others[0].id : main.id, notes: 'DEMO cycle count' });
    return n + ' transfers' + (ok(sc) ? ', 1 count' : '');
  });

  await step('sensor calibrations', async function () {
    const sens = devices.filter(function (d) { return d.device_type === 'sensor'; }).slice(0, 8);
    const tech = emps.filter(function (e) { return /tech/i.test(e.position || e.job_title || ''); })[0] || emps[emps.length - 1];
    let n = 0;
    for (let i = 0; i < sens.length; i++) {
      const ref = 25, meas = Math.round((ref + (rnd() - 0.5) * (i === 3 ? 3 : 0.6)) * 100) / 100;
      const res = Math.abs(meas - ref) > 1 ? 'adjusted' : 'pass';
      if (ok(await call('POST', '/calibration-records', { device_id: sens[i].id, calibrated_at: day(-20 - i * 9), technician_id: tech && tech.id, reference_value: ref, measured_value: meas, result: res, next_due: day(160 - i * 9), notes: 'DEMO calibration' + (res === 'adjusted' ? ': offset corrected' : '') }))) n++;
    }
    return n + ' calibrations';
  });

  await step('a field device that cannot be reached (communication failures, then out of service)', async function () {
    const g = ghs[0];
    const d = await must('device', call('POST', '/devices', { code: 'DEMO-MB-OFF', name: 'DEMO outdoor probe on a Modbus gateway (not connected)', device_type: 'sensor', subtype: 'temp_humidity', greenhouse_id: g.id, protocol: 'modbus_tcp', address: '127.0.0.1:1502',
      register_map: JSON.stringify({ unit: 1, read: [{ metric: 'outdoor_temperature', register: 0, type: 'int16', scale: 0.1, unit: '°C' }] }) }));
    await sleep(75000);
    await call('PUT', '/devices/' + d.id, { status: 'maintenance', notes: 'DEMO: gateway not installed yet' });
    const h = await call('GET', '/devices/' + d.id + '/comm-history?days=1');
    return 'device ' + d.id + (ok(h) ? ', ' + ((h.body.events || h.body.rows || []).length) + ' failure rows' : '');
  });

  await step('backup', async function () {
    const b = await must('backup', call('POST', '/backups'));
    return b.file_name || 'done';
  });

  console.log('\n[usage] ' + done.length + ' steps done, ' + failed.length + ' failed' + (failed.length ? ': ' + failed.join('; ') : ''));
  process.exit(failed.length ? 1 : 0);
})().catch(function (e) { console.error('[usage] ' + e.message); process.exit(1); });
