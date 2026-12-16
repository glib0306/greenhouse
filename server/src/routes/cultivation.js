'use strict';
/**
 * Greenhouse layout and cultivation records (SRS 3.1, 3.2): the floor plan of zones and beds with what grows in them,
 * bed generation, planting / transplanting of batches into beds, crop activities, the greenhouse's operational
 * history, crop rotation and succession by bed, crop performance and the reference crop library.
 * Beds and the greenhouse logbook are plain resources (routes/resources.js: growing_beds, greenhouse_log).
 */
const { Router, bad, notFound, conflict } = require('../lib/http');
const { requirePerm, audit } = require('../lib/auth');
const { coerce } = require('../lib/resource');
const schema = require('../cropSchema');
const rotation = require('../lib/rotation');
const { LIBRARY } = require('../lib/cropLibrary');
const db = require('../db');
const r = new Router();

const ds = rotation.ds;
const r1 = function (x) { return x === null || x === undefined ? null : Math.round(Number(x) * 10) / 10; };
const r2 = function (x) { return x === null || x === undefined ? null : Math.round(Number(x) * 100) / 100; };
const daysBetween = function (a, b) { return Math.round((new Date(ds(b) + 'T00:00:00Z') - new Date(ds(a) + 'T00:00:00Z')) / 864e5); };
const ph = function (n) { return new Array(n).fill('?').join(','); };

async function greenhouse(id) {
  const g = await db.one('SELECT * FROM greenhouses WHERE id=?', [id]);
  if (!g) throw notFound('Greenhouse not found');
  return g;
}

// ------------------------------------------------------------------ layout
const CURRENT = 'SELECT pr.id AS planting_id, pr.bed_id, pr.planted_on, pr.plants, pr.method, b.id AS batch_id, b.batch_no, b.status AS batch_status, c.id AS crop_id, c.name_en AS crop_name, c.name_zh AS crop_name_zh, c.family, v.name AS variety_name FROM planting_records pr JOIN batches b ON b.id=pr.batch_id JOIN crops c ON c.id=b.crop_id LEFT JOIN varieties v ON v.id=b.variety_id WHERE pr.removed_on IS NULL';

/** Floor plan: greenhouse size, zones with their position, beds with the batch growing in each, and occupancy. */
r.get('/greenhouses/:id/layout', requirePerm('greenhouse:read'), async function (req) {
  const g = await greenhouse(req.params.id);
  const [zones, beds, cur] = await Promise.all([
    db.query('SELECT id, code, name, zone_type, area_m2, x_m, y_m, length_m, width_m FROM zones WHERE greenhouse_id=? ORDER BY code', [g.id]),
    db.query('SELECT gb.*, z.code AS zone_code FROM growing_beds gb LEFT JOIN zones z ON z.id=gb.zone_id WHERE gb.greenhouse_id=? ORDER BY gb.code', [g.id]),
    db.query(CURRENT + ' AND pr.bed_id IN (SELECT id FROM growing_beds WHERE greenhouse_id=?) ORDER BY pr.planted_on', [g.id])
  ]);
  const today = db.today(); const by = {};
  cur.forEach(function (p) { p.days = daysBetween(p.planted_on, today); (by[p.bed_id] = by[p.bed_id] || []).push(p); });
  let occupied = 0, outOf = 0, area = 0, occArea = 0, plants = 0;
  beds.forEach(function (b) {
    b.plantings = by[b.id] || []; const a = Number(b.length_m || 0) * Number(b.width_m || 0); b.area_m2 = r2(a); area += a;
    if (b.status !== 'active') outOf++; else if (b.plantings.length) { occupied++; occArea += a; }
    b.plantings.forEach(function (p) { plants += Number(p.plants || 0); });
  });
  const unbedded = await db.query("SELECT b.id, b.batch_no, b.status, c.name_en AS crop_name, c.name_zh AS crop_name_zh, z.code AS zone_code, b.area_m2 FROM batches b JOIN crops c ON c.id=b.crop_id LEFT JOIN zones z ON z.id=b.zone_id WHERE b.greenhouse_id=? AND b.status<>'completed' AND NOT EXISTS (SELECT 1 FROM planting_records pr WHERE pr.batch_id=b.id AND pr.removed_on IS NULL) ORDER BY b.start_date", [g.id]);
  return {
    greenhouse: g, zones: zones, beds: beds, unbedded_batches: unbedded,
    summary: { beds: beds.length, occupied: occupied, free: beds.length - occupied - outOf, out_of_service: outOf, bed_area_m2: r1(area), occupied_area_m2: r1(occArea), occupancy_pct: area ? r1(100 * occArea / area) : null, plants: plants, plant_capacity: g.plant_capacity }
  };
});

