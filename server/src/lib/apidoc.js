'use strict';
/**
 * API reference generated from the running router (SRS 8.5 API documentation, 10.1 REST API).
 * Every mounted route becomes an OpenAPI 3.0 operation: method, path with parameters, whether it needs a
 * signed-in user, and the permission it checks (requirePerm tags its handler with .perm). The summary is
 * the /** ... *\/ or // comment written just above the route in its source file, when there is one.
 * Served at GET /api/openapi.json and shown in Settings > Platform > API reference; nothing is fetched online.
 */
const fs = require('fs');
const path = require('path');

const ROUTE_DIR = path.join(__dirname, '..', 'routes');
let cache = null;

/** Comments above route definitions: 'GET /path' -> text (first sentence kept short). */
function scanComments() {
  const out = {};
  let files = [];
  try { files = fs.readdirSync(ROUTE_DIR).filter(function (f) { return /\.js$/.test(f); }); } catch (e) { return out; }
  const re = /(?:\/\*\*([\s\S]*?)\*\/|((?:^[ \t]*\/\/[^\n]*\n)+))?\s*\w+\.(get|post|put|patch|del)\(\s*'([^']+)'/gm;
  files.forEach(function (f) {
    const src = fs.readFileSync(path.join(ROUTE_DIR, f), 'utf8').replace(/\r\n/g, '\n');
    const body = src.search(/new Router\(\)/); // comments above this are the file header, not a route's
    let m;
    while ((m = re.exec(src))) {
      const raw = m.index < body ? null : (m[1] || m[2]);
      const method = m[3] === 'del' ? 'DELETE' : m[3].toUpperCase();
      const key = method + ' ' + m[4];
      if (!raw || out[key]) { if (!out[key]) out[key] = { file: f }; continue; }
      const text = raw.split('\n').map(function (l) { return l.replace(/^\s*(\*|\/\/)\s?/, '').trim(); }).filter(function (l) { return l && !/^-+$/.test(l) && !/^-{3,}.*-{3,}$/.test(l); }).join(' ').replace(/\s+/g, ' ').trim();
      out[key] = { file: f, text: /^-+ .* -+$/.test(text) ? '' : text };
    }
  });
  return out;
}

/** Modules (tags) by the first path segment; a segment may be a prefix (e.g. 'qms-' covers qms-audits). */
const MODULES = [
  ['Platform & security', ['auth', 'users', 'roles', 'settings', 'system', 'backups', 'audit-logs', 'security-events', 'sync', 'sync-logs', 'replication', 'tls', 'updates', 'health', 'openapi.json', 'lookups', 'stream', 'import']],
  ['Organisation & facilities', ['organizations', 'farms', 'sites', 'greenhouses', 'zones', 'growing-beds', 'site-map', 'greenhouse-log']],
  ['Climate, devices & energy', ['climate', 'climate-', 'devices', 'devices-', 'sensors', 'automation-rules', 'alarm-rules', 'alarms', 'events', 'cps', 'simulation', 'ingest', 'energy', 'battery-systems', 'solar-systems', 'light-plan', 'studio', 'scenarios']],
  ['Irrigation, nutrients & substrate', ['irrigation', 'irrigation-', 'fertigation', 'nutrient-analyses', 'substrate', 'substrate-', 'root-zone-checks', 'soil-tests']],
  ['Crops & production', ['crops', 'crop-', 'varieties', 'growth-stages', 'plantings', 'batches', 'harvest', 'product-rejections', 'production', 'production-orders', 'operations', 'operation-tasks', 'planning', 'cultivation', 'rotation']],
  ['Crop health & vision', ['pests', 'pest-treatments', 'treatment-products', 'disease-progression', 'scouting', 'scouting-records', 'diagnosis', 'vision', 'image-models']],
  ['Quality & compliance', ['quality', 'quality-', 'ncrs', 'capas', 'qms-', 'compliance', 'food-safety', 'recalls', 'trace', 'calibration-records', 'safety-incidents', 'training-records']],
  ['Inventory & logistics', ['materials', 'material-categories', 'stock', 'stock-', 'inventory', 'cold-rooms', 'pack-lots', 'packaging-types', 'logistics', 'shipments', 'vehicles', 'goods-receipts']],
  ['Sales & purchasing', ['sales', 'sales-', 'customers', 'purchase-', 'purchasing', 'suppliers', 'chain']],
  ['Finance', ['finance', 'gl', 'gl-', 'expenses', 'invoices', 'payments']],
  ['People', ['employees', 'departments', 'attendance', 'payroll-runs', 'hr']],
  ['Maintenance', ['maintenance', 'maintenance-', 'pm-plans', 'equipment']],
  ['Analytics, AI & reports', ['analytics', 'dashboard', 'reports', 'report-templates', 'ai', 'engineering']]
];
function moduleOf(seg) {
  for (const m of MODULES) for (const p of m[1]) if (p.slice(-1) === '-' ? seg.indexOf(p) === 0 : seg === p) return m[0];
  return 'Other';
}
const human = function (x) { return String(x || '').replace(/[-_]/g, ' ').replace(/\.json$/, '').replace(/\b(ai|gl|tls|qms|ncrs?|capas?|pm|hr|co2|ec|ph|dli|kpi)\b/g, function (w) { return w.toUpperCase().replace(/S$/, 's').replace('PH', 'pH'); }); };
/** A plain summary for routes without a comment: list / get / create / update / delete and actions. */
function autoSummary(method, local) {
  const parts = local.split('/').filter(Boolean);
  const res = human(parts[0]);
  const a = function (w) { return (/^[aeiou]/i.test(w) ? 'an ' : 'a ') + w; };
  const one = res.replace(/ies$/, 'y').replace(/(ss|sh|ch|x)es$/, '$1').replace(/s$/, '');
  if (parts.length === 1) return { GET: 'List ' + res, POST: 'Create ' + a(one), PUT: 'Save ' + res, PATCH: 'Change ' + res, DELETE: 'Delete ' + res }[method];
  const isParam = function (p) { return p && p[0] === ':'; };
  if (parts.length === 2 && isParam(parts[1])) return { GET: 'Get one ' + one, PUT: 'Update ' + a(one), PATCH: 'Change ' + a(one), DELETE: 'Delete ' + a(one), POST: 'Act on ' + a(one) }[method];
  const tail = parts.filter(function (p) { return !isParam(p); }).slice(1).map(human).join(' ');
  if (isParam(parts[1])) return (method === 'GET' ? (tail.charAt(0).toUpperCase() + tail.slice(1)) + ' of ' + a(one) : method === 'POST' ? (tail.charAt(0).toUpperCase() + tail.slice(1)) + ' (' + one + ')' : (tail.charAt(0).toUpperCase() + tail.slice(1)) + ' of ' + a(one));
  return (res.charAt(0).toUpperCase() + res.slice(1)) + ': ' + tail;
}

