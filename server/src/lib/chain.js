'use strict';
/**
 * Value chain: the business rules that connect ERP, MES and CPS.
 *
 *  1. ERP -> MES   A sales order line is supplied from fresh harvested stock, or from production orders planned
 *                  for that order. Any shortfall can be turned into production orders (sized from historical yield,
 *                  scheduled back from the requested delivery date using the crop's cycle).
 *  2. MES -> ERP   Open production orders explode the crop bill of materials into material requirements; the
 *                  unissued remainder drives purchase suggestions together with minimum stock.
 *  3. CPS -> MES   The greenhouse climate recorded over a batch's growing period is scored against the crop's
 *                  (growth-stage) temperature and humidity ranges. A batch that grew out of range must pass a final
 *                  inspection before it can be harvested, and the score travels with the batch to the customer.
 *  4. MES/CPS -> ERP  Batch cost (materials, labour, metered energy and water) is set against the order revenue.
 *
 * Every function takes query(sql, params) so it runs inside or outside a transaction.
 */
const { conflict, notFound } = require('./http');
const cache = require('./cache');

const ACTIVE_PO = ['planned', 'in_progress', 'delayed'];
/** Share of growing hours inside the crop's ranges: >= good is good, >= watch needs attention, below is at risk. */
/** Default climate-compliance cut-offs (% of growing hours in range); the live values are settings cps.climate_good_pct / cps.climate_watch_pct. */
const CLIMATE = { good: 90, watch: 75 };
async function climateThresholds(query) {
  const out = Object.assign({}, CLIMATE);
  (await query("SELECT skey, svalue FROM settings WHERE skey IN ('cps.climate_good_pct','cps.climate_watch_pct')")).forEach(function (x) {
    const v = Number(x.svalue); if (x.svalue !== null && String(x.svalue).trim() !== '' && isFinite(v) && v >= 0 && v <= 100) out[x.skey === 'cps.climate_good_pct' ? 'good' : 'watch'] = v;
  });
  if (out.watch >= out.good) return Object.assign({}, CLIMATE);
  return out;
}
/** Control deadband around the crop range (settings cps.climate_tolerance_temp / _hum override these). */
const TOLERANCE = { temperature: 2, humidity: 5 };
/** Harvested produce counts as sellable stock for this many days. */
const FRESH_DAYS = 30;
/** Fallback kg per production unit when a crop has no harvest history. */
const DEFAULT_KG_PER_UNIT = 0.5;

const round = function (x, n) { const p = Math.pow(10, n === undefined ? 2 : n); return Math.round(Number(x) * p) / p; };
const ymd = function (v) { return String(v).slice(0, 10); };
const dayMs = 86400000;
const toTime = function (date) { return new Date(ymd(date) + 'T00:00:00').getTime(); };
const addDays = function (date, n) {
  const x = new Date(toTime(date) + n * dayMs);
  return x.getFullYear() + '-' + String(x.getMonth() + 1).padStart(2, '0') + '-' + String(x.getDate()).padStart(2, '0');
};
const todayStr = function () { const x = new Date(); return x.getFullYear() + '-' + String(x.getMonth() + 1).padStart(2, '0') + '-' + String(x.getDate()).padStart(2, '0'); };
/** Sales units map onto production units: pieces are produced as units. */
const unitKey = function (u) { return u === 'pcs' ? 'units' : u; };

/** Average harvested kg per production unit (tray, plant, ...) for a crop, from completed batches. */
async function kgPerUnit(query, cropId, unit) {
  const rows = await query("SELECT SUM(yield_kg) AS kg, SUM(quantity) AS q FROM batches WHERE crop_id=? AND unit=? AND status='completed' AND yield_kg > 0 AND quantity > 0", [cropId, unit]);
  const kg = Number(rows[0].kg), q = Number(rows[0].q);
  return q > 0 ? round(kg / q, 4) : null;
}

/**
 * Sellable kg of a crop: fresh harvested batches minus what is already sold from them, minus kg promised on other
 * confirmed orders that have no batch assigned yet.
 */
