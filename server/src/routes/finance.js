'use strict';
/**
 * Currencies and exchange rates (SRS 8.4).
 *
 * One base currency (settings finance.base_currency) is what the ledger, reports and stock values are kept in.
 * Sales and purchase orders, invoices and expenses may be in any activated currency; each document stores the rate
 * (base units per 1 unit) of its date, taken from exchange_rates (latest on or before the date), and keeps it.
 * Payments store their own day's rate; the difference against the invoice rate is the exchange gain or loss.
 *
 * The base currency can be changed only while no document is in another currency and no rate is entered: the
 * change then only relabels the books (e.g. a site installed with the wrong default); amounts are not converted.
 */
const { Router, bad, notFound, conflict } = require('../lib/http');
const { requirePerm, audit } = require('../lib/auth');
const { coerce } = require('../lib/resource');
const fx = require('../lib/fx');
const fin = require('../finSchema');
const db = require('../db');
const r = new Router();
const q = function (sql, p) { return db.query(sql, p); };

// Reference data for any signed-in user (order and party forms offer the active currencies)
r.get('/finance/currencies', async function () {
  const base = await fx.base(q);
  const rows = await db.query('SELECT c.code, c.name, c.name_zh, c.symbol, c.decimals, c.is_active, ' +
    '(SELECT rate FROM exchange_rates x WHERE x.currency=c.code ORDER BY rate_date DESC LIMIT 1) AS last_rate, ' +
    '(SELECT rate_date FROM exchange_rates x WHERE x.currency=c.code ORDER BY rate_date DESC LIMIT 1) AS last_rate_date, ' +
    '(SELECT COUNT(*) FROM exchange_rates x WHERE x.currency=c.code) AS rates ' +
    'FROM currencies c ORDER BY c.is_active DESC, c.code');
  rows.forEach(function (c) { c.is_base = c.code === base; c.is_active = Number(c.is_active) === 1 || c.is_base; });
  return { base: base, currencies: rows };
});

r.put('/finance/currencies/:code', requirePerm('finance:write'), async function (req) {
  const code = String(req.params.code || '').toUpperCase();
  const c = await db.one('SELECT code, is_active FROM currencies WHERE code=?', [code]);
  if (!c) throw notFound('No such currency');
  const active = coerce('is_active', { type: 'bool' }, (req.body || {}).is_active) ? 1 : 0;
  if (!active) {
    if (code === await fx.base(q)) throw conflict('The base currency cannot be deactivated');
    const open = await db.one("SELECT COUNT(*) AS n FROM invoices WHERE currency=? AND status IN ('open','partial','overdue')", [code]);
    if (Number(open.n)) throw conflict(open.n + ' open invoice(s) in ' + code + ' must be settled or cancelled first');
  }
  await db.query('UPDATE currencies SET is_active=? WHERE code=?', [active, code]);
  await audit(req, 'update', 'currencies', null, { code: code, is_active: active });
  return { ok: true, code: code, is_active: !!active };
});

/** Whether the base currency may still be changed, and why not. */
async function baseLock(base) {
  const why = [];
  for (const t of fin.DOCS) {
    const n = await db.one('SELECT COUNT(*) AS n FROM `' + t + '` WHERE currency<>?', [base]);
    if (Number(n.n)) why.push(n.n + ' ' + t.replace(/_/g, ' ') + ' in another currency');
  }
  const rates = await db.one('SELECT COUNT(*) AS n FROM exchange_rates');
  if (Number(rates.n)) why.push(rates.n + ' exchange rate(s) entered');
  return why;
}

r.get('/finance/base-currency', requirePerm('finance:read'), async function () {
  const base = await fx.base(q);
  const why = await baseLock(base);
  return { base: base, can_change: why.length === 0, reasons: why };
});

r.put('/finance/base-currency', requirePerm('finance:write'), async function (req) {
  const code = String((req.body || {}).code || '').trim().toUpperCase();
  if (!(await db.one('SELECT code FROM currencies WHERE code=?', [code]))) throw bad('code: not in the currency list', { field: 'code' });
  const base = await fx.base(q);
  if (code === base) return { ok: true, base: base, changed: false };
  const why = await baseLock(base);
  if (why.length) throw conflict('The base currency can no longer be changed: ' + why.join('; '));
  await db.transaction(async function (c) {
    await c.query("UPDATE settings SET svalue=? WHERE skey='finance.base_currency'", [code]);
    await c.query('UPDATE currencies SET is_active=1 WHERE code=?', [code]);
    for (const t of fin.DOCS) await c.query('UPDATE `' + t + '` SET currency=? WHERE currency=?', [code, base]);
    await c.query('UPDATE customers SET currency=NULL WHERE currency=?', [base]);
    await c.query('UPDATE suppliers SET currency=NULL WHERE currency=?', [base]);
  });
  await audit(req, 'update', 'settings', null, { 'finance.base_currency': code, was: base });
  return { ok: true, base: code, changed: true };
});