function build(router, brand) {
  if (cache) return cache;
  const comments = scanComments();
  const paths = {}; const tags = {}; let ops = 0;
  router.routes.forEach(function (r) {
    if (!r.pattern || r.pattern.indexOf('/api/') !== 0) return;
    const local = r.pattern.slice(4); // without /api, as written in the route file
    const oaPath = r.pattern.replace(/:([a-zA-Z_]+)/g, '{$1}');
    const method = r.method.toLowerCase();
    const seg = local.split('/')[1] || 'root';
    const tag = moduleOf(seg);
    tags[tag] = (tags[tag] || 0) + 1;
    const auth = r.handlers.some(function (h) { return h && h.name === 'authenticate'; });
    const permH = r.handlers.find(function (h) { return h && h.perm; });
    const c = comments[r.method + ' ' + local] || {};
    const summary = c.text ? c.text.split(/(?<=\.)\s|;\s/)[0].slice(0, 160) : '';
    const op = {
      operationId: r.method.toLowerCase() + local.replace(/[^a-zA-Z0-9]+(.)?/g, function (_, ch) { return ch ? ch.toUpperCase() : ''; }),
      tags: [tag], summary: summary || autoSummary(r.method, local) || (r.method + ' ' + local), 'x-summary-source': summary ? 'comment' : 'generated',
      parameters: r.keys.map(function (k) { return { name: k, in: 'path', required: true, schema: { type: /id$/i.test(k) ? 'string' : 'string' } }; }),
      responses: { 200: { description: 'OK (JSON)' } },
      'x-permission': permH ? permH.perm : null, 'x-source': c.file ? 'server/src/routes/' + c.file : null
    };
    if (c.text && c.text.length > summary.length) op.description = c.text.slice(0, 1200);
    if (auth) { op.security = [{ bearerAuth: [] }]; op.responses[401] = { description: 'Not signed in' }; }
    else op.security = [];
    if (permH) op.responses[403] = { description: 'Missing permission ' + permH.perm };
    if (r.method === 'POST') op.responses[201] = { description: 'Created' };
    if (['POST', 'PUT', 'PATCH'].indexOf(r.method) >= 0) { op.requestBody = { required: false, content: { 'application/json': { schema: { type: 'object' } } } }; op.responses[400] = { description: 'Invalid input' }; }
    paths[oaPath] = paths[oaPath] || {};
    if (!paths[oaPath][method]) { paths[oaPath][method] = op; ops++; }
  });
  cache = {
    openapi: '3.0.3',
    info: { title: (brand && brand.short ? brand.short : 'Greenhouse IIMS') + ' API', version: require('../../../package.json').version, description: 'Local REST API of this server. Sign in with POST /api/auth/login and send the access token as "Authorization: Bearer <token>". Live data: GET /api/stream (Server-Sent Events) or the WebSocket /api/ws (?token=...). Device data: POST /api/ingest with the device key. Generated from the running server; x-permission names the permission each call checks.' },
    servers: [{ url: '/' }],
    components: { securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT (HS256)' } } },
    tags: Object.keys(tags).sort().map(function (t) { return { name: t, 'x-count': tags[t] }; }),
    paths: paths,
    'x-operations': ops,
    'x-generated-at': new Date().toISOString()
  };
  return cache;
}

module.exports = { build: build, scanComments: scanComments };
