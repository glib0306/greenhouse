'use strict';
/**
 * Greenhouse IIMS desktop shell (Electron 22).
 *
 * Starts the bundled API server on the bundled Node 12 runtime (the server never runs on Electron's own Node),
 * waits until it answers, then opens the UI that the same server serves. Configuration, data, backups and logs
 * live in the user's profile, outside the read-only install folder:
 *   %APPDATA%\Greenhouse IIMS\config.env     database connection and options (created on first start)
 *   %APPDATA%\Greenhouse IIMS\data\          JWT secret, backups, reports, OPC UA certificates
 *   %APPDATA%\Greenhouse IIMS\logs\api.log   server log
 * Closing the window stops the server. Field controllers keep running on their own; this app only supervises.
 */
const { app, BrowserWindow, ipcMain, shell, Menu, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const net = require('net');
const http = require('http');
const { spawn } = require('child_process');

const PRODUCT = 'Greenhouse IIMS';
// Dedicated port for the desktop app, away from common development ports (3000, 4000, 8080 ...).
const DEFAULT_PORT = 48620;
const FULL_NAME = 'Greenhouse Intelligent Integrated Management System';

// Server bundle: resources/server in the installed app, build/desktop/server when run from the repository.
const SERVER = app.isPackaged ? path.join(process.resourcesPath, 'server') : path.resolve(__dirname, '..', '..', 'build', 'desktop', 'server');
const USER = app.getPath('userData');
const CONFIG = path.join(USER, 'config.env');
const DATA = path.join(USER, 'data');
const LOGS = path.join(USER, 'logs');
const API_LOG = path.join(LOGS, 'api.log');
const ICON = path.join(__dirname, 'assets', 'icon.png');

let startupWin = null, mainWin = null, api = null, quitting = false, apiPort = DEFAULT_PORT, restarts = [];
let lastExitTail = null; // log tail of a server process that exited during startup

// ---------------------------------------------------------------- configuration
function parseEnv(text) {
  const out = {};
  String(text).split(/\r?\n/).forEach(function (line) {
    const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/.exec(line);
    if (!m || line.trim().charAt(0) === '#') return;
    let v = m[2];
    if ((v.charAt(0) === '"' && v.slice(-1) === '"') || (v.charAt(0) === "'" && v.slice(-1) === "'")) v = v.slice(1, -1);
    out[m[1]] = v;
  });
  return out;
}

/** Creates config.env from the bundled template on first start. Returns true when it was just created. */
function ensureConfig() {
  fs.mkdirSync(USER, { recursive: true }); fs.mkdirSync(DATA, { recursive: true }); fs.mkdirSync(LOGS, { recursive: true });
  if (fs.existsSync(CONFIG)) return false;
  const tpl = fs.readFileSync(path.join(SERVER, 'config.template.env'), 'utf8');
  fs.writeFileSync(CONFIG, tpl, 'utf8');
  return true;
}
function readConfig() { return parseEnv(fs.readFileSync(CONFIG, 'utf8')); }

// ---------------------------------------------------------------- startup window
function status(step, state, detail) { if (startupWin && !startupWin.isDestroyed()) startupWin.webContents.send('status', { step: step, state: state, detail: detail || '' }); }
function fail(message, opts) { if (startupWin && !startupWin.isDestroyed()) startupWin.webContents.send('failed', Object.assign({ message: message, config: CONFIG, log: API_LOG }, opts || {})); }

function createStartupWindow() {
  startupWin = new BrowserWindow({ width: 620, height: 460, resizable: false, show: false, title: PRODUCT, icon: ICON, backgroundColor: '#061224', autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false } });
  startupWin.setMenuBarVisibility(false);
  startupWin.loadFile(path.join(__dirname, 'startup.html'));
  startupWin.once('ready-to-show', function () { startupWin.show(); });
  startupWin.on('closed', function () { startupWin = null; if (!mainWin) app.quit(); });
}

