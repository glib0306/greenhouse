'use strict';
/**
 * General ledger (SRS 3.15): double-entry journals over the chart of accounts (gl_accounts).
 *
 * Automatic posting turns finance documents into balanced journals, once each (unique source_type + source_id):
 *   AR invoice   Dr 1100 receivable (total)        Cr 4000 sales (subtotal), Cr 2100 output VAT (tax)
 *   AP invoice   Dr 1200 inventory (subtotal), Dr 1300 input VAT (tax)   Cr 2000 payable (total)
 *   payment      AR: Dr 1000 bank / Cr 1100      AP: Dr 2000 / Cr 1000 bank
 *                foreign currency: bank at the payment-day rate, 1100 / 2000 at the invoice rate, the difference to
 *                4950 exchange gains and losses (lines are in the base currency; documents keep their own)
 *   expense      Dr 6xxx by category / Cr 1000 bank
 *   payroll run  approved: Dr 6000 wages (gross) / Cr 2200 wages payable (net), Cr 2210 deductions
 *                paid:     Dr 2200 / Cr 1000 bank (net)
 * Posted automatic journals are immutable; correct them with a manual journal. Manual journals can be voided.
 * Cancelled or draft documents are not posted. Material issues to production are not posted (stock is valued
 * at purchase through AP invoices); the P&L on the Finance page remains the management view.
 */
const { Router, bad, notFound, conflict } = require('../lib/http');
const { requirePerm, audit } = require('../lib/auth');
const { coerce } = require('../lib/resource');
const srs = require('../srsSchema');
const db = require('../db');
const r = new Router();

const DEBIT_NORMAL = { asset: true, expense: true };
/** YYYY-MM-DD of a DATE value (the driver returns strings; Date objects are also accepted). */
const d10 = function (v) { return v instanceof Date ? db.formatDate(v).slice(0, 10) : String(v).slice(0, 10); };
const round2 = function (x) { return Math.round(Number(x || 0) * 100) / 100; };

async function accountIds(q) {
  const rows = await q('SELECT id, code FROM gl_accounts');
  const m = {}; rows.forEach(function (a) { m[a.code] = a.id; });
  srs.ACCOUNTS.forEach(function (a) { if (!m[a[0]]) throw conflict('Chart of accounts is missing system account ' + a[0] + ' (' + a[1] + ')'); });
  return m;
}
async function nextJournalNo(q, date) {
  const prefix = 'JE-' + String(date).slice(0, 4) + '-';
  const row = (await q('SELECT journal_no AS v FROM gl_journals WHERE journal_no LIKE ? ORDER BY id DESC LIMIT 1', [prefix + '%']))[0];
  const n = row ? parseInt(String(row.v).slice(prefix.length), 10) + 1 : 1;
  return prefix + String(isNaN(n) ? 1 : n).padStart(5, '0');
}
/** Writes one balanced journal. lines: [{ account_id, debit, credit, memo, greenhouse_id }]. Returns the id. */
async function writeJournal(q, h, lines) {
  lines = lines.map(function (l) { return { account_id: l.account_id, debit: round2(l.debit), credit: round2(l.credit), memo: l.memo || null, greenhouse_id: l.greenhouse_id || null }; })
    .filter(function (l) { return l.debit > 0 || l.credit > 0; });
  const dr = round2(lines.reduce(function (s, l) { return s + l.debit; }, 0)), cr = round2(lines.reduce(function (s, l) { return s + l.credit; }, 0));
  if (!lines.length || dr <= 0) return null;
  if (Math.abs(dr - cr) > 0.005) throw bad('Journal does not balance: debit ' + dr.toFixed(2) + ' vs credit ' + cr.toFixed(2));
  const no = await nextJournalNo(q, h.entry_date);
  const ins = await q('INSERT INTO gl_journals (journal_no, entry_date, memo, source_type, source_id, status, created_by) VALUES (?,?,?,?,?,\'posted\',?)', [no, h.entry_date, h.memo.slice(0, 300), h.source_type || 'manual', h.source_id || null, h.created_by || null]);
  for (const l of lines) await q('INSERT INTO gl_lines (journal_id, account_id, debit, credit, memo, greenhouse_id) VALUES (?,?,?,?,?,?)', [ins.insertId, l.account_id, l.debit, l.credit, l.memo, l.greenhouse_id]);
  return ins.insertId;
}

