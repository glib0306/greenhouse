'use strict';
/**
 * Signed release manifests (SRS 8.3, 8.5): an update is the installer plus RELEASE-MANIFEST.json, which lists each file
 * with its size and SHA-256 and carries an Ed25519 signature of the publisher. The server verifies both before it offers
 * an installer (Settings -> System Info -> Software updates; lib/updates.js).
 *
 *   node server/tools/release-sign.js keygen <name> [--out DIR]
 *        Ed25519 key pair; keep <name>.private.pem off the servers, add <name>.public.pem as a trusted release key.
 *   node server/tools/release-sign.js sign --key NAME.private.pem [--dir release] [--version 1.0.1] FILE...
 *        Writes <dir>/RELEASE-MANIFEST.json for the given files (names relative to <dir>).
 *   node server/tools/release-sign.js verify <dir>/RELEASE-MANIFEST.json --pub NAME.public.pem
 *
 * Signed bytes: "ghn-release/1\n" + canonical JSON of the manifest without its "signature" member.
 * This is independent of Windows code signing (Authenticode), which needs a certificate from a public CA.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const RS = require('../src/lib/releaseManifest');
const keygen = RS.keygen, sign = RS.sign, verify = RS.verify, sha256File = RS.sha256File;

if (require.main === module) {
  const a = process.argv.slice(2);
  const opt = function (n, d) { const i = a.indexOf('--' + n); return i >= 0 ? a[i + 1] : d; };
  try {
    if (a[0] === 'keygen') { const k = keygen(a[1] || 'release', opt('out', '.')); console.log('private key: ' + k.private + ' (keep it off the servers)\npublic key:  ' + k.public + '\nkey id:      ' + k.key_id); }
    else if (a[0] === 'sign') {
      const dir = opt('dir', 'release');
      const files = a.slice(1).filter(function (x, i, arr) { return x.indexOf('--') !== 0 && (i === 0 || arr[i - 1].indexOf('--') !== 0); });
      if (!files.length) throw new Error('Name the files to sign');
      const version = opt('version', require('../../package.json').version);
      const m = sign(dir, files, fs.readFileSync(opt('key'), 'utf8'), version, opt('notes', ''));
      fs.writeFileSync(path.join(dir, 'RELEASE-MANIFEST.json'), JSON.stringify(m, null, 1));
      console.log('written ' + path.join(dir, 'RELEASE-MANIFEST.json') + ' for ' + files.length + ' file(s), version ' + version + ', key id ' + m.signature.key_id);
    } else if (a[0] === 'verify') {
      const m = JSON.parse(fs.readFileSync(a[1], 'utf8')); const dir = path.dirname(a[1]);
      if (!verify(m, fs.readFileSync(opt('pub'), 'utf8'))) { console.log('signature INVALID'); process.exit(1); }
      const bad = m.files.filter(function (f) { const p = path.join(dir, f.name); return !fs.existsSync(p) || sha256File(p) !== f.sha256; });
      console.log(bad.length ? 'signature valid, but these files are missing or changed: ' + bad.map(function (f) { return f.name; }).join(', ') : 'signature valid, ' + m.files.length + ' file(s) intact');
      process.exit(bad.length ? 1 : 0);
    } else { console.log(fs.readFileSync(__filename, 'utf8').split('*/')[0]); process.exit(1); }
  } catch (e) { console.error(e.message); process.exit(1); }
}

module.exports = RS;