// ---------------------------------------------------------------- checks
function tcpOpen(host, port, ms) {
  return new Promise(function (resolve) {
    const s = net.connect({ host: host, port: port });
    const done = function (ok) { s.destroy(); resolve(ok); };
    s.setTimeout(ms || 2000, function () { done(false); });
    s.on('connect', function () { done(true); });
    s.on('error', function () { done(false); });
  });
}
function getJson(port, p, ms) {
  return new Promise(function (resolve) {
    const req = http.get({ host: '127.0.0.1', port: port, path: p, timeout: ms || 3000 }, function (res) {
      let s = ''; res.on('data', function (c) { s += c; }); res.on('end', function () { let j = null; try { j = JSON.parse(s); } catch (e) { /* not JSON */ } resolve({ status: res.statusCode, json: j }); });
    });
    req.on('timeout', function () { req.destroy(); resolve(null); });
    req.on('error', function () { resolve(null); });
  });
}
const sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };

/** True if the server on this port serves the application UI (an HTML page at /), not just the API. */
function servesUi(port) {
  return new Promise(function (resolve) {
    const req = http.get({ host: '127.0.0.1', port: port, path: '/', timeout: 3000 }, function (res) {
      res.resume();
      resolve(res.statusCode === 200 && /text\/html/i.test(String(res.headers['content-type'] || '')));
    });
    req.on('timeout', function () { req.destroy(); resolve(false); });
    req.on('error', function () { resolve(false); });
  });
}

/** Same identity the server reports in /api/health (server/src/routes/auth.js), with the same defaults. */
function dbIdentity(cfg) {
  const host = cfg.GHN_DB_HOST || '127.0.0.1', port = Number(cfg.GHN_DB_PORT || 3306), name = cfg.GHN_DB_NAME || 'greenhouse_nexus';
  return require('crypto').createHash('sha256').update([host, port, name].join('|')).digest('hex').slice(0, 16);
}

/** First port in [from, from+count) that can actually be bound on all interfaces (as the server binds). */
async function findFreePort(from, count) {
  for (let p = from; p < from + count; p++) {
    const ok = await new Promise(function (resolve) {
      const srv = net.createServer();
      srv.once('error', function () { resolve(false); });
      srv.listen(p, '0.0.0.0', function () { srv.close(function () { resolve(true); }); });
    });
    if (ok) return p;
  }
  return 0;
}

/** Optionally starts a local MariaDB/MySQL server that is configured but not running (GHN_DB_AUTOSTART=true). */
async function autostartDatabase(cfg) {
  const bin = cfg.GHN_MYSQL_BIN, dataDir = cfg.GHN_DB_DATADIR;
  if (String(cfg.GHN_DB_AUTOSTART).toLowerCase() !== 'true' || !bin || !dataDir) return false;
  const host = cfg.GHN_DB_HOST || '127.0.0.1';
  if (host !== '127.0.0.1' && host !== 'localhost') return false; // only ever a server on this machine
  const exe = path.join(bin, 'mysqld.exe');
  if (!fs.existsSync(exe) || !fs.existsSync(dataDir)) return false;
  const args = ['--no-defaults', '--datadir=' + dataDir, '--port=' + (cfg.GHN_DB_PORT || 3306), '--bind-address=127.0.0.1', '--innodb-flush-log-at-trx-commit=2',
    // Windows native async I/O made MariaDB 10.4 abort at startup (os0file.cc 'Failing assertion: slot') on 2026-12-15; synchronous I/O avoids it.
    '--innodb-use-native-aio=0'];
  const child = spawn(exe, args, { detached: true, stdio: 'ignore', windowsHide: true });
  child.unref(); // the database keeps running after this app closes, like any server
  for (let i = 0; i < 30; i++) { await sleep(1000); if (await tcpOpen(host, Number(cfg.GHN_DB_PORT || 3306), 1000)) return true; }
  return false;
}

