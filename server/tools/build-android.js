'use strict';
/**
 * Builds the Android field app offline: client/android -> release/Greenhouse IIMS-Field-<version>-debug.apk
 *   node server/tools/build-android.js            build + PC unit tests
 *   node server/tools/build-android.js --live URL  also run the live protocol test against a server (asks nothing:
 *                                                  set GHN_TEST_PASSWORD for the admin password)
 * Needs: Android SDK (ANDROID_HOME or %LOCALAPPDATA%\Android\Sdk) with platform 28 and build-tools 28.0.3,
 * a JDK 11 (JAVA_HOME, or Android Studio's bundled jre), and Gradle 5.4.1 plus its cache in ~/.gradle (no download).
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..', '..');
const PROJ = path.join(ROOT, 'client', 'android');
function die(m) { console.error('[android] ' + m); process.exit(1); }

const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || path.join(process.env.LOCALAPPDATA || '', 'Android', 'Sdk');
if (!fs.existsSync(path.join(sdk, 'platforms', 'android-28'))) die('Android SDK platform 28 not found in ' + sdk);
fs.writeFileSync(path.join(PROJ, 'local.properties'), 'sdk.dir=' + sdk.replace(/\\/g, '/').replace(':', '\\:') + '\n');

let java = process.env.JAVA_HOME;
const studioJre = ['C:\\Program Files\\Android\\Android Studio\\jbr', 'C:\\Program Files\\Android\\Android Studio\\jre'].filter(function (p) { return fs.existsSync(path.join(p, 'bin', 'javac.exe')); })[0];
if (!java || /1\.8\.0_[0-3]\d\b/.test(java)) java = studioJre || java; // JDK 8u20 cannot run Android Gradle Plugin 3.4
if (!java) die('No JDK found: set JAVA_HOME to a JDK 11');

const dists = path.join(os.homedir(), '.gradle', 'wrapper', 'dists', 'gradle-5.4.1-bin');
let gradle = null;
if (fs.existsSync(dists)) fs.readdirSync(dists).forEach(function (h) { const g = path.join(dists, h, 'gradle-5.4.1', 'bin', process.platform === 'win32' ? 'gradle.bat' : 'gradle'); if (fs.existsSync(g)) gradle = g; });
if (!gradle) die('Gradle 5.4.1 not found in ' + dists);

const args = ['--offline', 'assembleDebug', 'testDebugUnitTest'];
const live = process.argv.indexOf('--live');
if (live >= 0) {
  const url = process.argv[live + 1];
  if (!url || !process.env.GHN_TEST_PASSWORD) die('--live needs a URL and GHN_TEST_PASSWORD');
  args.push('--rerun-tasks', '-Pghn.url=' + url, '-Pghn.user=' + (process.env.GHN_TEST_USER || 'admin'), '-Pghn.password=' + process.env.GHN_TEST_PASSWORD);
}
console.log('[android] JDK ' + java + '\n[android] ' + gradle + ' ' + args.filter(function (a) { return a.indexOf('password') < 0; }).join(' '));
const r = spawnSync(gradle, args, { cwd: PROJ, stdio: 'inherit', shell: process.platform === 'win32', env: Object.assign({}, process.env, { JAVA_HOME: java }) });
if (r.status !== 0) die('Gradle build failed');

const version = (fs.readFileSync(path.join(PROJ, 'app', 'build.gradle'), 'utf8').match(/versionName '([^']+)'/) || [])[1] || '0';
const apk = path.join(PROJ, 'app', 'build', 'outputs', 'apk', 'debug', 'app-debug.apk');
const out = path.join(ROOT, 'release', 'Greenhouse IIMS-Field-' + version + '-debug.apk');
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.copyFileSync(apk, out);
console.log('[android] built ' + out + ' (' + (fs.statSync(out).size / 1048576).toFixed(1) + ' MB)');
