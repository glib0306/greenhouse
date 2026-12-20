'use strict';
/**
 * Greenhouse IIMS (Greenhouse Intelligent Integrated Management System) API server, Node.js 12.
 * Local-first: no cloud services are used.
 */
const http = require('http');
const config = require('./config');
const db = require('./db');
const { Router, createHandler } = require('./lib/http');
const { authenticate } = require('./lib/auth');
const scope = require('./lib/scope');
const sse = require('./lib/sse');
const engine = require('./cps/engine');

const api = new Router();
function mountPrivate(router) {
  // authenticate, then the user's site / farm scope (lib/scope.js): requests naming another site's greenhouse are
  // refused and the lists in the response are filtered
  router.routes.forEach(function (r) { const h = r.handlers; r.handlers = [authenticate, scope.guard].concat(h.slice(0, -1), [scope.wrap(h[h.length - 1])]); });
  api.use('/api', router);
}

const authRoutes = require('./routes/auth');
api.use('/api', authRoutes.pub);
api.use('/api', require('./routes/cps').ingest);
const tlsRoutes = require('./routes/tls');
api.use('/api', tlsRoutes.pub);
const replRoutes = require('./routes/replication');
api.use('/api', replRoutes.pub); // site servers, authenticated by their replication token

const stream = new Router();
stream.get('/stream', function (req, res) { sse.subscribe(req, res); });
mountPrivate(stream);
mountPrivate(authRoutes.priv);
// Specific routes before generic resource routes (/:id would otherwise capture them)
mountPrivate(require('./routes/mes').router);
mountPrivate(require('./routes/cps').router);
mountPrivate(require('./routes/analytics').router);
mountPrivate(require('./routes/bi').router);
mountPrivate(require('./routes/erp').router);
mountPrivate(require('./routes/chain').router);
mountPrivate(require('./routes/compliance').router);
mountPrivate(require('./routes/ai').router);
mountPrivate(require('./routes/energy').router);
mountPrivate(require('./routes/vision').router);
mountPrivate(require('./routes/catalogs').router);
mountPrivate(require('./routes/planning').router);
mountPrivate(require('./routes/fertigation').router);
mountPrivate(require('./routes/harvest').router);
mountPrivate(require('./routes/studio').router);
mountPrivate(require('./routes/ledger').router);
mountPrivate(require('./routes/finance').router);
mountPrivate(require('./routes/requisitions').router);
mountPrivate(require('./routes/logistics').router);
mountPrivate(require('./routes/stock').router);
mountPrivate(require('./routes/cultivation').router);
mountPrivate(require('./routes/rootzone').router);
mountPrivate(require('./routes/energymgmt').router);
mountPrivate(require('./routes/engineering').router);
mountPrivate(tlsRoutes.router);
mountPrivate(require('./routes/sync').router);
mountPrivate(require('./routes/diagnosis').router);
mountPrivate(require('./routes/updates').router);
mountPrivate(require('./routes/recalls').router);
mountPrivate(replRoutes.router);
mountPrivate(require('./routes/reports').router);
mountPrivate(require('./routes/platform').router);
mountPrivate(require('./routes/dataimport').router);
const system = require('./routes/system');
mountPrivate(system.router);
mountPrivate(require('./routes/resources').router);
require('./lib/internal').setRouter(api);

const apiHandler = createHandler(api, { corsOrigins: config.corsOrigins, metrics: require('./lib/metrics') });
require('./lib/dispatch').setHandler(apiHandler); // sync push replays device changes through the same API
// Desktop build: the same port also serves the exported UI, so the UI calls the API on its own origin.
const serveUi = config.uiDir ? require('./lib/static').createStatic(config.uiDir) : null;
function onRequest(req, res) {
  if (serveUi && !/^\/api(\/|$)/.test(req.url)) return serveUi(req, res);
  return apiHandler(req, res);
}
const server = http.createServer(onRequest);
server.keepAliveTimeout = 65000;
const liveWs = require('./lib/ws'); // WebSocket live channel /api/ws on both listeners
liveWs.attach(server);
let httpsServer = null;
/** HTTPS on the local network with the server's own CA (lib/tls.js). A failure here never stops the HTTP API. */
function startHttps() {
  if (!config.https) return;
  try {
    const t = require('./lib/tls').ensure();
    httpsServer = require('https').createServer({ key: t.key, cert: t.cert, minVersion: 'TLSv1.2' }, onRequest);
    httpsServer.keepAliveTimeout = 65000;
    liveWs.attach(httpsServer);
    httpsServer.on('error', function (e) { console.error('[tls] HTTPS listener: ' + e.message); tlsRoutes.attach({ listening: false, error: e.message }); });
    httpsServer.listen(config.httpsPort, config.host, function () {
      tlsRoutes.attach({ listening: true, error: null, server: httpsServer });
      console.log('[api] HTTPS on https://' + config.host + ':' + config.httpsPort + (t.issued ? ' (new server certificate issued)' : ''));
    });
  } catch (e) { console.error('[tls] HTTPS not started: ' + e.message); tlsRoutes.attach({ listening: false, error: e.message }); }
}