/** Fill a zone with beds (rows across the zone). Refused when the zone already has beds. */
r.post('/zones/:id/beds/generate', requirePerm('greenhouse:write'), async function (req) {
  const b = req.body || {};
  const z = await db.one('SELECT * FROM zones WHERE id=?', [req.params.id]);
  if (!z) throw notFound('Zone not found');
  if (z.length_m === null || z.width_m === null) throw bad('Set the zone position and size (x, y, length, width) first', { field: 'length_m' });
  if (Number((await db.one('SELECT COUNT(*) AS n FROM growing_beds WHERE zone_id=?', [z.id])).n)) throw conflict('Zone ' + z.code + ' already has beds; edit or remove them instead');
  const o = {
    pitch_m: coerce('pitch_m', { type: 'number', min: 0.5, max: 20 }, b.pitch_m), bed_width_m: coerce('bed_width_m', { type: 'number', min: 0.2, max: 10 }, b.bed_width_m),
    margin_m: coerce('margin_m', { type: 'number', min: 0, max: 20 }, b.margin_m)
  };
  if (o.pitch_m && o.bed_width_m && o.bed_width_m >= o.pitch_m) throw bad('Bed width must be smaller than the bed pitch (bed plus path)', { field: 'bed_width_m' });
  const bedType = coerce('bed_type', { type: 'enum', values: schema.BED_TYPES }, b.bed_type) || 'bed';
  const substrate = coerce('substrate', { type: 'string', max: 60 }, b.substrate);
  const perM = coerce('plants_per_m', { type: 'number', min: 0, max: 1000 }, b.plants_per_m);
  const prefix = coerce('prefix', { type: 'string', max: 30 }, b.prefix) || (z.code + '-B');
  const geo = schema.bedGeometry(z, { pitch_m: o.pitch_m || undefined, bed_width_m: o.bed_width_m || undefined, margin_m: o.margin_m === null ? undefined : o.margin_m });
  if (!geo.length) throw bad('No bed fits in the zone with these sizes');
  const ids = await db.transaction(async function (c) {
    const out = [];
    for (let i = 0; i < geo.length; i++) {
      const g = geo[i]; const code = prefix + String(i + 1).padStart(2, '0');
      if ((await c.query('SELECT id FROM growing_beds WHERE greenhouse_id=? AND code=?', [z.greenhouse_id, code])).length) throw conflict('Bed code ' + code + ' is already used in this greenhouse');
      out.push((await c.query('INSERT INTO growing_beds (greenhouse_id, zone_id, code, bed_type, length_m, width_m, x_m, y_m, plant_capacity, substrate) VALUES (?,?,?,?,?,?,?,?,?,?)',
        [z.greenhouse_id, z.id, code, bedType, g.length_m, g.width_m, g.x_m, g.y_m, perM ? Math.round(perM * g.length_m) : null, substrate])).insertId);
    }
    return out;
  });
  await audit(req, 'generate_beds', 'zones', z.id, { beds: ids.length });
  return { ok: true, created: ids.length, ids: ids };
});

// ------------------------------------------------------------------ plantings
const PLANTING_SELECT = 'SELECT pr.*, gb.code AS bed_code, gb.substrate, z.code AS zone_code, g.code AS greenhouse_code, fb.code AS from_bed_code, b.batch_no, c.name_en AS crop_name, c.name_zh AS crop_name_zh, u.username AS recorded_by_name FROM planting_records pr JOIN growing_beds gb ON gb.id=pr.bed_id LEFT JOIN zones z ON z.id=gb.zone_id JOIN greenhouses g ON g.id=gb.greenhouse_id LEFT JOIN growing_beds fb ON fb.id=pr.from_bed_id JOIN batches b ON b.id=pr.batch_id JOIN crops c ON c.id=b.crop_id LEFT JOIN users u ON u.id=pr.recorded_by';

r.get('/plantings', requirePerm('production:read'), async function (req) {
  const w = []; const p = [];
  if (req.query.batch_id) { w.push('pr.batch_id=?'); p.push(Number(req.query.batch_id)); }
  if (req.query.bed_id) { w.push('pr.bed_id=?'); p.push(Number(req.query.bed_id)); }
  if (req.query.greenhouse_id) { w.push('gb.greenhouse_id=?'); p.push(Number(req.query.greenhouse_id)); }
  if (req.query.active === '1') w.push('pr.removed_on IS NULL');
  return { rows: await db.query(PLANTING_SELECT + (w.length ? ' WHERE ' + w.join(' AND ') : '') + ' ORDER BY pr.planted_on DESC, pr.id DESC LIMIT 500', p) };
});

/** Rotation advice for planting a crop in beds (or a zone) from a date. */
r.get('/rotation/check', requirePerm('production:read'), async function (req) {
  const cropId = coerce('crop_id', { type: 'int', required: true }, req.query.crop_id);
  const start = coerce('start_date', { type: 'date' }, req.query.start_date) || db.today();
  const beds = String(req.query.bed_ids || '').split(',').map(Number).filter(function (x) { return x > 0; });
  return { warnings: await rotation.check(db.query, { crop_id: cropId, start_date: start, bed_ids: beds, zone_id: req.query.zone_id ? Number(req.query.zone_id) : null, exclude_batch_id: req.query.batch_id ? Number(req.query.batch_id) : null }) };
});

/**
 * Plant a batch into beds. method planting/sowing: beds in the batch's greenhouse. method transplanting: the batch's
 * current beds are closed (reason transplanted) and the batch moves to the new beds' greenhouse and zone.
 * Beds must be active and free. Rotation conflicts come back as warnings.
 */
