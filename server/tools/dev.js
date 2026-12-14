'use strict';
/**
 * Starts the API (Node) and the web UI (Next.js) together, both resolving packages from the
 * single shared ./node_modules. Nothing is installed.
 *   node server/tools/dev.js          development (next dev)
 *   node server/tools/dev.js --prod   production (next build must have been run: npm run build)
 */
const path = require('path');
const net = require('net');
const { spawn } = require('child_process');
const ROOT = path.join(__dirname, '..', '..');
require(path.join(ROOT, 'node_modules', 'dotenv')).config({ path: path.join(ROOT, '.env') });

const prod = process.argv.indexOf('--prod') >= 0;
const nextBin = path.join(ROOT, 'node_modules', 'next', 'dist', 'bin', 'next');
const webPort = process.env.GHN_WEB_PORT || '3000';
const children = [];

function run(name, args, color) {
  const p = spawn(process.execPath, args, { cwd: ROOT, env: process.env });
  const tag = '\x1b[' + color + 'm[' + name + ']\x1b[0m ';
  const pipe = function (stream, out) { let buf = ''; stream.on('data', function (d) { buf += d; const lines = buf.split(/\r?\n/); buf = lines.pop(); lines.forEach(function (l) { out.write(tag + l + '\n'); }); }); };
  pipe(p.stdout, process.stdout); pipe(p.stderr, process.stderr);
  p.on('exit', function (code) { console.log(tag + 'exited with code ' + code); shutdown(code || 0); });
  children.push(p);
}

let stopping = false;
function shutdown(code) {
  if (stopping) return; stopping = true;
  children.forEach(function (c) { try { c.kill(); } catch (e) { /* ignore */ } });
  setTimeout(function () { process.exit(code); }, 500);
}
process.on('SIGINT', function () { shutdown(0); });
process.on('SIGTERM', function () { shutdown(0); });

function dbReachable() {
  return new Promise(function (resolve) {
    const s = net.connect({ host: process.env.GHN_DB_HOST || '127.0.0.1', port: Number(process.env.GHN_DB_PORT || 3306) });
    s.setTimeout(2000);
    s.on('connect', function () { s.destroy(); resolve(true); });
    s.on('error', function () { resolve(false); });
    s.on('timeout', function () { s.destroy(); resolve(false); });
  });
}

(async function () {
  if (!(await dbReachable())) {
    console.error('[dev] MySQL/MariaDB is not reachable on ' + (process.env.GHN_DB_HOST || '127.0.0.1') + ':' + (process.env.GHN_DB_PORT || 3306) + '. Start it first (see README, "Database").');
    process.exit(1);
  }
  run('api', [path.join(ROOT, 'server', 'src', 'server.js')], '36');
  run('web', [nextBin, prod ? 'start' : 'dev', 'client', '-p', webPort], '35');
  console.log('[dev] UI  http://localhost:' + webPort + '   API http://localhost:' + (process.env.GHN_API_PORT || 4000));
})();
