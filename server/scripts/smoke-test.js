'use strict';
/**
 * End-to-end smoke test against a running API (npm run backend). Exercises the main
 * SRS acceptance paths in simulation. Usage: node server/scripts/smoke-test.js [--slow]
 *   --slow also runs the device disconnection/recovery test (~40 s).
 */
const http = require('http');
const config = require('../src/config');
const BASE = { host: '127.0.0.1', port: config.port };
const PW = process.env.GHN_TEST_PASSWORD || 'Admin@2025';
let token = null; let pass = 0, fail = 0;

function call(method, path, body, tok) {
  return new Promise(function (resolve, reject) {
    const data = body ? Buffer.from(JSON.stringify(body)) : null;
    const req = http.request(Object.assign({}, BASE, { method: method, path: '/api' + path, headers: Object.assign({ 'Content-Type': 'application/json' }, data ? { 'Content-Length': data.length } : {}, (tok || token) ? { Authorization: 'Bearer ' + (tok || token) } : {}) }), function (res) {
      const chunks = []; res.on('data', function (c) { chunks.push(c); });
      res.on('end', function () { const raw = Buffer.concat(chunks).toString(); let j = null; try { j = raw ? JSON.parse(raw) : null; } catch (e) { j = raw; } resolve({ status: res.statusCode, body: j }); });
    });
    req.on('error', reject); if (data) req.write(data); req.end();
  });
}
function check(name, cond, info) { if (cond) { pass++; console.log('  PASS ' + name); } else { fail++; console.log('  FAIL ' + name + (info ? ' -> ' + JSON.stringify(info).slice(0, 300) : '')); } }
const sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };

(async function () {
  console.log('Authentication & permissions');
  check('health', (await call('GET', '/health')).body.database === true);
  check('reject bad password', (await call('POST', '/auth/login', { username: 'admin', password: 'wrong' })).status === 401);
  const login = await call('POST', '/auth/login', { username: 'admin', password: PW });
  check('admin login', login.status === 200 && login.body.token, login.body);
  token = login.body.token;
  check('unauthenticated request rejected', (await call('GET', '/greenhouses', null, 'x.y.z')).status === 401);
  const viewer = await call('POST', '/auth/login', { username: 'viewer', password: PW });
  check('viewer cannot create orders', (await call('POST', '/production-orders', { crop_id: 1, greenhouse_id: 1, quantity: 10, plan_start: '2030-01-01', plan_end: '2030-01-05' }, viewer.body.token)).status === 403);

  console.log('Master data & MES');
  const gh = (await call('GET', '/greenhouses')).body.rows;
  check('4 greenhouses', gh.length === 4, gh.length);
  const crops = (await call('GET', '/crops')).body;
  check('crops configured', crops.total >= 10);
  const cropNew = await call('POST', '/crops', { code: 'CR-T' + Date.now() % 100000, name_en: 'Test Basil', name_zh: '罗勒', category: 'vegetables', temp_min: 18, temp_max: 26 });
  check('create crop profile', cropNew.status === 201, cropNew.body);
  check('validation rejects bad category', (await call('POST', '/crops', { code: 'X1', name_en: 'X', category: 'nope' })).status === 400);
  const po = await call('POST', '/production-orders', { crop_id: 1, variety_id: 1, greenhouse_id: gh[0].id, quantity: 1000, unit: 'trays', plan_start: '2030-03-01', plan_end: '2030-03-30' });
  check('create production order', po.status === 201, po.body);
  check('start production order', (await call('PUT', '/production-orders/' + po.body.id, { status: 'in_progress', completed_qty: 100 })).status === 200);
  const pstats = await call('GET', '/production/stats');
  check('production stats', pstats.status === 200 && pstats.body.total > 0, pstats.body);
  const ops = await call('GET', '/operations/today');
  check('operations today', ops.status === 200 && Array.isArray(ops.body.tasks), ops.body);
  const batch = await call('POST', '/batches', { production_order_id: po.body.id, crop_id: 1, variety_id: 1, greenhouse_id: gh[0].id, start_date: '2030-03-01', quantity: 1000, unit: 'trays', seed_lot: 'S-TEST-1', supplier_id: 1, seed_material_id: 1, area_m2: 160 });
  check('create batch', batch.status === 201 && /^BN-/.test(batch.body.batch_no), batch.body);
  const txn = await call('POST', '/inventory/transactions', { material_id: 1, txn_type: 'issue', quantity: 5, batch_id: batch.body.id, lot_no: 'S-TEST-1' });
  check('issue material to batch', txn.status === 201, txn.body);
  check('issue without order/batch rejected', (await call('POST', '/inventory/transactions', { material_id: 1, txn_type: 'issue', quantity: 5 })).status === 400);
  check('over-issue rejected', (await call('POST', '/inventory/transactions', { material_id: 1, txn_type: 'issue', quantity: 9999999, batch_id: batch.body.id })).status === 409);
  const qi = await call('POST', '/quality/inspections', { inspection_type: 'germination', batch_id: batch.body.id, results: [{ parameter: 'germination_rate', value: 80 }] });
  check('failed inspection opens NCR', qi.status === 201 && qi.body.result === 'failed' && qi.body.ncr_id, qi.body);
  check('cannot complete batch with open NCR', (await call('POST', '/batches/' + batch.body.id + '/status', { status: 'completed', yield_kg: 500 })).status === 409);
  const tr = await call('GET', '/batches/' + batch.body.id + '/trace');
  check('batch trace (backward)', tr.status === 200 && tr.body.materials.length >= 1 && tr.body.inspections.length === 1, tr.body && { m: tr.body.materials, i: tr.body.inspections });
  const ts = await call('GET', '/trace/search?q=S-TEST-1');
  check('trace search by seed lot', ts.body.rows.some(function (r) { return r.id === batch.body.id; }));

  console.log('CPS: monitoring, control, irrigation');
  await sleep(config.tickMs + 1500);
  const live = (await call('GET', '/cps/live')).body;
  const env1 = live.env[gh[0].id] || {};
  check('live temperature present & labelled', env1.temperature && env1.temperature.source === 'simulated', env1);
  const devs = (await call('GET', '/greenhouses/' + gh[0].id + '/devices')).body.rows;
  const heater = devs.filter(function (d) { return d.subtype === 'heater'; })[0];
  const cooling = devs.filter(function (d) { return d.subtype === 'cooling_pad'; })[0];
  const r1 = await call('POST', '/devices/' + heater.id + '/command', { command: 'on' });
  check('manual command rejected in auto mode', r1.status === 409, r1.body);
  check('switch to manual mode', (await call('PUT', '/greenhouses/' + gh[0].id + '/mode', { control_mode: 'manual' })).status === 200);
  await sleep(config.tickMs + 1000);
  await call('POST', '/devices/' + heater.id + '/command', { command: 'off' });
  check('cooling pad on (manual)', (await call('POST', '/devices/' + cooling.id + '/command', { command: 'on' })).status === 200);
  const il = await call('POST', '/devices/' + heater.id + '/command', { command: 'on' });
  check('interlock blocks heater while cooling', il.status === 409 && /Interlock/.test(il.body.message), il.body);
  await call('POST', '/devices/' + cooling.id + '/command', { command: 'off' });
  check('back to auto mode', (await call('PUT', '/greenhouses/' + gh[0].id + '/mode', { control_mode: 'auto' })).status === 200);
  const zones = (await call('GET', '/zones?greenhouse_id=' + gh[1].id)).body.rows;
  const z1 = zones.filter(function (z) { return z.code === 'Z1'; })[0];
  const run = await call('POST', '/irrigation/runs', { zone_id: z1.id, duration_min: 1 });
  check('manual irrigation run starts', run.status === 201, run.body);
  await sleep(config.tickMs * 2 + 1000);
  const irr = (await call('GET', '/irrigation/' + gh[1].id)).body;
  check('flow measured during irrigation', irr.tanks.flow && irr.tanks.flow.value > 1, irr.tanks);
  check('stop irrigation run', (await call('POST', '/irrigation/runs/' + run.body.id + '/stop')).status === 200);
  check('emergency stop', (await call('POST', '/greenhouses/' + gh[1].id + '/emergency-stop')).status === 200);
  const climate = (await call('GET', '/climate/' + gh[0].id)).body;
  check('climate overview with rules', climate.rules.length > 0 && climate.greenhouse.temp_min !== undefined);
  check('history endpoint', Object.keys((await call('GET', '/greenhouses/' + gh[0].id + '/history?hours=24')).body.series).length === 3);
  const alarms = await call('GET', '/alarms/stats');
  check('alarm stats', alarms.status === 200 && alarms.body.open, alarms.body);

  if (process.argv.indexOf('--slow') >= 0) {
    console.log('CPS: device disconnection & recovery (slow)');
    const th = devs.filter(function (d) { return d.subtype === 'temp_humidity'; })[0];
    await call('POST', '/simulation/devices/' + th.id + '/disconnect');
    await sleep(config.tickMs * 4 + 2000);
    let dev = (await call('GET', '/devices/' + th.id)).body;
    check('device marked offline after comm loss', dev.status === 'offline', dev.status);
    const open = (await call('GET', '/alarms?status=open')).body.rows;
    check('communication alarm raised', open.some(function (a) { return a.alarm_key === 'comm:' + th.id; }));
    await call('POST', '/simulation/devices/' + th.id + '/reconnect');
    await sleep(config.tickMs * 2 + 1000);
    dev = (await call('GET', '/devices/' + th.id)).body;
    check('device recovers online', dev.status === 'online', dev.status);
  }

  console.log('ERP: sales, purchasing, finance, HR');
  const Y = String(2100 + Math.floor(Math.random() * 7800)); // unused far-future year: the test can be re-run on the same database
  const acct = await call('POST', '/auth/login', { username: 'accountant', password: PW });
  check('accountant cannot create sales orders', (await call('POST', '/sales-orders', { customer_id: 1, lines: [{ description: 'x', quantity: 1, unit_price: 1 }] }, acct.body.token)).status === 403);
  check('viewer cannot read finance', (await call('GET', '/finance/summary', null, viewer.body.token)).status === 403);
  const cust = await call('POST', '/customers', { code: 'CUS-T' + Date.now() % 100000, name: 'Smoke Test Customer', customer_type: 'wholesale', credit_limit: 1000, payment_terms_days: 14 });
  check('create customer', cust.status === 201, cust.body);
  const avail = (await call('GET', '/sales/available-batches')).body.rows;
  check('available batches for sale', Array.isArray(avail) && avail.length > 0, avail);
  check('sales order needs lines', (await call('POST', '/sales-orders', { customer_id: cust.body.id, lines: [] })).status === 400);
  const so = await call('POST', '/sales-orders', { customer_id: cust.body.id, order_date: Y + '-01-10', tax_rate: 9, lines: [{ batch_id: avail[0].id, crop_id: avail[0].crop_id, description: 'Seedlings ' + avail[0].batch_no, quantity: 10, unit: 'kg', unit_price: 50 }, { description: 'Crates', quantity: 2, unit: 'pcs', unit_price: 300 }] });
  check('create sales order (SO-…)', so.status === 201 && /^SO-/.test(so.body.so_no), so.body);
  const soRow = (await call('GET', '/sales-orders/' + so.body.id)).body;
  check('order totals computed (1,100 + 9% tax)', Number(soRow.subtotal) === 1100 && Number(soRow.total) === 1199, soRow);
  check('credit limit blocks confirmation', (await call('POST', '/sales-orders/' + so.body.id + '/confirm', {})).status === 409);
  check('confirm with credit override', (await call('POST', '/sales-orders/' + so.body.id + '/confirm', { override_credit: true })).body.status === 'confirmed');
  check('confirmed order cannot be edited', (await call('PUT', '/sales-orders/' + so.body.id, { customer_id: cust.body.id, lines: [{ description: 'x', quantity: 1, unit_price: 1 }] })).status === 409);
  const del = await call('POST', '/sales-orders/' + so.body.id + '/deliver');
  check('deliver order', del.body.status === 'delivered' && del.body.batches_dispatched === 1, del.body);
  const inv = await call('POST', '/sales-orders/' + so.body.id + '/invoice');
  check('invoice order (INV-…)', inv.status === 201 && /^INV-/.test(inv.body.inv_no), inv.body);
  check('no double invoicing', (await call('POST', '/sales-orders/' + so.body.id + '/invoice')).status === 409);
  check('overpayment rejected', (await call('POST', '/invoices/' + inv.body.id + '/payments', { amount: 5000 })).status === 409);
  const p1 = await call('POST', '/invoices/' + inv.body.id + '/payments', { amount: 199, method: 'bank' });
  check('partial payment', p1.status === 201 && p1.body.status === 'partial', p1.body);
  const p2 = await call('POST', '/invoices/' + inv.body.id + '/payments', { amount: 1000, method: 'wechat' });
  check('final payment closes invoice', p2.body.status === 'paid', p2.body);
  const sug = (await call('GET', '/purchasing/suggestions')).body.rows;
  check('reorder suggestions', Array.isArray(sug), sug);
  const mat0 = (await call('GET', '/materials/1')).body;
  const pur = await call('POST', '/purchase-orders', { supplier_id: 1, order_date: Y + '-01-05', tax_rate: 9, lines: [{ material_id: 1, quantity: 100, unit_price: 12 }] });
  check('create purchase order (PUR-…)', pur.status === 201 && /^PUR-/.test(pur.body.po_no), pur.body);
  check('cannot receive a draft PO', (await call('POST', '/purchase-orders/' + pur.body.id + '/receive', { lines: [{ line_id: 1, quantity: 1 }] })).status === 409);
  check('send PO', (await call('POST', '/purchase-orders/' + pur.body.id + '/send')).body.status === 'ordered');
  const pl = (await call('GET', '/purchase-orders/' + pur.body.id + '/lines')).body.rows;
  check('over-receipt rejected (>10%)', (await call('POST', '/purchase-orders/' + pur.body.id + '/receive', { lines: [{ line_id: pl[0].id, quantity: 200 }] })).status === 409);
  const rc = await call('POST', '/purchase-orders/' + pur.body.id + '/receive', { lines: [{ line_id: pl[0].id, quantity: 60, lot_no: 'R-SMOKE-1' }] });
  check('partial goods receipt', rc.body.status === 'partial' && rc.body.lines_posted === 1, rc.body);
  const mat1 = (await call('GET', '/materials/1')).body;
  check('goods receipt posts stock', Math.abs(Number(mat1.current_stock) - Number(mat0.current_stock) - 60) < 0.001, { before: mat0.current_stock, after: mat1.current_stock });
  const rc2 = await call('POST', '/purchase-orders/' + pur.body.id + '/receive', { lines: [{ line_id: pl[0].id, quantity: 40 }] });
  check('receipt completes PO', rc2.body.status === 'received', rc2.body);
  const bill = await call('POST', '/purchase-orders/' + pur.body.id + '/bill', {});
  check('supplier bill (BILL-…) for received value', bill.status === 201 && /^BILL-/.test(bill.body.inv_no), bill.body);
  check('billed PO closed', (await call('GET', '/purchase-orders/' + pur.body.id)).body.status === 'closed');
  const exp = await call('POST', '/expenses', { exp_date: Y + '-01-15', category: 'transport', description: 'Smoke test freight', amount: 120 });
  check('record expense', exp.status === 201, exp.body);
  const fin = await call('GET', '/finance/summary?from=' + Y + '-01-01&to=' + Y + '-01-31');
  check('P&L: revenue and expenses for the period', fin.status === 200 && fin.body.pl.expenses_total === 120 && fin.body.trend.length === 6, fin.body && fin.body.pl);
  const fin2 = (await call('GET', '/finance/summary')).body;
  check('AR/AP aging', fin2.ar_aging && typeof fin2.ap_aging.total === 'number', fin2.ar_aging);
  check('batch costing with revenue', Array.isArray((await call('GET', '/finance/batch-costs')).body.rows));
  const emp = (await call('GET', '/employees?pageSize=1')).body.rows[0];
  const card = await call('POST', '/attendance', { employee_id: emp.id, work_date: Y + '-01-07', clock_in: '07:30', clock_out: '18:30', break_min: 60 });
  check('time card computes regular + overtime', card.status === 201, card.body);
  const cardRow = (await call('GET', '/attendance/' + card.body.id)).body;
  check('10 h worked = 8 regular + 2 overtime', Number(cardRow.hours) === 8 && Number(cardRow.overtime_hours) === 2, cardRow);
  check('duplicate time card rejected', (await call('POST', '/attendance', { employee_id: emp.id, work_date: Y + '-01-07', clock_in: '08:00', clock_out: '17:00' })).status === 409);
  const prev = await call('POST', '/payroll-runs/preview', { period_start: Y + '-01-01', period_end: Y + '-01-31' });
  check('payroll preview', prev.status === 200 && prev.body.totals.employees >= 1, prev.body);
  const run1 = await call('POST', '/payroll-runs', { period_start: Y + '-01-01', period_end: Y + '-01-31' });
  check('create payroll run', run1.status === 201, run1.body);
  check('overlapping payroll run rejected', (await call('POST', '/payroll-runs', { period_start: Y + '-01-15', period_end: Y + '-02-15' })).status === 409);
  check('approve payroll', (await call('POST', '/payroll-runs/' + run1.body.id + '/approve')).body.status === 'approved');
  check('pay payroll', (await call('POST', '/payroll-runs/' + run1.body.id + '/pay')).body.status === 'paid');
  const fin3 = (await call('GET', '/finance/summary?from=' + Y + '-01-01&to=' + Y + '-01-31')).body;
  check('P&L includes payroll and net profit', fin3.pl.payroll > 0 && fin3.pl.net_profit === Math.round((fin3.pl.gross_profit - fin3.pl.payroll - fin3.pl.expenses_total) * 100) / 100, fin3.pl);
  check('HR summary', (await call('GET', '/hr/summary')).body.employees > 0);
  check('ERP settings validated', (await call('PUT', '/settings', { 'erp.tax_rate': 'abc' })).status === 400);

  console.log('ISO 9001 compliance');
  const qa = (await call('POST', '/auth/login', { username: 'agronomist', password: PW })).body.token;
  const mgr = (await call('POST', '/auth/login', { username: 'manager', password: PW })).body.token;
  const op = (await call('POST', '/auth/login', { username: 'operator', password: PW })).body.token;
  check('viewer reads quality objectives', (await call('GET', '/compliance/objectives', null, viewer.body.token)).status === 200);
  check('operator reads controlled documents', (await call('GET', '/qms-documents', null, op)).status === 200);
  check('viewer cannot create documents', (await call('POST', '/compliance/documents', { doc_no: 'X', title: 'X', doc_type: 'form' }, viewer.body.token)).status === 403);
  const dno = 'T-' + Y + '-' + (Date.now() % 100000);
  const doc = await call('POST', '/compliance/documents', { doc_no: dno, title: 'Smoke test procedure', doc_type: 'procedure', clause: '7.5', review_months: 6, content: 'Step 1' }, qa);
  check('create document as draft revision 1', doc.status === 201 && doc.body.status === 'draft', doc.body);
  check('duplicate document number rejected', (await call('POST', '/compliance/documents', { doc_no: dno, title: 'Dup', doc_type: 'form' }, qa)).status === 409);
  check('QA cannot approve (no compliance:approve)', (await call('POST', '/compliance/documents/' + doc.body.id + '/approve', {}, qa)).status === 403);
  const appr = await call('POST', '/compliance/documents/' + doc.body.id + '/approve', {}, mgr);
  check('manager approves: revision 1 issued with review date', appr.body.status === 'approved' && appr.body.revision === 1 && !!appr.body.next_review, appr.body);
  const own = await call('POST', '/compliance/documents', { doc_no: dno + 'M', title: 'Manager draft', doc_type: 'form', content: 'x' }, mgr);
  check('author cannot approve own draft (7.5.2)', (await call('POST', '/compliance/documents/' + own.body.id + '/approve', {}, mgr)).status === 409);
  check('start revision 2', (await call('POST', '/compliance/documents/' + doc.body.id + '/revise', { change_summary: 'Step 2 added' }, qa)).body.revision === 2);
  check('only one open draft', (await call('POST', '/compliance/documents/' + doc.body.id + '/revise', {}, qa)).status === 409);
  check('edit draft', (await call('PUT', '/compliance/documents/' + doc.body.id + '/draft', { content: 'Step 1\nStep 2' }, qa)).status === 200);
  await call('POST', '/compliance/documents/' + doc.body.id + '/approve', {}, mgr);
  const dd = (await call('GET', '/compliance/documents/' + doc.body.id)).body;
  check('revision 2 current, revision 1 superseded', dd.current_revision === 2 && dd.revisions.length === 2 && dd.revisions[0].status === 'approved' && dd.revisions[1].status === 'superseded' && dd.revisions[0].content === 'Step 1\nStep 2', dd);
  check('periodic review recorded', !!(await call('POST', '/compliance/documents/' + doc.body.id + '/reviewed', {}, qa)).body.next_review);
  check('issued document cannot be deleted', (await call('DELETE', '/compliance/documents/' + doc.body.id)).status === 409);
  check('make document obsolete', (await call('POST', '/compliance/documents/' + doc.body.id + '/obsolete', {}, mgr)).body.status === 'obsolete');
  check('obsolete document cannot be revised', (await call('POST', '/compliance/documents/' + doc.body.id + '/revise', {}, qa)).status === 409);
  check('never-issued draft can be deleted', (await call('DELETE', '/compliance/documents/' + own.body.id)).status === 200);

  const empl = (await call('GET', '/employees?pageSize=200')).body.rows.filter(function (e) { return e.department_id; });
  const lead = empl[0], other = empl.filter(function (e) { return e.department_id !== lead.department_id; })[0];
  check('auditor cannot audit own department (9.2.2)', (await call('POST', '/qms-audits', { title: 'Self audit', planned_date: Y + '-03-01', department_id: lead.department_id, lead_auditor_id: lead.id }, qa)).status === 409);
  const au = await call('POST', '/qms-audits', { title: 'Smoke audit', planned_date: Y + '-03-01', department_id: other.department_id, lead_auditor_id: lead.id, clauses: '8.5' }, qa);
  check('plan internal audit (IA-…)', au.status === 201, au.body);
  check('audit completion needs a conclusion', (await call('PUT', '/qms-audits/' + au.body.id, { status: 'completed' }, qa)).status === 400);
  const fnd = await call('POST', '/qms-audit-findings', { audit_id: au.body.id, finding_type: 'minor_nc', clause: '8.5.2', description: 'Label missing' }, qa);
  const fRow = (await call('GET', '/qms-audit-findings/' + fnd.body.id)).body;
  check('finding numbered from the audit', /^IA-\d{4}-\d{4}-F01$/.test(fRow.finding_no), fRow);
  check('nonconformity needs a CAPA before closing', (await call('PUT', '/qms-audit-findings/' + fnd.body.id, { status: 'closed' }, qa)).status === 409);
  const fcapa = await call('POST', '/compliance/findings/' + fnd.body.id + '/capa', { description: 'Relabel trays', due_date: Y + '-03-15' }, qa);
  check('finding raises NCR + CAPA', fcapa.status === 201 && /^NCR-/.test(fcapa.body.ncr_no) && /^CAPA-/.test(fcapa.body.capa_no), fcapa.body);
  check('cannot close while CAPA open', (await call('PUT', '/qms-audit-findings/' + fnd.body.id, { status: 'closed' }, qa)).status === 409);
  await call('PUT', '/capas/' + fcapa.body.id, { status: 'completed' });
  check('close finding after CAPA completed', (await call('PUT', '/qms-audit-findings/' + fnd.body.id, { status: 'closed' }, qa)).status === 200);
  check('NCR closed with the finding', (await call('GET', '/ncrs/' + fcapa.body.ncr_id)).body.status === 'closed');
  const obs = await call('POST', '/qms-audit-findings', { audit_id: au.body.id, finding_type: 'observation', description: 'Notes outside system' }, qa);
  check('observation closes without CAPA', (await call('PUT', '/qms-audit-findings/' + obs.body.id, { status: 'closed' }, qa)).status === 200);
  const comp = await call('PUT', '/qms-audits/' + au.body.id, { status: 'completed', conclusion: 'Effective' }, qa);
  check('complete audit', comp.status === 200 && !!(await call('GET', '/qms-audits/' + au.body.id)).body.actual_date, comp.body);
  check('completed audit is a record', (await call('PUT', '/qms-audits/' + au.body.id, { title: 'Changed' }, qa)).status === 409);

  const today = (await call('GET', '/health')).body.time.slice(0, 10);
  const mr = await call('POST', '/qms-reviews', { review_date: today, attendees: 'Smoke' }, qa);
  check('schedule management review (MR-…)', mr.status === 201, mr.body);
  check('actions only after the review is held', (await call('POST', '/qms-actions', { source_type: 'review', source_id: mr.body.id, description: 'x' }, qa)).status === 409);
  const mrIn = (await call('GET', '/compliance/reviews/' + mr.body.id + '/inputs')).body;
  check('review inputs compiled live (9.3.2 a-f)', mrIn.recorded === false && mrIn.c_performance && mrIn.c_performance.objectives && mrIn.f_improvement, mrIn);
  check('holding needs minutes', (await call('POST', '/compliance/reviews/' + mr.body.id + '/hold', {}, qa)).status === 400);
  check('hold review', (await call('POST', '/compliance/reviews/' + mr.body.id + '/hold', { minutes: 'QMS effective' }, qa)).body.status === 'held');
  check('inputs frozen in the record', (await call('GET', '/compliance/reviews/' + mr.body.id + '/inputs')).body.recorded === true);
  check('held review cannot change', (await call('PUT', '/qms-reviews/' + mr.body.id, { attendees: 'x' }, qa)).status === 409 && (await call('DELETE', '/compliance/reviews/' + mr.body.id)).status === 409);
  const ra = await call('POST', '/qms-actions', { source_type: 'review', source_id: mr.body.id, description: 'Improve labelling', due_date: Y + '-04-01' }, qa);
  check('review action (ACT-…)', ra.status === 201 && (await call('GET', '/qms-actions/' + ra.body.id)).body.action_no.indexOf('ACT-') === 0, ra.body);
  check('complete action stamps date', (await call('PUT', '/qms-actions/' + ra.body.id, { status: 'completed' }, qa)).status === 200 && !!(await call('GET', '/qms-actions/' + ra.body.id)).body.completed_at);

  check('risk scale is 1-5', (await call('POST', '/qms-risks', { title: 'x', likelihood: 6, impact: 2 }, qa)).status === 400);
  check('opportunity cannot be avoided', (await call('POST', '/qms-risks', { kind: 'opportunity', title: 'x', likelihood: 2, impact: 2, treatment: 'avoid' }, qa)).status === 400);
  const rk = await call('POST', '/qms-risks', { title: 'Smoke risk', likelihood: 4, impact: 4 }, qa);
  const rkRow = (await call('GET', '/qms-risks/' + rk.body.id)).body;
  check('risk scored 16 = high (RSK-…)', rkRow.score === 16 && rkRow.level === 'high' && /^RSK-/.test(rkRow.risk_no), rkRow);
  check('objective % target limited to 0-100', (await call('POST', '/qms-objectives', { code: 'T' + dno, title: 'x', metric: 'quality_pass_rate', target: 150 }, qa)).status === 400);
  const ob = await call('POST', '/qms-objectives', { code: 'T' + dno, title: 'Pass rate', metric: 'quality_pass_rate', target: 90 }, qa);
  const obRow = (await call('GET', '/compliance/objectives')).body.rows.filter(function (o) { return o.id === ob.body.id; })[0];
  check('objective measured live with 6-month trend', obRow && obRow.direction === 'min' && obRow.trend.length === 6 && ['on_target', 'off_target', 'no_data'].indexOf(obRow.result) >= 0, obRow);
  await call('PUT', '/qms-objectives/' + ob.body.id, { status: 'retired' }, qa);

  console.log('Value chain: ERP <-> MES <-> CPS');
  const vcust = (await call('GET', '/customers?status=active&pageSize=1')).body.rows[0];
  const bom1 = await call('POST', '/crop-materials', { crop_id: cropNew.body.id, material_id: 1, unit: 'trays', qty_per_unit: 0.5 });
  check('add bill-of-materials line', bom1.status === 201, bom1.body);
  check('duplicate BOM line rejected', (await call('POST', '/crop-materials', { crop_id: cropNew.body.id, material_id: 1, unit: 'trays', qty_per_unit: 1 })).status === 400);
  const bom2 = await call('POST', '/crop-materials', { crop_id: cropNew.body.id, material_id: 2, unit: 'trays', qty_per_unit: 1000 });
  const vso = await call('POST', '/sales-orders', { customer_id: vcust.id, order_date: '2030-05-01', delivery_date: '2030-06-30', tax_rate: 9, lines: [{ crop_id: cropNew.body.id, description: 'Basil seedling trays', quantity: 200, unit: 'trays', unit_price: 5 }] });
  const ful1 = await call('GET', '/sales-orders/' + vso.body.id + '/fulfilment');
  check('supply check reports shortage', ful1.status === 200 && ful1.body.status === 'short' && ful1.body.lines[0].shortage === 200, ful1.body);
  check('viewer cannot plan production', (await call('POST', '/sales-orders/' + vso.body.id + '/plan-production', {}, viewer.body.token)).status === 403);
  const plan = await call('POST', '/sales-orders/' + vso.body.id + '/plan-production', {});
  const vpo = plan.body && plan.body.created && plan.body.created[0];
  check('plan production for shortfall', plan.status === 201 || plan.status === 200 ? vpo && vpo.quantity === 200 && vpo.unit === 'trays' && vpo.plan_end === '2030-06-30' && vpo.late === false : false, plan.body);
  check('planning again creates nothing', ((await call('POST', '/sales-orders/' + vso.body.id + '/plan-production', {})).body.created || [1]).length === 0);
  check('order now covered by planned production', (await call('GET', '/sales-orders/' + vso.body.id + '/fulfilment')).body.status === 'planned');
  const sugg = (await call('GET', '/purchasing/suggestions')).body.rows.filter(function (x) { return x.id === 2; })[0];
  check('BOM demand drives purchase suggestion', sugg && sugg.reason === 'production' && sugg.for_orders.indexOf(vpo.order_no) >= 0 && sugg.production_demand >= 200000, sugg);
  check('remove BOM line', (await call('DELETE', '/crop-materials/' + bom2.body.id)).status === 200);
  const mreq = await call('GET', '/production-orders/' + vpo.id + '/materials');
  check('material requirements from BOM', mreq.status === 200 && mreq.body.rows.length === 1 && mreq.body.rows[0].required === 100 && mreq.body.order.sales_order_id === vso.body.id, mreq.body);
  check('cannot issue before release', (await call('POST', '/production-orders/' + vpo.id + '/issue-materials', {})).status === 409);
  await call('PUT', '/production-orders/' + vpo.id, { status: 'in_progress' });
  const iss = await call('POST', '/production-orders/' + vpo.id + '/issue-materials', {});
  check('issue materials per BOM', (iss.status === 200 || iss.status === 201) && iss.body.issued.length === 1 && iss.body.issued[0].quantity === 100, iss.body);
  check('requirements fully issued', (await call('GET', '/production-orders/' + vpo.id + '/materials')).body.status === 'issued');
  const vconf = await call('POST', '/sales-orders/' + vso.body.id + '/confirm', { override_credit: true });
  check('confirm reports supply status', vconf.body && vconf.body.supply === 'planned', vconf.body);
  const vch = await call('GET', '/chain/orders/' + vso.body.id);
  check('order chain links ERP, MES and CPS stages', vch.status === 200 && vch.body.stages.order === 'done' && vch.body.stages.plan === 'done' && vch.body.stages.produce === 'active' && vch.body.production_orders[0].materials.status === 'issued', vch.body && vch.body.stages);
  check('order chain list', (await call('GET', '/chain/orders?status=open')).body.rows.some(function (x) { return x.id === vso.body.id; }));
  check('climate tolerance setting validated', (await call('PUT', '/settings', { 'cps.climate_tolerance_temp': 'abc' })).status === 400);
  const vh = await call('GET', '/chain/health');
  check('value chain health', vh.status === 200 && Array.isArray(vh.body.short_orders) && Array.isArray(vh.body.climate_risks), vh.body);
  const hot = await call('POST', '/crops', { code: 'CR-H' + Date.now() % 100000, name_en: 'Test Hot Crop', category: 'vegetables', temp_min: 40, temp_max: 45, hum_min: 0, hum_max: 100 });
  const day = function (n) { const x = new Date(Date.now() + n * 86400000); return x.getFullYear() + '-' + String(x.getMonth() + 1).padStart(2, '0') + '-' + String(x.getDate()).padStart(2, '0'); };
  const hb = await call('POST', '/batches', { crop_id: hot.body.id, greenhouse_id: gh[0].id, start_date: day(-5), quantity: 10, unit: 'trays' });
  const hcl = await call('GET', '/batches/' + hb.body.id + '/climate');
  check('CPS climate compliance scored', hcl.status === 200 && hcl.body.hours > 0 && hcl.body.status === 'at_risk', hcl.body);
  const gate = await call('POST', '/batches/' + hb.body.id + '/status', { status: 'completed', yield_kg: 5 });
  check('harvest blocked by climate risk', gate.status === 409 && /Climate compliance/.test(gate.body.message), gate.body);
  check('harvest with override', (await call('POST', '/batches/' + hb.body.id + '/status', { status: 'completed', yield_kg: 5, override_quality: 1 })).status === 200);
  const htr = (await call('GET', '/batches/' + hb.body.id + '/trace')).body;
  check('climate result stored on batch', htr.batch.climate_status === 'at_risk' && htr.batch.climate_score !== null && htr.events.some(function (e) { return e.stage === 'climate'; }), htr.batch);

  console.log('Local AI: yield, pest & disease, growth, scouting, self-learning');
  const aov = await call('GET', '/ai/overview');
  check('AI overview', aov.status === 200 && aov.body.counts.climate_days > 0 && aov.body.pests.length === 8, aov.body);
  const yl = await call('GET', '/ai/yield');
  check('yield model active and predicting', yl.status === 200 && yl.body.model && yl.body.model.status === 'active' && !yl.body.model.model && yl.body.rows.length > 0 && yl.body.rows[0].kg_per_m2 > 0 && yl.body.rows[0].low <= yl.body.rows[0].kg_per_m2, yl.body.model);
  check('yield model beats crop-average baseline', yl.body.model && yl.body.model.metrics.test.mae < yl.body.model.metrics.baseline_mae, yl.body.model && yl.body.model.metrics.candidates);
  check('yield prediction explained', yl.body.rows[0] && Array.isArray(yl.body.rows[0].drivers) && yl.body.rows[0].drivers.length > 0, yl.body.rows[0]);
  // training runs in worker threads: the API keeps answering meanwhile (SRS 8.1)
  const rtP = call('POST', '/ai/yield/train', {}); const hz = [];
  for (let i = 0; i < 5; i++) { const t0 = Date.now(); await call('GET', '/health'); hz.push(Date.now() - t0); }
  const rt = await rtP;
  const wk = (await call('GET', '/ai/workers')).body;
  check('model training in worker threads, API answering meanwhile', wk.threads === true && wk.jobs >= 4 && wk.failed === 0 && Math.max.apply(null, hz) < 1000, { wk: wk, health_ms: hz });
  check('manual retraining (re-study) stores a new version', rt.status < 300 && rt.body.version > yl.body.model.version && ['active', 'rejected'].indexOf(rt.body.status) >= 0 && rt.body.metrics.decision.active_version === yl.body.model.version, rt.body);
  const reg = await call('GET', '/ai/models?kind=yield');
  check('model registry keeps versions', reg.status === 200 && reg.body.rows.length >= 2 && reg.body.rows.filter(function (m) { return m.status === 'active'; }).length === 1, reg.body.rows);
  const old = reg.body.rows.filter(function (m) { return m.status !== 'active'; })[0];
  const act = await call('POST', '/ai/models/' + old.id + '/activate');
  const reg2 = (await call('GET', '/ai/models?kind=yield')).body.rows;
  check('rollback: activate an earlier version', act.status < 300 && reg2.filter(function (m) { return m.status === 'active'; }).map(function (m) { return m.id; }).join() === String(old.id), reg2);
  const pr = await call('GET', '/ai/pest-risk');
  const p0 = pr.body.greenhouses && pr.body.greenhouses[0] && pr.body.greenhouses[0].pests[0];
  check('pest & disease risk per greenhouse', pr.status === 200 && pr.body.greenhouses.length > 0 && pr.body.greenhouses[0].pests.length === 8 && p0.risk >= 0 && p0.risk <= 100 && p0.series.length === 14 && p0.advice.length === 2, p0);
  check('pest risk uses learned and rule models', pr.body.greenhouses[0].pests.some(function (p) { return p.source === 'learned'; }) && pr.body.greenhouses[0].pests.some(function (p) { return p.source === 'rule'; }), pr.body.greenhouses[0].pests.map(function (p) { return p.code + ':' + p.source; }));
  const scr = await call('POST', '/scouting/rounds', { greenhouse_id: gh[0].id, observed_on: day(0), observations: [{ pest_code: 'APHID', severity: 3, trap_count: 40, action_taken: 'Aphidius released' }, { pest_code: 'BOTRYTIS', severity: 0 }] });
  check('record scouting round', scr.status === 200 && /^SC-\d{8}-\d{2}$/.test(scr.body.round_no) && scr.body.observations === 2, scr.body);
  check('scouting rejects unknown pest', (await call('POST', '/scouting/rounds', { greenhouse_id: gh[0].id, observed_on: day(0), observations: [{ pest_code: 'DRAGON', severity: 1 }] })).status === 400);
  check('scouting rejects future date', (await call('POST', '/scouting/rounds', { greenhouse_id: gh[0].id, observed_on: day(3), observations: [{ pest_code: 'APHID', severity: 1 }] })).status === 400);
  const aph = (await call('GET', '/ai/pest-risk?greenhouse_id=' + gh[0].id)).body.greenhouses[0].pests.filter(function (p) { return p.code === 'APHID'; })[0];
  check('scouting finding raises the risk', aph.last_found >= 3 && aph.drivers.some(function (dv) { return dv.feature === 'prev'; }), aph);
  check('scouting log lists the round', (await call('GET', '/scouting-records?round_no=' + scr.body.round_no)).body.rows.length === 2);
  const grw = await call('GET', '/ai/growth');
  const g0 = grw.body.rows && grw.body.rows[0];
  check('crop growth model (degree-days, stage, ready date)', grw.status === 200 && g0 && g0.gdd > 0 && g0.target_gdd > 0 && g0.stage && g0.series.length === g0.days + 1 && !!g0.predicted_ready, g0 && { gdd: g0.gdd, target: g0.target_gdd, stage: g0.stage });
  const site = await call('GET', '/ai/site');
  check('site map data', site.status === 200 && site.body.greenhouses.length > 0 && site.body.greenhouses[0].top_risk && Array.isArray(site.body.greenhouses[0].batches), site.body.greenhouses && site.body.greenhouses[0]);
  const ss = await call('POST', '/ai/self-study');
  check('self-learning run', ss.status === 200 && Array.isArray(ss.body.done) && /climate days/.test(ss.body.done[0]), ss.body);
  check('AI settings validated', (await call('PUT', '/settings', { 'ai.auto_retrain': 'maybe' })).status === 400 && (await call('PUT', '/settings', { 'ai.min_new_batches': '5' })).status === 200);
  check('viewer reads AI but cannot retrain', (await call('GET', '/ai/yield', null, viewer.body.token)).status === 200 && (await call('POST', '/ai/yield/train', {}, viewer.body.token)).status === 403 && (await call('POST', '/scouting/rounds', { greenhouse_id: gh[0].id, observed_on: day(0), observations: [{ pest_code: 'APHID', severity: 1 }] }, viewer.body.token)).status === 403);

  console.log('Password recovery (offline recovery codes)');
  const vRole = (await call('GET', '/roles')).body.rows.filter(function (r) { return r.code === 'viewer'; })[0];
  const rName = 'rec' + Date.now().toString(36);
  const ru = await call('POST', '/users', { username: rName, password: 'Recover01x', display_name: 'Recovery Test', role_id: vRole.id });
  const rTok = (await call('POST', '/auth/login', { username: rName, password: 'Recover01x' })).body.token;
  check('recovery codes need the current password', (await call('POST', '/auth/recovery/generate', { password: 'wrong' }, rTok)).status === 400);
  const gen = await call('POST', '/auth/recovery/generate', { password: 'Recover01x' }, rTok);
  check('10 one-time codes created', gen.status === 200 && gen.body.codes.length === 10 && /^[A-Z2-9]{5}-[A-Z2-9]{5}$/.test(gen.body.codes[0]), gen.body);
  check('wrong code refused', (await call('POST', '/auth/recover', { username: rName, code: 'AAAAA-AAAAA', new_password: 'Newpass123' })).status === 401);
  const rec = await call('POST', '/auth/recover', { username: rName, code: gen.body.codes[3].toLowerCase().replace('-', ' '), new_password: 'Newpass123' });
  check('code + new password signs in', rec.status === 200 && rec.body.token && rec.body.codes_left === 9 && rec.body.user.must_change_password === false, rec.body);
  check('old sessions revoked after recovery', (await call('GET', '/auth/me', null, rTok)).status === 401);
  check('a code works only once', (await call('POST', '/auth/recover', { username: rName, code: gen.body.codes[3], new_password: 'Other1234x' })).status === 401);
  check('new password works, old does not', (await call('POST', '/auth/login', { username: rName, password: 'Newpass123' })).status === 200 && (await call('POST', '/auth/login', { username: rName, password: 'Recover01x' })).status === 401);
  check('remaining codes reported', (await call('GET', '/auth/recovery', null, rec.body.token)).body.remaining === 9 && Number((await call('GET', '/users')).body.rows.filter(function (u) { return u.username === rName; })[0].recovery_left) === 9);
  await call('PUT', '/users/' + ru.body.id, { is_active: false });

  console.log('Database-held catalogues: value lists, pests, crop photos, cut-offs, sensor ranges');
  const cc = await call('GET', '/lookups?list=crop_category');
  check('crop categories from the database', cc.status === 200 && cc.body.rows.length >= 7, cc.body);
  check('viewer cannot edit value lists', (await call('POST', '/lookups', { list: 'crop_category', code: 'x_view', name_en: 'X' }, viewer.body.token)).status === 403);
  const herb = 'herbs' + (Date.now() % 100000);
  const lk = await call('POST', '/lookups', { list: 'crop_category', code: herb, name_en: 'Herbs', name_zh: '香草' });
  check('add crop category', lk.status === 201, lk.body);
  const hc = await call('POST', '/crops', { code: 'CR-H' + Date.now() % 100000, name_en: 'Test Mint', category: herb, plant_form: 'rosette', growing_system: 'nft' });
  check('crop accepts the new category', hc.status === 201, hc.body);
  check('crop rejects an unknown plant form', (await call('POST', '/crops', { code: 'X2', name_en: 'X', category: herb, plant_form: 'tree' })).status === 400);
  await call('PUT', '/lookups/' + lk.body.id, { is_active: false });
  check('deactivated category not offered for new crops', (await call('POST', '/crops', { code: 'X3', name_en: 'X', category: herb })).status === 400);
  check('existing crop keeps its deactivated category', (await call('PUT', '/crops/' + hc.body.id, { name_en: 'Test Mint 2', category: herb })).status === 200);
  check('category in use cannot be deleted', (await call('DELETE', '/lookups/' + lk.body.id)).status === 400);
  check('expense rejects unknown category', (await call('POST', '/expenses', { exp_date: day(0), category: 'nope', description: 'x', amount: 5 })).status === 400);
  const newCrop = (await call('GET', '/crops/' + hc.body.id)).body;
  check('new crop gets form and system', newCrop.plant_form === 'rosette' && newCrop.growing_system === 'nft', newCrop);
  const pests = await call('GET', '/pests');
  check('pest catalogue from the database', pests.status === 200 && pests.body.rows.length >= 8 && pests.body.features.length > 5, pests.body);
  check('pest rule rejects unknown feature', (await call('POST', '/pests', { code: 'BAD_RULE', name_en: 'X', kind: 'pest', hosts: 'vegetables', rule: { _: -3, moon_phase: 1 } })).status === 400);
  check('pest rejects unknown host category', (await call('POST', '/pests', { code: 'BAD_HOST', name_en: 'X', kind: 'pest', hosts: 'cars', rule: { _: -3 } })).status === 400);
  const pcode = 'LEAFMINER' + (Date.now() % 1000);
  const np = await call('POST', '/pests', { code: pcode, name_en: 'Leaf miner', name_zh: '潜叶蝇', kind: 'pest', hosts: 'vegetables,flowers', rule: { _: -3.2, gdd10_7d: 0.02, prev: 1.7, host: 0.5 }, advice_en: 'Yellow traps', is_active: true });
  check('add pest to the catalogue', np.status === 201, np.body);
  check('new pest offered for scouting', (await call('GET', '/scouting/catalog')).body.rows.some(function (p) { return p.code === pcode; }));
  check('new pest forecast with its rule', (await call('GET', '/ai/pest-risk?greenhouse_id=' + gh[0].id)).body.greenhouses[0].pests.some(function (p) { return p.code === pcode && p.source === 'rule'; }));
  check('scouting accepts the new pest', (await call('POST', '/scouting/rounds', { greenhouse_id: gh[0].id, observed_on: day(0), observations: [{ pest_code: pcode, severity: 1 }] })).status === 200);
  check('pest used in scouting cannot be deleted', (await call('DELETE', '/pests/' + np.body.id)).status === 400);
  await call('PUT', '/pests/' + np.body.id, { is_active: false });
  check('deactivated pest leaves scouting and forecast', !(await call('GET', '/scouting/catalog')).body.rows.some(function (p) { return p.code === pcode; }) &&
    (await call('POST', '/scouting/rounds', { greenhouse_id: gh[0].id, observed_on: day(0), observations: [{ pest_code: pcode, severity: 1 }] })).status === 400);
  const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  check('photo upload rejects non-images', (await call('PUT', '/crops/' + hc.body.id + '/photo', { data: Buffer.from('hello world').toString('base64') })).status === 400);
  check('upload crop photo', (await call('PUT', '/crops/' + hc.body.id + '/photo', { data: 'data:image/png;base64,' + PNG, credit: 'test' })).status === 200);
  const img = await new Promise(function (resolve, reject) { http.get(Object.assign({}, BASE, { path: '/api/crops/' + hc.body.id + '/photo?token=' + encodeURIComponent(token) }), function (res) { const ch = []; res.on('data', function (c) { ch.push(c); }); res.on('end', function () { resolve({ status: res.statusCode, type: res.headers['content-type'], buf: Buffer.concat(ch) }); }); }).on('error', reject); });
  check('photo served from the database', img.status === 200 && img.type === 'image/png' && img.buf.toString('base64') === PNG, { status: img.status, type: img.type });
  check('crop list carries photo info', (await call('GET', '/crops/' + hc.body.id)).body.photo_credit === 'test');
  check('remove crop photo', (await call('DELETE', '/crops/' + hc.body.id + '/photo')).status === 200 && (await call('GET', '/crops/' + hc.body.id)).body.photo_at === null);
  const gr0 = (await call('GET', '/ai/growth')).body.rows[0];
  check('growth view gets form, system and photo from the crop', gr0 && gr0.plant_form && gr0.growing_system && 'photo_at' in gr0, gr0);
  check('compliance cut-offs: watch must be below good', (await call('PUT', '/settings', { 'cps.climate_good_pct': '70', 'cps.climate_watch_pct': '80' })).status === 400);
  check('compliance cut-offs saved', (await call('PUT', '/settings', { 'cps.climate_good_pct': '88', 'cps.climate_watch_pct': '70' })).status === 200);
  const thr = (await call('GET', '/chain/health')).body;
  check('cut-offs used by the value chain', thr && thr.thresholds && thr.thresholds.good === 88 && thr.thresholds.watch === 70, thr && thr.thresholds);
  await call('PUT', '/settings', { 'cps.climate_good_pct': '90', 'cps.climate_watch_pct': '75' });
  check('valid ranges reject min >= max', (await call('PUT', '/settings', { 'cps.valid_ranges': JSON.stringify({ temperature: [50, 10] }) })).status === 400);
  const vr = (await call('GET', '/settings')).body['cps.valid_ranges'];
  check('valid ranges stored as a setting', vr && JSON.parse(vr).temperature.length === 2, vr);
  check('valid ranges saved', (await call('PUT', '/settings', { 'cps.valid_ranges': vr })).status === 200);
  const dv = (await call('GET', '/devices?device_type=sensor&pageSize=1')).body.rows[0];
  check('device range override validated', (await call('PUT', '/devices/' + dv.id, { valid_ranges: '{"temperature": "hot"}' })).status === 400 && (await call('PUT', '/devices/' + dv.id, { valid_ranges: '{"temperature": [-10, 50]}' })).status === 200);
  await call('PUT', '/devices/' + dv.id, { valid_ranges: '' });

  console.log('Closed loop: crop climate targets, irrigation decisions, pest actions, supply automation');
  const ct = await call('GET', '/climate-targets?refresh=1');
  check('climate target for every greenhouse', ct.status === 200 && ct.body.rows.length === gh.length, ct.body);
  const tcrop = ct.body.rows.filter(function (x) { return x.source === 'crop'; });
  check('target follows the growing crops', tcrop.length > 0 && tcrop.every(function (x) { return x.crops > 0 && x.temp_min < x.temp_max && /BN-/.test(x.detail); }), ct.body.rows.map(function (x) { return [x.code, x.source, x.temp_min, x.temp_max, x.detail]; }));
  const trule = tcrop[0].rules.filter(function (x) { return x.track_target === 'temp_max'; })[0];
  check('temperature rules act on the crop target', trule && trule.effective === Math.round((tcrop[0].temp_max + Number(trule.track_offset)) * 10) / 10, trule);
  check('rule tracking must match the metric', (await call('POST', '/automation-rules', { greenhouse_id: gh[0].id, name: 'x', metric: 'temperature', operator: '>', threshold: 30, target_subtype: 'ventilation_fan', command: 'on', track_target: 'hum_max' })).status === 400);
  check('irrigation moisture band validated', (await call('PUT', '/settings', { 'irrigation.moisture_min': '60', 'irrigation.moisture_max': '40' })).status === 400);
  check('irrigation switch validated', (await call('PUT', '/settings', { 'irrigation.skip_empty': 'maybe' })).status === 400);
  check('crop moisture band validated', (await call('PUT', '/crops/' + hc.body.id, { soil_moisture_min: 60, soil_moisture_max: 40 })).status === 400);
  await call('PUT', '/settings', { 'ai.action_risk_pct': '1' });
  const pa = await call('POST', '/ai/pest-actions', {});
  check('pest risk creates scouting tasks', pa.status === 200 && pa.body.tasks.length > 0, pa.body);
  check('without authorization the AI only suggests humidity corrections', pa.body.auto_adjust === false && pa.body.corrections.length === 0 && pa.body.suggestions.length > 0, { auto: pa.body.auto_adjust, c: pa.body.corrections, s: pa.body.suggestions });
  const sgs = (await call('GET', '/ai/pest-actions/suggestions')).body.suggestions || [];
  check('suggestions listed without creating anything', sgs.length > 0 && sgs.every(function (x) { return x.delta < 0 && !x.applied_until; }), sgs[0]);
  const apl = sgs[0] ? await call('POST', '/ai/pest-actions/apply', { greenhouse_id: sgs[0].greenhouse_id, pest: sgs[0].pest }) : { status: 0, body: {} };
  check('a person applies one suggested correction', apl.status === 200 && apl.body.corrections.length === 1 && apl.body.corrections[0].greenhouse === sgs[0].greenhouse, apl.body);
  check('applied correction shown as applied', ((await call('GET', '/ai/pest-actions/suggestions')).body.suggestions || []).some(function (x) { return x.greenhouse_id === sgs[0].greenhouse_id && x.pest === sgs[0].pest && x.applied_until; }));
  check('apply needs greenhouse and pest', (await call('POST', '/ai/pest-actions/apply', {})).status === 400);
  check('no duplicate scouting tasks', (await call('POST', '/ai/pest-actions', {})).body.tasks.length === 0);
  check('AI authorization switch validated', (await call('PUT', '/settings', { 'ai.risk_auto_adjust': 'yes' })).status === 400);
  await call('PUT', '/settings', { 'ai.risk_auto_adjust': 'true' });
  check('authorized: corrections applied automatically', (await call('POST', '/ai/pest-actions', {})).body.auto_adjust === true);
  const ct2 = (await call('GET', '/climate-targets?refresh=1')).body.rows.filter(function (x) { return x.corrections.length; });
  check('humidity-driven disease risk lowers the humidity target', ct2.length > 0 && ct2.every(function (x) { return x.adjustments.some(function (a) { return a.field === 'hum_max' && a.delta < 0; }); }), ct2.map(function (x) { return [x.code, x.hum_max, x.adjustments]; }));
  await call('PUT', '/settings', { 'ai.action_risk_pct': '40', 'ai.risk_auto_adjust': 'false' });
  const octx = await call('GET', '/sales/order-context?customer_id=' + vcust.id + '&due=2030-08-30');
  check('order form context: customer credit and crop supply', octx.status === 200 && octx.body.customer && typeof octx.body.customer.exposure === 'number' && Object.keys(octx.body.crops).length > 0 && Object.keys(octx.body.crops).every(function (k) { return typeof octx.body.crops[k].stock_kg === 'number'; }), octx.body && octx.body.customer);
  const aso = await call('POST', '/sales-orders', { customer_id: vcust.id, order_date: '2030-07-01', delivery_date: '2030-08-30', tax_rate: 9, lines: [{ crop_id: cropNew.body.id, description: 'Basil trays (auto plan)', quantity: 50, unit: 'trays', unit_price: 5 }] });
  const aconf = await call('POST', '/sales-orders/' + aso.body.id + '/confirm', { override_credit: true });
  check('confirming a short order plans production', aconf.status < 300 && aconf.body.planned && aconf.body.planned.length === 1 && aconf.body.supply === 'planned', aconf.body);
  const gcrop = (await call('GET', '/ai/growth')).body.rows[0];
  const gso = await call('POST', '/sales-orders', { customer_id: vcust.id, order_date: '2031-01-01', delivery_date: '2031-12-31', tax_rate: 9, lines: [{ crop_id: gcrop.crop_id, description: 'Forecast test', quantity: 100000, unit: 'kg', unit_price: 1 }] });
  const gful = (await call('GET', '/sales-orders/' + gso.body.id + '/fulfilment')).body;
  check('supply check counts growing batches at forecast', gful.lines[0].from_growing > 0 && gful.lines[0].growing_batches.length > 0, gful.lines[0]);
  await call('POST', '/sales-orders/' + gso.body.id + '/cancel', {});
  const ad = await call('POST', '/purchasing/auto-drafts', {});
  check('draft purchase orders for production shortfalls', ad.status === 200 && Array.isArray(ad.body.created), ad.body);
  check('no duplicate purchase drafts', ad.status === 200 && (await call('POST', '/purchasing/auto-drafts', {})).body.created.length === 0);

  console.log('Analytics, reports, system');
  const ov = await call('GET', '/analytics/overview?days=30');
  check('analytics overview', ov.status === 200 && ov.body.kpi, ov.body);
  const fc = await call('GET', '/analytics/forecast');
  check('python forecast', fc.body && fc.body.available === true, fc.body);
  const rep = await call('POST', '/reports', { report_type: 'production', period_start: '2026-01-01', period_end: '2030-12-31', format: 'xlsx' });
  check('generate xlsx report', rep.status === 201, rep.body);
  check('system info', (await call('GET', '/system/info')).body.services.length > 3);
  const dash = await call('GET', '/dashboard');
  check('dashboard', dash.status === 200 && Array.isArray(dash.body.irrigation) && dash.body.irrigation.length > 0, dash.body);
  const bk = await call('POST', '/backups');
  check('database backup', bk.status === 201 && bk.body.sha256, bk.body);
  check('settings whitelist', (await call('PUT', '/settings', { 'evil.key': 'x' })).status === 400);
  const OUT = { mean: 8.5, amplitude: 16, coldest_doy: 15, diurnal: 5, humidity: 65, daylen_amp: 2.7, lux_winter: 35000, lux_summer: 85000, snow: true };
  check('simulator outdoor model rejects a non-number', (await call('PUT', '/settings', { 'sim.outdoor': JSON.stringify(Object.assign({}, OUT, { mean: 'abc' })) })).status === 400);
  check('simulator outdoor model rejects a missing field', (await call('PUT', '/settings', { 'sim.outdoor': JSON.stringify({ mean: 8.5 }) })).status === 400);
  check('simulator outdoor model rejects summer light below winter', (await call('PUT', '/settings', { 'sim.outdoor': JSON.stringify(Object.assign({}, OUT, { lux_winter: 90000 })) })).status === 400);
  const outOk = await call('PUT', '/settings', { 'sim.outdoor': JSON.stringify(Object.assign({}, OUT, { mean: '9' })) });
  check('simulator outdoor model saved as numbers', outOk.status === 200 && JSON.parse((await call('GET', '/settings')).body['sim.outdoor']).mean === 9);
  await call('PUT', '/settings', { 'sim.outdoor': JSON.stringify(OUT) });
  check('minimum switch interval rejects values outside 0-3600 s', (await call('PUT', '/settings', { 'control.min_dwell_s': '-5' })).status === 400 && (await call('PUT', '/settings', { 'control.min_dwell_s': '7200' })).status === 400);
  check('minimum switch interval saved', (await call('PUT', '/settings', { 'control.min_dwell_s': '300' })).status === 200);

  console.log('Closed loop: light, CO2, cooling and shading');
  const ctl = (await call('GET', '/climate-targets')).body;
  const ct1 = ctl.rows.filter(function (x) { return x.crops > 0; })[0] || ct.rows[0];
  check('targets carry DLI, photoperiod and CO2 band', ct1 && ct1.dli_target > 0 && ct1.photoperiod_h > 0 && ct1.co2_min > 0 && ct1.co2_max > ct1.co2_min, ct1);
  check('cooling pad rule follows temp_max', ct1 && ct1.rules.some(function (r) { return r.target_subtype === 'cooling_pad' && r.track_target === 'temp_max'; }), ct1 && ct1.rules);
  check('shade rules follow temperature and crop light maximum', ct1 && ct1.rules.filter(function (r) { return r.target_subtype === 'shade_curtain' && r.track_target; }).length >= 2);
  check('grow lights follow the DLI schedule', ct1 && ct1.rules.some(function (r) { return r.target_subtype === 'grow_light' && r.metric === 'dli_lag'; }));
  check('CO2 dosing follows the stage minimum', ct1 && ct1.rules.some(function (r) { return r.target_subtype === 'co2_doser' && r.track_target === 'co2_min'; }));
  const lp = await call('GET', '/light-plan');
  check('light plan: PAR and DLI today per greenhouse', lp.status === 200 && lp.body.rows.length === 4 && lp.body.rows.every(function (r) { return r.dli_today !== null; }), lp.body);
  check('rule tracking a field of another metric rejected', (await call('POST', '/automation-rules', { greenhouse_id: 1, name: 'x', metric: 'humidity', operator: '>', threshold: 1, target_subtype: 'heater', command: 'on', track_target: 'co2_min' })).status === 400);
  check('lux to PPFD factor range enforced', (await call('PUT', '/settings', { 'control.lux_to_ppfd': '5' })).status === 400);
  check('tariff must cover 24 h', (await call('PUT', '/settings', { 'energy.tariff': '[{"from":0,"to":10,"price":1}]' })).status === 400);

  console.log('Energy, scenarios, crop model, cache');
  const sc = await call('POST', '/scenarios/run', { greenhouse_id: 1, name: 'smoke: cold snap', days: 1, outdoor: { temp_delta: -8 } });
  check('scenario run against baseline', sc.status === 201 && sc.body.summary && sc.body.summary.delta.energy_kwh > 0 && sc.body.source === 'model', sc.body && sc.body.summary);
  check('scenario: colder outside needs more heating', sc.body.scenario && sc.body.scenario.heating_kwh > sc.body.baseline.heating_kwh);
  check('scenario days limited to 1-14', (await call('POST', '/scenarios/run', { greenhouse_id: 1, days: 30 })).status === 400);
  if (sc.body.id) check('delete scenario', (await call('DELETE', '/scenarios/' + sc.body.id)).status === 200);
  const eop = await call('POST', '/energy/optimise', { greenhouse_id: 1 });
  const best = eop.body && eop.body.rows && eop.body.rows[0];
  check('energy optimiser preview', eop.status === 200 && best && (best.skipped || (best.candidates > 10 && best.best && best.best.temp_pct >= best.compliance_floor - 0.05)), best && { c: best.candidates, s: best.savings, f: best.compliance_floor });
  check('optimiser keeps setpoints inside the crop range', !best || best.skipped || (best.best.delta.temp_min >= 0 && best.best.delta.temp_max <= 0 && best.best.delta.dli_target <= 0));
  const cm = await call('GET', '/crop-model');
  check('crop model of growing batches', cm.status === 200 && Array.isArray(cm.body.rows) && cm.body.rows.every(function (r) { return r.predicted_kg_m2 >= 0 && r.lai > 0; }), cm.body && cm.body.rows && cm.body.rows[0]);
  check('cache statistics', (await call('GET', '/system/cache')).body.generation >= 0);

  console.log('Image-based crop monitoring');
  const vo = await call('GET', '/vision/overview');
  check('vision overview', vo.status === 200 && Array.isArray(vo.body.classes) && vo.body.classes.length === 5, vo.body);
  check('non-image upload rejected', (await call('POST', '/vision/images', { data: 'aGVsbG8=' })).status === 400);
  if (vo.body.model && vo.body.model.exists) {
    // 32 x 32 green square with a yellow blotch, built as a PNG here
    const PNG = require('pngjs').PNG; const p = new PNG({ width: 32, height: 32 });
    for (let i = 0; i < 1024; i++) { const x = i % 32, y = Math.floor(i / 32); const spot = (x - 16) * (x - 16) + (y - 16) * (y - 16) < 30; p.data[4 * i] = spot ? 225 : 50; p.data[4 * i + 1] = spot ? 205 : 140; p.data[4 * i + 2] = spot ? 50 : 45; p.data[4 * i + 3] = 255; }
    const up = await call('POST', '/vision/images', { data: 'data:image/png;base64,' + PNG.sync.write(p).toString('base64'), greenhouse_id: 1, notes: 'smoke test' });
    check('upload and analyse a photo', up.status === 201 && up.body.analysis && up.body.analysis.canopy_pct > 50, up.body.analysis_error || (up.body.analysis && Object.assign({}, up.body.analysis, { overlay: '…' })));
    const inf0 = up.body.id ? (await call('GET', '/vision/images/' + up.body.id + '/inferences')).body.rows || [] : [];
    check('analysis kept in the photo result history', inf0.length === 1 && inf0[0].task === 'vision' && inf0[0].canopy_pct > 50, inf0);
    if (up.body.id) check('delete photo', (await call('DELETE', '/vision/images/' + up.body.id)).status === 200);
  } else console.log('  (no vision model yet: analysis checks skipped — Crop Vision → Generate synthetic training set, Train model)');

  { // planning, fertigation, treatments and harvest, site map, Automation Studio
  console.log('Production planning');
  const pplan = await call('POST', '/planning/plans', { name: 'Smoke test plan', year: 2031, season: 'annual', start_date: '2031-01-01', end_date: '2031-12-31' });
  check('create production plan', pplan.status === 201 && /^PP-2031-/.test(pplan.body.code), pplan.body);
  check('plan without lines cannot be approved', (await call('POST', '/planning/plans/' + pplan.body.id + '/approve')).status === 400);
  check('plan line outside the plan period rejected', (await call('POST', '/planning/plans/' + pplan.body.id + '/lines', { crop_id: 1, greenhouse_id: gh[0].id, quantity: 500, start_date: '2032-03-01', end_date: '2032-04-15' })).status === 400);
  const pline = await call('POST', '/planning/plans/' + pplan.body.id + '/lines', { crop_id: 1, greenhouse_id: gh[0].id, quantity: 500, unit: 'trays', start_date: '2031-03-01', end_date: '2031-04-15' });
  check('add plan line', pline.status === 201 && pline.body.id, pline.body);
  check('generate refused before approval', (await call('POST', '/planning/plans/' + pplan.body.id + '/generate', { force: true })).status === 400);
  check('approve plan', (await call('POST', '/planning/plans/' + pplan.body.id + '/approve')).body.status === 'approved');
  const pchk = await call('POST', '/planning/plans/' + pplan.body.id + '/check');
  check('capacity check of the plan', pchk.status === 200 && Array.isArray(pchk.body.warnings) && pchk.body.lines.indexOf(pline.body.id) >= 0, pchk.body);
  const gen = await call('POST', '/planning/plans/' + pplan.body.id + '/generate', { force: true });
  check('generate production orders from the plan', gen.status === 200 && gen.body.generated === 1 && gen.body.orders[0].plan_line_id === pline.body.id && gen.body.orders[0].quantity === 500 && gen.body.status === 'active', gen.body);
  check('no second order for a fully ordered line', (await call('POST', '/planning/plans/' + pplan.body.id + '/generate', { force: true })).status === 400);
  const pget = await call('GET', '/planning/plans/' + pplan.body.id);
  check('plan progress counts the generated order', pget.status === 200 && pget.body.orders.length === 1 && pget.body.lines[0].ordered_qty === 500, pget.body.lines && pget.body.lines[0]);
  check('plan with orders cannot return to draft', (await call('POST', '/planning/plans/' + pplan.body.id + '/reopen')).status === 400);
  const cap = await call('GET', '/planning/capacity');
  check('capacity per greenhouse and week', cap.status === 200, cap.body && Object.keys(cap.body));

  console.log('Fertigation');
  const recs = (await call('GET', '/fertigation/recipes')).body.rows || [];
  const rec = recs.filter(function (x) { return x.status === 'active'; })[0];
  check('fertilizer recipes', !!rec, recs.length);
  check('recipe without required fields rejected', (await call('POST', '/fertigation/recipes', { name: 'X' })).status === 400);
  const pred = await call('POST', '/fertigation/model/predict', { supply_ec: 2.2, supply_ph: 5.8, vol_l_m2: 1.2, prev_ec: 3, prev_ph: 6.2, rad_mol: 12, moisture: 40, temp: 22 });
  check('root-zone model predicts drain EC / pH', pred.status === 200 && pred.body.drain_ec > 0.5 && pred.body.drain_ec < 8 && pred.body.drain_ph > 4 && pred.body.drain_ph < 9 && pred.body.synthetic === true, pred.body);
  check('root-zone model needs every input', (await call('POST', '/fertigation/model/predict', { supply_ec: 2 })).status === 400);
  check('fertigation run over 120 min rejected', rec && (await call('POST', '/fertigation/runs', { zone_id: z1.id, recipe_id: rec.id, duration_min: 500 })).status === 400);
  const fr = rec ? await call('POST', '/fertigation/runs', { zone_id: z1.id, recipe_id: rec.id, duration_min: 2 }) : { status: 0 };
  check('start a dosed irrigation run', fr.status === 201 && fr.body.id, fr.body);
  if (fr.body && fr.body.id) {
    await sleep(6000);
    const fl = (await call('GET', '/fertigation/live/' + z1.greenhouse_id)).body;
    const L = fl.loop;
    check('dosing loop runs the recipe', L && L.run_id === fr.body.id && L.recipe_id === rec.id, L);
    check('EC setpoint inside the recipe limits', L && L.sp_ec >= Number(rec.ec_min) - 1e-6 && L.sp_ec <= Number(rec.ec_max) + 1e-6, L && { sp_ec: L.sp_ec, ec_min: rec.ec_min, ec_max: rec.ec_max, plan: L.plan && L.plan.method });
    check('model setpoint off until authorized: loop follows the recipe target', L && L.mode === 'pi' && Number(L.sp_ec) === Number(rec.target_ec), L && { mode: L.mode, sp: L.sp_ec, why: L.plan && L.plan.why });
    check('dosing safety limits from recipe and settings', L && L.limits && Math.abs(L.limits.ec_cutoff - (Number(rec.ec_max) + 1.5)) < 0.011 && Math.abs(L.limits.ph_low - (Number(rec.target_ph) - 1)) < 0.011 && L.limits.max_stock_l_run === 60 && L.limits.stock_l_m3 > 0, L && L.limits);
    check('resume refused when dosing is not stopped', (await call('POST', '/fertigation/live/' + z1.greenhouse_id + '/resume', { reason: 'smoke test resume' })).status === 409);
    check('resume needs a reason', (await call('POST', '/fertigation/live/' + z1.greenhouse_id + '/resume', { reason: 'ok' })).status === 400);
    check('dosing limits validated', (await call('PUT', '/settings', { 'fert.ph_low_margin': '9' })).status === 400 && (await call('PUT', '/settings', { 'fert.mpc': 'maybe' })).status === 400 && (await call('PUT', '/settings', { 'fert.max_stock_l_run': '' })).status === 400);
    const ecs = (fl.devices || []).filter(function (d) { return d.subtype === 'ec_supply' && d.protocol === 'simulated'; })[0];
    if (ecs) {
      await call('POST', '/simulation/devices/' + ecs.id + '/disconnect');
      let fs1 = null; for (let i = 0; i < 15 && !(fs1 && fs1.safe_stop); i++) { await sleep(2000); fs1 = (await call('GET', '/fertigation/live/' + z1.greenhouse_id)).body.loop; }
      check('lost supply EC sensor: safe stop, all dosing off', fs1 && fs1.safe_kind === 'sensor' && fs1.can_resume, fs1 && { s: fs1.safe_stop, k: fs1.safe_kind });
      check('resume refused while the cause persists', (await call('POST', '/fertigation/live/' + z1.greenhouse_id + '/resume', { reason: 'smoke: too early' })).status === 409);
      await call('POST', '/simulation/devices/' + ecs.id + '/reconnect');
      let rs = null; for (let i = 0; i < 10; i++) { await sleep(2000); rs = await call('POST', '/fertigation/live/' + z1.greenhouse_id + '/resume', { reason: 'smoke: sensor reconnected and checked' }); if (rs.status === 200) break; }
      check('operator resumes dosing after the cause cleared', rs && rs.status === 200 && rs.body.resumes === 1, rs && rs.body);
      const fs2 = (await call('GET', '/fertigation/live/' + z1.greenhouse_id)).body.loop;
      check('resume recorded with who and why', fs2 && !fs2.safe_stop && fs2.resumes.length === 1 && fs2.resumes[0].by === 'admin' && /reconnected/.test(fs2.resumes[0].reason), fs2 && fs2.resumes);
      // IOT-010: the outage is in the stored communication history (failure rows folded per minute, then a recovery)
      const ch = (await call('GET', '/devices/' + ecs.id + '/comm-history?days=1')).body;
      const errs = (ch.events || []).filter(function (e) { return e.kind === 'error'; }), recs = (ch.events || []).filter(function (e) { return e.kind === 'recovered'; });
      check('stored comm history: failure and recovery', errs.length >= 1 && recs.length >= 1 && recs[0].repeats >= errs.reduce(function (s, e) { return s + e.repeats; }, 0) - 1 && ch.totals.fail >= 1 && ch.totals.ok >= 1, ch.totals && { t: ch.totals, e: errs.length, r: recs.length });
      const hl = (await call('GET', '/cps/comm-health?hours=1')).body;
      check('comm health ranks the device with failures', (hl.rows || []).some(function (x) { return x.device_id === ecs.id && x.fail >= 1 && x.outages >= 1; }), (hl.rows || []).slice(0, 2));
    }
    check('second dosed run in the same greenhouse refused', (await call('POST', '/fertigation/runs', { zone_id: z1.id, recipe_id: rec.id, duration_min: 2 })).status >= 400);
    check('stop the dosed run', (await call('POST', '/irrigation/runs/' + fr.body.id + '/stop')).status === 200);
    await sleep(1500);
    const fruns = (await call('GET', '/fertigation/runs?greenhouse_id=' + z1.greenhouse_id)).body.rows || [];
    check('fertigation run logged', fruns.some(function (x) { return x.run_id === fr.body.id || x.irrigation_run_id === fr.body.id; }), fruns[0]);
  }

  console.log('Pest treatments & harvest');
  const grow = ((await call('GET', '/batches?status=in_progress&pageSize=200')).body.rows || []).filter(function (b) { return b.status === 'in_progress' && String(b.start_date).slice(0, 10) < day(-1); });
  const hb = grow[0];
  check('a growing batch to treat', !!hb, grow.length);
  check('treatment method validated', (await call('POST', '/pest-treatments', { greenhouse_id: gh[0].id, method: 'magic' })).status === 400);
  check('treatment in the future rejected', (await call('POST', '/pest-treatments', { greenhouse_id: gh[0].id, method: 'mechanical', applied_at: '2099-01-01 08:00:00' })).status === 400);
  const tr = hb ? await call('POST', '/pest-treatments', { greenhouse_id: hb.greenhouse_id, batch_id: hb.id, pest_code: 'APHID', method: 'chemical', product_name: 'Smoke test spray', rei_hours: 12, phi_days: 3, notes: 'smoke test' }) : { status: 0, body: {} };
  check('record a treatment with REI and PHI', tr.status === 201 && /^PT-/.test(tr.body.treatment_no) && tr.body.phi_until, tr.body);
  const board = await call('GET', '/pest-treatments/board');
  check('REI / PHI board shows the restriction', board.status === 200 && JSON.stringify(board.body).indexOf(tr.body.treatment_no) >= 0, board.body && Object.keys(board.body));
  if (hb) {
    const blocked = await call('POST', '/harvest/records', { batch_id: hb.id, quantity_kg: 5, grade: 'A' });
    check('harvest inside the PHI refused', blocked.status === 409, blocked.body);
    check('PHI override needs a reason', (await call('POST', '/harvest/records', { batch_id: hb.id, quantity_kg: 5, phi_override_reason: 'x' })).status === 409);
    const hv = await call('POST', '/harvest/records', { batch_id: hb.id, quantity_kg: 5, grade: 'A', phi_override_reason: 'smoke test: audited override' });
    check('harvest with an audited PHI override', hv.status === 201 && /^HV-/.test(hv.body.harvest_no) && hv.body.phi && hv.body.phi.overridden, hv.body);
    if (hv.body.id) check('delete partial harvest', (await call('DELETE', '/harvest/records/' + hv.body.id)).status === 200);
  }
  if (tr.body.id) check('cancel treatment with a reason', (await call('POST', '/pest-treatments/' + tr.body.id + '/cancel', { reason: 'smoke test cleanup' })).status === 200);
  const effi = await call('GET', '/pest-treatments/efficacy');
  check('treatment efficacy from scouting', effi.status === 200, effi.body && Object.keys(effi.body));
  const hfc = await call('GET', '/harvest/forecast');
  check('harvest forecast from the ONNX model', hfc.status === 200 && hfc.body.card && hfc.body.accuracy && hfc.body.accuracy.n > 0, hfc.body && Object.keys(hfc.body));
  check('harvest board', (await call('GET', '/harvest/board')).status === 200);

  console.log('Site map & Automation Studio');
  const sm = await call('GET', '/site-map');
  check('site map draws every greenhouse', sm.status === 200 && sm.body.greenhouses.length === gh.length, sm.body && sm.body.greenhouses && sm.body.greenhouses.length);
  const g0 = sm.body.greenhouses[0];
  check('save greenhouse position', (await call('PUT', '/site-map/greenhouses/' + g0.id, { site_x_m: g0.site_x_m, site_y_m: g0.site_y_m, site_rotation_deg: g0.site_rotation_deg || 0 })).status === 200);
  check('duplicate greenhouse in a layout rejected', (await call('PUT', '/site-map/layout', { items: [{ id: g0.id, site_x_m: 0, site_y_m: 0 }, { id: g0.id, site_x_m: 5, site_y_m: 5 }] })).status === 400);
  const flow = await call('GET', '/studio/flows/' + gh[0].id);
  check('rule flow built from the automation rules', flow.status === 200 && flow.body.nodes.some(function (n) { return n.type === 'condition'; }) && flow.body.edges.length > 0, flow.body && flow.body.nodes && flow.body.nodes.length);
  const val = await call('POST', '/studio/flows/' + gh[0].id + '/validate', { nodes: flow.body.nodes, edges: flow.body.edges });
  check('saved flow validates without errors', val.status === 200 && !val.body.issues.some(function (x) { return x.level === 'error'; }), val.body.issues);
  const dry = await call('POST', '/studio/flows/' + gh[0].id + '/dry-run', { overrides: { temperature: 45 } });
  check('dry run with a what-if value sends nothing', dry.status === 200 && dry.body.sent === false && dry.body.rules.some(function (x) { return x.metric === 'temperature' && x.what_if; }), dry.body && { sent: dry.body.sent, groups: dry.body.groups && dry.body.groups.length });
  check('dry run: 45 °C activates a cooling actuator', dry.body.groups && dry.body.groups.some(function (g) { return g.decision === 'activate' && ['fan', 'roof_vent', 'side_window', 'cooling_pad', 'shade_curtain'].indexOf(g.subtype) >= 0; }), dry.body.groups && dry.body.groups.map(function (g) { return g.subtype + ':' + g.decision; }));
  check('dry run rejects an unknown metric', (await call('POST', '/studio/flows/' + gh[0].id + '/dry-run', { overrides: { dragons: 1 } })).status === 400);
  const save0 = await call('PUT', '/studio/flows/' + gh[0].id, { nodes: flow.body.nodes, edges: flow.body.edges });
  check('saving an unchanged flow changes no rule', save0.status === 200 && save0.body.created === 0 && save0.body.updated === 0 && save0.body.deleted === 0, save0.body && { c: save0.body.created, u: save0.body.updated, d: save0.body.deleted });
  }

  { // SRS v1.0 step 1: roles, farm level, training and safety, general ledger, recalls, encrypted backups, PDF reports
    console.log('SRS step 1: roles, farms, training & safety, ledger, recalls, backups, PDF');
    const ok = function (r) { return r.status >= 200 && r.status < 300; };
    const roles = (await call('GET', '/roles')).body.rows;
    const rcode = function (c) { return roles.filter(function (x) { return x.code === c; })[0]; };
    check('SRS roles present (16, incl. auditor, quality inspector, farm manager)', roles.length >= 16 && rcode('auditor') && rcode('quality_inspector') && rcode('farm_manager') && rcode('org_admin'), roles.map(function (x) { return x.code; }));
    check('auditor role is read-only', rcode('auditor').permissions.every(function (p) { return /:read$/.test(p); }), rcode('auditor').permissions);
    const auName = 'smoke_aud_' + (Date.now() % 1000000);
    const au = await call('POST', '/users', { username: auName, display_name: 'Smoke Auditor', role_id: rcode('auditor').id, password: 'Audit0r2026x', language: 'en' });
    check('create auditor user', ok(au), au.body);
    const auTok = (await call('POST', '/auth/login', { username: auName, password: 'Audit0r2026x' })).body.token;
    check('auditor reads the audit log', (await call('GET', '/audit-logs?pageSize=5', null, auTok)).status === 200);
    check('auditor reads the trial balance', (await call('GET', '/gl/trial-balance', null, auTok)).status === 200);
    check('auditor cannot record an expense', (await call('POST', '/expenses', { exp_date: day(0), category: 'office', description: 'x', amount: 1 }, auTok)).status === 403);
    check('auditor cannot change settings', (await call('PUT', '/settings', { 'backup.auto': 'false' }, auTok)).status === 403);
    check('auditor cannot open a recall', (await call('POST', '/recalls', { title: 'x', reason: 'y', batch_ids: [1] }, auTok)).status === 403);

    const farms0 = (await call('GET', '/farms')).body.rows;
    check('existing sites belong to a farm', farms0.length >= 1 && (await call('GET', '/sites')).body.rows.every(function (x) { return !!x.farm_id; }), farms0);
    const fm = await call('POST', '/farms', { org_id: farms0[0].org_id, code: 'F-T' + (Date.now() % 100000), name: 'Smoke farm', country: 'China', status: 'active' });
    check('create farm', ok(fm), fm.body);
    check('site needs a farm or organisation', (await call('POST', '/sites', { code: 'S-X' + (Date.now() % 100000), name: 'x', country: 'China', timezone: 'UTC', currency: 'CNY' })).status === 400);
    const st = await call('POST', '/sites', { farm_id: fm.body.id, code: 'S-T' + (Date.now() % 100000), name: 'Smoke site', country: 'China', timezone: 'Asia/Shanghai', currency: 'CNY', unit_system: 'metric' });
    const stRow = st.body && (await call('GET', '/sites/' + st.body.id)).body;
    check('site takes its organisation from the farm', ok(st) && stRow.org_id === farms0[0].org_id && stRow.farm_id === fm.body.id, stRow);
    check('farm counts its sites', (await call('GET', '/farms/' + fm.body.id)).body.sites === 1);

    const emp0 = (await call('GET', '/employees?pageSize=5')).body.rows[0];
    check('training: expiry before completion rejected', (await call('POST', '/training-records', { employee_id: emp0.id, course: 'Pesticide safety', category: 'pesticide', completed_on: day(0), expires_on: day(-5) })).status === 400);
    const tr = await call('POST', '/training-records', { employee_id: emp0.id, course: 'Pesticide safety', category: 'pesticide', completed_on: day(-300), expires_on: day(30), certificate_no: 'PS-001', result: 'passed' });
    const trRow = tr.body && (await call('GET', '/training-records/' + tr.body.id)).body;
    check('training record with days to expiry', ok(tr) && Number(trRow.days_to_expiry) === 30, trRow);
    const si = await call('POST', '/safety-incidents', { occurred_at: day(-1) + ' 10:30', incident_type: 'near_miss', severity: 'minor', description: 'Wet floor by the fertigation room', employee_id: emp0.id });
    const siRow = si.body && (await call('GET', '/safety-incidents/' + si.body.id)).body;
    check('safety incident numbered SI-…', ok(si) && /^SI-\d{4}-\d{4}$/.test(siRow.incident_no) && siRow.status === 'open', siRow);
    check('closing an incident needs a corrective action', (await call('PUT', '/safety-incidents/' + si.body.id, { status: 'closed' })).status === 400);
    await call('PUT', '/safety-incidents/' + si.body.id, { status: 'closed', corrective_action: 'Drain cover fitted, anti-slip mat' });
    check('incident closed with a timestamp', !!(await call('GET', '/safety-incidents/' + si.body.id)).body.closed_at);

    // general ledger
    const un = (await call('GET', '/gl/unposted')).body;
    check('unposted finance documents found', un.total > 0 && un.by_source.invoice > 0, un);
    const po1 = await call('POST', '/gl/post-operations', {});
    check('post operations creates journals', po1.status === 200 && po1.body.posted === un.total, po1.body);
    const po2 = await call('POST', '/gl/post-operations', {});
    check('posting again creates nothing (once per document)', po2.status === 200 && po2.body.posted === 0, po2.body);
    const tb = (await call('GET', '/gl/trial-balance')).body;
    check('trial balance agrees', tb.balanced && tb.total_debit > 0, { d: tb.total_debit, c: tb.total_credit });
    const gs = (await call('GET', '/gl/summary')).body;
    check('balance sheet balances (assets = liabilities + equity + earnings)', Math.abs(gs.balance.check) < 0.01, gs.balance);
    const accts = (await call('GET', '/gl-accounts?pageSize=100')).body.rows;
    const acc = function (c) { return accts.filter(function (a) { return a.code === c; })[0].id; };
    check('journal must balance', (await call('POST', '/gl/journals', { entry_date: day(0), memo: 'x', lines: [{ account_id: acc('1000'), debit: 100 }, { account_id: acc('3000'), credit: 90 }] })).status === 400);
    check('journal needs two lines', (await call('POST', '/gl/journals', { entry_date: day(0), memo: 'x', lines: [{ account_id: acc('1000'), debit: 100 }] })).status === 400);
    check('line with both debit and credit rejected', (await call('POST', '/gl/journals', { entry_date: day(0), memo: 'x', lines: [{ account_id: acc('1000'), debit: 5, credit: 5 }, { account_id: acc('3000'), credit: 0 }] })).status === 400);
    const mj = await call('POST', '/gl/journals', { entry_date: day(0), memo: 'Owner capital', lines: [{ account_id: acc('1000'), debit: 5000 }, { account_id: acc('3000'), credit: 5000 }] });
    check('manual journal posted (JE-…)', ok(mj) && /^JE-/.test((await call('GET', '/gl/journals/' + mj.body.id)).body.journal_no), mj.body);
    const led = (await call('GET', '/gl/accounts/' + acc('3000') + '/ledger')).body;
    check('account ledger shows the journal with a running balance', led.rows.some(function (x) { return x.journal_id === mj.body.id; }) && led.closing >= 5000, led.closing);
    check('void needs a reason', (await call('POST', '/gl/journals/' + mj.body.id + '/void', {})).status === 400);
    check('void manual journal', (await call('POST', '/gl/journals/' + mj.body.id + '/void', { reason: 'smoke test' })).status === 200);
    check('voided journal leaves the ledger', !(await call('GET', '/gl/accounts/' + acc('3000') + '/ledger')).body.rows.some(function (x) { return x.journal_id === mj.body.id; }));
    const autoJ = (await call('GET', '/gl/journals?source_type=invoice&pageSize=1')).body.rows[0];
    check('automatic journal cannot be voided', (await call('POST', '/gl/journals/' + autoJ.id + '/void', { reason: 'x' })).status === 409);
    check('system account keeps its code', (await call('PUT', '/gl-accounts/' + acc('1100'), { code: '1199' })).status === 400);
    check('trial balance still agrees', (await call('GET', '/gl/trial-balance')).body.balanced);

    // recall over the batch sold on the smoke-test sales order
    const rb = avail[0].id; // the batch sold on the smoke-test sales order
    
    check('recall needs batches', (await call('POST', '/recalls', { title: 'x', reason: 'y', recall_class: 'II', batch_ids: [] })).status === 400);
    const rc = await call('POST', '/recalls', { title: 'Smoke recall', reason: 'Residue above MRL in a sample', recall_class: 'II', is_drill: true, batch_ids: [rb] });
    check('recall draft traces the customer order', ok(rc) && /^RC-/.test(rc.body.recall_no) && rc.body.contacts >= 1, rc.body);
    let rd = (await call('GET', '/recalls/' + rc.body.id)).body;
    const ct = rd.contacts.filter(function (x) { return x.sales_order_id === so.body.id; })[0];
    check('trace reaches the smoke-test customer', !!ct && ct.customer_id === cust.body.id, rd.contacts);
    check('no customer contact before the recall is opened', (await call('PUT', '/recalls/' + rc.body.id + '/contacts/' + ct.id, { status: 'notified' })).status === 409);
    check('open recall', (await call('POST', '/recalls/' + rc.body.id + '/open')).status === 200);
    check('cannot close while customers are not notified', (await call('POST', '/recalls/' + rc.body.id + '/close', { root_cause: 'a', corrective_action: 'b' })).status === 409);
    check('recovered qty cannot exceed the order line', (await call('PUT', '/recalls/' + rc.body.id + '/contacts/' + ct.id, { qty_recovered: Number(ct.qty_shipped) + 1 })).status === 400);
    rd = (await call('GET', '/recalls/' + rc.body.id)).body;
    for (const c of rd.contacts) await call('PUT', '/recalls/' + rc.body.id + '/contacts/' + c.id, { status: 'recovered', qty_recovered: Number(c.qty_shipped) });
    check('closing needs a root cause', (await call('POST', '/recalls/' + rc.body.id + '/close', { corrective_action: 'b' })).status === 400);
    check('close recall', (await call('POST', '/recalls/' + rc.body.id + '/close', { root_cause: 'Spray drift from Z2', corrective_action: 'Buffer row, PHI check at dispatch' })).status === 200);
    rd = (await call('GET', '/recalls/' + rc.body.id)).body;
    check('recall effectiveness 100 %', rd.status === 'closed' && rd.stats.effectiveness_pct === 100, rd.stats);
    check('closed recall cannot be deleted', (await call('DELETE', '/recalls/' + rc.body.id)).status === 409);

    // encrypted backups and PDF reports
    const bl = (await call('GET', '/backups')).body;
    check('backup encryption on with a key id', bl.encryption && bl.encryption.enabled && /^[0-9a-f]{16}$/.test(bl.encryption.key_id), bl.encryption);
    const bk = await call('POST', '/backups');
    check('backup written encrypted (.sql.enc)', ok(bk) && bk.body.encrypted && /\.sql\.enc$/.test(bk.body.file_name), bk.body);
    const key = (await call('GET', '/backups/key')).body;
    check('backup key exportable (64 hex)', /^[0-9a-f]{64}$/.test(key.key_hex) && key.key_id === bl.encryption.key_id);
    const pdf = await call('POST', '/reports', { report_type: 'quality', period_start: day(-30), period_end: day(0), format: 'pdf', language: 'zh' });
    check('PDF report generated', ok(pdf) && /\.pdf$/.test(pdf.body.file_name), pdf.body);
    const pv = await call('GET', '/reports/' + pdf.body.id + '/preview');
    check('PDF report preview', pv.status === 200 && pv.body.report.format === 'PDF' && Object.keys(pv.body.sheets).length > 1, pv.body && Object.keys(pv.body.sheets || {}));
  }

  { // SRS v1.0 step 2: HTTPS on the local network, offline synchronisation protocol
    console.log('SRS step 2: HTTPS and offline sync');
    const ok = function (r) { return r.status >= 200 && r.status < 300; };
    const ti = await call('GET', '/tls/info');
    check('HTTPS listening with a local CA', ti.status === 200 && ti.body.listening && /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/.test(ti.body.ca.fingerprint_sha256), ti.body);
    const caRes = await new Promise(function (resolve) { http.get(Object.assign({}, BASE, { path: '/api/tls/ca.crt' }), function (res) { let s = ''; res.on('data', function (c) { s += c; }); res.on('end', function () { resolve({ status: res.statusCode, body: s }); }); }).on('error', function () { resolve({ status: 0, body: '' }); }); });
    check('CA certificate downloadable without signing in', caRes.status === 200 && caRes.body.indexOf('BEGIN CERTIFICATE') >= 0);
    const tlsOk = await new Promise(function (resolve) {
      require('https').get({ host: '127.0.0.1', port: ti.body.https_port, path: '/api/health', ca: caRes.body }, function (res) { let s = ''; res.on('data', function (c) { s += c; }); res.on('end', function () { resolve({ status: res.statusCode, body: s, proto: res.socket.getProtocol && res.socket.getProtocol() }); }); })
        .on('error', function (e) { resolve({ status: 0, error: e.message }); });
    });
    check('HTTPS request verified against the CA (127.0.0.1 in the certificate)', tlsOk.status === 200 && /TLSv1\.[23]/.test(tlsOk.proto || ''), tlsOk);
    const tlsBad = await new Promise(function (resolve) { require('https').get({ host: '127.0.0.1', port: ti.body.https_port, path: '/api/health' }, function (res) { res.resume(); resolve('accepted'); }).on('error', function (e) { resolve(e.code || e.message); }); });
    check('HTTPS refused by a client that does not trust the CA', tlsBad !== 'accepted', tlsBad);

    const H = {}; // device header for call()
    const scall = function (method, path, body, tok, uid) {
      return new Promise(function (resolve, reject) {
        const data = body ? Buffer.from(JSON.stringify(body)) : null;
        const req = http.request(Object.assign({}, BASE, { method: method, path: '/api' + path, headers: Object.assign({ 'Content-Type': 'application/json', 'X-Device-Id': uid || H.uid }, data ? { 'Content-Length': data.length } : {}, { Authorization: 'Bearer ' + (tok || token) }) }), function (res) {
          const chunks = []; res.on('data', function (c) { chunks.push(c); }); res.on('end', function () { let j = null; try { j = JSON.parse(Buffer.concat(chunks).toString()); } catch (e) { j = null; } resolve({ status: res.statusCode, body: j }); });
        });
        req.on('error', reject); if (data) req.write(data); req.end();
      });
    };
    H.uid = 'smoke-dev-' + Date.now();
    check('pull needs X-Device-Id', (await call('GET', '/sync/pull?since=0')).status === 400);
    check('unregistered device refused', (await scall('GET', '/sync/pull?since=0')).status === 404);
    const reg = await scall('POST', '/sync/devices', { device_uid: H.uid, name: 'Smoke edge PC', platform: 'edge', app_version: '0.1' });
    check('register device', ok(reg) && reg.body.protocol === 1 && reg.body.tables.indexOf('operation_tasks') >= 0, reg.body);
    const snap = await scall('GET', '/sync/snapshot?table=operation_tasks&limit=5');
    check('snapshot first page with a version', snap.status === 200 && snap.body.rows.length > 0 && snap.body.seq >= 0, snap.body && snap.body.rows && snap.body.rows.length);
    const emp = await scall('GET', '/sync/snapshot?table=employees&limit=50');
    check('pay rates never leave the server', emp.status === 200 && emp.body.rows.length > 0 && emp.body.rows.every(function (e) { return e.hourly_rate === undefined && e.phone === undefined; }));
    check('unknown table refused', (await scall('GET', '/sync/snapshot?table=users')).status === 400);
    const seq0 = snap.body.seq;
    const task = snap.body.rows[0];
    await call('PUT', '/operation-tasks/' + task.id, { notes: 'changed on the server ' + seq0 });
    const p1 = await scall('GET', '/sync/pull?since=' + seq0);
    const tch = p1.body && p1.body.changes.filter(function (c) { return c.table === 'operation_tasks' && c.id === task.id; })[0];
    check('pull returns the server change', p1.status === 200 && tch && tch.op === 'upsert' && tch.row.notes === 'changed on the server ' + seq0, p1.body && p1.body.changes.length);
    const stale = await scall('POST', '/sync/push', { ops: [{ client_uid: H.uid + '-1', method: 'PUT', path: '/operation-tasks/' + task.id, base_seq: seq0, body: { notes: 'edited offline' } }] });
    check('stale offline update becomes a conflict', ok(stale) && stale.body.results[0].outcome === 'conflict' && stale.body.results[0].conflict_id > 0, stale.body);
    check('server value kept while the conflict is open', (await call('GET', '/operation-tasks/' + task.id)).body.notes === 'changed on the server ' + seq0);
    const fresh = await scall('POST', '/sync/push', { ops: [{ client_uid: H.uid + '-2', method: 'PUT', path: '/operation-tasks/' + task.id, base_seq: tch.seq, body: { notes: 'edited on the tablet' } }] });
    check('update based on the latest version is applied', fresh.body.results[0].outcome === 'applied' && (await call('GET', '/operation-tasks/' + task.id)).body.notes === 'edited on the tablet', fresh.body);
    const again = await scall('POST', '/sync/push', { ops: [{ client_uid: H.uid + '-2', method: 'PUT', path: '/operation-tasks/' + task.id, base_seq: tch.seq, body: { notes: 'edited on the tablet' } }] });
    check('retried push answered from the inbox, not applied twice', again.body.results[0].replayed === true && again.body.results[0].outcome === 'applied');
    const own = await scall('POST', '/sync/push', { ops: [{ client_uid: H.uid + '-3', method: 'PUT', path: '/operation-tasks/' + task.id, base_seq: tch.seq, body: { notes: 'second edit on the tablet' } }] });
    check("the device's own earlier change is no conflict", own.body.results[0].outcome === 'applied', own.body);
    const ev0 = (await call('GET', '/batches/' + avail[0].id + '/trace')).body;
    const evOp = { client_uid: H.uid + '-4', method: 'POST', path: '/batches/' + avail[0].id + '/events', body: { stage: 'quality', description: 'Checked on the tablet' } };
    const e1 = await scall('POST', '/sync/push', { ops: [evOp, evOp] });
    check('offline insert applied once (same client_uid twice)', e1.body.results[0].outcome === 'applied' && e1.body.results[1].replayed === true, e1.body);
    const ev1 = (await call('GET', '/batches/' + avail[0].id + '/trace')).body;
    const cnt = function (t) { return JSON.stringify(t).split('Checked on the tablet').length - 1; };
    check('exactly one batch event created', cnt(ev1) - cnt(ev0) === 1, cnt(ev1) - cnt(ev0));
    const bad1 = await scall('POST', '/sync/push', { ops: [{ client_uid: H.uid + '-5', method: 'POST', path: '/devices/1/command', body: { command: 'on' } }] });
    check('equipment commands cannot be pushed', bad1.body.results[0].outcome === 'rejected' && bad1.body.results[0].body.error === 'route_not_allowed', bad1.body);
    const bad2 = await scall('POST', '/sync/push', { ops: [{ client_uid: H.uid + '-6', method: 'PUT', path: '/operation-tasks/' + task.id, body: { notes: 'x' } }] });
    check('update without base_seq rejected', bad2.body.results[0].outcome === 'rejected', bad2.body);
    const vtok = (await call('POST', '/auth/login', { username: 'viewer', password: PW })).body.token;
    const vuid = H.uid + '-v';
    await scall('POST', '/sync/devices', { device_uid: vuid, name: 'Viewer phone' }, vtok, vuid);
    const vp = await scall('POST', '/sync/push', { ops: [{ client_uid: 'v1', method: 'PUT', path: '/operation-tasks/' + task.id, base_seq: 999999999, body: { notes: 'viewer edit' } }] }, vtok, vuid);
    check("pushes keep the user's permissions (viewer refused)", vp.body.results[0].outcome === 'rejected' && vp.body.results[0].http_status === 403, vp.body);
    const nt = await call('POST', '/operation-tasks', { task_type: 'inspection', title: 'Sync delete probe', greenhouse_id: gh[0].id, plan_start: day(1) + ' 08:00', plan_end: day(1) + ' 10:00' });
    const s1 = (await scall('GET', '/sync/pull?since=' + seq0)).body.next;
    await call('DELETE', '/operation-tasks/' + nt.body.id);
    const p2 = await scall('GET', '/sync/pull?since=' + s1);
    check('deletes reach the device', p2.body.changes.some(function (c) { return c.table === 'operation_tasks' && c.id === nt.body.id && c.op === 'delete'; }), p2.body.changes);
    check('cursor ahead of the server asks for a new snapshot (410)', (await scall('GET', '/sync/pull?since=999999999')).status === 410);
    const cfl = (await call('GET', '/sync/conflicts?status=open')).body.rows.filter(function (c) { return c.id === stale.body.results[0].conflict_id; })[0];
    check('conflict listed with both versions', cfl && cfl.payload.notes === 'edited offline' && cfl.server_row && typeof cfl.server_row.notes === 'string', cfl);
    check('resolve: keep server version', (await call('POST', '/sync/conflicts/' + cfl.id + '/resolve', { action: 'discard', note: 'smoke' })).status === 200);
    check('a resolved conflict cannot be resolved again', (await call('POST', '/sync/conflicts/' + cfl.id + '/resolve', { action: 'apply' })).status === 409);
    await call('PUT', '/operation-tasks/' + task.id, { notes: 'server again' });
    const c2 = await scall('POST', '/sync/push', { ops: [{ client_uid: H.uid + '-7', method: 'PUT', path: '/operation-tasks/' + task.id, base_seq: tch.seq, body: { notes: 'tablet wins' } }] });
    check('second conflict', c2.body.results[0].outcome === 'conflict', c2.body);
    check('resolve: apply device change', (await call('POST', '/sync/conflicts/' + c2.body.results[0].conflict_id + '/resolve', { action: 'apply' })).status === 200 && (await call('GET', '/operation-tasks/' + task.id)).body.notes === 'tablet wins');
    const st = (await call('GET', '/sync/status')).body;
    const dv = st.devices.filter(function (d) { return d.device_uid === H.uid; })[0];
    check('sync status lists the device and its log', dv && dv.last_seq > 0 && st.logs.some(function (l) { return l.site_code === H.uid.slice(0, 40) && l.direction === 'push'; }), dv);
    check('revoke device', (await call('POST', '/sync/devices/' + dv.id + '/status', { status: 'revoked' })).status === 200);
    check('revoked device can no longer pull', (await scall('GET', '/sync/pull?since=0')).status === 403);
    check('revoked device cannot re-register', (await scall('POST', '/sync/devices', { device_uid: H.uid, name: 'again' })).status === 403);
  }

  { // SRS v1.0 step 4: image diagnosis (signed model packages, local validation, confidence and verification)
    console.log('SRS step 4: image diagnosis');
    const ok = function (r) { return r.status >= 200 && r.status < 300; };
    const os = require('os'); const fs = require('fs'); const path = require('path');
    const MP = require('../tools/model-package');
    const PNG = require('pngjs').PNG;
    const solid = function (rgb) { const p = new PNG({ width: 48, height: 48 }); for (let i = 0; i < 48 * 48; i++) { const n = (i * 7919) % 17 - 8; p.data[4 * i] = Math.max(0, Math.min(255, rgb[0] + n)); p.data[4 * i + 1] = Math.max(0, Math.min(255, rgb[1] + n)); p.data[4 * i + 2] = Math.max(0, Math.min(255, rgb[2] + n)); p.data[4 * i + 3] = 255; } return 'data:image/png;base64,' + PNG.sync.write(p).toString('base64'); };
    const ov0 = (await call('GET', '/diagnosis/overview')).body;
    check('no diagnosis model ships with the system', ov0.active === null && ov0.models.length === 0, ov0.models);
    check('confirmable labels: healthy, deficiencies and the pest catalogue', ['HEALTHY', 'DEF-N', 'POWDERY'].every(function (c) { return ov0.labels.some(function (l) { return l.code === c; }); }));
    const colours = [[50, 150, 50, 'HEALTHY'], [240, 240, 240, 'POWDERY'], [230, 215, 30, 'DEF-N'], [40, 130, 45, 'HEALTHY'], [225, 230, 228, 'POWDERY'], [215, 205, 50, 'DEF-N']];
    const ids = [];
    for (const c of colours) { const r = await call('POST', '/vision/images', { data: solid(c), greenhouse_id: gh[0].id, analyse: false, notes: 'diagnosis smoke ' + c[3] }); ids.push(r.body.id); }
    check('photos stored for diagnosis', ids.every(function (i) { return i > 0; }), ids);
    check('diagnosis refused while no model is active', (await call('POST', '/diagnosis/images/' + ids[0] + '/diagnose')).status === 409);
    check('unknown diagnosis code refused', (await call('PUT', '/diagnosis/images/' + ids[0] + '/confirm', { code: 'NOPE' })).status === 400);
    for (let i = 0; i < ids.length; i++) await call('PUT', '/diagnosis/images/' + ids[i] + '/confirm', { code: colours[i][3], notes: 'seen on the plant' });
    const ds = (await call('GET', '/diagnosis/overview')).body.dataset;
    check('confirmed photos counted per label', ds.confirmed >= 6 && ds.rows.some(function (r) { return r.code === 'DEF-N' && Number(r.n) >= 2; }), ds);

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ghn-dx-'));
    const keys = MP.keygen('smoke-publisher', tmp);
    const t = MP.testModel();
    const pkg = MP.pack(t.onnx, t.card, fs.readFileSync(keys.private, 'utf8'));
    const f1 = path.join(tmp, 'test.ghnmodel'); fs.writeFileSync(f1, JSON.stringify(pkg));
    const unsigned = Object.assign({}, pkg); delete unsigned.signature;
    const f0 = path.join(tmp, 'unsigned.ghnmodel'); fs.writeFileSync(f0, JSON.stringify(unsigned));
    check('unsigned package refused', (await call('POST', '/diagnosis/models/import', { path: f0 })).status === 409);
    check('package from an unknown publisher refused', (await call('POST', '/diagnosis/models/import', { path: f1 })).status === 409);
    const vtok2 = (await call('POST', '/auth/login', { username: 'viewer', password: PW })).body.token;
    check('viewer cannot trust a publisher', (await call('POST', '/diagnosis/publishers', { name: 'x', public_key_pem: keys.public_pem }, vtok2)).status === 403);
    const rsa = require('crypto').generateKeyPairSync('rsa', { modulusLength: 1024, publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });
    check('only Ed25519 publisher keys accepted', (await call('POST', '/diagnosis/publishers', { name: 'rsa', public_key_pem: rsa.publicKey })).status === 400);
    const pub = await call('POST', '/diagnosis/publishers', { name: 'Smoke publisher', public_key_pem: keys.public_pem });
    check('publisher key trusted', ok(pub) && pub.body.key_id === keys.key_id, pub.body);
    const tampered = JSON.parse(JSON.stringify(pkg)); tampered.card.labels[0].code = 'POWDERY'; tampered.card.labels[1].code = 'HEALTHY';
    const f2 = path.join(tmp, 'tampered.ghnmodel'); fs.writeFileSync(f2, JSON.stringify(tampered));
    check('package changed after signing refused', (await call('POST', '/diagnosis/models/import', { path: f2 })).status === 409);
    check('viewer cannot import models', (await call('POST', '/diagnosis/models/import', { path: f1 }, vtok2)).status === 403);
    const im = await call('POST', '/diagnosis/models/import', { path: f1 });
    check('signed package imported as a candidate', ok(im) && im.body.signature === 'verified' && im.body.test_only === true && im.body.labels === 3, im.body);
    check('same model cannot be imported twice', (await call('POST', '/diagnosis/models/import', { path: f1 })).status === 409);
    const mid = im.body.id;
    check('activation without local validation refused', (await call('POST', '/diagnosis/models/' + mid + '/activate', {})).status === 409);
    check('override needs a real reason', (await call('POST', '/diagnosis/models/' + mid + '/activate', { override: true, reason: 'test' })).status === 409);
    await call('PUT', '/settings', { 'ai.diagnosis_min_validation': '6' });
    const val = await call('POST', '/diagnosis/models/' + mid + '/validate');
    check('local validation on confirmed photos', val.status === 200 && val.body.n >= 6 && val.body.accuracy === 1 && val.body.passed === true, val.body && { n: val.body.n, acc: val.body.accuracy, conf: val.body.confusion });
    check('activate validated model', ok(await call('POST', '/diagnosis/models/' + mid + '/activate', {})) && (await call('GET', '/diagnosis/overview')).body.active.id === mid);
    const d1 = await call('POST', '/diagnosis/images/' + ids[0] + '/diagnose');
    check('diagnosis: green photo -> healthy, with alternatives and guidance', d1.status === 200 && d1.body.top[0].code === 'HEALTHY' && d1.body.top.length === 3 && /Do not treat/.test(d1.body.verify_en) && d1.body.test_only === true, d1.body);
    const dh = (await call('GET', '/vision/images/' + ids[0] + '/inferences')).body.rows || [];
    check('diagnosis kept in the photo result history', dh.some(function (x) { return x.task === 'diagnosis' && x.top_class === 'HEALTHY' && x.confidence > 0; }), dh);
    const d3 = await call('POST', '/diagnosis/images/' + ids[2] + '/diagnose');
    check('diagnosis: yellow photo -> nitrogen deficiency', d3.status === 200 && d3.body.top[0].code === 'DEF-N', d3.body && d3.body.top);
    const listed = (await call('GET', '/diagnosis/images?state=confirmed')).body.rows.filter(function (x) { return x.id === ids[0]; })[0];
    check('diagnosis stored on the photo next to the confirmed label', listed && listed.diagnosis && listed.confirmed_code === 'HEALTHY');
    const thumb = await new Promise(function (resolve) { http.get(Object.assign({}, BASE, { path: '/api/diagnosis/images/' + ids[0] + '/thumb?token=' + encodeURIComponent(token) }), function (res) { res.resume(); resolve(res.statusCode + ' ' + res.headers['content-type']); }); });
    check('photo thumbnail served', thumb === '200 image/png', thumb);
    const ex = await call('POST', '/diagnosis/export');
    check('training set exported (folders per label + labels.csv)', ok(ex) && ex.body.images >= 6 && fs.existsSync(path.join(ex.body.dir, 'labels.csv')) && fs.existsSync(path.join(ex.body.dir, 'DEF-N')), ex.body);
    check('retire model', (await call('POST', '/diagnosis/models/' + mid + '/retire')).status === 200 && (await call('GET', '/diagnosis/overview')).body.active === null);
    await call('PUT', '/settings', { 'ai.diagnosis_min_validation': '30' });
    try { fs.rmdirSync(tmp, { recursive: true }); } catch (e) { /* temporary test keys and packages */ }
  }

  { // SRS v1.0 3.8: maturity, grading and counting use the same signed, site-validated image models
    console.log('SRS 3.8: maturity and counting models');
    const ok = function (r) { return r.status >= 200 && r.status < 300; };
    const os = require('os'); const fs = require('fs'); const path = require('path');
    const MP = require('../tools/model-package');
    const PNG = require('pngjs').PNG;
    const solid = function (rgb) { const p = new PNG({ width: 48, height: 48 }); for (let i = 0; i < 48 * 48; i++) { const n = (i * 7919) % 17 - 8; p.data[4 * i] = Math.max(0, Math.min(255, rgb[0] + n)); p.data[4 * i + 1] = Math.max(0, Math.min(255, rgb[1] + n)); p.data[4 * i + 2] = Math.max(0, Math.min(255, rgb[2] + n)); p.data[4 * i + 3] = 255; } return 'data:image/png;base64,' + PNG.sync.write(p).toString('base64'); };
    const tl = (await call('GET', '/image-models/tasks')).body.rows;
    check('image tasks: diagnosis, maturity, grade and three counts', ['diagnosis', 'maturity', 'grade', 'fruit_count', 'flower_count', 'plant_count'].every(function (t) { return tl.some(function (x) { return x.task === t; }); }), tl);
    check('unknown image task refused', (await call('GET', '/image-models/nope/overview')).status === 400);
    const fruit = [[51, 153, 51, 'UNRIPE', 4], [230, 153, 25, 'TURNING', 18], [217, 38, 25, 'RIPE', 17], [60, 160, 45, 'UNRIPE', 5], [225, 150, 30, 'TURNING', 18], [210, 45, 30, 'RIPE', 16]];
    const ids = [];
    for (const c of fruit) { const r = await call('POST', '/vision/images', { data: solid(c), greenhouse_id: gh[0].id, analyse: false, notes: 'task smoke ' + c[3] }); ids.push(r.body.id); }
    check('maturity refused while no model is active', (await call('POST', '/image-models/maturity/images/' + ids[0] + '/run')).status === 409);
    check('unknown maturity stage refused', (await call('PUT', '/image-models/maturity/images/' + ids[0] + '/confirm', { value: 'MOULDY' })).status === 400);
    check('negative count refused', (await call('PUT', '/image-models/fruit_count/images/' + ids[0] + '/confirm', { value: -3 })).status === 400);
    check('fractional count refused', (await call('PUT', '/image-models/fruit_count/images/' + ids[0] + '/confirm', { value: 2.5 })).status === 400);
    for (let i = 0; i < ids.length; i++) {
      await call('PUT', '/image-models/maturity/images/' + ids[i] + '/confirm', { value: fruit[i][3] });
      await call('PUT', '/image-models/fruit_count/images/' + ids[i] + '/confirm', { value: fruit[i][4] });
    }
    const mo = (await call('GET', '/image-models/maturity/overview')).body;
    check('maturity stages confirmed per label', mo.type === 'class' && mo.labels.some(function (l) { return l.code === 'BREAKER'; }) && mo.dataset.rows.some(function (r) { return r.code === 'RIPE' && Number(r.n) >= 2; }), mo.dataset);
    const co = (await call('GET', '/image-models/fruit_count/overview')).body;
    check('confirmed fruit counts summarised', co.type === 'count' && co.dataset.confirmed >= 6 && co.dataset.max >= 18, co.dataset);
    check('confirmed counts do not touch the diagnosis label', (await call('GET', '/image-models/diagnosis/images?state=to_confirm')).body.rows.some(function (x) { return x.id === ids[0]; }));

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ghn-tk-'));
    const keys = MP.keygen('smoke-tasks', tmp);
    check('publisher key trusted', ok(await call('POST', '/diagnosis/publishers', { name: 'Smoke task publisher', public_key_pem: keys.public_pem })));
    const pk = function (task) { const t = MP.testTaskModel(task); const f = path.join(tmp, task + '.ghnmodel'); fs.writeFileSync(f, JSON.stringify(MP.pack(t.onnx, t.card, fs.readFileSync(keys.private, 'utf8')))); return f; };
    const im1 = await call('POST', '/diagnosis/models/import', { path: pk('maturity') });
    const im2 = await call('POST', '/diagnosis/models/import', { path: pk('fruit_count') });
    check('signed maturity and counting packages imported', ok(im1) && ok(im2) && im1.body.signature === 'verified' && im2.body.signature === 'verified', [im1.body, im2.body]);
    check('counting model listed under its own task', (await call('GET', '/image-models/fruit_count/overview')).body.models.some(function (m) { return m.id === im2.body.id; }) && !(await call('GET', '/image-models/maturity/overview')).body.models.some(function (m) { return m.id === im2.body.id; }));
    check('counting model refused activation without validation', (await call('POST', '/diagnosis/models/' + im2.body.id + '/activate', {})).status === 409);
    await call('PUT', '/settings', { 'ai.diagnosis_min_validation': '6' });
    const v1 = (await call('POST', '/diagnosis/models/' + im1.body.id + '/validate')).body;
    check('maturity validated on confirmed photos', v1.n >= 6 && v1.accuracy === 1 && v1.passed === true, v1);
    const v2 = (await call('POST', '/diagnosis/models/' + im2.body.id + '/validate')).body;
    check('count validated: mean error, percentage error and bias', v2.n >= 6 && v2.mae < 1.5 && v2.mape <= 0.2 && typeof v2.bias === 'number' && v2.passed === true, v2);
    await call('PUT', '/settings', { 'ai.count_max_mape': '0.01' });
    const v3 = (await call('POST', '/diagnosis/models/' + im2.body.id + '/validate')).body;
    check('count fails validation when the error limit is stricter', v3.passed === false, v3);
    await call('PUT', '/settings', { 'ai.count_max_mape': '0.2' });
    await call('POST', '/diagnosis/models/' + im2.body.id + '/validate');
    check('activate both models', ok(await call('POST', '/diagnosis/models/' + im1.body.id + '/activate', {})) && ok(await call('POST', '/diagnosis/models/' + im2.body.id + '/activate', {})));
    const r1 = (await call('POST', '/image-models/maturity/images/' + ids[2] + '/run')).body;
    check('red fruit -> ripe, ready to harvest', r1.top && r1.top[0].code === 'RIPE' && r1.harvest_ready === true && r1.test_only === true, r1);
    const r2 = (await call('POST', '/image-models/maturity/images/' + ids[0] + '/run')).body;
    check('green fruit -> unripe, not ready', r2.top && r2.top[0].code === 'UNRIPE' && r2.harvest_ready === false, r2 && r2.top);
    const r3 = (await call('POST', '/image-models/fruit_count/images/' + ids[1] + '/run')).body;
    check('fruit count with its validated error', typeof r3.count === 'number' && Math.abs(r3.count - 18) < 1.5 && r3.mae === v2.mae, r3);
    const row = (await call('GET', '/image-models/fruit_count/images?state=confirmed')).body.rows.filter(function (x) { return x.id === ids[1]; })[0];
    check('count stored on the photo next to the confirmed count', row && row.truth === 18 && row.result && row.result.count === r3.count, row);
    const ex = await call('POST', '/image-models/fruit_count/export');
    check('counting training set exported (counts.csv)', ok(ex) && ex.body.images >= 6 && fs.readdirSync(ex.body.dir).some(function (f) { return /\.csv$/.test(f); }), ex.body);
    check('viewer cannot confirm counts', (await call('PUT', '/image-models/fruit_count/images/' + ids[0] + '/confirm', { value: 3 }, (await call('POST', '/auth/login', { username: 'viewer', password: PW })).body.token)).status === 403);
    await call('POST', '/diagnosis/models/' + im1.body.id + '/retire'); await call('POST', '/diagnosis/models/' + im2.body.id + '/retire');
    await call('PUT', '/settings', { 'ai.diagnosis_min_validation': '30' });
    try { fs.rmdirSync(tmp, { recursive: true }); } catch (e) { /* temporary test keys and packages */ }
  }

  { // SRS 3.20 / 8.4: server-to-server replication (this server is both site and head office, over its own HTTPS port)
    console.log('Replication between servers');
    const ok = function (r) { return r.status >= 200 && r.status < 300; };
    const ti = (await call('GET', '/tls/info')).body;
    const raw = function (p, body, headers) {
      return new Promise(function (resolve) {
        const d = Buffer.from(JSON.stringify(body || {}));
        const rq = http.request(Object.assign({}, BASE, { method: 'POST', path: '/api' + p, headers: Object.assign({ 'Content-Type': 'application/json', 'Content-Length': d.length }, headers || {}) }), function (res) { let s = ''; res.on('data', function (c) { s += c; }); res.on('end', function () { let j = null; try { j = JSON.parse(s); } catch (e) { j = s; } resolve({ status: res.statusCode, body: j }); }); });
        rq.on('error', function (e) { resolve({ status: 0, body: e.message }); }); rq.write(d); rq.end();
      });
    };
    await call('DELETE', '/replication/upstream');
    for (const l of (await call('GET', '/replication/links')).body.rows) if (/^SMOKE-/.test(l.site_code)) await call('DELETE', '/replication/links/' + l.id);
    const l0 = (await call('GET', '/replication/links')).body;
    check('head office shows its CA fingerprint and the replicated tables', /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/.test(l0.ca_fingerprint || '') && l0.tables.indexOf('sales_orders') >= 0 && l0.tables.indexOf('users') < 0 && l0.tables.indexOf('sensor_readings') < 0, l0.ca_fingerprint);
    const vt = (await call('POST', '/auth/login', { username: 'viewer', password: PW })).body.token;
    check('viewer cannot add a site', (await call('POST', '/replication/links', { site_code: 'SMOKE-X', name: 'x' }, vt)).status === 403);
    const lk = await call('POST', '/replication/links', { site_code: 'SMOKE-1', name: 'Smoke site' });
    check('site added, token shown once', ok(lk) && typeof lk.body.token === 'string' && lk.body.token.length >= 30, lk.body);
    check('duplicate site code refused', (await call('POST', '/replication/links', { site_code: 'SMOKE-1', name: 'again' })).status === 400);
    check('site endpoints refuse a missing token', (await raw('/replication/hello', { protocol: 1 })).status === 401);
    check('site endpoints refuse a wrong token', (await raw('/replication/hello', { protocol: 1 }, { 'X-Site-Code': 'SMOKE-1', Authorization: 'Replica wrong-token-wrong-token-wrong' })).status === 401);
    const auth = { 'X-Site-Code': 'SMOKE-1', Authorization: 'Replica ' + lk.body.token };
    check('site hello with its token', (await raw('/replication/hello', { protocol: 1 }, auth)).body.site_code === 'SMOKE-1');
    check('table outside the list refused', (await raw('/replication/ingest', { protocol: 1, mode: 'full', start: true, generation: 1, table: 'users', rows: [{ id: 1 }], upto: 1 }, auth)).status === 400);
    const url = 'https://127.0.0.1:' + ti.https_port;
    check('plain http:// head office refused', (await call('PUT', '/replication/upstream', { url: 'http://127.0.0.1:' + ti.http_port, fingerprint: l0.ca_fingerprint, site_code: 'SMOKE-1', token: lk.body.token })).status === 400);
    const wf = await call('PUT', '/replication/upstream', { url: url, fingerprint: 'AB'.repeat(32), site_code: 'SMOKE-1', token: lk.body.token });
    check('wrong CA fingerprint refused before anything is sent', wf.status === 400 && wf.body.error === 'fingerprint_mismatch', wf.body);
    check('wrong token refused when connecting', (await call('PUT', '/replication/upstream', { url: url, fingerprint: l0.ca_fingerprint, site_code: 'SMOKE-1', token: 'x'.repeat(32) })).status === 400);
    const cn = await call('PUT', '/replication/upstream', { url: url, fingerprint: l0.ca_fingerprint, site_code: 'SMOKE-1', token: lk.body.token, interval_min: 60 });
    check('site connected (CA pinned, token checked)', ok(cn) && cn.body.configured && cn.body.link_name === 'Smoke site' && cn.body.cursor === null, cn.body);
    check('token never shown again by the site', JSON.stringify((await call('GET', '/replication/upstream')).body).indexOf(lk.body.token) < 0);
    const r1 = await call('POST', '/replication/upstream/run', {});
    const step = function (r, m) { return ((r.body && r.body.steps) || []).filter(function (x) { return x.mode === m; })[0] || {}; };
    check('first run sends a full copy', ok(r1) && step(r1, 'full').reason === 'first copy' && r1.body.rows > 100, r1.body);
    const sm = (await call('GET', '/replication/summary')).body;
    const mine = sm.rows.filter(function (r) { return r.local; })[0].figures, theirs = sm.rows.filter(function (r) { return r.site_code === 'SMOKE-1'; })[0].figures;
    check('head-office figures from the copy equal the site\'s own', ['greenhouses', 'harvest_kg_30d', 'sales_30d', 'receivables', 'open_ncrs'].every(function (k) { return mine[k] === theirs[k]; }), { mine: mine, theirs: theirs });
    const c = await call('POST', '/customers', { code: 'CUS-R' + Date.now() % 100000, name: 'Replication Customer', customer_type: 'wholesale', credit_limit: 0, payment_terms_days: 14 });
    const r2 = await call('POST', '/replication/upstream/run', {});
    const seen = async function () { const x = (await call('GET', '/replication/links/' + lk.body.id + '/rows?table=customers&after_id=' + (c.body.id - 1) + '&limit=1')).body.rows[0]; return x && x.id === c.body.id ? x : null; };
    check('new record sent as a change', ok(r2) && !step(r2, 'full').mode && step(r2, 'changes').rows >= 1 && (await seen()) && (await seen()).name === 'Replication Customer', r2.body.steps);
    await call('PUT', '/customers/' + c.body.id, { name: 'Replication Customer (renamed)' });
    await call('POST', '/replication/upstream/run', {});
    check('changed record updated at the head office', ((await seen()) || {}).name === 'Replication Customer (renamed)');
    const del = await call('DELETE', '/customers/' + c.body.id);
    await call('POST', '/replication/upstream/run', {});
    check('deleted record removed from the copy', ok(del) && !(await seen()));
    // two way: the head office changes the site's master records; the site applies field by field and wins a conflict
    const lid = lk.body.id;
    const c2 = (await call('POST', '/customers', { code: 'CUS-D' + Date.now() % 100000, name: 'Downstream Customer', customer_type: 'wholesale', credit_limit: 0, payment_terms_days: 14 })).body;
    await call('POST', '/replication/upstream/run', {});
    const site = async function () { return (await call('GET', '/customers/' + c2.id)).body; };
    const edit = function (body, tok) { return call('POST', '/replication/links/' + lid + '/edits', body, tok); };
    const edits = async function () { return (await call('GET', '/replication/edits?link_id=' + lid)).body.rows; };
    const e1 = await edit({ table: 'customers', op: 'update', row_id: c2.id, set: { name: 'Renamed at head office', payment_terms_days: 30 } });
    check('head office queues a change to a site record (only changed fields, with the values it saw)', ok(e1) && e1.body.status === 'pending' && e1.body.base.name === 'Downstream Customer' && Object.keys(e1.body.set).length === 2, e1.body);
    check('second change to the same record refused while the first waits', (await edit({ table: 'customers', op: 'update', row_id: c2.id, set: { name: 'x' } })).status === 409);
    check('site-owned tables cannot be changed from the head office', (await edit({ table: 'invoices', op: 'update', row_id: 1, set: { total: 1 } })).status === 400);
    check('keys, stock and hidden columns cannot be changed', (await edit({ table: 'customers', op: 'update', row_id: c2.id, set: { id: 5 } })).status === 400 && (await edit({ table: 'materials', op: 'update', row_id: 1, set: { current_stock: 1 } })).status === 400 && (await edit({ table: 'employees', op: 'update', row_id: 1, set: { phone: '1' } })).status === 400);
    check('viewer cannot queue changes', (await edit({ table: 'customers', op: 'update', row_id: c2.id, set: { name: 'v' } }, vt)).status === 403);
    const d1 = await call('POST', '/replication/upstream/run', {});
    const rcv = d1.body.steps && d1.body.steps.filter(function (x) { return x.mode === 'received'; })[0];
    const s1 = await site();
    check('site applies the change on its next run', ok(d1) && rcv && rcv.applied === 1 && s1.name === 'Renamed at head office' && Number(s1.payment_terms_days) === 30, { steps: d1.body.steps, s1: s1 });
    check('head office sees "applied" and its copy already holds the result', (await edits())[0].status === 'applied' && (await call('GET', '/replication/links/' + lid + '/rows?table=customers&after_id=' + (c2.id - 1) + '&limit=1')).body.rows[0].name === 'Renamed at head office');
    await edit({ table: 'customers', op: 'update', row_id: c2.id, set: { name: 'Head office again' } });
    await call('PUT', '/customers/' + c2.id, { name: 'Changed at the site' });
    await call('POST', '/replication/upstream/run', {});
    const x2 = (await edits())[0];
    check('conflict: the site keeps its own value and reports both', x2.status === 'conflict' && x2.result.conflicts[0].field === 'name' && x2.result.conflicts[0].site === 'Changed at the site' && (await site()).name === 'Changed at the site', x2);
    await edit({ table: 'customers', op: 'update', row_id: c2.id, set: { payment_terms_days: 45 } });
    await call('PUT', '/customers/' + c2.id, { name: 'Changed at the site again' });
    await call('POST', '/replication/upstream/run', {});
    const s3 = await site();
    check('different fields merge: site name and head-office terms both kept', (await edits())[0].status === 'applied' && s3.name === 'Changed at the site again' && Number(s3.payment_terms_days) === 45, s3);
    const ins = await edit({ table: 'customers', op: 'insert', set: { code: 'CUS-H' + Date.now() % 100000, name: 'Created at head office', customer_type: 'retail' } });
    await call('POST', '/replication/upstream/run', {});
    const x4 = (await edits())[0];
    check('head office creates a record at the site; the site gives it its own id', ok(ins) && x4.status === 'applied' && x4.result_row_id > 0 && (await call('GET', '/customers/' + x4.result_row_id)).body.name === 'Created at head office', x4);
    await edit({ table: 'customers', op: 'delete', row_id: x4.result_row_id });
    await call('POST', '/replication/upstream/run', {});
    check('head office deletes a record it may change', (await edits())[0].status === 'applied' && (await call('GET', '/customers/' + x4.result_row_id)).status === 404);
    const e5 = await edit({ table: 'customers', op: 'update', row_id: c2.id, set: { contact: 'Delivered twice' } });
    const p5 = await raw('/replication/pull', { protocol: 1 }, auth);
    check('site fetches queued changes with its token only', p5.status === 200 && p5.body.ops.length === 1 && p5.body.ops[0].uid === e5.body.uid && (await raw('/replication/pull', { protocol: 1 })).status === 401);
    await call('POST', '/replication/upstream/run', {});
    const again = await raw('/replication/ack', { protocol: 1, results: [{ uid: e5.body.uid, status: 'error', message: 'late' }] }, auth);
    check('a change fetched but not answered is delivered again and applied once; a late answer does not overwrite', (await edits())[0].status === 'applied' && (await site()).contact === 'Delivered twice' && again.body.recorded === 0);
    await call('POST', '/replication/upstream/accept', { accept: false });
    await edit({ table: 'customers', op: 'update', row_id: c2.id, set: { contact: 'Not wanted' } });
    await call('POST', '/replication/upstream/run', {});
    check('a site that does not accept changes refuses them', (await edits())[0].status === 'refused' && (await site()).contact === 'Delivered twice' && (await call('GET', '/replication/upstream')).body.accept_down === false);
    await call('POST', '/replication/upstream/accept', { accept: true });
    const e7 = await edit({ table: 'customers', op: 'update', row_id: c2.id, set: { contact: 'Cancelled' } });
    check('pending change can be cancelled and is never applied', ok(await call('POST', '/replication/edits/' + e7.body.id + '/cancel')) && (await call('POST', '/replication/upstream/run', {})).status === 200 && (await site()).contact === 'Delivered twice');
    const rl = (await call('GET', '/replication/upstream/received')).body.rows;
    check('site lists the changes it received and their outcome', rl.length >= 7 && ['applied', 'conflict', 'refused'].every(function (st) { return rl.some(function (x) { return x.status === st; }); }), rl.map(function (x) { return x.status; }));
    await call('DELETE', '/customers/' + c2.id);
    const stale = await raw('/replication/ingest', { protocol: 1, mode: 'changes', generation: 999, since: 0, upto: 1, changes: [] }, auth);
    check('head office asks for a full copy when the site\'s copy does not match', stale.status === 409 && stale.body.error === 'resync', stale.body);
    check('revoke site', ok(await call('POST', '/replication/links/' + lk.body.id + '/status', { status: 'revoked' })));
    const rv = await call('POST', '/replication/upstream/run', {});
    check('revoked site can no longer send; error shown on the site', rv.status === 502 && /revoked/.test(rv.body.message) && /revoked/.test((await call('GET', '/replication/upstream')).body.last_error), rv.body);
    await call('POST', '/replication/links/' + lk.body.id + '/status', { status: 'active' });
    const rf = await call('POST', '/replication/upstream/run', { full: true });
    check('full copy on request after re-activation', ok(rf) && step(rf, 'full').reason === 'requested', rf.body);
    const nt = await call('POST', '/replication/links/' + lk.body.id + '/token');
    check('new token replaces the old one', ok(nt) && (await raw('/replication/hello', { protocol: 1 }, auth)).status === 401 && (await raw('/replication/hello', { protocol: 1 }, { 'X-Site-Code': 'SMOKE-1', Authorization: 'Replica ' + nt.body.token })).status === 200);
    check('viewer cannot run replication', (await call('POST', '/replication/upstream/run', {}, vt)).status === 403);
    check('disconnect site', ok(await call('DELETE', '/replication/upstream')) && (await call('GET', '/replication/upstream')).body.configured === false);
    const rm = await call('DELETE', '/replication/links/' + lk.body.id);
    check('remove site and its copy', ok(rm) && rm.body.rows_removed > 100, rm.body);
  }

  { // SRS v1.0 step 5: signed offline software updates
    console.log('SRS step 5: signed software updates');
    const ok = function (r) { return r.status >= 200 && r.status < 300; };
    const os = require('os'); const fs = require('fs'); const path = require('path');
    const RS = require('../src/lib/releaseManifest');
    const up0 = await call('GET', '/system/updates');
    check('update overview with the installed version', up0.status === 200 && /^\d+\.\d+\.\d+$/.test(up0.body.current_version) && Array.isArray(up0.body.release_keys), up0.body);
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ghn-up-'));
    const keys = RS.keygen('smoke-release', tmp);
    const rel = path.join(tmp, 'usb'); fs.mkdirSync(rel);
    const inst = 'Greenhouse IIMS-Setup-9.9.9.exe';
    fs.writeFileSync(path.join(rel, inst), Buffer.from('MZ smoke-test installer placeholder ' + Date.now()));
    const writeManifest = function (version) { fs.writeFileSync(path.join(rel, 'RELEASE-MANIFEST.json'), JSON.stringify(RS.sign(rel, [inst], fs.readFileSync(keys.private, 'utf8'), version, 'Smoke test update'), null, 1)); };
    writeManifest('9.9.9');
    const mf = path.join(rel, 'RELEASE-MANIFEST.json');
    const c0 = (await call('POST', '/system/updates/check', { path: mf })).body;
    check('update signed by an untrusted key is not verified', c0.ok === false && /not a trusted release key/.test(c0.problems.join(' ')), c0.problems);
    const vt = (await call('POST', '/auth/login', { username: 'viewer', password: PW })).body.token;
    check('viewer cannot check updates', (await call('POST', '/system/updates/check', { path: mf }, vt)).status === 403);
    check('viewer cannot trust a release key', (await call('POST', '/system/release-keys', { name: 'x', public_key_pem: keys.public_pem }, vt)).status === 403);
    const rk = await call('POST', '/system/release-keys', { name: 'Smoke release key', public_key_pem: keys.public_pem });
    check('release key trusted', ok(rk) && rk.body.key_id === keys.key_id, rk.body);
    check('a release key is not a model publisher', !(await call('GET', '/diagnosis/overview')).body.publishers.some(function (p) { return p.key_id === keys.key_id; }));
    const c1 = (await call('POST', '/system/updates/check', { path: mf })).body;
    check('signed update verified: signature, file hash, newer version', c1.ok === true && c1.newer === true && c1.installer === inst && c1.publisher === 'Smoke release key', c1);
    const orig = fs.readFileSync(path.join(rel, inst));
    fs.writeFileSync(path.join(rel, inst), Buffer.concat([orig, Buffer.from('x')]));
    const c2 = (await call('POST', '/system/updates/check', { path: mf })).body;
    check('changed installer detected', c2.ok === false && /changed or damaged/.test(c2.problems.join(' ')), c2.problems);
    check('changed installer cannot be installed', (await call('POST', '/system/updates/install', { path: mf })).status === 409);
    fs.writeFileSync(path.join(rel, inst), orig);
    const m = JSON.parse(fs.readFileSync(mf, 'utf8')); m.version = '9.9.10'; fs.writeFileSync(mf, JSON.stringify(m));
    const c3 = (await call('POST', '/system/updates/check', { path: mf })).body;
    check('manifest changed after signing refused', c3.ok === false && /Signature check failed/.test(c3.problems.join(' ')), c3.problems);
    writeManifest('9.9.9');
    const ins = await call('POST', '/system/updates/install', { path: mf });
    check('verified installer copied and checked again', ins.status === 200 && ins.body.verified === true && ins.body.launched === false && /9\.9\.9/.test(ins.body.installer), ins.body);
    check('installer only started by the desktop application', (await call('POST', '/system/updates/install', { path: mf, launch: true })).status === 409);
    writeManifest('0.0.1');
    check('older release reported as not newer', (await call('POST', '/system/updates/check', { path: mf })).body.newer === false);
    await call('POST', '/system/release-keys/' + rk.body.id + '/revoke');
    writeManifest('9.9.9');
    check('revoked release key no longer verifies', (await call('POST', '/system/updates/check', { path: mf })).body.ok === false);
    try { fs.rmdirSync(tmp, { recursive: true }); } catch (e) { /* temporary keys and files */ }
  }

  // ---- multiple currencies (SRS 8.4)
  const fxCurs = (await call('GET', '/finance/currencies')).body;
  check('currencies: list with base currency', fxCurs && /^[A-Z]{3}$/.test(fxCurs.base) && fxCurs.currencies.some(function (c) { return c.is_base && c.is_active; }), fxCurs && fxCurs.base);
  const BASEC = fxCurs.base;
  const fxCur = BASEC === 'USD' ? 'EUR' : 'USD';
  check('me: base currency', (await call('GET', '/auth/me')).body.base_currency === BASEC);
  check('base currency rate refused', (await call('POST', '/finance/rates', { currency: BASEC, rate_date: '2026-01-01', rate: 2 })).status === 400);
  await call('PUT', '/finance/currencies/' + fxCur, { is_active: false }); // a rerun starts from an inactive currency
  const fxCust = await call('POST', '/customers', { code: 'CUS-FX' + Date.now() % 100000, name: 'FX Test Customer', customer_type: 'export', credit_limit: 100000, payment_terms_days: 30, currency: fxCur });
  check('customer with inactive currency refused', fxCust.status === 400, fxCust.body);
  check('activate currency', (await call('PUT', '/finance/currencies/' + fxCur, { is_active: true })).body.is_active === true);
  const fxCust2 = await call('POST', '/customers', { code: 'CUS-FX' + (Date.now() + 7) % 100000, name: 'FX Test Customer', customer_type: 'export', credit_limit: 100000, payment_terms_days: 30, currency: fxCur });
  check('customer with default currency', fxCust2.status === 201, fxCust2.body);
  const fxToday = (await call('GET', '/health')).body.time.slice(0, 10);
  const fxDay = function (n) { const d = new Date(fxToday + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  const soNoRate = await call('POST', '/sales-orders', { customer_id: fxCust2.body.id, order_date: fxDay(-20), tax_rate: 0, lines: [{ description: 'Export seedlings', quantity: 100, unit: 'pcs', unit_price: 10 }] });
  check('foreign order without a rate refused (409 no_rate)', soNoRate.status === 409 && soNoRate.body.error === 'no_rate', soNoRate.body);
  check('enter rate', (await call('POST', '/finance/rates', { currency: fxCur, rate_date: fxDay(-30), rate: 7, source: 'smoke' })).status === 201);
  const fxRr = await call('POST', '/finance/rates', { currency: fxCur, rate_date: fxDay(-30), rate: 7.0 });
  check('same-day rate replaces', fxRr.body.replaced === true, fxRr.body);
  check('second rate', (await call('POST', '/finance/rates', { currency: fxCur, rate_date: fxDay(-5), rate: 7.2 })).status === 201);
  check('rate lookup picks latest on or before date', Number((await call('GET', '/finance/rate?currency=' + fxCur + '&date=' + fxDay(-10))).body.rate) === 7, null);
  check('base currency locked once rates exist', (await call('GET', '/finance/base-currency')).body.can_change === false);
  const fxSo = await call('POST', '/sales-orders', { customer_id: fxCust2.body.id, order_date: fxDay(-20), tax_rate: 0, lines: [{ description: 'Export seedlings', quantity: 100, unit: 'pcs', unit_price: 10 }] });
  check('foreign order takes customer currency and rate', fxSo.status === 201, fxSo.body);
  const fxSoRow = (await call('GET', '/sales-orders/' + fxSo.body.id)).body;
  check('order stores currency + rate of order date', fxSoRow.currency === fxCur && Number(fxSoRow.fx_rate) === 7, { c: fxSoRow.currency, r: fxSoRow.fx_rate });
  check('confirm foreign order (credit checked in base)', (await call('POST', '/sales-orders/' + fxSo.body.id + '/confirm', {})).body.status === 'confirmed');
  check('deliver foreign order', (await call('POST', '/sales-orders/' + fxSo.body.id + '/deliver')).body.status === 'delivered');
  const fxInv = await call('POST', '/sales-orders/' + fxSo.body.id + '/invoice');
  check('invoice foreign order', fxInv.status === 201, fxInv.body);
  const fxPay = await call('POST', '/invoices/' + fxInv.body.id + '/payments', { amount: 1000, pay_date: fxToday, fx_rate: 7.1, method: 'bank' });
  check('payment at bank rate: exchange difference', fxPay.status === 201 && fxPay.body.currency === fxCur && fxPay.body.base_amount === 7100 && fxPay.body.fx_difference === -100, fxPay.body);
  await call('POST', '/gl/post-operations', {});
  const fxPj = (await call('GET', '/gl/journals?source_type=payment&from=' + fxDay(-40) + '&to=' + fxDay(1) + '&search=' + fxPay.body.pay_no)).body.rows;
  const fxPjd = fxPj.length ? (await call('GET', '/gl/journals/' + fxPj[0].id)).body : { lines: [] };
  const fxLine = function (code) { return fxPjd.lines.filter(function (l) { return l.code === code; })[0] || {}; };
  const fxDr = fxPjd.lines.reduce(function (s, l) { return s + Number(l.debit); }, 0), fxCr = fxPjd.lines.reduce(function (s, l) { return s + Number(l.credit); }, 0);
  check('payment journal: bank 7100, receivable 7200, loss 100 to 4950, balanced',
    Number(fxLine('1000').debit) === 7100 && Number(fxLine('1100').credit) === 7200 && Number(fxLine('4950').debit) === 100 && Math.abs(fxDr - fxCr) < 0.005, fxPjd.lines);
  const fxIj = (await call('GET', '/gl/journals?source_type=invoice&from=' + fxDay(-40) + '&to=' + fxDay(1) + '&search=' + fxInv.body.inv_no)).body.rows;
  const fxIjd = fxIj.length ? (await call('GET', '/gl/journals/' + fxIj[0].id)).body : { lines: [] };
  check('invoice journal at invoice-date rate (1000 x 7.2)', fxIjd.lines.some(function (l) { return l.code === '1100' && Number(l.debit) === 7200; }), fxIjd.lines);
  const fxSum = (await call('GET', '/finance/summary?from=' + fxDay(-40) + '&to=' + fxToday)).body;
  check('P&L has exchange difference line (-100)', fxSum.pl && fxSum.pl.fx_difference <= -100, fxSum.pl && fxSum.pl.fx_difference);
  // purchase in foreign currency: stock valued in base
  const fxSup = await call('POST', '/suppliers', { code: 'SUP-FX' + Date.now() % 100000, name: 'FX Supplier', supplier_type: 'materials', currency: fxCur });
  check('supplier with default currency', fxSup.status === 201, fxSup.body);
  const fxPo = await call('POST', '/purchase-orders', { supplier_id: fxSup.body.id, order_date: fxDay(-3), tax_rate: 0, lines: [{ material_id: 1, quantity: 10, unit_price: 2 }] });
  check('foreign purchase order', fxPo.status === 201, fxPo.body);
  await call('POST', '/purchase-orders/' + fxPo.body.id + '/send');
  const fxPl = (await call('GET', '/purchase-orders/' + fxPo.body.id + '/lines')).body.rows;
  const fxM0 = (await call('GET', '/materials/1')).body; const fxS0 = Number(fxM0.current_stock), fxC0 = Number(fxM0.unit_cost);
  await call('POST', '/purchase-orders/' + fxPo.body.id + '/receive', { lines: [{ line_id: fxPl[0].id, quantity: 10 }] });
  const fxAvg = fxS0 > 0 ? Math.round((fxS0 * fxC0 + 10 * 14.4) / (fxS0 + 10) * 10000) / 10000 : 14.4;
  check('goods receipt values stock in base (2 x 7.2) at the moving weighted average', Math.abs(Number((await call('GET', '/materials/1')).body.unit_cost) - fxAvg) < 0.0002, [(await call('GET', '/materials/1')).body.unit_cost, fxAvg, fxS0, fxC0]);
  const fxGr = ((await call('GET', '/goods-receipts?purchase_order_id=' + fxPo.body.id)).body.rows || []);
  check('goods receipt keeps the receipt price in base', fxGr.length === 0 || Math.abs(Number(fxGr[0].unit_cost) - 14.4) < 0.0001, fxGr[0]);
  const fxExp = await call('POST', '/expenses', { exp_date: fxDay(-1), category: 'transport', description: 'FX freight', amount: 50, currency: fxCur });
  check('foreign expense takes rate of its date', fxExp.status === 201, fxExp.body);
  check('base currency change refused now', (await call('PUT', '/finance/base-currency', { code: fxCur })).status === 409);

  // ---- budgets, cash flow, greenhouse profitability, purchase requisitions (SRS 3.15, 3.16)
  {
    const yr = Number(fxToday.slice(0, 4));
    const gla = (await call('GET', '/gl-accounts?pageSize=200')).body.rows;
    const acc = function (code) { return gla.filter(function (a) { return a.code === code; })[0]; };
    const twelve = function (v) { return [v, v, v, v, v, v, v, v, v, v, v, v]; };
    const bud = await call('POST', '/finance/budgets', { code: 'BUD-T' + Date.now() % 100000, name: 'Smoke budget', fiscal_year: yr });
    check('create budget', bud.status === 201 && bud.body.id, bud.body);
    check('budget refuses balance-sheet accounts', (await call('PUT', '/finance/budgets/' + bud.body.id + '/lines', { lines: [{ account_id: acc('1000').id, months: twelve(1) }] })).status === 400);
    const ghs0 = (await call('GET', '/greenhouses?pageSize=100')).body.rows;
    check('budget refuses farm and greenhouse lines for one account', (await call('PUT', '/finance/budgets/' + bud.body.id + '/lines', { lines: [{ account_id: acc('4000').id, months: twelve(1) }, { account_id: acc('4000').id, greenhouse_id: ghs0[0].id, months: twelve(1) }] })).status === 400);
    const expAcct = gla.filter(function (a) { return a.acct_type === 'expense' && a.code !== '6000'; })[0];
    const bl = await call('PUT', '/finance/budgets/' + bud.body.id + '/lines', { lines: [{ account_id: acc('4000').id, months: twelve(10000) }, { account_id: acc('6000').id, months: twelve(3000) }, { account_id: expAcct.id, greenhouse_id: ghs0[0].id, months: twelve(1) }] });
    check('budget grid saved (3 lines x 12 months)', bl.status === 200 && bl.body.lines === 3, bl.body);
    const bget = (await call('GET', '/finance/budgets/' + bud.body.id)).body;
    check('budget lines read back with yearly totals', bget.lines.length === 3 && bget.lines.filter(function (l) { return l.code === '4000'; })[0].total === 120000, bget.lines);
    check('approve budget', (await call('POST', '/finance/budgets/' + bud.body.id + '/approve')).body.status === 'approved');
    check('approved budget is locked', (await call('PUT', '/finance/budgets/' + bud.body.id + '/lines', { lines: [] })).status === 409);
    const cmp = (await call('GET', '/finance/budgets/' + bud.body.id + '/compare?through=12')).body;
    const rv = cmp.rows.filter(function (x) { return x.code === '4000'; })[0];
    check('budget vs ledger: revenue actuals from posted journals', rv && rv.budget_ytd === 120000 && rv.actual_ytd > 0 && rv.variance === Math.round((rv.actual_ytd - 120000) * 100) / 100, rv);
    check('budget vs ledger: totals and net', cmp.totals.revenue.budget === 120000 && cmp.net.budget === Math.round((120000 - cmp.totals.expense.budget) * 100) / 100 && cmp.monthly.length === 12, { t: cmp.totals, n: cmp.net });
    check('budget vs ledger: unbudgeted accounts listed', cmp.rows.some(function (x) { return x.not_budgeted; }), null);
    const bud2 = await call('POST', '/finance/budgets', { code: 'BUD-F' + Date.now() % 100000, name: 'From actuals', fiscal_year: yr + 1 });
    const fill = await call('POST', '/finance/budgets/' + bud2.body.id + '/fill', { year: yr, uplift_pct: 5 });
    check('draft budget filled from last year +5%', fill.status === 200 && fill.body.cells > 0, fill.body);
    check('delete draft budget', (await call('DELETE', '/finance/budgets/' + bud2.body.id)).status === 200);
    check('approved budget cannot be deleted', (await call('DELETE', '/finance/budgets/' + bud.body.id)).status === 409);

    const cf = (await call('GET', '/finance/cash-flow?from=' + yr + '-01-01&to=' + fxToday)).body;
    check('cash flow: receipts, payments, expenses, wages by month', cf.totals && cf.totals.receipts > 0 && cf.monthly.length === Number(fxToday.slice(5, 7)) && Math.abs(cf.totals.net - (cf.totals.receipts - cf.totals.suppliers - cf.totals.expenses - cf.totals.wages)) < 0.02, cf.totals);
    check('cash flow: cumulative ends at net', Math.abs(cf.monthly[cf.monthly.length - 1].cumulative - cf.totals.net) < 0.02 && typeof cf.ledger_bank.closing === 'number', cf.ledger_bank);
    check('cash flow: bad period refused', (await call('GET', '/finance/cash-flow?from=2026-05-01&to=2026-01-01')).status === 400);

    const gp = (await call('GET', '/finance/greenhouse-profit?from=' + yr + '-01-01&to=' + fxToday)).body;
    check('greenhouse profitability: one row per greenhouse', gp.rows && gp.rows.length === ghs0.length, gp.rows && gp.rows.length);
    const gsum = gp.rows.reduce(function (s, g) { return s + g.profit; }, 0);
    check('greenhouse profitability: profit = revenue - direct - overhead share', gp.rows.every(function (g) { return Math.abs(g.profit - (g.revenue - g.direct - g.overhead)) < 0.02; }) && Math.abs(gsum - gp.total.profit) < 0.1, gp.total);
    check('greenhouse profitability: overhead fully shared', Math.abs(gp.total.overhead - gp.unallocated.overhead) < 0.1 || gp.unallocated.area_m2 === 0, gp.unallocated);

    const opTok = (await call('POST', '/auth/login', { username: 'viewer', password: PW })).body.token;
    check('viewer cannot raise requisitions', (await call('POST', '/purchase-requisitions', { lines: [{ material_id: 1, quantity: 1 }] }, opTok)).status === 403);
    check('requisition needs lines', (await call('POST', '/purchase-requisitions', { reason: 'x', lines: [] })).status === 400);
    const pr = await call('POST', '/purchase-requisitions', { department: 'Growing', greenhouse_id: ghs0[0].id, need_date: fxDay(10), reason: 'Smoke: substrate for next cycle', lines: [{ material_id: 1, quantity: 25, notes: 'urgent' }, { material_id: 2, quantity: 10, est_unit_price: 3.5 }] });
    check('raise requisition (PR-…)', pr.status === 201 && /^PR-/.test(pr.body.req_no) && pr.body.status === 'draft', pr.body);
    check('draft requisition cannot be approved', (await call('POST', '/purchase-requisitions/' + pr.body.id + '/approve')).status === 409);
    check('submit requisition', (await call('POST', '/purchase-requisitions/' + pr.body.id + '/submit')).body.status === 'submitted');
    check('reject needs a reason', (await call('POST', '/purchase-requisitions/' + pr.body.id + '/reject', {})).status === 400);
    check('approve requisition', (await call('POST', '/purchase-requisitions/' + pr.body.id + '/approve', { note: 'ok' })).body.status === 'approved');
    const prd = (await call('GET', '/purchase-requisitions/' + pr.body.id)).body;
    check('requisition detail with lines and estimate', prd.lines.length === 2 && prd.est_total > 0 && prd.decided_by_name, prd);
    const ord = await call('POST', '/purchase-requisitions/' + pr.body.id + '/order');
    check('approved requisition -> draft purchase orders per supplier', ord.status === 200 && ord.body.orders.length >= 1 && ord.body.status === 'ordered', ord.body);
    const po1 = ord.body.orders ? (await call('GET', '/purchase-orders/' + ord.body.orders[0].id)).body : {};
    check('purchase order linked to requisition', po1.status === 'draft' && po1.requisition_id === pr.body.id, { s: po1.status, r: po1.requisition_id });
    check('requisition lines linked to orders', (await call('GET', '/purchase-requisitions/' + pr.body.id)).body.lines.every(function (l) { return l.po_no; }));
    check('ordered requisition cannot be ordered again', (await call('POST', '/purchase-requisitions/' + pr.body.id + '/order')).status === 409);
    const pr2 = await call('POST', '/purchase-requisitions', { reason: 'Smoke: second', submit: true, lines: [{ material_id: 1, quantity: 2 }] });
    check('raise and submit in one step', pr2.body.status === 'submitted');
    check('reject with reason', (await call('POST', '/purchase-requisitions/' + pr2.body.id + '/reject', { note: 'Use stock on hand' })).body.status === 'rejected');
    check('rejected requisition can be edited and resubmitted', (await call('PUT', '/purchase-requisitions/' + pr2.body.id, { reason: 'Smoke: second (less)', lines: [{ material_id: 1, quantity: 1 }] })).body.status === 'draft' && (await call('POST', '/purchase-requisitions/' + pr2.body.id + '/submit')).body.status === 'submitted');
    check('requisition list (open)', (await call('GET', '/purchase-requisitions?status=open')).body.rows.some(function (x) { return x.id === pr2.body.id; }));
  }
  // ---- packing, cold storage, shipments, food safety (SRS 3.16, 3.17)
  {
    const ov = (await call('GET', '/logistics/overview')).body;
    check('logistics overview', ov && ov.stock && Array.isArray(ov.rooms) && ov.shipments, ov);
    const room = await call('POST', '/cold-rooms', { code: 'CR-T' + Date.now() % 100000, name: 'Smoke cold room', temp_min: 2, temp_max: 6, capacity_kg: 100 });
    check('create cold room', room.status === 201, room.body);
    check('cold room limits checked', (await call('POST', '/cold-rooms', { code: 'CR-X' + Date.now() % 100000, name: 'x', temp_min: 8, temp_max: 2 })).status === 400);
    const pkt = await call('POST', '/packaging-types', { code: 'PK-T' + Date.now() % 100000, name: 'Smoke carton 5 kg', net_kg: 5, shelf_life_days: 10, material_id: 4 });
    check('create pack format', pkt.status === 201, pkt.body);
    const ok1 = await call('POST', '/cold-rooms/' + room.body.id + '/logs', { temperature: 4.2, humidity: 90 });
    check('cold room reading in range', ok1.status === 201 && ok1.body.out_of_range === false, ok1.body);
    check('out-of-range reading needs a note', (await call('POST', '/cold-rooms/' + room.body.id + '/logs', { temperature: 9 })).status === 400);
    const bad1 = await call('POST', '/cold-rooms/' + room.body.id + '/logs', { temperature: 9, note: 'Door open, closed and re-checked' });
    check('out-of-range reading raises an alarm', bad1.body.out_of_range === true && (await call('GET', '/alarms?pageSize=50')).body.rows.some(function (a) { return a.alarm_key === 'cold_room:' + room.body.id && a.status === 'active'; }), bad1.body);
    await call('POST', '/cold-rooms/' + room.body.id + '/logs', { temperature: 5 });
    check('reading back in range clears the alarm', !(await call('GET', '/alarms?pageSize=50')).body.rows.some(function (a) { return a.alarm_key === 'cold_room:' + room.body.id && a.status === 'active'; }));
    const logs = (await call('GET', '/cold-rooms/' + room.body.id + '/logs?days=2')).body;
    check('cold room log with compliance', logs.readings === 3 && logs.out_of_range === 1 && logs.compliance_pct === 66.7, logs);
    const packable = (await call('GET', '/pack-lots/packable')).body;
    check('batches with harvest left to pack', Array.isArray(packable) && packable.length > 0, packable);
    const pb = packable.slice().sort(function (a, b) { return b.packable_kg - a.packable_kg; })[0];
    check('packing beyond the harvest refused', (await call('POST', '/pack-lots', { batch_id: pb.id, packaging_type_id: pkt.body.id, packs: Math.ceil(pb.packable_kg / 5) + 10 })).status === 409);
    const mat4 = (await call('GET', '/materials/4')).body;
    const lot = await call('POST', '/pack-lots', { batch_id: pb.id, packaging_type_id: pkt.body.id, packs: 4, grade: 'A', cold_room_id: room.body.id, packed_on: fxToday });
    check('pack a lot (LOT-…) into a cold room', lot.status === 201 && /^LOT-\d{6}-\d{3}$/.test(lot.body.lot_no) && lot.body.best_before === fxDay(10), lot.body);
    check('packing consumes packaging material', Math.abs(Number((await call('GET', '/materials/4')).body.current_stock) - (Number(mat4.current_stock) - 4)) < 0.001);
    const lotRow = (await call('GET', '/pack-lots/' + lot.body.id)).body;
    check('lot in stock: 4 packs, 20 kg, stored', lotRow.packs_left === 4 && Number(lotRow.kg_left) === 20 && lotRow.status === 'stored' && lotRow.room_code, lotRow);
    const veh = await call('POST', '/vehicles', { code: 'VH-T' + Date.now() % 100000, plate: 'TEST-123', vehicle_type: 'van', refrigerated: false, capacity_kg: 800 });
    check('create vehicle', veh.status === 201, veh.body);
    check('shipment needs lots', (await call('POST', '/shipments', { destination: 'X', lines: [] })).status === 400);
    check('shipment cannot take more packs than the lot has', (await call('POST', '/shipments', { destination: 'Market', lines: [{ lot_id: lot.body.id, packs: 5 }] })).status === 409);
    const cust0 = (await call('GET', '/customers?pageSize=5&status=active')).body.rows[0];
    const sh = await call('POST', '/shipments', { customer_id: cust0.id, vehicle_id: veh.body.id, driver: 'Smoke Driver', ship_date: fxToday, distance_km: 30, lines: [{ lot_id: lot.body.id, packs: 3 }] });
    check('plan shipment (SHP-…), destination from customer', sh.status === 201 && /^SHP-/.test(sh.body.ship_no), sh.body);
    check('packs on a planned shipment are promised', (await call('POST', '/shipments', { destination: 'Market', lines: [{ lot_id: lot.body.id, packs: 2 }] })).status === 409);
    check('cannot deliver before loading', (await call('POST', '/shipments/' + sh.body.id + '/deliver', { received_by: 'X' })).status === 409);
    const ld = await call('POST', '/shipments/' + sh.body.id + '/load', { load_temp: 4 });
    check('load: packs leave the lot, unrefrigerated vehicle reported', ld.body.status === 'loaded' && ld.body.warnings.length >= 1 && (await call('GET', '/pack-lots/' + lot.body.id)).body.packs_left === 1, ld.body);
    check('depart', (await call('POST', '/shipments/' + sh.body.id + '/depart', {})).body.status === 'in_transit');
    check('tracking event on the road', (await call('POST', '/shipments/' + sh.body.id + '/events', { location: 'Ring road', temperature: 5.5 })).status === 201);
    check('delivery needs the receiver', (await call('POST', '/shipments/' + sh.body.id + '/deliver', {})).status === 400);
    const dl = await call('POST', '/shipments/' + sh.body.id + '/deliver', { received_by: 'Goods-in clerk', arrival_temp: 6 });
    check('deliver shipment', dl.body.status === 'delivered', dl.body);
    const shd = (await call('GET', '/shipments/' + sh.body.id)).body;
    check('shipment detail: lines and tracking (planned, loaded, departed, on road, delivered)', shd.lines.length === 1 && shd.events.length === 5 && Number(shd.kg) === 15, { e: shd.events && shd.events.length, kg: shd.kg });
    const sh2 = await call('POST', '/shipments', { destination: 'Farm shop', lines: [{ lot_id: lot.body.id, packs: 1 }] });
    await call('POST', '/shipments/' + sh2.body.id + '/load', {});
    check('cancel loaded shipment returns packs', (await call('POST', '/shipments/' + sh2.body.id + '/cancel', { reason: 'Customer closed' })).body.status === 'cancelled' && (await call('GET', '/pack-lots/' + lot.body.id)).body.packs_left === 1);
    const dc = await call('POST', '/pack-lots/' + lot.body.id + '/discard', { reason: 'Bruised in handling' });
    check('discard the rest of a lot', dc.body.status === 'discarded' && dc.body.packs_left === 0, dc.body);
    // shipment of a confirmed sales order delivers the order
    const soS = await call('POST', '/sales-orders', { customer_id: cust0.id, order_date: fxToday, tax_rate: 0, lines: [{ batch_id: pb.id, description: 'Packed produce', quantity: 5, unit: 'kg', unit_price: 8 }] });
    await call('POST', '/sales-orders/' + soS.body.id + '/confirm', { override_credit: true });
    const lot2 = await call('POST', '/pack-lots', { batch_id: pb.id, packaging_type_id: pkt.body.id, packs: 1, cold_room_id: room.body.id });
    const sh3 = await call('POST', '/shipments', { sales_order_id: soS.body.id, lines: [{ lot_id: lot2.body.id, packs: 1 }] });
    check('shipment for a sales order', sh3.status === 201, sh3.body);
    await call('POST', '/shipments/' + sh3.body.id + '/load', {});
    const dl3 = await call('POST', '/shipments/' + sh3.body.id + '/deliver', { received_by: 'Buyer' });
    check('delivering the shipment delivers the order', dl3.body.sales_order && dl3.body.sales_order.status === 'delivered' && (await call('GET', '/sales-orders/' + soS.body.id)).body.status === 'delivered', dl3.body);
    const lotOld = await call('POST', '/pack-lots', { batch_id: pb.id, packaging_type_id: pkt.body.id, packs: 1, best_before: fxDay(-1) });
    const sh4 = await call('POST', '/shipments', { destination: 'Farm shop', lines: [{ lot_id: lotOld.body.id, packs: 1 }] });
    const ld4 = await call('POST', '/shipments/' + sh4.body.id + '/load', {});
    check('loading a lot past its best-before date is reported', ld4.body.warnings && ld4.body.warnings.some(function (w) { return /best-before/.test(w); }), ld4.body);
    check('vehicles filter by status', (await call('GET', '/vehicles?status=inactive')).body.rows.every(function (v) { return v.status === 'inactive'; }));
    // ---- stock by location and lot (SRS 3.16)
    const sfx = String(Date.now() % 100000);
    const locA = await call('POST', '/stock-locations', { code: 'SA-' + sfx, name: 'Smoke store A', location_type: 'store' });
    const locB = await call('POST', '/stock-locations', { code: 'SB-' + sfx, name: 'Smoke store B', location_type: 'greenhouse' });
    check('create stock locations', locA.status === 201 && locB.status === 201, [locA.body, locB.body]);
    const smat = await call('POST', '/materials', { code: 'SM-' + sfx, name: 'Smoke fungicide', category_id: 1, unit: 'L', unit_cost: 50, location_id: locA.body.id });
    const rcv = function (lot, exp, qty, loc) { return call('POST', '/inventory/transactions', { txn_type: 'receipt', material_id: smat.body.id, quantity: qty, lot_no: lot, expiry_date: exp, location_id: loc }); };
    const r1 = await rcv('LATE', fxDay(200), 10); const r2 = await rcv('EARLY', fxDay(20), 6);
    check('receipts go to the home location as lots with expiry', r1.status === 201 && r2.status === 201 && r1.body.parts[0].location_id === locA.body.id, r1.body);
    const smRow = (await call('GET', '/materials/' + smat.body.id)).body;
    check('material: stock 16, expiry = earliest lot', Number(smRow.current_stock) === 16 && String(smRow.expiry_date).slice(0, 10) === fxDay(20) && smRow.location_code === 'SA-' + sfx, smRow);
    const smBatch = (await call('GET', '/batches?pageSize=1&status=in_progress')).body.rows[0];
    const is1 = await call('POST', '/inventory/transactions', { txn_type: 'consumption', material_id: smat.body.id, quantity: 8, batch_id: smBatch.id });
    check('issue takes the lot that expires first (FEFO), then the next', is1.status === 201 && is1.body.parts.length === 2 && is1.body.parts[0].lot_no === 'EARLY' && is1.body.parts[0].qty === -6 && is1.body.parts[1].qty === -2, is1.body);
    check('issue from a named lot that is empty refused', (await call('POST', '/inventory/transactions', { txn_type: 'consumption', material_id: smat.body.id, quantity: 1, batch_id: smBatch.id, lot_no: 'EARLY', from_lot: true })).status === 409);
    check('issue from a location without the material refused', (await call('POST', '/inventory/transactions', { txn_type: 'consumption', material_id: smat.body.id, quantity: 1, batch_id: smBatch.id, location_id: locB.body.id })).status === 409);
    await rcv('OLD', fxDay(-3), 2, locA.body.id);
    check('transfer to the same location refused', (await call('POST', '/stock/transfers', { from_location_id: locA.body.id, to_location_id: locA.body.id, lines: [{ material_id: smat.body.id, quantity: 1 }] })).status === 400);
    check('transfer more than the location holds refused', (await call('POST', '/stock/transfers', { from_location_id: locA.body.id, to_location_id: locB.body.id, lines: [{ material_id: smat.body.id, quantity: 50 }] })).status === 409);
    const tr = await call('POST', '/stock/transfers', { from_location_id: locA.body.id, to_location_id: locB.body.id, lines: [{ material_id: smat.body.id, quantity: 3, lot_no: 'LATE' }], notes: 'To greenhouse' });
    check('transfer (TRF-…) keeps lot and expiry', tr.status === 201 && /^TRF-/.test(tr.body.transfer_no), tr.body);
    const trd = (await call('GET', '/stock/transfers/' + tr.body.id)).body;
    check('transfer detail lines', trd.lines.length === 1 && trd.lines[0].lot_no === 'LATE' && trd.lines[0].expiry_date === fxDay(200) && trd.from_code === 'SA-' + sfx, trd);
    const sbal = (await call('GET', '/stock/balances?material_id=' + smat.body.id)).body.rows;
    const at = function (loc, lot) { const x = sbal.filter(function (b) { return b.location_id === loc && b.lot_no === lot; })[0]; return x ? x.qty : 0; };
    check('balances per location and lot add up to the stock', at(locA.body.id, 'LATE') === 5 && at(locB.body.id, 'LATE') === 3 && at(locA.body.id, 'OLD') === 2 && sbal.reduce(function (s, b) { return s + b.qty; }, 0) === Number((await call('GET', '/materials/' + smat.body.id)).body.current_stock), sbal);
    check('expired lots listed', (await call('GET', '/stock/balances?expiry=expired')).body.rows.some(function (b) { return b.material_id === smat.body.id && b.lot_no === 'OLD' && b.days_left === -3; }));
    check('write-off needs a reason', (await call('POST', '/stock/write-off', { material_id: smat.body.id, location_id: locA.body.id, lot_no: 'OLD' })).status === 400);
    const wo = await call('POST', '/stock/write-off', { material_id: smat.body.id, location_id: locA.body.id, lot_no: 'OLD', reason: 'Past expiry date' });
    check('write off an expired lot', wo.status === 201 && wo.body.quantity === 2 && Number((await call('GET', '/materials/' + smat.body.id)).body.current_stock) === 8, wo.body);
    const smd = (await call('GET', '/stock/materials/' + smat.body.id)).body;
    check('material stock card: lots and lot movements', smd.lots.length === 2 && smd.moves.some(function (m) { return m.txn_type === 'transfer'; }) && smd.moves.some(function (m) { return m.lot_no === 'EARLY' && m.qty === -6; }), smd.lots);
    const sc = await call('POST', '/stock/counts', { location_id: locA.body.id, notes: 'Smoke count' });
    check('start a stock count (SC-…) with the lots at the location', sc.status === 201 && /^SC-/.test(sc.body.count_no) && sc.body.lines >= 1, sc.body);
    check('only one open count per location', (await call('POST', '/stock/counts', { location_id: locA.body.id })).status === 409);
    check('post refused while lines are not counted', (await call('POST', '/stock/counts/' + sc.body.id + '/post')).status === 409);
    const scd = (await call('GET', '/stock/counts/' + sc.body.id)).body;
    const lateLine = scd.lines.filter(function (x) { return x.material_id === smat.body.id && x.lot_no === 'LATE'; })[0];
    await call('PUT', '/stock/counts/' + sc.body.id + '/lines', { lines: scd.lines.map(function (x) { return { id: x.id, counted_qty: x === lateLine ? 4 : x.system_qty, note: x === lateLine ? 'One bottle leaking, disposed' : null }; }), add: [{ material_id: smat.body.id, lot_no: 'FOUND', expiry_date: fxDay(90), counted_qty: 1 }] });
    const scp = await call('POST', '/stock/counts/' + sc.body.id + '/post');
    check('post the count: differences booked as adjustments', scp.status === 200 && scp.body.adjustments === 2 && scp.body.diff_value === 0, scp.body);
    const sbal2 = (await call('GET', '/stock/balances?material_id=' + smat.body.id + '&location_id=' + locA.body.id)).body.rows;
    check('stock after the count: LATE 4, FOUND 1', sbal2.some(function (b) { return b.lot_no === 'LATE' && b.qty === 4; }) && sbal2.some(function (b) { return b.lot_no === 'FOUND' && b.qty === 1; }), sbal2);
    check('a posted count is locked', (await call('PUT', '/stock/counts/' + sc.body.id + '/lines', { lines: [] })).status === 409);
    const sov = (await call('GET', '/stock/overview')).body;
    check('stock overview by location', sov.locations.some(function (l) { return l.id === locA.body.id && l.materials === 1; }) && typeof sov.expired_lots === 'number', sov.locations.length);
    check('location with stock cannot be deleted', (await call('DELETE', '/stock-locations/' + locB.body.id)).status === 409);
    // food safety
    check('failed check needs a corrective action', (await call('POST', '/food-safety', { record_type: 'hygiene', parameter: 'ATP swab', value: 300, unit: 'RLU', limit_text: '< 150', result: 'fail' })).status === 400);
    const fsr = await call('POST', '/food-safety', { record_type: 'hygiene', parameter: 'ATP swab', value: 300, unit: 'RLU', limit_text: '< 150', result: 'fail', corrective_action: 'Re-cleaned, re-swabbed 40 RLU', batch_id: pb.id });
    check('record food safety check (FS-…)', fsr.status === 201 && /^FS-/.test(fsr.body.rec_no), fsr.body);
    check('cannot verify your own record', (await call('POST', '/food-safety/' + fsr.body.id + '/verify')).status === 409);
    const agrTok = (await call('POST', '/auth/login', { username: 'agronomist', password: PW })).body.token;
    check('second person verifies', (await call('POST', '/food-safety/' + fsr.body.id + '/verify', {}, agrTok)).status === 200);
    check('verified record is locked', (await call('PUT', '/food-safety/' + fsr.body.id, { notes: 'x' })).status === 409);
    const fss = (await call('GET', '/food-safety/summary?days=30')).body;
    check('food safety summary with cold-chain compliance', fss.total > 0 && fss.fails >= 1 && fss.by_type.length > 0 && fss.cold_chain.readings > 0, fss);
    check('viewer cannot record food safety', (await call('POST', '/food-safety', { record_type: 'hygiene' }, viewer.body.token)).status === 403);
    // ---- greenhouse layout, plantings, crop work, history, rotation (SRS 3.1, 3.2)
    const gx = String(Date.now() % 100000);
    check('zone that runs past the greenhouse end refused', (await call('POST', '/zones', { greenhouse_id: 1, code: 'ZX-' + gx, name: 'Too long', zone_type: 'production', area_m2: 200, x_m: 79, y_m: 0, length_m: 5, width_m: 40 })).status === 400);
    const sz = await call('POST', '/zones', { greenhouse_id: 1, code: 'ZS-' + gx, name: 'Smoke soil zone', zone_type: 'production', area_m2: 200, x_m: 75, y_m: 0, length_m: 5, width_m: 40 });
    check('zone placed on the floor plan', sz.status === 201, sz.body);
    const gen = await call('POST', '/zones/' + sz.body.id + '/beds/generate', { pitch_m: 2, bed_width_m: 1, margin_m: 1, bed_type: 'bed', substrate: 'Soil', plants_per_m: 4, prefix: 'S' + gx + '-' });
    check('generate beds across the zone', gen.status === 200 && gen.body.created === 2, gen.body);
    check('generating again is refused', (await call('POST', '/zones/' + sz.body.id + '/beds/generate', {})).status === 409);
    const [bed1, bed2] = gen.body.ids;
    const tom = (await call('GET', '/crops?search=Tomato&pageSize=5')).body.rows.filter(function (c) { return c.name_en === 'Tomato'; })[0];
    const pep = (await call('GET', '/crops?search=Pepper&pageSize=5')).body.rows.filter(function (c) { return c.name_en === 'Pepper'; })[0];
    check('crop families and rotation gaps set', tom && tom.family === 'Solanaceae' && Number(tom.rotation_gap_days) === 365 && pep && pep.family === 'Solanaceae', [tom, pep]);
    const cb1 = await call('POST', '/batches', { crop_id: tom.id, greenhouse_id: 1, zone_id: sz.body.id, start_date: fxDay(-60), quantity: 300, unit: 'plants', area_m2: 80 });
    const cb2 = await call('POST', '/batches', { crop_id: pep.id, greenhouse_id: 1, zone_id: sz.body.id, start_date: fxDay(-5), quantity: 150, unit: 'plants', area_m2: 40 });
    check('planting before the batch start refused', (await call('POST', '/batches/' + cb1.body.id + '/plant', { bed_ids: [bed1, bed2], planted_on: fxDay(-70) })).status === 400);
    const pl1 = await call('POST', '/batches/' + cb1.body.id + '/plant', { bed_ids: [bed1, bed2], planted_on: fxDay(-55), plants: 300 });
    check('plant a batch in two beds', pl1.status === 200 && pl1.body.ids.length === 2 && pl1.body.warnings.length === 0, pl1.body);
    check('an occupied bed cannot take another batch', (await call('POST', '/batches/' + cb2.body.id + '/plant', { bed_ids: [bed1] })).status === 409);
    check('viewer cannot plant', (await call('POST', '/batches/' + cb2.body.id + '/plant', { bed_ids: [bed1] }, viewer.body.token)).status === 403);
    const lay = (await call('GET', '/greenhouses/1/layout')).body;
    const lb1 = lay.beds.filter(function (b) { return b.id === bed1; })[0];
    check('layout shows the bed occupied by the batch', lb1 && lb1.plantings.length === 1 && lb1.plantings[0].batch_id === cb1.body.id && lb1.plantings[0].plants === 150 && lay.summary.occupied >= 2, lb1);
    check('bed with a crop cannot go out of service', (await call('PUT', '/growing-beds/' + bed2, { status: 'out_of_service' })).status === 400);
    check('bed with plantings cannot be deleted', (await call('DELETE', '/growing-beds/' + bed1)).status === 409);
    const pls = (await call('GET', '/plantings?batch_id=' + cb1.body.id)).body.rows;
    check('end planting before it started refused', (await call('POST', '/plantings/' + pls[0].id + '/remove', { removed_on: fxDay(-60), reason: 'harvested' })).status === 400);
    for (const p of pls) await call('POST', '/plantings/' + p.id + '/remove', { removed_on: fxDay(-10), reason: 'harvested' });
    check('plantings ended', (await call('GET', '/plantings?batch_id=' + cb1.body.id + '&active=1')).body.rows.length === 0);
    const pl2 = await call('POST', '/batches/' + cb2.body.id + '/plant', { bed_ids: [bed1], planted_on: fxDay(-4) });
    check('same family in the same soil bed within the gap: rotation warning', pl2.status === 200 && pl2.body.warnings.length === 1 && pl2.body.warnings[0].family === 'Solanaceae' && pl2.body.warnings[0].allowed_from === fxDay(355), pl2.body.warnings);
    const lettuce = (await call('GET', '/crops?search=Lettuce&pageSize=5')).body.rows[0];
    check('another family: no rotation warning', (await call('GET', '/rotation/check?crop_id=' + lettuce.id + '&bed_ids=' + bed1)).body.warnings.length === 0);
    await call('PUT', '/growing-beds/' + bed2, { substrate: 'Rockwool slabs' });
    check('beds in substrate are not checked for rotation', (await call('GET', '/rotation/check?crop_id=' + pep.id + '&bed_ids=' + bed2)).body.warnings.length === 0);
    check('transplant before the current planting refused', (await call('POST', '/batches/' + cb2.body.id + '/plant', { method: 'transplanting', bed_ids: [bed2], planted_on: fxDay(-5) })).status === 400);
    const tp = await call('POST', '/batches/' + cb2.body.id + '/plant', { method: 'transplanting', bed_ids: [bed2], planted_on: fxDay(-1), plants: 140 });
    const tpr = (await call('GET', '/plantings?batch_id=' + cb2.body.id)).body.rows;
    check('transplant closes the old bed and opens the new one', tp.status === 200 && tpr.length === 2 && tpr.some(function (p) { return p.bed_id === bed1 && p.removal_reason === 'transplanted'; }) && tpr.some(function (p) { return p.bed_id === bed2 && !p.removed_on && p.from_bed_id === bed1 && p.method === 'transplanting'; }), tpr);
    check('crop work before the batch start refused', (await call('POST', '/crop-activities', { batch_id: cb2.body.id, activity_type: 'pruning', performed_on: fxDay(-30) })).status === 400);
    check('crop work in a bed the batch never used refused', (await call('POST', '/crop-activities', { batch_id: cb2.body.id, activity_type: 'pruning', performed_on: fxDay(0), bed_id: lay.beds.filter(function (b) { return b.id !== bed1 && b.id !== bed2; })[0].id })).status === 400);
    const ca = await call('POST', '/crop-activities', { batch_id: cb2.body.id, activity_type: 'pruning', performed_on: fxDay(0), bed_id: bed2, plants_count: 140, labour_hours: 1.5, notes: 'Side shoots removed' });
    check('record crop work', ca.status === 201, ca.body);
    check('edit crop work', (await call('PUT', '/crop-activities/' + ca.body.id, { labour_hours: 2 })).status === 200);
    const ctr = (await call('GET', '/batches/' + cb2.body.id + '/trace')).body;
    check('batch trace: beds, crop work and their events', ctr.plantings.length === 2 && ctr.activities.length === 1 && Number(ctr.activities[0].labour_hours) === 2 && ctr.events.some(function (e) { return e.stage === 'transplanting'; }) && ctr.events.some(function (e) { return /Crop work: pruning/.test(e.description); }) && ctr.batch.zone_id === sz.body.id, ctr.plantings);
    check('logbook entry in the future refused', (await call('POST', '/greenhouse-log', { greenhouse_id: 1, entry_date: fxDay(3), entry_type: 'repair', title: 'x' })).status === 400);
    const gl = await call('POST', '/greenhouse-log', { greenhouse_id: 1, entry_date: fxDay(0), entry_type: 'repair', title: 'Smoke: vent rack repaired', cost: 350 });
    check('logbook entry', gl.status === 201, gl.body);
    const tl = (await call('GET', '/greenhouses/1/timeline?from=' + fxDay(-90))).body;
    check('greenhouse history merges logbook, plantings and crop work', tl.rows.some(function (x) { return x.type === 'log' && x.title === 'Smoke: vent rack repaired'; }) && tl.rows.some(function (x) { return x.type === 'planting' && x.kind === 'transplanting'; }) && tl.rows.some(function (x) { return x.type === 'activity'; }) && tl.counts.log >= 1, tl.counts);
    const sq = (await call('GET', '/cultivation/succession?greenhouse_id=1')).body;
    check('succession by bed shows the rotation conflict', sq.by === 'bed' && sq.conflicts.some(function (c) { return c.ref === cb2.body.batch_no && c.previous_ref === cb1.body.batch_no; }), sq.conflicts.length);
    const perf = (await call('GET', '/crops/performance')).body;
    check('crop performance by crop and variety', perf.rows.length > 0 && perf.rows.every(function (r) { return typeof r.batches === 'number'; }), perf.rows[0]);
    const lib = (await call('GET', '/crops/library')).body.rows;
    check('crop library covers vegetables, fruits, herbs, flowers, ornamentals and specialty crops', ['vegetables', 'fruits', 'herbs', 'flowers', 'ornamentals', 'specialty'].every(function (c) { return lib.some(function (x) { return x.category === c; }); }) && lib.some(function (x) { return x.name_en === 'Tomato' && x.in_use; }));
    const imp = await call('POST', '/crops/library/import', { keys: ['okra', 'tomato'] });
    check('import from the library (existing names skipped)', imp.status === 200 && imp.body.created === 1 && imp.body.skipped.indexOf('Tomato') >= 0, imp.body);
    const okra = (await call('GET', '/crops?search=Okra')).body.rows[0];
    check('imported crop carries family, ranges and a review note', okra && okra.family === 'Malvaceae' && Number(okra.temp_min) === 22 && /agronomist/.test(okra.notes), okra);
    check('viewer cannot import crops', (await call('POST', '/crops/library/import', { keys: ['basil'] }, viewer.body.token)).status === 403);
  }
  {
    // Package E: climate strategy, irrigation performance, fertilizer composition, solution prep, analyses, efficiency, substrate and root zone
    const nw = require('../src/cps/targets').nightWeight; const st = { day_start_h: 6, night_start_h: 19, ramp_min: 60 };
    check('day/night strategy ramps between periods', nw(5, st) === 1 && nw(6.5, st) === 0.5 && nw(12, st) === 0 && nw(19.5, st) === 0.5 && nw(23, st) === 1 && nw(2, { day_start_h: 20, night_start_h: 8, ramp_min: 0 }) === 0);
    const tg = (await call('GET', '/climate-targets')).body.rows;
    check('active targets carry the day/night period', tg.length > 0 && tg.every(function (t) { return ['day', 'night', 'transition'].indexOf(t.period) >= 0 && t.strategy; }), tg[0] && tg[0].strategy);
    const cs = (await call('GET', '/climate-strategies')).body.rows[0];
    check('strategy rejects day and night starting together', (await call('PUT', '/climate-strategies/' + cs.id, { day_start_h: 7, night_start_h: 7 })).status === 400);
    check('strategy saved', (await call('PUT', '/climate-strategies/' + cs.id, { night_temp_offset: -4 })).status === 200);
    check('viewer cannot change the climate strategy', (await call('PUT', '/climate-strategies/' + cs.id, { night_temp_offset: -2 }, viewer.body.token)).status === 403);
    const zn = (await call('GET', '/zones?greenhouse_id=1')).body.rows.filter(function (z) { return z.zone_type === 'production'; })[0];
    check('zone irrigation method must be from the list', (await call('PUT', '/zones/' + zn.id, { irrigation_method: 'flood' })).status === 400 && (await call('PUT', '/zones/' + zn.id, { irrigation_method: 'drip' })).status === 200);
    const ip = (await call('GET', '/irrigation-performance')).body;
    check('irrigation performance per zone with abnormal runs flagged', ip.rows.length > 0 && ip.rows.every(function (r) { return r.runs >= r.completed + r.aborted + r.skipped; }) && ip.abnormal.some(function (a) { return a.deviation_pct > ip.tolerance_pct; }), ip.abnormal.slice(0, 2));
    check('irrigation performance rejects from after to', (await call('GET', '/irrigation-performance?from=2026-05-01&to=2026-04-01')).status === 400);
    const fz = (await call('GET', '/fertigation/fertilizers')).body.rows;
    const mgs = fz.filter(function (f) { return f.code === 'FERT-MGS'; })[0]; const cn = fz.filter(function (f) { return f.code === 'FERT-CN'; })[0];
    check('fertilizer compositions seeded for known products', mgs && mgs.mg === 9.9 && mgs.s === 13 && cn && cn.ca === 19, mgs);
    check('composition above 100 % rejected', (await call('PUT', '/fertigation/fertilizers/' + mgs.id + '/composition', { n_no3: 60, k: 50 })).status === 400);
    const hno3 = fz.filter(function (f) { return f.unit === 'L'; })[0];
    check('liquid fertilizer needs a density', !hno3 || (await call('PUT', '/fertigation/fertilizers/' + hno3.id + '/composition', { n_no3: 8.4 })).status === 400);
    const recs = (await call('GET', '/fertigation/recipes')).body; const rec = (recs.rows || recs).filter(function (x) { return x.code === 'DEMO-TOM-FRUIT'; })[0];
    const ra = (await call('GET', '/fertigation/recipe-analysis/' + rec.id)).body;
    check('recipe nutrient content in mg/L of supply', ra.n_total > 150 && ra.n_total < 300 && ra.ppm.k > 200 && ra.ppm.ca > 120 && ra.ppm.mg > 30 && ra.warnings.length === 0, { n: ra.n_total, ppm: ra.ppm, w: ra.warnings });
    const bad1 = await call('POST', '/fertigation/recipes', { code: 'SMK-BADMIX', name: 'Smoke incompatible', target_ec: 2, target_ph: 5.8, items: [{ tank: 'A', material_id: cn.id, amount_per_l: 50 }, { tank: 'A', material_id: mgs.id, amount_per_l: 30 }] });
    const ba = (await call('GET', '/fertigation/recipe-analysis/' + bad1.body.id)).body;
    check('calcium with sulfate in one tank warned', bad1.status === 201 && ba.warnings.some(function (w) { return w.tank === 'A' && /FERT-CN/.test(w.message) && /FERT-MGS/.test(w.message); }), ba.warnings);
    await call('DELETE', '/fertigation/recipes/' + bad1.body.id);
    const plan = (await call('GET', '/fertigation/mix-plan?recipe_id=' + rec.id + '&tank=A&volume_l=500')).body.rows;
    const pcn = plan.filter(function (x) { return x.code === 'FERT-CN'; })[0];
    check('mix plan scales the recipe to the tank volume', pcn && pcn.quantity === 45 && pcn.lots.length > 0, pcn);
    const before = Number((await call('GET', '/materials/' + cn.id)).body.current_stock);
    const mx = await call('POST', '/fertigation/mixes', { recipe_id: rec.id, tank: 'A', volume_l: 500, stock_ec: 95, lines: [{ material_id: cn.id, lot_no: pcn.lots[0].lot_no }] });
    const mxd = (await call('GET', '/fertigation/mixes/' + mx.body.id)).body;
    check('stock solution preparation recorded with lots', mx.status === 201 && /^FM-\d{4}-\d{4}$/.test(mx.body.mix_no) && mxd.lines.length === plan.length && mxd.lines.some(function (l) { return l.material_id === cn.id && l.lot_no === pcn.lots[0].lot_no && Number(l.quantity) === 45; }), mxd);
    check('preparing stock does not book stock twice', Number((await call('GET', '/materials/' + cn.id)).body.current_stock) === before);
    check('mixing a tank the recipe does not use rejected', (await call('POST', '/fertigation/mixes', { recipe_id: rec.id, tank: 'acid', volume_l: 10, mixed_at: '2099-01-01 08:00' })).status === 400);
    check('viewer cannot record a mix', (await call('POST', '/fertigation/mixes', { recipe_id: rec.id, tank: 'A', volume_l: 100 }, viewer.body.token)).status === 403);
    const ev0 = (await call('GET', '/events?category=fertigation&limit=1')).body; const lastEv = (ev0.rows || ev0)[0];
    const na = await call('POST', '/nutrient-analyses', { sampled_on: today, sample_type: 'supply', greenhouse_id: 2, recipe_id: rec.id, ec: 2.9, ph: 5.9, n_no3: 200, k: 150, ca: 170, mg: 50, p: 45 });
    check('nutrient analysis flags a deficiency against the recipe', na.status === 201 && /^NA-/.test(na.body.analysis_no) && na.body.flags.some(function (f) { return f.el === 'k' && f.level === 'low'; }) && !na.body.flags.some(function (f) { return f.el === 'ca'; }), na.body);
    const ev1 = (await call('GET', '/events?category=fertigation&limit=20')).body;
    check('deficiency raises an alert', (ev1.rows || ev1).some(function (e) { return (!lastEv || e.id > lastEv.id) && /deficiency/i.test(e.message_en) && e.message_en.indexOf(na.body.analysis_no) >= 0; }));
    const nw2 = await call('POST', '/nutrient-analyses', { sampled_on: today, sample_type: 'water', na: 80, cl: 40, ec: 0.6 });
    check('source water sodium flagged', nw2.status === 201 && nw2.body.flags.some(function (f) { return f.el === 'na'; }) && !nw2.body.flags.some(function (f) { return f.el === 'cl'; }), nw2.body);
    check('analysis in the future rejected', (await call('POST', '/nutrient-analyses', { sampled_on: '2099-01-01', sample_type: 'water' })).status === 400);
    check('drain sample needs its greenhouse', (await call('POST', '/nutrient-analyses', { sampled_on: today, sample_type: 'drain' })).status === 400);
    check('analysis corrected and re-evaluated', (await call('PUT', '/nutrient-analyses/' + na.body.id, { k: 280 })).body.flags.length === 0);
    const eff = (await call('GET', '/fertigation/efficiency')).body;
    check('nutrient- and water-use efficiency per greenhouse', eff.rows.length >= 4 && eff.rows.some(function (r) { return r.n_kg > 0 && r.yield_per_kg_n > 0 && r.water_l_per_kg > 0; }), eff.rows[1]);
    const rz1 = await call('POST', '/root-zone-checks', { greenhouse_id: 1, zone_id: zn.id, supply_ml: 200, drain_ml: 20, supply_ec: 2.5, drain_ec: 4.4, supply_ph: 5.8, drain_ph: 6.0 });
    check('drain check computes drain % and flags salinity', rz1.status === 201 && rz1.body.drain_pct === 10 && rz1.body.ec_rise === 1.9 && ['drain_low', 'salinity'].every(function (k) { return rz1.body.flags.some(function (f) { return f.key === k; }); }), rz1.body);
    check('drain cannot exceed supply', (await call('POST', '/root-zone-checks', { greenhouse_id: 1, supply_ml: 100, drain_ml: 150 })).status === 400);
    check('zone must be in the greenhouse', (await call('POST', '/root-zone-checks', { greenhouse_id: 2, zone_id: zn.id, supply_ml: 100, drain_ml: 30 })).status === 400);
    const ov = (await call('GET', '/substrate/overview?greenhouse_id=1')).body;
    const oz = ov.zones.filter(function (z) { return z.zone_id === zn.id; })[0];
    check('root zone overview per zone with latest check and media', oz && oz.last_check && oz.last_check.id === rz1.body.id && oz.media.length > 0 && oz.beds > 0, oz && { media: oz.media, last: oz.last_check && oz.last_check.id });
    check('overdue substrate listed for replacement', ov.due.some(function (b) { return b.overdue && b.age_days >= b.lifespan_days; }), ov.due.slice(0, 2));
    const stt = await call('POST', '/soil-tests', { sampled_on: today, greenhouse_id: 1, ph: 8.1, ec_e: 4.2, om_pct: 1.5, p_mg_kg: 10, k_mg_kg: 150 });
    check('soil test flags alkalinity, salinity, low OM and P', stt.status === 201 && /^ST-/.test(stt.body.test_no) && ['alkaline', 'saline', 'low_om', 'low_p'].every(function (k) { return stt.body.flags.some(function (f) { return f.key === k; }); }) && !stt.body.flags.some(function (f) { return f.key === 'low_k'; }), stt.body);
    check('soil pH above 14 rejected', (await call('POST', '/soil-tests', { sampled_on: today, greenhouse_id: 1, ph: 15 })).status === 400);
    check('viewer cannot record a soil test', (await call('POST', '/soil-tests', { sampled_on: today, greenhouse_id: 1 }, viewer.body.token)).status === 403);
    const types = (await call('GET', '/substrate-types')).body.rows; const rw = types.filter(function (t) { return t.code === 'ROCKWOOL'; })[0];
    check('substrate porosities cannot exceed 100 %', (await call('POST', '/substrate-types', { code: 'SMK-X', name: 'x', kind: 'other', whc_pct: 70, afp_pct: 40 })).status === 400);
    const busyBed = ov.beds.filter(function (b) { return b.status === 'active'; })[0];
    const allBeds = (await call('GET', '/growing-beds?greenhouse_id=1&limit=200')).body.rows;
    const freeBed = allBeds.filter(function (b) { return !b.current_batch_no && b.status === 'active'; })[0]; const heldBed = allBeds.filter(function (b) { return b.current_batch_no; })[0];
    check('substrate of a planted bed cannot be replaced', !heldBed || (await call('POST', '/substrate/changes', { bed_ids: [heldBed.id], new_type_id: rw.id })).status === 409);
    const chg = freeBed ? await call('POST', '/substrate/changes', { bed_ids: [freeBed.id], new_type_id: rw.id, reason: 'end_of_life', cost: 120 }) : { status: 0 };
    const fb = freeBed ? (await call('GET', '/growing-beds/' + freeBed.id)).body : null;
    check('substrate replacement updates the bed and its history', chg.status === 200 && fb.substrate_type_id === rw.id && String(fb.substrate_installed_on).slice(0, 10) === today && (await call('GET', '/substrate/changes?bed_id=' + freeBed.id)).body.rows[0].new_type_id === rw.id, { chg: chg.body, busy: busyBed && busyBed.code });
    check('viewer cannot replace substrate', (await call('POST', '/substrate/changes', { bed_ids: [1], new_type_id: rw.id }, viewer.body.token)).status === 403);
  }
  {
    // Package F: energy by end use, solar and battery, peak demand, cost allocation, efficiency and forecast
    const con = (await call('GET', '/energy/consumption')).body;
    const sumUse = con.by_use.reduce(function (s, u) { return s + u.kwh; }, 0);
    check('energy consumption by end use adds up', con.total_kwh > 0 && Math.abs(sumUse - con.total_kwh) < 1 && con.by_use.some(function (u) { return u.end_use === 'heating' && u.kwh > 0; }) && con.daily.length > 0 && con.profile.length === 24, con.by_use);
    check('consumption per greenhouse with kWh/m²', con.by_greenhouse.length >= 4 && con.by_greenhouse.every(function (g) { return g.kwh > 0 && g.kwh_m2 > 0; }), con.by_greenhouse[0]);
    check('energy period validated', (await call('GET', '/energy/consumption?from=2026-05-02&to=2026-05-01')).status === 400);
    const site = (await call('GET', '/energy/site')).body; const t = site.totals;
    check('solar generation and battery on the site', site.solar.length >= 1 && site.batteries.length >= 1 && t.pv_kwh > 0 && t.discharge_kwh > 0 && t.self_sufficiency_pct > 0 && t.self_sufficiency_pct < 100, t);
    const bad = site.hourly.filter(function (h) { return Math.abs(h.pv_kwh + h.import_kwh + h.discharge_kwh - h.charge_kwh - h.export_kwh - h.load_kwh) > 0.05; });
    check('hourly balance: load = solar + import + discharge - charge - export', site.hourly.length > 24 && !bad.length, bad[0]);
    const bat = site.batteries[0];
    check('battery stays between its minimum and 95 %', site.hourly.every(function (h) { return h.soc_pct === null || (h.soc_pct >= Number(bat.min_soc_pct) - 0.2 && h.soc_pct <= 95.2); }));
    check('no solar at night', site.hourly.filter(function (h) { const hr = Number(h.hour.slice(11, 13)); return hr < 5 || hr >= 19; }).every(function (h) { return h.pv_kwh === 0; }));
    const pk = (await call('GET', '/energy/peaks')).body;
    check('peak demand per month with demand charge', pk.months.length > 0 && pk.months.every(function (m) { return m.peak_import_kw > 0 && m.demand_charge > 0; }) && pk.top.length > 0 && pk.top[0].peak_import_kw >= pk.top[pk.top.length - 1].peak_import_kw && pk.top[0].greenhouses.length > 0, pk.months);
    const al = (await call('GET', '/energy/allocation')).body;
    const siteCost = site.daily.slice(-30).reduce(function (s, d) { return s + d.cost; }, 0);
    const ghEnergy = al.rows.reduce(function (s, g) { return s + g.energy_cost; }, 0);
    check('energy cost allocated to greenhouses matches the site cost', al.rows.length >= 4 && Math.abs(ghEnergy - siteCost) / siteCost < 0.02 && al.rows.every(function (g) { return g.demand_cost >= 0; }), { gh: ghEnergy, site: siteCost });
    check('batches carry greenhouse energy cost by bed area and days', al.batches.length > 0 && Math.abs(al.batch_cost + al.unallocated_cost - al.total_cost) < 0.05 && al.batch_cost > 0 && al.batch_cost <= al.total_cost + 0.01, { b: al.batch_cost, u: al.unallocated_cost, t: al.total_cost });
    const ef = (await call('GET', '/energy/efficiency')).body;
    check('energy efficiency per greenhouse (kWh/m², kWh/kg, heating per degree-day)', ef.rows.length >= 4 && ef.rows.every(function (r) { return r.kwh_m2 > 0 && r.hdd > 0 && r.heat_kwh_per_hdd > 0; }) && ef.best.kwh_per_kg, ef.rows[0]);
    const fc = (await call('GET', '/energy/forecast?days=7')).body;
    check('consumption forecast with a backtest', fc.enough && fc.forecast.length === 7 && fc.forecast.every(function (d) { return d.kwh > 0 && d.low < d.kwh && d.high > d.kwh; }) && fc.model.mape_14d_pct !== null && fc.model.kwh_per_hdd > 0, fc.model);
    check('forecast horizon limited', (await call('GET', '/energy/forecast?days=40')).status === 400);
    check('solar array tilt validated', (await call('POST', '/solar-systems', { code: 'SMK-PV', name: 'x', site_id: site.site.id, capacity_kwp: 10, tilt_deg: 120 })).status === 400);
    const pv2 = await call('POST', '/solar-systems', { code: 'SMK-PV', name: 'Smoke array', site_id: site.site.id, capacity_kwp: 10, tilt_deg: 25 });
    check('solar array added', pv2.status === 201);
    await call('DELETE', '/solar-systems/' + pv2.body.id);
    check('battery minimum state of charge validated', (await call('POST', '/battery-systems', { code: 'SMK-B', name: 'x', site_id: site.site.id, capacity_kwh: 10, max_power_kw: 5, min_soc_pct: 95 })).status === 400);
    check('viewer cannot add a battery', (await call('POST', '/battery-systems', { code: 'SMK-B', name: 'x', site_id: site.site.id, capacity_kwh: 10, max_power_kw: 5 }, viewer.body.token)).status === 403);
    check('energy settings validated', (await call('PUT', '/settings', { 'energy.peak_limit_kw': '-5' })).status === 400 && (await call('PUT', '/settings', { 'energy.battery_grid_charge': 'maybe' })).status === 400 && (await call('PUT', '/settings', { 'energy.demand_charge_per_kw': '30' })).status === 200 && (await call('PUT', '/settings', { 'energy.demand_charge_per_kw': '32' })).status === 200);
    check('root-zone limits settable', (await call('PUT', '/settings', { 'substrate.drain_min_pct': '25' })).status === 200 && (await call('GET', '/root-zone-checks')).body.limits.drain_min === 25 && (await call('PUT', '/settings', { 'substrate.drain_min_pct': '20' })).status === 200);
  }
  // ---------------- Package G: executive dashboard, greenhouse performance, labour productivity, reports (SRS 3.19, 9.1, 10.2) ----------------
  {
    const ex = (await call('GET', '/dashboard/executive')).body;
    check('executive dashboard totals', ex.totals && ex.totals.greenhouses >= 1 && ex.totals.farms >= 1 && typeof ex.totals.active_cycles === 'number', ex.totals);
    check('executive dashboard parts', Array.isArray(ex.climate) && ex.water.days.length === 14 && ex.water.water_m3.length === 14 && ex.equipment.devices.length > 0 && ex.production.orders.length > 0, Object.keys(ex || {}));
    check('executive harvest forecast covers 6 weeks', ex.forecast && ex.forecast.weeks.length === 6, ex.forecast);
    check('executive dashboard shows finance and energy to admin', ex.finance && typeof ex.finance.revenue === 'number' && ex.energy && typeof ex.energy.month_kwh === 'number');
    const vtG = (await call('POST', '/auth/login', { username: 'viewer', password: PW })).body.token;
    const agG = (await call('POST', '/auth/login', { username: 'agronomist', password: PW })).body.token;
    const exv = (await call('GET', '/dashboard/executive', null, vtG)).body;
    check('executive dashboard leaves finance out without finance permission', exv.totals && exv.finance === null && exv.health !== undefined, exv.finance);

    const from = new Date(Date.now() - 29 * 864e5).toISOString().slice(0, 10), to = new Date().toISOString().slice(0, 10);
    const gp = (await call('GET', '/analytics/greenhouses?days=30')).body;
    check('greenhouse performance rows with a 0-100 score', gp.rows && gp.rows.length >= 1 && gp.rows.every(function (r) { return r.score === null || (r.score >= 0 && r.score <= 100); }), gp.rows && gp.rows[0]);
    const prv = (await call('POST', '/report-templates/preview', { definition: { dataset: 'harvests', measures: [{ col: 'quantity_kg', agg: 'sum' }] }, period_start: gp.period.from, period_end: gp.period.to })).body;
    const hvKg = prv.rows && prv.rows[0] ? Number(prv.rows[0]['Total Quantity (kg)'] || 0) : -1;
    const gpKg = gp.rows.reduce(function (s, r) { return s + r.harvest_kg; }, 0);
    check('greenhouse performance harvest equals the custom report total', Math.abs(gpKg - hvKg) < 1, { gp: gpKg, custom: hvKg });
    const lb = (await call('GET', '/analytics/labor?days=30')).body;
    check('labour productivity totals add up', lb.kpis && Math.abs(lb.rows.reduce(function (s, r) { return s + r.attendance_h; }, 0) - lb.kpis.attendance_h) < 1 && lb.rows.every(function (r) { return r.utilisation_pct === null || r.utilisation_pct <= 100; }), lb.kpis);

    // standard reports, including the new types, in every format
    const types = (await call('GET', '/reports')).body.types;
    check('report types include summary, greenhouse, water, energy, labour, financial', ['summary', 'greenhouse', 'water', 'energy', 'labor', 'financial'].every(function (k) { return types.some(function (t) { return t.key === k && t.allowed; }); }), types.map(function (t) { return t.key; }));
    let allOk = true; const bad = [];
    for (const t of ['summary', 'production', 'greenhouse', 'environmental', 'water', 'energy', 'equipment', 'quality', 'inventory', 'labor', 'cost', 'financial', 'traceability']) {
      const g = await call('POST', '/reports', { report_type: t, period_start: from, period_end: to, format: 'xlsx', language: 'en' });
      if (g.status !== 201) { allOk = false; bad.push(t + ':' + g.status + ':' + JSON.stringify(g.body).slice(0, 120)); }
    }
    check('every report type generates', allOk, bad);
    const sj = await call('POST', '/reports', { report_type: 'summary', period_start: from, period_end: to, format: 'json', language: 'en' });
    const sp = sj.status === 201 ? (await call('GET', '/reports/' + sj.body.id + '/preview')).body : {};
    check('period summary is written with findings', sp.sheets && sp.sheets.Findings && sp.sheets.Findings.length >= 4 && sp.sheets.Method, sp.sheets && Object.keys(sp.sheets));
    const sz = await call('POST', '/reports', { report_type: 'summary', period_start: from, period_end: to, format: 'json', language: 'zh' });
    const szp = sz.status === 201 ? (await call('GET', '/reports/' + sz.body.id + '/preview')).body : {};
    check('period summary in Chinese', szp.sheets && szp.sheets['发现'] && szp.sheets['发现'].length >= 4, szp.sheets && Object.keys(szp.sheets));
    const xr = await call('POST', '/reports', { report_type: 'energy', period_start: from, period_end: to, format: 'xml' });
    const xd = xr.status === 201 ? await call('GET', '/reports/' + xr.body.id + '/download') : { body: '' };
    check('XML export', xr.status === 201 && String(xd.body).indexOf('<?xml') === 0 && String(xd.body).indexOf('<sheet name="EndUse">') > 0, String(xd.body).slice(0, 80));
    const jd = await call('GET', '/reports/' + sj.body.id + '/download');
    check('JSON export', jd.body && jd.body.sheets && Array.isArray(jd.body.sheets.Findings), typeof jd.body);
    check('unknown export format rejected', (await call('POST', '/reports', { report_type: 'production', period_start: from, period_end: to, format: 'docx' })).status === 400);
    check('financial report needs finance permission', (await call('POST', '/reports', { report_type: 'financial', period_start: from, period_end: to }, agG)).status === 403);

    // custom report templates
    const dsA = (await call('GET', '/reports/datasets')).body.datasets.map(function (d) { return d.key; });
    const dsV = (await call('GET', '/reports/datasets', null, vtG)).body.datasets.map(function (d) { return d.key; });
    check('datasets follow permissions', dsA.indexOf('invoices') >= 0 && dsV.indexOf('invoices') < 0 && dsV.indexOf('harvests') >= 0, { admin: dsA, viewer: dsV });
    check('template with an unknown column rejected', (await call('POST', '/report-templates', { name: 'Bad', definition: { dataset: 'harvests', columns: ['quantity_kg', 'h.quantity_kg; DROP TABLE users'] } })).status === 400);
    check('sum of a text column rejected', (await call('POST', '/report-templates', { name: 'Bad', definition: { dataset: 'harvests', measures: [{ col: 'crop', agg: 'sum' }] } })).status === 400);
    check('unknown filter operator rejected', (await call('POST', '/report-templates', { name: 'Bad', definition: { dataset: 'harvests', columns: ['crop'], filters: { conditions: [{ col: 'crop', op: 'or 1=1', value: 'x' }] } } })).status === 400);
    check('filter value is a bound parameter', (await call('POST', '/report-templates/preview', { definition: { dataset: 'harvests', columns: ['crop'], filters: { conditions: [{ col: 'crop', op: 'eq', value: "x' OR '1'='1" }] } }, period_start: from, period_end: to })).body.rows.length === 0);
    check('dataset needs its permission', (await call('POST', '/report-templates', { name: 'Inv', definition: { dataset: 'invoices', columns: ['inv_no'] } }, agG)).status === 403);
    const tpl = await call('POST', '/report-templates', { name: 'Smoke energy by end use', definition: { dataset: 'energy', group_by: [{ col: 'end_use' }], measures: [{ col: 'kwh', agg: 'sum' }], sort: { col: 'sum_kwh', dir: 'desc' } }, format: 'csv', schedule: 'none' });
    check('create custom report template', tpl.status === 201, tpl.body);
    const tp = (await call('POST', '/report-templates/preview', { definition: { dataset: 'energy', group_by: [{ col: 'end_use' }], measures: [{ col: 'kwh', agg: 'sum' }], sort: { col: 'sum_kwh', dir: 'desc' } }, period_start: from, period_end: to })).body;
    const vals = (tp.rows || []).map(function (r) { return r['Total kWh']; });
    check('grouped preview sorted by total', vals.length >= 3 && vals.every(function (v, i) { return i === 0 || vals[i - 1] >= v; }), tp.rows);
    const run = await call('POST', '/report-templates/' + tpl.body.id + '/run', { period_start: from, period_end: to });
    check('run a template writes a report', run.status === 201 && (await call('GET', '/reports?template_id=' + tpl.body.id)).body.rows.length === 1, run.body);
    const wk = await call('PUT', '/report-templates/' + tpl.body.id, { name: 'Smoke energy by end use', definition: { dataset: 'energy', group_by: [{ col: 'day', grain: 'week' }], measures: [{ col: 'kwh', agg: 'sum' }] }, format: 'xlsx', schedule: 'weekly' });
    const tl = (await call('GET', '/report-templates')).body.rows.filter(function (t) { return t.id === tpl.body.id; })[0];
    const np = tl && tl.next_period;
    check('weekly schedule covers the last Monday-Sunday', wk.status === 200 && np && new Date(np.from + 'T12:00:00').getDay() === 1 && new Date(np.to + 'T12:00:00').getDay() === 0 && Math.round((new Date(np.to) - new Date(np.from)) / 864e5) === 6, np);
    check('group by week only on dates', (await call('PUT', '/report-templates/' + tpl.body.id, { name: 'x', definition: { dataset: 'energy', group_by: [{ col: 'end_use', grain: 'week' }], measures: [{ col: 'kwh', agg: 'sum' }] } })).status === 400);
    check('delete template keeps its reports', (await call('DELETE', '/report-templates/' + tpl.body.id)).status === 200 && (await call('GET', '/reports/' + run.body.id + '/preview')).status === 200);
    check('viewer cannot create templates', (await call('POST', '/report-templates', { name: 'V', definition: { dataset: 'harvests', columns: ['crop'] } }, vtG)).status === 403);
  }
  // ---------------- Package H: platform: API reference, metrics, WebSocket, settings history, sensor health (SRS 8.1, 8.5, 10.1, IOT-011) ----------------
  {
    const vtH = (await call('POST', '/auth/login', { username: 'viewer', password: PW })).body.token;
    const mgH = (await call('POST', '/auth/login', { username: 'manager', password: PW })).body.token;
    const oa = (await call('GET', '/openapi.json')).body;
    const opCount = oa && oa.paths ? Object.keys(oa.paths).reduce(function (s, p) { return s + Object.keys(oa.paths[p]).length; }, 0) : 0;
    check('API reference: OpenAPI 3 with every route', oa.openapi === '3.0.3' && opCount === oa['x-operations'] && opCount > 600 && Object.keys(oa.paths).every(function (p) { return p.indexOf('/api/') === 0; }), { ops: opCount });
    const ch = oa.paths['/api/settings/changes/{id}/rollback'] || {};
    check('API reference: path parameters, permission and summary', ch.post && ch.post['x-permission'] === 'settings:write' && ch.post.parameters[0].name === 'id' && ch.get['x-permission'] === 'settings:read' && ch.post.security.length === 1, ch);
    check('API reference: public routes have no security', oa.paths['/api/auth/login'].post.security.length === 0 && oa.paths['/api/health'].get.security.length === 0);
    check('API reference: routes grouped into modules', oa.tags.length >= 10 && oa.tags.length <= 16 && oa.tags.every(function (t) { return t.name !== 'Other'; }), oa.tags.map(function (t) { return t.name; }));
    check('API reference: any signed-in user, not anonymous', (await call('GET', '/openapi.json', null, vtH)).status === 200 && (await call('GET', '/openapi.json', null, 'x.y.z')).status === 401);

    await call('GET', '/greenhouses/1'); await call('GET', '/greenhouses/2');
    const mt = (await call('GET', '/system/metrics?sort=count&limit=500')).body;
    const ghRoute = mt.routes && mt.routes.find(function (r) { return r.method === 'GET' && r.path === '/api/greenhouses/:id'; });
    check('metrics: timing per route pattern with percentiles', ghRoute && ghRoute.count >= 2 && ghRoute.p50_ms >= 0 && ghRoute.p95_ms >= ghRoute.p50_ms && ghRoute.max_ms >= ghRoute.p95_ms, ghRoute);
    check('metrics: totals, per-minute series, event loop, memory, database, CPS', mt.totals.requests > 0 && mt.per_minute.length === 60 && mt.event_loop.p95_ms !== undefined && mt.memory_mb.rss > 0 && mt.database.ping_ms >= 0 && mt.cps.devices > 0, mt.totals);
    check('metrics need settings:read', (await call('GET', '/system/metrics', null, vtH)).status === 403 && (await call('GET', '/system/metrics', null, mgH)).status === 200);
    check('metrics reset needs settings:write', (await call('POST', '/system/metrics/reset', null, mgH)).status === 403);

    // WebSocket live channel
    const WebSocket = require('ws');
    const wsBase = 'ws://' + BASE.host + ':' + BASE.port + '/api/ws';
    const refused = await new Promise(function (res) { const w = new WebSocket(wsBase + '?token=bad'); w.on('unexpected-response', function (q, r) { res(r.statusCode); }); w.on('error', function () { res('error'); }); w.on('open', function () { w.close(); res('open'); }); });
    check('WebSocket refuses a bad token', refused === 401, refused);
    const wsRes = await new Promise(function (res) {
      const got = { types: {}, protocol: null }; const w = new WebSocket(wsBase, ['ghn.v1', 'bearer.' + token]);
      const done = function () { try { w.close(); } catch (e) { /* closed */ } res(got); };
      const timer = setTimeout(done, 12000);
      w.on('open', function () { got.protocol = w.protocol; w.send(JSON.stringify({ op: 'subscribe', topics: ['tick'] })); w.send(JSON.stringify({ op: 'ping', id: 42 })); w.send(JSON.stringify({ op: 'snapshot' })); w.send('not json'); });
      w.on('message', function (m) { const x = JSON.parse(m); got.types[x.type] = (got.types[x.type] || 0) + 1; if (x.type === 'pong') got.pong = x.data.id; if (x.type === 'snapshot') got.snapDevices = x.data.devices.length; if (x.type === 'subscribed') got.topics = x.data.topics; if (x.type === 'tick' && got.pong) { clearTimeout(timer); done(); } });
      w.on('error', function (e) { got.error = e.message; clearTimeout(timer); done(); });
    });
    check('WebSocket: subprotocol ghn.v1, hello, pong, snapshot, subscribe and a live tick', wsRes.protocol === 'ghn.v1' && wsRes.types.hello === 1 && wsRes.pong === 42 && wsRes.snapDevices > 0 && wsRes.topics.join() === 'tick' && wsRes.types.tick >= 1 && wsRes.types.error === 1, wsRes);
    const live = (await call('GET', '/system/live')).body;
    check('live channel status counts WebSocket sessions', live.ws && live.ws.opened >= 1 && live.ws.refused >= 1 && live.ws.topics.length === 5, live.ws);

    // settings history and rollback
    const keep = (await call('GET', '/settings')).body;
    const s1 = (await call('PUT', '/settings', { 'retention.days': '200', 'vision.alert_pct': '33', _note: 'smoke H' })).body;
    check('settings save records a numbered change', s1.change_id > 0 && s1.changed.length === 2, s1);
    const same = (await call('PUT', '/settings', { 'retention.days': '200' })).body;
    check('saving unchanged values records no change', same.change_id === null && same.changed.length === 0, same);
    const s2 = (await call('PUT', '/settings', { 'retention.days': '210' })).body;
    const hist = (await call('GET', '/settings/changes?key=retention')).body;
    const c1 = hist.rows.find(function (r) { return r.id === s1.change_id; });
    check('settings history lists old and new values', c1 && c1.note === 'smoke H' && c1.items.some(function (i) { return i.key === 'retention.days' && i.old_value === keep['retention.days'] && i.new_value === '200' && i.current === '210' && !i.is_current; }), c1);
    const pv = (await call('GET', '/settings/changes/' + s1.change_id + '/rollback?mode=before')).body;
    check('rollback preview: both keys back to the values before', pv.set.length === 2 && pv.set.some(function (x) { return x.key === 'retention.days' && x.from === '210' && x.to === keep['retention.days']; }), pv);
    check('rollback needs settings:write', (await call('POST', '/settings/changes/' + s1.change_id + '/rollback', { mode: 'before' }, mgH)).status === 403);
    const un = (await call('POST', '/settings/changes/' + s2.change_id + '/rollback', {})).body;
    check('undo one change', un.change_id > s2.change_id && (await call('GET', '/settings')).body['retention.days'] === '200', un);
    const rb = (await call('POST', '/settings/changes/' + s1.change_id + '/rollback', { mode: 'before' })).body;
    const after = (await call('GET', '/settings')).body;
    check('restore to before a change', rb.change_id > 0 && after['retention.days'] === keep['retention.days'] && after['vision.alert_pct'] === keep['vision.alert_pct'], { rb: rb, after: [after['retention.days'], after['vision.alert_pct']] });
    const rbRow = (await call('GET', '/settings/changes?pageSize=1')).body.rows[0];
    check('a rollback is itself a change that names what it reverts', rbRow.id === rb.change_id && rbRow.action === 'rollback' && rbRow.reverts_id === s1.change_id, rbRow);
    check('rollback again changes nothing', (await call('POST', '/settings/changes/' + s1.change_id + '/rollback', { mode: 'before' })).body.change_id === null);
    check('rollback of an unknown change is 404', (await call('POST', '/settings/changes/999999/rollback', {})).status === 404);

    // sensor fault detection
    const sh = (await call('GET', '/sensors/health?refresh=1')).body;
    check('sensor health: series, rules and summary', Array.isArray(sh.series) && sh.series.length > 0 && sh.rules.temperature.stuck === true && sh.window_min === 15 && typeof sh.summary.ok === 'number', sh.summary);
    check('sensor health readable with devices:read', (await call('GET', '/sensors/health', null, vtH)).status === 200);
    const simSensor = (await call('GET', '/devices?device_type=sensor&pageSize=5')).body.rows.find(function (d) { return d.protocol === 'simulated'; });
    check('test fault: only simulated sensors, known types', (await call('POST', '/simulation/devices/' + simSensor.id + '/fault', { fault: 'melted' })).status === 400 && (await call('POST', '/simulation/devices/' + simSensor.id + '/fault', { fault: 'stuck' }, vtH)).status === 403);
    const tf = (await call('POST', '/simulation/devices/' + simSensor.id + '/fault', { fault: 'stuck' })).body;
    const tfList = (await call('GET', '/sensors/health')).body.test_faults;
    check('test fault set and listed', tf.ok && tfList.some(function (t) { return t.device_id === simSensor.id && t.fault === 'stuck'; }), tfList);
    await call('POST', '/simulation/devices/' + simSensor.id + '/fault', { fault: 'none' });
    check('test fault removed', !(await call('GET', '/sensors/health')).body.test_faults.some(function (t) { return t.device_id === simSensor.id; }));
  }
  // ---------------- Package H: local file import (SRS 10.1) ----------------
  {
    const vtI = (await call('POST', '/auth/login', { username: 'viewer', password: PW })).body.token;
    const b64 = function (s) { return Buffer.from(s, 'utf8').toString('base64'); };
    const tg = (await call('GET', '/import/targets')).body;
    const mt = tg.targets && tg.targets.find(function (t) { return t.key === 'materials'; });
    check('import targets: master data and sensor history, with columns and lookups', tg.targets.length === 14 && mt && mt.allowed && mt.fields.some(function (f) { return f.name === 'category_id' && f.lookup === 'category_code' && f.required; }) && tg.targets.some(function (t) { return t.key === 'sensor_readings'; }), tg.targets && tg.targets.map(function (t) { return t.key; }));
    const cat = (await call('GET', '/material-categories?pageSize=1')).body.rows[0];
    const old = (await call('GET', '/materials?pageSize=1')).body.rows[0];
    const stamp = String(Date.now()).slice(-6);
    const csv = '﻿Code,Name,Category Code,Unit,Min Stock,Colour\n' +
      'IMP-' + stamp + '-1,Coco slab 100 cm,' + cat.code + ',pcs,20,brown\n' +
      'IMP-' + stamp + '-2,"Clips, tomato",' + cat.code + ',box,abc,\n' +
      'IMP-' + stamp + '-3,Twine,NO-SUCH-CAT,roll,,\n' +
      old.code + ',' + old.name + ' (renamed),' + cat.code + ',' + old.unit + ',,\n' +
      'IMP-' + stamp + '-4,Trays 128,' + cat.code + ',pcs,0,\n';
    const pv = (await call('POST', '/import/preview', { target: 'materials', file: b64(csv), filename: 'materials.csv' })).body;
    check('import preview: columns mapped, unknown column ignored, lookups by code', pv.columns && pv.columns.some(function (c) { return c.column === 'Category Code' && c.field === 'category_id' && c.via === 'code'; }) && pv.ignored.join() === 'Colour' && pv.missing.length === 0, pv);
    check('import preview: new, existing and invalid rows told apart', pv.counts.create === 2 && pv.counts.skip === 1 && pv.counts.error === 2 && pv.rows[1].errors[0].indexOf('min_stock must be a number') === 0 && /NO-SUCH-CAT/.test(pv.rows[2].errors[0]), pv.counts);
    const before = (await call('GET', '/materials?pageSize=1&search=IMP-' + stamp)).body.total;
    check('import preview writes nothing', before === 0, before);
    const run = (await call('POST', '/import/run', { target: 'materials', file: b64(csv), filename: 'materials.csv' })).body;
    check('import run: valid rows saved, invalid rows reported with their row number', run.counts && run.counts.created === 2 && run.counts.skipped === 1 && run.counts.failed === 2 && run.failures.map(function (f) { return f.row; }).join() === '3,4', run);
    const made = (await call('GET', '/materials?pageSize=10&search=IMP-' + stamp)).body.rows;
    check('imported records are normal records with the looked-up category', made.length === 2 && made.every(function (m) { return m.category_id === cat.id; }) && made.some(function (m) { return m.name === 'Coco slab 100 cm' && Number(m.min_stock) === 20; }), made);
    const up = (await call('POST', '/import/run', { target: 'materials', mode: 'upsert', file: b64(csv), filename: 'materials.csv' })).body;
    const renamed = (await call('GET', '/materials/' + old.id)).body;
    check('import upsert updates existing codes', up.counts.updated === 3 && up.counts.created === 0 && renamed.name === old.name + ' (renamed)', up.counts);
    await call('PUT', '/materials/' + old.id, { name: old.name });
    check('import needs the write permission of the target', (await call('POST', '/import/run', { target: 'materials', file: b64(csv), filename: 'm.csv' }, vtI)).status === 403 && (await call('POST', '/import/preview', { target: 'users', file: b64(csv), filename: 'm.csv' })).status === 400);
    const xl = require('xlsx'); const wb = xl.utils.book_new();
    xl.utils.book_append_sheet(wb, xl.utils.aoa_to_sheet([['code', 'name', 'supplier_type', 'country'], ['IMPS-' + stamp, 'Seed House ' + stamp, 'seeds', 'NL'], ['IMPS2-' + stamp, 'Bad Type', 'magic', 'NL']]), 'Suppliers');
    const sup = (await call('POST', '/import/run', { target: 'suppliers', file: xl.write(wb, { type: 'buffer', bookType: 'xlsx' }).toString('base64'), filename: 'suppliers.xlsx' })).body;
    check('import from XLSX with enum check', sup.counts && sup.counts.created === 1 && sup.counts.failed === 1 && /supplier_type must be one of/.test(sup.failures[0].message), sup);
    const snow = (await call('GET', '/devices?search=SNOW&pageSize=1')).body.rows[0];
    const t1 = new Date(Date.now() - 3 * 3600e3 - new Date().getTimezoneOffset() * 60e3).toISOString().slice(0, 16).replace('T', ' ');
    const sr = (await call('POST', '/import/run', { target: 'sensor_readings', file: b64('device_code,metric,value,unit,recorded_at\n' + snow.code + ',snow_load,12.5,kg/m2,' + t1 + '\n' + snow.code + ',snow_load,13,kg/m2,' + t1.slice(0, 10) + ' 99:00\nNO-DEV,snow_load,1,kg/m2,' + t1 + '\n'), filename: 'history.csv' })).body;
    const rd = (await call('GET', '/devices/' + snow.id + '/readings?hours=24')).body.rows.filter(function (x) { return x.source === 'imported'; });
    check('sensor history import: stored as source imported, bad rows refused', sr.counts && sr.counts.created === 1 && sr.counts.failed === 2 && rd.length === 1 && Number(rd[0].value) === 12.5, { sr: sr, rd: rd });
  }
  // ---------------- Package H: site time zones (control.clock) ----------------
  {
    const ok = function (r) { return r.status >= 200 && r.status < 300; };
    check('site with an unknown time zone refused', (await call('POST', '/sites', { farm_id: 1, code: 'TZ-X', name: 'tz', country: 'CN', timezone: 'UTC+8', currency: 'CNY' })).status === 400);
    check('control.clock accepts only server or site', (await call('PUT', '/settings', { 'control.clock': 'moon' })).status === 400 && (await call('PUT', '/settings', { 'system.timezone': 'GMT+8x' })).status === 400);
    const c0 = (await call('GET', '/cps/clock')).body;
    check('clock overview: server zone, each greenhouse with its site zone and time', c0.mode === 'server' && typeof c0.server_tz === 'string' && c0.greenhouses.length >= 1 && c0.greenhouses.every(function (g) { return g.control_clock === 'server' && /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(g.site_time); }), c0);
    // a schedule due now on the site clock: starts only when control follows the site clock (unless both clocks agree)
    const g0 = c0.greenhouses.filter(function (g) { return g.timezone; })[0];
    const zs = (await call('GET', '/zones?greenhouse_id=' + g0.id + '&pageSize=50')).body.rows;
    const zz = zs[zs.length - 1];
    const toS = function (hms) { const p = hms.split(':').map(Number); return p[0] * 3600 + p[1] * 60 + p[2]; };
    const fromS = function (s) { s = ((s % 86400) + 86400) % 86400; const p = function (n) { return String(n).padStart(2, '0'); }; return p(Math.floor(s / 3600)) + ':' + p(Math.floor(s / 60) % 60) + ':' + p(s % 60); };
    const siteNow = toS(g0.site_time.slice(11)); const serverNow = toS(c0.server_time.slice(11));
    const apart = Math.abs(((siteNow - serverNow) % 86400 + 86400) % 86400) > 600 && siteNow > 120 && siteNow < 86000;
    const pl = await call('POST', '/irrigation-plans', { greenhouse_id: g0.id, zone_id: zz.id, crop_label: 'site clock test', start_time: fromS(siteNow - 60), duration_min: 3, enabled: true });
    check('test plan at the site time created', ok(pl), pl.body);
    const runOf = async function () { const ir = (await call('GET', '/irrigation/' + g0.id)).body; return (ir.plans || []).filter(function (p) { return p.id === pl.body.id && p.run_id; })[0]; };
    if (apart) { await sleep(7000); check('server clock: a plan due on the site clock does not start', !(await runOf())); }
    const sv = await call('PUT', '/settings', { 'control.clock': 'site' });
    const c1 = (await call('GET', '/cps/clock')).body;
    check('control follows the site clock after the switch', ok(sv) && c1.mode === 'site' && c1.greenhouses.filter(function (g) { return g.id === g0.id; })[0].control_clock === 'site', c1);
    let run = null; for (let i = 0; i < 12 && !run; i++) { await sleep(1000); run = await runOf(); }
    check('site clock: the plan starts (or is skipped with a reason) and is filed on the site\'s date', !!run && ['running', 'completed', 'skipped', 'aborted'].indexOf(run.run_status) >= 0, run);
    if (run && run.run_status === 'running') await call('POST', '/irrigation/runs/' + run.run_id + '/stop');
    await call('DELETE', '/irrigation-plans/' + pl.body.id);
    check('back to the server clock', ok(await call('PUT', '/settings', { 'control.clock': 'server' })) && (await call('GET', '/cps/clock')).body.mode === 'server');
  }
  // ---------------- Package H: device communication log and IP camera capture (SRS 10.1) ----------------
  {
    const ok = function (r) { return r.status >= 200 && r.status < 300; };
    const devsC = (await call('GET', '/greenhouses/' + gh[0].id + '/devices')).body.rows;
    const sen = devsC.filter(function (d) { return d.device_type === 'sensor' && d.protocol === 'simulated'; })[0];
    const pad = devsC.filter(function (d) { return d.subtype === 'cooling_pad'; })[0];
    const cl = (await call('GET', '/devices/' + sen.id + '/comm-log')).body;
    check('communication log: reads of a sensor with data and timing', cl.entries.length >= 3 && cl.entries[0].dir === 'read' && cl.entries[0].ok && /=/.test(cl.entries[0].detail) && typeof cl.entries[0].ms === 'number' && cl.stats.ok >= 3, cl.stats);
    const pl = (await call('GET', '/devices/' + pad.id + '/comm-log?dir=write')).body;
    check('communication log: commands written to an actuator', pl.entries.length >= 1 && pl.entries.every(function (e) { return e.dir === 'write'; }) && /^on|^off/.test(pl.entries[pl.entries.length - 1].detail), pl.entries.slice(0, 3));
    check('communication log: unknown direction refused, viewer can read', (await call('GET', '/devices/' + sen.id + '/comm-log?dir=x')).status === 400 && (await call('GET', '/devices/' + sen.id + '/comm-log', null, (await call('POST', '/auth/login', { username: 'viewer', password: PW })).body.token)).status === 200);
    // a stand-in IP camera on this machine: serves one PNG still image
    const { PNG } = require('pngjs'); const im = new PNG({ width: 96, height: 64 });
    for (let i = 0; i < 96 * 64; i++) { const leaf = (i % 96) > 20 && (i % 96) < 76; im.data[i * 4] = leaf ? 50 : 120; im.data[i * 4 + 1] = leaf ? 150 : 100; im.data[i * 4 + 2] = leaf ? 40 : 80; im.data[i * 4 + 3] = 255; }
    const still = PNG.sync.write(im); let hits = 0;
    const camSrv = require('http').createServer(function (req, res) { hits++; if (req.url === '/snap.png') { res.writeHead(200, { 'Content-Type': 'image/png' }); res.end(still); } else { res.writeHead(404); res.end(); } });
    await new Promise(function (r) { camSrv.listen(0, '127.0.0.1', r); });
    const camUrl = 'http://127.0.0.1:' + camSrv.address().port;
    try {
      const base = { code: 'CAM-' + String(Date.now()).slice(-6), name: 'Smoke camera', device_type: 'camera', subtype: 'camera', greenhouse_id: gh[0].id, protocol: 'camera' };
      check('camera: RTSP stream URL refused', (await call('POST', '/devices', Object.assign({}, base, { address: 'rtsp://127.0.0.1/stream' }))).status === 400);
      check('camera: password in the URL refused', (await call('POST', '/devices', Object.assign({}, base, { address: 'http://admin:pw@127.0.0.1/snap.png' }))).status === 400);
      check('camera: capture interval under 5 min refused', (await call('POST', '/devices', Object.assign({}, base, { address: camUrl + '/snap.png', register_map: '{"interval_min":1}' }))).status === 400);
      const cd = await call('POST', '/devices', Object.assign({}, base, { address: camUrl + '/snap.png', register_map: '{"interval_min":0,"analyse":true}' }));
      check('camera registered', ok(cd), cd.body);
      const tc = (await call('POST', '/devices/' + cd.body.id + '/test')).body;
      check('camera: test connection returns the still image without storing it', tc.ok && /^data:image\/png;base64,/.test(tc.image) && /96×64/.test(tc.note) && (await call('GET', '/vision/images?device_id=' + cd.body.id)).body.rows.length === 0, tc.note || tc.error);
      const cp = await call('POST', '/devices/' + cd.body.id + '/capture');
      check('camera: capture now stores a Crop Vision photo with size and analysis', ok(cp) && cp.body.width === 96 && cp.body.height === 64 && (cp.body.analysis ? typeof cp.body.analysis.canopy_pct === 'number' : !!cp.body.analysis_error), cp.body);
      const vi = (await call('GET', '/vision/images?device_id=' + cd.body.id)).body.rows;
      check('camera: photo listed under the camera, source camera, in its greenhouse', vi.length === 1 && vi[0].id === cp.body.id && vi[0].source === 'camera' && vi[0].greenhouse_id === gh[0].id && vi[0].device_id === cd.body.id, vi[0]);
      const ccl = (await call('GET', '/devices/' + cd.body.id + '/comm-log')).body;
      check('camera: capture in the communication log', ccl.entries[0].ok && /PNG 96×64/.test(ccl.entries[0].detail) && /photo #/.test(ccl.entries[0].detail), ccl.entries[0]);
      check('camera: viewer cannot capture', (await call('POST', '/devices/' + cd.body.id + '/capture', null, (await call('POST', '/auth/login', { username: 'viewer', password: PW })).body.token)).status === 403);
      check('camera: capture refused for a non-camera device', (await call('POST', '/devices/' + sen.id + '/capture')).status === 400);
      await call('PUT', '/devices/' + cd.body.id, { address: camUrl + '/gone.png' });
      const bad1 = await call('POST', '/devices/' + cd.body.id + '/capture');
      check('camera: a failing snapshot URL is reported (502) and logged as an error', bad1.status === 502 && /HTTP 404/.test(bad1.body.message) && (await call('GET', '/devices/' + cd.body.id + '/comm-log?errors=1')).body.entries.length === 1, bad1.body);
      check('camera: the stand-in was asked each time', hits === 3, hits);
      await call('DELETE', '/vision/images/' + cp.body.id);
      await call('DELETE', '/devices/' + cd.body.id);
    } finally { camSrv.close(); }
  }
  // ---------------- Package I: weed, plant identification, fruit size and plant height models (SRS 3.8) ----------------
  {
    console.log('Package I: weed, plant id, fruit size, plant height');
    const ok = function (r) { return r.status >= 200 && r.status < 300; };
    const os = require('os'); const fs = require('fs'); const path = require('path');
    const MP = require('../tools/model-package'); const PNG = require('pngjs').PNG;
    const solid = function (rgb) { const p = new PNG({ width: 48, height: 48 }); for (let i = 0; i < 48 * 48; i++) { const n = (i * 7919) % 17 - 8; for (let c = 0; c < 3; c++) p.data[4 * i + c] = Math.max(0, Math.min(255, rgb[c] + n)); p.data[4 * i + 3] = 255; } return 'data:image/png;base64,' + PNG.sync.write(p).toString('base64'); };
    const tl = (await call('GET', '/image-models/tasks')).body.rows;
    const tk = function (t) { return tl.filter(function (x) { return x.task === t; })[0] || {}; };
    check('new image tasks: weed and plant id (classes), fruit size in mm and plant height in cm (measurements)', tk('weed').type === 'class' && tk('plant_id').type === 'class' && tk('fruit_size').type === 'measure' && tk('fruit_size').unit === 'mm' && tk('plant_height').unit === 'cm' && tl.length === 10, tl);
    const pid = (await call('GET', '/image-models/plant_id/overview')).body;
    check('plant id labels: the crop catalogue plus weed and not identified', pid.labels.some(function (l) { return l.code === 'CR-002' && l.type === 'crop'; }) && pid.labels.some(function (l) { return l.code === 'WEED'; }) && pid.labels.some(function (l) { return l.code === 'UNKNOWN'; }), pid.labels.length);
    const wo = (await call('GET', '/image-models/weed/overview')).body;
    check('weed labels: none, low, medium, high', ['NONE', 'LOW', 'MEDIUM', 'HIGH'].every(function (c) { return wo.labels.some(function (l) { return l.code === c; }); }), wo.labels);
    const fo = (await call('GET', '/image-models/fruit_size/overview')).body;
    check('measurement task overview: unit, plausible range and error limit', fo.type === 'measure' && fo.unit === 'mm' && fo.range[0] === 1 && fo.range[1] === 500 && fo.max_error === 0.1, fo);
    const tomato = (await call('GET', '/batches?pageSize=200')).body.rows.filter(function (b) { return b.crop_name === 'Tomato'; })[0];
    // [rgb, weed, plant, size mm, height cm]; truth sizes and heights are the test models' output +/- 2 %
    const set = [[40, 170, 40, 'HIGH', 'CR-004'], [225, 200, 30, 'LOW', 'CR-005'], [200, 40, 30, 'NONE', 'CR-002'], [50, 160, 50, 'HIGH', 'CR-004'], [220, 190, 40, 'LOW', 'CR-005'], [210, 50, 40, 'NONE', 'CR-002']];
    const ids = [];
    for (let i = 0; i < set.length; i++) {
      const s = set[i];
      const r = await call('POST', '/vision/images', { data: solid(s), greenhouse_id: gh[0].id, batch_id: i === 0 && tomato ? tomato.id : null, analyse: false, notes: 'package I smoke' });
      ids.push(r.body.id);
      const size = Math.round((10 + 60 * s[0] / 255) * (i % 2 ? 1.02 : 0.98) * 10) / 10, height = Math.round((5 + 100 * s[1] / 255) * (i % 2 ? 0.98 : 1.02) * 10) / 10;
      await call('PUT', '/image-models/weed/images/' + r.body.id + '/confirm', { value: s[3] });
      await call('PUT', '/image-models/plant_id/images/' + r.body.id + '/confirm', { value: s[4] });
      await call('PUT', '/image-models/fruit_size/images/' + r.body.id + '/confirm', { value: size });
      await call('PUT', '/image-models/plant_height/images/' + r.body.id + '/confirm', { value: height });
    }
    check('fruit size outside 1-500 mm refused; plant height must be a number', (await call('PUT', '/image-models/fruit_size/images/' + ids[0] + '/confirm', { value: 0 })).status === 400 && (await call('PUT', '/image-models/fruit_size/images/' + ids[0] + '/confirm', { value: 900 })).status === 400 && (await call('PUT', '/image-models/plant_height/images/' + ids[0] + '/confirm', { value: 'tall' })).status === 400);
    check('unknown weed level and unknown crop refused', (await call('PUT', '/image-models/weed/images/' + ids[0] + '/confirm', { value: 'LOTS' })).status === 400 && (await call('PUT', '/image-models/plant_id/images/' + ids[0] + '/confirm', { value: 'CR-NOPE' })).status === 400);
    const ph = (await call('GET', '/image-models/plant_height/overview')).body.dataset;
    check('measured heights summarised with their unit, one decimal kept', ph.confirmed >= 6 && ph.unit === 'cm' && ph.max > 60 && ph.min > 15, ph);
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ghn-ti-'));
    const keys = MP.keygen('smoke-pkg-i', tmp);
    check('publisher key trusted', ok(await call('POST', '/diagnosis/publishers', { name: 'Smoke package I publisher', public_key_pem: keys.public_pem })));
    const pk = function (task, change) { const t = MP.testTaskModel(task); if (change) change(t.card); const f = path.join(tmp, task + (change ? '-bad' : '') + '.ghnmodel'); fs.writeFileSync(f, JSON.stringify(MP.pack(t.onnx, t.card, fs.readFileSync(keys.private, 'utf8')))); return f; };
    const badUnit = await call('POST', '/diagnosis/models/import', { path: pk('fruit_size', function (c) { c.unit = 'cm'; }) });
    check('measurement package with the wrong unit refused', badUnit.status === 400 && /unit/.test(badUnit.body.message), badUnit.body);
    const m = {};
    for (const t of ['weed', 'plant_id', 'fruit_size', 'plant_height']) m[t] = (await call('POST', '/diagnosis/models/import', { path: pk(t) })).body;
    check('signed weed, plant id, size and height packages imported', ['weed', 'plant_id', 'fruit_size', 'plant_height'].every(function (t) { return m[t].id && m[t].signature === 'verified' && m[t].kind === t; }), m);
    await call('PUT', '/settings', { 'ai.diagnosis_min_validation': '6' });
    const v = {};
    for (const t of Object.keys(m)) v[t] = (await call('POST', '/diagnosis/models/' + m[t].id + '/validate')).body;
    check('weed and plant id validated on confirmed photos', v.weed.passed && v.weed.accuracy === 1 && v.plant_id.passed && v.plant_id.accuracy === 1, [v.weed.accuracy, v.plant_id.accuracy]);
    check('size and height validated: error in mm / cm and percent', v.fruit_size.passed && v.fruit_size.unit === 'mm' && v.fruit_size.mape > 0 && v.fruit_size.mape <= 0.1 && v.plant_height.passed && v.plant_height.unit === 'cm', [v.fruit_size, v.plant_height].map(function (x) { return { n: x.n, mae: x.mae, mape: x.mape, passed: x.passed }; }));
    await call('PUT', '/settings', { 'ai.measure_max_mape': '0.005' });
    const vs = (await call('POST', '/diagnosis/models/' + m.fruit_size.id + '/validate')).body;
    check('size fails validation under a stricter error limit (ai.measure_max_mape)', vs.passed === false, vs.mape);
    await call('PUT', '/settings', { 'ai.measure_max_mape': '0.1' });
    await call('POST', '/diagnosis/models/' + m.fruit_size.id + '/validate');
    check('activate the four models', (await Promise.all(Object.keys(m).map(function (t) { return call('POST', '/diagnosis/models/' + m[t].id + '/activate', {}); }))).every(ok));
    const rw = (await call('POST', '/image-models/weed/images/' + ids[0] + '/run')).body;
    check('green ground -> high weed cover, with what to check', rw.top && rw.top[0].code === 'HIGH' && rw.test_only === true && /scouting/.test(rw.verify_en), rw.top);
    const rp = (await call('POST', '/image-models/plant_id/images/' + ids[0] + '/run')).body;
    check('plant id: lettuce seen on a tomato batch is flagged as a mix-up', !tomato || (rp.top[0].code === 'CR-004' && rp.batch_mismatch === true && /batch is CR-002/.test(rp.verify_en)), rp);
    const rp2 = (await call('POST', '/image-models/plant_id/images/' + ids[2] + '/run')).body;
    check('plant id without a batch: no mix-up flag', rp2.top[0].code === 'CR-002' && rp2.batch_mismatch === undefined, rp2.top);
    const rf = (await call('POST', '/image-models/fruit_size/images/' + ids[2] + '/run')).body;
    check('fruit size in mm with validated error and how photos must be taken', rf.unit === 'mm' && Math.abs(rf.value - (10 + 60 * 200 / 255)) < 3 && rf.mae === v.fruit_size.mae && rf.out_of_range === false && /30 cm away/.test(rf.verify_en), rf);
    const rh = (await call('POST', '/image-models/plant_height/images/' + ids[0] + '/run')).body;
    check('plant height in cm', rh.unit === 'cm' && Math.abs(rh.value - (5 + 100 * 170 / 255)) < 4, rh);
    const hrow = (await call('GET', '/image-models/plant_height/images?state=confirmed')).body.rows.filter(function (x) { return x.id === ids[0]; })[0];
    check('height stored on the photo next to the measured height', hrow && Number(hrow.truth) > 0 && hrow.result && hrow.result.value === rh.value, hrow);
    const ex = await call('POST', '/image-models/fruit_size/export');
    check('size training set exported with value_mm column', ok(ex) && ex.body.images >= 6 && /^image_id,file,value_mm,/.test(fs.readFileSync(path.join(ex.body.dir, 'labels.csv'), 'utf8')), ex.body);
    for (const t of Object.keys(m)) await call('POST', '/diagnosis/models/' + m[t].id + '/retire');
    await call('PUT', '/settings', { 'ai.diagnosis_min_validation': '30' });
    try { fs.rmdirSync(tmp, { recursive: true }); } catch (e) { /* temporary keys */ }
  }
  // ---------------- SRS 3.7 AIH-007: disease progression ----------------
  {
    console.log('AIH-007: disease progression');
    const ok = function (r) { return r.status >= 200 && r.status < 300; };
    const code = 'PRG' + String(Date.now()).slice(-5);
    const np = await call('POST', '/pests', { code: code, name_en: 'Progression test mildew', name_zh: '进程测试霉病', kind: 'disease', hosts: 'vegetables', rule: { _: -3 }, is_active: true });
    check('test disease added to the catalogue', ok(np), np.body);
    const ymd = function (back) { return new Date(Date.now() - back * 86400000 - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
    const zs = (await call('GET', '/zones?greenhouse_id=' + gh[1].id + '&pageSize=50')).body.rows;
    const pts = [[20, 0, 0, 0], [14, 1, 5, 0], [10, 1, 8, 1], [7, 2, 14, 0], [7, 1, 6, 1], [3, 3, 25, 0], [3, 2, 15, 1], [0, 3, 32, 0], [0, 2, 20, 1]];
    for (const q of pts) await call('POST', '/scouting-records', { greenhouse_id: gh[1].id, zone_id: zs[q[3]].id, observed_on: ymd(q[0]), pest_code: code, severity: q[1], incidence_pct: q[2] });
    const tr = await call('POST', '/pest-treatments', { greenhouse_id: gh[1].id, pest_code: code, method: 'biological', product_name: 'Smoke progression test', applied_at: ymd(8) + ' 09:00:00', notes: 'smoke test' });
    check('treatment recorded for the test disease', ok(tr), tr.body);
    const dpr = (await call('GET', '/disease-progression?days=30&pest_code=' + code)).body;
    const o = dpr.outbreaks && dpr.outbreaks[0];
    check('one outbreak for the greenhouse and pest, found 14 days ago (one episode after a clean check)', dpr.outbreaks.length === 1 && o.greenhouse_id === gh[1].id && o.episodes === 1 && o.first_seen === ymd(14) && o.last_checked === ymd(0), o && { first: o.first_seen, last: o.last_checked });
    check('series: one point per scouting day with highest severity, mean incidence and zones', o.series.length === 6 && o.series[0].severity === 0 && o.series[3].severity === 2 && o.series[3].incidence === 10 && o.series[3].zones === 2 && o.series[5].incidence === 26, o.series);
    check('rising, with incidence rate per week, spread from 1 to 2 zones', o.trend === 'rising' && o.incidence_per_week > 5 && o.zones_first === 1 && o.zones_latest === 2 && o.latest.severity === 3, { trend: o.trend, rate: o.incidence_per_week, zones: [o.zones_first, o.zones_latest] });
    check('AUDPC (incidence and severity) and relative AUDPC between 0 and 1', o.audpc_incidence > 100 && o.audpc_severity > 10 && o.relative_audpc > 0 && o.relative_audpc < 1, [o.audpc_incidence, o.audpc_severity, o.relative_audpc]);
    check('treatment on the curve with incidence before and after', o.treatments.length === 1 && o.treatments[0].before && o.treatments[0].before.incidence === 8 && o.treatments[0].after && o.treatments[0].after.date === ymd(3) && o.treatments[0].change_pp === 12, o.treatments);
    check('summary counts rising outbreaks; rules reported', dpr.summary.rising === 1 && dpr.rules.unchecked_days === 14, dpr.summary);
    await call('POST', '/scouting-records', { greenhouse_id: gh[1].id, zone_id: zs[0].id, observed_on: ymd(0), pest_code: code, severity: 0, incidence_pct: 0 });
    await call('POST', '/scouting-records', { greenhouse_id: gh[1].id, zone_id: zs[1].id, observed_on: ymd(0), pest_code: code, severity: 0, incidence_pct: 0 });
    const d2 = (await call('GET', '/disease-progression?days=30&pest_code=' + code)).body;
    check('still rising while today\'s highest severity stays above 0', d2.outbreaks[0].trend === 'rising');
    const all = (await call('GET', '/scouting-records?pest_code=' + code + '&pageSize=50')).body.rows.filter(function (x) { return x.observed_on === ymd(0) || String(x.observed_on).slice(0, 10) === ymd(0); });
    for (const x of all) if (x.severity > 0) await call('DELETE', '/scouting-records/' + x.id);
    const d3 = (await call('GET', '/disease-progression?days=30&pest_code=' + code)).body;
    check('nothing found on the last check: resolved, hidden with include_resolved=0', d3.outbreaks[0].trend === 'resolved' && (await call('GET', '/disease-progression?days=30&include_resolved=0&pest_code=' + code)).body.outbreaks.length === 0, d3.outbreaks[0] && d3.outbreaks[0].trend);
    check('viewer can read progression; days limited to 14-365', (await call('GET', '/disease-progression?days=5', null, (await call('POST', '/auth/login', { username: 'viewer', password: PW })).body.token)).body.days === 14 && (await call('GET', '/disease-progression?days=9999')).body.days === 365);
  }
  // ---------------- SRS 6.5 / 11.2-6: server heartbeat to field controllers ----------------
  {
    console.log('Server heartbeat (watchdog)');
    const ok = function (r) { return r.status >= 200 && r.status < 300; };
    check('heartbeat period validated', (await call('PUT', '/settings', { 'control.heartbeat_s': '900' })).status === 400);
    await call('PUT', '/settings', { 'control.heartbeat_s': '1' });
    const gh0 = (await call('GET', '/greenhouses')).body.rows[0];
    const wd = await call('POST', '/devices', { code: 'WDG-SMK-' + String(Date.now()).slice(-5), name: 'Smoke heartbeat output', device_type: 'controller', subtype: 'watchdog', greenhouse_id: gh0.id, protocol: 'simulated' });
    check('watchdog device registered', ok(wd), wd.body);
    let hb = null; for (let i = 0; i < 6; i++) { await sleep(3000); hb = (await call('GET', '/cps/heartbeat')).body; const e = (hb.devices || []).filter(function (x) { return x.device_id === wd.body.id; })[0]; if (e && e.last_ok_at) break; }
    const e1 = hb && (hb.devices || []).filter(function (x) { return x.device_id === wd.body.id; })[0];
    check('heartbeat counter written to the watchdog device', hb && hb.enabled && hb.period_s === 1 && hb.recommended_timeout_s === 3 && e1 && e1.last_ok_at && e1.last_seq > 0 && e1.fails === 0, hb);
    await sleep(6000);
    const e2 = ((await call('GET', '/cps/heartbeat')).body.devices || []).filter(function (x) { return x.device_id === wd.body.id; })[0];
    check('heartbeat counter keeps changing', e2 && e1 && e2.last_seq !== e1.last_seq, [e1 && e1.last_seq, e2 && e2.last_seq]);
    const cl = (await call('GET', '/devices/' + wd.body.id + '/comm-log')).body;
    check('heartbeat writes in the communication log', (cl.rows || cl.entries || []).some(function (x) { return x.dir === 'write' && /heartbeat/.test(x.detail || ''); }), cl.rows ? cl.rows.slice(0, 2) : cl);
    await call('POST', '/simulation/devices/' + wd.body.id + '/disconnect');
    let al = false; for (let i = 0; i < 10 && !al; i++) { await sleep(3000); al = ((await call('GET', '/alarms?status=open')).body.rows || []).some(function (a) { return a.alarm_key === 'watchdog:' + wd.body.id; }); }
    check('heartbeat not delivered: major alarm after 3 failures', al);
    await call('POST', '/simulation/devices/' + wd.body.id + '/reconnect');
    let cleared = false; for (let i = 0; i < 8 && !cleared; i++) { await sleep(3000); cleared = !((await call('GET', '/alarms?status=open')).body.rows || []).some(function (a) { return a.alarm_key === 'watchdog:' + wd.body.id; }); }
    check('alarm cleared when the heartbeat is delivered again', cleared);
    await call('PUT', '/settings', { 'control.heartbeat_s': '10' });
    await call('DELETE', '/devices/' + wd.body.id);
  }
  // ---------------- SRS 7: data scope by site / farm ----------------
  {
    console.log('Data scope by site and farm');
    const ok = function (r) { return r.status >= 200 && r.status < 300; };
    const tag = String(Date.now()).slice(-5);
    const site1 = (await call('GET', '/sites/1')).body;
    const s2 = await call('POST', '/sites', Object.assign({}, site1, { id: undefined, code: 'SCP-' + tag, name: 'Scope test site' }));
    const g2 = ok(s2) ? await call('POST', '/greenhouses', { site_id: s2.body.id, code: 'GH-SCP-' + tag, name: 'Scope test greenhouse', length_m: 10, width_m: 10, height_m: 4, area_m2: 100 }) : { status: 0, body: {} };
    const z2 = ok(g2) ? await call('POST', '/zones', { greenhouse_id: g2.body.id, code: 'ZS' + tag, name: 'Scope zone', zone_type: 'production', area_m2: 50 }) : { status: 0, body: {} };
    check('second site with a greenhouse and zone', ok(s2) && ok(g2) && ok(z2), [s2.body, g2.body, z2.body]);
    const role = ((await call('GET', '/roles')).body.rows || (await call('GET', '/roles')).body).filter(function (r) { return r.code === 'greenhouse_manager'; })[0];
    const un = 'scope_' + tag;
    const cu = await call('POST', '/users', { username: un, password: 'Scope12345x', display_name: 'Scope test', role_id: role.id, site_id: 1 });
    check('user created with default scope "site"', ok(cu));
    const sl = await call('POST', '/auth/login', { username: un, password: 'Scope12345x' });
    const st = sl.body.token;
    const ghl = (await call('GET', '/greenhouses?pageSize=100', null, st)).body.rows || [];
    check('site user lists only the greenhouses of their site', ghl.length > 0 && ghl.every(function (g) { return g.site_id === 1; }) && !ghl.some(function (g) { return g.id === g2.body.id; }), ghl.map(function (g) { return g.code; }));
    check('another site\'s greenhouse is refused', (await call('GET', '/greenhouses/' + g2.body.id, null, st)).status === 403 && (await call('GET', '/climate/' + g2.body.id, null, st)).status === 403);
    check('filter naming another site\'s greenhouse is refused', (await call('GET', '/zones?greenhouse_id=' + g2.body.id, null, st)).status === 403);
    const zl = (await call('GET', '/zones?pageSize=500', null, st)).body.rows || [];
    check('zone list without the other site', zl.length > 0 && !zl.some(function (z) { return z.id === z2.body.id; }));
    check('another site\'s zone cannot be read, changed or deleted', (await call('GET', '/zones/' + z2.body.id, null, st)).status === 403 && (await call('PUT', '/zones/' + z2.body.id, { name: 'hijack' }, st)).status === 403 && (await call('DELETE', '/zones/' + z2.body.id, null, st)).status === 403);
    check('creating a record in another site\'s greenhouse is refused', (await call('POST', '/zones', { greenhouse_id: g2.body.id, code: 'ZX' + tag, name: 'x', zone_type: 'production' }, st)).status === 403);
    check('own site still works', ok(await call('GET', '/climate/' + ghl[0].id, null, st)));
    check('access scope validated', (await call('PUT', '/users/' + cu.body.id, { access_scope: 'planet' })).status === 400);
    if (site1.farm_id) {
      await call('PUT', '/users/' + cu.body.id, { access_scope: 'farm' });
      const ghf = (await call('GET', '/greenhouses?pageSize=100', null, st)).body.rows || [];
      check('farm scope sees every site of the farm', ghf.some(function (g) { return g.id === g2.body.id; }));
    }
    check('administrator sees every site', ((await call('GET', '/greenhouses?pageSize=100')).body.rows || []).some(function (g) { return g.id === g2.body.id; }));
    await call('PUT', '/users/' + cu.body.id, { is_active: false });
    if (z2.body.id) await call('DELETE', '/zones/' + z2.body.id);
    if (g2.body.id) await call('DELETE', '/greenhouses/' + g2.body.id);
    if (s2.body.id) await call('DELETE', '/sites/' + s2.body.id);
  }
  // ---------------- CRM-007 schedules, new sensor metrics, misting, drain meter, stock valuation ----------------
  {
    console.log('Cultivation schedules, sensor metrics, misting, drain meter, costing');
    const ok = function (r) { return r.status >= 200 && r.status < 300; };
    const cs0 = (await call('GET', '/crop-schedules')).body;
    check('demo cultivation schedules listed', cs0.rows && cs0.rows.length > 0 && cs0.activity_types.indexOf('pruning') >= 0, cs0.rows && cs0.rows.length);
    const bt = ((await call('GET', '/batches?status=in_progress&pageSize=200')).body.rows || []).filter(function (b) { return new Date(String(b.start_date).slice(0, 10) + 'T00:00:00').getTime() <= Date.now() - 864e5; })[0];
    check('a growing batch exists', !!bt);
    if (bt) {
      check('schedule ending before it starts refused', (await call('POST', '/crop-schedules', { crop_id: bt.crop_id, activity_type: 'pruning', title: 'x', first_day: 10, last_day: 5 })).status === 400);
      const age = Math.round((Date.now() - new Date(String(bt.start_date).slice(0, 10) + 'T00:00:00').getTime()) / 864e5);
      const sc = await call('POST', '/crop-schedules', { crop_id: bt.crop_id, activity_type: 'thinning', title: 'Smoke thinning', first_day: Math.max(0, age), every_days: 2, last_day: age + 6, labour_hours: 1.5 });
      check('schedule created', ok(sc), sc.body);
      const g1 = await call('POST', '/crop-schedules/generate', { batch_id: bt.id, horizon_days: 7 });
      const mine = (g1.body.created || []).length;
      check('tasks created from the schedule for the next days', ok(g1) && mine >= 3, g1.body);
      const g2 = await call('POST', '/crop-schedules/generate', { batch_id: bt.id, horizon_days: 7 });
      check('generating again creates no duplicates', ok(g2) && g2.body.created.length === 0, g2.body);
      const tk = ((await call('GET', '/operation-tasks?task_type=crop_work&pageSize=200')).body.rows || []).filter(function (t) { return t.batch_id === bt.id && /Smoke thinning/.test(t.title); });
      check('crop-work tasks on the batch with greenhouse and plan', tk.length === mine && tk.every(function (t) { return t.greenhouse_id === bt.greenhouse_id && t.status === 'pending'; }), tk.slice(0, 2));
      check('schedule shows its task count', ((await call('GET', '/crop-schedules?crop_id=' + bt.crop_id)).body.rows || []).some(function (r) { return r.id === sc.body.id && Number(r.tasks) === mine; }));
      for (const t of tk) await call('DELETE', '/operation-tasks/' + t.id);
      check('delete schedule', ok(await call('DELETE', '/crop-schedules/' + sc.body.id)));
    }
    const gh0 = (await call('GET', '/greenhouses')).body.rows[0];
    const rw = await call('POST', '/automation-rules', { greenhouse_id: gh0.id, name: 'Close vents in strong wind', metric: 'wind_speed', operator: '>', threshold: 12, target_subtype: 'roof_vent', command: 'close', enabled: false });
    const rm = await call('POST', '/automation-rules', { greenhouse_id: gh0.id, name: 'Mist when dry', metric: 'humidity', operator: '<', threshold: 55, target_subtype: 'mist_system', command: 'on', enabled: false });
    check('rules on wind speed and for misting / fogging accepted', ok(rw) && ok(rm), [rw.body, rm.body]);
    if (rw.body.id) await call('DELETE', '/automation-rules/' + rw.body.id);
    if (rm.body.id) await call('DELETE', '/automation-rules/' + rm.body.id);
    const vr = (await call('GET', '/settings')).body['cps.valid_ranges'];
    check('valid ranges for radiation, pressure, wind, rain and leaf sensors', /solar_radiation/.test(vr) && /leaf_wetness/.test(vr) && /wind_speed/.test(vr), vr && vr.slice(0, 80));
    const so = (await call('GET', '/substrate/overview?greenhouse_id=' + gh0.id)).body;
    check('root-zone overview has the drain-meter series', Array.isArray(so.drain_meter), Object.keys(so));
    check('stock valuation setting validated', (await call('PUT', '/settings', { 'inventory.costing': 'fifo-ish' })).status === 400 && ok(await call('PUT', '/settings', { 'inventory.costing': 'average' })));
  }
  // ---------------- SRS 3.18 maintenance: spare parts, service history, lifecycle; 8.3 security events ----------------
  {
    console.log('Maintenance parts, service history, lifecycle, security events');
    const ok = function (r) { return r.status >= 200 && r.status < 300; };
    const dev = ((await call('GET', '/devices?pageSize=50')).body.rows || []).filter(function (x) { return x.device_type !== 'sensor'; })[0];
    const mat = ((await call('GET', '/materials?pageSize=200')).body.rows || []).filter(function (x) { return Number(x.current_stock) >= 5; })[0];
    const wo = await call('POST', '/maintenance-orders', { device_id: dev.id, issue: 'Smoke: replace belt', mtype: 'CM', priority: 'medium', status: 'open' });
    check('work order for parts', ok(wo), wo.body);
    const s0 = Number(mat.current_stock); const c0 = Number((await call('GET', '/maintenance-orders/' + wo.body.id)).body.cost);
    check('issuing more than the stock is refused', (await call('POST', '/maintenance-orders/' + wo.body.id + '/parts', { material_id: mat.id, quantity: s0 + 1000 })).status === 400);
    const ip = await call('POST', '/maintenance-orders/' + wo.body.id + '/parts', { material_id: mat.id, quantity: 2 });
    check('part issued from stock to the work order', ok(ip) && ip.body.material_txn_id > 0, ip.body);
    const s1 = Number((await call('GET', '/materials/' + mat.id)).body.current_stock);
    const pl = (await call('GET', '/maintenance-orders/' + wo.body.id + '/parts')).body;
    check('stock down, part listed, cost added to the order', Math.abs(s0 - 2 - s1) < 0.001 && pl.rows.length === 1 && Math.abs(Number(pl.order.cost) - c0 - Math.round(2 * Number(mat.unit_cost) * 100) / 100) < 0.011, [s0, s1, pl.order.cost, c0, mat.unit_cost]);
    check('part returned to stock', ok(await call('DELETE', '/maintenance-orders/' + wo.body.id + '/parts/' + pl.rows[0].id)) && Math.abs(Number((await call('GET', '/materials/' + mat.id)).body.current_stock) - s0) < 0.001);
    await call('POST', '/maintenance-orders/' + wo.body.id + '/parts', { material_id: mat.id, quantity: 1 });
    await call('PUT', '/maintenance-orders/' + wo.body.id, { status: 'completed', downtime_hours: 1.5 });
    check('no parts on a completed work order', (await call('POST', '/maintenance-orders/' + wo.body.id + '/parts', { material_id: mat.id, quantity: 1 })).status === 409);
    const sh = (await call('GET', '/devices/' + dev.id + '/service-history')).body;
    check('device service history with the order, parts and totals', sh.orders && sh.orders.some(function (o) { return o.id === wo.body.id && Number(o.parts) === 1; }) && sh.totals.orders >= 1 && sh.totals.downtime_hours >= 1.5, sh.totals);
    const old = { install_date: dev.install_date ? String(dev.install_date).slice(0, 10) : null, expected_life_years: dev.expected_life_years || null, replacement_cost: dev.replacement_cost || null };
    check('device lifecycle fields saved', ok(await call('PUT', '/devices/' + dev.id, { install_date: '2010-03-01', expected_life_years: 8, replacement_cost: 1200 })));
    const lc = (await call('GET', '/equipment/lifecycle')).body;
    const lr = lc.rows.filter(function (x) { return x.id === dev.id; })[0];
    check('lifecycle: past its expected life -> replace, in the replacement budget', lr && lr.life_status === 'replace' && lr.remaining_years < 0 && lc.summary.replace >= 1 && lc.summary.replacement_budget >= 1200, lr);
    await call('PUT', '/devices/' + dev.id, old);
    const se = (await call('GET', '/security-events?event_type=login_failed&pageSize=10')).body;
    check('security events listed and filtered', se.rows && se.rows.length > 0 && se.rows.every(function (x) { return x.event_type === 'login_failed'; }), se.rows && se.rows[0]);
    const vt = (await call('POST', '/auth/login', { username: 'viewer', password: PW })).body.token;
    check('viewer cannot read security events', (await call('GET', '/security-events', null, vt)).status === 403);
  }
  // ---------------- SRS 3.10 reorder alarm: stock below the minimum raises stock:<material>, restocking clears it ----------------
  {
    console.log('Reorder (low-stock) alarm');
    const ok = function (r) { return r.status >= 200 && r.status < 300; };
    const mat = ((await call('GET', '/materials?pageSize=200')).body.rows || []).filter(function (x) { return x.status === 'active' && Number(x.current_stock) > 0 && Number(x.current_stock) >= Number(x.min_stock); })[0];
    const min0 = Number(mat.min_stock);
    check('minimum raised above the stock', ok(await call('PUT', '/materials/' + mat.id, { min_stock: Number(mat.current_stock) + 100 })));
    const c1 = await call('POST', '/purchasing/stock-alerts/check', {});
    const open1 = ((await call('GET', '/alarms?status=open')).body.rows || []).filter(function (a) { return a.alarm_key === 'stock:' + mat.id; });
    check('low-stock alarm raised', ok(c1) && c1.body.raised >= 1 && open1.length === 1 && open1[0].level === 'minor', [c1.body, open1.length]);
    check('second check does not duplicate it', (await call('POST', '/purchasing/stock-alerts/check', {})).body.raised === 0);
    await call('PUT', '/materials/' + mat.id, { min_stock: min0 });
    const c2 = await call('POST', '/purchasing/stock-alerts/check', {});
    const open2 = ((await call('GET', '/alarms?status=open')).body.rows || []).filter(function (a) { return a.alarm_key === 'stock:' + mat.id; });
    check('alarm cleared once the stock is at the minimum', c2.body.cleared >= 1 && open2.length === 0, c2.body);
    check('the check needs a signed-in user', [401, 403].indexOf((await call('POST', '/purchasing/stock-alerts/check', {}, 'bad-token')).status) >= 0);
  }
  // ---------------- PRM-008 rejected products: reason codes, disposition, rejection rate ----------------
  {
    console.log('Rejected products');
    const ok = function (r) { return r.status >= 200 && r.status < 300; };
    const s0 = (await call('GET', '/harvest/rejections/summary')).body;
    check('rejection summary with demo data', s0.count > 0 && s0.by_reason.length > 0 && s0.rejection_pct !== null && s0.rejection_pct < 20, s0);
    const hv = ((await call('GET', '/harvest/records?pageSize=50')).body.rows || []).filter(function (h) { return Number(h.quantity_kg) > 10; })[0];
    check('unknown reason code refused', (await call('POST', '/product-rejections', { batch_id: hv.batch_id, rejected_on: hv.harvested_on.slice(0, 10), quantity_kg: 1, reason_code: 'bad_luck' })).status === 400);
    check('more than the harvest picked refused', (await call('POST', '/product-rejections', { batch_id: hv.batch_id, harvest_id: hv.id, rejected_on: hv.harvested_on.slice(0, 10), quantity_kg: Number(hv.quantity_kg) + 1, reason_code: 'decay' })).status === 400);
    check('recovered kg only for downgrade or rework', (await call('POST', '/product-rejections', { batch_id: hv.batch_id, rejected_on: hv.harvested_on.slice(0, 10), quantity_kg: 2, reason_code: 'decay', disposition: 'discard', recovered_kg: 1 })).status === 400);
    const cr = await call('POST', '/product-rejections', { batch_id: hv.batch_id, harvest_id: hv.id, rejected_on: hv.harvested_on.slice(0, 10), quantity_kg: 3.5, reason_code: 'sunscald', disposition: 'downgrade', recovered_kg: 2 });
    const crRow = ok(cr) ? (await call('GET', '/product-rejections/' + cr.body.id)).body : {};
    check('rejection recorded with a number', ok(cr) && /^RJ-\d{6}-\d{4}$/.test(crRow.rejection_no || ''), crRow);
    const s1 = (await call('GET', '/harvest/rejections/summary')).body;
    const sun = s1.by_reason.filter(function (x) { return x.key === 'sunscald'; })[0];
    check('summary counts it by reason', s1.count === s0.count + 1 && sun && sun.kg >= 3.5 && Math.abs(s1.recovered_kg - s0.recovered_kg - 2) < 0.01, [s0.count, s1.count, sun]);
    check('filter by reason', ((await call('GET', '/product-rejections?reason_code=sunscald')).body.rows || []).every(function (x) { return x.reason_code === 'sunscald'; }));
    check('rejection deleted', ok(await call('DELETE', '/product-rejections/' + cr.body.id)));
  }
  // ---------------- CRM-004 planting material; irrigation materials category ----------------
  {
    console.log('Seeds, seedlings and planting material');
    const ok = function (r) { return r.status >= 200 && r.status < 300; };
    const pl = (await call('GET', '/materials?planting=1&pageSize=200')).body.rows || [];
    check('planting filter returns seeds and seedlings only', pl.length >= 4 && pl.every(function (m) { return m.category_code === 'SEEDS' || m.category_code === 'PLANT'; }) && pl.some(function (m) { return m.category_code === 'PLANT'; }));
    const gr = pl.filter(function (m) { return m.propagation === 'grafted'; })[0];
    check('grafted seedlings carry variety and take rate', gr && gr.variety_name && Number(gr.germination_pct) > 0, gr);
    const ir = (await call('GET', '/materials?category_code=IRRIG')).body.rows || [];
    check('irrigation materials category in use', ir.length >= 3);
    check('unknown propagation type refused', (await call('PUT', '/materials/' + gr.id, { propagation: 'magic' })).status === 400);
    check('germination over 100 % refused', (await call('PUT', '/materials/' + gr.id, { germination_pct: 120 })).status === 400);
    check('take rate updated', ok(await call('PUT', '/materials/' + gr.id, { germination_pct: 93.5 })) && Number((await call('GET', '/materials/' + gr.id)).body.germination_pct) === 93.5);
  }
  // ---------------- AIH-008 treatment recommendations from the treatment register ----------------
  {
    console.log('Treatment advice');
    const ok = function (r) { return r.status >= 200 && r.status < 300; };
    const reg = (await call('GET', '/treatment-products?pageSize=100')).body;
    check('demo treatment register', reg.total >= 10, reg.total);
    const todayIso = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
    const batch = ((await call('GET', '/batches?pageSize=100&status=in_progress')).body.rows || []).filter(function (b) { return Number(b.area_m2) > 0 && String(b.start_date).slice(0, 10) <= todayIso && !b.harvest_date; })[0];
    check('batches filter by greenhouse', ((await call('GET', '/batches?pageSize=50&greenhouse_id=' + batch.greenhouse_id)).body.rows || []).every(function (b) { return Number(b.greenhouse_id) === Number(batch.greenhouse_id); }));
    const a = (await call('GET', '/ai/treatment-advice?pest=THRIPS&batch_id=' + batch.id + '&severity=1')).body;
    check('advice ranks register options for the batch', a.pest && a.pest.code === 'THRIPS' && a.options.length >= 2 && a.options[0].rank === 1 && a.batch && a.batch.id === batch.id, a);
    check('low severity puts non-chemical first', a.ipm_first === true && (a.options.filter(function (o) { return o.usable; })[0] || {}).method !== 'chemical');
    const bio = a.options.filter(function (o) { return o.method === 'biological'; })[0];
    check('quantity for the batch area and a treatment prefill', bio && bio.need && bio.need.qty > 0 && bio.prefill.batch_id === batch.id && bio.prefill.pest_code === 'THRIPS', bio);
    // a product with a 300-day PHI is blocked for a growing batch
    const np = await call('POST', '/treatment-products', { pest_code: 'THRIPS', method: 'chemical', product_name: 'Smoke long-PHI product', active_ingredient: 'testium', moa_group: 'IRAC 99', dose: 1, dose_unit: 'ml/L', water_l_per_100m2: 100, rei_hours: 12, phi_days: 300 });
    check('register entry added', ok(np), np.body);
    const a2 = (await call('GET', '/ai/treatment-advice?pest=THRIPS&batch_id=' + batch.id)).body;
    const lp = a2.options.filter(function (o) { return o.product_name === 'Smoke long-PHI product'; })[0];
    check('PHI past the expected harvest blocks the option', lp && !lp.usable && lp.blocked.some(function (b) { return b.code === 'phi'; }) && a2.options[a2.options.length - 1].product_name === 'Smoke long-PHI product', lp);
    check('concentration without spray volume refused', (await call('POST', '/treatment-products', { pest_code: 'THRIPS', method: 'chemical', product_name: 'X', dose: 1, dose_unit: 'g/L' })).status === 400);
    check('unknown pest refused in the register', (await call('POST', '/treatment-products', { pest_code: 'NOPE', method: 'cultural', product_name: 'X' })).status === 400);
    const ov = (await call('GET', '/ai/treatment-advice')).body;
    check('without a pest: register overview per pest', (ov.pests || []).some(function (p) { return p.code === 'THRIPS' && p.options >= 2; }), ov);
    check('unknown pest is 404 for advice', (await call('GET', '/ai/treatment-advice?pest=NOPE')).status === 404);
    check('register entry deleted', ok(await call('DELETE', '/treatment-products/' + np.body.id)));
  }
  // ---------------- Climate prediction (SRS 4.2.8) ----------------
  {
    console.log('Climate forecast');
    const cf = await call('GET', '/ai/climate-forecast?hours=24');
    const t = cf.body.metrics && cf.body.metrics.temperature;
    check('climate forecast for 24 h with a backtest', cf.status === 200 && t && t.points.length === 24 && t.backtest && t.backtest.days >= 3 && t.backtest.mae > 0, cf.body && t && t.backtest);
    check('forecast beats holding the last value for humidity', cf.body.metrics.humidity && cf.body.metrics.humidity.backtest && cf.body.metrics.humidity.backtest.mae < cf.body.metrics.humidity.backtest.mae_persistence, cf.body.metrics.humidity && cf.body.metrics.humidity.backtest);
    check('hours limited to 48', (await call('GET', '/ai/climate-forecast?hours=99')).status === 400);
    const g1 = ((await call('GET', '/greenhouses?pageSize=1')).body.rows || [])[0];
    check('integer maximum enforced (scouting severity 0-4)', (await call('POST', '/scouting-records', { greenhouse_id: g1.id, observed_on: day(0), pest_code: 'APHID', severity: 9 })).status === 400);
    check('unknown greenhouse 404', (await call('GET', '/ai/climate-forecast?greenhouse_id=999999')).status === 404);
  }
  // ---------------- Production cost prediction (SRS 3.13) ----------------
  {
    console.log('Cost forecast');
    const cf = (await call('GET', '/ai/cost-forecast')).body;
    const r = (cf.rows || []).filter(function (x) { return x.predicted_total !== null; })[0];
    check('cost forecast for growing batches', cf.rows && cf.rows.length > 0 && r && r.predicted_total >= r.cost_to_date && r.rate_per_m2_day > 0, cf.rows && cf.rows[0]);
    check('cost per kg from predicted yield', r && r.predicted_kg > 0 && Math.abs(r.predicted_cost_per_kg - r.predicted_total / r.predicted_kg) < 0.02, r);
    check('backtest reported', cf.backtest === null || (cf.backtest.batches >= 1 && cf.backtest.mape_pct >= 0), cf.backtest);
    const one = (await call('GET', '/ai/cost-forecast?greenhouse_id=' + r.greenhouse_id)).body;
    check('filter by greenhouse', one.rows.every(function (x) { return x.greenhouse_id === r.greenhouse_id; }) && one.rows.length >= 1);
  }
  // ---------------- AIH-009 image-based crop health history ----------------
  {
    console.log('Image inference history');
    const hh = (await call('GET', '/vision/health-history?days=90')).body;
    check('crop health history with growth trend', hh.photos > 0 && hh.analysed > 0 && Array.isArray(hh.series) && hh.trend && 'canopy_pp_per_week' in hh.trend, { p: hh.photos, a: hh.analysed, i: hh.inferences, t: hh.trend });
    check('history days limited', (await call('GET', '/vision/health-history?days=2')).status === 400);
  }
  // ---------------- per-device poll interval ----------------
  {
    console.log('Device poll interval');
    const ok = function (r) { return r.status >= 200 && r.status < 300; };
    const sen = ((await call('GET', '/devices?pageSize=100')).body.rows || []).filter(function (x) { return x.device_type === 'sensor' && x.protocol === 'simulated' && x.status === 'online'; })[0];
    check('poll interval below the engine cycle refused', (await call('PUT', '/devices/' + sen.id, { poll_interval_s: 2 })).status === 400);
    check('poll interval set', ok(await call('PUT', '/devices/' + sen.id, { poll_interval_s: 3600 })));
    await sleep(7000); // let the engine pick it up and make its one read
    const since = new Date().toISOString();
    await sleep(16000);
    const slow = ((await call('GET', '/devices/' + sen.id + '/comm-log?dir=read')).body.entries || []).filter(function (e) { return e.at > since; }).length;
    check('device read once an hour is not read every cycle', slow === 0, slow);
    check('poll interval cleared', ok(await call('PUT', '/devices/' + sen.id, { poll_interval_s: null })));
    await sleep(6000);
    const since2 = new Date().toISOString();
    await sleep(11000);
    const fast = ((await call('GET', '/devices/' + sen.id + '/comm-log?dir=read')).body.entries || []).filter(function (e) { return e.at > since2; }).length;
    check('read every cycle again', fast >= 2, fast);
  }
  {
    console.log('Schema history');
    const r = await call('GET', '/system/schema');
    const b = r.body || {};
    check('schema history readable', r.status === 200 && Array.isArray(b.rows), r.status);
    check('schema id is 12 hex characters', /^[0-9a-f]{12}$/.test(b.schema_id || ''), b.schema_id);
    check('a start of this version and schema is recorded', (b.rows || []).some(function (x) { return x.app_version === b.app_version && x.schema_id === b.schema_id && x.status === 'ok'; }));
    check('first start lists the tables it created', (b.rows || []).some(function (x) { return x.n_changes > 0 && Array.isArray(x.changes); }));
  }
  {
    console.log('JSON and XML import');
    const b64x = function (s) { return Buffer.from(s, 'utf8').toString('base64'); };
    const cat = ((await call('GET', '/material-categories?pageSize=5')).body.rows || [])[0];
    const st = String(Date.now()).slice(-7);
    const json = JSON.stringify({ exported: 'smoke', materials: [{ code: 'JX-' + st + '-1', name: 'JSON slab', category_code: cat.code, unit: 'pcs', min_stock: 4 }, { code: 'JX-' + st + '-2', name: 'Bad', category_code: cat.code, unit: 'pcs', min_stock: 'x' }] });
    const pj = (await call('POST', '/import/preview', { target: 'materials', file: b64x(json), filename: 'materials.json' })).body;
    check('JSON import preview maps fields and finds the bad row', pj.counts && pj.counts.create === 1 && pj.counts.error === 1, pj.counts || pj);
    const xml = '<?xml version="1.0"?><materials><material code="JX-' + st + '-3"><name>XML clips &amp; hooks</name><category_code>' + cat.code + '</category_code><unit>box</unit><min_stock>2</min_stock></material></materials>';
    const rx = (await call('POST', '/import/run', { target: 'materials', file: b64x(xml), filename: 'materials.xml' })).body;
    check('XML import creates the record', rx.counts && rx.counts.created === 1 && rx.counts.failed === 0, rx);
    const got = ((await call('GET', '/materials?pageSize=5&search=JX-' + st + '-3')).body.rows || [])[0];
    check('XML entities decoded and category looked up by code', got && got.name === 'XML clips & hooks' && got.category_id === cat.id, got);
    const xxe = await call('POST', '/import/preview', { target: 'materials', file: b64x('<!DOCTYPE m [<!ENTITY e SYSTEM "file:///c:/windows/win.ini">]><m><x><name>&e;</name></x></m>'), filename: 'm.xml' });
    check('XML with a DOCTYPE refused', xxe.status === 400 && /DOCTYPE/.test(xxe.body && xxe.body.message || ''), xxe.body);
    const nest = await call('POST', '/import/preview', { target: 'materials', file: b64x('[{"code":"N","name":{"en":"x"}}]'), filename: 'm.json' });
    check('nested JSON values refused', nest.status === 400, nest.status);
  }
  {
    console.log('Engineering formulas (both references)');
    const cat = (await call('GET', '/engineering/formulas')).body;
    check('formula catalog lists every group', cat && cat.count >= 120 && ['climate', 'crop', 'water', 'inventory', 'production', 'quality', 'reliability', 'signal', 'anomaly'].every(function (g) { return cat.groups[g]; }), cat && cat.count);
    const calc = async function (name, args) { const x = await call('POST', '/engineering/calc', { name: name, args: args }); return x.body && x.body.result; };
    check('VPD at 25 °C / 70 % = 0.95 kPa', Math.abs((await calc('climate.vpd', [25, 70])) - 0.95) < 0.005);
    check('DLI 300 umol/m2/s for 16 h = 17.28', Math.abs((await calc('crop.dli', [300, 57600])) - 17.28) < 1e-9);
    check('EOQ 12000/40/3 rounds to 566', Math.round(await calc('inventory.eoq', [12000, 40, 3])) === 566);
    const oee = await calc('production.oee', [{ ppt: 480, rt: 420, ict: 0.5, total: 780, good: 760 }]);
    check('OEE example 79.17 %', oee && Math.abs(oee.oee * 100 - 79.17) < 0.005, oee);
    check('Cpk example 1.33', Math.abs((await calc('quality.cpk', [10.10, 9.90, 10.02, 0.02])) - 1.333) < 0.001);
    check('unknown formula refused', (await call('POST', '/engineering/calc', { name: 'no.such' })).status === 400);
    check('oversized DES refused', (await call('POST', '/engineering/calc', { name: 'anomaly.des', args: [{ arrival_rate: 1000, horizon: 1e6, stations: [{ servers: 1, service: { mean: 0.001 } }] }] })).status === 400);
    const inv = (await call('GET', '/engineering/inventory-policy?days=90')).body;
    check('inventory policy per material (EOQ, SS, ROP, ABC)', inv && Array.isArray(inv.rows) && inv.rows.length > 0 && inv.rows.every(function (x) { return 'eoq' in x && 'reorder_point' in x && 'abc' in x; }), inv && inv.message);
    const fk = (await call('GET', '/engineering/finance-kpis')).body;
    check('finance ratios: CCC = DIO + DSO - DPO', fk && (fk.ccc === null || Math.abs(fk.ccc - (fk.dio + fk.dso - fk.dpo)) < 0.15), fk);
    const rel = (await call('GET', '/engineering/reliability')).body;
    check('reliability: MTBF / MTTR rows and Weibull per type', rel && Array.isArray(rel.rows) && Array.isArray(rel.weibull), rel && rel.message);
    const gh1 = ((await call('GET', '/greenhouses?pageSize=1')).body.rows || [])[0];
    const ph = (await call('GET', '/engineering/climate-physics/' + gh1.id)).body;
    check('climate physics: VPD and dew point below the air temperature', ph && (ph.note || (ph.vpd_kpa > 0 && ph.dew_point_c < ph.temperature)), ph);
    const env = (await call('GET', '/climate/' + gh1.id)).body;
    check('engine derives vpd and dew_margin for rules', env && env.env && (!env.env.temperature || (env.env.vpd && env.env.vpd.derived && env.env.dew_margin)), env && Object.keys(env.env || {}));
    check('alarm state machine readable', (await call('GET', '/engineering/alarm-states')).status === 200);
    check('alarm debounce setting validated', (await call('PUT', '/settings', { 'control.alarm_on_delay_s': '99999' })).status === 400);
  }
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})().catch(function (e) { console.error(e); process.exit(1); });