r.post('/batches/:id/plant', requirePerm('production:write'), async function (req) {
  const body = req.body || {};
  const method = coerce('method', { type: 'enum', values: ['planting', 'sowing', 'transplanting'] }, body.method) || 'planting';
  const on = coerce('planted_on', { type: 'date' }, body.planted_on) || db.today();
  if (on > db.today()) throw bad('The planting date cannot be in the future', { field: 'planted_on' });
  const bedIds = Array.isArray(body.bed_ids) ? body.bed_ids.map(Number).filter(function (x) { return Number.isInteger(x) && x > 0; }) : [];
  if (!bedIds.length) throw bad('Choose at least one bed', { field: 'bed_ids' });
  if (bedIds.length > 200) throw bad('At most 200 beds at a time', { field: 'bed_ids' });
  const plants = coerce('plants', { type: 'int', min: 0 }, body.plants);
  const notes = coerce('notes', { type: 'string', max: 255 }, body.notes);
  const out = await db.transaction(async function (c) {
    const b = (await c.query('SELECT * FROM batches WHERE id=? FOR UPDATE', [req.params.id]))[0];
    if (!b) throw notFound('Batch not found');
    if (b.status === 'completed') throw conflict('Batch ' + b.batch_no + ' is completed');
    if (on < ds(b.start_date)) throw bad('The planting date is before the batch start (' + ds(b.start_date) + ')', { field: 'planted_on' });
    const beds = await c.query('SELECT * FROM growing_beds WHERE id IN (' + ph(bedIds.length) + ') FOR UPDATE', bedIds);
    if (beds.length !== bedIds.length) throw bad('Unknown bed in the list', { field: 'bed_ids' });
    const ghIds = {}; beds.forEach(function (x) { ghIds[x.greenhouse_id] = 1; });
    if (Object.keys(ghIds).length > 1) throw bad('All beds must be in one greenhouse', { field: 'bed_ids' });
    const bad1 = beds.filter(function (x) { return x.status !== 'active'; });
    if (bad1.length) throw conflict('Bed ' + bad1.map(function (x) { return x.code; }).join(', ') + ' is not in service');
    const busy = await c.query('SELECT gb.code, b.batch_no FROM planting_records pr JOIN growing_beds gb ON gb.id=pr.bed_id JOIN batches b ON b.id=pr.batch_id WHERE pr.bed_id IN (' + ph(bedIds.length) + ') AND pr.removed_on IS NULL', bedIds);
    if (busy.length) throw conflict('Bed ' + busy.map(function (x) { return x.code + ' (' + x.batch_no + ')'; }).join(', ') + ' is occupied; remove that planting first');
    const current = await c.query('SELECT * FROM planting_records WHERE batch_id=? AND removed_on IS NULL', [b.id]);
    const gh = beds[0].greenhouse_id;
    if (method !== 'transplanting' && gh !== b.greenhouse_id) throw bad('The beds are in another greenhouse than the batch; use transplanting to move it', { field: 'bed_ids' });
    if (method === 'transplanting') {
      if (!current.length) throw conflict('Batch ' + b.batch_no + ' is not planted in any bed; use planting');
      if (current.some(function (p) { return ds(p.planted_on) > on; })) throw bad('The transplant date is before the batch was planted in its current beds', { field: 'planted_on' });
      await c.query("UPDATE planting_records SET removed_on=?, removal_reason='transplanted' WHERE batch_id=? AND removed_on IS NULL", [on, b.id]);
    }
    const from = method === 'transplanting' && current.length === 1 ? current[0].bed_id : null;
    const per = plants === null ? null : Math.floor(plants / beds.length); let rest = plants === null ? 0 : plants - per * beds.length;
    const ids = [];
    for (const bed of beds) {
      const n = per === null ? bed.plant_capacity : per + (rest > 0 ? 1 : 0); if (rest > 0) rest--;
      ids.push((await c.query('INSERT INTO planting_records (batch_id, bed_id, method, planted_on, plants, from_bed_id, notes, recorded_by) VALUES (?,?,?,?,?,?,?,?)', [b.id, bed.id, method, on, n, from, notes, req.user.id])).insertId);
    }
    const zones = {}; beds.forEach(function (x) { if (x.zone_id) zones[x.zone_id] = 1; });
    const zoneId = Object.keys(zones).length === 1 ? Number(Object.keys(zones)[0]) : (method === 'transplanting' ? null : b.zone_id);
    if (method === 'transplanting' || (zoneId && !b.zone_id)) await c.query('UPDATE batches SET greenhouse_id=?, zone_id=? WHERE id=?', [gh, zoneId, b.id]);
    const stage = method === 'transplanting' ? 'transplanting' : method === 'sowing' ? 'sowing' : 'planting';
    await c.query('INSERT INTO batch_events (batch_id, stage, description, occurred_at) VALUES (?,?,?,?)', [b.id, stage, (method === 'transplanting' ? 'Transplanted to ' : method === 'sowing' ? 'Sown in ' : 'Planted in ') + beds.map(function (x) { return x.code; }).join(', ') + (plants !== null ? ' (' + plants + ' plants)' : ''), on + ' 08:00:00']);
    return { batch: b, ids: ids };
  });
  const warnings = await rotation.check(db.query, { crop_id: out.batch.crop_id, start_date: on, bed_ids: bedIds, exclude_batch_id: out.batch.id });
  await audit(req, method, 'batches', out.batch.id, { beds: bedIds, planted_on: on });
  require('../cps/engine').requestTargets(); require('../lib/chain').clearGrowingCache();
  return { ok: true, ids: out.ids, warnings: warnings };
});

/** End a planting (harvested, failed, cleared). Transplanting closes plantings itself. */
r.post('/plantings/:id/remove', requirePerm('production:write'), async function (req) {
  const b = req.body || {};
  const p = await db.one('SELECT * FROM planting_records WHERE id=?', [req.params.id]);
  if (!p) throw notFound('Planting not found');
  if (p.removed_on) throw conflict('This planting already ended on ' + ds(p.removed_on));
  const on = coerce('removed_on', { type: 'date' }, b.removed_on) || db.today();
  if (on < ds(p.planted_on)) throw bad('The removal date is before the planting date (' + ds(p.planted_on) + ')', { field: 'removed_on' });
  if (on > db.today()) throw bad('The removal date cannot be in the future', { field: 'removed_on' });
  const reason = coerce('reason', { type: 'enum', required: true, values: ['harvested', 'failed', 'cleared'] }, b.reason);
  await db.query('UPDATE planting_records SET removed_on=?, removal_reason=?, notes=IFNULL(?, notes) WHERE id=?', [on, reason, coerce('notes', { type: 'string', max: 255 }, b.notes), p.id]);
  await audit(req, 'remove_planting', 'planting_records', p.id, { reason: reason, removed_on: on });
  return { ok: true };
});

// ------------------------------------------------------------------ crop activities
const ACT_SELECT = 'SELECT a.*, b.batch_no, c.name_en AS crop_name, c.name_zh AS crop_name_zh, g.code AS greenhouse_code, gb.code AS bed_code, e.name AS employee_name, u.username AS recorded_by_name FROM crop_activities a JOIN batches b ON b.id=a.batch_id JOIN crops c ON c.id=b.crop_id JOIN greenhouses g ON g.id=b.greenhouse_id LEFT JOIN growing_beds gb ON gb.id=a.bed_id LEFT JOIN employees e ON e.id=a.employee_id LEFT JOIN users u ON u.id=a.recorded_by';