r.get('/finance/rates', requirePerm('finance:read'), async function (req) {
  const where = []; const p = [];
  if (req.query.currency) { where.push('x.currency=?'); p.push(String(req.query.currency).toUpperCase()); }
  if (req.query.from) { where.push('x.rate_date>=?'); p.push(coerce('from', { type: 'date' }, req.query.from)); }
  if (req.query.to) { where.push('x.rate_date<=?'); p.push(coerce('to', { type: 'date' }, req.query.to)); }
  const limit = Math.min(parseInt(req.query.limit, 10) || 200, 1000);
  return db.query('SELECT x.id, x.currency, x.rate_date, x.rate, x.source, x.created_at, u.display_name AS created_by_name FROM exchange_rates x ' +
    'LEFT JOIN users u ON u.id=x.created_by' + (where.length ? ' WHERE ' + where.join(' AND ') : '') + ' ORDER BY x.rate_date DESC, x.currency LIMIT ' + limit, p);
});

/** Rate that a document of this currency and date would get (for forms). */
r.get('/finance/rate', async function (req) {
  const cur = String(req.query.currency || '').toUpperCase();
  const date = coerce('date', { type: 'date' }, req.query.date || db.formatDate(new Date()).slice(0, 10));
  try { return { currency: cur, date: date, rate: await fx.rateOn(q, cur, date), base: await fx.base(q) }; }
  catch (e) { if (e.code === 'no_rate') return { currency: cur, date: date, rate: null, base: await fx.base(q), message: e.message }; throw e; }
});

/** Enter (or correct) the rate of one currency on one day. Documents already dated keep the rate they took. */
r.post('/finance/rates', requirePerm('finance:write'), async function (req) {
  const b = req.body || {};
  const base = await fx.base(q);
  const cur = String(b.currency || '').trim().toUpperCase();
  if (cur === base) throw bad('currency: the base currency has no rate (it is 1)', { field: 'currency' });
  const c = await db.one('SELECT code FROM currencies WHERE code=?', [cur]);
  if (!c) throw bad('currency: not in the currency list', { field: 'currency' });
  const date = coerce('rate_date', { type: 'date', required: true }, b.rate_date);
  const rate = coerce('rate', { type: 'number', required: true, min: 0.00000001, max: 1e9 }, b.rate);
  const source = coerce('source', { type: 'string', max: 60 }, b.source) || null;
  await db.query('UPDATE currencies SET is_active=1 WHERE code=?', [cur]);
  const old = await db.one('SELECT id FROM exchange_rates WHERE currency=? AND rate_date=?', [cur, date]);
  let id;
  if (old) { id = old.id; await db.query('UPDATE exchange_rates SET rate=?, source=?, created_by=? WHERE id=?', [rate, source, req.user.id, id]); }
  else id = (await db.query('INSERT INTO exchange_rates (currency, rate_date, rate, source, created_by) VALUES (?,?,?,?,?)', [cur, date, rate, source, req.user.id])).insertId;
  await audit(req, old ? 'update' : 'create', 'exchange_rates', id, { currency: cur, rate_date: date, rate: rate });
  return { id: id, currency: cur, rate_date: date, rate: rate, replaced: !!old };
});

r.del('/finance/rates/:id', requirePerm('finance:write'), async function (req) {
  const x = await db.one('SELECT id, currency, rate_date FROM exchange_rates WHERE id=?', [req.params.id]);
  if (!x) throw notFound('No such rate');
  await db.query('DELETE FROM exchange_rates WHERE id=?', [x.id]);
  await audit(req, 'delete', 'exchange_rates', x.id, { currency: x.currency, rate_date: x.rate_date });
  return { ok: true };
});

// ------------------------------------------------------------------ cash-flow statement (SRS 3.15, direct method)
/*
 * Money that actually moved in the period, from the documents (no posting needed), in the base currency:
 *   in   customer payments received (amount x the payment's rate)
 *   out  supplier bills paid, operating expenses (on their date), wages paid (net, on the payment date)
 * Payroll deductions owed to the authorities and loans or capital are not recorded in this system, so they do not appear.
 * The bank account 1000 in the posted ledger is shown beside it, for reconciliation.
 */