async function freeStockKg(query, cropId, excludeSoId) {
  const s = await query("SELECT IFNULL(SUM(GREATEST(0, b.yield_kg - IFNULL((SELECT SUM(l.quantity) FROM sales_order_lines l JOIN sales_orders so ON so.id=l.sales_order_id WHERE l.batch_id=b.id AND l.unit='kg' AND so.status<>'cancelled'),0))),0) AS kg " +
    "FROM batches b WHERE b.crop_id=? AND b.status='completed' AND b.yield_kg > 0 AND b.harvest_date >= DATE_SUB(CURDATE(), INTERVAL " + FRESH_DAYS + ' DAY)', [cropId]);
  const c = await query("SELECT IFNULL(SUM(l.quantity),0) AS kg FROM sales_order_lines l JOIN sales_orders so ON so.id=l.sales_order_id WHERE l.crop_id=? AND l.batch_id IS NULL AND l.unit='kg' AND so.status='confirmed' AND so.id<>?", [cropId, excludeSoId || 0]);
  return Math.max(0, round(Number(s[0].kg) - Number(c[0].kg), 2));
}

/**
 * Batches growing for stock (not made for a sales order) with their forecast sellable kg and ready date: kg from the
 * active yield model's prediction x area, else quantity x the crop's historical kg per unit; ready date from the
 * thermal-time growth model, else the planned harvest date. Minus kg already sold traced to the batch. Cached 10 min
 * (lib/cache.js: also dropped by any write through the API).
 */
function growingBatches(query) { return cache.memo('chain.growing', 600000, function () { return computeGrowingBatches(query); }); }
async function computeGrowingBatches(query) {
  const ready = {};
  try { (await require('./ai').growth(null)).forEach(function (g) { ready[g.batch_id] = g.predicted_ready; }); } catch (e) { /* growth model unavailable: planned harvest date */ }
  const rows = await query("SELECT b.id, b.batch_no, b.crop_id, b.area_m2, b.quantity, b.unit, b.harvest_date, " +
    "(SELECT p.predicted FROM ml_predictions p JOIN ml_models m ON m.id=p.model_id WHERE p.batch_id=b.id AND p.kind='yield' AND m.status='active' ORDER BY p.id DESC LIMIT 1) AS kg_m2, " +
    "(SELECT IFNULL(SUM(l.quantity),0) FROM sales_order_lines l JOIN sales_orders so ON so.id=l.sales_order_id WHERE l.batch_id=b.id AND l.unit='kg' AND so.status<>'cancelled') AS sold " +
    "FROM batches b LEFT JOIN production_orders po ON po.id=b.production_order_id WHERE b.status IN ('in_progress','on_hold') AND po.sales_order_id IS NULL");
  const out = [];
  for (const b of rows) {
    let kg = null, basis = null;
    if (b.kg_m2 !== null && Number(b.area_m2) > 0) { kg = Number(b.kg_m2) * Number(b.area_m2); basis = 'yield model'; }
    else if (Number(b.quantity) > 0) { const per = await kgPerUnit(query, b.crop_id, b.unit); if (per) { kg = Number(b.quantity) * per; basis = 'kg per ' + b.unit + ' history'; } }
    if (kg === null) continue;
    kg = round(Math.max(0, kg - Number(b.sold)), 2); if (kg <= 0) continue;
    out.push({ id: b.id, batch_no: b.batch_no, crop_id: b.crop_id, kg: kg, ready: ready[b.id] || (b.harvest_date ? ymd(b.harvest_date) : null), basis: basis });
  }
  return out;
}
function clearGrowingCache() { cache.invalidate('growing batches'); }

/**
 * Free supply of a crop for an order due on 'due': fresh stock, then batches growing for stock that are forecast ready
 * by then. Other confirmed orders' unassigned kg are served first (from stock, then from the growing forecast).
 */
async function freeSupplyKg(query, cropId, excludeSoId, due) {
  const s = await query("SELECT IFNULL(SUM(GREATEST(0, b.yield_kg - IFNULL((SELECT SUM(l.quantity) FROM sales_order_lines l JOIN sales_orders so ON so.id=l.sales_order_id WHERE l.batch_id=b.id AND l.unit='kg' AND so.status<>'cancelled'),0))),0) AS kg " +
    "FROM batches b WHERE b.crop_id=? AND b.status='completed' AND b.yield_kg > 0 AND b.harvest_date >= DATE_SUB(CURDATE(), INTERVAL " + FRESH_DAYS + ' DAY)', [cropId]);
  const c = await query("SELECT IFNULL(SUM(l.quantity),0) AS kg FROM sales_order_lines l JOIN sales_orders so ON so.id=l.sales_order_id WHERE l.crop_id=? AND l.batch_id IS NULL AND l.unit='kg' AND so.status='confirmed' AND so.id<>?", [cropId, excludeSoId || 0]);
  const grow = (await growingBatches(query)).filter(function (b) { return b.crop_id === cropId && (!due || !b.ready || b.ready <= due); });
  const stock = Number(s[0].kg), other = Number(c[0].kg), g = grow.reduce(function (t, b) { return t + b.kg; }, 0);
  return { stock: Math.max(0, round(stock - other, 2)), growing: Math.max(0, round(g - Math.max(0, other - stock), 2)), batches: grow };
}

