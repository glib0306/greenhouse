'use strict';
/**
 * Currencies (finSchema.js). q(sql, params) -> rows: db.query or a transaction's query.
 *   base(q)                      base currency code (settings finance.base_currency)
 *   pick(q, requested, fallback) validated document currency: requested, else the party's default, else base
 *   rateOn(q, currency, date)    base units per 1 unit on that date (latest rate on or before it); 1 for the base
 * A document in a currency without a rate on or before its date is refused, so no amount is ever converted at a
 * guessed rate.
 */
const { HttpError } = require('./http');

async function base(q) {
  const r = await q("SELECT svalue FROM settings WHERE skey='finance.base_currency'");
  return r[0] && /^[A-Z]{3}$/.test(r[0].svalue) ? r[0].svalue : 'CNY';
}

async function pick(q, requested, fallback) {
  const b = await base(q);
  const code = String(requested || fallback || b).trim().toUpperCase();
  if (code === b) return code;
  if (!/^[A-Z]{3}$/.test(code)) throw new HttpError(400, 'bad_request', 'currency: three-letter ISO 4217 code, e.g. USD', { field: 'currency' });
  const c = (await q('SELECT code, is_active FROM currencies WHERE code=?', [code]))[0];
  if (!c) throw new HttpError(400, 'bad_request', 'currency: ' + code + ' is not in the currency list', { field: 'currency' });
  if (!Number(c.is_active)) throw new HttpError(400, 'bad_request', 'currency: ' + code + ' is not activated (Finance → Currencies)', { field: 'currency' });
  return code;
}

async function rateOn(q, currency, date) {
  const b = await base(q);
  if (!currency || currency === b) return 1;
  const d = String(date || '').slice(0, 10);
  const r = (await q('SELECT rate, rate_date FROM exchange_rates WHERE currency=? AND rate_date <= ? ORDER BY rate_date DESC LIMIT 1', [currency, d]))[0];
  if (!r) throw new HttpError(409, 'no_rate', 'No exchange rate for ' + currency + ' on or before ' + d + '. Enter one under Finance → Currencies (1 ' + currency + ' = ? ' + b + ').', { field: 'currency' });
  return Number(r.rate);
}

/** Amount in base currency, rounded to cents. */
function toBase(amount, rate) { return Math.round(Number(amount || 0) * Number(rate || 1) * 100) / 100; }

module.exports = { base: base, pick: pick, rateOn: rateOn, toBase: toBase };