async function cashFlow(from, to) {
  const months = [];
  for (let d = new Date(from.slice(0, 7) + '-01T00:00:00Z'); d.toISOString().slice(0, 7) <= to.slice(0, 7); d.setUTCMonth(d.getUTCMonth() + 1)) months.push(d.toISOString().slice(0, 7));
  const M = {}; months.forEach(function (m) { M[m] = { month: m, receipts: 0, suppliers: 0, expenses: 0, wages: 0 }; });
  const add = function (rows, key) { rows.forEach(function (x) { if (M[x.m]) M[x.m][key] = r2(M[x.m][key] + Number(x.v)); }); };
  add(await db.query("SELECT DATE_FORMAT(p.pay_date,'%Y-%m') AS m, SUM(p.amount*p.fx_rate) AS v FROM payments p JOIN invoices i ON i.id=p.invoice_id WHERE i.kind='ar' AND p.pay_date BETWEEN ? AND ? GROUP BY m", [from, to]), 'receipts');
  add(await db.query("SELECT DATE_FORMAT(p.pay_date,'%Y-%m') AS m, SUM(p.amount*p.fx_rate) AS v FROM payments p JOIN invoices i ON i.id=p.invoice_id WHERE i.kind='ap' AND p.pay_date BETWEEN ? AND ? GROUP BY m", [from, to]), 'suppliers');
  add(await db.query("SELECT DATE_FORMAT(exp_date,'%Y-%m') AS m, SUM(amount*fx_rate) AS v FROM expenses WHERE exp_date BETWEEN ? AND ? GROUP BY m", [from, to]), 'expenses');
  add(await db.query("SELECT DATE_FORMAT(paid_at,'%Y-%m') AS m, SUM(net) AS v FROM payroll_runs WHERE status='paid' AND DATE(paid_at) BETWEEN ? AND ? GROUP BY m", [from, to]), 'wages');
  const monthly = months.map(function (m) { const x = M[m]; x.net = r2(x.receipts - x.suppliers - x.expenses - x.wages); return x; });
  let cum = 0; monthly.forEach(function (x) { cum = r2(cum + x.net); x.cumulative = cum; });
  const tot = { receipts: 0, suppliers: 0, expenses: 0, wages: 0, net: 0 };
  monthly.forEach(function (x) { Object.keys(tot).forEach(function (k) { tot[k] = r2(tot[k] + x[k]); }); });
  const byMethod = await db.query("SELECT p.method, SUM(IF(i.kind='ar', p.amount*p.fx_rate, 0)) AS cash_in, SUM(IF(i.kind='ap', p.amount*p.fx_rate, 0)) AS cash_out, COUNT(*) AS n FROM payments p JOIN invoices i ON i.id=p.invoice_id WHERE p.pay_date BETWEEN ? AND ? GROUP BY p.method ORDER BY SUM(p.amount*p.fx_rate) DESC", [from, to]);
  const byCategory = await db.query('SELECT category, SUM(amount*fx_rate) AS amount FROM expenses WHERE exp_date BETWEEN ? AND ? GROUP BY category ORDER BY amount DESC', [from, to]);
  const bank = await db.one("SELECT COALESCE(SUM(CASE WHEN j.entry_date < ? THEN l.debit - l.credit END),0) AS opening, COALESCE(SUM(CASE WHEN j.entry_date BETWEEN ? AND ? THEN l.debit - l.credit END),0) AS movement " +
    "FROM gl_lines l JOIN gl_journals j ON j.id=l.journal_id AND j.status='posted' JOIN gl_accounts a ON a.id=l.account_id WHERE a.code='1000' AND j.entry_date <= ?", [from, from, to, to]);
  const ledger = require('./ledger');
  const pending = await ledger.accountIds(q).then(function (A) { return ledger.pendingDocs(q, A, to); }).catch(function () { return null; });
  return {
    period: { from: from, to: to }, base_currency: await fx.base(q), totals: tot, monthly: monthly,
    operating: [
      { key: 'receipts', label: 'Receipts from customers', amount: tot.receipts },
      { key: 'suppliers', label: 'Paid to suppliers', amount: -tot.suppliers },
      { key: 'expenses', label: 'Operating expenses', amount: -tot.expenses },
      { key: 'wages', label: 'Wages paid (net)', amount: -tot.wages }
    ],
    by_method: byMethod.map(function (x) { return { method: x.method, cash_in: r2(x.cash_in), cash_out: r2(x.cash_out), count: Number(x.n) }; }),
    expenses_by_category: byCategory.map(function (x) { return { category: x.category, amount: r2(x.amount) }; }),
    ledger_bank: { opening: r2(bank.opening), movement: r2(bank.movement), closing: r2(Number(bank.opening) + Number(bank.movement)), unposted: pending ? pending.length : null }
  };
}
r.get('/finance/cash-flow', requirePerm('finance:read'), async function (req) {
  const today = db.today();
  const from = req.query.from ? coerce('from', { type: 'date' }, req.query.from) : today.slice(0, 4) + '-01-01';
  const to = req.query.to ? coerce('to', { type: 'date' }, req.query.to) : today;
  if (to < from) throw bad('to must be on or after from');
  if (Number(to.slice(0, 4)) - Number(from.slice(0, 4)) > 5) throw bad('Period: at most 5 years');
  return cashFlow(from, to);
});

// ------------------------------------------------------------------ greenhouse profitability (SRS 3.15)
/*
 * Revenue and cost per greenhouse for a period, in the base currency.
 *   revenue    customer invoices issued in the period, line by line through the sales order to the batch's greenhouse
 *              (lines without a batch and manual invoices stay unallocated)
 *   direct     materials issued to the greenhouse's batches or production orders, completed task hours x the worker's
 *              rate, metered electricity, heating and water x the rates in Settings -> Costs, expenses booked to it
 *   overhead   expenses without a greenhouse plus payroll not already costed through task hours, shared by area
 * contribution = revenue - direct; profit = contribution - overhead share.
 */