/** Finance documents that have no journal yet, as journal drafts. */
async function pendingDocs(q, A, upTo) {
  const out = [];
  const lim = upTo ? ' AND d <= ?' : '';
  const p = upTo ? [upTo] : [];
  const inv = await q("SELECT * FROM (SELECT i.*, i.issue_date AS d FROM invoices i WHERE i.status NOT IN ('cancelled','void','draft')) x WHERE NOT EXISTS (SELECT 1 FROM gl_journals j WHERE j.source_type='invoice' AND j.source_id=x.id)" + lim + ' ORDER BY d, id', p);
  inv.forEach(function (i) {
    // Base currency at the invoice's rate (1 for base-currency invoices)
    const r = Number(i.fx_rate || 1);
    const tax = round2(i.tax_amount * r), tot = round2(i.total * r);
    if (i.kind === 'ar') out.push({ h: { entry_date: d10(i.issue_date), memo: 'AR invoice ' + i.inv_no, source_type: 'invoice', source_id: i.id }, lines: [{ account_id: A['1100'], debit: tot }, { account_id: A['4000'], credit: round2(tot - tax) }, { account_id: A['2100'], credit: tax }] });
    else out.push({ h: { entry_date: d10(i.issue_date), memo: 'AP invoice ' + i.inv_no, source_type: 'invoice', source_id: i.id }, lines: [{ account_id: A['1200'], debit: round2(tot - tax) }, { account_id: A['1300'], debit: tax }, { account_id: A['2000'], credit: tot }] });
  });
  const pay = await q("SELECT * FROM (SELECT p.*, p.pay_date AS d, i.kind, i.inv_no, i.fx_rate AS inv_rate FROM payments p JOIN invoices i ON i.id=p.invoice_id) x WHERE NOT EXISTS (SELECT 1 FROM gl_journals j WHERE j.source_type='payment' AND j.source_id=x.id)" + lim + ' ORDER BY d, id', p);
  pay.forEach(function (x) {
    // Bank moves at the payment-day rate; the receivable / payable is cleared at the invoice rate; the difference is
    // a realised exchange gain (credit 4950) or loss (debit 4950).
    const bank = round2(x.amount * Number(x.fx_rate || 1)), book = round2(x.amount * Number(x.inv_rate || 1));
    const diff = round2(x.kind === 'ar' ? bank - book : book - bank);
    const fxLine = diff > 0 ? { account_id: A['4950'], credit: diff, memo: 'Exchange gain' } : diff < 0 ? { account_id: A['4950'], debit: -diff, memo: 'Exchange loss' } : null;
    const lines = x.kind === 'ar' ? [{ account_id: A['1000'], debit: bank }, { account_id: A['1100'], credit: book }] : [{ account_id: A['2000'], debit: book }, { account_id: A['1000'], credit: bank }];
    if (fxLine) lines.push(fxLine);
    out.push({ h: { entry_date: d10(x.pay_date), memo: (x.kind === 'ar' ? 'Receipt ' : 'Payment ') + x.pay_no + ' for ' + x.inv_no, source_type: 'payment', source_id: x.id }, lines: lines });
  });
  const exp = await q("SELECT * FROM (SELECT e.*, e.exp_date AS d FROM expenses e) x WHERE NOT EXISTS (SELECT 1 FROM gl_journals j WHERE j.source_type='expense' AND j.source_id=x.id)" + lim + ' ORDER BY d, id', p);
  exp.forEach(function (e) {
    const code = srs.EXPENSE_ACCOUNT[String(e.category || '').toLowerCase()] || '6900';
    const amt = round2(e.amount * Number(e.fx_rate || 1));
    out.push({ h: { entry_date: d10(e.exp_date), memo: 'Expense ' + e.exp_no + ' - ' + e.description, source_type: 'expense', source_id: e.id }, lines: [{ account_id: A[code], debit: amt, greenhouse_id: e.greenhouse_id }, { account_id: A['1000'], credit: amt }] });
  });
  const pr = await q("SELECT * FROM (SELECT r.*, DATE(COALESCE(r.approved_at, r.period_end)) AS d FROM payroll_runs r WHERE r.status IN ('approved','paid')) x WHERE NOT EXISTS (SELECT 1 FROM gl_journals j WHERE j.source_type='payroll' AND j.source_id=x.id)" + lim + ' ORDER BY d, id', p);
  pr.forEach(function (x) {
    out.push({ h: { entry_date: d10(x.d), memo: 'Payroll ' + x.run_no + ' (' + d10(x.period_start) + ' - ' + d10(x.period_end) + ')', source_type: 'payroll', source_id: x.id },
      lines: [{ account_id: A['6000'], debit: x.gross }, { account_id: A['2200'], credit: x.net }, { account_id: A['2210'], credit: x.deductions }] });
  });
  const pp = await q("SELECT * FROM (SELECT r.*, DATE(r.paid_at) AS d FROM payroll_runs r WHERE r.status='paid' AND r.paid_at IS NOT NULL) x WHERE NOT EXISTS (SELECT 1 FROM gl_journals j WHERE j.source_type='payroll_pay' AND j.source_id=x.id)" + lim + ' ORDER BY d, id', p);
  pp.forEach(function (x) {
    out.push({ h: { entry_date: d10(x.d), memo: 'Wages paid ' + x.run_no, source_type: 'payroll_pay', source_id: x.id }, lines: [{ account_id: A['2200'], debit: x.net }, { account_id: A['1000'], credit: x.net }] });
  });
  return out.sort(function (a, b) { return a.h.entry_date < b.h.entry_date ? -1 : a.h.entry_date > b.h.entry_date ? 1 : 0; });
}