r.get('/crop-activities', requirePerm('production:read'), async function (req) {
  const w = []; const p = [];
  if (req.query.batch_id) { w.push('a.batch_id=?'); p.push(Number(req.query.batch_id)); }
  if (req.query.greenhouse_id) { w.push('b.greenhouse_id=?'); p.push(Number(req.query.greenhouse_id)); }
  if (req.query.activity_type) { w.push('a.activity_type=?'); p.push(coerce('activity_type', { type: 'enum', values: schema.ACTIVITY_TYPES }, req.query.activity_type)); }
  if (req.query.from) { w.push('a.performed_on >= ?'); p.push(coerce('from', { type: 'date' }, req.query.from)); }
  if (req.query.to) { w.push('a.performed_on <= ?'); p.push(coerce('to', { type: 'date' }, req.query.to)); }
  const where = w.length ? ' WHERE ' + w.join(' AND ') : '';
  const rows = await db.query(ACT_SELECT + where + ' ORDER BY a.performed_on DESC, a.id DESC LIMIT 500', p);
  const by = await db.query('SELECT a.activity_type, COUNT(*) AS n, SUM(a.labour_hours) AS hours FROM crop_activities a JOIN batches b ON b.id=a.batch_id' + where + ' GROUP BY a.activity_type ORDER BY n DESC', p);
  return { rows: rows, by_type: by.map(function (x) { return { activity_type: x.activity_type, n: Number(x.n), hours: r1(x.hours) }; }), types: schema.ACTIVITY_TYPES };
});

function activityBody(b, partial) {
  const d = {};
  const set = function (k, spec) { if (!partial || b[k] !== undefined) d[k] = coerce(k, spec, b[k]); };
  set('activity_type', { type: 'enum', required: !partial, values: schema.ACTIVITY_TYPES });
  set('performed_on', { type: 'date', required: !partial });
  set('bed_id', { type: 'int' }); set('plants_count', { type: 'int', min: 0 }); set('area_m2', { type: 'number', min: 0 });
  set('labour_hours', { type: 'number', min: 0, max: 1000 }); set('employee_id', { type: 'int' }); set('notes', { type: 'string', max: 255 });
  if (d.performed_on && d.performed_on > db.today()) throw bad('The date cannot be in the future', { field: 'performed_on' });
  return d;
}
async function checkActivity(batch, d) {
  if (d.performed_on && d.performed_on < ds(batch.start_date)) throw bad('The date is before the batch start (' + ds(batch.start_date) + ')', { field: 'performed_on' });
  if (d.performed_on && batch.harvest_date && batch.status === 'completed' && d.performed_on > ds(batch.harvest_date)) throw bad('The date is after the batch was harvested (' + ds(batch.harvest_date) + ')', { field: 'performed_on' });
  if (d.bed_id && !(await db.one('SELECT id FROM planting_records WHERE batch_id=? AND bed_id=?', [batch.id, d.bed_id]))) throw bad('The batch was never planted in that bed', { field: 'bed_id' });
}

/* ---------------- cultivation schedules (CRM-007, lib/cropSchedule.js) ---------------- */
const cropSchedule = require('../lib/cropSchedule');
const SCHED_FIELDS = { crop_id: { type: 'int', required: true }, activity_type: { type: 'enum', required: true, values: schema.ACTIVITY_TYPES }, title: { type: 'string', required: true, max: 150 },
  first_day: { type: 'int', required: true, min: 0 }, every_days: { type: 'int', min: 1 }, last_day: { type: 'int', min: 0 }, labour_hours: { type: 'number', min: 0, max: 1000 }, notes: { type: 'string', max: 255 }, is_active: { type: 'bool' } };
function schedBody(b, partial) {
  const d = {};
  Object.keys(SCHED_FIELDS).forEach(function (k) { if (!partial || b[k] !== undefined) d[k] = coerce(k, partial ? Object.assign({}, SCHED_FIELDS[k], { required: false }) : SCHED_FIELDS[k], b[k]); });
  if (d.first_day !== undefined && d.last_day !== undefined && d.last_day !== null && d.last_day < d.first_day) throw bad('last_day must not be before first_day', { field: 'last_day' });
  if (d.first_day !== undefined && d.first_day > 1000) throw bad('first_day must be <= 1000', { field: 'first_day' });
  if (d.is_active === null) delete d.is_active; // not given: stays active
  return d;
}
r.get('/crop-schedules', requirePerm('crops:read'), async function (req) {
  const p = []; let w = '';
  if (req.query.crop_id) { w = ' WHERE s.crop_id=?'; p.push(Number(req.query.crop_id)); }
  const rows = await db.query("SELECT s.*, c.code AS crop_code, c.name_en AS crop_name, c.name_zh AS crop_name_zh, (SELECT COUNT(*) FROM operation_tasks t WHERE t.notes LIKE CONCAT('sched:', s.id, ':%')) AS tasks FROM crop_schedules s JOIN crops c ON c.id=s.crop_id" + w + ' ORDER BY c.code, s.first_day, s.id', p);
  return { rows: rows, activity_types: schema.ACTIVITY_TYPES };
});
r.post('/crop-schedules', requirePerm('crops:write'), async function (req) {
  const d = schedBody(req.body || {}, false);
  if (!(await db.one('SELECT id FROM crops WHERE id=?', [d.crop_id]))) throw bad('Unknown crop', { field: 'crop_id' });
  const cols = Object.keys(d);
  const ins = await db.query('INSERT INTO crop_schedules (' + cols.join(',') + ') VALUES (' + cols.map(function () { return '?'; }).join(',') + ')', cols.map(function (k) { return d[k]; }));
  await audit(req, 'create', 'crop_schedules', ins.insertId, d);
  return { id: ins.insertId };
});
r.put('/crop-schedules/:id', requirePerm('crops:write'), async function (req) {
  const cur = await db.one('SELECT * FROM crop_schedules WHERE id=?', [req.params.id]); if (!cur) throw notFound();
  const d = schedBody(req.body || {}, true); delete d.crop_id;
  const fd = d.first_day !== undefined ? d.first_day : cur.first_day, ld = d.last_day !== undefined ? d.last_day : cur.last_day;
  if (ld !== null && ld !== undefined && Number(ld) < Number(fd)) throw bad('last_day must not be before first_day', { field: 'last_day' });
  const cols = Object.keys(d); if (!cols.length) throw bad('Nothing to update');
  await db.query('UPDATE crop_schedules SET ' + cols.map(function (k) { return k + '=?'; }).join(', ') + ' WHERE id=?', cols.map(function (k) { return d[k]; }).concat([cur.id]));
  await audit(req, 'update', 'crop_schedules', cur.id, d);
  return { id: cur.id };
});
r.del('/crop-schedules/:id', requirePerm('crops:write'), async function (req) {
  const x = await db.query('DELETE FROM crop_schedules WHERE id=?', [req.params.id]); if (!x.affectedRows) throw notFound();
  await audit(req, 'delete', 'crop_schedules', req.params.id);
  return { ok: true };
});
/** Create the crop-work tasks due in the next horizon_days (default 14) for growing batches (also runs every 6 h). */
r.post('/crop-schedules/generate', requirePerm('production:write'), async function (req) {
  const b = req.body || {};
  const res = await cropSchedule.generate({ horizon_days: b.horizon_days, batch_id: b.batch_id });
  await audit(req, 'generate', 'crop_schedules', null, { created: res.created.length, batch_id: b.batch_id || null });
  return res;
});

