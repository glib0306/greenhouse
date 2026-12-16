'use strict';
/**
 * Post-harvest supply chain and food safety (SRS 3.16, 3.17):
 *   packaging_types      pack formats (net kg per pack, shelf life, the packaging material each pack consumes)
 *   pack_lots            packed product: a batch's harvest in one grade and pack format, with what is left of it,
 *                        where it is stored and its best-before date (LOT-YYMMDD-NNN)
 *   cold_rooms           cold stores with temperature and humidity limits and a capacity
 *   cold_room_logs       temperature checks (manual or from a sensor); out of range raises an alarm
 *   vehicles             own or carrier vehicles, refrigerated or not
 *   shipments            dispatch and transport records (SHP-YYYY-NNNN): lots loaded, vehicle, driver, temperatures,
 *                        departure, delivery and receiver; delivering a shipment delivers its sales order
 *   shipment_events      distribution tracking: status, place and temperature along the way
 *   food_safety_records  hygiene, sanitation, water, residue, pest-control and other checks (FS-YYYY-NNNN), with a
 *                        corrective action for every failure and verification by a second person
 */
const T = ' ENGINE=InnoDB DEFAULT CHARSET=utf8mb4';

const TABLES = [
  { name: 'packaging_types', ddl: "CREATE TABLE IF NOT EXISTS packaging_types (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, code VARCHAR(40) NOT NULL UNIQUE, name VARCHAR(120) NOT NULL, name_zh VARCHAR(120) NULL, net_kg DECIMAL(9,3) NOT NULL, shelf_life_days INT NULL, material_id INT UNSIGNED NULL, status VARCHAR(10) NOT NULL DEFAULT 'active', notes VARCHAR(255) NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP)" + T },
  { name: 'cold_rooms', ddl: "CREATE TABLE IF NOT EXISTS cold_rooms (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, code VARCHAR(40) NOT NULL UNIQUE, name VARCHAR(120) NOT NULL, name_zh VARCHAR(120) NULL, location VARCHAR(120) NULL, temp_min DECIMAL(5,1) NOT NULL, temp_max DECIMAL(5,1) NOT NULL, hum_min DECIMAL(5,1) NULL, hum_max DECIMAL(5,1) NULL, capacity_kg DECIMAL(12,1) NULL, status VARCHAR(10) NOT NULL DEFAULT 'active', notes VARCHAR(255) NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP)" + T },
  { name: 'cold_room_logs', ddl: "CREATE TABLE IF NOT EXISTS cold_room_logs (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, room_id INT UNSIGNED NOT NULL, logged_at DATETIME NOT NULL, temperature DECIMAL(5,1) NOT NULL, humidity DECIMAL(5,1) NULL, source VARCHAR(10) NOT NULL DEFAULT 'manual', out_of_range TINYINT(1) NOT NULL DEFAULT 0, note VARCHAR(255) NULL, created_by INT UNSIGNED NULL, KEY idx_crl (room_id, logged_at), CONSTRAINT fk_crl_room FOREIGN KEY (room_id) REFERENCES cold_rooms(id) ON DELETE CASCADE)" + T },
  { name: 'pack_lots', ddl: "CREATE TABLE IF NOT EXISTS pack_lots (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, lot_no VARCHAR(40) NOT NULL UNIQUE, batch_id INT UNSIGNED NOT NULL, packed_on DATE NOT NULL, grade VARCHAR(20) NULL, packaging_type_id INT UNSIGNED NOT NULL, packs INT NOT NULL, net_kg DECIMAL(12,2) NOT NULL, packs_left INT NOT NULL, kg_left DECIMAL(12,2) NOT NULL, cold_room_id INT UNSIGNED NULL, best_before DATE NULL, status VARCHAR(12) NOT NULL DEFAULT 'packed', packed_by INT UNSIGNED NULL, notes VARCHAR(255) NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, KEY idx_pl_batch (batch_id), KEY idx_pl_status (status), CONSTRAINT fk_pl_batch FOREIGN KEY (batch_id) REFERENCES batches(id), CONSTRAINT fk_pl_type FOREIGN KEY (packaging_type_id) REFERENCES packaging_types(id), CONSTRAINT fk_pl_room FOREIGN KEY (cold_room_id) REFERENCES cold_rooms(id))" + T },
  { name: 'vehicles', ddl: "CREATE TABLE IF NOT EXISTS vehicles (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, code VARCHAR(40) NOT NULL UNIQUE, plate VARCHAR(20) NOT NULL, vehicle_type VARCHAR(20) NOT NULL DEFAULT 'van', refrigerated TINYINT(1) NOT NULL DEFAULT 0, capacity_kg DECIMAL(10,1) NULL, carrier VARCHAR(120) NULL, status VARCHAR(10) NOT NULL DEFAULT 'active', notes VARCHAR(255) NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP)" + T },
  { name: 'shipments', ddl: "CREATE TABLE IF NOT EXISTS shipments (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, ship_no VARCHAR(40) NOT NULL UNIQUE, sales_order_id INT UNSIGNED NULL, customer_id INT UNSIGNED NULL, destination VARCHAR(200) NOT NULL, ship_date DATE NOT NULL, vehicle_id INT UNSIGNED NULL, carrier VARCHAR(120) NULL, driver VARCHAR(80) NULL, driver_phone VARCHAR(40) NULL, status VARCHAR(12) NOT NULL DEFAULT 'planned', load_temp DECIMAL(5,1) NULL, arrival_temp DECIMAL(5,1) NULL, departed_at DATETIME NULL, delivered_at DATETIME NULL, received_by VARCHAR(80) NULL, distance_km DECIMAL(8,1) NULL, freight_cost DECIMAL(12,2) NULL, notes VARCHAR(500) NULL, created_by INT UNSIGNED NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, KEY idx_sh_status (status), KEY idx_sh_so (sales_order_id))" + T },
  { name: 'shipment_lines', ddl: 'CREATE TABLE IF NOT EXISTS shipment_lines (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, shipment_id INT UNSIGNED NOT NULL, lot_id INT UNSIGNED NOT NULL, packs INT NOT NULL, kg DECIMAL(12,2) NOT NULL, KEY idx_shl (shipment_id), KEY idx_shl_lot (lot_id), CONSTRAINT fk_shl_sh FOREIGN KEY (shipment_id) REFERENCES shipments(id) ON DELETE CASCADE, CONSTRAINT fk_shl_lot FOREIGN KEY (lot_id) REFERENCES pack_lots(id))' + T },
  { name: 'shipment_events', ddl: 'CREATE TABLE IF NOT EXISTS shipment_events (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, shipment_id INT UNSIGNED NOT NULL, occurred_at DATETIME NOT NULL, status VARCHAR(12) NOT NULL, location VARCHAR(150) NULL, temperature DECIMAL(5,1) NULL, note VARCHAR(255) NULL, created_by INT UNSIGNED NULL, KEY idx_she (shipment_id, occurred_at), CONSTRAINT fk_she_sh FOREIGN KEY (shipment_id) REFERENCES shipments(id) ON DELETE CASCADE)' + T },
  { name: 'food_safety_records', ddl: "CREATE TABLE IF NOT EXISTS food_safety_records (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, rec_no VARCHAR(40) NOT NULL UNIQUE, record_type VARCHAR(20) NOT NULL, record_date DATE NOT NULL, area VARCHAR(80) NULL, greenhouse_id INT UNSIGNED NULL, cold_room_id INT UNSIGNED NULL, batch_id INT UNSIGNED NULL, lot_id INT UNSIGNED NULL, parameter VARCHAR(80) NULL, value DECIMAL(12,3) NULL, unit VARCHAR(20) NULL, limit_text VARCHAR(80) NULL, result VARCHAR(4) NOT NULL DEFAULT 'pass', corrective_action VARCHAR(500) NULL, performed_by INT UNSIGNED NULL, verified_by INT UNSIGNED NULL, verified_at DATETIME NULL, notes VARCHAR(500) NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, KEY idx_fs_date (record_date), KEY idx_fs_batch (batch_id))" + T }
];

