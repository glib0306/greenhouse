'use strict';
/**
 * Offline software updates from removable media (SRS 8.3, 8.5). An update is an installer plus RELEASE-MANIFEST.json
 * signed with a release key (server/tools/release-sign.js). The server finds manifests on removable drives
 * (root, \updates, \ghn-updates) and in <data>/update-inbox, verifies the signature against the trusted release keys
 * (model_publishers with purpose 'release') and the SHA-256 of every file, and compares the version with its own.
 * Preparing an update copies the installer to <data>/updates/<version>/ and checks the copy again; on the desktop
 * build the server then starts that copy (the installer asks to close the application). Nothing is run unverified.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const db = require('../db');
const config = require('../config');
const BRAND = require('../brand');
const RS = require('./releaseManifest');

function err(status, msg) { const e = new Error(msg); e.status = status; return e; }
function sha256File(f) { return new Promise(function (resolve, reject) { const h = crypto.createHash('sha256'); fs.createReadStream(f).on('data', function (d) { h.update(d); }).on('end', function () { resolve(h.digest('hex')); }).on('error', reject); }); }
function cmpVersion(a, b) { const x = String(a).split(/[.-]/).map(Number), y = String(b).split(/[.-]/).map(Number); for (let i = 0; i < 3; i++) { const d = (x[i] || 0) - (y[i] || 0); if (d) return d > 0 ? 1 : -1; } return 0; }

function candidates() {
  const dirs = [path.join(config.dataDir, 'update-inbox')];
  if (process.platform === 'win32') 'DEFGHIJKLMNOPQRSTUVWXYZ'.split('').forEach(function (d) { dirs.push(d + ':\\', d + ':\\updates', d + ':\\ghn-updates'); });
  else ['/media', '/mnt'].forEach(function (b) { try { fs.readdirSync(b).forEach(function (x) { dirs.push(path.join(b, x), path.join(b, x, 'updates')); }); } catch (e) { /* none */ } });
  return dirs.map(function (d) { return path.join(d, 'RELEASE-MANIFEST.json'); }).filter(function (f) { try { return fs.statSync(f).isFile(); } catch (e) { return false; } });
}

/** Verifies one manifest file and the files it lists. Never throws for a bad update: the result says what is wrong. */
async function check(manifestPath) {
  const out = { manifest: manifestPath, ok: false, problems: [], files: [], current_version: BRAND.version };
  let m;
  try { m = JSON.parse(fs.readFileSync(manifestPath, 'utf8')); } catch (e) { out.problems.push('Manifest unreadable: ' + e.message); return out; }
  out.version = m.version; out.product = m.product; out.created = m.created; out.notes = m.notes || '';
  if (m.format !== RS.FORMAT) { out.problems.push('Unknown manifest format ' + m.format); return out; }
  if (!m.signature || m.signature.alg !== 'ed25519') { out.problems.push('Manifest is not signed'); return out; }
  const pub = await db.one("SELECT * FROM model_publishers WHERE key_id=? AND status='trusted' AND purpose='release'", [String(m.signature.key_id || '')]);
  if (!pub) { out.problems.push('Signed with a key that is not a trusted release key (' + m.signature.key_id + ')'); return out; }
  out.publisher = pub.name;
  if (!RS.verify(m, pub.public_key_pem)) { out.problems.push('Signature check failed: the manifest was changed after signing'); return out; }
  const dir = path.dirname(manifestPath);
  for (const f of m.files || []) {
    const p = path.resolve(dir, f.name);
    const row = { name: f.name, size: f.size, ok: false };
    if (path.relative(dir, p).indexOf('..') === 0) row.problem = 'outside the update folder';
    else if (!fs.existsSync(p)) row.problem = 'missing';
    else if (fs.statSync(p).size !== f.size || (await sha256File(p)) !== f.sha256) row.problem = 'changed or damaged (SHA-256 mismatch)';
    else row.ok = true;
    if (!row.ok) out.problems.push(f.name + ': ' + row.problem);
    out.files.push(row);
  }
  out.installer = (m.files || []).map(function (f) { return f.name; }).filter(function (n) { return /Setup.*\.exe$/i.test(n); })[0] || null;
  out.newer = cmpVersion(m.version, BRAND.version) > 0;
  out.ok = out.problems.length === 0;
  return out;
}

async function scan() { const out = []; for (const f of candidates()) out.push(await check(f)); return out; }

/** Copies the verified installer to <data>/updates/<version>/, checks the copy, and starts it on the desktop build. */
async function install(manifestPath, launch) {
  const c = await check(manifestPath);
  if (!c.ok) throw err(409, 'Update not verified: ' + c.problems.join('; '));
  if (!c.installer) throw err(409, 'The update contains no Windows installer (…Setup….exe)');
  const m = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const entry = m.files.filter(function (f) { return f.name === c.installer; })[0];
  const dest = path.join(config.dataDir, 'updates', String(m.version).replace(/[^0-9A-Za-z.-]/g, '_'));
  fs.mkdirSync(dest, { recursive: true });
  const local = path.join(dest, path.basename(entry.name));
  fs.copyFileSync(path.resolve(path.dirname(manifestPath), entry.name), local);
  if ((await sha256File(local)) !== entry.sha256) { try { fs.unlinkSync(local); } catch (e) { /* ignore */ } throw err(409, 'The copied installer does not match the manifest; removed'); }
  const res = { version: m.version, installer: local, verified: true, launched: false };
  if (launch) {
    if (process.env.GHN_DESKTOP !== '1' || process.platform !== 'win32') throw err(409, 'The installer can only be started by the desktop application on Windows. It was copied and verified: ' + local);
    const p = spawn(local, [], { detached: true, stdio: 'ignore' }); p.unref();
    res.launched = true;
  }
  return res;
}

module.exports = { scan: scan, check: check, install: install, cmpVersion: cmpVersion };