r.post('/crop-activities', requirePerm('production:write'), async function (req) {
  const b = req.body || {};
  const batchId = coerce('batch_id', { type: 'int', required: true }, b.batch_id);
  const batch = await db.one('SELECT * FROM batches WHERE id=?', [batchId]);
  if (!batch) throw bad('Unknown batch', { field: 'batch_id' });
  const d = activityBody(b, false); await checkActivity(batch, d);
  d.batch_id = batchId; d.recorded_by = req.user.id;
  const cols = Object.keys(d);
  const ins = await db.query('INSERT INTO crop_activities (' + cols.join(',') + ') VALUES (' + ph(cols.length) + ')', cols.map(function (k) { return d[k]; }));
  await db.query("INSERT INTO batch_events (batch_id, stage, description, employee_id, occurred_at) VALUES (?, 'growing', ?, ?, ?)", [batchId, 'Crop work: ' + d.activity_type + (d.plants_count ? ', ' + d.plants_count + ' plants' : '') + (d.notes ? ' (' + d.notes + ')' : ''), d.employee_id || null, d.performed_on + ' 12:00:00']);
  await audit(req, 'create', 'crop_activities', ins.insertId, d);
  return { id: ins.insertId };
});

r.put('/crop-activities/:id', requirePerm('production:write'), async function (req) {
  const a = await db.one('SELECT * FROM crop_activities WHERE id=?', [req.params.id]);
  if (!a) throw notFound();
  const batch = await db.one('SELECT * FROM batches WHERE id=?', [a.batch_id]);
  const d = activityBody(req.body || {}, true); await checkActivity(batch, d);
  const cols = Object.keys(d); if (!cols.length) return { ok: true };
  await db.query('UPDATE crop_activities SET ' + cols.map(function (k) { return k + '=?'; }).join(',') + ' WHERE id=?', cols.map(function (k) { return d[k]; }).concat([a.id]));
  await audit(req, 'update', 'crop_activities', a.id, d);
  return { ok: true };
});

r.del('/crop-activities/:id', requirePerm('production:write'), async function (req) {
  const a = await db.one('SELECT id FROM crop_activities WHERE id=?', [req.params.id]);
  if (!a) throw notFound();
  await db.query('DELETE FROM crop_activities WHERE id=?', [a.id]);
  await audit(req, 'delete', 'crop_activities', a.id, null);
  return { ok: true };
});

// ------------------------------------------------------------------ operational history
const TIMELINE_TYPES = ['log', 'batch', 'planting', 'activity', 'harvest', 'scouting', 'treatment', 'maintenance', 'alarm', 'control'];