async function scheduler() {
  try {
    const rows = await db.query("SELECT skey, svalue FROM settings WHERE skey IN ('backup.auto','backup.time','retention.days')");
    const s = {}; rows.forEach(function (x) { s[x.skey] = x.svalue; });
    const now = db.now();
    if (s['backup.auto'] === 'true' && s['backup.time'] && now.slice(11, 16) >= s['backup.time']) {
      const done = system.listBackupFiles().some(function (b) { return b.sha256 && b.created_at.slice(0, 10) === now.slice(0, 10); });
      if (!done) { await system.runBackup(null).then(function (b) { console.log('[backup] automatic backup', b.file_name); }, function (e) { console.error('[backup]', e.message); }); }
    }
    // Hourly: draft purchase orders for materials that open production orders will run short of
    if (now.slice(14, 16) === '05') {
      const auto = await db.one("SELECT svalue FROM settings WHERE skey='erp.auto_purchase_drafts'");
      if (!auto || auto.svalue !== 'false') {
        const res = await db.transaction(function (c) { return require('./lib/chain').autoPurchaseDrafts(c.query.bind(c), {}); });
        for (const p of res.created) await db.query("INSERT INTO events (category, severity, message_en, message_zh) VALUES ('purchasing', 'warning', ?, ?)", [('Draft purchase order ' + p.po_no + ' (' + p.supplier_name + ') for production shortfalls: ' + p.materials.join(', ') + ' - review and send').slice(0, 255), ('已为生产缺料生成采购草稿 ' + p.po_no + '（' + p.supplier_name + '）：' + p.materials.join('、') + ' - 请审核后发送').slice(0, 255)]);
      }
    }
    if (now.slice(11, 16) === '03:00') {
      const days = Math.max(30, Number(s['retention.days'] || 90));
      await db.query('DELETE FROM sensor_readings WHERE recorded_at < DATE_SUB(NOW(), INTERVAL ? DAY)', [days]);
    }
  } catch (e) { console.error('[scheduler]', e.message); }
}

async function main() {
  try { await db.query('SELECT 1 FROM settings LIMIT 1'); }
  catch (e) {
    console.error('[startup] database not ready: ' + e.message + '\nRun: npm run db:init && npm run db:seed');
    process.exit(1);
  }
  const added = await require('./migrate').migrate(db.query, config.db.database);
  if (added.length) console.log('[db] migrated: ' + added.join(', '));
  // With GHN_HTTP_LAN=off plain HTTP answers only on this PC; other machines must use HTTPS.
  const httpHost = config.https && !config.httpLan ? '127.0.0.1' : config.host;
  server.listen(config.port, httpHost, function () { console.log('[api] ' + require('./brand').short + ' API listening on http://' + httpHost + ':' + config.port); });
  startHttps();
  setInterval(function () { try { tlsRoutes.refresh(); } catch (e) { console.error('[tls] ' + e.message); } }, 3600e3).unref();
  await engine.start();
  require('./lib/ai').start(); // local AI: climate roll-up and self-learning (hourly)
  require('./lib/commLog').start(); // stored device communication failures and hourly counters (IOT-010)
  require('./lib/stockAlerts').start(); // reorder alarms when stock falls below the minimum (every 15 min)
  require('./lib/cropSchedule').start(); // crop-work tasks from the cultivation schedules (every 6 h)
  require('./cps/energy').start();
  require('./lib/demoDay').start(); // demo installs: today's operation plan advances through the day
require('./lib/vision').installStarter().then(function (r) { if (r && r.version) console.log('[vision] starter model registered (synthetic, mIoU ' + r.miou + ')'); }).catch(function (e) { console.error('[vision] starter model: ' + e.message); }); // daily energy optimiser (when energy.auto_apply)
require('./lib/harvestModel').ensure().then(function (r) { if (r && r.registered) console.log('[harvest] model v' + r.version + ' registered (model estimate, demo data)'); }).catch(function (e) { console.error('[harvest] model: ' + e.message); });
  setInterval(scheduler, 60000);
  // scheduled custom reports: the last complete day, week or month (routes/reports.js)
  const reportRun = function () { require('./routes/reports').runSchedules().then(function (n) { if (n) console.log('[reports] ' + n + ' scheduled report(s) written'); }, function (e) { console.error('[reports] schedule: ' + e.message); }); };
  setTimeout(reportRun, 90e3).unref(); setInterval(reportRun, 15 * 60e3).unref();
  // replication to a head office, when this server is connected to one (lib/replication.js)
  setInterval(function () { require('./lib/replication').tick(); }, 60000).unref();
  // offline sync: prune the change log once a day (routes/sync.js)
  setInterval(function () { require('./routes/sync').prune().then(function (n) { if (n) console.log('[sync] pruned ' + n + ' change-log entries'); }, function (e) { console.error('[sync] prune: ' + e.message); }); }, 24 * 3600e3).unref();
}

process.on('unhandledRejection', function (e) { console.error('[unhandled]', e); });
// Started by server/tools/supervise.js: stop when the supervisor is gone (killed hard), so no orphan keeps the port
if (process.env.GHN_SUPERVISED === '1' && process.ppid) setInterval(function () { try { process.kill(process.ppid, 0); } catch (e) { if (e.code === 'ESRCH') { console.error('[api] supervisor gone; stopping'); shutdown(); } } }, 5000).unref();
let stopping = false;
function shutdown() {
  if (stopping) return; stopping = true;
  console.log('[api] shutting down'); server.close(); if (httpsServer) httpsServer.close(); db.pool.end();
  // Close field-bus / broker / OPC UA sessions, but never wait more than 2 s for them.
  const done = function () { process.exit(0); };
  setTimeout(done, 2000).unref();
  require('./cps/adapters').closeAll(engine.adapters).then(done, done);
}
process.on('SIGINT', shutdown); process.on('SIGTERM', shutdown);
// When started by the desktop app (IPC channel), it asks for a clean shutdown; Windows has no SIGTERM.
if (process.send) process.on('message', function (m) { if (m === 'shutdown') shutdown(); });
process.on('disconnect', function () { if (process.env.GHN_DESKTOP === '1') shutdown(); });

main();
