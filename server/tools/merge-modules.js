'use strict';
/**
 * Merges packages from a staging node_modules (installed elsewhere with npm) into the shared
 * project node_modules WITHOUT running npm here and WITHOUT replacing anything that already exists.
 *
 *   node scripts/merge-modules.js <stageDir>            dry run
 *   node scripts/merge-modules.js <stageDir> --apply    copy
 *   node scripts/merge-modules.js --revert              remove everything this script added
 *
 * - New top-level packages are copied to node_modules/.
 * - A package already present is never replaced.
 * - After copying, every dependency of every copied package is resolved the way Node resolves it
 *   (nearest node_modules upward). If the result is missing or does not satisfy the declared semver
 *   range, the staged version is nested under that package, and the check repeats for the nested copy.
 * Paths written are recorded in node_modules/.ghn-added.json for --revert.
 */
const fs = require('fs');
const path = require('path');
const ROOT_NM = path.resolve(__dirname, '..', '..', 'node_modules');
const MANIFEST = path.join(ROOT_NM, '.ghn-added.json');
const semver = require(path.join(ROOT_NM, 'semver'));

function readJson(f) { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return null; } }
function pkgVersion(dir) { const j = readJson(path.join(dir, 'package.json')); return j ? j.version : null; }
function topLevel(nm) {
  const out = [];
  if (!fs.existsSync(nm)) return out;
  fs.readdirSync(nm).forEach(function (n) {
    if (n.charAt(0) === '.') return;
    const p = path.join(nm, n);
    if (!fs.statSync(p).isDirectory()) return;
    if (n.charAt(0) === '@') fs.readdirSync(p).forEach(function (s) { out.push(n + '/' + s); });
    else out.push(n);
  });
  return out;
}
function copyDir(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  fs.readdirSync(src, { withFileTypes: true }).forEach(function (e) {
    const s = path.join(src, e.name), d = path.join(dst, e.name);
    if (e.isDirectory()) copyDir(s, d);
    else if (e.isFile()) fs.copyFileSync(s, d);
  });
}
function rmDir(p) { if (fs.existsSync(p)) fs.rmdirSync(p, { recursive: true }); }

/** Node-style lookup: from a package directory, walk up node_modules folders to find `name`. Stops at `top`. */
function resolveFrom(pkgDir, name, top) {
  let dir = pkgDir;
  for (;;) {
    const cand = path.join(dir, 'node_modules', name);
    if (fs.existsSync(path.join(cand, 'package.json'))) return cand;
    if (path.resolve(dir) === path.resolve(top)) return null;
    const parent = path.dirname(dir);
    dir = path.basename(parent).charAt(0) === '@' ? path.dirname(path.dirname(parent)) : path.dirname(parent);
    if (dir.length < path.resolve(top).length) return null;
  }
}
function ok(version, range) {
  if (!version) return false;
  if (!semver.validRange(range)) return true; // git/url/tag ranges: accept what is there
  return semver.satisfies(version, range, { includePrerelease: true });
}
function depsOf(dir) {
  const j = readJson(path.join(dir, 'package.json')) || {};
  return Object.assign({}, j.dependencies || {}, j.optionalDependencies || {});
}
/** All package directories inside a copied package's own nested node_modules (recursive). */
function nestedPackages(dir) {
  const out = [];
  topLevel(path.join(dir, 'node_modules')).forEach(function (n) { const p = path.join(dir, 'node_modules', n); out.push(p); nestedPackages(p).forEach(function (x) { out.push(x); }); });
  return out;
}

if (process.argv[2] === '--revert') {
  const m = readJson(MANIFEST) || [];
  m.slice().sort(function (a, b) { return b.length - a.length; }).forEach(function (p) { rmDir(path.join(ROOT_NM, p)); });
  console.log('removed ' + m.length + ' paths');
  if (fs.existsSync(MANIFEST)) fs.unlinkSync(MANIFEST);
  process.exit(0);
}

const STAGE = path.resolve(process.argv[2]);
const stageNM = path.join(STAGE, 'node_modules');
const apply = process.argv.indexOf('--apply') >= 0;
const added = readJson(MANIFEST) || [];
const report = { copied: [], same: [], keptRoot: [], nested: [] };

// pairs of [finalDir, stagedDir] still to be dependency-checked
const work = [];
topLevel(stageNM).forEach(function (n) {
  const rootDir = path.join(ROOT_NM, n), st = path.join(stageNM, n);
  if (!fs.existsSync(rootDir)) {
    report.copied.push(n);
    if (apply) { copyDir(st, rootDir); added.push(n); work.push([rootDir, st]); }
  } else if (pkgVersion(rootDir) === pkgVersion(st)) report.same.push(n);
  else report.keptRoot.push(n + ' (root ' + pkgVersion(rootDir) + ', staged ' + pkgVersion(st) + ')');
});

if (apply) {
  // include packages nested inside copied ones (they were copied along with their parent)
  work.slice().forEach(function (w) { nestedPackages(w[0]).forEach(function (fd) { work.push([fd, path.join(w[1], path.relative(w[0], fd))]); }); });
  while (work.length) {
    const [finalDir, stagedDir] = work.shift();
    const deps = depsOf(stagedDir);
    Object.keys(deps).forEach(function (d) {
      const stagedDep = resolveFrom(stagedDir, d, STAGE);
      if (!stagedDep) return; // optional dependency not installed for this platform
      const finalDep = resolveFrom(finalDir, d, path.dirname(ROOT_NM));
      if (finalDep && ok(pkgVersion(finalDep), deps[d])) return;
      const target = path.join(finalDir, 'node_modules', d);
      if (fs.existsSync(target)) return;
      copyDir(stagedDep, target);
      const rel = path.relative(ROOT_NM, target).split(path.sep).join('/');
      added.push(rel); report.nested.push(rel + '@' + pkgVersion(stagedDep));
      work.push([target, stagedDep]);
      nestedPackages(target).forEach(function (fd) { work.push([fd, path.join(stagedDep, path.relative(target, fd))]); });
    });
  }
  fs.writeFileSync(MANIFEST, JSON.stringify(added, null, 1));
}

console.log('new top-level packages: ' + report.copied.length);
console.log('already present (same version): ' + report.same.length);
console.log('present with another version, root kept: ' + report.keptRoot.length + (report.keptRoot.length ? '\n  ' + report.keptRoot.join('\n  ') : ''));
if (apply) console.log('nested copies to satisfy declared ranges: ' + report.nested.length + (report.nested.length ? '\n  ' + report.nested.join('\n  ') : ''));
else console.log('\nDry run. Re-run with --apply to copy.');