/**
 * Supply check of a sales order. Each line is covered by its traced batch, by free harvested stock (kg lines), by
 * batches growing for stock that are forecast ready by the delivery date (kg lines), and by the production orders
 * planned for this order (converted to the line's unit); whatever remains is a shortage.
 */
async function fulfilment(query, soId) {
  const so = (await query('SELECT so.*, c.code AS customer_code, c.name AS customer_name, c.name_zh AS customer_name_zh FROM sales_orders so JOIN customers c ON c.id=so.customer_id WHERE so.id=?', [soId]))[0];
  if (!so) return null;
  const lines = await query('SELECT l.*, cr.code AS crop_code, cr.name_en AS crop_name, cr.name_zh AS crop_name_zh, b.batch_no, b.status AS batch_status FROM sales_order_lines l LEFT JOIN crops cr ON cr.id=l.crop_id LEFT JOIN batches b ON b.id=l.batch_id WHERE l.sales_order_id=? ORDER BY l.id', [soId]);
  const pos = await query("SELECT po.id, po.order_no, po.crop_id, po.quantity, po.unit, po.completed_qty, po.status, po.plan_start, po.plan_end, po.priority, g.code AS greenhouse_code, c.name_en AS crop_name, c.name_zh AS crop_name_zh " +
    "FROM production_orders po JOIN greenhouses g ON g.id=po.greenhouse_id JOIN crops c ON c.id=po.crop_id WHERE po.sales_order_id=? AND po.status<>'cancelled' ORDER BY po.id", [soId]);
  const due = so.delivery_date ? ymd(so.delivery_date) : null;
  pos.forEach(function (p) { p.late = !!(due && p.status !== 'completed' && ymd(p.plan_end) > due); p.remaining = Number(p.quantity); });
  const done = ['delivered', 'invoiced'].indexOf(so.status) >= 0, cancelled = so.status === 'cancelled';
  const stock = {}, perUnit = {};
  const out = [];
  for (const l of lines) {
    const qty = Number(l.quantity);
    const row = { id: l.id, description: l.description, crop_id: l.crop_id, crop_name: l.crop_name, crop_name_zh: l.crop_name_zh, batch_id: l.batch_id, batch_no: l.batch_no, quantity: qty, unit: l.unit, amount: Number(l.amount), from_batch: 0, from_stock: 0, from_growing: 0, from_production: 0, shortage: 0, status: 'covered' };
    if (cancelled) row.status = 'cancelled';
    else if (l.batch_id) { row.from_batch = qty; row.status = 'batch'; }
    else if (done) row.status = 'fulfilled';
    else if (!l.crop_id) row.status = 'n/a';
    else {
      let need = qty;
      if (l.unit === 'kg') {
        if (stock[l.crop_id] === undefined) stock[l.crop_id] = await freeSupplyKg(query, l.crop_id, so.id, due);
        const sp = stock[l.crop_id];
        row.from_stock = round(Math.min(need, sp.stock), 2); sp.stock = round(sp.stock - row.from_stock, 2); need = round(need - row.from_stock, 3);
        row.from_growing = round(Math.min(need, sp.growing), 2); sp.growing = round(sp.growing - row.from_growing, 2); need = round(need - row.from_growing, 3);
        if (row.from_growing > 0) row.growing_batches = sp.batches.map(function (b) { return { batch_no: b.batch_no, kg: b.kg, ready: b.ready, basis: b.basis }; });
      }
      for (const p of pos) {
        if (need <= 0) break;
        if (p.crop_id !== l.crop_id || p.remaining <= 0) continue;
        let rate = null; // line units per production unit
        if (unitKey(p.unit) === unitKey(l.unit)) rate = 1;
        else if (l.unit === 'kg') {
          const k = l.crop_id + '|' + p.unit;
          if (perUnit[k] === undefined) perUnit[k] = (await kgPerUnit(query, l.crop_id, p.unit)) || DEFAULT_KG_PER_UNIT;
          rate = perUnit[k];
        }
        if (!rate) continue;
        const take = Math.min(need, p.remaining * rate);
        row.from_production = round(row.from_production + take, 2); p.remaining -= take / rate; need = round(need - take, 3);
      }
      row.shortage = Math.max(0, round(need, 2));
      row.status = row.shortage > 0 ? 'short' : row.from_production > 0 ? 'planned' : row.from_growing > 0 ? 'growing' : 'in_stock';
    }
    out.push(row);
  }
  pos.forEach(function (p) { delete p.remaining; });
  const short = out.filter(function (x) { return x.status === 'short'; }).length;
  const late = pos.filter(function (p) { return p.late; }).length;
  return {
    sales_order: so, lines: out, production_orders: pos,
    status: cancelled ? 'cancelled' : done ? 'fulfilled' : short ? 'short' : late ? 'late' : pos.length ? 'planned' : 'covered',
    short_lines: short, late_orders: late
  };
}