r.get('/gl/unposted', requirePerm('finance:read'), async function () {
  const A = await accountIds(db.query);
  const docs = await pendingDocs(db.query, A, null);
  const by = {}; docs.forEach(function (d) { by[d.h.source_type] = (by[d.h.source_type] || 0) + 1; });
  return { total: docs.length, by_source: by };
});

let posting = false;
r.post('/gl/post-operations', requirePerm('finance:write'), async function (req) {
  const b = req.body || {};
  const upTo = b.up_to ? coerce('up_to', { type: 'date' }, b.up_to) : null;
  if (posting) throw conflict('Posting is already running');
  posting = true;
  try {
    return await db.transaction(async function (c) {
      const q = c.query.bind(c);
      const A = await accountIds(q);
      const docs = await pendingDocs(q, A, upTo);
      const by = {}; let n = 0;
      for (const d of docs) {
        d.h.created_by = req.user.id;
        const id = await writeJournal(q, d.h, d.lines);
        if (id) { n++; by[d.h.source_type] = (by[d.h.source_type] || 0) + 1; }
      }
      await audit(req, 'post', 'gl_journals', null, { journals: n, by_source: by, up_to: upTo });
      return { posted: n, by_source: by };
    });
  } finally { posting = false; }
});

function period(q) {
  const from = q.from ? coerce('from', { type: 'date' }, q.from) : '1900-01-01';
  const to = q.to ? coerce('to', { type: 'date' }, q.to) : db.today();
  if (from > to) throw bad('from must be on or before to');
  return { from: from, to: to };
}

/** Trial balance: per account opening balance, period debits and credits, closing balance (normal side positive). */
async function trialBalance(from, to) {
  const rows = await db.query(
    "SELECT a.id, a.code, a.name, a.name_zh, a.acct_type, a.is_active, " +
    "COALESCE(SUM(CASE WHEN j.entry_date < ? THEN l.debit - l.credit END),0) AS opening_dc, " +
    "COALESCE(SUM(CASE WHEN j.entry_date BETWEEN ? AND ? THEN l.debit END),0) AS debit, " +
    "COALESCE(SUM(CASE WHEN j.entry_date BETWEEN ? AND ? THEN l.credit END),0) AS credit " +
    "FROM gl_accounts a LEFT JOIN gl_lines l ON l.account_id=a.id LEFT JOIN gl_journals j ON j.id=l.journal_id AND j.status='posted' AND j.entry_date <= ? " +
    "GROUP BY a.id ORDER BY a.code", [from, from, to, from, to, to]);
  let td = 0, tc = 0;
  const out = rows.map(function (a) {
    const sign = DEBIT_NORMAL[a.acct_type] ? 1 : -1;
    const opening = round2(sign * Number(a.opening_dc)), debit = round2(a.debit), credit = round2(a.credit);
    const closing = round2(opening + sign * (debit - credit));
    const closingDc = round2(Number(a.opening_dc) + debit - credit);
    td += closingDc > 0 ? closingDc : 0; tc += closingDc < 0 ? -closingDc : 0;
    return { id: a.id, code: a.code, name: a.name, name_zh: a.name_zh, acct_type: a.acct_type, opening: opening, debit: debit, credit: credit, closing: closing, closing_debit: closingDc > 0 ? closingDc : 0, closing_credit: closingDc < 0 ? -closingDc : 0 };
  });
  return { rows: out, total_debit: round2(td), total_credit: round2(tc), balanced: Math.abs(td - tc) < 0.01 };
}
r.get('/gl/trial-balance', requirePerm('finance:read'), async function (req) {
  const p = period(req.query);
  return Object.assign({ from: p.from, to: p.to }, await trialBalance(p.from, p.to));
});