// ---------------------------------------------------------------- API server
function startApi(cfg) {
  const node = path.join(SERVER, 'runtime', 'node.exe');
  const env = Object.assign({}, process.env, cfg, {
    GHN_ENV_FILE: CONFIG, GHN_DATA_DIR: DATA, GHN_UI_DIR: path.join(SERVER, 'ui'), GHN_DESKTOP: '1',
    GHN_NEXT_VERSION: readBuildInfo().next || ''
  });
  delete env.ELECTRON_RUN_AS_NODE; delete env.NODE_OPTIONS;
  const log = fs.createWriteStream(API_LOG, { flags: 'a' });
  log.write('\n==== ' + new Date().toISOString() + ' starting ' + PRODUCT + ' API ====\n');
  const child = spawn(node, [path.join(SERVER, 'server', 'src', 'server.js')], { cwd: SERVER, env: env, stdio: ['ignore', 'pipe', 'pipe', 'ipc'], windowsHide: true });
  const tail = [];
  const keep = function (chunk) { log.write(chunk); String(chunk).split(/\r?\n/).forEach(function (l) { if (l.trim()) { tail.push(l); if (tail.length > 40) tail.shift(); } }); };
  child.stdout.on('data', keep); child.stderr.on('data', keep);
  child.tail = tail;
  child.on('exit', function (code) {
    log.write('==== API exited with code ' + code + ' ====\n'); log.end();
    lastExitTail = tail.slice(-6);
    api = null;
    if (quitting) return;
    // Automatic recovery: restart the server after an unexpected stop, at most 5 times in 10 minutes (2, 4, 8 ... 30 s apart)
    if (mainWin) {
      const now = Date.now(); restarts = restarts.filter(function (t) { return now - t < 10 * 60000; });
      if (restarts.length < 5) {
        const wait = Math.min(30000, 2000 * Math.pow(2, restarts.length)); restarts.push(now);
        fs.appendFileSync(API_LOG, '==== restarting the API in ' + wait / 1000 + ' s (automatic recovery ' + restarts.length + '/5) ====\n');
        setTimeout(function () { if (!quitting && !api) api = startApi(cfg); }, wait);
        return;
      }
      dialog.showMessageBox(mainWin, { type: 'error', title: PRODUCT, message: 'The Greenhouse IIMS server stopped unexpectedly (exit code ' + code + ') and was restarted 5 times in 10 minutes without staying up.', detail: tail.slice(-8).join('\n') + '\n\nField controllers keep running independently. Restart the application to reconnect.', buttons: ['Open log', 'Close'] })
        .then(function (r) { if (r.response === 0) shell.openPath(API_LOG); });
    }
  });
  return child;
}

function readBuildInfo() { try { return JSON.parse(fs.readFileSync(path.join(SERVER, 'build-info.json'), 'utf8')); } catch (e) { return {}; } }

/** Runs a bundled backend script (database initialisation) with the app's configuration. */
function runScript(rel, cfg) {
  return new Promise(function (resolve) {
    const env = Object.assign({}, process.env, cfg, { GHN_ENV_FILE: CONFIG, GHN_DATA_DIR: DATA });
    delete env.ELECTRON_RUN_AS_NODE;
    const child = spawn(path.join(SERVER, 'runtime', 'node.exe'), [path.join(SERVER, rel)], { cwd: SERVER, env: env, windowsHide: true });
    let out = '';
    child.stdout.on('data', function (c) { out += c; }); child.stderr.on('data', function (c) { out += c; });
    child.on('exit', function (code) { fs.appendFileSync(API_LOG, '\n==== ' + rel + ' (exit ' + code + ') ====\n' + out); resolve({ ok: code === 0, out: out }); });
  });
}

