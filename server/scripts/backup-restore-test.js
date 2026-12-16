'use strict';
/**
 * Backup and restore test against a running API (npm run backend), on the same PC (it reads the backup folder).
 * WARNING: it restores the database to the backup it takes, so anything written while it runs is lost. Run it on a
 * test or freshly seeded database, not in production. Usage: node server/scripts/backup-restore-test.js
 *
 *   1. count rows of key records through the API and take a backup (SHA-256 recorded, encrypted when enabled);
 *   2. change data after the backup: a greenhouse log entry and a setting;
 *   3. refuse a restore without confirmation, of an unknown file, and of a tampered copy (SHA-256 mismatch);
 *   4. restore the backup: the change is gone, the counts match, the API still answers and the admin can sign in;
 *   5. the restore itself is in the audit log, with the safety backup taken just before it.
 * Exit code 0 when every check passed.
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const config = require('../src/config');
const BASE = { host: '127.0.0.1', port: config.port };
const PW = process.env.GHN_TEST_PASSWORD || 'Admin@2025';
let token = null; let pass = 0, fail = 0;

function call(method, p, body) {
  return new Promise(function (resolve, reject) {
    const data = body ? Buffer.from(JSON.stringify(body)) : null;
    const req = http.request(Object.assign({}, BASE, { method: method, path: '/api' + p, timeout: 600000, headers: Object.assign({ 'Content-Type': 'application/json' }, data ? { 'Content-Length': data.length } : {}, token ? { Authorization: 'Bearer ' + token } : {}) }), function (res) {
      const chunks = []; res.on('data', function (c) { chunks.push(c); });
      res.on('end', function () { const raw = Buffer.concat(chunks).toString(); let j = null; try { j = raw ? JSON.parse(raw) : null; } catch (e) { j = raw; } resolve({ status: res.statusCode, body: j }); });
    });
    req.on('error', reject); if (data) req.write(data); req.end();
  });
}
function check(name, cond, info) { if (cond) { pass++; console.log('  PASS ' + name); } else { fail++; console.log('  FAIL ' + name + (info ? ' -> ' + JSON.stringify(info).slice(0, 300) : '')); } }
const login = async function () { const l = await call('POST', '/auth/login', { username: 'admin', password: PW }); token = l.body && l.body.token; return l.status === 200 && !!token; };
const COUNTED = ['/greenhouses', '/devices', '/materials', '/batches', '/greenhouse-log', '/audit-logs'];
async function counts() { const o = {}; for (const p of COUNTED) { const r = await call('GET', p + '?pageSize=1'); o[p] = r.body && r.body.total !== undefined ? r.body.total : (r.body && r.body.rows ? r.body.rows.length : null); } return o; }

(async function () {
  console.log('Backup and restore');
  check('admin login', await login());
  const before = await counts();
  const setting = (await call('GET', '/settings')).body;
  const keepDays = setting['retention.days'];
  const bk = await call('POST', '/backups');
  check('backup taken with SHA-256', bk.status === 201 && /^[0-9a-f]{64}$/.test(bk.body.sha256 || ''), bk.body);
  const file = bk.body.file_name;

  // changes after the backup
  const gh = ((await call('GET', '/greenhouses?pageSize=1')).body.rows || [])[0];
  const marker = 'BACKUP-RESTORE-TEST ' + Date.now();
  const le = await call('POST', '/greenhouse-log', { greenhouse_id: gh.id, entry_date: new Date().toISOString().slice(0, 10), entry_type: 'other', title: marker });
  check('change made after the backup', le.status === 201 || le.status === 200, le.body);
  const newDays = String(Number(keepDays || 90) + 7);
  check('setting changed after the backup', (await call('PUT', '/settings', { 'retention.days': newDays })).status === 200);

  // refusals
  check('restore needs confirmation', (await call('POST', '/backups/restore', { file_name: file })).status === 400);
  check('unknown backup refused', (await call('POST', '/backups/restore', { file_name: 'nope.sql', confirm: 'RESTORE' })).status === 404);
  const src = path.join(config.backupDir, file);
  const ext = file.slice(file.indexOf('.'));
  const fake = 'ghn_0000-' + Date.now() + ext; // a name the backup list accepts, sorting last
  const buf = fs.readFileSync(src); buf[Math.floor(buf.length / 2)] ^= 0xff;
  fs.writeFileSync(path.join(config.backupDir, fake), buf);
  fs.writeFileSync(path.join(config.backupDir, fake + '.sha256'), fs.readFileSync(src + '.sha256'));
  const tr = await call('POST', '/backups/restore', { file_name: fake, confirm: 'RESTORE' });
  check('tampered backup refused (SHA-256 mismatch)', tr.status === 409 && /SHA-256|integrity/i.test(tr.body.message || ''), tr.body);
  try { fs.unlinkSync(path.join(config.backupDir, fake)); fs.unlinkSync(path.join(config.backupDir, fake + '.sha256')); } catch (e) { /* ignore */ }

  // restore
  const t0 = Date.now();
  const rs = await call('POST', '/backups/restore', { file_name: file, confirm: 'RESTORE' });
  check('restore completed', rs.status === 200 && rs.body.ok && rs.body.safety_backup, rs.body);
  console.log('  (restore took ' + Math.round((Date.now() - t0) / 1000) + ' s)');
  check('API healthy after the restore', (await call('GET', '/health')).body.database === true);
  check('admin can sign in after the restore', await login());
  const logs = (await call('GET', '/greenhouse-log?pageSize=50&search=' + encodeURIComponent('BACKUP-RESTORE-TEST'))).body.rows || [];
  check('change made after the backup is gone', !logs.some(function (x) { return x.title === marker; }), logs.map(function (x) { return x.title; }));
  check('setting back to its value at the backup', String((await call('GET', '/settings')).body['retention.days']) === String(keepDays));
  const after = await counts();
  // the audit log gains the backup, the restore and the logins after it; everything else must match exactly
  const diff = COUNTED.filter(function (p) { return p !== '/audit-logs' && before[p] !== after[p]; });
  check('record counts equal to the backup', diff.length === 0, { before: before, after: after });
  const audit = (await call('GET', '/audit-logs?pageSize=20&entity=backups')).body.rows || [];
  check('restore recorded in the audit log', audit.some(function (a) { return a.action === 'restore'; }), audit.slice(0, 3));
  const list = (await call('GET', '/backups')).body;
  const rows = list.rows || list.backups || list;
  check('safety backup listed', Array.isArray(rows) && rows.some(function (x) { return x.file_name === rs.body.safety_backup; }), rs.body.safety_backup);

  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})().catch(function (e) { console.error(e); process.exit(2); });
