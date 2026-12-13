'use strict';
/**
 * Demo / commissioning seed for the initial Dandong (Liaoning, China) deployment.
 * - Master data (crops, profiles, devices, users) is real configuration that operators can edit.
 * - Production/quality history is DEMO data (settings.system.demo_data = true; shown in the UI).
 * - All sensor history and resource usage is produced by the simulator and stored with source='simulated'.
 * Idempotency: run on an empty database (npm run db:reset).
 */
const db = require('../src/db');
const { hashPassword } = require('../src/lib/auth');
const { GreenhouseSim, SENSOR_METRICS } = require('../src/cps/simModel');
const { attendanceHours, computePayroll } = require('../src/lib/erp');

const DAY = 86400000;
const pad = function (n) { return String(n).padStart(2, '0'); };
const dstr = function (offsetDays) { const d = new Date(Date.now() + offsetDays * DAY); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); };
const dt = function (offsetDays, hhmm) { return dstr(offsetDays) + ' ' + hhmm + ':00'; };
let rnd = 42; const rand = function () { rnd = (rnd * 16807) % 2147483647; return (rnd - 1) / 2147483646; };
async function ins(table, row) { const k = Object.keys(row); const r = await db.query('INSERT INTO ' + table + ' (' + k.join(',') + ') VALUES (' + k.map(function () { return '?'; }).join(',') + ')', k.map(function (x) { return row[x]; })); return r.insertId; }
async function bulk(table, cols, rows) { for (let i = 0; i < rows.length; i += 500) { const part = rows.slice(i, i + 500); await db.query('INSERT INTO ' + table + ' (' + cols.join(',') + ') VALUES ' + part.map(function () { return '(' + cols.map(function () { return '?'; }).join(',') + ')'; }).join(','), [].concat.apply([], part)); } }