/**
 * Create production orders for every short line of an open sales order. Quantity in kg is converted to trays with the
 * crop's historical kg/tray; the order is scheduled back from the requested delivery date by the crop cycle.
 * opts: { greenhouse_id, user_id, nextNo(query, table, col, prefix) }
 */
async function planProduction(query, soId, opts) {
  const f = await fulfilment(query, soId);
  if (!f) return null;
  const so = f.sales_order;
  if (so.status !== 'draft' && so.status !== 'confirmed') throw conflict('Only draft or confirmed orders can be planned (status "' + so.status + '")');
  const created = [];
  const today = todayStr();
  for (const l of f.lines.filter(function (x) { return x.status === 'short'; })) {
    const crop = (await query('SELECT id, code, name_en, cycle_days_min, cycle_days_max FROM crops WHERE id=?', [l.crop_id]))[0];
    const unit = l.unit === 'kg' ? 'trays' : ['trays', 'plants', 'units'].indexOf(unitKey(l.unit)) >= 0 ? unitKey(l.unit) : 'units';
    let qty = Math.ceil(l.shortage), per = null;
    if (l.unit === 'kg') { per = (await kgPerUnit(query, crop.id, 'trays')) || DEFAULT_KG_PER_UNIT; qty = Math.ceil(l.shortage / per); }
    const last = (await query("SELECT greenhouse_id, zone_id, variety_id FROM production_orders WHERE crop_id=? AND status<>'cancelled' ORDER BY id DESC LIMIT 1", [crop.id]))[0];
    let ghId = opts.greenhouse_id || (last && last.greenhouse_id);
    if (!ghId) ghId = (await query('SELECT id FROM greenhouses ORDER BY code LIMIT 1'))[0].id;
    const sameGh = last && last.greenhouse_id === ghId;
    const cycle = Number(crop.cycle_days_max || crop.cycle_days_min || 30);
    const due = so.delivery_date ? ymd(so.delivery_date) : addDays(today, cycle);
    let start = addDays(due, -cycle); if (start < today) start = today;
    const end = addDays(start, cycle);
    const late = end > due;
    const no = await opts.nextNo(query, 'production_orders', 'order_no', 'PO-' + today.slice(0, 4) + '-');
    const row = {
      order_no: no, crop_id: crop.id, variety_id: (last && last.variety_id) || null,
      greenhouse_id: ghId, zone_id: sameGh ? last.zone_id : null, quantity: qty, unit: unit, plan_start: start, plan_end: end, status: 'planned',
      priority: late ? 'high' : 'normal', customer: String(so.customer_name).slice(0, 120), sales_order_id: so.id, created_by: opts.user_id || null,
      notes: ('For ' + so.so_no + ': ' + l.description + ' (' + l.shortage + ' ' + l.unit + ' short' + (per ? ', ' + per + ' kg/tray from harvest history' : '') + ')').slice(0, 2000)
    };
    const k = Object.keys(row);
    const ins = await query('INSERT INTO production_orders (' + k.join(',') + ') VALUES (' + k.map(function () { return '?'; }).join(',') + ')', k.map(function (x) { return row[x]; }));
    created.push({ id: ins.insertId, order_no: no, crop: crop.name_en, quantity: qty, unit: unit, plan_start: start, plan_end: end, late: late, kg_per_unit: per });
  }
  return { sales_order_id: so.id, so_no: so.so_no, created: created };
}