/** Everything that happened in a greenhouse, newest first: logbook, batches, plantings, crop work, harvests, pests, maintenance, alarms, mode changes. */
r.get('/greenhouses/:id/timeline', requirePerm('greenhouse:read'), async function (req) {
  const g = await greenhouse(req.params.id);
  const to = coerce('to', { type: 'date' }, req.query.to) || db.today();
  const from = coerce('from', { type: 'date' }, req.query.from) || rotation.addDays(to, -365);
  if (from > to) throw bad('from is after to', { field: 'from' });
  const want = req.query.types ? String(req.query.types).split(',').filter(function (t) { return TIMELINE_TYPES.indexOf(t) >= 0; }) : TIMELINE_TYPES;
  const has = function (t) { return want.indexOf(t) >= 0; };
  const a = from, b = to + ' 23:59:59';
  const Q = [];
  const add = function (type, sql, p) { if (has(type)) Q.push(db.query(sql, p).then(function (rows) { return rows.map(function (x) { x.type = type; return x; }); })); };
  add('log', 'SELECT id, entry_date AS at, entry_type AS kind, title, description AS detail, cost, NULL AS ref FROM greenhouse_log WHERE greenhouse_id=? AND entry_date BETWEEN ? AND ?', [g.id, a, to]);
  add('batch', "SELECT b.id, b.start_date AS at, 'started' AS kind, CONCAT(c.name_en, IFNULL(CONCAT(' ', v.name), ''), ' started') AS title, CONCAT(b.quantity, ' ', b.unit, IFNULL(CONCAT(', zone ', z.code), '')) AS detail, NULL AS cost, b.batch_no AS ref FROM batches b JOIN crops c ON c.id=b.crop_id LEFT JOIN varieties v ON v.id=b.variety_id LEFT JOIN zones z ON z.id=b.zone_id WHERE b.greenhouse_id=? AND b.start_date BETWEEN ? AND ? " +
    "UNION ALL SELECT b.id, b.harvest_date, 'completed', CONCAT(c.name_en, ' completed'), CONCAT(IFNULL(CONCAT(b.yield_kg, ' kg'), 'no yield recorded'), IFNULL(CONCAT(', grade ', b.quality_grade), '')), NULL, b.batch_no FROM batches b JOIN crops c ON c.id=b.crop_id WHERE b.greenhouse_id=? AND b.status='completed' AND b.harvest_date BETWEEN ? AND ?", [g.id, a, to, g.id, a, to]);
  add('planting', "SELECT pr.id, pr.planted_on AS at, pr.method AS kind, CONCAT(c.name_en, ' ', pr.method, ' in ', gb.code) AS title, CONCAT(IFNULL(CONCAT(pr.plants, ' plants'), ''), IFNULL(CONCAT(' from ', fb.code), '')) AS detail, NULL AS cost, b.batch_no AS ref FROM planting_records pr JOIN growing_beds gb ON gb.id=pr.bed_id LEFT JOIN growing_beds fb ON fb.id=pr.from_bed_id JOIN batches b ON b.id=pr.batch_id JOIN crops c ON c.id=b.crop_id WHERE gb.greenhouse_id=? AND pr.planted_on BETWEEN ? AND ? " +
    "UNION ALL SELECT pr.id, pr.removed_on, pr.removal_reason, CONCAT(gb.code, ' cleared (', pr.removal_reason, ')'), c.name_en, NULL, b.batch_no FROM planting_records pr JOIN growing_beds gb ON gb.id=pr.bed_id JOIN batches b ON b.id=pr.batch_id JOIN crops c ON c.id=b.crop_id WHERE gb.greenhouse_id=? AND pr.removed_on BETWEEN ? AND ? AND pr.removal_reason<>'harvested'", [g.id, a, to, g.id, a, to]);
  add('activity', "SELECT a.id, a.performed_on AS at, a.activity_type AS kind, CONCAT(c.name_en, ': ', a.activity_type) AS title, CONCAT_WS(', ', IFNULL(gb.code, NULL), IFNULL(CONCAT(a.plants_count, ' plants'), NULL), IFNULL(CONCAT(a.labour_hours, ' h'), NULL), a.notes) AS detail, NULL AS cost, b.batch_no AS ref FROM crop_activities a JOIN batches b ON b.id=a.batch_id JOIN crops c ON c.id=b.crop_id LEFT JOIN growing_beds gb ON gb.id=a.bed_id WHERE b.greenhouse_id=? AND a.performed_on BETWEEN ? AND ?", [g.id, a, to]);
  add('harvest', "SELECT h.id, h.harvested_on AS at, IF(h.is_final, 'final', 'partial') AS kind, CONCAT('Harvest ', h.harvest_no) AS title, CONCAT(h.quantity_kg, ' kg, grade ', h.grade) AS detail, NULL AS cost, b.batch_no AS ref FROM harvest_records h JOIN batches b ON b.id=h.batch_id WHERE b.greenhouse_id=? AND h.harvested_on BETWEEN ? AND ?", [g.id, a, to]);
  add('scouting', "SELECT s.id, s.observed_on AS at, s.severity AS kind, CONCAT('Scouting: ', s.pest_code) AS title, CONCAT('severity ', s.severity, IFNULL(CONCAT(', ', s.incidence_pct, '% plants'), ''), IFNULL(CONCAT(', ', s.action_taken), '')) AS detail, NULL AS cost, s.round_no AS ref FROM scouting_records s WHERE s.greenhouse_id=? AND s.observed_on BETWEEN ? AND ?", [g.id, a, to]);
  add('treatment', "SELECT t.id, t.applied_at AS at, t.method AS kind, CONCAT('Treatment: ', IFNULL(t.product_name, t.method), ' against ', t.pest_code) AS title, CONCAT_WS(', ', IFNULL(CONCAT(t.dose, ' ', t.dose_unit), NULL), IFNULL(CONCAT('PHI until ', DATE(t.phi_until)), NULL), t.status) AS detail, NULL AS cost, t.treatment_no AS ref FROM pest_treatments t WHERE t.greenhouse_id=? AND t.applied_at BETWEEN ? AND ?", [g.id, a, b]);
  add('maintenance', "SELECT m.id, COALESCE(m.completed_at, m.started_at, m.scheduled_date, m.created_at) AS at, m.status AS kind, CONCAT(d.code, ': ', m.issue) AS title, CONCAT_WS(', ', m.mtype, m.priority, IF(m.downtime_hours > 0, CONCAT(m.downtime_hours, ' h down'), NULL)) AS detail, m.cost, m.wo_no AS ref FROM maintenance_orders m JOIN devices d ON d.id=m.device_id WHERE d.greenhouse_id=? AND COALESCE(m.completed_at, m.started_at, m.scheduled_date, m.created_at) BETWEEN ? AND ?", [g.id, a, b]);
  add('alarm', "SELECT al.id, al.raised_at AS at, al.level AS kind, al.message_en AS title, CONCAT_WS(', ', al.metric, IFNULL(CONCAT('value ', al.value), NULL), al.status) AS detail, NULL AS cost, NULL AS ref FROM alarms al WHERE al.greenhouse_id=? AND al.level IN ('critical','major') AND al.raised_at BETWEEN ? AND ? ORDER BY al.raised_at DESC LIMIT 200", [g.id, a, b]);
  add('control', "SELECT l.id, l.created_at AS at, l.action AS kind, IF(l.action='emergency_stop', 'Irrigation emergency stop', 'Control mode changed') AS title, CONCAT(IFNULL(l.username, ''), ' ', IFNULL(LEFT(l.details, 160), '')) AS detail, NULL AS cost, NULL AS ref FROM audit_logs l WHERE l.entity='greenhouses' AND l.entity_id=? AND l.action IN ('mode','emergency_stop') AND l.created_at BETWEEN ? AND ?", [String(g.id), a, b]);
  const all = [].concat.apply([], await Promise.all(Q)).filter(function (x) { return x.at; });
  all.forEach(function (x) {
    x.at = x.at instanceof Date ? db.formatDate(x.at) : String(x.at);
    if (x.type === 'control') { // audit details are JSON: show them as key = value
      const m = /^(S*) ([sS]*)$/.exec(String(x.detail || '')); let det = null;
      try { det = m && m[2] ? JSON.parse(m[2]) : null; } catch (e) { det = null; }
      if (det && typeof det === 'object') x.detail = (m[1] ? m[1] + ': ' : '') + Object.keys(det).map(function (k) { return k.replace(/_/g, ' ') + ' = ' + det[k]; }).join(', ');
    }
  });
  all.sort(function (x, y) { return x.at < y.at ? 1 : x.at > y.at ? -1 : 0; });
  const counts = {}; TIMELINE_TYPES.forEach(function (t) { counts[t] = 0; }); all.forEach(function (x) { counts[x.type]++; });
  return { from: from, to: to, types: TIMELINE_TYPES, counts: counts, total: all.length, rows: all.slice(0, 600), truncated: all.length > 600 };
});

