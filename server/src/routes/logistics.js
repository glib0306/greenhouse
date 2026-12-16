'use strict';
/**
 * Packing, cold storage, dispatch and distribution (SRS 3.16), food safety records (SRS 3.17). Tables: supplySchema.js.
 *
 * Packing turns a batch's recorded harvest into a lot (LOT-YYMMDD-NNN) of one grade and pack format; a batch cannot
 * be packed beyond its harvest. A lot lives in a cold room until it is shipped or discarded; its best-before date
 * follows the format's shelf life. Cold rooms take temperature checks; a reading outside the room's limits raises
 * an alarm, the next reading within them clears it.
 *
 * Shipments (SHP-YYYY-NNNN): planned -> loaded (packs leave the lots) -> in_transit -> delivered, or cancelled (a
 * loaded shipment gives its packs back). Every step writes a tracking event and the batches' history; delivering a
 * shipment of a confirmed sales order delivers the order. Loading chilled lots on a vehicle without refrigeration is
 * allowed but reported.
 *
 * Food safety records (FS-YYYY-NNNN): a failed check needs a corrective action; a second person verifies the record,
 * after which it is locked.
 */
const { Router, bad, notFound, conflict } = require('../lib/http');
const { requirePerm, audit } = require('../lib/auth');
const { coerce } = require('../lib/resource');
const { nextDocNo } = require('../lib/erp');
const sup = require('../supplySchema');
const db = require('../db');
const r = new Router();