/**
 * Material requirements of production orders from the crop bill of materials (crop_materials, per order unit).
 * opts.poId: one order (any status); otherwise every open order. Issued = issues/consumption already booked to the
 * order or its batches.
 */
async function requirementLines(query, opts) {
  const o = opts || {};
  return (await query('SELECT po.id AS po_id, po.order_no, po.status AS po_status, po.quantity AS po_quantity, po.unit AS po_unit, po.plan_start, po.sales_order_id, cm.material_id, cm.qty_per_unit, ' +
    'm.code, m.name, m.name_zh, m.unit, m.current_stock, m.min_stock, m.unit_cost, m.supplier_id, ' +
    "IFNULL((SELECT -SUM(mt.quantity) FROM material_transactions mt WHERE mt.material_id=cm.material_id AND mt.txn_type IN ('issue','consumption') AND (mt.production_order_id=po.id OR mt.batch_id IN (SELECT b.id FROM batches b WHERE b.production_order_id=po.id))),0) AS issued " +
    'FROM production_orders po JOIN crop_materials cm ON cm.crop_id=po.crop_id AND cm.unit=po.unit JOIN materials m ON m.id=cm.material_id ' +
    'WHERE ' + (o.poId ? 'po.id=?' : 'po.status IN (?)') + ' ORDER BY po.plan_start, po.id, m.code', [o.poId ? o.poId : ACTIVE_PO])).map(function (r) {
    const required = round(Number(r.qty_per_unit) * Number(r.po_quantity), 3);
    const issued = round(Math.max(0, Number(r.issued)), 3);
    return Object.assign(r, { required: required, issued: issued, remaining: round(Math.max(0, required - issued), 3), current_stock: Number(r.current_stock), min_stock: Number(r.min_stock), unit_cost: Number(r.unit_cost) });
  });
}

/** Open production demand per material, net of stock: material_id -> { remaining, orders[] }. */
async function openDemand(query) {
  const lines = await requirementLines(query);
  const m = {};
  lines.forEach(function (r) {
    if (r.remaining <= 0) return;
    const x = m[r.material_id] = m[r.material_id] || { remaining: 0, orders: [] };
    x.remaining = round(x.remaining + r.remaining, 3);
    if (x.orders.indexOf(r.order_no) < 0) x.orders.push(r.order_no);
  });
  return m;
}

/** Requirements of one production order with availability: what can be issued now and what must be bought. */
async function orderMaterials(query, poId) {
  const rows = await requirementLines(query, { poId: poId });
  const demand = await openDemand(query);
  rows.forEach(function (r) {
    const d = demand[r.material_id];
    r.open_demand = d ? d.remaining : 0; // all open orders, this one included
    r.available = round(Math.min(r.remaining, r.current_stock), 3);
    r.short = round(Math.max(0, r.remaining - r.current_stock), 3);
    r.cost = round(r.required * r.unit_cost, 2);
  });
  return {
    rows: rows,
    status: !rows.length ? 'no_bom' : rows.every(function (r) { return r.remaining <= 0; }) ? 'issued' : rows.some(function (r) { return r.short > 0; }) ? 'short' : 'available',
    planned_cost: round(rows.reduce(function (t, r) { return t + r.cost; }, 0), 2)
  };
}

/**
 * Issue the unissued bill of materials of a released production order to the order and its latest batch
 * (as far as stock allows). Returns what was issued and what is still missing.
 */