async function greenhouseProfit(from, to) {
  const st = {}; (await db.query("SELECT skey, svalue FROM settings WHERE skey LIKE 'cost.%'")).forEach(function (x) { st[x.skey] = Number(x.svalue) || 0; });
  const ghs = await db.query('SELECT id, code, name, area_m2 FROM greenhouses ORDER BY code');
  const G = {}; ghs.forEach(function (g) { G[g.id] = { id: g.id, code: g.code, name: g.name, area_m2: Number(g.area_m2) || 0, revenue: 0, materials: 0, labour: 0, electricity: 0, heating: 0, water: 0, expenses: 0, harvest_kg: 0 }; });
  const put = function (rows, key) { let un = 0; rows.forEach(function (x) { if (x.gh && G[x.gh]) G[x.gh][key] = r2(G[x.gh][key] + Number(x.v)); else un += Number(x.v); }); return r2(un); };
  // Revenue: invoice subtotal shared over its order's lines (so discounts or edits after invoicing stay consistent)
  const revAll = await db.one("SELECT IFNULL(SUM(subtotal*fx_rate),0) AS v FROM invoices WHERE kind='ar' AND status<>'cancelled' AND issue_date BETWEEN ? AND ?", [from, to]);
  const rev = await db.query("SELECT b.greenhouse_id AS gh, SUM(l.amount / NULLIF(so.subtotal,0) * i.subtotal * i.fx_rate) AS v FROM invoices i JOIN sales_orders so ON so.id=i.sales_order_id JOIN sales_order_lines l ON l.sales_order_id=so.id " +
    "JOIN batches b ON b.id=l.batch_id WHERE i.kind='ar' AND i.status<>'cancelled' AND i.issue_date BETWEEN ? AND ? GROUP BY b.greenhouse_id", [from, to]);
  put(rev, 'revenue');
  const allocatedRev = rev.reduce(function (s, x) { return s + Number(x.v); }, 0);
  const unRevenue = r2(Number(revAll.v) - allocatedRev);
  put(await db.query("SELECT COALESCE(b.greenhouse_id, po.greenhouse_id) AS gh, -SUM(mt.quantity * IFNULL(mt.unit_cost, m.unit_cost)) AS v FROM material_transactions mt JOIN materials m ON m.id=mt.material_id " +
    "LEFT JOIN batches b ON b.id=mt.batch_id LEFT JOIN production_orders po ON po.id=mt.production_order_id WHERE mt.quantity < 0 AND DATE(mt.created_at) BETWEEN ? AND ? AND (mt.batch_id IS NOT NULL OR mt.production_order_id IS NOT NULL) GROUP BY gh", [from, to]), 'materials');
  const lab = await db.query("SELECT t.greenhouse_id AS gh, SUM(t.labor_hours * IFNULL(e.hourly_rate,0)) AS v FROM operation_tasks t LEFT JOIN employees e ON e.id=t.employee_id WHERE t.status='completed' AND DATE(COALESCE(t.actual_end, t.plan_end)) BETWEEN ? AND ? GROUP BY t.greenhouse_id", [from, to]);
  put(lab, 'labour');
  const taskLabour = lab.reduce(function (s, x) { return s + Number(x.v); }, 0);
  (await db.query('SELECT greenhouse_id AS gh, resource, SUM(amount) AS amt FROM resource_usage WHERE usage_date BETWEEN ? AND ? AND greenhouse_id IS NOT NULL GROUP BY greenhouse_id, resource', [from, to])).forEach(function (x) {
    const g = G[x.gh]; if (!g) return;
    const a = Number(x.amt) || 0;
    if (x.resource === 'energy_kwh') g.electricity = r2(g.electricity + a * (st['cost.electricity_per_kwh'] || 0));
    if (x.resource === 'heating_kwh') { g.heating = r2(g.heating + a * (st['cost.heating_per_kwh'] || st['cost.electricity_per_kwh'] || 0)); g.electricity = r2(g.electricity - a * (st['cost.electricity_per_kwh'] || 0)); }
    if (x.resource === 'water_l') g.water = r2(g.water + a / 1000 * (st['cost.water_per_m3'] || 0));
  });
  const unExpenses = put(await db.query('SELECT greenhouse_id AS gh, SUM(amount*fx_rate) AS v FROM expenses WHERE exp_date BETWEEN ? AND ? GROUP BY greenhouse_id', [from, to]), 'expenses');
  put(await db.query('SELECT b.greenhouse_id AS gh, SUM(h.quantity_kg) AS v FROM harvest_records h JOIN batches b ON b.id=h.batch_id WHERE h.harvested_on BETWEEN ? AND ? GROUP BY b.greenhouse_id', [from, to]), 'harvest_kg');
  const pay = await db.one("SELECT IFNULL(SUM(gross),0) AS v FROM payroll_runs WHERE status IN ('approved','paid') AND period_end BETWEEN ? AND ?", [from, to]);
  const payrollOverhead = r2(Math.max(0, Number(pay.v) - taskLabour));
  const overhead = r2(unExpenses + payrollOverhead);
  const area = ghs.reduce(function (s, g) { return s + (Number(g.area_m2) || 0); }, 0);
  const rows = ghs.map(function (g0) {
    const g = G[g0.id];
    g.direct = r2(g.materials + g.labour + g.electricity + g.heating + g.water + g.expenses);
    g.contribution = r2(g.revenue - g.direct);
    g.overhead = area ? r2(overhead * g.area_m2 / area) : 0;
    g.profit = r2(g.contribution - g.overhead);
    g.margin_pct = g.revenue ? Math.round(1000 * g.profit / g.revenue) / 10 : null;
    g.profit_per_m2 = g.area_m2 ? r2(g.profit / g.area_m2) : null;
    g.cost_per_kg = g.harvest_kg ? r2((g.direct + g.overhead) / g.harvest_kg) : null;
    return g;
  });
  const total = { revenue: 0, direct: 0, contribution: 0, overhead: 0, profit: 0 };
  rows.forEach(function (g) { Object.keys(total).forEach(function (k) { total[k] = r2(total[k] + g[k]); }); });
  return { period: { from: from, to: to }, base_currency: await fx.base(q), rows: rows, total: total,
    unallocated: { revenue: unRevenue, expenses: unExpenses, payroll_not_in_tasks: payrollOverhead, overhead: overhead, area_m2: r2(area) } };
}
r.get('/finance/greenhouse-profit', requirePerm('finance:read'), async function (req) {
  const today = db.today();
  const from = req.query.from ? coerce('from', { type: 'date' }, req.query.from) : today.slice(0, 8) + '01';
  const to = req.query.to ? coerce('to', { type: 'date' }, req.query.to) : today;
  if (to < from) throw bad('to must be on or after from');
  return greenhouseProfit(from, to);
});