const r2 = function (x) { return Math.round(Number(x || 0) * 100) / 100; };
const d10 = function (v) { return v ? String(v).slice(0, 10) : null; };
const addDays = function (date, n) { const d = new Date(date + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const event = function (q, batchId, stage, text, at) { return q('INSERT INTO batch_events (batch_id, stage, description, occurred_at) VALUES (?,?,?,?)', [batchId, stage, String(text).slice(0, 255), at || db.now()]); };

// ------------------------------------------------------------------ overview
r.get('/logistics/overview', requirePerm('production:read'), async function () {
  const today = db.today();
  const stock = await db.one("SELECT COUNT(*) AS lots, IFNULL(SUM(kg_left),0) AS kg, IFNULL(SUM(packs_left),0) AS packs, SUM(best_before IS NOT NULL AND best_before < ?) AS expired, SUM(best_before IS NOT NULL AND best_before BETWEEN ? AND ?) AS expiring FROM pack_lots WHERE status IN ('packed','stored') AND packs_left > 0", [today, today, addDays(today, 2)]);
  const rooms = await coldRooms();
  const ship = await db.one("SELECT SUM(status='planned') AS planned, SUM(status IN ('loaded','in_transit')) AS on_road, SUM(status='delivered' AND delivered_at >= ?) AS delivered_7d FROM shipments", [addDays(today, -7)]);
  const fs = await db.one("SELECT SUM(result='fail') AS fails, SUM(result='fail' AND verified_by IS NULL) AS open_fails, COUNT(*) AS n FROM food_safety_records WHERE record_date >= ?", [addDays(today, -30)]);
  const packable = await packableBatches();
  return {
    stock: { lots: Number(stock.lots), kg: r2(stock.kg), packs: Number(stock.packs), expired: Number(stock.expired || 0), expiring: Number(stock.expiring || 0) },
    rooms: rooms, rooms_out_of_range: rooms.filter(function (x) { return x.last && x.last.out_of_range; }).length,
    shipments: { planned: Number(ship.planned || 0), on_road: Number(ship.on_road || 0), delivered_7d: Number(ship.delivered_7d || 0) },
    food_safety_30d: { checks: Number(fs.n), fails: Number(fs.fails || 0), open_fails: Number(fs.open_fails || 0) },
    to_pack_kg: r2(packable.reduce(function (s, b) { return s + b.packable_kg; }, 0))
  };
});

async function coldRooms() {
  const rooms = await db.query("SELECT c.*, (SELECT IFNULL(SUM(kg_left),0) FROM pack_lots l WHERE l.cold_room_id=c.id AND l.status='stored') AS stored_kg, (SELECT COUNT(*) FROM pack_lots l WHERE l.cold_room_id=c.id AND l.status='stored' AND l.packs_left > 0) AS lots FROM cold_rooms c ORDER BY c.code");
  for (const c of rooms) {
    c.last = await db.one('SELECT logged_at, temperature, humidity, out_of_range, source FROM cold_room_logs WHERE room_id=? ORDER BY logged_at DESC, id DESC LIMIT 1', [c.id]) || null;
    c.stored_kg = r2(c.stored_kg); c.lots = Number(c.lots);
    c.fill_pct = c.capacity_kg ? Math.round(1000 * c.stored_kg / Number(c.capacity_kg)) / 10 : null;
  }
  return rooms;
}
r.get('/logistics/cold-rooms', requirePerm('production:read'), async function () { return coldRooms(); });

// ------------------------------------------------------------------ cold room temperature logs
r.get('/cold-rooms/:id/logs', requirePerm('production:read'), async function (req) {
  const room = await db.one('SELECT * FROM cold_rooms WHERE id=?', [req.params.id]);
  if (!room) throw notFound('No such cold room');
  const days = Math.min(Math.max(parseInt(req.query.days, 10) || 14, 1), 365);
  const rows = await db.query('SELECT l.*, u.display_name AS logged_by FROM cold_room_logs l LEFT JOIN users u ON u.id=l.created_by WHERE l.room_id=? AND l.logged_at >= ? ORDER BY l.logged_at, l.id', [room.id, addDays(db.today(), -days) + ' 00:00:00']);
  const out = rows.filter(function (x) { return Number(x.out_of_range); }).length;
  return { room: room, rows: rows, readings: rows.length, out_of_range: out, compliance_pct: rows.length ? Math.round(1000 * (rows.length - out) / rows.length) / 10 : null };
});

r.post('/cold-rooms/:id/logs', requirePerm('production:write'), async function (req) {
  const room = await db.one('SELECT * FROM cold_rooms WHERE id=?', [req.params.id]);
  if (!room) throw notFound('No such cold room');
  const b = req.body || {};
  const t = coerce('temperature', { type: 'number', required: true, min: -40, max: 60 }, b.temperature);
  const h = b.humidity === '' || b.humidity === null || b.humidity === undefined ? null : coerce('humidity', { type: 'number', min: 0, max: 100 }, b.humidity);
  const at = b.logged_at ? coerce('logged_at', { type: 'datetime' }, b.logged_at) : db.now();
  const why = [];
  if (t < Number(room.temp_min) || t > Number(room.temp_max)) why.push(t + ' °C outside ' + Number(room.temp_min) + '–' + Number(room.temp_max) + ' °C');
  if (h !== null && room.hum_min !== null && room.hum_max !== null && (h < Number(room.hum_min) || h > Number(room.hum_max))) why.push(h + ' % RH outside ' + Number(room.hum_min) + '–' + Number(room.hum_max) + ' %');
  const note = coerce('note', { type: 'string', max: 255 }, b.note) || null;
  if (why.length && !note) throw bad('note: say what was done about the out-of-range reading (' + why.join('; ') + ')', { field: 'note' });
  const ins = await db.query('INSERT INTO cold_room_logs (room_id, logged_at, temperature, humidity, source, out_of_range, note, created_by) VALUES (?,?,?,?,?,?,?,?)', [room.id, at, t, h, 'manual', why.length ? 1 : 0, note, req.user.id]);
  const key = 'cold_room:' + room.id;
  if (why.length) {
    const open = await db.one("SELECT id FROM alarms WHERE alarm_key=? AND status IN ('active','acknowledged')", [key]);
    if (open) await db.query('UPDATE alarms SET value=? WHERE id=?', [t, open.id]);
    else await db.query("INSERT INTO alarms (alarm_key, level, metric, value, message_en, message_zh, status, raised_at) VALUES (?,?,?,?,?,?,'active',?)",
      [key, 'warning', 'temperature', t, 'Cold room ' + room.code + ': ' + why.join('; '), '冷库 ' + room.code + '：读数超出范围（' + why.join('；') + '）', db.now()]);
  } else {
    await db.query("UPDATE alarms SET status='cleared', cleared_at=? WHERE alarm_key=? AND status IN ('active','acknowledged')", [db.now(), key]);
  }
  await audit(req, 'create', 'cold_room_logs', ins.insertId, { room: room.code, temperature: t, out_of_range: why.length > 0 });
  return { id: ins.insertId, out_of_range: why.length > 0, reasons: why };
});

// ------------------------------------------------------------------ packing
async function packableBatches(batchId, q) {
  const rows = await (q || db.query)("SELECT b.id, b.batch_no, b.quality_grade, b.greenhouse_id, c.name_en AS crop_name, c.name_zh AS crop_name_zh, g.code AS greenhouse_code, " +
    "(SELECT IFNULL(SUM(h.quantity_kg),0) FROM harvest_records h WHERE h.batch_id=b.id) AS harvested_kg, (SELECT MAX(h.harvested_on) FROM harvest_records h WHERE h.batch_id=b.id) AS last_harvest, " +
    "(SELECT IFNULL(SUM(l.net_kg),0) FROM pack_lots l WHERE l.batch_id=b.id) AS packed_kg FROM batches b JOIN crops c ON c.id=b.crop_id LEFT JOIN greenhouses g ON g.id=b.greenhouse_id " +
    'WHERE EXISTS (SELECT 1 FROM harvest_records h WHERE h.batch_id=b.id)' + (batchId ? ' AND b.id=?' : '') + ' ORDER BY last_harvest DESC LIMIT 200', batchId ? [batchId] : []);
  rows.forEach(function (x) { x.harvested_kg = r2(x.harvested_kg); x.packed_kg = r2(x.packed_kg); x.packable_kg = r2(Math.max(0, x.harvested_kg - x.packed_kg)); x.last_harvest = d10(x.last_harvest); });
  // The packing list covers fresh harvest (last 30 days); a named batch is always checked in full
  const since = addDays(db.today(), -30);
  return batchId ? rows : rows.filter(function (x) { return x.packable_kg > 0.005 && x.last_harvest >= since; });
}
r.get('/pack-lots/packable', requirePerm('production:read'), async function () { return packableBatches(); });

const LOT_SELECT = 'SELECT l.*, b.batch_no, b.greenhouse_id, c.name_en AS crop_name, c.name_zh AS crop_name_zh, p.code AS pack_code, p.name AS pack_name, p.name_zh AS pack_name_zh, p.net_kg AS pack_net_kg, ' +
  'r.code AS room_code, r.name AS room_name, u.display_name AS packed_by_name FROM pack_lots l JOIN batches b ON b.id=l.batch_id JOIN crops c ON c.id=b.crop_id JOIN packaging_types p ON p.id=l.packaging_type_id ' +
  'LEFT JOIN cold_rooms r ON r.id=l.cold_room_id LEFT JOIN users u ON u.id=l.packed_by';

r.get('/pack-lots', requirePerm('production:read'), async function (req) {
  const where = []; const p = [];
  const st = String(req.query.status || 'in_stock');
  if (st === 'in_stock') where.push("l.status IN ('packed','stored') AND l.packs_left > 0");
  else if (st !== 'all') { where.push('l.status=?'); p.push(st); }
  if (req.query.batch_id) { where.push('l.batch_id=?'); p.push(Number(req.query.batch_id)); }
  if (req.query.cold_room_id) { where.push('l.cold_room_id=?'); p.push(Number(req.query.cold_room_id)); }
  if (req.query.search) { const s = '%' + String(req.query.search).slice(0, 60) + '%'; where.push('(l.lot_no LIKE ? OR b.batch_no LIKE ? OR c.name_en LIKE ? OR c.name_zh LIKE ?)'); p.push(s, s, s, s); }
  const w = where.length ? ' WHERE ' + where.join(' AND ') : '';
  const pageSize = Math.min(Math.max(parseInt(req.query.pageSize, 10) || 25, 1), 500), page = Math.max(parseInt(req.query.page, 10) || 1, 1);
  const total = (await db.one('SELECT COUNT(*) AS n FROM pack_lots l JOIN batches b ON b.id=l.batch_id JOIN crops c ON c.id=b.crop_id' + w, p)).n;
  const rows = await db.query(LOT_SELECT + w + ' ORDER BY (l.best_before IS NULL), l.best_before, l.id DESC LIMIT ' + pageSize + ' OFFSET ' + ((page - 1) * pageSize), p);
  const today = db.today();
  rows.forEach(function (x) { x.days_left = x.best_before ? Math.round((new Date(d10(x.best_before) + 'T00:00:00Z') - new Date(today + 'T00:00:00Z')) / 86400e3) : null; });
  return { rows: rows, total: Number(total), page: page, pageSize: pageSize };
});

r.get('/pack-lots/:id', requirePerm('production:read'), async function (req) {
  const x = await db.one(LOT_SELECT + ' WHERE l.id=?', [req.params.id]);
  if (!x) throw notFound('No such lot');
  x.shipments = await db.query('SELECT s.id, s.ship_no, s.status, s.ship_date, s.destination, sl.packs, sl.kg FROM shipment_lines sl JOIN shipments s ON s.id=sl.shipment_id WHERE sl.lot_id=? ORDER BY s.ship_date', [x.id]);
  x.checks = await db.query('SELECT id, rec_no, record_type, record_date, parameter, result FROM food_safety_records WHERE lot_id=? OR batch_id=? ORDER BY record_date DESC LIMIT 20', [x.id, x.batch_id]);
  return x;
});

r.post('/pack-lots', requirePerm('production:write'), async function (req) {
  const b = req.body || {};
  const batchId = coerce('batch_id', { type: 'int', required: true }, b.batch_id);
  const typeId = coerce('packaging_type_id', { type: 'int', required: true }, b.packaging_type_id);
  const packs = coerce('packs', { type: 'int', required: true, min: 1, max: 1000000 }, b.packs);
  const packedOn = coerce('packed_on', { type: 'date' }, b.packed_on) || db.today();
  const pt = await db.one("SELECT * FROM packaging_types WHERE id=? AND status='active'", [typeId]);
  if (!pt) throw bad('packaging_type_id: no such active pack format', { field: 'packaging_type_id' });
  const netKg = b.net_kg === undefined || b.net_kg === '' || b.net_kg === null ? r2(packs * Number(pt.net_kg)) : coerce('net_kg', { type: 'number', min: 0.01 }, b.net_kg);
  const roomId = b.cold_room_id === undefined || b.cold_room_id === '' || b.cold_room_id === null ? null : coerce('cold_room_id', { type: 'int' }, b.cold_room_id);
  const room = roomId ? await db.one("SELECT * FROM cold_rooms WHERE id=? AND status='active'", [roomId]) : null;
  if (roomId && !room) throw bad('cold_room_id: no such active cold room', { field: 'cold_room_id' });
  const bestBefore = coerce('best_before', { type: 'date' }, b.best_before) || (pt.shelf_life_days ? addDays(packedOn, Number(pt.shelf_life_days)) : null);
  const grade = coerce('grade', { type: 'string', max: 20 }, b.grade) || null;
  return db.transaction(async function (c) {
    const q = c.query.bind(c);
    await q('SELECT id FROM batches WHERE id=? FOR UPDATE', [batchId]);
    const pb = (await packableBatches(batchId, q))[0];
    if (!pb) throw bad('batch_id: the batch has no recorded harvest', { field: 'batch_id' });
    if (netKg > pb.packable_kg + 0.005) throw conflict('Only ' + pb.packable_kg + ' kg of ' + pb.batch_no + ' is harvested and not yet packed (' + netKg + ' kg asked)');
    const warnings = [];
    if (pt.material_id) {
      const m = (await q('SELECT id, code, current_stock, unit_cost FROM materials WHERE id=? FOR UPDATE', [pt.material_id]))[0];
      if (m && Number(m.current_stock) < packs) throw conflict('Packaging ' + m.code + ': ' + Number(m.current_stock) + ' in stock, ' + packs + ' needed');
      if (m) {
        await require('../lib/stock').post(q, { material_id: m.id, txn_type: 'issue', quantity: -packs, unit_cost: Number(m.unit_cost), batch_id: batchId, notes: 'Packaging for ' + pb.batch_no, user_id: req.user.id, allow_short: true });
      }
    }
    if (room && room.capacity_kg) {
      const used = (await q("SELECT IFNULL(SUM(kg_left),0) AS v FROM pack_lots WHERE cold_room_id=? AND status='stored'", [room.id]))[0];
      if (Number(used.v) + netKg > Number(room.capacity_kg)) warnings.push(room.code + ' is over capacity: ' + r2(Number(used.v) + netKg) + ' of ' + Number(room.capacity_kg) + ' kg');
    }
    const prefix = 'LOT-' + packedOn.slice(2, 4) + packedOn.slice(5, 7) + packedOn.slice(8, 10) + '-';
    const last = (await q('SELECT lot_no FROM pack_lots WHERE lot_no LIKE ? ORDER BY id DESC LIMIT 1', [prefix + '%']))[0];
    const lotNo = prefix + String(last ? (parseInt(last.lot_no.slice(prefix.length), 10) || 0) + 1 : 1).padStart(3, '0');
    const ins = await q('INSERT INTO pack_lots (lot_no, batch_id, packed_on, grade, packaging_type_id, packs, net_kg, packs_left, kg_left, cold_room_id, best_before, status, packed_by, notes) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      [lotNo, batchId, packedOn, grade, typeId, packs, netKg, packs, netKg, roomId, bestBefore, roomId ? 'stored' : 'packed', req.user.id, coerce('notes', { type: 'string', max: 255 }, b.notes) || null]);
    await event(q, batchId, 'packing', 'Packed ' + packs + ' x ' + pt.name + ' (' + netKg + ' kg' + (grade ? ', grade ' + grade : '') + ') into lot ' + lotNo + (room ? ', stored in ' + room.code : ''));
    await audit(req, 'create', 'pack_lots', ins.insertId, { lot_no: lotNo, batch_id: batchId, packs: packs, kg: netKg });
    return { id: ins.insertId, lot_no: lotNo, best_before: bestBefore, warnings: warnings };
  });
});

r.post('/pack-lots/:id/move', requirePerm('production:write'), async function (req) {
  const lot = await db.one('SELECT * FROM pack_lots WHERE id=?', [req.params.id]);
  if (!lot) throw notFound('No such lot');
  if (['packed', 'stored'].indexOf(lot.status) < 0) throw conflict('Lot is ' + lot.status);
  const roomId = coerce('cold_room_id', { type: 'int', required: true }, (req.body || {}).cold_room_id);
  const room = await db.one("SELECT * FROM cold_rooms WHERE id=? AND status='active'", [roomId]);
  if (!room) throw bad('cold_room_id: no such active cold room', { field: 'cold_room_id' });
  await db.query("UPDATE pack_lots SET cold_room_id=?, status='stored' WHERE id=?", [room.id, lot.id]);
  await event(db.query, lot.batch_id, 'cold_storage', 'Lot ' + lot.lot_no + ' moved to ' + room.code);
  await audit(req, 'move', 'pack_lots', lot.id, { to: room.code });
  return { ok: true, status: 'stored' };
});

r.post('/pack-lots/:id/discard', requirePerm('production:write'), async function (req) {
  const b = req.body || {};
  const reason = coerce('reason', { type: 'string', required: true, max: 200 }, b.reason);
  return db.transaction(async function (c) {
    const lot = (await c.query('SELECT * FROM pack_lots WHERE id=? FOR UPDATE', [req.params.id]))[0];
    if (!lot) throw notFound('No such lot');
    if (['packed', 'stored'].indexOf(lot.status) < 0 || lot.packs_left <= 0) throw conflict('Nothing left in lot ' + lot.lot_no);
    const packs = b.packs === undefined || b.packs === '' ? lot.packs_left : coerce('packs', { type: 'int', min: 1 }, b.packs);
    if (packs > lot.packs_left) throw conflict('Only ' + lot.packs_left + ' packs left');
    const kg = packs === lot.packs_left ? Number(lot.kg_left) : r2(packs * Number(lot.net_kg) / lot.packs);
    const left = lot.packs_left - packs;
    await c.query('UPDATE pack_lots SET packs_left=?, kg_left=?, status=? WHERE id=?', [left, r2(Number(lot.kg_left) - kg), left ? lot.status : 'discarded', lot.id]);
    await event(c.query.bind(c), lot.batch_id, 'discard', 'Discarded ' + packs + ' packs (' + kg + ' kg) of ' + lot.lot_no + ': ' + reason);
    await audit(req, 'discard', 'pack_lots', lot.id, { packs: packs, kg: kg, reason: reason });
    return { ok: true, packs_left: left, status: left ? lot.status : 'discarded' };
  });
});

// ------------------------------------------------------------------ shipments
const SHIP_SELECT = 'SELECT s.*, c.name AS customer_name, so.so_no, so.status AS so_status, v.code AS vehicle_code, v.plate, v.refrigerated, u.display_name AS created_by_name, ' +
  '(SELECT IFNULL(SUM(kg),0) FROM shipment_lines x WHERE x.shipment_id=s.id) AS kg, (SELECT IFNULL(SUM(packs),0) FROM shipment_lines x WHERE x.shipment_id=s.id) AS packs ' +
  'FROM shipments s LEFT JOIN customers c ON c.id=s.customer_id LEFT JOIN sales_orders so ON so.id=s.sales_order_id LEFT JOIN vehicles v ON v.id=s.vehicle_id LEFT JOIN users u ON u.id=s.created_by';

r.get('/shipments', requirePerm('sales:read'), async function (req) {
  const where = []; const p = [];
  const st = String(req.query.status || 'open');
  if (st === 'open') where.push("s.status IN ('planned','loaded','in_transit')");
  else if (st !== 'all') { where.push('s.status=?'); p.push(st); }
  if (req.query.sales_order_id) { where.push('s.sales_order_id=?'); p.push(Number(req.query.sales_order_id)); }
  if (req.query.search) { const s = '%' + String(req.query.search).slice(0, 60) + '%'; where.push('(s.ship_no LIKE ? OR s.destination LIKE ? OR c.name LIKE ? OR so.so_no LIKE ?)'); p.push(s, s, s, s); }
  const w = where.length ? ' WHERE ' + where.join(' AND ') : '';
  const pageSize = Math.min(Math.max(parseInt(req.query.pageSize, 10) || 25, 1), 200), page = Math.max(parseInt(req.query.page, 10) || 1, 1);
  const total = (await db.one('SELECT COUNT(*) AS n FROM shipments s LEFT JOIN customers c ON c.id=s.customer_id LEFT JOIN sales_orders so ON so.id=s.sales_order_id' + w, p)).n;
  const rows = await db.query(SHIP_SELECT + w + ' ORDER BY s.ship_date DESC, s.id DESC LIMIT ' + pageSize + ' OFFSET ' + ((page - 1) * pageSize), p);
  return { rows: rows, total: Number(total), page: page, pageSize: pageSize };
});

async function shipmentOr404(id) {
  const s = await db.one(SHIP_SELECT + ' WHERE s.id=?', [id]);
  if (!s) throw notFound('No such shipment');
  return s;
}
r.get('/shipments/:id', requirePerm('sales:read'), async function (req) {
  const s = await shipmentOr404(req.params.id);
  s.lines = await db.query('SELECT sl.*, l.lot_no, l.grade, l.best_before, l.batch_id, b.batch_no, c.name_en AS crop_name, c.name_zh AS crop_name_zh, p.name AS pack_name, r.code AS room_code, r.temp_max AS room_temp_max ' +
    'FROM shipment_lines sl JOIN pack_lots l ON l.id=sl.lot_id JOIN batches b ON b.id=l.batch_id JOIN crops c ON c.id=b.crop_id JOIN packaging_types p ON p.id=l.packaging_type_id LEFT JOIN cold_rooms r ON r.id=l.cold_room_id WHERE sl.shipment_id=? ORDER BY sl.id', [s.id]);
  s.events = await db.query('SELECT e.*, u.display_name AS by_name FROM shipment_events e LEFT JOIN users u ON u.id=e.created_by WHERE e.shipment_id=? ORDER BY e.occurred_at, e.id', [s.id]);
  return s;
});

async function shipHeader(b, partial) {
  const h = {};
  if (b.sales_order_id !== undefined) {
    h.sales_order_id = b.sales_order_id === '' || b.sales_order_id === null ? null : coerce('sales_order_id', { type: 'int' }, b.sales_order_id);
    if (h.sales_order_id) {
      const so = await db.one('SELECT id, customer_id, status FROM sales_orders WHERE id=?', [h.sales_order_id]);
      if (!so) throw bad('sales_order_id: no such order', { field: 'sales_order_id' });
      if (['confirmed', 'delivered'].indexOf(so.status) < 0) throw bad('sales_order_id: the order is ' + so.status + ' (confirm it first)', { field: 'sales_order_id' });
      h.customer_id = so.customer_id;
    }
  }
  if (b.customer_id !== undefined && h.customer_id === undefined) h.customer_id = b.customer_id === '' || b.customer_id === null ? null : coerce('customer_id', { type: 'int' }, b.customer_id);
  if (!partial || b.destination !== undefined) {
    let dest = coerce('destination', { type: 'string', max: 200 }, b.destination);
    if (!dest && h.customer_id) { const c = await db.one('SELECT name, address FROM customers WHERE id=?', [h.customer_id]); if (c) dest = (c.name + (c.address ? ', ' + c.address : '')).slice(0, 200); }
    if (!dest) throw bad('destination: required (or choose a customer)', { field: 'destination' });
    h.destination = dest;
  }
  if (!partial || b.ship_date !== undefined) h.ship_date = coerce('ship_date', { type: 'date' }, b.ship_date) || db.today();
  if (b.vehicle_id !== undefined) h.vehicle_id = b.vehicle_id === '' || b.vehicle_id === null ? null : coerce('vehicle_id', { type: 'int' }, b.vehicle_id);
  ['carrier', 'driver', 'driver_phone'].forEach(function (k) { if (b[k] !== undefined) h[k] = coerce(k, { type: 'string', max: k === 'carrier' ? 120 : k === 'driver' ? 80 : 40 }, b[k]) || null; });
  if (b.distance_km !== undefined) h.distance_km = b.distance_km === '' || b.distance_km === null ? null : coerce('distance_km', { type: 'number', min: 0 }, b.distance_km);
  if (b.freight_cost !== undefined) h.freight_cost = b.freight_cost === '' || b.freight_cost === null ? null : coerce('freight_cost', { type: 'number', min: 0 }, b.freight_cost);
  if (b.notes !== undefined) h.notes = coerce('notes', { type: 'string', max: 500 }, b.notes) || null;
  return h;
}
/** Lines [{ lot_id, packs }]: lots in stock, packs not already promised to other open shipments. */
async function shipLines(list, exceptShipment) {
  if (!Array.isArray(list) || !list.length) throw bad('lines: at least one lot', { field: 'lines' });
  const out = []; const seen = {};
  for (let i = 0; i < list.length; i++) {
    const lotId = coerce('lines[' + i + '].lot_id', { type: 'int', required: true }, list[i].lot_id);
    const packs = coerce('lines[' + i + '].packs', { type: 'int', required: true, min: 1 }, list[i].packs);
    if (seen[lotId]) throw bad('lines: lot listed twice');
    seen[lotId] = true;
    const lot = await db.one('SELECT * FROM pack_lots WHERE id=?', [lotId]);
    if (!lot) throw bad('lines[' + i + '].lot_id: no such lot', { field: 'lines' });
    if (['packed', 'stored'].indexOf(lot.status) < 0) throw conflict('Lot ' + lot.lot_no + ' is ' + lot.status);
    const promised = await db.one("SELECT IFNULL(SUM(sl.packs),0) AS n FROM shipment_lines sl JOIN shipments s ON s.id=sl.shipment_id WHERE sl.lot_id=? AND s.status='planned' AND s.id<>?", [lotId, exceptShipment || 0]);
    const free = lot.packs_left - Number(promised.n);
    if (packs > free) throw conflict('Lot ' + lot.lot_no + ': ' + free + ' packs free (' + lot.packs_left + ' left, ' + Number(promised.n) + ' on other planned shipments)');
    out.push({ lot: lot, packs: packs, kg: packs === lot.packs_left ? Number(lot.kg_left) : r2(packs * Number(lot.net_kg) / lot.packs) });
  }
  return out;
}
async function writeShipLines(c, id, lines) {
  await c.query('DELETE FROM shipment_lines WHERE shipment_id=?', [id]);
  for (const l of lines) await c.query('INSERT INTO shipment_lines (shipment_id, lot_id, packs, kg) VALUES (?,?,?,?)', [id, l.lot.id, l.packs, l.kg]);
}
const trackEvent = function (q, id, status, location, temp, note, userId, at) {
  return q('INSERT INTO shipment_events (shipment_id, occurred_at, status, location, temperature, note, created_by) VALUES (?,?,?,?,?,?,?)', [id, at || db.now(), status, location || null, temp === undefined ? null : temp, note || null, userId || null]);
};

r.post('/shipments', requirePerm('sales:write'), async function (req) {
  const b = req.body || {};
  const h = await shipHeader(b, false);
  const lines = await shipLines(b.lines);
  return db.transaction(async function (c) {
    const no = await nextDocNo(c.query.bind(c), 'shipments', 'ship_no', 'SHP-' + db.today().slice(0, 4) + '-');
    const k = Object.keys(h);
    const ins = await c.query('INSERT INTO shipments (ship_no, status, created_by, ' + k.join(', ') + ') VALUES (?,?,?,' + k.map(function () { return '?'; }).join(',') + ')', [no, 'planned', req.user.id].concat(k.map(function (x) { return h[x]; })));
    await writeShipLines(c, ins.insertId, lines);
    await trackEvent(c.query.bind(c), ins.insertId, 'planned', null, null, lines.length + ' lot(s), ' + r2(lines.reduce(function (s, l) { return s + l.kg; }, 0)) + ' kg', req.user.id);
    await audit(req, 'create', 'shipments', ins.insertId, { ship_no: no, lines: lines.length });
    return { id: ins.insertId, ship_no: no, status: 'planned' };
  });
});

r.put('/shipments/:id', requirePerm('sales:write'), async function (req) {
  const s = await shipmentOr404(req.params.id);
  const b = req.body || {};
  if (s.status !== 'planned') {
    // After loading only the transport details can still be completed
    const allowed = ['carrier', 'driver', 'driver_phone', 'distance_km', 'freight_cost', 'notes', 'vehicle_id'];
    Object.keys(b).forEach(function (k) { if (allowed.indexOf(k) < 0) delete b[k]; });
    if (s.status === 'delivered' || s.status === 'cancelled') { delete b.vehicle_id; }
  }
  const h = await shipHeader(b, true);
  const lines = s.status === 'planned' && b.lines !== undefined ? await shipLines(b.lines, s.id) : null;
  await db.transaction(async function (c) {
    const k = Object.keys(h);
    if (k.length) await c.query('UPDATE shipments SET ' + k.map(function (x) { return x + '=?'; }).join(', ') + ' WHERE id=?', k.map(function (x) { return h[x]; }).concat([s.id]));
    if (lines) await writeShipLines(c, s.id, lines);
  });
  await audit(req, 'update', 'shipments', s.id, Object.assign({}, h, lines ? { lines: lines.length } : {}));
  return { ok: true };
});

r.post('/shipments/:id/load', requirePerm('sales:write'), async function (req) {
  const b = req.body || {};
  const temp = b.load_temp === undefined || b.load_temp === '' || b.load_temp === null ? null : coerce('load_temp', { type: 'number', min: -40, max: 60 }, b.load_temp);
  return db.transaction(async function (c) {
    const q = c.query.bind(c);
    const s = (await q('SELECT s.*, v.refrigerated, v.code AS vehicle_code FROM shipments s LEFT JOIN vehicles v ON v.id=s.vehicle_id WHERE s.id=? FOR UPDATE', [req.params.id]))[0];
    if (!s) throw notFound('No such shipment');
    if (s.status !== 'planned') throw conflict('Shipment is ' + s.status);
    const lines = await q('SELECT sl.*, l.lot_no, l.batch_id, l.packs_left, l.kg_left, l.best_before, l.status AS lot_status, r.temp_max FROM shipment_lines sl JOIN pack_lots l ON l.id=sl.lot_id LEFT JOIN cold_rooms r ON r.id=l.cold_room_id WHERE sl.shipment_id=? FOR UPDATE', [s.id]);
    if (!lines.length) throw conflict('The shipment has no lots');
    const warnings = [];
    for (const l of lines) {
      if (['packed', 'stored'].indexOf(l.lot_status) < 0 || l.packs > l.packs_left) throw conflict('Lot ' + l.lot_no + ' has only ' + l.packs_left + ' packs left');
      const left = l.packs_left - l.packs; const kgLeft = left ? r2(Number(l.kg_left) - Number(l.kg)) : 0;
      await q('UPDATE pack_lots SET packs_left=?, kg_left=?, status=? WHERE id=?', [left, kgLeft, left ? l.lot_status : 'dispatched', l.lot_id]);
      await event(q, l.batch_id, 'dispatch', 'Loaded ' + l.packs + ' packs (' + Number(l.kg) + ' kg) of ' + l.lot_no + ' on ' + s.ship_no + ' to ' + s.destination);
      if (l.temp_max !== null && Number(l.temp_max) <= 15 && s.vehicle_id && !Number(s.refrigerated)) warnings.push(l.lot_no + ' is chilled stock on ' + (s.vehicle_code || 'a vehicle') + ', which is not refrigerated');
      if (l.best_before && d10(l.best_before) < db.today()) warnings.push(l.lot_no + ' is past its best-before date (' + d10(l.best_before) + ')');
      if (temp !== null && l.temp_max !== null && temp > Number(l.temp_max) + 2) warnings.push(l.lot_no + ' loaded at ' + temp + ' °C (stored at most ' + Number(l.temp_max) + ' °C)');
    }
    await q("UPDATE shipments SET status='loaded', load_temp=? WHERE id=?", [temp, s.id]);
    await trackEvent(q, s.id, 'loaded', coerce('location', { type: 'string', max: 150 }, b.location) || 'Packhouse dock', temp, warnings.length ? warnings.join('; ').slice(0, 255) : null, req.user.id);
    await audit(req, 'load', 'shipments', s.id, { ship_no: s.ship_no, warnings: warnings });
    return { ok: true, status: 'loaded', warnings: warnings };
  });
});

r.post('/shipments/:id/depart', requirePerm('sales:write'), async function (req) {
  const s = await shipmentOr404(req.params.id);
  if (s.status !== 'loaded') throw conflict('Only a loaded shipment can depart (it is ' + s.status + ')');
  const at = db.now();
  await db.query("UPDATE shipments SET status='in_transit', departed_at=? WHERE id=?", [at, s.id]);
  await trackEvent(db.query, s.id, 'in_transit', coerce('location', { type: 'string', max: 150 }, (req.body || {}).location) || 'Departed farm', null, null, req.user.id, at);
  await audit(req, 'depart', 'shipments', s.id, { ship_no: s.ship_no });
  return { ok: true, status: 'in_transit' };
});

/** Distribution tracking: a position, temperature or remark while on the road. */
r.post('/shipments/:id/events', requirePerm('sales:write'), async function (req) {
  const s = await shipmentOr404(req.params.id);
  if (['loaded', 'in_transit'].indexOf(s.status) < 0) throw conflict('Tracking is for shipments on the road (this one is ' + s.status + ')');
  const b = req.body || {};
  const location = coerce('location', { type: 'string', max: 150 }, b.location) || null;
  const temp = b.temperature === undefined || b.temperature === '' || b.temperature === null ? null : coerce('temperature', { type: 'number', min: -40, max: 60 }, b.temperature);
  const note = coerce('note', { type: 'string', max: 255 }, b.note) || null;
  if (!location && temp === null && !note) throw bad('Give a location, a temperature or a note');
  const at = b.occurred_at ? coerce('occurred_at', { type: 'datetime' }, b.occurred_at) : db.now();
  const ins = await trackEvent(db.query, s.id, s.status, location, temp, note, req.user.id, at);
  return { id: ins.insertId };
});

r.post('/shipments/:id/deliver', requirePerm('sales:write'), async function (req) {
  const b = req.body || {};
  const receivedBy = coerce('received_by', { type: 'string', required: true, max: 80 }, b.received_by);
  const temp = b.arrival_temp === undefined || b.arrival_temp === '' || b.arrival_temp === null ? null : coerce('arrival_temp', { type: 'number', min: -40, max: 60 }, b.arrival_temp);
  const at = b.delivered_at ? coerce('delivered_at', { type: 'datetime' }, b.delivered_at) : db.now();
  const note = coerce('note', { type: 'string', max: 255 }, b.note) || null;
  return db.transaction(async function (c) {
    const q = c.query.bind(c);
    const s = (await q('SELECT * FROM shipments WHERE id=? FOR UPDATE', [req.params.id]))[0];
    if (!s) throw notFound('No such shipment');
    if (['loaded', 'in_transit'].indexOf(s.status) < 0) throw conflict('Only a loaded or departed shipment can be delivered (it is ' + s.status + ')');
    await q("UPDATE shipments SET status='delivered', delivered_at=?, arrival_temp=?, received_by=?, departed_at=IFNULL(departed_at, ?) WHERE id=?", [at, temp, receivedBy, at, s.id]);
    await trackEvent(q, s.id, 'delivered', s.destination.slice(0, 150), temp, ('Received by ' + receivedBy + (note ? ' — ' + note : '')).slice(0, 255), req.user.id, at);
    const lots = await q('SELECT DISTINCT l.batch_id, l.lot_no FROM shipment_lines sl JOIN pack_lots l ON l.id=sl.lot_id WHERE sl.shipment_id=?', [s.id]);
    for (const l of lots) await event(q, l.batch_id, 'delivery', 'Lot ' + l.lot_no + ' delivered by ' + s.ship_no + ' to ' + s.destination + ', received by ' + receivedBy, at);
    let order = null;
    if (s.sales_order_id) {
      const so = (await q('SELECT status FROM sales_orders WHERE id=?', [s.sales_order_id]))[0];
      if (so && so.status === 'confirmed') order = await require('./erp').deliverOrder(c, req, s.sales_order_id);
    }
    await audit(req, 'deliver', 'shipments', s.id, { ship_no: s.ship_no, received_by: receivedBy });
    return { ok: true, status: 'delivered', sales_order: order };
  });
});

r.post('/shipments/:id/cancel', requirePerm('sales:write'), async function (req) {
  const reason = coerce('reason', { type: 'string', required: true, max: 200 }, (req.body || {}).reason);
  return db.transaction(async function (c) {
    const q = c.query.bind(c);
    const s = (await q('SELECT * FROM shipments WHERE id=? FOR UPDATE', [req.params.id]))[0];
    if (!s) throw notFound('No such shipment');
    if (['planned', 'loaded', 'in_transit'].indexOf(s.status) < 0) throw conflict('Shipment is ' + s.status);
    if (s.status !== 'planned') {
      // Packs come back to their lots (returned to store)
      const lines = await q('SELECT sl.*, l.lot_no, l.batch_id, l.cold_room_id FROM shipment_lines sl JOIN pack_lots l ON l.id=sl.lot_id WHERE sl.shipment_id=?', [s.id]);
      for (const l of lines) {
        await q("UPDATE pack_lots SET packs_left=packs_left+?, kg_left=kg_left+?, status=IF(cold_room_id IS NULL, 'packed', 'stored') WHERE id=?", [l.packs, l.kg, l.lot_id]);
        await event(q, l.batch_id, 'dispatch', l.packs + ' packs of ' + l.lot_no + ' returned to store: ' + s.ship_no + ' cancelled');
      }
    }
    await q("UPDATE shipments SET status='cancelled' WHERE id=?", [s.id]);
    await trackEvent(q, s.id, 'cancelled', null, null, reason, req.user.id);
    await audit(req, 'cancel', 'shipments', s.id, { ship_no: s.ship_no, reason: reason });
    return { ok: true, status: 'cancelled' };
  });
});

// ------------------------------------------------------------------ food safety records (SRS 3.17)
const FS_SELECT = 'SELECT f.*, u.display_name AS performed_by_name, v.display_name AS verified_by_name, g.code AS greenhouse_code, r.code AS room_code, b.batch_no, l.lot_no ' +
  'FROM food_safety_records f LEFT JOIN users u ON u.id=f.performed_by LEFT JOIN users v ON v.id=f.verified_by LEFT JOIN greenhouses g ON g.id=f.greenhouse_id ' +
  'LEFT JOIN cold_rooms r ON r.id=f.cold_room_id LEFT JOIN batches b ON b.id=f.batch_id LEFT JOIN pack_lots l ON l.id=f.lot_id';

r.get('/food-safety', requirePerm('quality:read'), async function (req) {
  const where = []; const p = [];
  if (req.query.type && req.query.type !== 'all') { where.push('f.record_type=?'); p.push(String(req.query.type)); }
  if (req.query.result && req.query.result !== 'all') { where.push('f.result=?'); p.push(String(req.query.result)); }
  if (req.query.unverified === '1') where.push('f.verified_by IS NULL');
  if (req.query.batch_id) { where.push('f.batch_id=?'); p.push(Number(req.query.batch_id)); }
  if (req.query.from) { where.push('f.record_date>=?'); p.push(coerce('from', { type: 'date' }, req.query.from)); }
  if (req.query.to) { where.push('f.record_date<=?'); p.push(coerce('to', { type: 'date' }, req.query.to)); }
  const w = where.length ? ' WHERE ' + where.join(' AND ') : '';
  const pageSize = Math.min(Math.max(parseInt(req.query.pageSize, 10) || 25, 1), 200), page = Math.max(parseInt(req.query.page, 10) || 1, 1);
  const total = (await db.one('SELECT COUNT(*) AS n FROM food_safety_records f' + w, p)).n;
  const rows = await db.query(FS_SELECT + w + ' ORDER BY f.record_date DESC, f.id DESC LIMIT ' + pageSize + ' OFFSET ' + ((page - 1) * pageSize), p);
  return { rows: rows, total: Number(total), page: page, pageSize: pageSize };
});

r.get('/food-safety/summary', requirePerm('quality:read'), async function (req) {
  const days = Math.min(Math.max(parseInt(req.query.days, 10) || 90, 7), 730);
  const from = addDays(db.today(), -days);
  const by = await db.query("SELECT record_type, COUNT(*) AS n, SUM(result='pass') AS pass, SUM(result='fail') AS fail, MAX(record_date) AS last_date FROM food_safety_records WHERE record_date >= ? GROUP BY record_type ORDER BY record_type", [from]);
  const t = await db.one("SELECT COUNT(*) AS n, SUM(result='fail') AS fail, SUM(verified_by IS NULL) AS unverified, SUM(result='fail' AND verified_by IS NULL) AS open_fail FROM food_safety_records WHERE record_date >= ?", [from]);
  const cold = await db.one('SELECT COUNT(*) AS n, SUM(out_of_range) AS bad FROM cold_room_logs WHERE logged_at >= ?', [from + ' 00:00:00']);
  return { days: days, from: from, total: Number(t.n), fails: Number(t.fail || 0), unverified: Number(t.unverified || 0), open_fails: Number(t.open_fail || 0),
    pass_rate: Number(t.n) ? Math.round(1000 * (Number(t.n) - Number(t.fail || 0)) / Number(t.n)) / 10 : null,
    by_type: by.map(function (x) { return { record_type: x.record_type, checks: Number(x.n), pass: Number(x.pass), fail: Number(x.fail), last_date: d10(x.last_date) }; }),
    cold_chain: { readings: Number(cold.n), out_of_range: Number(cold.bad || 0), compliance_pct: Number(cold.n) ? Math.round(1000 * (Number(cold.n) - Number(cold.bad || 0)) / Number(cold.n)) / 10 : null } };
});

async function fsFields(b, partial) {
  const o = {};
  const opt = function (k, spec) { if (b[k] !== undefined) o[k] = b[k] === '' || b[k] === null ? null : coerce(k, spec, b[k]); };
  if (!partial || b.record_type !== undefined) o.record_type = coerce('record_type', { type: 'enum', required: true, values: sup.FS_TYPES }, b.record_type);
  if (!partial || b.record_date !== undefined) o.record_date = coerce('record_date', { type: 'date' }, b.record_date) || db.today();
  if (!partial || b.result !== undefined) o.result = coerce('result', { type: 'enum', values: ['pass', 'fail', 'na'] }, b.result) || 'pass';
  opt('area', { type: 'string', max: 80 }); opt('greenhouse_id', { type: 'int' }); opt('cold_room_id', { type: 'int' }); opt('batch_id', { type: 'int' }); opt('lot_id', { type: 'int' });
  opt('parameter', { type: 'string', max: 80 }); opt('value', { type: 'number' }); opt('unit', { type: 'string', max: 20 }); opt('limit_text', { type: 'string', max: 80 });
  opt('corrective_action', { type: 'string', max: 500 }); opt('notes', { type: 'string', max: 500 });
  return o;
}
r.post('/food-safety', requirePerm('quality:write'), async function (req) {
  const o = await fsFields(req.body || {}, false);
  if (o.result === 'fail' && !o.corrective_action) throw bad('corrective_action: a failed check needs the action taken', { field: 'corrective_action' });
  const no = await nextDocNo(db.query, 'food_safety_records', 'rec_no', 'FS-' + o.record_date.slice(0, 4) + '-');
  const k = Object.keys(o);
  const ins = await db.query('INSERT INTO food_safety_records (rec_no, performed_by, ' + k.join(', ') + ') VALUES (?,?,' + k.map(function () { return '?'; }).join(',') + ')', [no, req.user.id].concat(k.map(function (x) { return o[x]; })));
  if (o.batch_id && o.result === 'fail') await event(db.query, o.batch_id, 'quality', 'Food safety check ' + no + ' failed: ' + (o.parameter || o.record_type) + ' — ' + o.corrective_action);
  await audit(req, 'create', 'food_safety_records', ins.insertId, { rec_no: no, result: o.result });
  return { id: ins.insertId, rec_no: no };
});
r.put('/food-safety/:id', requirePerm('quality:write'), async function (req) {
  const f = await db.one('SELECT * FROM food_safety_records WHERE id=?', [req.params.id]);
  if (!f) throw notFound('No such record');
  if (f.verified_by) throw conflict('A verified record is locked');
  const o = await fsFields(req.body || {}, true);
  const result = o.result || f.result; const ca = o.corrective_action !== undefined ? o.corrective_action : f.corrective_action;
  if (result === 'fail' && !ca) throw bad('corrective_action: a failed check needs the action taken', { field: 'corrective_action' });
  const k = Object.keys(o);
  if (k.length) await db.query('UPDATE food_safety_records SET ' + k.map(function (x) { return x + '=?'; }).join(', ') + ' WHERE id=?', k.map(function (x) { return o[x]; }).concat([f.id]));
  await audit(req, 'update', 'food_safety_records', f.id, o);
  return { ok: true };
});
r.post('/food-safety/:id/verify', requirePerm('quality:write'), async function (req) {
  const f = await db.one('SELECT * FROM food_safety_records WHERE id=?', [req.params.id]);
  if (!f) throw notFound('No such record');
  if (f.verified_by) throw conflict('Already verified');
  if (f.performed_by === req.user.id) throw conflict('The record must be verified by someone other than the person who made it');
  await db.query('UPDATE food_safety_records SET verified_by=?, verified_at=? WHERE id=?', [req.user.id, db.now(), f.id]);
  await audit(req, 'verify', 'food_safety_records', f.id, { rec_no: f.rec_no });
  return { ok: true };
});
r.del('/food-safety/:id', requirePerm('quality:delete'), async function (req) {
  const f = await db.one('SELECT * FROM food_safety_records WHERE id=?', [req.params.id]);
  if (!f) throw notFound('No such record');
  if (f.verified_by) throw conflict('A verified record cannot be deleted');
  await db.query('DELETE FROM food_safety_records WHERE id=?', [f.id]);
  await audit(req, 'delete', 'food_safety_records', f.id, { rec_no: f.rec_no });
  return { ok: true };
});

module.exports = { router: r };