const FS_TYPES = ['hygiene', 'sanitation', 'water_test', 'residue_test', 'pest_control', 'temperature', 'hand_washing', 'foreign_body', 'allergen', 'audit', 'other'];
const VEHICLE_TYPES = ['van', 'truck', 'reefer_truck', 'pickup', 'tricycle', 'other'];

/** Demo data for a seeded database: rooms, formats, vehicles, lots from harvested batches, shipments, checks. */
async function seedDemo(query, opts) {
  const o = opts || {};
  const one = async function (sql, p) { return (await query(sql, p))[0]; };
  if (Number((await one('SELECT COUNT(*) AS n FROM cold_rooms')).n)) return 'already seeded';
  const ins = async function (t, row) { const k = Object.keys(row); return (await query('INSERT INTO ' + t + ' (' + k.join(',') + ') VALUES (' + k.map(function () { return '?'; }).join(',') + ')', k.map(function (x) { return row[x]; }))).insertId; };
  const pad = function (n, w) { return String(n).padStart(w, '0'); };
  const day = function (n) { const d = new Date(); d.setDate(d.getDate() + n); return d.getFullYear() + '-' + pad(d.getMonth() + 1, 2) + '-' + pad(d.getDate(), 2); };
  const at = function (n, h) { return day(n) + ' ' + pad(h, 2) + ':00:00'; };
  const R1 = await ins('cold_rooms', { code: 'CR-01', name: 'Cold room 1 (vegetables)', name_zh: '冷库1（蔬菜）', location: 'Packhouse east', temp_min: 2, temp_max: 6, hum_min: 85, hum_max: 95, capacity_kg: 12000 });
  const R2 = await ins('cold_rooms', { code: 'CR-02', name: 'Cool store (tomatoes)', name_zh: '恒温库（番茄）', location: 'Packhouse west', temp_min: 10, temp_max: 13, hum_min: 85, hum_max: 90, capacity_kg: 8000 });
  for (let i = 14; i >= 0; i--) {
    for (const h of [8, 14, 20]) {
      const t1 = (i === 3 && h === 14) ? 8.4 : 3.6 + ((i * 7 + h) % 9) / 6; const t2 = 11 + ((i * 5 + h) % 7) / 4;
      await ins('cold_room_logs', { room_id: R1, logged_at: at(-i, h), temperature: Math.round(t1 * 10) / 10, humidity: 90, out_of_range: t1 > 6 ? 1 : 0, note: t1 > 6 ? 'Door left open during loading' : null });
      await ins('cold_room_logs', { room_id: R2, logged_at: at(-i, h), temperature: Math.round(t2 * 10) / 10, humidity: 88, out_of_range: 0 });
    }
  }
  const P1 = await ins('packaging_types', { code: 'PK-CTN10', name: 'Carton 10 kg', name_zh: '纸箱 10 kg', net_kg: 10, shelf_life_days: 14, material_id: null });
  const P2 = await ins('packaging_types', { code: 'PK-CRT5', name: 'Returnable crate 5 kg', name_zh: '周转筐 5 kg', net_kg: 5, shelf_life_days: 10, material_id: null });
  const P3 = await ins('packaging_types', { code: 'PK-PUN05', name: 'Punnet 0.5 kg', name_zh: '小盒 0.5 kg', net_kg: 0.5, shelf_life_days: 7, material_id: null });
  const V1 = await ins('vehicles', { code: 'VH-01', plate: 'LN-A·62815', vehicle_type: 'reefer_truck', refrigerated: 1, capacity_kg: 5000, carrier: null });
  const V2 = await ins('vehicles', { code: 'VH-02', plate: 'LN-A·37720', vehicle_type: 'van', refrigerated: 0, capacity_kg: 1200, carrier: null });
  await ins('vehicles', { code: 'VH-03', plate: 'LN-B·90412', vehicle_type: 'truck', refrigerated: 0, capacity_kg: 8000, carrier: 'Liaoyang Cold Chain Logistics' });
  // Lots from harvested batches (kg), up to 80 % of each batch's recorded harvest
  const hb = await query("SELECT b.id, b.batch_no, b.quality_grade, b.crop_id, SUM(h.quantity_kg) AS kg, MAX(h.harvested_on) AS last_on FROM batches b JOIN harvest_records h ON h.batch_id=b.id GROUP BY b.id HAVING kg > 50 ORDER BY last_on DESC LIMIT 6");
  const lots = []; let n = 1;
  for (const b of hb) {
    const kg = Math.floor(Number(b.kg) * 0.8 / 10) * 10; if (kg < 20) continue;
    const pt = Number(b.crop_id) % 2 ? P1 : P2; const per = pt === P1 ? 10 : 5; const packs = Math.floor(kg / per);
    const packed = String(b.last_on).slice(0, 10);
    const lotNo = 'LOT-' + packed.slice(2, 4) + packed.slice(5, 7) + packed.slice(8, 10) + '-' + pad(n++, 3);
    const bb = new Date(packed + 'T00:00:00'); bb.setDate(bb.getDate() + (pt === P1 ? 14 : 10));
    const id = await ins('pack_lots', { lot_no: lotNo, batch_id: b.id, packed_on: packed, grade: b.quality_grade || 'A', packaging_type_id: pt, packs: packs, net_kg: packs * per, packs_left: packs, kg_left: packs * per, cold_room_id: pt === P1 ? R1 : R2, best_before: bb.getFullYear() + '-' + pad(bb.getMonth() + 1, 2) + '-' + pad(bb.getDate(), 2), status: 'stored', packed_by: o.userId || null });
    await ins('batch_events', { batch_id: b.id, stage: 'packing', description: 'Packed ' + packs + ' x ' + per + ' kg into lot ' + lotNo + ', stored in ' + (pt === P1 ? 'CR-01' : 'CR-02'), occurred_at: packed + ' 16:00:00' });
    lots.push({ id: id, lot_no: lotNo, batch_id: b.id, packs: packs, per: per, packed: packed });
  }
  // Two shipments: one delivered (half of the first lot), one in transit
  const cust = await one("SELECT id, name, address FROM customers WHERE status='active' ORDER BY id LIMIT 1");
  let shipNo = 1;
  for (const [k, lot] of lots.slice(0, 2).entries()) {
    const delivered = k === 0; const packs = Math.max(1, Math.floor(lot.packs / 2));
    const sid = await ins('shipments', { ship_no: 'SHP-' + day(0).slice(0, 4) + '-' + pad(shipNo++, 4), customer_id: cust ? cust.id : null, destination: cust ? (cust.name + (cust.address ? ', ' + cust.address : '')).slice(0, 200) : 'Wholesale market', ship_date: day(delivered ? -2 : 0), vehicle_id: delivered ? V1 : V2, driver: delivered ? 'Wang Lei' : 'Zhao Gang', driver_phone: null, status: delivered ? 'delivered' : 'in_transit', load_temp: delivered ? 4.1 : 5.0, arrival_temp: delivered ? 5.2 : null, departed_at: at(delivered ? -2 : 0, 7), delivered_at: delivered ? at(-2, 11) : null, received_by: delivered ? 'Li Na (goods-in)' : null, distance_km: delivered ? 86 : 42, freight_cost: delivered ? 420 : 180, created_by: o.userId || null });
    await ins('shipment_lines', { shipment_id: sid, lot_id: lot.id, packs: packs, kg: packs * lot.per });
    await query('UPDATE pack_lots SET packs_left=packs_left-?, kg_left=kg_left-? WHERE id=?', [packs, packs * lot.per, lot.id]);
    await ins('shipment_events', { shipment_id: sid, occurred_at: at(delivered ? -2 : 0, 6), status: 'loaded', location: 'Packhouse dock', temperature: delivered ? 4.1 : 5.0, note: packs + ' packs loaded' });
    await ins('shipment_events', { shipment_id: sid, occurred_at: at(delivered ? -2 : 0, 7), status: 'in_transit', location: 'Departed farm', temperature: null, note: null });
    if (delivered) {
      await ins('shipment_events', { shipment_id: sid, occurred_at: at(-2, 9), status: 'in_transit', location: 'G1 expressway, toll gate', temperature: 4.8, note: null });
      await ins('shipment_events', { shipment_id: sid, occurred_at: at(-2, 11), status: 'delivered', location: 'Customer warehouse', temperature: 5.2, note: 'Received by Li Na (goods-in)' });
    }
    await ins('batch_events', { batch_id: lot.batch_id, stage: 'dispatch', description: 'Shipped ' + packs + ' packs of ' + lot.lot_no + ' to ' + (cust ? cust.name : 'customer'), occurred_at: at(delivered ? -2 : 0, 7) });
  }
  // Food safety checks over the last month
  const types = [['hygiene', 'Packhouse surfaces ATP swab', 'RLU', '< 150', 85], ['water_test', 'Irrigation water E. coli', 'CFU/100 mL', '< 100', 12], ['sanitation', 'Crates washed and sanitised', null, 'visual', null],
    ['residue_test', 'Pesticide residue screen (rapid)', '% inhibition', '< 50', 18], ['pest_control', 'Rodent bait stations checked', 'stations', '0 activity', 0], ['hand_washing', 'Hand-wash station stocked', null, 'stocked', null]];
  let fs = 1;
  for (let i = 28; i >= 0; i -= 4) {
    for (const [j, t] of types.entries()) {
      if ((i + j) % 3 && j > 2) continue;
      const fail = i === 12 && j === 0;
      const val = t[4] === null ? null : fail ? 210 : t[4] + ((i * 3 + j) % 20);
      await ins('food_safety_records', { rec_no: 'FS-' + day(-i).slice(0, 4) + '-' + pad(fs++, 4), record_type: t[0], record_date: day(-i), area: t[0] === 'water_test' ? 'Irrigation tank' : 'Packhouse', parameter: t[1], value: val, unit: t[2], limit_text: t[3], result: fail ? 'fail' : 'pass',
        corrective_action: fail ? 'Packing table re-cleaned and re-swabbed (62 RLU); cleaning schedule moved to every shift' : null, performed_by: o.userId || null, verified_by: i > 4 ? (o.verifierId || null) : null, verified_at: i > 4 && o.verifierId ? day(-i + 1) + ' 09:00:00' : null });
    }
  }
  return { cold_rooms: 2, lots: lots.length, shipments: Math.min(2, lots.length), food_safety: fs - 1 };
}

module.exports = { TABLES: TABLES, FS_TYPES: FS_TYPES, VEHICLE_TYPES: VEHICLE_TYPES, seedDemo: seedDemo };
