'use strict';
/**
 * Production cost prediction (SRS 3.13): the expected total cost and cost per kg of every growing batch at harvest.
 *
 *   cost to date        routes/analytics.js batchCosts (materials issued, labour of completed tasks, the batch's area
 *                       share of metered electricity / heat / water);
 *   expected harvest    planned date, else the active yield model's forecast, else start + mean crop cycle;
 *   daily run-rate      reference = mean cost per m2 per day of completed batches of the same crop (all crops when fewer
 *                       than MIN_REF); the batch's own rate so far is blended in with weight elapsed / expected cycle,
 *                       so a young batch follows its crop's history and an old one its own spending;
 *   predicted total     cost to date + run-rate x area x remaining days;
 *   predicted yield     the yield model's kg, else the crop's mean kg/m2 of completed batches x area;
 *   cost per kg         predicted total / predicted yield.
 * Accuracy: leave-one-out over completed batches, predicting each total from the other batches of its crop at the
 * reference rate (what a batch is predicted at its start); reported as the mean absolute percentage error.
 */
const db = require('../db');

const MIN_REF = 3;
const round = function (v, d) { if (v === null || v === undefined || !isFinite(v)) return null; const f = Math.pow(10, d === undefined ? 2 : d); return Math.round(Number(v) * f) / f; };
const ymd = function (v) { return v ? (v instanceof Date ? db.formatDate(v) : String(v)).slice(0, 10) : null; };
const daysBetween = function (a, b) { return Math.round((new Date(ymd(b) + 'T00:00:00') - new Date(ymd(a) + 'T00:00:00')) / 86400000); };
const addDays = function (d, n) { const t = new Date(ymd(d) + 'T00:00:00'); t.setDate(t.getDate() + n); return db.formatDate(t).slice(0, 10); };

/** Reference rates from completed batches: { [crop_id]: { rate, kg_m2, n } , _all: {...} } (rate = cost / m2 / day). */
function references(done) {
  const acc = {};
  const add = function (k, r) { const a = acc[k] = acc[k] || { rate: 0, kg_m2: 0, n: 0, nk: 0 }; a.rate += r.rate; a.n++; if (r.kg_m2 !== null) { a.kg_m2 += r.kg_m2; a.nk++; } };
  done.forEach(function (r) { add(r.crop_id, r); add('_all', r); });
  const out = {};
  Object.keys(acc).forEach(function (k) { const a = acc[k]; out[k] = { rate: a.rate / a.n, kg_m2: a.nk ? a.kg_m2 / a.nk : null, n: a.n }; });
  return out;
}
function refFor(refs, cropId) { return refs[cropId] && refs[cropId].n >= MIN_REF ? Object.assign({ basis: 'crop' }, refs[cropId]) : refs._all ? Object.assign({ basis: 'all crops' }, refs._all) : null; }

/** Leave-one-out MAPE of the reference-rate prediction over completed batches. */
function backtest(done) {
  let e = 0, n = 0;
  done.forEach(function (r, i) {
    const others = done.filter(function (_, j) { return j !== i; });
    const ref = refFor(references(others), r.crop_id);
    if (!ref || !(r.total > 0)) return;
    const pred = ref.rate * r.area * r.days;
    e += Math.abs(pred - r.total) / r.total; n++;
  });
  return n ? { batches: n, mape_pct: round(100 * e / n, 1) } : null;
}