async function issueMaterials(query, poId, userId) {
  const po = (await query('SELECT * FROM production_orders WHERE id=? FOR UPDATE', [poId]))[0];
  if (!po) throw notFound();
  if (['in_progress', 'delayed'].indexOf(po.status) < 0) throw conflict('Release the production order before issuing materials (status "' + po.status + '")');
  const batch = (await query('SELECT id FROM batches WHERE production_order_id=? ORDER BY id DESC LIMIT 1', [po.id]))[0];
  const rows = await requirementLines(query, { poId: po.id });
  if (!rows.length) throw conflict('No bill of materials is defined for this crop and unit (' + po.unit + ')');
  const issued = [], short = [];
  for (const r of rows) {
    if (r.remaining <= 0) continue;
    const m = (await query('SELECT current_stock, unit_cost FROM materials WHERE id=? FOR UPDATE', [r.material_id]))[0];
    const qty = round(Math.min(r.remaining, Number(m.current_stock)), 3);
    if (qty < r.remaining) short.push({ code: r.code, name: r.name, unit: r.unit, short: round(r.remaining - qty, 3) });
    if (qty <= 0) continue;
    await require('./stock').post(query, { material_id: r.material_id, txn_type: 'issue', quantity: -qty, unit_cost: Number(m.unit_cost), production_order_id: po.id, batch_id: batch ? batch.id : null, notes: 'Issued per bill of materials for ' + po.order_no, user_id: userId || null, allow_short: true });
    issued.push({ code: r.code, name: r.name, unit: r.unit, quantity: qty });
  }
  if (batch && issued.length) {
    await query('INSERT INTO batch_events (batch_id, stage, description, occurred_at) VALUES (?,?,?,NOW())', [batch.id, 'materials', ('Materials issued: ' + issued.map(function (x) { return x.code + ' ' + x.quantity + ' ' + x.unit; }).join(', ')).slice(0, 255)]);
  }
  return { order_no: po.order_no, batch_id: batch ? batch.id : null, issued: issued, short: short };
}

/**
 * CPS climate compliance of a batch: hourly greenhouse temperature and humidity over the growing period, judged
 * against the growth stage's range for that day (the crop's range when no stage applies), plus alarms raised.
 */
/** climateCompliance on the pool (not inside a transaction), cached 5 min between writes. */
function climateComplianceCached(batchId, endDate) { return cache.memo('chain.climate:' + batchId + ':' + (endDate || ''), 300000, function () { return climateCompliance(require('../db').query, batchId, endDate); }); }
async function climateCompliance(query, batchId, endDate) {
  const b = (await query('SELECT id, crop_id, greenhouse_id, start_date, harvest_date, status FROM batches WHERE id=?', [batchId]))[0];
  if (!b) return null;
  const start = ymd(b.start_date);
  let end = endDate || (b.status === 'completed' && b.harvest_date ? ymd(b.harvest_date) : todayStr());
  if (end > todayStr()) end = todayStr();
  const crop = (await query('SELECT temp_min, temp_max, hum_min, hum_max FROM crops WHERE id=?', [b.crop_id]))[0] || {};
  const stages = await query('SELECT name, day_start, day_end, temp_min, temp_max, hum_min, hum_max FROM growth_stages WHERE crop_id=? ORDER BY seq', [b.crop_id]);
  const hours = await query("SELECT DATE_FORMAT(recorded_at, '%Y-%m-%d %H') AS h, metric, AVG(value) AS v FROM sensor_readings WHERE greenhouse_id=? AND metric IN ('temperature','humidity') AND quality='good' AND recorded_at >= ? AND recorded_at < DATE_ADD(?, INTERVAL 1 DAY) GROUP BY h, metric", [b.greenhouse_id, start, end]);
  const tol = Object.assign({}, TOLERANCE);
  (await query("SELECT skey, svalue FROM settings WHERE skey IN ('cps.climate_tolerance_temp','cps.climate_tolerance_hum')")).forEach(function (x) {
    const v = Number(x.svalue); if (!isNaN(v) && v >= 0) tol[x.skey === 'cps.climate_tolerance_temp' ? 'temperature' : 'humidity'] = v;
  });
  const byHour = {};
  hours.forEach(function (x) { (byHour[x.h] = byHour[x.h] || {})[x.metric] = Number(x.v); });
  const num = function (v) { return v === null || v === undefined ? null : Number(v); };
  const t0 = toTime(start);
  const stat = { temperature: { n: 0, ok: 0, low: 0, high: 0, min: null, max: null }, humidity: { n: 0, ok: 0, low: 0, high: 0, min: null, max: null } };
  let total = 0, ok = 0;
  Object.keys(byHour).forEach(function (h) {
    const day = Math.floor((new Date(h.slice(0, 10) + 'T00:00:00').getTime() - t0) / dayMs);
    const st = stages.filter(function (s) { return day >= s.day_start && day <= s.day_end; })[0];
    const range = {
      temperature: [num(st && st.temp_min !== null ? st.temp_min : crop.temp_min), num(st && st.temp_max !== null ? st.temp_max : crop.temp_max)],
      humidity: [num(st && st.hum_min !== null ? st.hum_min : crop.hum_min), num(st && st.hum_max !== null ? st.hum_max : crop.hum_max)]
    };
    let judged = false, inRange = true;
    ['temperature', 'humidity'].forEach(function (m) {
      const v = byHour[h][m]; const r = range[m];
      if (v === undefined || (r[0] === null && r[1] === null)) return;
      const s = stat[m]; s.n++; judged = true;
      s.min = s.min === null ? v : Math.min(s.min, v); s.max = s.max === null ? v : Math.max(s.max, v);
      if (r[0] !== null && v < r[0] - tol[m]) { s.low++; inRange = false; } else if (r[1] !== null && v > r[1] + tol[m]) { s.high++; inRange = false; } else s.ok++;
    });
    if (judged) { total++; if (inRange) ok++; }
  });
  const al = await query('SELECT level, COUNT(*) AS n FROM alarms WHERE greenhouse_id=? AND raised_at >= ? AND raised_at < DATE_ADD(?, INTERVAL 1 DAY) GROUP BY level', [b.greenhouse_id, start, end]);
  const alarms = { total: 0, critical: 0, major: 0, minor: 0 };
  al.forEach(function (x) { alarms[x.level] = Number(x.n); alarms.total += Number(x.n); });
  const score = total ? round(100 * ok / total, 1) : null;
  const cut = await climateThresholds(query);
  let status = score === null ? 'no_data' : score >= cut.good ? 'good' : score >= cut.watch ? 'watch' : 'at_risk';
  if (status === 'good' && alarms.critical > 0) status = 'watch';
  const metric = function (m) { const s = stat[m]; return { hours: s.n, score: s.n ? round(100 * s.ok / s.n, 1) : null, low_hours: s.low, high_hours: s.high, min: s.min === null ? null : round(s.min, 1), max: s.max === null ? null : round(s.max, 1), range: [num(crop[m === 'temperature' ? 'temp_min' : 'hum_min']), num(crop[m === 'temperature' ? 'temp_max' : 'hum_max'])] }; };
  return { batch_id: b.id, from: start, to: end, hours: total, in_range_hours: ok, score: score, status: status, temperature: metric('temperature'), humidity: metric('humidity'), alarms: alarms, staged: stages.length > 0, tolerance: tol, thresholds: cut };
}

