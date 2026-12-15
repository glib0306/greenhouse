'use strict';
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

// Repository (or desktop bundle) root: .env, data/ and the shared node_modules live here.
const ROOT = path.resolve(__dirname, '..', '..');
// server/ folder: analytics (Python, ONNX models) and database (schema, starter photos) live here.
const SERVER_DIR = path.resolve(__dirname, '..');
// The desktop app keeps its .env and data outside the (read-only) install folder and passes their locations.
require('dotenv').config({ path: process.env.GHN_ENV_FILE || path.join(ROOT, '.env') });

function env(name, def) { const v = process.env[name]; return v === undefined || v === '' ? def : v; }
const DATA = path.resolve(env('GHN_DATA_DIR', path.join(ROOT, 'data')));

// A JWT secret must persist across restarts; generate one into the data folder on first run if not configured.
function secret() {
  if (process.env.GHN_JWT_SECRET) return process.env.GHN_JWT_SECRET;
  const f = path.join(DATA, '.jwt_secret');
  if (!fs.existsSync(f)) {
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, crypto.randomBytes(48).toString('hex'), { mode: 0o600 });
  }
  return fs.readFileSync(f, 'utf8').trim();
}

module.exports = {
  ROOT: ROOT,
  SERVER_DIR: SERVER_DIR,
  port: Number(env('GHN_API_PORT', 4000)),
  host: env('GHN_API_HOST', '0.0.0.0'),
  /** HTTPS listener for the local network (lib/tls.js); GHN_HTTPS=off disables it. Default port: API port + 1. */
  https: env('GHN_HTTPS', 'on') !== 'off',
  httpsPort: Number(env('GHN_HTTPS_PORT', Number(env('GHN_API_PORT', 4000)) + 1)),
  /** GHN_HTTP_LAN=off: plain HTTP answers only on this PC (127.0.0.1); the network must use HTTPS. */
  httpLan: env('GHN_HTTP_LAN', 'on') !== 'off',
  corsOrigins: env('GHN_CORS_ORIGINS', 'http://localhost:3000,http://127.0.0.1:3000').split(',').map(function (s) { return s.trim(); }),
  db: {
    host: env('GHN_DB_HOST', '127.0.0.1'),
    port: Number(env('GHN_DB_PORT', 3306)),
    user: env('GHN_DB_USER', 'root'),
    password: env('GHN_DB_PASSWORD', ''),
    database: env('GHN_DB_NAME', 'greenhouse_nexus'),
    connectionLimit: Number(env('GHN_DB_POOL', 8))
  },
  mysqlBin: env('GHN_MYSQL_BIN', ''),
  jwtSecret: secret(),
  tokenTtlSec: Number(env('GHN_TOKEN_TTL', 12 * 3600)),
  simulator: env('GHN_SIMULATOR', 'on') === 'on',
  tickMs: Number(env('GHN_TICK_MS', 5000)),
  pythonBin: env('GHN_PYTHON', 'python'),
  dataDir: DATA,
  backupDir: path.join(DATA, 'backups'),
  reportDir: path.join(DATA, 'reports'),
  /** Folder with the exported UI (desktop build); when set, the API also serves the UI on its own port. */
  uiDir: env('GHN_UI_DIR', '') ? path.resolve(env('GHN_UI_DIR', '')) : ''
};
