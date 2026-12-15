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
const sse = require('./lib/sse');
const engine = require('./cps/engine');

const api = new Router();
function mountPrivate(router) {
  router.routes.forEach(function (r) { r.handlers = [authenticate].concat(r.handlers); });
  api.use('/api', router);
}

const authRoutes = require('./routes/auth');
api.use('/api', authRoutes.pub);
api.use('/api', require('./routes/cps').ingest);

const stream = new Router();
stream.get('/stream', function (req, res) { sse.subscribe(req, res); });
mountPrivate(stream);
mountPrivate(authRoutes.priv);
// Specific routes before generic resource routes (/:id would otherwise capture them)
mountPrivate(require('./routes/mes').router);
mountPrivate(require('./routes/cps').router);
mountPrivate(require('./routes/analytics').router);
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
mountPrivate(require('./routes/recalls').router);
const system = require('./routes/system');
mountPrivate(system.router);
mountPrivate(require('./routes/resources').router);

const apiHandler = createHandler(api, { corsOrigins: config.corsOrigins });
// Desktop build: the same port also serves the exported UI, so the UI calls the API on its own origin.
const serveUi = config.uiDir ? require('./lib/static').createStatic(config.uiDir) : null;
const server = http.createServer(function (req, res) {
  if (serveUi && !/^\/api(\/|$)/.test(req.url)) return serveUi(req, res);
  return apiHandler(req, res);
});
server.keepAliveTimeout = 65000;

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
  server.listen(config.port, config.host, function () { console.log('[api] ' + require('./brand').short + ' API listening on http://' + config.host + ':' + config.port); });
  await engine.start();
  require('./lib/ai').start(); // local AI: climate roll-up and self-learning (hourly)
  require('./cps/energy').start();
  require('./lib/demoDay').start(); // demo installs: today's operation plan advances through the day
require('./lib/vision').installStarter().then(function (r) { if (r && r.version) console.log('[vision] starter model registered (synthetic, mIoU ' + r.miou + ')'); }).catch(function (e) { console.error('[vision] starter model: ' + e.message); }); // daily energy optimiser (when energy.auto_apply)
require('./lib/harvestModel').ensure().then(function (r) { if (r && r.registered) console.log('[harvest] model v' + r.version + ' registered (model estimate, demo data)'); }).catch(function (e) { console.error('[harvest] model: ' + e.message); });
  setInterval(scheduler, 60000);
}

process.on('unhandledRejection', function (e) { console.error('[unhandled]', e); });
let stopping = false;
function shutdown() {
  if (stopping) return; stopping = true;
  console.log('[api] shutting down'); server.close(); db.pool.end();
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
