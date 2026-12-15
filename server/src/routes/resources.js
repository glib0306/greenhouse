'use strict';
/** Resource definitions for MES/CPS master data and records. */
const { Router, bad } = require('../lib/http');
const { mount } = require('../lib/resource');
const db = require('../db');
const { validateDevice } = require('../cps/adapters');
const { checkLookup } = require('../lib/lookups');
const catalogs = require('../catalogs');

const S = function (o) { return Object.assign({ type: 'string' }, o || {}); };
const I = function (o) { return Object.assign({ type: 'int' }, o || {}); };
const N = function (o) { return Object.assign({ type: 'number' }, o || {}); };
const D = function (o) { return Object.assign({ type: 'date' }, o || {}); };
const DT = function (o) { return Object.assign({ type: 'datetime' }, o || {}); };
const E = function (values, o) { return Object.assign({ type: 'enum', values: values }, o || {}); };
const B = function (o) { return Object.assign({ type: 'bool' }, o || {}); };

const STATUS_PO = ['planned', 'in_progress', 'completed', 'delayed', 'cancelled'];
const DEVICE_TYPES = ['sensor', 'actuator', 'controller', 'pump', 'camera', 'meter', 'robot', 'other'];
const PROTOCOLS = ['simulated', 'modbus_tcp', 'modbus_rtu', 'mqtt', 'http', 'opcua', 'serial'];

async function nextNo(table, col, prefix) {
  const row = await db.one('SELECT ' + col + ' AS v FROM ' + table + ' WHERE ' + col + ' LIKE ? ORDER BY id DESC LIMIT 1', [prefix + '%']);
  const n = row ? parseInt(String(row.v).slice(prefix.length), 10) + 1 : 1;
  return prefix + String(isNaN(n) ? 1 : n).padStart(4, '0');
}