/** Income statement for the period and balance sheet at its end, both from the ledger. */
r.get('/gl/summary', requirePerm('finance:read'), async function (req) {
  const p = period(req.query);
  const tb = await trialBalance(p.from, p.to);
  const sum = function (type, f) { return round2(tb.rows.filter(function (a) { return a.acct_type === type; }).reduce(function (s, a) { return s + f(a); }, 0)); };
  const revenue = sum('revenue', function (a) { return a.credit - a.debit; }), expenses = sum('expense', function (a) { return a.debit - a.credit; });
  const assets = sum('asset', function (a) { return a.closing; }), liabilities = sum('liability', function (a) { return a.closing; }), equity = sum('equity', function (a) { return a.closing; });
  // Earnings to date (all revenue minus all expenses up to the period end) close into equity on the balance sheet.
  const earnings = sum('revenue', function (a) { return a.closing; }) - sum('expense', function (a) { return a.closing; });
  return { from: p.from, to: p.to, income: { revenue: revenue, expenses: expenses, net_income: round2(revenue - expenses) },
    balance: { assets: assets, liabilities: liabilities, equity: equity, earnings_to_date: round2(earnings), check: round2(assets - liabilities - equity - earnings) } };
});

r.get('/gl/journals', requirePerm('finance:read'), async function (req) {
  const p = period(req.query);
  const where = ['j.entry_date BETWEEN ? AND ?']; const params = [p.from, p.to];
  if (req.query.source_type && req.query.source_type !== 'all') { where.push('j.source_type=?'); params.push(String(req.query.source_type)); }
  if (req.query.search) { where.push('(j.journal_no LIKE ? OR j.memo LIKE ?)'); const s = '%' + String(req.query.search).slice(0, 60) + '%'; params.push(s, s); }
  const pageSize = Math.min(Math.max(parseInt(req.query.pageSize, 10) || 25, 1), 200), page = Math.max(parseInt(req.query.page, 10) || 1, 1);
  const total = (await db.one('SELECT COUNT(*) AS n FROM gl_journals j WHERE ' + where.join(' AND '), params)).n;
  const rows = await db.query('SELECT j.*, u.username, (SELECT SUM(l.debit) FROM gl_lines l WHERE l.journal_id=j.id) AS amount FROM gl_journals j LEFT JOIN users u ON u.id=j.created_by WHERE ' + where.join(' AND ') + ' ORDER BY j.entry_date DESC, j.id DESC LIMIT ' + pageSize + ' OFFSET ' + ((page - 1) * pageSize), params);
  return { rows: rows, total: Number(total), page: page, pageSize: pageSize };
});
r.get('/gl/journals/:id', requirePerm('finance:read'), async function (req) {
  const j = await db.one('SELECT j.*, u.username FROM gl_journals j LEFT JOIN users u ON u.id=j.created_by WHERE j.id=?', [req.params.id]);
  if (!j) throw notFound();
  j.lines = await db.query('SELECT l.*, a.code, a.name, a.name_zh, g.code AS greenhouse_code FROM gl_lines l JOIN gl_accounts a ON a.id=l.account_id LEFT JOIN greenhouses g ON g.id=l.greenhouse_id WHERE l.journal_id=? ORDER BY l.id', [j.id]);
  return j;
});

