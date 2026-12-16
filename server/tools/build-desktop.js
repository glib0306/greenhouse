'use strict';
/**
 * Builds the Windows desktop app: release/Greenhouse IIMS-Setup-<version>.exe (NSIS installer),
 * release/Greenhouse IIMS-Portable-<version>.exe (single exe, no installation) and
 * release/win-unpacked/Greenhouse IIMS.exe (unpacked folder, runs without installing).
 *
 *   node server/tools/build-desktop.js            full build
 *   node server/tools/build-desktop.js --no-ui    reuse the last UI export (server/desktop-shell changes only)
 *   node server/tools/build-desktop.js --stage    stage only (build/desktop), no packaging
 *
 * Uses only what is already in the shared node_modules (never runs npm install): Next.js for the static UI
 * export, electron 22 as the shell (electronDist), electron-builder 22 with its offline cache for NSIS.
 * The server keeps running on Node 12: the node.exe running this script is bundled as the server runtime.
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const NM = path.join(ROOT, 'node_modules');
const BUILD = path.join(ROOT, 'build', 'desktop');
const SERVER = path.join(BUILD, 'server');
const APP = path.join(BUILD, 'app');
const RELEASE = path.join(ROOT, 'release');
const args = process.argv.slice(2);
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

// Packages the server requires at run time (server/src). The closure of their dependencies is bundled.
const SERVER_DEPS = ['dotenv', 'mqtt', 'node-opcua', 'modbus-serial', 'qrcode', 'xlsx', 'onnxruntime-node', 'pngjs', 'jsrsasign'];
// Native binaries for other platforms (onnxruntime-node ships darwin, linux and win32 arm64)
const SKIP_NATIVE = /[\\/]onnxruntime-node[\\/]bin[\\/]napi-v\d+[\\/](darwin|linux|win32[\\/]arm64)$/;
// Files never needed at run time
const SKIP_FILE = /(\.d\.ts|\.map|\.md|\.markdown|\.ts\.map|LICENSE\.txt\.bak)$/i;
const SKIP_DIR = /^(\.github|\.vscode|\.idea|coverage|\.nyc_output)$/;

function log(s) { console.log('[desktop] ' + s); }
function rm(p) { if (fs.existsSync(p)) fs.rmdirSync(p, { recursive: true }); }
function copyDir(src, dst, filter) {
  fs.mkdirSync(dst, { recursive: true });
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, e.name), d = path.join(dst, e.name);
    if (filter && !filter(s, e)) continue;
    if (e.isDirectory()) copyDir(s, d, filter);
    else if (e.isFile()) fs.copyFileSync(s, d);
  }
}
function copyFile(src, dst) { fs.mkdirSync(path.dirname(dst), { recursive: true }); fs.copyFileSync(src, dst); }
function dirSize(p) { let n = 0; for (const e of fs.readdirSync(p, { withFileTypes: true })) { const f = path.join(p, e.name); n += e.isDirectory() ? dirSize(f) : fs.statSync(f).size; } return n; }
function mb(n) { return (n / 1048576).toFixed(1) + ' MB'; }

// ---------------------------------------------------------------- 1. UI (static export)
function buildUi() {
  const next = path.join(NM, 'next', 'dist', 'bin', 'next');
  const env = Object.assign({}, process.env, { GHN_DESKTOP: '1', NEXT_TELEMETRY_DISABLED: '1' });
  log('next build (desktop) ...');
  execFileSync(process.execPath, [next, 'build', 'client'], { cwd: ROOT, env: env, stdio: 'inherit' });
  log('next export -> ' + path.join(BUILD, 'ui'));
  execFileSync(process.execPath, [next, 'export', 'client', '-o', path.join(BUILD, 'ui')], { cwd: ROOT, env: env, stdio: 'inherit' });
}

// ---------------------------------------------------------------- 2. node_modules closure for the server
/** Node-style resolution of package `name` as seen from directory `from` (walks up to the repo root). */
function resolvePkg(name, from) {
  let dir = from;
  for (;;) {
    const cand = path.join(dir, 'node_modules', name);
    if (fs.existsSync(path.join(cand, 'package.json'))) return cand;
    if (path.resolve(dir) === ROOT) return null;
    const up = path.dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}
function moduleClosure(roots) {
  const found = new Map(); const missing = [];
  const queue = roots.map(function (n) { return { name: n, from: ROOT, optional: false }; });
  while (queue.length) {
    const q = queue.shift();
    const dir = resolvePkg(q.name, q.from);
    if (!dir) { if (!q.optional) missing.push(q.name + ' (needed from ' + path.relative(ROOT, q.from) + ')'); continue; }
    if (found.has(dir)) continue;
    const pj = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
    found.set(dir, pj.name + '@' + pj.version);
    Object.keys(pj.dependencies || {}).forEach(function (n) { queue.push({ name: n, from: dir, optional: !!(pj.optionalDependencies && pj.optionalDependencies[n]) }); });
    Object.keys(pj.optionalDependencies || {}).forEach(function (n) { queue.push({ name: n, from: dir, optional: true }); });
    Object.keys(pj.peerDependencies || {}).forEach(function (n) { queue.push({ name: n, from: dir, optional: true }); });
  }
  return { dirs: Array.from(found.keys()), missing: missing };
}
function copyModules() {
  const c = moduleClosure(SERVER_DEPS);
  if (c.missing.length) throw new Error('Missing server dependencies in node_modules:\n  ' + c.missing.join('\n  '));
  for (const dir of c.dirs) {
    const rel = path.relative(NM, dir);
    // Each package is copied without its own nested node_modules: nested dependencies are in the closure themselves.
    copyDir(dir, path.join(SERVER, 'node_modules', rel), function (s, e) {
      if (e.isDirectory()) return !(e.name === 'node_modules' && path.dirname(s) === dir) && !SKIP_DIR.test(e.name) && !SKIP_NATIVE.test(s);
      return !SKIP_FILE.test(e.name);
    });
  }
  log('server modules: ' + c.dirs.length + ' packages');
}

// ---------------------------------------------------------------- 3. stage
function stage(withUi) {
  if (!/^v12\./.test(process.version)) throw new Error('Run the build with Node 12 (the bundled server runtime); this is ' + process.version);
  const keepUi = !withUi && fs.existsSync(path.join(BUILD, 'ui', 'index.html'));
  if (!withUi && !keepUi) throw new Error('--no-ui needs a previous UI export in build/desktop/ui');
  rm(SERVER); rm(APP);
  if (withUi) { rm(path.join(BUILD, 'ui')); buildUi(); }
  copyDir(path.join(BUILD, 'ui'), path.join(SERVER, 'ui'));

  log('staging server');
  // Same layout as the repository: <bundle>/server/{src,scripts,database,analytics}, node_modules at the bundle root
  const SRV = path.join(ROOT, 'server'), DST = path.join(SERVER, 'server');
  copyDir(path.join(SRV, 'src'), path.join(DST, 'src'));
  // database set-up and first-start demo data (seed.js requires the other seed modules)
  ['init-db.js', 'seed.js', 'seed-ai.js', 'seed-models.js', 'seed-modules.js', 'seed-activity.js', 'reset-password.js'].forEach(function (f) { copyFile(path.join(SRV, 'scripts', f), path.join(DST, 'scripts', f)); });
  copyFile(path.join(SRV, 'database', 'schema.sql'), path.join(DST, 'database', 'schema.sql'));
  copyDir(path.join(SRV, 'database', 'crop-photos'), path.join(DST, 'database', 'crop-photos')); // starter photos, loaded into the database once
  fs.readdirSync(path.join(SRV, 'analytics')).filter(function (f) { return /\.py$/.test(f); })
    .forEach(function (f) { copyFile(path.join(SRV, 'analytics', f), path.join(DST, 'analytics', f)); });
  // Starter vision model (registered by the API when no vision model exists)
  if (fs.existsSync(path.join(SRV, 'analytics', 'models'))) fs.readdirSync(path.join(SRV, 'analytics', 'models')).filter(function (f) { return /\.(onnx|json)$/.test(f); })
    .forEach(function (f) { copyFile(path.join(SRV, 'analytics', 'models', f), path.join(DST, 'analytics', 'models', f)); });
  copyFile(path.join(ROOT, 'client', 'desktop', 'config.template.env'), path.join(SERVER, 'config.template.env'));
  copyFile(path.join(ROOT, 'README.md'), path.join(SERVER, 'README.md'));
  copyFile(process.execPath, path.join(SERVER, 'runtime', 'node.exe'));
  copyModules();
  const nextVersion = JSON.parse(fs.readFileSync(path.join(NM, 'next', 'package.json'), 'utf8')).version;
  fs.writeFileSync(path.join(SERVER, 'build-info.json'), JSON.stringify({ version: pkg.version, node: process.version.slice(1), next: nextVersion, built: new Date().toISOString() }, null, 2));

  log('staging app shell');
  ['main.js', 'preload.js', 'startup.html'].forEach(function (f) { copyFile(path.join(ROOT, 'client', 'desktop', f), path.join(APP, f)); });
  copyFile(path.join(ROOT, 'client', 'desktop', 'assets', 'icon.png'), path.join(APP, 'assets', 'icon.png'));
  fs.writeFileSync(path.join(APP, 'package.json'), JSON.stringify({
    name: 'greenhouse-iims', productName: 'Greenhouse IIMS', version: pkg.version, main: 'main.js',
    description: 'Greenhouse Intelligent Integrated Management System (MES + CPS, offline)', author: 'Greenhouse IIMS', license: 'UNLICENSED'
  }, null, 2));
  log('server bundle ' + mb(dirSize(SERVER)) + ' (ui ' + mb(dirSize(path.join(SERVER, 'ui'))) + ', node_modules ' + mb(dirSize(path.join(SERVER, 'node_modules'))) + ')');
}

// ---------------------------------------------------------------- 4. package
async function pack() {
  const builder = require('electron-builder');
  const electronVersion = JSON.parse(fs.readFileSync(path.join(NM, 'electron', 'package.json'), 'utf8')).version;
  log('electron-builder (electron ' + electronVersion + ', offline) ...');
  const win = { icon: path.join(ROOT, 'client', 'desktop', 'assets', 'icon.png'), artifactName: '${productName}-Setup-${version}.${ext}', requestedExecutionLevel: 'asInvoker' };
  // Windows code signing (Authenticode) when a certificate is given: GHN_SIGN_PFX=<.pfx file>, GHN_SIGN_PASSWORD, and
  // GHN_SIGN_TIMESTAMP=<RFC 3161 server URL> (needs internet while building; without it the signature is not valid after
  // the certificate expires). Every .exe and the installers are signed with SHA-256.
  if (process.env.GHN_SIGN_PFX) {
    if (!fs.existsSync(process.env.GHN_SIGN_PFX)) throw new Error('GHN_SIGN_PFX: file not found');
    win.certificateFile = path.resolve(process.env.GHN_SIGN_PFX);
    win.certificatePassword = process.env.GHN_SIGN_PASSWORD || '';
    win.signingHashAlgorithms = ['sha256'];
    if (process.env.GHN_SIGN_TIMESTAMP) win.rfc3161TimeStampServer = process.env.GHN_SIGN_TIMESTAMP;
    else process.env.ELECTRON_BUILDER_OFFLINE = 'true'; // signtool without /tr: no internet needed
    log('Authenticode signing with ' + path.basename(win.certificateFile) + (process.env.GHN_SIGN_TIMESTAMP ? ', timestamp ' + process.env.GHN_SIGN_TIMESTAMP : ', no timestamp'));
  }
  const files = await builder.build({
    projectDir: APP,
    targets: builder.Platform.WINDOWS.createTarget(['nsis', 'portable', 'dir'], builder.Arch.x64),
    config: {
      appId: 'local.greenhouse.iims',
      productName: 'Greenhouse IIMS',
      copyright: 'Greenhouse IIMS',
      directories: { output: RELEASE, buildResources: path.join(BUILD, 'resources') },
      electronVersion: electronVersion,
      electronDist: path.join(NM, 'electron', 'dist'),
      npmRebuild: false, nodeGypRebuild: false, buildDependenciesFromSource: false,
      asar: true,
      files: ['**/*'],
      extraResources: [{ from: SERVER, to: 'server', filter: ['**/*'] }],
      win: win,
      nsis: {
        oneClick: false, perMachine: false, allowElevation: true, allowToChangeInstallationDirectory: true,
        createDesktopShortcut: true, createStartMenuShortcut: true, shortcutName: 'Greenhouse IIMS',
        uninstallDisplayName: 'Greenhouse IIMS ${version}', deleteAppDataOnUninstall: false,
        installerLanguages: ['en_US', 'zh_CN'], language: '1033'
      },
      // Single self-contained exe: unpacks itself to a temporary folder on each launch, nothing is installed.
      portable: { artifactName: '${productName}-Portable-${version}.${ext}', unpackDirName: 'GreenhouseIIMS' }
    }
  });
  files.forEach(function (f) { log('built ' + f + (fs.existsSync(f) ? ' (' + mb(fs.statSync(f).size) + ')' : '')); });
  // Signed release manifest (server/tools/release-sign.js) when a release key is given: GHN_RELEASE_KEY=<path to private key>
  if (process.env.GHN_RELEASE_KEY) {
    const RS = require('../src/lib/releaseManifest');
    const dir = path.dirname(files[0]);
    const names = files.filter(function (x) { return /\.exe$/i.test(x) && fs.existsSync(x); }).map(function (x) { return path.basename(x); });
    const m = RS.sign(dir, names, fs.readFileSync(process.env.GHN_RELEASE_KEY, 'utf8'), pkg.version, process.env.GHN_RELEASE_NOTES || '');
    fs.writeFileSync(path.join(dir, 'RELEASE-MANIFEST.json'), JSON.stringify(m, null, 1));
    log('signed RELEASE-MANIFEST.json (' + names.length + ' installers, key id ' + m.signature.key_id + ')');
  }
}

(async function main() {
  const t0 = Date.now();
  stage(args.indexOf('--no-ui') < 0);
  if (args.indexOf('--stage') < 0) await pack();
  log('done in ' + Math.round((Date.now() - t0) / 1000) + ' s');
})().catch(function (e) { console.error('[desktop] FAILED: ' + (e && e.stack || e)); process.exit(1); });