// ------------------------------------------------------------------ budgets (SRS 3.15)
/*
 * A budget is a fiscal year of monthly amounts per revenue or expense account, for the whole farm (greenhouse 0) or
 * per greenhouse. Draft budgets are edited freely; approval (finance:approve) locks them. The comparison takes the
 * actuals from posted ledger journals (Finance → General Ledger → Post operations), in the base currency:
 *   revenue  actual = credit - debit, favourable when actual > budget
 *   expense  actual = debit - credit, favourable when actual < budget
 * One account is budgeted either for the whole farm or per greenhouse, not both, so totals never count twice.
 */
const BUDGET_TYPES = ['revenue', 'expense'];
const r2 = function (x) { return Math.round(Number(x || 0) * 100) / 100; };

async function budgetOr404(id) {
  const b = await db.one('SELECT b.*, u.display_name AS created_by_name, a.display_name AS approved_by_name FROM budgets b LEFT JOIN users u ON u.id=b.created_by LEFT JOIN users a ON a.id=b.approved_by WHERE b.id=?', [id]);
  if (!b) throw notFound('No such budget');
  return b;
}
function budgetFields(b, partial) {
  const o = {};
  if (!partial || b.code !== undefined) o.code = coerce('code', { type: 'string', required: true, max: 40 }, b.code);
  if (!partial || b.name !== undefined) o.name = coerce('name', { type: 'string', required: true, max: 150 }, b.name);
  if (!partial || b.fiscal_year !== undefined) o.fiscal_year = coerce('fiscal_year', { type: 'int', required: true, min: 2000, max: 2100 }, b.fiscal_year);
  if (b.notes !== undefined) o.notes = coerce('notes', { type: 'string', max: 500 }, b.notes) || null;
  return o;
}

r.get('/finance/budgets', requirePerm('finance:read'), async function (req) {
  const p = []; let w = '';
  if (req.query.year) { w = ' WHERE b.fiscal_year=?'; p.push(coerce('year', { type: 'int' }, req.query.year)); }
  return db.query('SELECT b.*, u.display_name AS approved_by_name, (SELECT IFNULL(SUM(amount),0) FROM budget_lines l JOIN gl_accounts a ON a.id=l.account_id WHERE l.budget_id=b.id AND a.acct_type=\'revenue\') AS revenue, ' +
    '(SELECT IFNULL(SUM(amount),0) FROM budget_lines l JOIN gl_accounts a ON a.id=l.account_id WHERE l.budget_id=b.id AND a.acct_type=\'expense\') AS expense, ' +
    '(SELECT COUNT(DISTINCT account_id, greenhouse_id) FROM budget_lines l WHERE l.budget_id=b.id) AS line_count FROM budgets b LEFT JOIN users u ON u.id=b.approved_by' + w + ' ORDER BY b.fiscal_year DESC, b.code', p);
});