r.post('/gl/journals', requirePerm('finance:write'), async function (req) {
  const b = req.body || {};
  const date = coerce('entry_date', { type: 'date', required: true }, b.entry_date);
  const memo = coerce('memo', { type: 'string', required: true, max: 300 }, b.memo);
  if (!Array.isArray(b.lines) || b.lines.length < 2) throw bad('A journal needs at least two lines', { field: 'lines' });
  if (b.lines.length > 50) throw bad('At most 50 lines', { field: 'lines' });
  const accts = {}; (await db.query('SELECT id, is_active FROM gl_accounts')).forEach(function (a) { accts[a.id] = a; });
  const lines = b.lines.map(function (l, i) {
    const id = coerce('lines[' + i + '].account_id', { type: 'int', required: true }, l.account_id);
    if (!accts[id]) throw bad('Line ' + (i + 1) + ': account not found', { field: 'lines' });
    if (!accts[id].is_active) throw bad('Line ' + (i + 1) + ': account is inactive', { field: 'lines' });
    const dr = round2(coerce('debit', { type: 'number', min: 0 }, l.debit) || 0), cr = round2(coerce('credit', { type: 'number', min: 0 }, l.credit) || 0);
    if ((dr > 0) === (cr > 0)) throw bad('Line ' + (i + 1) + ': enter either a debit or a credit', { field: 'lines' });
    return { account_id: id, debit: dr, credit: cr, memo: l.memo ? coerce('memo', { type: 'string', max: 200 }, l.memo) : null, greenhouse_id: l.greenhouse_id ? coerce('greenhouse_id', { type: 'int' }, l.greenhouse_id) : null };
  });
  return db.transaction(async function (c) {
    const id = await writeJournal(c.query.bind(c), { entry_date: date, memo: memo, source_type: 'manual', created_by: req.user.id }, lines);
    if (!id) throw bad('Journal amount must be greater than zero');
    await audit(req, 'create', 'gl_journals', id, { lines: lines.length });
    return { id: id };
  });
});
r.post('/gl/journals/:id/void', requirePerm('finance:write'), async function (req) {
  const j = await db.one('SELECT * FROM gl_journals WHERE id=?', [req.params.id]);
  if (!j) throw notFound();
  if (j.source_type !== 'manual') throw conflict('Automatic journals cannot be voided; post a correcting manual journal');
  if (j.status === 'void') throw conflict('Journal is already void');
  const reason = coerce('reason', { type: 'string', required: true, max: 200 }, (req.body || {}).reason);
  await db.query("UPDATE gl_journals SET status='void', voided_at=NOW() WHERE id=?", [j.id]);
  await audit(req, 'void', 'gl_journals', j.id, { reason: reason });
  return { ok: true };
});

/** Lines of one account with a running balance (normal side positive). */
r.get('/gl/accounts/:id/ledger', requirePerm('finance:read'), async function (req) {
  const p = period(req.query);
  const a = await db.one('SELECT * FROM gl_accounts WHERE id=?', [req.params.id]);
  if (!a) throw notFound();
  const sign = DEBIT_NORMAL[a.acct_type] ? 1 : -1;
  const open = await db.one("SELECT COALESCE(SUM(l.debit - l.credit),0) AS dc FROM gl_lines l JOIN gl_journals j ON j.id=l.journal_id WHERE l.account_id=? AND j.status='posted' AND j.entry_date < ?", [a.id, p.from]);
  let bal = round2(sign * Number(open.dc));
  const opening = bal;
  const rows = await db.query("SELECT l.id, l.debit, l.credit, l.memo AS line_memo, j.id AS journal_id, j.journal_no, j.entry_date, j.memo, j.source_type FROM gl_lines l JOIN gl_journals j ON j.id=l.journal_id WHERE l.account_id=? AND j.status='posted' AND j.entry_date BETWEEN ? AND ? ORDER BY j.entry_date, j.id, l.id LIMIT 2000", [a.id, p.from, p.to]);
  rows.forEach(function (x) { bal = round2(bal + sign * (Number(x.debit) - Number(x.credit))); x.balance = bal; });
  return { account: a, from: p.from, to: p.to, opening: opening, closing: bal, rows: rows };
});

module.exports = { router: r, pendingDocs: pendingDocs, trialBalance: trialBalance, accountIds: accountIds };