// ------------------------------------------------------------------ rotation and succession
/**
 * Succession by place: for each bed of a greenhouse (or each growing zone when it has no beds), the crops grown and
 * planned in the window, with family, and rotation conflicts between consecutive crops of the same family.
 */
r.get('/cultivation/succession', requirePerm('production:read'), async function (req) {
  const g = await greenhouse(coerce('greenhouse_id', { type: 'int', required: true }, req.query.greenhouse_id));
  const to = coerce('to', { type: 'date' }, req.query.to) || rotation.addDays(db.today(), 180);
  const from = coerce('from', { type: 'date' }, req.query.from) || rotation.addDays(db.today(), -540);
  const beds = await db.query("SELECT gb.id, gb.code, gb.substrate, gb.status, z.code AS zone_code, z.id AS zone_id FROM growing_beds gb LEFT JOIN zones z ON z.id=gb.zone_id WHERE gb.greenhouse_id=? ORDER BY gb.code", [g.id]);
  const zones = await db.query("SELECT id, code, zone_type FROM zones WHERE greenhouse_id=? AND zone_type IN ('production','nursery') ORDER BY code", [g.id]);
  const occ = await db.query('SELECT pr.bed_id, pr.planted_on AS a, pr.removed_on AS b, b.batch_no, b.id AS batch_id, c.id AS crop_id, c.name_en AS crop, c.name_zh AS crop_zh, c.family, c.rotation_gap_days AS gap FROM planting_records pr JOIN batches b ON b.id=pr.batch_id JOIN crops c ON c.id=b.crop_id JOIN growing_beds gb ON gb.id=pr.bed_id WHERE gb.greenhouse_id=? AND pr.planted_on <= ? AND (pr.removed_on IS NULL OR pr.removed_on >= ?) ORDER BY pr.planted_on', [g.id, to, from]);
  const zb = await db.query('SELECT b.zone_id, b.start_date AS a, b.harvest_date AS b, b.status, b.batch_no, b.id AS batch_id, c.id AS crop_id, c.name_en AS crop, c.name_zh AS crop_zh, c.family, c.rotation_gap_days AS gap FROM batches b JOIN crops c ON c.id=b.crop_id WHERE b.greenhouse_id=? AND b.zone_id IS NOT NULL AND b.start_date <= ? AND (b.harvest_date IS NULL OR b.harvest_date >= ?) ORDER BY b.start_date', [g.id, to, from]);
  const plans = await db.query("SELECT l.zone_id, l.start_date AS a, l.end_date AS b, p.code AS plan_code, p.status, c.id AS crop_id, c.name_en AS crop, c.name_zh AS crop_zh, c.family, c.rotation_gap_days AS gap FROM production_plan_lines l JOIN production_plans p ON p.id=l.plan_id JOIN crops c ON c.id=l.crop_id WHERE l.greenhouse_id=? AND p.status IN ('draft','approved','active') AND l.end_date >= ? AND l.start_date <= ? ORDER BY l.start_date", [g.id, db.today(), to]);
  const conflicts = [];
  const mark = function (place, list, soil) {
    list.forEach(function (x, i) {
      x.a = ds(x.a); x.b = ds(x.b);
      if (!soil || !x.family || !Number(x.gap)) return;
      for (let j = i - 1; j >= 0; j--) {
        const p = list[j]; if (p.family !== x.family || p.batch_id === x.batch_id) continue;
        const end = p.b || x.a; const allowed = rotation.addDays(end, Number(x.gap));
        if (x.a < allowed) { x.conflict = true; conflicts.push({ place: place, crop: x.crop, ref: x.batch_no || x.plan_code, start: x.a, previous: p.crop, previous_ref: p.batch_no || p.plan_code, previous_end: p.b, family: x.family, allowed_from: allowed }); }
        break;
      }
    });
    return list;
  };
  let rows;
  if (beds.length) {
    rows = beds.map(function (bd) {
      const soil = rotation.isSoil(bd.substrate);
      const list = occ.filter(function (o) { return o.bed_id === bd.id; }).map(function (o) { return Object.assign({ kind: o.b ? 'past' : 'current' }, o); });
      plans.filter(function (p) { return p.zone_id === bd.zone_id; }).forEach(function (p) { list.push(Object.assign({ kind: 'planned' }, p)); });
      list.sort(function (x, y) { return ds(x.a) < ds(y.a) ? -1 : 1; });
      return { place: bd.code, bed_id: bd.id, zone_code: bd.zone_code, substrate: bd.substrate, soil: soil, status: bd.status, items: mark(bd.code, list, soil) };
    });
  } else {
    rows = zones.map(function (z) {
      const list = zb.filter(function (o) { return o.zone_id === z.id; }).map(function (o) { return Object.assign({ kind: o.status === 'completed' ? 'past' : 'current' }, o); });
      plans.filter(function (p) { return p.zone_id === z.id; }).forEach(function (p) { list.push(Object.assign({ kind: 'planned' }, p)); });
      list.sort(function (x, y) { return ds(x.a) < ds(y.a) ? -1 : 1; });
      return { place: g.code + '/' + z.code, zone_id: z.id, zone_code: z.code, soil: true, items: mark(g.code + '/' + z.code, list, true) };
    });
  }
  const families = await db.query('SELECT family, MAX(rotation_gap_days) AS gap, COUNT(*) AS crops FROM crops WHERE family IS NOT NULL GROUP BY family ORDER BY family');
  return { greenhouse: { id: g.id, code: g.code, name: g.name }, from: from, to: to, today: db.today(), by: beds.length ? 'bed' : 'zone', rows: rows, conflicts: conflicts, families: families };
});