r.get('/finance/budgets/:id', requirePerm('finance:read'), async function (req) {
  const b = await budgetOr404(req.params.id);
  b.lines = await budgetGrid(b.id);
  return b;
});

r.post('/finance/budgets', requirePerm('finance:write'), async function (req) {
  const o = budgetFields(req.body || {});
  const ins = await db.query('INSERT INTO budgets (code, name, fiscal_year, notes, created_by) VALUES (?,?,?,?,?)', [o.code, o.name, o.fiscal_year, o.notes || null, req.user.id]);
  await audit(req, 'create', 'budgets', ins.insertId, { code: o.code, fiscal_year: o.fiscal_year });
  return { id: ins.insertId };
});

r.put('/finance/budgets/:id', requirePerm('finance:write'), async function (req) {
  const b = await budgetOr404(req.params.id);
  if (b.status !== 'draft') throw conflict('Only a draft budget can be changed');
  const o = budgetFields(req.body || {}, true);
  const keys = Object.keys(o);
  if (keys.length) await db.query('UPDATE budgets SET ' + keys.map(function (k) { return k + '=?'; }).join(', ') + ' WHERE id=?', keys.map(function (k) { return o[k]; }).concat([b.id]));
  await audit(req, 'update', 'budgets', b.id, o);
  return { ok: true };
});

r.del('/finance/budgets/:id', requirePerm('finance:delete'), async function (req) {
  const b = await budgetOr404(req.params.id);
  if (b.status !== 'draft') throw conflict('Only a draft budget can be deleted');
  await db.query('DELETE FROM budgets WHERE id=?', [b.id]);
  await audit(req, 'delete', 'budgets', b.id, { code: b.code });
  return { ok: true };
});

/** Replace the whole grid: lines = [{ account_id, greenhouse_id (0 = whole farm), months: [12 amounts] }]. */
r.put('/finance/budgets/:id/lines', requirePerm('finance:write'), async function (req) {
  const b = await budgetOr404(req.params.id);
  if (b.status !== 'draft') throw conflict('Only a draft budget can be changed');
  const lines = (req.body || {}).lines;
  if (!Array.isArray(lines)) throw bad('lines: array of { account_id, greenhouse_id, months[12] }', { field: 'lines' });
  if (lines.length > 2000) throw bad('lines: at most 2000');
  const accts = {}; (await db.query('SELECT id, code, acct_type FROM gl_accounts')).forEach(function (a) { accts[a.id] = a; });
  const ghs = {}; (await db.query('SELECT id FROM greenhouses')).forEach(function (g) { ghs[g.id] = true; });
  const seen = {}; const scope = {}; const rows = [];
  lines.forEach(function (l, i) {
    const aid = coerce('lines[' + i + '].account_id', { type: 'int', required: true }, l.account_id);
    const a = accts[aid];
    if (!a) throw bad('lines[' + i + '].account_id: no such account');
    if (BUDGET_TYPES.indexOf(a.acct_type) < 0) throw bad('Account ' + a.code + ' is a ' + a.acct_type + ' account: budgets cover revenue and expense accounts');
    const gid = l.greenhouse_id === undefined || l.greenhouse_id === null || l.greenhouse_id === '' ? 0 : coerce('lines[' + i + '].greenhouse_id', { type: 'int', min: 0 }, l.greenhouse_id);
    if (gid && !ghs[gid]) throw bad('lines[' + i + '].greenhouse_id: no such greenhouse');
    const k = aid + ':' + gid;
    if (seen[k]) throw bad('Account ' + a.code + ' appears twice for the same greenhouse');
    seen[k] = true;
    const s = gid ? 'gh' : 'farm';
    if (scope[aid] && scope[aid] !== s) throw bad('Account ' + a.code + ' is budgeted both for the whole farm and per greenhouse: choose one');
    scope[aid] = s;
    if (!Array.isArray(l.months) || l.months.length !== 12) throw bad('lines[' + i + '].months: 12 monthly amounts');
    l.months.forEach(function (v, m) {
      const n = v === '' || v === null || v === undefined ? 0 : coerce('lines[' + i + '].months[' + m + ']', { type: 'number', min: 0, max: 1e11 }, v);
      rows.push([b.id, aid, gid, m + 1, r2(n)]);
    });
  });
  await db.transaction(async function (c) {
    await c.query('DELETE FROM budget_lines WHERE budget_id=?', [b.id]);
    await insertCells(c, rows);
  });
  await audit(req, 'update', 'budget_lines', b.id, { lines: lines.length });
  return { ok: true, lines: lines.length };
});