/** Store the climate result on the batch (at harvest, so it travels with the batch to sales and traceability). */
async function storeClimate(query, batchId, c) {
  if (!c) return;
  const sc1 = c.score === null || c.score === undefined ? null : Math.round(Number(c.score) * 10) / 10; // column is DECIMAL(5,1)
  // only when something changed: an unchanged write would still add a sync change-log entry (syncSchema.js)
  await query('UPDATE batches SET climate_score=?, climate_status=?, climate_alarms=? WHERE id=? AND NOT (climate_score <=> ? AND climate_status <=> ? AND climate_alarms <=> ?)', [sc1, c.status, c.alarms.total, batchId, sc1, c.status, c.alarms.total]);
}

/**
 * Purchase suggestions (MES -> ERP): unissued bill-of-materials demand of open production orders plus minimum stock.
 * Suggested = demand + 2 x minimum - stock - already on open purchase orders, for every material whose stock after the
 * demand falls below its minimum.
 */
async function purchaseSuggestions(query) {
  const demand = await openDemand(query);
  const ids = Object.keys(demand).map(Number);
  const rows = await query("SELECT m.id, m.code, m.name, m.name_zh, m.unit, m.current_stock, m.min_stock, m.unit_cost, m.supplier_id, s.name AS supplier_name, " +
    "IFNULL((SELECT SUM(GREATEST(0, l.quantity - l.received_qty)) FROM purchase_order_lines l JOIN purchase_orders po ON po.id=l.purchase_order_id WHERE l.material_id=m.id AND po.status IN ('draft','ordered','partial')),0) AS on_order " +
    "FROM materials m LEFT JOIN suppliers s ON s.id=m.supplier_id WHERE m.status='active' AND (m.current_stock < m.min_stock" + (ids.length ? ' OR m.id IN (?)' : '') + ')', ids.length ? [ids] : []);
  const out = [];
  rows.forEach(function (x) {
    const d = demand[x.id];
    x.production_demand = d ? d.remaining : 0; x.for_orders = d ? d.orders : [];
    const after = Number(x.current_stock) - x.production_demand;
    if (after >= Number(x.min_stock)) return;
    x.reason = x.production_demand > 0 ? 'production' : 'min_stock';
    x.suggested_qty = Math.ceil(Math.max(0, x.production_demand + Number(x.min_stock) * 2 - Number(x.current_stock) - Number(x.on_order)));
    out.push(x);
  });
  out.sort(function (a, b) { return (b.reason === 'production') - (a.reason === 'production') || (Number(a.current_stock) / (Number(a.min_stock) || 1)) - (Number(b.current_stock) / (Number(b.min_stock) || 1)); });
  return out;
}