// ---------------------------------------------------------------- startup sequence
async function boot() {
  try {
    status('config', 'run');
    const created = ensureConfig();
    const cfg = readConfig();
    apiPort = Number(cfg.GHN_API_PORT || DEFAULT_PORT);
    status('config', 'ok', CONFIG);
    if (created) { fail('First start: a configuration file was created. Enter your database connection (GHN_DB_HOST, GHN_DB_PORT, GHN_DB_USER, GHN_DB_PASSWORD, GHN_DB_NAME), save it, then press Retry.', { firstRun: true }); return; }

    status('db', 'run');
    const dbHost = cfg.GHN_DB_HOST || '127.0.0.1', dbPort = Number(cfg.GHN_DB_PORT || 3306);
    let dbUp = await tcpOpen(dbHost, dbPort, 3000);
    if (!dbUp && await autostartDatabase(cfg)) dbUp = true;
    if (!dbUp) { status('db', 'fail'); fail('Cannot reach the database server at ' + dbHost + ':' + dbPort + '. Start MariaDB/MySQL, or correct the connection in the configuration file, then press Retry.'); return; }
    status('db', 'ok', dbHost + ':' + dbPort);

    status('api', 'run');
    const wanted = apiPort;
    if (await tcpOpen('127.0.0.1', apiPort, 1000)) {
      // Something already listens on the configured port. If it is a Greenhouse IIMS server supervising the
      // same database, use it: a second server would run a second CPS engine against the same devices.
      const h = await getJson(apiPort, '/api/health', 3000);
      const isOurs = h && h.json && h.json.app === 'greenhouse-iims';
      if (isOurs && h.json.db_id === dbIdentity(cfg)) {
        if (await servesUi(apiPort)) {
          status('api', 'ok', 'http://127.0.0.1:' + apiPort + ' (already running)');
          status('ui', 'run');
          openMain();
          return;
        }
        // An API-only server (e.g. a development server) already supervises this database. Starting a
        // second one would run a second CPS engine against the same devices, so ask instead.
        status('api', 'fail');
        fail('Another Greenhouse IIMS server is already supervising this database on port ' + apiPort + ', but it does not serve the user interface. Close that server, then press Retry.');
        return;
      }
      // Another program, or a Greenhouse IIMS server for a different database: run our own on a free port.
      const free = await findFreePort(apiPort + 1, 50);
      if (!free) { status('api', 'fail'); fail('Port ' + wanted + ' and the next 50 ports are in use. Set GHN_API_PORT to a free port in the configuration file, then press Retry.'); return; }
      apiPort = free;
    }
    lastExitTail = null;
    api = startApi(Object.assign({}, cfg, { GHN_API_PORT: String(apiPort) }));
    const t0 = Date.now(); let ready = false;
    while (Date.now() - t0 < 60000) {
      if (!api) break;
      const h = await getJson(apiPort, '/api/health', 2000);
      if (h && h.status === 200) { ready = true; break; }
      await sleep(500);
    }
    if (!ready) {
      status('api', 'fail');
      const tail = api ? api.tail.slice(-6).join('\n') : (lastExitTail || []).join('\n');
      const notInit = /database not ready|ER_BAD_DB|Unknown database|doesn't exist/i.test(tail);
      if (api) { try { api.kill(); } catch (e) { /* ignore */ } api = null; }
      fail(notInit ? 'The database "' + (cfg.GHN_DB_NAME || 'greenhouse_nexus') + '" is not set up yet.' : 'The server did not start. Last log lines:\n' + tail, { canInit: notInit });
      return;
    }
    status('api', 'ok', 'http://127.0.0.1:' + apiPort + (apiPort !== wanted ? ' (port ' + wanted + ' was in use)' : ''));

    status('ui', 'run');
    openMain();
  } catch (e) {
    fail('Startup error: ' + (e && e.message));
  }
}