(async function main() {
  const existing = await db.one('SELECT COUNT(*) AS n FROM users');
  if (existing.n) { console.error('[seed] database already contains data - run "npm run db:reset" to recreate'); process.exit(1); }

  // ---------- Settings ----------
  const settings = {
    'system.name': 'Greenhouse IIMS', 'system.timezone': 'Asia/Shanghai', 'system.date_format': 'YYYY-MM-DD', 'system.demo_data': 'true',
    'backup.auto': 'true', 'backup.time': '02:00', 'retention.days': '365', 'notify.alarm': 'true', 'notify.email': 'false', 'notify.system_log': 'true',
    'cost.currency': 'CNY', 'cost.electricity_per_kwh': '0.65', 'cost.heating_per_kwh': '0.45', 'cost.water_per_m3': '4.2',
    'budget.water_l_per_day': '3000', 'budget.energy_kwh_per_day': '1800', 'budget.nutrient_l_per_day': '50', 'budget.quality_target': '98',
    // Emission factor is configurable; value below is a placeholder to be replaced with the officially published regional grid factor.
    'carbon.kg_per_kwh': '0.5703',
    // ERP: VAT on agricultural products (%), overtime multiplier, employee deductions (% of gross), default payment terms (days), standard day (h)
    'erp.tax_rate': '9', 'erp.ot_multiplier': '1.5', 'erp.deduction_rate': '10.5', 'erp.terms_days': '30', 'erp.std_hours': '8',
    // Outdoor model for the simulator: cold-temperate monsoon (Dandong-like). Engineering limits must come from verified local data.
    'sim.outdoor': JSON.stringify({ mean: 8.5, amplitude: 16, coldest_doy: 15, diurnal: 5, humidity: 65, daylen_amp: 2.7, lux_winter: 35000, lux_summer: 85000, snow: true })
  };
  for (const k of Object.keys(settings)) await ins('settings', { skey: k, svalue: settings[k] });

  // ---------- Organization, site, roles, users ----------
  const org = await ins('organizations', { code: 'SFIIMS', name: 'SmartFarm IIMS', name_zh: '智慧农场 IIMS' });
  const site = await ins('sites', { org_id: org, code: 'CN-DD-01', name: 'Dandong Seedling Center', name_zh: '丹东育苗中心', country: 'China', region: 'Liaoning', location: 'Dandong', latitude: 40.1244, longitude: 124.3943, timezone: 'Asia/Shanghai', currency: 'CNY', unit_system: 'metric', climate_type: 'Cold-temperate monsoon', is_local: 1 });
  const ROLES = {
    admin: ['Administrator', '系统管理员', ['*']],
    manager: ['Production Manager', '生产经理', ['production:*', 'crops:*', 'inventory:*', 'quality:*', 'labor:*', 'greenhouse:read', 'greenhouse:write', 'devices:read', 'climate:*', 'irrigation:*', 'maintenance:*', 'alarms:*', 'reports:*', 'analytics:read', 'control:operate', 'control:mode', 'settings:read', 'users:read', 'sales:*', 'purchasing:*', 'finance:read', 'hr:read']],
    accountant: ['Accountant', '会计', require('../src/migrate').ACCOUNTANT],
    agronomist: ['Agronomist', '农艺师', ['production:read', 'crops:*', 'quality:*', 'greenhouse:read', 'devices:read', 'climate:read', 'climate:write', 'irrigation:read', 'irrigation:write', 'alarms:read', 'alarms:ack', 'reports:read', 'reports:write', 'analytics:read', 'inventory:read', 'labor:read', 'maintenance:read', 'sales:read']],
    operator: ['Operator', '操作员', ['production:read', 'production:write', 'crops:read', 'inventory:read', 'inventory:write', 'quality:read', 'quality:write', 'labor:read', 'greenhouse:read', 'devices:read', 'climate:read', 'irrigation:read', 'maintenance:read', 'alarms:read', 'alarms:ack', 'control:operate', 'reports:read', 'analytics:read']],
    technician: ['Technician', '技术员', ['production:read', 'crops:read', 'inventory:read', 'greenhouse:read', 'devices:*', 'climate:read', 'irrigation:read', 'maintenance:*', 'alarms:read', 'alarms:ack', 'control:operate', 'reports:read', 'labor:read', 'quality:read', 'analytics:read']],
    viewer: ['Viewer', '访客', ['production:read', 'crops:read', 'inventory:read', 'quality:read', 'greenhouse:read', 'devices:read', 'climate:read', 'irrigation:read', 'maintenance:read', 'alarms:read', 'reports:read', 'analytics:read', 'labor:read', 'sales:read', 'purchasing:read']]
  };
  const roleId = {};
  for (const code of Object.keys(ROLES)) {
    roleId[code] = await ins('roles', { code: code, name: ROLES[code][0], name_zh: ROLES[code][1] });
    for (const p of ROLES[code][2]) await ins('role_permissions', { role_id: roleId[code], permission: p });
  }
  const depts = {};
  for (const d of [['PRD', 'Production', '生产部'], ['TEC', 'Technical & Maintenance', '技术维修部'], ['QA', 'Quality Assurance', '质量部'], ['WH', 'Warehouse', '仓储部'], ['FIN', 'Finance & Administration', '财务行政部']]) depts[d[0]] = await ins('departments', { site_id: site, code: d[0], name: d[1], name_zh: d[2] });
  const emps = [];
  const EMP = [['E001', 'Wang Lei', 'PRD', 'Nursery supervisor', 'sowing,irrigation,hardening', 32], ['E002', 'Li Na', 'PRD', 'Operator', 'sowing,tray handling', 24], ['E003', 'Zhang Wei', 'PRD', 'Operator', 'irrigation,fertigation', 24], ['E004', 'Liu Yang', 'TEC', 'Technician', 'PLC,electrical,pumps', 35], ['E005', 'Chen Jing', 'QA', 'QA inspector', 'germination test,inspection', 30], ['E006', 'Zhao Min', 'WH', 'Storekeeper', 'inventory', 22], ['E007', 'Sun Hao', 'PRD', 'Operator', 'harvest,dispatch', 24], ['E008', 'Zhou Qiang', 'TEC', 'Technician', 'HVAC,calibration', 35], ['E009', 'Ma Li', 'FIN', 'Accountant', 'bookkeeping,payroll', 30]];
  for (const e of EMP) emps.push(await ins('employees', { code: e[0], name: e[1], department_id: depts[e[2]], job_title: e[3], skills: e[4], hourly_rate: e[5] }));
  const DEFAULT_PW = 'Admin@2025';
  const users = [['admin', 'Administrator', 'admin', null], ['manager', 'Wang Lei', 'manager', emps[0]], ['agronomist', 'Chen Jing', 'agronomist', emps[4]], ['operator', 'Li Na', 'operator', emps[1]], ['technician', 'Liu Yang', 'technician', emps[3]], ['accountant', 'Ma Li', 'accountant', emps[8]], ['viewer', 'Guest Viewer', 'viewer', null]];
  for (const u of users) await ins('users', { username: u[0], password_hash: await hashPassword(DEFAULT_PW), display_name: u[1], role_id: roleId[u[2]], site_id: site, employee_id: u[3], language: 'en' });

  // ---------- Crops ----------
  const CROPS = [
    ['CR-001', 'Rice', '水稻', 'rice', 20, 28, 70, 90, 10000, 30000, 0.8, 1.6, '1-3 times/day', 20, 35, 'Soak 48-72 h at 15-20 °C; pre-germinate at 30-32 °C until radicle 1-2 mm', 'Tray nursery (machine transplanting)', 'Seedlings 3-4 leaves, height 12-18 cm, root mat formed'],
    ['CR-002', 'Tomato', '番茄', 'vegetables', 18, 27, 60, 80, 20000, 50000, 2.0, 3.5, '2-6 times/day', 90, 150, 'Germinate at 25-28 °C', 'Substrate / drip fertigation', 'Full colour, firm fruit'],
    ['CR-003', 'Cucumber', '黄瓜', 'vegetables', 20, 30, 70, 90, 20000, 50000, 1.8, 2.8, '3-8 times/day', 60, 90, 'Germinate at 25-30 °C', 'Substrate / drip fertigation', 'Fruit length 25-35 cm'],
    ['CR-004', 'Lettuce', '生菜', 'vegetables', 15, 22, 60, 75, 12000, 30000, 0.8, 1.5, '1-3 times/day', 35, 50, 'Germinate at 15-20 °C, light-dependent', 'NFT / trays', 'Head weight 200-300 g'],
    ['CR-005', 'Pepper', '辣椒', 'vegetables', 20, 28, 60, 75, 20000, 50000, 2.0, 3.0, '2-5 times/day', 90, 140, 'Germinate at 25-30 °C', 'Substrate / drip fertigation', 'Full size, firm'],
    ['CR-006', 'Strawberry', '草莓', 'fruits', 15, 25, 60, 75, 15000, 40000, 1.0, 1.8, '2-4 times/day', 90, 120, 'Runner propagation', 'Elevated troughs', '80% colour'],
    ['CR-007', 'Melon', '甜瓜', 'fruits', 22, 30, 60, 75, 25000, 55000, 1.8, 2.6, '2-5 times/day', 80, 110, 'Germinate at 28-30 °C', 'Substrate', 'Brix >= 12'],
    ['CR-008', 'Rose', '玫瑰', 'flowers', 16, 26, 60, 80, 20000, 45000, 1.2, 2.0, '2-4 times/day', 45, 60, 'Cuttings', 'Substrate', 'Bud stage'],
    ['CR-009', 'Chrysanthemum', '菊花', 'flowers', 16, 24, 60, 80, 15000, 40000, 1.2, 2.0, '2-4 times/day', 90, 120, 'Cuttings; short-day control', 'Beds', 'Flower opening 1/3'],
    ['CR-010', 'Vegetable Seedlings', '蔬菜苗', 'seedlings', 18, 26, 65, 85, 10000, 30000, 0.8, 1.5, '1-3 times/day', 25, 40, 'Germinate at 25 °C', 'Plug trays', '4-5 true leaves'],
    ['CR-011', 'Flower Seedlings', '花卉苗', 'seedlings', 18, 24, 65, 85, 10000, 30000, 0.8, 1.4, '1-3 times/day', 30, 50, 'Germinate at 20-22 °C', 'Plug trays', 'Root ball formed'],
    ['CR-012', 'Microgreens', '芽苗菜', 'others', 18, 24, 60, 80, 5000, 20000, 0.5, 1.0, '2 times/day', 7, 14, 'Soak 4-8 h', 'Trays', 'Cotyledons open']
  ];
  const crop = {};
  for (const c of CROPS) crop[c[0]] = await ins('crops', { code: c[0], name_en: c[1], name_zh: c[2], category: c[3], temp_min: c[4], temp_max: c[5], hum_min: c[6], hum_max: c[7], light_min: c[8], light_max: c[9], ec_min: c[10], ec_max: c[11], irrigation_per_day: c[12], cycle_days_min: c[13], cycle_days_max: c[14], germination_requirements: c[15], production_method: c[16], harvest_conditions: c[17] });
  const STAGES = { 'CR-001': [['Sowing', '播种', 0, 1, 28, 32], ['Germination', '出苗', 1, 3, 28, 32], ['Seedling', '幼苗', 3, 10, 22, 28], ['Growing', '生长', 10, 20, 20, 26], ['Hardening', '炼苗', 20, 35, 15, 24]],
    'CR-002': [['Germination', '发芽', 0, 7, 25, 28], ['Seedling', '育苗', 7, 35, 20, 25], ['Vegetative', '营养生长', 35, 60, 18, 27], ['Fruiting', '结果', 60, 150, 18, 27]],
    'CR-003': [['Germination', '发芽', 0, 5, 25, 30], ['Seedling', '育苗', 5, 25, 20, 28], ['Vegetative', '营养生长', 25, 45, 20, 30], ['Fruiting', '结果', 45, 90, 20, 30]],
    'CR-004': [['Germination', '发芽', 0, 5, 15, 20], ['Seedling', '育苗', 5, 20, 15, 22], ['Heading', '结球', 20, 50, 15, 22]],
    'CR-005': [['Germination', '发芽', 0, 10, 25, 30], ['Seedling', '育苗', 10, 50, 20, 28], ['Fruiting', '结果', 50, 140, 20, 28]] };
  for (const code of Object.keys(STAGES)) { let i = 1; for (const s of STAGES[code]) await ins('growth_stages', { crop_id: crop[code], seq: i++, name: s[0], name_zh: s[1], day_start: s[2], day_end: s[3], temp_min: s[4], temp_max: s[5] }); }

  // ---------- Suppliers & varieties ----------
  const sup = {};
  for (const s of [['SUP-001', 'Liaoning Seed Co.', 'seeds', 'Zhang Hua', '+86 415 000 0001', 'China', 4.6], ['SUP-002', 'Northeast Agri Materials', 'materials', 'Li Ming', '+86 415 000 0002', 'China', 4.3], ['SUP-003', 'GreenTech Nutrients', 'materials', 'Wu Fang', '+86 24 000 0003', 'China', 4.1], ['SUP-004', 'Global Seeds Ltd.', 'seeds', 'J. Miller', '+31 20 000 0004', 'Netherlands', 4.8], ['SUP-005', 'AutoGrow Equipment', 'equipment', 'Huang Bo', '+86 21 000 0005', 'China', 4.0]]) sup[s[0]] = await ins('suppliers', { code: s[0], name: s[1], supplier_type: s[2], contact: s[3], phone: s[4], country: s[5], quality_rating: s[6] });
  const VAR = [['V-RICE-DD36', 'CR-001', 'Dongdao 36', '东稻36', 'SUP-001', '58x28 cm, 448 holes', 120, 85], ['V-RICE-LJ31', 'CR-001', 'Longjing 31', '龙粳31', 'SUP-001', '58x28 cm, 448 holes', 110, 85], ['V-RICE-LJ43', 'CR-001', 'Longjiao 43', '龙交43', 'SUP-001', '58x28 cm, 448 holes', 115, 85], ['V-RICE-YJ', 'CR-001', 'Yanjing 456', '盐粳456', 'SUP-001', '58x28 cm', 120, 85], ['V-RICE-ST', 'CR-001', 'Shendao 47', '沈稻47', 'SUP-001', '58x28 cm', 118, 85], ['V-RICE-KY', 'CR-001', 'Kenyu 88', '垦育88', 'SUP-001', '58x28 cm', 120, 85],
    ['V-TOM-CH', 'CR-002', 'Cherry', '樱桃番茄', 'SUP-004', '72-cell', 0.3, 90], ['V-TOM-RS', 'CR-002', 'Red Star', '红星', 'SUP-004', '72-cell', 0.3, 90], ['V-CUC-JY', 'CR-003', 'Jinyou', '津优', 'SUP-001', '50-cell', 0.5, 90], ['V-LET-GC', 'CR-004', 'Green Crisp', '绿脆', 'SUP-004', '128-cell', 0.2, 85], ['V-LET-RO', 'CR-004', 'Romaine', '罗马生菜', 'SUP-004', '128-cell', 0.2, 85], ['V-PEP-S200', 'CR-005', 'Star 200', '星200', 'SUP-004', '72-cell', 0.3, 85], ['V-PEP-LJ31', 'CR-005', 'Longjiao 31', '龙椒31', 'SUP-001', '72-cell', 0.3, 85], ['V-STR-HY', 'CR-006', 'Hongyan', '红颜', 'SUP-001', 'troughs', null, null]];
  const v = {};
  for (const x of VAR) v[x[0]] = await ins('varieties', { code: x[0], crop_id: crop[x[1]], name: x[2], name_zh: x[3], supplier_id: sup[x[4]], tray_spec: x[5], seed_rate_g_per_tray: x[6], germination_rate_min: x[7] });

  // ---------- Climate profiles (configurable; Dandong profiles flagged unverified until agronomic validation) ----------
  const NOTE = 'Initial values for commissioning only. Engineering limits must be confirmed with verified local climate data, greenhouse specifications and agronomic testing.';
  const prof = {};
  for (const p of [['DD-WINTER', 'Dandong - Winter (rice nursery prep)', '丹东-冬季', 'winter', 18, 26, 60, 80, 400, 900, 8], ['DD-SPRING', 'Dandong - Spring rice nursery', '丹东-春季水稻育秧', 'spring', 20, 28, 70, 90, 400, 800, 10], ['DD-SUMMER', 'Dandong - Summer', '丹东-夏季', 'summer', 22, 30, 60, 85, 400, 800, 10], ['DD-AUTUMN', 'Dandong - Autumn', '丹东-秋季', 'autumn', 18, 26, 60, 80, 400, 800, 8], ['GEN-LEAFY', 'Generic - Leafy vegetables', '通用-叶菜', 'all', 15, 22, 60, 75, 400, 1000, 5]])
    prof[p[0]] = await ins('climate_profiles', { code: p[0], name: p[1], name_zh: p[2], country: p[0].indexOf('DD') === 0 ? 'China' : null, location: p[0].indexOf('DD') === 0 ? 'Dandong, Liaoning' : null, climate_type: p[0].indexOf('DD') === 0 ? 'Cold-temperate monsoon' : null, structure_type: 'multi-span glass', season: p[3], temp_min: p[4], temp_max: p[5], hum_min: p[6], hum_max: p[7], co2_min: p[8], co2_max: p[9], light_min: 20000, light_max: 40000, frost_protect_temp: p[10], notes: NOTE, is_verified: 0 });

  // ---------- Greenhouses & zones ----------
  const GH = [['GH-01', 'Greenhouse 1', '1号温室', 'DD-WINTER'], ['GH-02', 'Greenhouse 2', '2号温室', 'DD-WINTER'], ['GH-03', 'Greenhouse 3', '3号温室', 'GEN-LEAFY'], ['GH-04', 'Greenhouse 4', '4号温室', 'DD-WINTER']];
  const gh = {}; const zone = {};
  for (const g of GH) {
    gh[g[0]] = await ins('greenhouses', { site_id: site, code: g[0], name: g[1], name_zh: g[2], structure_type: 'multi-span glass', length_m: 80, width_m: 40, height_m: 6, area_m2: 3200, climate_profile_id: prof[g[3]], snow_load_limit_kpa: 0.5, control_mode: 'auto', irrigation_mode: 'auto' });
    for (const z of [['Z1', 'Zone 1', 'production', 1200], ['Z2', 'Zone 2', 'production', 1000], ['Z3', 'Zone 3 (Nursery)', 'nursery', 800], ['CR', 'Control Room', 'equipment', 0], ['IRR', 'Irrigation Station', 'irrigation', 0]]) zone[g[0] + '/' + z[0]] = await ins('zones', { greenhouse_id: gh[g[0]], code: z[0], name: z[1], zone_type: z[2], area_m2: z[3] });
  }

  // ---------- Devices (simulated protocol until physical hardware is commissioned) ----------
  const DEV = [
    // code suffix, name, type, subtype, zone, x, y, z, critical
    ['TH-1', 'Temp & Humidity Sensor Z1', 'sensor', 'temp_humidity', 'Z1', 20, 10, 2, 1], ['TH-2', 'Temp & Humidity Sensor Z2', 'sensor', 'temp_humidity', 'Z2', 50, 30, 2, 1],
    ['CO2-1', 'CO₂ Sensor', 'sensor', 'co2', 'Z1', 30, 20, 2, 0], ['LUX-1', 'Light Sensor', 'sensor', 'light', 'Z1', 40, 20, 5.5, 0],
    ['SM-1', 'Soil Moisture Sensor Z1', 'sensor', 'soil_moisture', 'Z1', 15, 15, 0.2, 0], ['SM-2', 'Soil Moisture Sensor Z2', 'sensor', 'soil_moisture', 'Z2', 55, 25, 0.2, 0],
    ['RT-1', 'Root-zone Temp Sensor', 'sensor', 'root_temp', 'Z3', 70, 10, 0.2, 0],
    ['WL-1', 'Water Tank Level', 'sensor', 'water_level', 'IRR', 78, 36, 1, 1], ['NA-1', 'Nutrient Tank A Level', 'sensor', 'nutrient_level_a', 'IRR', 76, 38, 1, 0], ['NB-1', 'Nutrient Tank B Level', 'sensor', 'nutrient_level_b', 'IRR', 74, 38, 1, 0],
    ['FL-1', 'Irrigation Flow Meter', 'sensor', 'flow', 'IRR', 77, 34, 0.5, 1], ['PR-1', 'Irrigation Pressure Sensor', 'sensor', 'pressure', 'IRR', 77, 32, 0.5, 1], ['PM-1', 'Power Meter', 'meter', 'power_meter', 'CR', 2, 2, 1.5, 0],
    ['FAN-1', 'Ventilation Fan V-01', 'actuator', 'ventilation_fan', 'Z1', 0, 10, 3, 0], ['FAN-2', 'Ventilation Fan V-02', 'actuator', 'ventilation_fan', 'Z2', 0, 30, 3, 0], ['CF-1', 'Circulation Fan', 'actuator', 'circulation_fan', 'Z1', 40, 20, 4, 0],
    ['RV-1', 'Roof Window', 'actuator', 'roof_vent', 'Z1', 40, 20, 6, 0], ['SC-1', 'Shade Curtain', 'actuator', 'shade_curtain', 'Z1', 40, 20, 5.8, 0],
    ['HT-1', 'Heating System', 'actuator', 'heater', 'CR', 5, 5, 0.5, 1], ['CP-1', 'Cooling Pad', 'actuator', 'cooling_pad', 'Z2', 80, 20, 1.5, 0], ['GL-1', 'Grow Light L-01', 'actuator', 'grow_light', 'Z3', 70, 20, 5, 0],
    ['DH-1', 'Dehumidifier', 'actuator', 'dehumidifier', 'Z2', 60, 35, 1, 0], ['CD-1', 'CO₂ Doser', 'actuator', 'co2_doser', 'Z1', 30, 22, 1, 0],
    ['PUMP-1', 'Irrigation Pump P1', 'pump', 'irrigation_pump', 'IRR', 78, 30, 0.3, 1], ['FP-1', 'Fertigation Pump NP-01', 'pump', 'fertigation_pump', 'IRR', 75, 30, 0.3, 0],
    ['VZ1', 'Zone Valve Z1', 'actuator', 'valve', 'Z1', 20, 2, 0.3, 0], ['VZ2', 'Zone Valve Z2', 'actuator', 'valve', 'Z2', 50, 2, 0.3, 0], ['VZ3', 'Zone Valve Z3', 'actuator', 'valve', 'Z3', 70, 2, 0.3, 0],
    ['PLC', 'Main PLC Controller', 'controller', 'plc', 'CR', 3, 3, 1.5, 1], ['ESP32', 'Zone Controller (ESP32)', 'controller', 'esp32', 'Z2', 50, 38, 1.5, 0], ['CAM-1', 'Inspection Camera', 'camera', 'camera', 'Z1', 40, 0, 5, 0]
  ];
  const devId = {};
  let n = 0;
  for (const g of GH) {
    const gcode = g[0], gnum = gcode.slice(3);
    for (const d of DEV) {
      if (gcode !== 'GH-01' && (d[0] === 'CAM-1' || d[0] === 'RT-1')) continue;
      n++;
      const code = 'DEV-' + d[0] + '-' + gnum;
      devId[gcode + '/' + d[0]] = await ins('devices', { code: code, name: d[1], device_type: d[2], subtype: d[3], greenhouse_id: gh[gcode], zone_id: zone[gcode + '/' + d[4]], manufacturer: d[3] === 'plc' ? 'Siemens (S7-1200 class)' : d[3] === 'esp32' ? 'Espressif' : 'Generic', model: d[3] === 'plc' ? 'CPU 1214C' : d[3] === 'esp32' ? 'ESP32-WROOM-32' : null, protocol: 'simulated', ip_address: d[2] === 'controller' ? '192.168.10.' + (10 + n) : null, status: 'online', state: d[2] === 'sensor' || d[2] === 'meter' || d[2] === 'controller' || d[2] === 'camera' ? null : (d[3] === 'roof_vent' || d[3] === 'valve' ? 'closed' : d[3] === 'shade_curtain' ? '30' : 'off'), install_date: '2024-11-15', calibration_due: d[2] === 'sensor' ? dstr(20 + Math.floor(rand() * 90)) : null, pos_x: d[5], pos_y: d[6], pos_z: d[7], is_critical: d[8], operating_hours: Math.round(rand() * 3000) });
    }
  }
  // site-level weather & snow-load sensors on GH-01
  devId['WS'] = await ins('devices', { code: 'DEV-WS-01', name: 'Outdoor Weather Station', device_type: 'sensor', subtype: 'weather_station', greenhouse_id: gh['GH-01'], zone_id: zone['GH-01/CR'], protocol: 'simulated', status: 'online', pos_x: -5, pos_y: -5, pos_z: 7 });
  devId['SNOW'] = await ins('devices', { code: 'DEV-SNOW-01', name: 'Roof Snow-load Sensor', device_type: 'sensor', subtype: 'snow_load', greenhouse_id: gh['GH-01'], zone_id: zone['GH-01/Z1'], protocol: 'simulated', status: 'online', pos_x: 40, pos_y: 20, pos_z: 6.5, is_critical: 1 });

  // ---------- Automation & alarm rules ----------
  for (const g of GH) {
    const id = gh[g[0]];
    for (const r of [['If Temp > 26 °C → Ventilation ON', 'temperature', '>', 26, 0.8, 'ventilation_fan', 'on'], ['If Temp > 27 °C → Open roof window', 'temperature', '>', 27, 0.8, 'roof_vent', 'open'], ['If Temp < 18 °C → Heating ON', 'temperature', '<', 18, 1.0, 'heater', 'on'], ['If Humidity > 80 % → Dehumidify ON', 'humidity', '>', 80, 3, 'dehumidifier', 'on'], ['If Humidity > 85 % → Ventilation ON', 'humidity', '>', 85, 3, 'ventilation_fan', 'on'], ['If Light < 12,000 lx → Grow light ON', 'light', '<', 12000, 3000, 'grow_light', 'on'], ['If CO₂ < 400 ppm → CO₂ dosing ON', 'co2', '<', 400, 60, 'co2_doser', 'on']])
      await ins('automation_rules', { greenhouse_id: id, name: r[0], metric: r[1], operator: r[2], threshold: r[3], hysteresis: r[4], target_subtype: r[5], command: r[6] });
  }
  for (const a of [['temperature', '<', 12, 'critical', 'Temperature too low', '温度过低'], ['temperature', '>', 32, 'critical', 'Temperature too high', '温度过高'], ['temperature', '<', 16, 'major', 'Temperature below setpoint', '温度低于设定值'], ['humidity', '>', 92, 'major', 'Humidity too high', '湿度过高'], ['co2', '<', 330, 'major', 'CO₂ below setpoint', 'CO₂低于设定值'], ['tank_level', '<', 20, 'major', 'Water level low', '水位过低'], ['nutrient_a_level', '<', 15, 'minor', 'Nutrient tank A low', '营养液A罐液位低'], ['soil_moisture', '<', 18, 'minor', 'Growing-media moisture low', '基质湿度过低'], ['snow_load', '>', 0.4, 'critical', 'Roof snow load approaching limit', '屋面雪荷载接近上限']])
    await ins('alarm_rules', { metric: a[0], operator: a[1], threshold: a[2], level: a[3], message_en: a[4], message_zh: a[5] });

  // ---------- Irrigation plans ----------
  for (const g of GH) {
    const crops = { 'GH-01': 'Rice (Dongdao 36)', 'GH-02': 'Tomato (Cherry)', 'GH-03': 'Lettuce (Green Crisp)', 'GH-04': 'Cucumber (Jinyou)' };
    for (const p of [['06:00', 'Z1', 30, 1.0, 0], ['10:00', 'Z2', 40, 1.5, 1.0], ['14:00', 'Z2', 30, 1.5, 1.0], ['18:00', 'Z3', 40, 1.0, 1.0]])
      await ins('irrigation_plans', { greenhouse_id: gh[g[0]], zone_id: zone[g[0] + '/' + p[1]], crop_label: crops[g[0]], start_time: p[0] + ':00', duration_min: p[2], nutrient_a_l: p[3], nutrient_b_l: p[4], flow_l_per_min: 20 });
  }

  // ---------- Materials ----------
  const cat = {};
  for (const c of [['SEEDS', 'Seeds', '种子'], ['MEDIA', 'Growing Media', '基质'], ['FERT', 'Fertilizers & Nutrients', '肥料与营养液'], ['TRAYS', 'Trays & Containers', '穴盘与容器'], ['CHEM', 'Chemicals', '化学品'], ['PARTS', 'Spare Parts', '备件'], ['PACK', 'Packaging', '包装材料'], ['OTHER', 'Others', '其他']]) cat[c[0]] = await ins('material_categories', { code: c[0], name: c[1], name_zh: c[2] });
  const MAT = [['MT-0001', 'Rice Seed (Dongdao 36)', '水稻种子（东稻36）', 'SEEDS', 'kg', 1200, 500, 12, 'SUP-001', null], ['MT-0002', 'Growing Media (Peat)', '育苗基质（泥炭）', 'MEDIA', 'bag', 180, 200, 38, 'SUP-002', 12], ['MT-0003', 'Nutrient Solution A', '营养液A', 'FERT', 'L', 30, 100, 9.5, 'SUP-003', null], ['MT-0004', 'Seedling Tray (128-cell)', '育苗盘（128穴）', 'TRAYS', 'pcs', 80, 100, 3.2, 'SUP-002', 18], ['MT-0005', 'Disinfectant (Agricultural)', '农用消毒剂', 'CHEM', 'L', 5, 20, 45, 'SUP-003', null],
    ['MT-0006', 'Rice Seed (Longjing 31)', '水稻种子（龙粳31）', 'SEEDS', 'kg', 800, 300, 11.5, 'SUP-001', null], ['MT-0007', 'Tomato Seed (Cherry)', '番茄种子（樱桃）', 'SEEDS', 'g', 900, 200, 1.8, 'SUP-004', 240], ['MT-0008', 'Nutrient Solution B', '营养液B', 'FERT', 'L', 140, 100, 9.8, 'SUP-003', null], ['MT-0009', 'NPK 15-15-15', '复合肥 15-15-15', 'FERT', 'kg', 650, 200, 4.6, 'SUP-003', null], ['MT-0010', 'Rice Seedling Tray (448-hole)', '水稻秧盘（448孔）', 'TRAYS', 'pcs', 24000, 5000, 1.1, 'SUP-002', null],
    ['MT-0011', 'Nursery Soil Mix', '育秧营养土', 'MEDIA', 'bag', 900, 300, 22, 'SUP-002', null], ['MT-0012', 'Pump Seal Kit', '水泵密封件', 'PARTS', 'set', 6, 2, 180, 'SUP-005', null], ['MT-0013', 'Fan Belt', '风机皮带', 'PARTS', 'pcs', 10, 4, 65, 'SUP-005', null], ['MT-0014', 'Solenoid Valve DN25', '电磁阀 DN25', 'PARTS', 'pcs', 3, 4, 260, 'SUP-005', null], ['MT-0015', 'Seedling Shipping Box', '秧苗运输箱', 'PACK', 'pcs', 1500, 500, 2.5, 'SUP-002', null], ['MT-0016', 'Fungicide (Hymexazol)', '杀菌剂（恶霉灵）', 'CHEM', 'kg', 25, 10, 85, 'SUP-003', 200], ['MT-0017', 'Lettuce Seed (Green Crisp)', '生菜种子（绿脆）', 'SEEDS', 'g', 600, 150, 1.2, 'SUP-004', 300], ['MT-0018', 'Cucumber Seed (Jinyou)', '黄瓜种子（津优）', 'SEEDS', 'g', 450, 100, 2.2, 'SUP-001', 280]];
  const mat = {};
  for (const m of MAT) mat[m[0]] = await ins('materials', { code: m[0], name: m[1], name_zh: m[2], category_id: cat[m[3]], unit: m[4], current_stock: m[5], min_stock: m[6], unit_cost: m[7], supplier_id: sup[m[8]], expiry_date: m[9] === null ? null : dstr(m[9]), storage_location: 'WH-A' });

  // ---------- Production orders, batches, tasks, inspections (DEMO history) ----------
  const ORD = [
    // crop, variety, gh, zone, qty, unit, start offset, end offset, status, completed fraction
    ['CR-001', 'V-RICE-DD36', 'GH-01', 'Z1', 17280, 'trays', -6, 23, 'in_progress', 0.72], ['CR-002', 'V-TOM-RS', 'GH-02', 'Z1', 8640, 'plants', -8, 48, 'planned', 0], ['CR-001', 'V-RICE-LJ31', 'GH-03', 'Z2', 12960, 'trays', -11, 19, 'in_progress', 0.55],
    ['CR-004', 'V-LET-GC', 'GH-04', 'Z1', 6400, 'plants', -16, 15, 'completed', 1], ['CR-005', 'V-PEP-S200', 'GH-02', 'Z2', 5120, 'plants', -14, 34, 'delayed', 0.35], ['CR-003', 'V-CUC-JY', 'GH-04', 'Z2', 1560, 'trays', -4, 5, 'in_progress', 0.48],
    ['CR-001', 'V-RICE-DD36', 'GH-01', 'Z2', 4800, 'trays', -40, -12, 'completed', 1], ['CR-001', 'V-RICE-LJ31', 'GH-03', 'Z1', 4200, 'trays', -52, -22, 'completed', 1], ['CR-004', 'V-LET-RO', 'GH-03', 'Z3', 1420, 'trays', -45, -10, 'completed', 1], ['CR-003', 'V-CUC-JY', 'GH-04', 'Z3', 1300, 'trays', -38, -8, 'completed', 1], ['CR-002', 'V-TOM-CH', 'GH-02', 'Z3', 2280, 'trays', -30, -3, 'completed', 1],
    ['CR-001', 'V-RICE-DD36', 'GH-01', 'Z3', 3600, 'trays', 2, 32, 'planned', 0], ['CR-004', 'V-LET-GC', 'GH-04', 'Z1', 1800, 'trays', 3, 35, 'planned', 0], ['CR-002', 'V-TOM-RS', 'GH-02', 'Z1', 2000, 'trays', 4, 40, 'planned', 0], ['CR-001', 'V-RICE-LJ31', 'GH-03', 'Z2', 3000, 'trays', 5, 35, 'planned', 0], ['CR-005', 'V-PEP-S200', 'GH-02', 'Z2', 1410, 'trays', 6, 50, 'planned', 0]
  ];
  const orders = []; let ordNo = 10;
  const yr = new Date().getFullYear();
  for (const o of ORD) {
    ordNo++;
    const id = await ins('production_orders', { order_no: 'PO-' + yr + '-' + String(ordNo).padStart(4, '0'), crop_id: crop[o[0]], variety_id: v[o[1]], greenhouse_id: gh[o[2]], zone_id: zone[o[2] + '/' + o[3]], quantity: o[4], unit: o[5], completed_qty: Math.round(o[4] * o[9]), plan_start: dstr(o[6]), plan_end: dstr(o[7]), status: o[8], actual_start: o[6] <= 0 && o[8] !== 'planned' ? dt(o[6], '08:00') : null, actual_end: o[8] === 'completed' ? dt(Math.min(o[7], 0), '17:00') : null, priority: 'normal', created_by: 1 });
    orders.push({ id: id, o: o });
  }
  let batchSeq = 0;
  const batches = [];
  for (const ord of orders) {
    const o = ord.o;
    if (o[8] === 'planned' && o[6] > 0) continue;
    batchSeq++;
    const start = dstr(o[6]); const ym = start.replace(/-/g, '').slice(0, 6);
    const done = o[8] === 'completed';
    const area = o[5] === 'trays' ? Math.round(o[4] * 0.16) : Math.round(o[4] * 0.25);
    const ypa = done ? (o[0] === 'CR-001' ? 3.2 + rand() * 0.9 : 3.6 + rand() * 0.8) : null;
    const seedMat = { 'CR-001': o[1] === 'V-RICE-LJ31' ? 'MT-0006' : 'MT-0001', 'CR-002': 'MT-0007', 'CR-003': 'MT-0018', 'CR-004': 'MT-0017', 'CR-005': 'MT-0007' }[o[0]];
    const bid = await ins('batches', { batch_no: 'BN-' + ym + '-' + String(batchSeq).padStart(3, '0'), production_order_id: ord.id, crop_id: crop[o[0]], variety_id: v[o[1]], greenhouse_id: gh[o[2]], zone_id: zone[o[2] + '/' + o[3]], seed_material_id: mat[seedMat], seed_lot: 'S-' + ym + '-' + String(batchSeq).padStart(3, '0'), supplier_id: o[0] === 'CR-001' || o[0] === 'CR-003' ? sup['SUP-001'] : sup['SUP-004'], start_date: start, harvest_date: done ? dstr(Math.min(o[7], -1)) : dstr(o[7]), quantity: o[4], unit: o[5], area_m2: area, yield_kg: done ? Math.round(area * ypa) : null, quality_grade: done ? 'A' : null, status: o[8] === 'completed' ? 'completed' : o[8] === 'delayed' ? 'on_hold' : 'in_progress', dispatch_destination: done ? 'Field Station ' + (1 + batchSeq % 3) + ', Donggang' : null, dispatched_at: done ? dt(Math.min(o[7], -1) + 1 > 0 ? 0 : Math.min(o[7], -1) + 1, '07:30') : null });
    batches.push({ id: bid, o: o, done: done, ord: ord.id, start: o[6], end: Math.min(o[7], -1), seedMat: seedMat });
    const stages = [['seeds', o[6], 'Seed lot received & registered'], ['inspection', o[6], 'Seed germination test'], ['soaking', o[6], 'Seed soaking 48 h'], ['tray_filling', o[6] + 1, 'Tray filling with nursery soil'], ['sowing', o[6] + 1, 'Automatic sowing line'], ['growing', o[6] + 3, 'Moved to nursery zone']];
    if (done) stages.push(['quality', Math.min(o[7], -1), 'Final seedling inspection passed'], ['harvest', Math.min(o[7], -1), 'Harvest'], ['dispatch', Math.min(o[7], -1) + 1 > 0 ? 0 : Math.min(o[7], -1) + 1, 'Tray dispatch']);
    for (const s of stages) if (s[1] <= 0) await ins('batch_events', { batch_id: bid, stage: s[0], description: s[2], employee_id: emps[s[0] === 'quality' || s[0] === 'inspection' ? 4 : 1], occurred_at: dt(s[1], s[0] === 'dispatch' ? '07:30' : '09:00') });
    // material consumption linked to batch
    const seedQty = o[0] === 'CR-001' ? Math.round(o[4] * 0.12) : Math.round(o[4] * 0.3);
    await ins('material_transactions', { material_id: mat[seedMat], txn_type: 'issue', quantity: -Math.min(seedQty, 400), unit_cost: null, lot_no: 'S-' + ym + '-' + String(batchSeq).padStart(3, '0'), production_order_id: ord.id, batch_id: bid, user_id: 1, created_at: dt(o[6], '08:10') });
    if (o[5] === 'trays') {
      await ins('material_transactions', { material_id: mat['MT-0010'], txn_type: 'issue', quantity: -Math.round(o[4] * 0.4), production_order_id: ord.id, batch_id: bid, user_id: 1, created_at: dt(o[6], '08:20') });
      await ins('material_transactions', { material_id: mat['MT-0011'], txn_type: 'consumption', quantity: -Math.round(o[4] / 60), production_order_id: ord.id, batch_id: bid, user_id: 1, created_at: dt(o[6] + 1, '08:30') });
    }
  }
  // receipts this month
  for (const rc of [['MT-0001', 1000, -6, 'SUP-001'], ['MT-0003', 150, -8, 'SUP-003'], ['MT-0011', 400, -12, 'SUP-002'], ['MT-0009', 300, -15, 'SUP-003']]) await ins('material_transactions', { material_id: mat[rc[0]], txn_type: 'receipt', quantity: rc[1], lot_no: 'R-' + dstr(rc[2]).replace(/-/g, ''), supplier_id: sup[rc[3]], user_id: 1, created_at: dt(rc[2], '10:25') });

  // quality standards & inspections
  const QS = [['germination_rate', 85, null, '%'], ['seedling_height', 12, 18, 'cm'], ['leaf_count', 3, 4.5, 'leaves'], ['root_mat_strength', 3, null, 'score'], ['disease_incidence', null, 2, '%']];
  for (const q of QS) await ins('quality_standards', { crop_id: crop['CR-001'], parameter: q[0], spec_min: q[1], spec_max: q[2], unit: q[3] });
  for (const q of [['appearance', 4, null, 'score'], ['weight', 180, 320, 'g'], ['brix', 3, null, '°Bx'], ['moisture', 92, 97, '%'], ['residue', null, 0.05, 'mg/kg']]) await ins('quality_standards', { crop_id: crop['CR-004'], parameter: q[0], spec_min: q[1], spec_max: q[2], unit: q[3] });
  let qiNo = 0;
  for (const b of batches) {
    const isRice = b.o[0] === 'CR-001';
    const days = b.done ? [b.start, Math.round((b.start + b.end) / 2), b.end] : [b.start, Math.min(-1, b.start + 7)];
    for (let i = 0; i < days.length; i++) {
      qiNo++;
      const fail = qiNo === 7; // one failed inspection to demonstrate NCR/CAPA flow
      const res = isRice ? [['germination_rate', fail ? 81 : 88 + rand() * 8, 85, null, '%'], ['seedling_height', 12.5 + rand() * 5, 12, 18, 'cm'], ['disease_incidence', rand() * 1.5, null, 2, '%']]
        : [['appearance', 4 + rand(), 4, null, 'score'], ['moisture', 93 + rand() * 3, 92, 97, '%'], ['residue', rand() * 0.03, null, 0.05, 'mg/kg']];
      const qid = await ins('quality_inspections', { inspection_no: 'QI-' + yr + '-' + String(qiNo).padStart(4, '0'), inspection_type: i === 0 ? 'germination' : i === days.length - 1 && b.done ? 'final' : 'growth', batch_id: b.id, inspector_id: emps[4], inspected_at: dt(days[i], '10:25'), result: fail ? 'failed' : 'passed' });
      for (const r of res) await ins('quality_results', { inspection_id: qid, parameter: r[0], value: Math.round(r[1] * 100) / 100, unit: r[4], spec_min: r[2], spec_max: r[3], passed: (r[2] === null || r[1] >= r[2]) && (r[3] === null || r[1] <= r[3]) ? 1 : 0 });
      if (fail) {
        const ncr = await ins('ncrs', { ncr_no: 'NCR-0001', batch_id: b.id, inspection_id: qid, description: 'Germination rate below 85% specification', severity: 'major', status: 'open', created_at: dt(days[i], '11:00') });
        await ins('capas', { capa_no: 'CAPA-0001', ncr_id: ncr, action_type: 'corrective', description: 'Re-test seed lot and adjust soaking temperature', owner_id: emps[4], due_date: dstr(5), status: 'open' });
        await ins('capas', { capa_no: 'CAPA-0002', ncr_id: ncr, action_type: 'preventive', description: 'Add incoming germination test for every seed lot', owner_id: emps[0], due_date: dstr(12), status: 'open' });
      }
    }
  }
  await ins('ncrs', { ncr_no: 'NCR-0002', description: 'Tray deformation on incoming lot R-' + dstr(-12).replace(/-/g, ''), severity: 'minor', status: 'open' });
  for (let i = 3; i <= 7; i++) await ins('capas', { capa_no: 'CAPA-' + String(i).padStart(4, '0'), action_type: i % 2 ? 'corrective' : 'preventive', description: ['Recalibrate humidity sensors', 'Update sowing density SOP', 'Replace worn tray stacker belt', 'Operator retraining on seed soaking', 'Supplier audit for growing media'][i - 3], owner_id: emps[(i % 4) + 1], due_date: dstr(-20 + i), status: 'completed', completed_at: dt(-21 + i, '16:00') });

  // operation tasks: today + past week (rice seedling workflow)
  const TASKS = [['sowing', 'Sowing', 'GH-01', 'Z1', '08:00', '10:00', 0], ['irrigation', 'Irrigation', 'GH-01', 'Z1', '10:00', '11:00', 0], ['fertigation', 'Fertigation', 'GH-02', 'Z2', '11:00', '12:00', 2], ['quality', 'Seedling Inspection', 'GH-01', 'Z1', '13:00', '14:00', 0], ['dispatch', 'Tray Dispatch', 'GH-03', 'Z1', '15:00', '16:00', 2], ['tray_filling', 'Tray Filling', 'GH-01', 'Z2', '08:30', '10:30', 0], ['hardening', 'Seedling Hardening Check', 'GH-03', 'Z2', '09:00', '10:00', 2], ['growing', 'Growth Monitoring', 'GH-04', 'Z2', '09:30', '10:30', 5], ['harvest', 'Lettuce Harvest', 'GH-04', 'Z1', '07:00', '09:00', 3]];
  let tno = 0;
  for (let day = -6; day <= 0; day++) {
    for (const t of TASKS) {
      tno++;
      const ordIdx = t[6];
      const nowH = new Date().getHours();
      const endH = parseInt(t[5], 10);
      const startH = parseInt(t[4], 10);
      const status = day < 0 ? 'completed' : nowH >= endH ? 'completed' : nowH >= startH ? 'in_progress' : 'pending';
      await ins('operation_tasks', { task_no: 'WO-' + dstr(day).replace(/-/g, '') + '-' + String(tno).padStart(4, '0'), task_type: t[0], title: t[1], production_order_id: orders[ordIdx].id, batch_id: (batches.filter(function (b) { return b.ord === orders[ordIdx].id; })[0] || {}).id || null, greenhouse_id: gh[t[2]], zone_id: zone[t[2] + '/' + t[3]], employee_id: emps[1 + (tno % 3)], plan_start: dt(day, t[4]), plan_end: dt(day, t[5]), actual_start: status !== 'pending' ? dt(day, t[4]) : null, actual_end: status === 'completed' ? dt(day, t[5]) : null, status: status, labor_hours: status === 'completed' ? (endH - startH) * 2 : null });
    }
  }

  // ---------- ERP (DEMO history): customers, sales, purchasing, finance, attendance, payroll ----------
  const m2 = function (x) { return Math.round(x * 100) / 100; };
  const cus = {};
  for (const c of [['CUS-001', 'Donggang Rice Cooperative', '东港水稻合作社', 'farm', 'Gao Feng', '+86 415 700 0101', 'Donggang, Liaoning', 300000, 30], ['CUS-002', 'Dandong Fresh Produce Market', '丹东生鲜批发市场', 'wholesale', 'Qian Li', '+86 415 700 0102', 'Zhenxing District, Dandong', 150000, 15],
    ['CUS-003', 'Fengcheng Agricultural Services', '凤城农业服务公司', 'farm', 'Xu Tao', '+86 415 700 0103', 'Fengcheng, Liaoning', 200000, 30], ['CUS-004', 'Yalu River Restaurant Group', '鸭绿江餐饮集团', 'restaurant', 'Han Mei', '+86 415 700 0104', 'Dandong', 50000, 15], ['CUS-005', 'Sinuiju Trading (export)', '新义州贸易（出口）', 'export', 'Pak Song', '+850 000 0105', 'Sinuiju', 0, 45]])
    cus[c[0]] = await ins('customers', { code: c[0], name: c[1], name_zh: c[2], customer_type: c[3], contact: c[4], phone: c[5], address: c[6], country: c[0] === 'CUS-005' ? 'DPRK' : 'China', credit_limit: c[7], payment_terms_days: c[8] });
  const TAX = 9;
  const doneBatches = await db.query("SELECT b.id, b.batch_no, b.crop_id, b.yield_kg, c.name_en FROM batches b JOIN crops c ON c.id=b.crop_id WHERE b.status='completed' AND b.yield_kg > 0 ORDER BY b.harvest_date");
  const invN = { ar: 0, ap: 0 }; let rcvN = 0, payN = 0;
  async function invoice(kind, party, src, issueOff, termsDays, sub, paid, payOff) {
    const seq = ++invN[kind];
    const tax = m2(sub * TAX / 100), total = m2(sub + tax);
    const paidAmt = paid === 'full' ? total : m2(total * (paid || 0));
    const id = await ins('invoices', Object.assign({ inv_no: (kind === 'ar' ? 'INV-' : 'BILL-') + yr + '-' + String(seq).padStart(4, '0'), kind: kind, issue_date: dstr(issueOff), due_date: dstr(issueOff + termsDays), subtotal: sub, tax_amount: tax, total: total, paid_amount: paidAmt, status: paidAmt >= total ? 'paid' : paidAmt > 0 ? 'partial' : 'open', created_by: 1 }, party, src));
    if (paidAmt > 0) {
      const no = kind === 'ar' ? 'RCV-' + yr + '-' + String(++rcvN).padStart(4, '0') : 'PAY-' + yr + '-' + String(++payN).padStart(4, '0');
      await ins('payments', { pay_no: no, invoice_id: id, pay_date: dstr(payOff), amount: paidAmt, method: kind === 'ar' ? 'bank' : 'bank', reference: 'TXN' + dstr(payOff).replace(/-/g, '') + String(seq).padStart(3, '0'), user_id: 1 });
    }
    return id;
  }
  // [customer, order offset, status, lines [batchIdx|null, crop code, desc, qty, unit, price], invoice {issue, paid, payOff}]
  const SO = [
    ['CUS-001', -36, 'invoiced', [[0, null, null, 0.55, 'kg', 7.8]], { issue: -31, paid: 'full', payOff: -6 }],
    ['CUS-002', -26, 'invoiced', [[1, null, null, 0.6, 'kg', 9.5]], { issue: -21, paid: 0.4, payOff: -10 }],
    ['CUS-003', -13, 'invoiced', [[2, null, null, 0.5, 'kg', 8.2]], { issue: -9, paid: 0, payOff: 0 }],
    ['CUS-001', -4, 'confirmed', [[3, null, null, 0.45, 'kg', 7.9]], null],
    ['CUS-004', -6, 'delivered', [[null, 'CR-004', 'Fresh lettuce, Green Crisp, grade A', 420, 'kg', 11.5], [null, 'CR-012', 'Microgreens mix, 100 g punnets', 300, 'pcs', 6.8]], null],
    ['CUS-005', 0, 'draft', [[4, null, null, 0.3, 'kg', 10.4], [null, 'CR-010', 'Vegetable seedlings, 72-cell trays', 800, 'trays', 18]], null]
  ];
  // Regular trade over the last three months (oldest first so document numbers follow dates); older invoices are paid
  const HIST = [];
  const MIX = [[['CR-004', 'Fresh lettuce, grade A', 900, 'kg', 11.5], ['CR-002', 'Cherry tomato, 5 kg crates', 600, 'kg', 14]], [['CR-010', 'Vegetable seedlings, 72-cell trays', 700, 'trays', 18], ['CR-003', 'Cucumber, grade A', 500, 'kg', 7.2]], [['CR-001', 'Rice seedling trays (machine transplanting)', 1800, 'trays', 6.5]], [['CR-005', 'Pepper seedlings, 72-cell trays', 400, 'trays', 21], ['CR-012', 'Microgreens mix, 100 g punnets', 500, 'pcs', 6.8]]];
  for (let off = -86, k = 0; off <= -3; off += 4, k++) {
    const issue = off + 2, custCode = ['CUS-002', 'CUS-001', 'CUS-003', 'CUS-004'][k % 4];
    const scale = 0.8 + rand() * 0.4;
    HIST.push([custCode, off, 'invoiced', MIX[k % 4].map(function (l) { return [null, l[0], l[1], Math.round(l[2] * scale), l[3], l[4]]; }), { issue: issue, paid: issue < -20 ? 'full' : 0, payOff: Math.min(-1, issue + 12) }]);
  }
  SO.unshift.apply(SO, HIST);
  SO.sort(function (a, b) { return a[1] - b[1]; }); // document numbers follow order dates
  let soN = 0;
  for (const o of SO) {
    soN++;
    const lines = o[3].map(function (l) {
      const b = l[0] !== null ? doneBatches[l[0] % Math.max(1, doneBatches.length)] : null;
      const qty = b ? Math.max(50, Math.round(Number(b.yield_kg) * l[3])) : l[3];
      return { batch_id: b ? b.id : null, crop_id: b ? b.crop_id : crop[l[1]], description: b ? b.name_en + ' seedlings, batch ' + b.batch_no : l[2], quantity: qty, unit: l[4], unit_price: l[5], amount: m2(qty * l[5]) };
    });
    const sub = m2(lines.reduce(function (t, l) { return t + l.amount; }, 0)), tax = m2(sub * TAX / 100);
    const delivered = o[2] === 'invoiced' || o[2] === 'delivered';
    const soId = await ins('sales_orders', { so_no: 'SO-' + yr + '-' + String(soN).padStart(4, '0'), customer_id: cus[o[0]], order_date: dstr(o[1]), delivery_date: dstr(o[1] + 4), status: o[2], tax_rate: TAX, subtotal: sub, tax_amount: tax, total: m2(sub + tax), delivered_at: delivered ? dt(Math.min(0, o[1] + 4), '09:00') : null, created_by: 2 });
    for (const l of lines) await ins('sales_order_lines', Object.assign({ sales_order_id: soId }, l));
    if (o[4]) { const terms = (await db.one('SELECT payment_terms_days AS t FROM customers WHERE id=?', [cus[o[0]]])).t; await invoice('ar', { customer_id: cus[o[0]] }, { sales_order_id: soId }, o[4].issue, terms, sub, o[4].paid, o[4].payOff); }
  }
  // [supplier, order offset, expected offset, status, lines [material, qty, price, received], receipt offset, bill {issue, paid, payOff}]
  const PUR = [
    ['SUP-002', -48, -42, 'closed', [['MT-0002', 200, 38, 200]], -42, { issue: -41, paid: 0, payOff: 0 }],
    ['SUP-001', -21, -15, 'closed', [['MT-0001', 1000, 12, 1000], ['MT-0006', 300, 11.5, 300]], -15, { issue: -14, paid: 'full', payOff: -3 }],
    ['SUP-003', -11, -6, 'partial', [['MT-0003', 200, 9.5, 150], ['MT-0009', 300, 4.6, 0]], -6, null],
    ['SUP-005', -5, -1, 'ordered', [['MT-0014', 6, 260, 0], ['MT-0012', 2, 180, 0]], null, null],
    ['SUP-002', 0, 7, 'draft', [['MT-0004', 150, 3.2, 0], ['MT-0015', 1000, 2.5, 0]], null, null]
  ];
  let purN = 0, grN = 0;
  for (const p of PUR) {
    purN++;
    const sub = m2(p[4].reduce(function (t, l) { return t + l[1] * l[2]; }, 0)), tax = m2(sub * TAX / 100);
    const poNo = 'PUR-' + yr + '-' + String(purN).padStart(4, '0');
    const poId = await ins('purchase_orders', { po_no: poNo, supplier_id: sup[p[0]], order_date: dstr(p[1]), expected_date: dstr(p[2]), status: p[3], tax_rate: TAX, subtotal: sub, tax_amount: tax, total: m2(sub + tax), created_by: 2 });
    let recvValue = 0;
    for (const l of p[4]) {
      const lineId = await ins('purchase_order_lines', { purchase_order_id: poId, material_id: mat[l[0]], quantity: l[1], unit_price: l[2], amount: m2(l[1] * l[2]), received_qty: l[3] });
      if (l[3] > 0) {
        const lot = 'R-' + dstr(p[5]).replace(/-/g, '') + '-' + purN;
        const txn = await ins('material_transactions', { material_id: mat[l[0]], txn_type: 'receipt', quantity: l[3], unit_cost: l[2], lot_no: lot, supplier_id: sup[p[0]], notes: 'Goods receipt ' + poNo, user_id: 1, created_at: dt(p[5], '10:40') });
        await ins('goods_receipts', { gr_no: 'GR-' + yr + '-' + String(++grN).padStart(4, '0'), purchase_order_id: poId, po_line_id: lineId, material_id: mat[l[0]], quantity: l[3], unit_cost: l[2], lot_no: lot, material_txn_id: txn, user_id: 1, received_at: dt(p[5], '10:40') });
        recvValue += l[3] * l[2];
      }
    }
    if (p[6]) await invoice('ap', { supplier_id: sup[p[0]] }, { purchase_order_id: poId }, p[6].issue, 30, m2(recvValue), p[6].paid, p[6].payOff);
  }
  // Operating expenses, last three months
  let expN = 0;
  for (let mth = 2; mth >= 0; mth--) {
    const base = -mth * 30;
    for (const e of [['rent', 'Land lease (greenhouse site)', 18000, -25, null], ['utilities', 'Telecom and internet', 680, -20, null], ['transport', 'Seedling delivery fuel and tolls', 2400 + mth * 310, -12, null], ['insurance', 'Crop and facility insurance', 3200, -24, null], ['packaging', 'Labels and stretch film', 860 + mth * 90, -9, 'SUP-002'], ['office', 'Office supplies', 420, -15, null]]) {
      await ins('expenses', { exp_no: 'EXP-' + yr + '-' + String(++expN).padStart(4, '0'), exp_date: dstr(base + e[3]), category: e[0], description: e[1], amount: e[2], greenhouse_id: null, supplier_id: e[4] ? sup[e[4]] : null, user_id: 1 });
    }
  }
  await ins('expenses', { exp_no: 'EXP-' + yr + '-' + String(++expN).padStart(4, '0'), exp_date: dstr(-18), category: 'maintenance', description: 'Glass panel replacement after hail', amount: 5600, greenhouse_id: gh['GH-02'], user_id: 1 });
  // Attendance: weekdays for the last 75 days; production staff work two overtime evenings a week
  const empRows = await db.query('SELECT e.id, e.code, d.code AS dept FROM employees e LEFT JOIN departments d ON d.id=e.department_id ORDER BY e.code');
  const att = [];
  for (let day = -75; day <= 0; day++) {
    const date = new Date(Date.now() + day * DAY); const wd = date.getDay();
    if (wd === 0 || wd === 6) continue;
    for (const e of empRows) {
      const r = rand();
      if (r < 0.03) { att.push([e.id, dstr(day), 'day', null, null, 60, 0, 0, r < 0.012 ? 'sick' : 'leave']); continue; }
      const ot = e.dept === 'PRD' && (wd === 2 || wd === 4) ? '19:00' : '17:00';
      const cin = r < 0.1 ? '08:15' : '08:00';
      if (day === 0) { att.push([e.id, dstr(day), 'day', cin, null, 60, 0, 0, 'present']); continue; }
      const h = attendanceHours(cin, ot, 60, 8);
      att.push([e.id, dstr(day), 'day', cin, ot, 60, h.hours, h.overtime_hours, 'present']);
    }
  }
  await bulk('attendance', ['employee_id', 'work_date', 'shift', 'clock_in', 'clock_out', 'break_min', 'hours', 'overtime_hours', 'status'], att);
  // Payroll for the previous calendar month (approved and paid)
  {
    const now0 = new Date(); const ps = new Date(now0.getFullYear(), now0.getMonth() - 1, 1), pe = new Date(now0.getFullYear(), now0.getMonth(), 0);
    const iso = function (x) { return x.getFullYear() + '-' + pad(x.getMonth() + 1) + '-' + pad(x.getDate()); };
    const pr = await computePayroll(db.query, iso(ps), iso(pe));
    const runId = await ins('payroll_runs', { run_no: 'PR-' + iso(ps).slice(0, 7).replace('-', '') + '-0001', period_start: iso(ps), period_end: iso(pe), status: 'paid', employees: pr.totals.employees, gross: pr.totals.gross, deductions: pr.totals.deductions, net: pr.totals.net, created_by: 1, created_at: iso(pe) + ' 15:00:00', approved_at: iso(pe) + ' 16:00:00', paid_at: iso(pe) + ' 17:00:00' });
    for (const l of pr.lines) await ins('payroll_lines', { payroll_run_id: runId, employee_id: l.employee_id, days_worked: l.days_worked, regular_hours: l.regular_hours, overtime_hours: l.overtime_hours, task_hours: l.task_hours, hourly_rate: l.hourly_rate, regular_pay: l.regular_pay, overtime_pay: l.overtime_pay, gross: l.gross, deductions: l.deductions, net: l.net });
  }

  // ---------- Maintenance ----------
  const tech = [emps[3], emps[7]];
  const mo = [['GH-01/FAN-2', 'Fan V-02 - Abnormal noise', 'CM', 'high', 'in_progress', -1], ['GH-01/FP-1', 'Pump NP-01 - Flow low', 'CM', 'high', 'in_progress', -1], ['GH-03/GL-1', 'Light L-05 - Replace driver', 'CM', 'medium', 'open', 0], ['GH-02/TH-1', 'Sensor S-12 - Calibration', 'PM', 'medium', 'open', 0]];
  let woN = 174;
  for (const m of mo) { woN++; await ins('maintenance_orders', { wo_no: 'MWO-' + String(woN).padStart(4, '0'), device_id: devId[m[0]], issue: m[1], mtype: m[2], priority: m[3], status: m[4], technician_id: tech[woN % 2], scheduled_date: dstr(m[5]), started_at: m[4] === 'in_progress' ? dt(m[5], '09:00') : null, created_at: dt(m[5] - 1, '15:00') }); }
  for (let i = 0; i < 24; i++) { woN++; const d = -2 - Math.floor(rand() * 27); await ins('maintenance_orders', { wo_no: 'MWO-' + String(woN).padStart(4, '0'), device_id: devId['GH-0' + (1 + i % 4) + '/' + ['FAN-1', 'PUMP-1', 'TH-2', 'HT-1', 'VZ1', 'SC-1'][i % 6]], issue: ['Routine inspection', 'Bearing lubrication', 'Sensor cleaning', 'Burner check', 'Valve seal check', 'Curtain motor check'][i % 6], mtype: i % 3 ? 'PM' : 'CM', priority: i % 5 ? 'low' : 'medium', status: 'completed', technician_id: tech[i % 2], scheduled_date: dstr(d), started_at: dt(d, '09:00'), completed_at: dt(d, '11:00'), downtime_hours: i % 3 ? 0 : 1.5, cost: Math.round(80 + rand() * 400), created_at: dt(d - 1, '14:00') }); }
  for (const p of [['GH-01/PUMP-1', 'Irrigation pump PM', 1], ['GH-01/FAN-2', 'Ventilation fan PM', 2], ['GH-03/GL-1', 'Grow light inspection', 3], ['GH-01/FP-1', 'Nutrient pump PM', 4], ['GH-02/HT-1', 'Heating system annual service', 12], ['GH-04/CP-1', 'Cooling pad cleaning', 25]]) await ins('pm_plans', { device_id: devId[p[0]], task: p[1], interval_days: 90, last_done: dstr(p[2] - 90), next_due: dstr(p[2]) });
  // Equipment requiring service: two devices flagged in maintenance; none faulted artificially
  await db.query("UPDATE devices SET status='maintenance' WHERE id IN (?, ?)", [devId['GH-01/FAN-2'], devId['GH-01/FP-1']]);
  for (const c of [['GH-01/TH-1', -30, 'pass', 24.0, 24.2], ['GH-01/CO2-1', -30, 'adjusted', 800, 836], ['GH-02/TH-1', -200, 'pass', 25.0, 25.3]]) await ins('calibration_records', { device_id: devId[c[0]], calibrated_at: dstr(c[1]), technician_id: emps[7], reference_value: c[3], measured_value: c[4], result: c[2], next_due: dstr(c[1] + 180) });

  // ---------- Simulated environmental history (60 days, 15-min resolution, source='simulated') ----------
  const outdoor = JSON.parse(settings['sim.outdoor']);
  const ghRows = await db.query('SELECT id, code FROM greenhouses');
  const days = 60, stepSec = 900;
  for (const g of ghRows) {
    const sim = new GreenhouseSim(g, outdoor);
    const sensors = await db.query("SELECT id, subtype FROM devices WHERE greenhouse_id=? AND device_type IN ('sensor','meter') AND subtype IN ('temp_humidity','co2','light','soil_moisture','water_level','power_meter')", [g.id]);
    const rows = []; const usage = {};
    const t0 = Date.now() - days * DAY;
    const act = { shade_curtain: 0.3 };
    for (let t = t0; t < Date.now() - 600000; t += stepSec * 1000) {
      // simple thermostat logic mirroring the automation rules
      const s = sim.s; const when = new Date(t); const h = when.getHours();
      act.heater = s.temperature < 18 ? 1 : s.temperature > 19 ? 0 : act.heater || 0;
      act.ventilation_fan = s.temperature > 26 || s.humidity > 85 ? 1 : s.temperature < 25 ? 0 : act.ventilation_fan || 0;
      act.grow_light = h >= 6 && h < 20 && s.light < 12000 ? 1 : 0;
      act.co2_doser = s.co2 < 400 && h >= 7 && h < 17 ? 1 : 0;
      act.dehumidifier = s.humidity > 80 ? 1 : 0;
      act.irrigation_pump = act.valve = [6, 10, 14, 18].indexOf(h) >= 0 && when.getMinutes() < 30 ? 1 : 0;
      for (let k = 0; k < 3; k++) sim.step(stepSec / 3, act, when);
      const at = db.formatDate(when);
      const day = at.slice(0, 10);
      const u = usage[day] = usage[day] || { energy_kwh: 0, heating_kwh: 0, water_l: 0, nutrient_l: 0 };
      u.energy_kwh += sim.energyKwh; u.heating_kwh += sim.heatingKwh; u.water_l += sim.waterL; u.nutrient_l += sim.waterL * 0.012;
      sim.energyKwh = sim.heatingKwh = sim.waterL = sim.nutrientL = 0;
      for (const d of sensors) for (const m of (SENSOR_METRICS[d.subtype] || [])) rows.push([d.id, g.id, m[0], Math.round(sim.s[m[0]] * 100) / 100, m[1], 'good', 'simulated', at]);
    }
    await bulk('sensor_readings', ['device_id', 'greenhouse_id', 'metric', 'value', 'unit', 'quality', 'source', 'recorded_at'], rows);
    const ur = [];
    Object.keys(usage).forEach(function (day) { const u = usage[day]; ur.push([g.id, day, 'energy_kwh', u.energy_kwh, 'kWh', 'simulated'], [g.id, day, 'heating_kwh', u.heating_kwh, 'kWh', 'simulated'], [g.id, day, 'water_l', u.water_l, 'L', 'simulated'], [g.id, day, 'nutrient_l', u.nutrient_l, 'L', 'simulated']); });
    await bulk('resource_usage', ['greenhouse_id', 'usage_date', 'resource', 'amount', 'unit', 'source'], ur);
    console.log('[seed] ' + g.code + ': ' + rows.length + ' simulated readings, ' + Object.keys(usage).length + ' days of resource usage');
  }
  await db.query("INSERT INTO events (category, severity, message_en, message_zh) VALUES ('system', 'success', 'System initialised with demo dataset', '系统已使用演示数据初始化')");

  console.log('\n[seed] done. Users (all with password "' + DEFAULT_PW + '", change on first login):');
  users.forEach(function (u) { console.log('   ' + u[0].padEnd(11) + ' role=' + u[2]); });
  db.pool.end();
})().catch(function (e) { console.error('[seed] failed:', e); process.exit(1); });