/** Draft grid from a year's posted actuals (whole farm per account), optionally raised by a percentage. */
r.post('/finance/budgets/:id/fill', requirePerm('finance:write'), async function (req) {
  const b = await budgetOr404(req.params.id);
  if (b.status !== 'draft') throw conflict('Only a draft budget can be changed');
  const year = coerce('year', { type: 'int', min: 2000, max: 2100 }, (req.body || {}).year) || b.fiscal_year - 1;
  const uplift = coerce('uplift_pct', { type: 'number', min: -100, max: 1000 }, (req.body || {}).uplift_pct) || 0;
  const act = await db.query("SELECT l.account_id, MONTH(j.entry_date) AS m, SUM(IF(a.acct_type='revenue', l.credit - l.debit, l.debit - l.credit)) AS v FROM gl_lines l JOIN gl_journals j ON j.id=l.journal_id AND j.status='posted' " +
    "JOIN gl_accounts a ON a.id=l.account_id WHERE a.acct_type IN ('revenue','expense') AND YEAR(j.entry_date)=? GROUP BY l.account_id, MONTH(j.entry_date)", [year]);
  const rows = act.filter(function (x) { return Number(x.v) > 0; }).map(function (x) { return [b.id, x.account_id, 0, Number(x.m), r2(Number(x.v) * (1 + uplift / 100))]; });
  await db.transaction(async function (c) {
    await c.query('DELETE FROM budget_lines WHERE budget_id=?', [b.id]);
    await insertCells(c, rows);
  });
  await audit(req, 'update', 'budget_lines', b.id, { filled_from: year, uplift_pct: uplift, cells: rows.length });
  return { ok: true, year: year, uplift_pct: uplift, cells: rows.length };
});

r.post('/finance/budgets/:id/approve', requirePerm('finance:approve'), async function (req) {
  const b = await budgetOr404(req.params.id);
  if (b.status !== 'draft') throw conflict('Budget is already ' + b.status);
  const n = await db.one('SELECT COUNT(*) AS n FROM budget_lines WHERE budget_id=?', [b.id]);
  if (!Number(n.n)) throw conflict('The budget has no lines');
  await db.query("UPDATE budgets SET status='approved', approved_by=?, approved_at=? WHERE id=?", [req.user.id, db.now(), b.id]);
  await audit(req, 'approve', 'budgets', b.id, { code: b.code });
  return { ok: true, status: 'approved' };
});
r.post('/finance/budgets/:id/reopen', requirePerm('finance:approve'), async function (req) {
  const b = await budgetOr404(req.params.id);
  if (b.status === 'draft') throw conflict('Budget is already a draft');
  await db.query("UPDATE budgets SET status='draft', approved_by=NULL, approved_at=NULL WHERE id=?", [b.id]);
  await audit(req, 'reopen', 'budgets', b.id, { code: b.code, was: b.status });
  return { ok: true, status: 'draft' };
});
r.post('/finance/budgets/:id/close', requirePerm('finance:approve'), async function (req) {
  const b = await budgetOr404(req.params.id);
  if (b.status !== 'approved') throw conflict('Only an approved budget can be closed');
  await db.query("UPDATE budgets SET status='closed' WHERE id=?", [b.id]);
  await audit(req, 'close', 'budgets', b.id, { code: b.code });
  return { ok: true, status: 'closed' };
});