/**
 * Draft purchase orders for materials that open production orders will run short of (one draft per supplier).
 * Only shortfalls not already on an open purchase order; materials without a supplier are reported, not drafted.
 * The drafts still need a buyer to review and send them.
 */
async function autoPurchaseDrafts(query, opts) {
  opts = opts || {};
  const sug = (await purchaseSuggestions(query)).filter(function (x) { return x.reason === 'production' && x.suggested_qty > 0; });
  const bySup = {}; const noSupplier = [];
  sug.forEach(function (x) { if (!x.supplier_id) noSupplier.push(x.code); else (bySup[x.supplier_id] = bySup[x.supplier_id] || []).push(x); });
  const erp = require('./erp'); const st = await erp.erpSettings(query); const created = [];
  for (const sid of Object.keys(bySup)) {
    const items = bySup[sid];
    const lines = items.map(function (x) { const price = Number(x.unit_cost) || 0; return { material_id: x.id, description: (x.name + ' - for ' + x.for_orders.join(', ')).slice(0, 200), quantity: x.suggested_qty, unit_price: price, amount: round(x.suggested_qty * price, 2) }; });
    const sub = round(lines.reduce(function (t, l) { return t + l.amount; }, 0), 2); const tax = round(sub * Number(st['erp.tax_rate'] || 0) / 100, 2);
    const no = await erp.nextDocNo(query, 'purchase_orders', 'po_no', 'PUR-' + todayStr().slice(0, 4) + '-');
    // Prices are the materials' unit costs, which are kept in the base currency: drafts are in the base currency
    const baseCur = await require('./fx').base(query);
    const ins = await query("INSERT INTO purchase_orders (po_no, supplier_id, order_date, status, currency, fx_rate, tax_rate, subtotal, tax_amount, total, notes, created_by) VALUES (?,?,?,'draft',?,1,?,?,?,?,?,?)",
      [no, Number(sid), todayStr(), baseCur, Number(st['erp.tax_rate'] || 0), sub, tax, round(sub + tax, 2), ('Auto-drafted: materials short for production orders ' + Array.from(new Set([].concat.apply([], items.map(function (x) { return x.for_orders; })))).join(', ') + '. Review before sending.').slice(0, 500), opts.user_id || null]);
    for (const l of lines) await query('INSERT INTO purchase_order_lines (purchase_order_id, material_id, description, quantity, unit_price, amount) VALUES (?,?,?,?,?,?)', [ins.insertId, l.material_id, l.description, l.quantity, l.unit_price, l.amount]);
    created.push({ id: ins.insertId, po_no: no, supplier_id: Number(sid), supplier_name: items[0].supplier_name, lines: lines.length, total: round(sub + tax, 2), materials: items.map(function (x) { return x.code; }) });
  }
  return { created: created, no_supplier: noSupplier };
}

module.exports = {
  purchaseSuggestions: purchaseSuggestions, autoPurchaseDrafts: autoPurchaseDrafts, growingBatches: growingBatches, clearGrowingCache: clearGrowingCache, freeSupplyKg: freeSupplyKg,
  CLIMATE: CLIMATE, climateThresholds: climateThresholds, FRESH_DAYS: FRESH_DAYS, ACTIVE_PO: ACTIVE_PO,
  kgPerUnit: kgPerUnit, freeStockKg: freeStockKg, fulfilment: fulfilment, planProduction: planProduction,
  requirementLines: requirementLines, openDemand: openDemand, orderMaterials: orderMaterials, issueMaterials: issueMaterials,
  climateCompliance: climateCompliance, climateComplianceCached: climateComplianceCached, storeClimate: storeClimate
};