// ------------------------------------------------------------------ crop performance
/** Completed batches in the period by crop and variety: yield per m², cycle length against the crop's cycle, grades, climate, pest pressure. */
r.get('/crops/performance', requirePerm('production:read'), async function (req) {
  const to = coerce('to', { type: 'date' }, req.query.to) || db.today();
  const from = coerce('from', { type: 'date' }, req.query.from) || rotation.addDays(to, -365);
  const p = [from, to]; let extra = '';
  if (req.query.greenhouse_id) { extra = ' AND b.greenhouse_id=?'; p.push(Number(req.query.greenhouse_id)); }
  const rows = await db.query("SELECT c.id AS crop_id, c.code, c.name_en, c.name_zh, c.category, c.family, c.cycle_days_min, c.cycle_days_max, v.id AS variety_id, v.name AS variety_name, COUNT(*) AS batches, SUM(b.area_m2) AS area_m2, SUM(b.yield_kg) AS yield_kg, SUM(IF(b.yield_kg IS NOT NULL AND b.area_m2 > 0, b.area_m2, 0)) AS yield_area, AVG(DATEDIFF(b.harvest_date, b.start_date)) AS cycle_days, SUM(b.quality_grade='A') AS grade_a, SUM(b.quality_grade IS NOT NULL) AS graded, SUM(b.quality_grade='Rejected') AS rejected, AVG(b.climate_score) AS climate_score, " +
    "SUM((SELECT COUNT(*) FROM scouting_records s WHERE s.batch_id=b.id AND s.severity >= 3)) AS pest_high, SUM((SELECT COUNT(*) FROM pest_treatments t WHERE t.batch_id=b.id)) AS treatments, SUM((SELECT COUNT(*) FROM crop_activities a WHERE a.batch_id=b.id)) AS activities, SUM((SELECT IFNULL(SUM(a.labour_hours),0) FROM crop_activities a WHERE a.batch_id=b.id)) AS activity_hours " +
    "FROM batches b JOIN crops c ON c.id=b.crop_id LEFT JOIN varieties v ON v.id=b.variety_id WHERE b.status='completed' AND b.harvest_date BETWEEN ? AND ?" + extra + ' GROUP BY c.id, v.id ORDER BY c.code, v.name', p);
  const out = rows.map(function (x) {
    const cyc = r1(x.cycle_days); const plan = x.cycle_days_max ? Number(x.cycle_days_max) : null;
    return {
      crop_id: x.crop_id, code: x.code, name_en: x.name_en, name_zh: x.name_zh, category: x.category, family: x.family, variety_id: x.variety_id, variety_name: x.variety_name,
      batches: Number(x.batches), area_m2: r1(x.area_m2), yield_kg: r1(x.yield_kg), yield_kg_m2: Number(x.yield_area) > 0 ? r2(Number(x.yield_kg) / Number(x.yield_area)) : null,
      cycle_days: cyc, cycle_plan_min: x.cycle_days_min, cycle_plan_max: plan, cycle_vs_plan_pct: plan && cyc !== null ? r1(100 * cyc / plan) : null,
      grade_a_pct: Number(x.graded) ? r1(100 * Number(x.grade_a) / Number(x.graded)) : null, rejected: Number(x.rejected || 0), climate_score: r1(x.climate_score),
      pest_high: Number(x.pest_high || 0), treatments: Number(x.treatments || 0), activities: Number(x.activities || 0), activity_hours: r1(x.activity_hours)
    };
  });
  return { from: from, to: to, rows: out };
});

// ------------------------------------------------------------------ reference crop library
r.get('/crops/library', requirePerm('crops:read'), async function () {
  const have = await db.query('SELECT id, code, name_en FROM crops');
  const byName = {}; have.forEach(function (c) { byName[String(c.name_en).toLowerCase()] = c; });
  return { rows: LIBRARY.map(function (x) { const h = byName[x.name_en.toLowerCase()]; return Object.assign({ in_use: !!h, crop_id: h ? h.id : null, crop_code: h ? h.code : null }, x); }) };
});

/** Add library crops to the crop list (skips names already there). Codes CR-L-<key>; status active; notes say the values need local review. */
r.post('/crops/library/import', requirePerm('crops:write'), async function (req) {
  const keys = Array.isArray((req.body || {}).keys) ? req.body.keys.map(String) : [];
  if (!keys.length) throw bad('Choose at least one crop', { field: 'keys' });
  const pick = LIBRARY.filter(function (x) { return keys.indexOf(x.key) >= 0; });
  if (pick.length !== keys.length) throw bad('Unknown library crop in the list', { field: 'keys' });
  const ids = []; const skipped = [];
  for (const x of pick) {
    if (await db.one('SELECT id FROM crops WHERE LOWER(name_en)=LOWER(?)', [x.name_en])) { skipped.push(x.name_en); continue; }
    const code = ('CR-L-' + x.key.toUpperCase().replace(/_/g, '-')).slice(0, 40);
    if (!(await db.one("SELECT id FROM lookups WHERE list='crop_category' AND code=?", [x.category]))) await db.query("INSERT INTO lookups (list, code, name_en, sort_order) VALUES ('crop_category', ?, ?, 900)", [x.category, x.category.charAt(0).toUpperCase() + x.category.slice(1)]);
    const ins = await db.query("INSERT INTO crops (code, name_en, name_zh, category, family, rotation_gap_days, status, temp_min, temp_max, hum_min, hum_max, ec_min, ec_max, cycle_days_min, cycle_days_max, plant_form, growing_system, notes) VALUES (?,?,?,?,?,?,'active',?,?,?,?,?,?,?,?,?,?,?)",
      [code, x.name_en, x.name_zh, x.category, x.family, schema.FAMILY_GAP[x.family] || null, x.temp_min, x.temp_max, x.hum_min, x.hum_max, x.ec_min, x.ec_max, x.cycle_days_min, x.cycle_days_max, x.plant_form, x.growing_system, 'Reference values from the built-in crop library; check them with a local agronomist before they drive climate or fertigation.']);
    ids.push(ins.insertId);
  }
  await audit(req, 'import_library', 'crops', null, { keys: keys, created: ids.length });
  require('../cps/engine').requestTargets();
  return { ok: true, created: ids.length, ids: ids, skipped: skipped };
});

module.exports = { router: r, TIMELINE_TYPES };