const defs = {
  // SRS GHM-001/002: organisation -> farm -> site -> greenhouse
  organizations: {
    table: 'organizations', perm: 'settings', search: ['t.name', 't.code'], order: 't.code',
    select: 'SELECT t.*, (SELECT COUNT(*) FROM farms f WHERE f.org_id=t.id) AS farms FROM organizations t',
    fields: { code: S({ required: true, max: 40 }), name: S({ required: true }), name_zh: S() }
  },
  farms: {
    table: 'farms', perm: 'settings', search: ['t.name', 't.code', 't.country'], filters: { org_id: 't.org_id', status: 't.status' }, order: 't.code',
    select: 'SELECT t.*, o.name AS org_name, (SELECT COUNT(*) FROM sites s WHERE s.farm_id=t.id) AS sites, (SELECT COUNT(*) FROM greenhouses g JOIN sites s ON s.id=g.site_id WHERE s.farm_id=t.id) AS greenhouses FROM farms t JOIN organizations o ON o.id=t.org_id',
    fields: { org_id: I({ required: true }), code: S({ required: true, max: 40 }), name: S({ required: true }), name_zh: S(), country: S(), region: S(), manager: S({ max: 120 }), area_ha: N({ min: 0 }), status: E(['active', 'inactive']), notes: S({ max: 500 }) },
    beforeSave: async function (d, req, ex) { if (ex && d.org_id !== undefined && Number(d.org_id) !== Number(ex.org_id)) { const n = await db.one('SELECT COUNT(*) AS n FROM sites WHERE farm_id=?', [ex.id]); if (Number(n.n)) throw bad('Move or reassign the farm\'s sites before changing its organisation', { field: 'org_id' }); } }
  },
  sites: {
    table: 'sites', perm: 'settings', search: ['t.name', 't.code', 't.country'], filters: { farm_id: 't.farm_id' },
    select: 'SELECT t.*, f.code AS farm_code, f.name AS farm_name FROM sites t LEFT JOIN farms f ON f.id=t.farm_id',
    // the site belongs to its farm's organisation
    beforeSave: async function (d, req, ex) { const fid = d.farm_id !== undefined ? d.farm_id : ex && ex.farm_id; if (fid) { const fm = await db.one('SELECT org_id FROM farms WHERE id=?', [fid]); if (!fm) throw bad('Farm not found', { field: 'farm_id' }); d.org_id = fm.org_id; } else if (!ex && !d.org_id) throw bad('Choose the farm (or organisation) of the site', { field: 'farm_id' }); },
    fields: { farm_id: I(), org_id: I(), code: S({ required: true, max: 40 }), name: S({ required: true }), name_zh: S(), country: S({ required: true }), region: S(), location: S(), latitude: N(), longitude: N(), timezone: S({ required: true }), currency: S({ max: 3, required: true }), unit_system: E(['metric', 'imperial']), climate_type: S(), is_local: B() }
  },
  greenhouses: {
    table: 'greenhouses', perm: 'greenhouse', search: ['t.name', 't.code'], filters: { site_id: 't.site_id', status: 't.status' }, order: 't.code ASC',
    afterSave: async function () { require('../cps/engine').requestTargets(); },
    // site_name as a scalar lookup (site_id is a required FK): a one-row sites join made MariaDB
    // build an on-disk temp table (t.* carries TEXT columns) just to sort four greenhouses.
    select: 'SELECT t.*, (SELECT s.name FROM sites s WHERE s.id=t.site_id) AS site_name, cp.name AS profile_name, ' +
      '(SELECT GROUP_CONCAT(DISTINCT CONCAT(c.name_en, IFNULL(CONCAT(" (", v.name, ")"), "")) SEPARATOR ", ") FROM batches b JOIN crops c ON c.id=b.crop_id LEFT JOIN varieties v ON v.id=b.variety_id WHERE b.greenhouse_id=t.id AND b.status="in_progress") AS active_crops ' +
      'FROM greenhouses t LEFT JOIN climate_profiles cp ON cp.id=t.climate_profile_id',
    fields: { site_id: I({ required: true }), code: S({ required: true, max: 40 }), name: S({ required: true }), name_zh: S(), structure_type: S(), length_m: N({ min: 1 }), width_m: N({ min: 1 }), height_m: N({ min: 1 }), area_m2: N({ min: 0 }), climate_profile_id: I(), snow_load_limit_kpa: N(), site_x_m: N(), site_y_m: N(), site_rotation_deg: N({ min: -360, max: 360 }) }
  },
  zones: {
    table: 'zones', perm: 'greenhouse', filters: { greenhouse_id: 't.greenhouse_id', zone_type: 't.zone_type' }, order: 't.greenhouse_id, t.code',
    select: 'SELECT t.*, g.code AS greenhouse_code FROM zones t STRAIGHT_JOIN greenhouses g ON g.id=t.greenhouse_id',
    fields: { greenhouse_id: I({ required: true }), code: S({ required: true, max: 40 }), name: S({ required: true }), zone_type: E(['production', 'nursery', 'storage', 'equipment', 'irrigation', 'climate'], { required: true }), area_m2: N({ min: 0 }) }
  },
  climate_profiles: {
    table: 'climate_profiles', perm: 'climate', search: ['t.name', 't.code', 't.location'], order: 't.code',
    afterSave: async function () { require('../cps/engine').requestTargets(); },
    fields: { code: S({ required: true, max: 60 }), name: S({ required: true }), name_zh: S(), country: S(), location: S(), climate_type: S(), structure_type: S(), season: E(['all', 'spring', 'summer', 'autumn', 'winter']), crop_id: I(), growth_stage: S(), temp_min: N({ required: true }), temp_max: N({ required: true }), hum_min: N({ required: true, min: 0, max: 100 }), hum_max: N({ required: true, min: 0, max: 100 }), co2_min: I(), co2_max: I(), light_min: I(), light_max: I(), frost_protect_temp: N(), notes: S({ max: 2000 }), is_verified: B() },
    beforeSave: function (d, req, ex) {
      const tmin = d.temp_min !== undefined ? d.temp_min : ex && ex.temp_min, tmax = d.temp_max !== undefined ? d.temp_max : ex && ex.temp_max;
      if (tmin !== undefined && tmax !== undefined && Number(tmin) >= Number(tmax)) throw bad('temp_min must be lower than temp_max');
      const hmin = d.hum_min !== undefined ? d.hum_min : ex && ex.hum_min, hmax = d.hum_max !== undefined ? d.hum_max : ex && ex.hum_max;
      if (hmin !== undefined && hmax !== undefined && Number(hmin) >= Number(hmax)) throw bad('hum_min must be lower than hum_max');
    }
  },
  crops: {
    table: 'crops', perm: 'crops', search: ['t.code', 't.name_en', 't.name_zh'], filters: { category: 't.category', status: 't.status' }, order: 't.code',
    select: 'SELECT t.*, (SELECT COUNT(*) FROM varieties v WHERE v.crop_id=t.id) AS variety_count, (SELECT COUNT(*) FROM growth_stages g WHERE g.crop_id=t.id) AS stage_count, p.updated_at AS photo_at, p.credit AS photo_credit FROM crops t LEFT JOIN crop_photos p ON p.crop_id=t.id',
    fields: { code: S({ required: true, max: 40 }), name_en: S({ required: true }), name_zh: S(), category: S({ required: true, max: 40 }), plant_form: E(catalogs.PLANT_FORMS), growing_system: E(catalogs.GROWING_SYSTEMS), status: E(['active', 'inactive']), temp_min: N(), temp_max: N(), hum_min: N(), hum_max: N(), light_min: I(), light_max: I(), ec_min: N(), ec_max: N(), irrigation_per_day: S(), cycle_days_min: I(), cycle_days_max: I(), germination_requirements: S({ max: 2000 }), production_method: S(), harvest_conditions: S({ max: 2000 }), notes: S({ max: 2000 }), soil_moisture_min: N({ min: 0, max: 100 }), soil_moisture_max: N({ min: 0, max: 100 }) },
    afterSave: async function () { require('../cps/engine').requestTargets(); },
    beforeSave: async function (d, req, ex) {
      const smin = d.soil_moisture_min !== undefined ? d.soil_moisture_min : ex && ex.soil_moisture_min, smax = d.soil_moisture_max !== undefined ? d.soil_moisture_max : ex && ex.soil_moisture_max;
      if (smin !== null && smin !== undefined && smax !== null && smax !== undefined && Number(smin) >= Number(smax)) throw bad('soil_moisture_min must be lower than soil_moisture_max');
      await checkLookup('crop_category', d.category, 'category', ex && ex.category);
      if (!ex) { if (!d.plant_form) d.plant_form = 'generic'; if (!d.growing_system) d.growing_system = 'soil_bed'; }
    }
  },
  varieties: {
    table: 'varieties', perm: 'crops', search: ['t.code', 't.name'], filters: { crop_id: 't.crop_id' }, order: 't.crop_id, t.code',
    select: 'SELECT t.*, c.name_en AS crop_name, c.name_zh AS crop_name_zh, s.name AS supplier_name FROM varieties t STRAIGHT_JOIN crops c ON c.id=t.crop_id LEFT JOIN suppliers s ON s.id=t.supplier_id',
    fields: { crop_id: I({ required: true }), code: S({ required: true, max: 40 }), name: S({ required: true }), name_zh: S(), supplier_id: I(), tray_spec: S(), seed_rate_g_per_tray: N({ min: 0 }), germination_rate_min: N({ min: 0, max: 100 }), status: E(['active', 'inactive']), notes: S() }
  },
  growth_stages: {
    table: 'growth_stages', perm: 'crops', filters: { crop_id: 't.crop_id' }, order: 't.crop_id, t.seq',
    afterSave: async function () { require('../cps/engine').requestTargets(); },
    fields: { crop_id: I({ required: true }), seq: I({ required: true, min: 1 }), name: S({ required: true }), name_zh: S(), day_start: I({ required: true, min: 0 }), day_end: I({ required: true, min: 0 }), temp_min: N(), temp_max: N(), hum_min: N(), hum_max: N(), notes: S() },
    beforeSave: function (d, req, ex) { const a = d.day_start !== undefined ? d.day_start : ex && ex.day_start; const b = d.day_end !== undefined ? d.day_end : ex && ex.day_end; if (a > b) throw bad('day_start must be <= day_end'); }
  },
  suppliers: {
    table: 'suppliers', perm: 'inventory', search: ['t.code', 't.name', 't.contact'], filters: { supplier_type: 't.supplier_type' }, order: 't.code',
    fields: { code: S({ required: true, max: 40 }), name: S({ required: true }), supplier_type: E(['seeds', 'materials', 'equipment', 'services']), contact: S(), phone: S(), country: S(), quality_rating: N({ min: 0, max: 5 }), status: E(['active', 'inactive']) }
  },
  material_categories: {
    table: 'material_categories', perm: 'inventory', order: 't.id',
    select: 'SELECT t.*, (SELECT COUNT(*) FROM materials m WHERE m.category_id=t.id) AS item_count FROM material_categories t',
    fields: { code: S({ required: true, max: 40 }), name: S({ required: true }), name_zh: S() }
  },
  materials: {
    table: 'materials', perm: 'inventory', search: ['t.code', 't.name', 't.name_zh'], filters: { category_id: 't.category_id' }, order: 't.code',
    select: 'SELECT t.*, c.name AS category_name, c.name_zh AS category_name_zh, s.name AS supplier_name, ' +
      'CASE WHEN t.current_stock < t.min_stock THEN "low_stock" WHEN t.expiry_date IS NOT NULL AND t.expiry_date <= DATE_ADD(CURDATE(), INTERVAL 30 DAY) THEN "expiring" ELSE "normal" END AS stock_status ' +
      'FROM materials t STRAIGHT_JOIN material_categories c ON c.id=t.category_id LEFT JOIN suppliers s ON s.id=t.supplier_id',
    // current_stock is changed only through transactions (receipt/issue/adjustment), never by direct edit
    fields: { code: S({ required: true, max: 40 }), name: S({ required: true }), name_zh: S(), category_id: I({ required: true }), unit: S({ required: true, max: 20 }), min_stock: N({ min: 0 }), unit_cost: N({ min: 0 }), supplier_id: I(), expiry_date: D(), storage_location: S(), status: E(['active', 'inactive']) }
  },
  departments: { table: 'departments', perm: 'labor', order: 't.code', fields: { site_id: I(), code: S({ required: true }), name: S({ required: true }), name_zh: S() } },
  employees: {
    table: 'employees', perm: 'labor', search: ['t.code', 't.name', 't.skills'], filters: { department_id: 't.department_id', status: 't.status' }, order: 't.code',
    select: 'SELECT t.*, d.name AS department_name FROM employees t LEFT JOIN departments d ON d.id=t.department_id',
    fields: { code: S({ required: true, max: 40 }), name: S({ required: true }), department_id: I(), job_title: S(), skills: S(), hourly_rate: N({ min: 0 }), phone: S(), status: E(['active', 'inactive']) }
  },
  production_orders: {
    table: 'production_orders', perm: 'production', search: ['t.order_no', 'c.name_en', 'v.name', 'g.code', 'so.so_no'], filters: { status: 't.status', crop_id: 't.crop_id', greenhouse_id: 't.greenhouse_id', sales_order_id: 't.sales_order_id' },
    sortable: { order_no: 't.order_no', plan_start: 't.plan_start', plan_end: 't.plan_end', status: 't.status' }, order: 't.plan_start DESC, t.id DESC',
    select: 'SELECT t.*, c.name_en AS crop_name, c.name_zh AS crop_name_zh, v.name AS variety_name, g.code AS greenhouse_code, z.code AS zone_code, ' +
      'ROUND(LEAST(100, 100 * t.completed_qty / NULLIF(t.quantity, 0)), 1) AS progress, so.so_no ' +
      'FROM production_orders t STRAIGHT_JOIN crops c ON c.id=t.crop_id LEFT JOIN varieties v ON v.id=t.variety_id STRAIGHT_JOIN greenhouses g ON g.id=t.greenhouse_id LEFT JOIN zones z ON z.id=t.zone_id LEFT JOIN sales_orders so ON so.id=t.sales_order_id',
    fields: { order_no: S({ max: 40 }), crop_id: I({ required: true }), variety_id: I(), greenhouse_id: I({ required: true }), zone_id: I(), quantity: N({ required: true, min: 0.01 }), unit: E(['trays', 'plants', 'kg', 'units']), completed_qty: N({ min: 0 }), plan_start: D({ required: true }), plan_end: D({ required: true }), status: E(STATUS_PO), priority: E(['low', 'normal', 'high']), customer: S(), sales_order_id: I(), notes: S({ max: 2000 }) },
    beforeSave: async function (d, req, ex) {
      const s = d.plan_start || (ex && ex.plan_start), e = d.plan_end || (ex && ex.plan_end);
      if (s && e && s > e) throw bad('plan_end must be on or after plan_start');
      if (!ex && !d.order_no) d.order_no = await nextNo('production_orders', 'order_no', 'PO-' + new Date().getFullYear() + '-');
      if (!ex) d.created_by = req.user.id;
      if (d.status === 'in_progress' && (!ex || !ex.actual_start)) d.actual_start = db.now();
      if (d.status === 'completed' && (!ex || !ex.actual_end)) d.actual_end = db.now();
    }
  },
  operation_tasks: {
    table: 'operation_tasks', perm: 'production', search: ['t.task_no', 't.title', 't.task_type'], filters: { status: 't.status', greenhouse_id: 't.greenhouse_id', task_type: 't.task_type' }, order: 't.plan_start ASC',
    select: 'SELECT t.*, g.code AS greenhouse_code, z.code AS zone_code, e.name AS employee_name, po.order_no, c.name_en AS crop_name, v.name AS variety_name ' +
      'FROM operation_tasks t STRAIGHT_JOIN greenhouses g ON g.id=t.greenhouse_id LEFT JOIN zones z ON z.id=t.zone_id LEFT JOIN employees e ON e.id=t.employee_id ' +
      'LEFT JOIN production_orders po ON po.id=t.production_order_id LEFT JOIN crops c ON c.id=po.crop_id LEFT JOIN varieties v ON v.id=po.variety_id',
    fields: { task_no: S({ max: 40 }), task_type: S({ required: true, max: 40 }), title: S({ required: true }), production_order_id: I(), batch_id: I(), greenhouse_id: I({ required: true }), zone_id: I(), employee_id: I(), plan_start: DT({ required: true }), plan_end: DT({ required: true }), status: E(['pending', 'in_progress', 'completed', 'delayed', 'cancelled']), labor_hours: N({ min: 0 }), notes: S() },
    beforeSave: async function (d, req, ex) {
      if (!ex && !d.task_no) d.task_no = await nextNo('operation_tasks', 'task_no', 'WO-' + db.today().replace(/-/g, '') + '-');
      const st = d.status;
      if (st === 'in_progress' && !(ex && ex.actual_start)) d.actual_start = db.now();
      if (st === 'completed') {
        d.actual_end = db.now();
        const start = (ex && ex.actual_start) || d.actual_start;
        if (d.labor_hours === undefined && start) d.labor_hours = Math.max(0, Math.round((Date.now() - new Date(String(start).replace(' ', 'T')).getTime()) / 36000) / 100);
      }
    }
  },
  quality_standards: {
    table: 'quality_standards', perm: 'quality', filters: { crop_id: 't.crop_id' },
    select: 'SELECT t.*, c.name_en AS crop_name FROM quality_standards t LEFT JOIN crops c ON c.id=t.crop_id',
    fields: { crop_id: I(), parameter: S({ required: true, max: 60 }), spec_min: N(), spec_max: N(), unit: S({ max: 20 }) }
  },
  ncrs: {
    table: 'ncrs', perm: 'quality', search: ['t.ncr_no', 't.description'], filters: { status: 't.status' },
    select: 'SELECT t.*, b.batch_no FROM ncrs t LEFT JOIN batches b ON b.id=t.batch_id',
    fields: { ncr_no: S(), batch_id: I(), inspection_id: I(), description: S({ required: true }), severity: E(['minor', 'major', 'critical']), status: E(['open', 'closed']) },
    beforeSave: async function (d, req, ex) { if (!ex && !d.ncr_no) d.ncr_no = await nextNo('ncrs', 'ncr_no', 'NCR-'); if (d.status === 'closed') d.closed_at = db.now(); }
  },
  capas: {
    table: 'capas', perm: 'quality', filters: { status: 't.status', action_type: 't.action_type' },
    select: 'SELECT t.*, n.ncr_no, e.name AS owner_name, (t.status="open" AND t.due_date < CURDATE()) AS overdue FROM capas t LEFT JOIN ncrs n ON n.id=t.ncr_id LEFT JOIN employees e ON e.id=t.owner_id',
    fields: { capa_no: S(), ncr_id: I(), action_type: E(['corrective', 'preventive']), description: S({ required: true }), owner_id: I(), due_date: D(), status: E(['open', 'completed']) },
    beforeSave: async function (d, req, ex) { if (!ex && !d.capa_no) d.capa_no = await nextNo('capas', 'capa_no', 'CAPA-'); if (d.status === 'completed') d.completed_at = db.now(); }
  },
  devices: {
    table: 'devices', perm: 'devices', search: ['t.code', 't.name', 't.ip_address', 't.address'], filters: { device_type: 't.device_type', status: 't.status', greenhouse_id: 't.greenhouse_id', subtype: 't.subtype' },
    order: 't.code',
    select: 'SELECT t.id, t.code, t.name, t.device_type, t.subtype, t.greenhouse_id, t.zone_id, t.manufacturer, t.model, t.serial_no, t.protocol, t.address, t.register_map, t.ip_address, t.status, t.state, t.last_seen_at, t.install_date, t.operating_hours, t.calibration_due, t.pos_x, t.pos_y, t.pos_z, t.is_critical, t.valid_ranges, t.created_at, (t.api_key_hash IS NOT NULL) AS has_api_key, g.code AS greenhouse_code, z.code AS zone_code, z.name AS zone_name ' +
      'FROM devices t LEFT JOIN greenhouses g ON g.id=t.greenhouse_id LEFT JOIN zones z ON z.id=t.zone_id',
    fields: { code: S({ required: true, max: 40 }), name: S({ required: true }), device_type: E(DEVICE_TYPES, { required: true }), subtype: S({ required: true, max: 40 }), greenhouse_id: I(), zone_id: I(), manufacturer: S(), model: S(), serial_no: S(), protocol: E(PROTOCOLS, { required: true }), address: S(), register_map: S({ max: 4000 }), ip_address: S(), install_date: D(), calibration_due: D(), pos_x: N(), pos_y: N(), pos_z: N(), is_critical: B(), valid_ranges: S({ max: 4000 }) },
    beforeSave: function (d, req, ex) {
      const protocol = d.protocol !== undefined ? d.protocol : ex && ex.protocol;
      const map = d.register_map !== undefined ? d.register_map : ex && ex.register_map;
      try { validateDevice(protocol, map); } catch (e) { throw bad('register_map: ' + e.message); }
      if (d.valid_ranges !== undefined && d.valid_ranges !== null && String(d.valid_ranges).trim() !== '') {
        try { d.valid_ranges = JSON.stringify(catalogs.parseRanges(String(d.valid_ranges), 'valid_ranges')); } catch (e) { throw bad(e.message, { field: 'valid_ranges' }); }
      } else if (d.valid_ranges !== undefined) d.valid_ranges = null;
    },
    afterSave: async function () { require('../cps/engine').invalidateRanges(); }
  },
  automation_rules: {
    table: 'automation_rules', perm: 'climate', filters: { greenhouse_id: 't.greenhouse_id' }, order: 't.priority, t.id',
    fields: { greenhouse_id: I({ required: true }), name: S({ required: true }), metric: E(require('../cps/control').RULE_METRICS, { required: true }), operator: E(['>', '<'], { required: true }), threshold: N({ required: true }), hysteresis: N({ min: 0 }), target_subtype: E(['ventilation_fan', 'heater', 'cooling_pad', 'roof_vent', 'shade_curtain', 'grow_light', 'dehumidifier', 'circulation_fan', 'co2_doser'], { required: true }), command: E(['on', 'off', 'open', 'close', 'set'], { required: true }), command_value: S({ max: 40 }), enabled: B(), priority: I(), track_target: E(Object.keys(require('../cps/control').TRACKABLE)), track_offset: N({ min: -2000, max: 2000 }) },
    beforeSave: function (d, req, ex) {
      const tt = d.track_target !== undefined ? d.track_target : ex && ex.track_target; const m = d.metric !== undefined ? d.metric : ex && ex.metric;
      const TR = require('../cps/control').TRACKABLE;
      if (tt && TR[tt] !== m) throw bad('track_target must match the metric (temperature: temp_min/temp_max, humidity: hum_min/hum_max, co2: co2_min/co2_max, light: light_max)', { field: 'track_target' });
      const off = d.track_offset !== undefined ? Number(d.track_offset) : ex ? Number(ex.track_offset) : 0;
      if (tt && TR[tt] !== 'co2' && TR[tt] !== 'light' && Math.abs(off) > 20) throw bad('track_offset must be between -20 and 20 for temperature and humidity', { field: 'track_offset' });
    }
  },
  alarm_rules: {
    table: 'alarm_rules', perm: 'alarms', filters: { greenhouse_id: 't.greenhouse_id', level: 't.level' }, order: 't.id',
    select: 'SELECT t.*, g.code AS greenhouse_code FROM alarm_rules t LEFT JOIN greenhouses g ON g.id=t.greenhouse_id',
    fields: { greenhouse_id: I(), metric: S({ required: true, max: 30 }), operator: E(['>', '<'], { required: true }), threshold: N({ required: true }), level: E(['critical', 'major', 'minor'], { required: true }), message_en: S({ required: true, max: 150 }), message_zh: S({ max: 150 }), enabled: B() }
  },
  irrigation_plans: {
    table: 'irrigation_plans', perm: 'irrigation', filters: { greenhouse_id: 't.greenhouse_id' }, order: 't.start_time',
    select: 'SELECT t.*, g.code AS greenhouse_code, z.code AS zone_code FROM irrigation_plans t STRAIGHT_JOIN greenhouses g ON g.id=t.greenhouse_id STRAIGHT_JOIN zones z ON z.id=t.zone_id',
    fields: { greenhouse_id: I({ required: true }), zone_id: I({ required: true }), crop_label: S(), start_time: { type: 'time', required: true }, duration_min: I({ required: true, min: 1 }), flow_l_per_min: N({ min: 0.1 }), nutrient_a_l: N({ min: 0 }), nutrient_b_l: N({ min: 0 }), enabled: B() },
    beforeSave: function (d) { if (d.duration_min !== undefined && d.duration_min > 240) throw bad('duration_min cannot exceed 240 (irrigation timeout protection)'); }
  },
  maintenance_orders: {
    table: 'maintenance_orders', perm: 'maintenance', search: ['t.wo_no', 't.issue', 'd.name', 'd.code'], filters: { status: 't.status', mtype: 't.mtype', priority: 't.priority' },
    select: 'SELECT t.*, d.code AS device_code, d.name AS device_name, e.name AS technician_name FROM maintenance_orders t STRAIGHT_JOIN devices d ON d.id=t.device_id LEFT JOIN employees e ON e.id=t.technician_id',
    fields: { wo_no: S(), device_id: I({ required: true }), issue: S({ required: true, max: 200 }), mtype: E(['PM', 'CM']), priority: E(['high', 'medium', 'low']), status: E(['open', 'in_progress', 'completed', 'cancelled']), technician_id: I(), scheduled_date: D(), downtime_hours: N({ min: 0 }), cost: N({ min: 0 }), notes: S() },
    beforeSave: async function (d, req, ex) {
      if (!ex && !d.wo_no) d.wo_no = await nextNo('maintenance_orders', 'wo_no', 'MWO-');
      if (d.status === 'in_progress' && !(ex && ex.started_at)) d.started_at = db.now();
      if (d.status === 'completed') d.completed_at = db.now();
    },
    afterSave: async function (id, d) {
      // Device state follows maintenance: in progress -> 'maintenance'; completed -> back to offline until it reports again
      const wo = await db.one('SELECT device_id, status FROM maintenance_orders WHERE id=?', [id]);
      if (!wo) return;
      if (wo.status === 'in_progress') await db.query("UPDATE devices SET status='maintenance' WHERE id=?", [wo.device_id]);
      if (wo.status === 'completed' || wo.status === 'cancelled') await db.query("UPDATE devices SET status=IF(protocol='simulated','online','offline') WHERE id=? AND status='maintenance'", [wo.device_id]);
    }
  },
  pm_plans: {
    table: 'pm_plans', perm: 'maintenance', order: 't.next_due',
    select: 'SELECT t.*, d.code AS device_code, d.name AS device_name FROM pm_plans t STRAIGHT_JOIN devices d ON d.id=t.device_id',
    fields: { device_id: I({ required: true }), task: S({ required: true }), interval_days: I({ min: 1 }), interval_hours: I({ min: 1 }), last_done: D(), next_due: D({ required: true }), enabled: B() }
  },
  calibration_records: {
    table: 'calibration_records', perm: 'maintenance', filters: { device_id: 't.device_id' }, order: 't.calibrated_at DESC',
    select: 'SELECT t.*, d.code AS device_code, d.name AS device_name FROM calibration_records t STRAIGHT_JOIN devices d ON d.id=t.device_id',
    fields: { device_id: I({ required: true }), calibrated_at: D({ required: true }), technician_id: I(), reference_value: N(), measured_value: N(), result: E(['pass', 'fail', 'adjusted'], { required: true }), next_due: D(), notes: S() },
    afterSave: async function (id, d) { if (d.next_due && d.device_id) await db.query('UPDATE devices SET calibration_due=? WHERE id=?', [d.next_due, d.device_id]); }
  },
  // SRS 3.11: training, certificates and safety records
  training_records: {
    table: 'training_records', perm: 'hr', search: ['t.course', 't.certificate_no', 'e.name'], filters: { employee_id: 't.employee_id', category: 't.category' }, order: 't.completed_on DESC',
    select: 'SELECT t.*, e.code AS employee_code, e.name AS employee_name, DATEDIFF(t.expires_on, CURDATE()) AS days_to_expiry FROM training_records t JOIN employees e ON e.id=t.employee_id',
    fields: { employee_id: I({ required: true }), course: S({ required: true, max: 150 }), category: E(['safety', 'pesticide', 'machinery', 'hygiene', 'first_aid', 'fire', 'crop', 'other'], { required: true }), provider: S({ max: 120 }), completed_on: D({ required: true }), expires_on: D(), hours: N({ min: 0 }), certificate_no: S({ max: 60 }), result: E(['passed', 'failed', 'attended']), notes: S({ max: 500 }) },
    beforeSave: function (d, req, ex) { const a = d.completed_on !== undefined ? d.completed_on : ex && ex.completed_on, b = d.expires_on !== undefined ? d.expires_on : ex && ex.expires_on; if (a && b && String(b) < String(a)) throw bad('expires_on must be after completed_on', { field: 'expires_on' }); }
  },
  safety_incidents: {
    table: 'safety_incidents', perm: 'hr', search: ['t.incident_no', 't.description'], filters: { status: 't.status', incident_type: 't.incident_type', severity: 't.severity' }, order: 't.occurred_at DESC',
    select: 'SELECT t.*, e.name AS employee_name, g.code AS greenhouse_code, u.username AS reported_by_name FROM safety_incidents t LEFT JOIN employees e ON e.id=t.employee_id LEFT JOIN greenhouses g ON g.id=t.greenhouse_id LEFT JOIN users u ON u.id=t.reported_by',
    fields: { occurred_at: DT({ required: true }), incident_type: E(['injury', 'near_miss', 'chemical_exposure', 'equipment', 'fire', 'electrical', 'ergonomic', 'other'], { required: true }), severity: E(['minor', 'moderate', 'serious', 'fatal']), greenhouse_id: I(), employee_id: I(), description: S({ required: true, max: 1000 }), immediate_action: S({ max: 1000 }), corrective_action: S({ max: 1000 }), lost_days: N({ min: 0 }), status: E(['open', 'investigating', 'closed']) },
    beforeSave: async function (d, req, ex) {
      if (!ex) { d.incident_no = await nextNo('safety_incidents', 'incident_no', 'SI-' + new Date().getFullYear() + '-'); d.reported_by = req.user.id; }
      const st = d.status !== undefined ? d.status : ex && ex.status;
      if (st === 'closed') {
        const ca = d.corrective_action !== undefined ? d.corrective_action : ex && ex.corrective_action;
        if (!ca) throw bad('A corrective action is required to close an incident', { field: 'corrective_action' });
        if (!ex || ex.status !== 'closed') d.closed_at = db.now();
      } else if (ex && ex.status === 'closed' && d.status) d.closed_at = null;
    }
  },
  // SRS 3.15: chart of accounts (journals and reports in routes/ledger.js)
  gl_accounts: {
    table: 'gl_accounts', perm: 'finance', search: ['t.code', 't.name', 't.name_zh'], filters: { acct_type: 't.acct_type' }, order: 't.code',
    fields: { code: S({ required: true, max: 20 }), name: S({ required: true, max: 120 }), name_zh: S({ max: 120 }), acct_type: E(['asset', 'liability', 'equity', 'revenue', 'expense'], { required: true }), is_active: B() },
    beforeSave: function (d, req, ex) { if (ex && ex.is_system && ((d.code !== undefined && d.code !== ex.code) || (d.acct_type !== undefined && d.acct_type !== ex.acct_type))) throw bad('System accounts keep their code and type: automatic posting uses them'); }
  },
  sync_logs: { table: 'sync_logs', perm: 'settings', readonly: true, fields: {} },
  audit_logs: { table: 'audit_logs', perm: 'settings', readonly: true, search: ['t.username', 't.entity', 't.action'], filters: { entity: 't.entity' }, fields: {} },
  security_events: { table: 'security_events', perm: 'settings', readonly: true, fields: {} }
};

const router = new Router();
Object.keys(defs).forEach(function (k) { mount(router, '/' + k.replace(/_/g, '-'), defs[k]); });

module.exports = { router: router, defs: defs, nextNo: nextNo };