async function predict(o) {
  o = o || {};
  const an = require('../routes/analytics');
  const today = db.today();
  // completed batches of the last 2 years as the reference
  const doneRows = await db.query("SELECT b.id, b.crop_id, b.start_date, b.harvest_date, b.area_m2, b.yield_kg FROM batches b WHERE b.status='completed' AND b.harvest_date IS NOT NULL AND b.area_m2 > 0 AND b.harvest_date >= ? AND b.harvest_date > b.start_date", [addDays(today, -730)]);
  const doneCost = doneRows.length ? await an.batchCosts(null, null, doneRows.map(function (b) { return b.id; })) : [];
  const C = {}; doneCost.forEach(function (c) { C[c.id] = c; });
  const done = doneRows.filter(function (b) { return C[b.id] && C[b.id].total > 0; }).map(function (b) {
    const days = Math.max(1, daysBetween(b.start_date, b.harvest_date)); const area = Number(b.area_m2); const total = Number(C[b.id].total);
    return { id: b.id, crop_id: b.crop_id, days: days, area: area, total: total, rate: total / area / days, kg_m2: b.yield_kg ? Number(b.yield_kg) / area : null };
  });
  const refs = references(done);

  const where = ["b.status IN ('in_progress','on_hold')", 'b.start_date <= ?']; const p = [today];
  if (o.greenhouse_id) { where.push('b.greenhouse_id=?'); p.push(o.greenhouse_id); }
  if (o.ids) { where.push('b.id IN (?)'); p.push(o.ids.length ? o.ids : [0]); }
  const grow = await db.query("SELECT b.id, b.batch_no, b.crop_id, b.greenhouse_id, b.start_date, b.harvest_date, b.area_m2, g.code AS greenhouse_code, c.name_en AS crop_name, c.name_zh AS crop_name_zh, c.cycle_days_min, c.cycle_days_max, " +
    "(SELECT f.predicted_date FROM harvest_forecasts f JOIN ml_models m ON m.id=f.model_id AND m.status='active' WHERE f.batch_id=b.id ORDER BY f.id DESC LIMIT 1) AS f_date, " +
    "(SELECT f.predicted_kg FROM harvest_forecasts f JOIN ml_models m ON m.id=f.model_id AND m.status='active' WHERE f.batch_id=b.id ORDER BY f.id DESC LIMIT 1) AS f_kg " +
    'FROM batches b JOIN greenhouses g ON g.id=b.greenhouse_id JOIN crops c ON c.id=b.crop_id WHERE ' + where.join(' AND ') + ' ORDER BY b.start_date', p);
  const nowCost = grow.length ? await an.batchCosts(null, null, grow.map(function (b) { return b.id; })) : [];
  const N = {}; nowCost.forEach(function (c) { N[c.id] = c; });
  const s = await db.one("SELECT svalue FROM settings WHERE skey='finance.base_currency'");
  const rows = grow.map(function (b) {
    const area = Number(b.area_m2) || 0; const c = N[b.id] || { total: 0, materials: 0, labor: 0, electricity: 0, heating: 0, water: 0 };
    const mid = (Number(b.cycle_days_min) + Number(b.cycle_days_max)) / 2;
    const end = b.harvest_date ? { date: ymd(b.harvest_date), source: 'plan' } : b.f_date ? { date: ymd(b.f_date), source: 'model' } : mid > 0 ? { date: addDays(b.start_date, Math.round(mid)), source: 'crop cycle' } : null;
    const elapsed = Math.max(1, daysBetween(b.start_date, today));
    const cycle = end ? Math.max(elapsed, daysBetween(b.start_date, end.date)) : null;
    const remaining = cycle !== null ? Math.max(0, cycle - elapsed) : null;
    const ref = refFor(refs, b.crop_id);
    const own = area > 0 ? Number(c.total) / area / elapsed : null;
    let rate = null, basis = null;
    if (ref && own !== null && cycle) { const w = Math.min(1, elapsed / cycle); rate = w * own + (1 - w) * ref.rate; basis = Math.round(100 * w) + ' % own spending, ' + Math.round(100 * (1 - w)) + ' % ' + ref.basis + ' history (n=' + ref.n + ')'; }
    else if (own !== null) { rate = own; basis = 'own spending only'; }
    const total = rate !== null && remaining !== null && area > 0 ? Number(c.total) + rate * area * remaining : null;
    const kg = b.f_kg !== null && b.f_kg !== undefined ? { kg: Number(b.f_kg), source: 'model' } : ref && ref.kg_m2 !== null && area > 0 ? { kg: ref.kg_m2 * area, source: ref.basis + ' history' } : null;
    return { id: b.id, batch_no: b.batch_no, greenhouse_id: b.greenhouse_id, greenhouse_code: b.greenhouse_code, crop_name: b.crop_name, crop_name_zh: b.crop_name_zh, area_m2: area || null,
      start_date: ymd(b.start_date), expected_harvest: end ? end.date : null, expected_source: end ? end.source : null, elapsed_days: elapsed, remaining_days: remaining,
      cost_to_date: round(c.total, 2), breakdown: { materials: round(c.materials, 2), labor: round(c.labor, 2), electricity: round(c.electricity, 2), heating: round(c.heating, 2), water: round(c.water, 2) },
      rate_per_m2_day: round(rate, 4), rate_basis: basis, predicted_total: round(total, 2), predicted_kg: kg ? round(kg.kg, 0) : null, kg_source: kg ? kg.source : null,
      predicted_cost_per_kg: total !== null && kg && kg.kg > 0 ? round(total / kg.kg, 2) : null };
  });
  const sum = function (k) { return round(rows.reduce(function (a, r) { return a + (r[k] || 0); }, 0), 2); };
  return { currency: s ? s.svalue : null, reference_batches: done.length, backtest: backtest(done), rows: rows,
    totals: { batches: rows.length, cost_to_date: sum('cost_to_date'), predicted_total: sum('predicted_total'), to_spend: round(sum('predicted_total') - rows.filter(function (r) { return r.predicted_total !== null; }).reduce(function (a, r) { return a + r.cost_to_date; }, 0), 2) } };
}

module.exports = { predict: predict, references: references, backtest: backtest, refFor: refFor };
