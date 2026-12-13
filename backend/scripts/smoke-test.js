'use strict';
/**
 * End-to-end smoke test against a running API (npm run backend). Exercises the main
 * SRS acceptance paths in simulation. Usage: node backend/scripts/smoke-test.js [--slow]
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

  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})().catch(function (e) { console.error(e); process.exit(1); });