function openMain() {
  const origin = 'http://127.0.0.1:' + apiPort;
  mainWin = new BrowserWindow({ width: 1440, height: 900, minWidth: 1100, minHeight: 700, show: false, title: PRODUCT, icon: ICON, backgroundColor: '#061224',
    autoHideMenuBar: true, // menu (config, data folder, log, About) stays reachable with the Alt key
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false } });
  mainWin.setMenuBarVisibility(false);
  // Offline application: stay on the local server; never open external sites inside the app.
  mainWin.webContents.on('will-navigate', function (e, url) { if (url.indexOf(origin + '/') !== 0) e.preventDefault(); });
  mainWin.webContents.setWindowOpenHandler(function (d) {
    if (d.url.indexOf(origin + '/') === 0) return { action: 'allow', overrideBrowserWindowOptions: { autoHideMenuBar: true, icon: ICON, webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false } } };
    return { action: 'deny' };
  });
  mainWin.on('page-title-updated', function (e) { e.preventDefault(); });
  mainWin.setTitle(PRODUCT + ' - ' + FULL_NAME);
  mainWin.loadURL(origin + '/');
  mainWin.once('ready-to-show', function () {
    mainWin.maximize(); mainWin.show();
    if (startupWin) { const s = startupWin; startupWin = null; s.close(); }
  });
  mainWin.on('closed', function () { mainWin = null; app.quit(); });
}

function buildMenu() {
  const tpl = [
    { label: 'File', submenu: [
      { label: 'Open configuration file', click: function () { shell.openPath(CONFIG); } },
      { label: 'Open data folder (backups, reports)', click: function () { shell.openPath(DATA); } },
      { label: 'Open server log', click: function () { shell.openPath(API_LOG); } },
      { type: 'separator' }, { role: 'quit', label: 'Exit' }] },
    { label: 'View', submenu: [{ role: 'reload' }, { role: 'forceReload' }, { type: 'separator' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' }, { role: 'togglefullscreen' }, { role: 'toggleDevTools' }] },
    { label: 'Help', submenu: [{ label: 'About ' + PRODUCT, click: function () {
      const b = readBuildInfo();
      dialog.showMessageBox(mainWin || undefined, { type: 'info', title: 'About ' + PRODUCT, message: PRODUCT + ' ' + app.getVersion(), detail: FULL_NAME + '\n温室智能综合管理系统\n\nServer runtime: Node ' + (b.node || '?') + '\nUI: Next.js ' + (b.next || '?') + ' (static export)\nShell: Electron ' + process.versions.electron + '\nBuilt: ' + (b.built || '?') + '\n\nRuns fully offline. This software supervises; field controllers and hard-wired interlocks remain the safety system.' });
    } }] }
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(tpl));
}

// ---------------------------------------------------------------- IPC from the startup window
ipcMain.handle('retry', function () { boot(); });
ipcMain.handle('open-config', function () { return shell.openPath(CONFIG); });
ipcMain.handle('open-log', function () { if (!fs.existsSync(API_LOG)) fs.writeFileSync(API_LOG, ''); return shell.openPath(API_LOG); });
ipcMain.handle('quit', function () { app.quit(); });
ipcMain.handle('init-db', async function (e, withDemo) {
  const cfg = readConfig();
  status('api', 'run', 'Creating database...');
  const a = await runScript(path.join('server', 'scripts', 'init-db.js'), cfg);
  if (!a.ok) return { ok: false, out: a.out.slice(-1500) };
  if (withDemo) {
    status('api', 'run', 'Loading demo data...');
    const b = await runScript(path.join('server', 'scripts', 'seed.js'), cfg);
    if (!b.ok) return { ok: false, out: b.out.slice(-1500) };
  }
  return { ok: true };
});

// ---------------------------------------------------------------- lifecycle
if (!app.requestSingleInstanceLock()) { app.quit(); }
else {
  app.on('second-instance', function () { const w = mainWin || startupWin; if (w) { if (w.isMinimized()) w.restore(); w.focus(); } });
  app.whenReady().then(function () { buildMenu(); createStartupWindow(); startupWin.webContents.once('did-finish-load', boot); });
  app.on('window-all-closed', function () { app.quit(); });
  app.on('before-quit', function (e) {
    if (!api || quitting) return;
    quitting = true; e.preventDefault();
    const child = api;
    const force = setTimeout(function () { try { child.kill(); } catch (x) { /* ignore */ } app.exit(0); }, 4000);
    child.once('exit', function () { clearTimeout(force); app.exit(0); });
    try { child.send('shutdown'); } catch (x) { try { child.kill(); } catch (y) { /* ignore */ } }
  });
}