/** Budget against posted actuals, month by month up to `through` (default: this month in the current year, else 12). */
async function compareBudget(b, through) {
  const now = db.today();
  const thisYear = Number(now.slice(0, 4));
  const upto = through || (b.fiscal_year === thisYear ? Number(now.slice(5, 7)) : b.fiscal_year < thisYear ? 12 : 0);
  const lines = await budgetGrid(b.id);
  const act = await db.query("SELECT l.account_id, IFNULL(l.greenhouse_id,0) AS gh, MONTH(j.entry_date) AS m, SUM(IF(a.acct_type='revenue', l.credit - l.debit, l.debit - l.credit)) AS v " +
    "FROM gl_lines l JOIN gl_journals j ON j.id=l.journal_id AND j.status='posted' JOIN gl_accounts a ON a.id=l.account_id WHERE a.acct_type IN ('revenue','expense') AND YEAR(j.entry_date)=? GROUP BY l.account_id, IFNULL(l.greenhouse_id,0), MONTH(j.entry_date)", [b.fiscal_year]);
  const A = {}; // account -> { all: [12], gh: { id: [12] } }
  act.forEach(function (x) {
    const a = A[x.account_id] || (A[x.account_id] = { all: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], gh: {} });
    const m = Number(x.m) - 1, v = Number(x.v);
    a.all[m] += v;
    if (Number(x.gh)) { a.gh[x.gh] = a.gh[x.gh] || [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]; a.gh[x.gh][m] += v; }
  });
  const sum = function (arr, n) { let s = 0; for (let i = 0; i < n; i++) s += arr[i]; return r2(s); };
  const rows = lines.map(function (l) {
    const a = A[l.account_id];
    const actual = (a ? (l.greenhouse_id ? a.gh[l.greenhouse_id] : a.all) : null) || [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    return Object.assign({}, l, { actual: actual.map(r2) });
  });
  // Accounts with postings but no budget line (whole-farm view) are listed as not budgeted
  const budgeted = {}; lines.forEach(function (l) { budgeted[l.account_id] = true; });
  const extra = Object.keys(A).filter(function (id) { return !budgeted[id] && sum(A[id].all, 12) !== 0; });
  if (extra.length) {
    (await db.query('SELECT id, code, name, name_zh, acct_type FROM gl_accounts WHERE id IN (?) ORDER BY code', [extra.map(Number)])).forEach(function (a) {
      rows.push({ account_id: a.id, greenhouse_id: 0, code: a.code, name: a.name, name_zh: a.name_zh, acct_type: a.acct_type, greenhouse_code: null, months: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], total: 0, actual: A[a.id].all.map(r2), not_budgeted: true });
    });
  }
  const totals = { revenue: { budget: 0, actual: 0, budget_year: 0 }, expense: { budget: 0, actual: 0, budget_year: 0 } };
  rows.forEach(function (x) {
    x.budget_ytd = sum(x.months, upto); x.actual_ytd = sum(x.actual, upto);
    const fav = x.acct_type === 'revenue' ? 1 : -1;
    x.variance = r2(fav * (x.actual_ytd - x.budget_ytd));          // > 0 favourable
    x.variance_pct = x.budget_ytd ? Math.round(1000 * x.variance / x.budget_ytd) / 10 : null;
    x.used_pct = x.total ? Math.round(1000 * x.actual_ytd / x.total) / 10 : null;
    const t = totals[x.acct_type]; t.budget = r2(t.budget + x.budget_ytd); t.actual = r2(t.actual + x.actual_ytd); t.budget_year = r2(t.budget_year + x.total);
  });
  const net = { budget: r2(totals.revenue.budget - totals.expense.budget), actual: r2(totals.revenue.actual - totals.expense.actual), budget_year: r2(totals.revenue.budget_year - totals.expense.budget_year) };
  net.variance = r2(net.actual - net.budget);
  const monthly = [];
  for (let m = 0; m < 12; m++) {
    let br = 0, be = 0, ar = 0, ae = 0;
    rows.forEach(function (x) { if (x.acct_type === 'revenue') { br += x.months[m]; ar += x.actual[m]; } else { be += x.months[m]; ae += x.actual[m]; } });
    monthly.push({ month: m + 1, budget_net: r2(br - be), actual_net: m < upto ? r2(ar - ae) : null, budget_expense: r2(be), actual_expense: m < upto ? r2(ae) : null });
  }
  return { budget: { id: b.id, code: b.code, name: b.name, fiscal_year: b.fiscal_year, status: b.status }, through: upto, base_currency: await fx.base(q), rows: rows, totals: totals, net: net, monthly: monthly,
    over: rows.filter(function (x) { return x.acct_type === 'expense' && x.variance < 0 && !x.not_budgeted; }).sort(function (a, c) { return a.variance - c.variance; }).slice(0, 5).map(function (x) { return { code: x.code, name: x.name, greenhouse_code: x.greenhouse_code, over_by: -x.variance, variance_pct: x.variance_pct }; }) };
}
r.get('/finance/budgets/:id/compare', requirePerm('finance:read'), async function (req) {
  const b = await budgetOr404(req.params.id);
  const through = req.query.through ? coerce('through', { type: 'int', min: 1, max: 12 }, req.query.through) : null;
  return compareBudget(b, through);
});

/** Insert budget cells [budget_id, account_id, greenhouse_id, month, amount] in chunks. */
async function insertCells(c, rows) {
  for (let i = 0; i < rows.length; i += 400) {
    const part = rows.slice(i, i + 400);
    await c.query('INSERT INTO budget_lines (budget_id, account_id, greenhouse_id, month, amount) VALUES ' + part.map(function () { return '(?,?,?,?,?)'; }).join(','), [].concat.apply([], part));
  }
}
async function budgetGrid(id) {
  const lines = await db.query('SELECT l.account_id, l.greenhouse_id, l.month, l.amount, a.code, a.name, a.name_zh, a.acct_type, g.code AS greenhouse_code FROM budget_lines l JOIN gl_accounts a ON a.id=l.account_id ' +
    'LEFT JOIN greenhouses g ON g.id=l.greenhouse_id WHERE l.budget_id=? ORDER BY a.code, l.greenhouse_id, l.month', [id]);
  const rows = {}; const order = [];
  lines.forEach(function (l) {
    const k = l.account_id + ':' + l.greenhouse_id;
    if (!rows[k]) { rows[k] = { account_id: l.account_id, greenhouse_id: Number(l.greenhouse_id), code: l.code, name: l.name, name_zh: l.name_zh, acct_type: l.acct_type, greenhouse_code: l.greenhouse_code || null, months: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }; order.push(k); }
    rows[k].months[Number(l.month) - 1] = Number(l.amount);
  });
  return order.map(function (k) { const x = rows[k]; x.total = r2(x.months.reduce(function (s, v) { return s + v; }, 0)); return x; });
}

module.exports = { router: r, compareBudget: compareBudget };
