'use strict';
/**
 * Diagnosis model packages (lib/diagnosis.js): keys, signing, checking.
 *
 *   node server/tools/model-package.js keygen <name> [--out DIR]
 *        Ed25519 key pair: <name>.private.pem (keep secret, off the server) and <name>.public.pem
 *        (add it on the server: Crop Vision -> Diagnosis -> Trusted publishers).
 *   node server/tools/model-package.js pack --onnx MODEL.onnx --card CARD.json --key NAME.private.pem --out MODEL.ghnmodel
 *        Checks the card, embeds the model, signs. Copy the .ghnmodel to a USB stick or <data>/model-inbox.
 *   node server/tools/model-package.js verify MODEL.ghnmodel --pub NAME.public.pem
 *   node server/tools/model-package.js test-model --key NAME.private.pem --out test.ghnmodel
 *        A TEST-ONLY package (mean colour -> 3 labels) to check the import / validation / diagnosis pipeline.
 *        It is not a diagnosis model and is marked test_only everywhere it appears.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const FORMAT = 'ghn-model/1';

function canonical(v) {
  if (Array.isArray(v)) return '[' + v.map(canonical).join(',') + ']';
  if (v && typeof v === 'object') return '{' + Object.keys(v).sort().map(function (k) { return JSON.stringify(k) + ':' + canonical(v[k]); }).join(',') + '}';
  return JSON.stringify(v);
}
function keyId(pubPem) { return crypto.createHash('sha256').update(crypto.createPublicKey(pubPem).export({ type: 'spki', format: 'der' })).digest('hex').slice(0, 16); }

function keygen(name, dir) {
  const k = crypto.generateKeyPairSync('ed25519', { publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, name + '.private.pem'), k.privateKey, { mode: 0o600 });
  fs.writeFileSync(path.join(dir, name + '.public.pem'), k.publicKey);
  return { private: path.join(dir, name + '.private.pem'), public: path.join(dir, name + '.public.pem'), key_id: keyId(k.publicKey), public_pem: k.publicKey };
}

/** -> package object; `card` must describe the model (see lib/diagnosis.js). */
function pack(onnx, card, privatePem) {
  const sha = crypto.createHash('sha256').update(onnx).digest('hex');
  const priv = crypto.createPrivateKey(privatePem);
  const pub = crypto.createPublicKey(priv).export({ type: 'spki', format: 'pem' });
  const value = crypto.sign(null, Buffer.from(FORMAT + '\n' + canonical(card) + '\n' + sha, 'utf8'), priv).toString('base64');
  return { format: FORMAT, card: card, onnx_sha256: sha, onnx_base64: onnx.toString('base64'), signature: { alg: 'ed25519', key_id: keyId(pub), value: value } };
}
function verify(pkg, pubPem) {
  const onnx = Buffer.from(pkg.onnx_base64, 'base64');
  const sha = crypto.createHash('sha256').update(onnx).digest('hex');
  if (sha !== pkg.onnx_sha256) return { ok: false, reason: 'model SHA-256 mismatch' };
  const ok = crypto.verify(null, Buffer.from(FORMAT + '\n' + canonical(pkg.card) + '\n' + sha, 'utf8'), crypto.createPublicKey(pubPem), Buffer.from(pkg.signature.value, 'base64'));
  return { ok: ok, reason: ok ? 'signature valid (key id ' + pkg.signature.key_id + ')' : 'signature invalid' };
}

/** TEST-ONLY pipeline model: green -> HEALTHY, white -> POWDERY, yellow -> DEF-N, from the mean colour alone. */
function testModel() {
  const onnx = require('../src/lib/onnxWriter').meanColourClassifier([[-4, 6, -4], [3, 3, 3], [4, 4, -8]], [0, -6, -2], 32);
  const card = { kind: 'diagnosis', name: 'Pipeline test (mean colour)', version: '0.0.1', publisher: 'Greenhouse IIMS tests', test_only: true,
    crops: ['*'], input: { size: 32, mean: [0, 0, 0], std: [1, 1, 1], scale: 255 },
    labels: [{ code: 'HEALTHY', type: 'healthy', name_en: 'Healthy', name_zh: '健康' }, { code: 'POWDERY', type: 'pest', name_en: 'Powdery mildew', name_zh: '白粉病' }, { code: 'DEF-N', type: 'nutrient', name_en: 'Nitrogen deficiency', name_zh: '缺氮' }],
    training: { images: 0, source: 'none: hand-set weights on mean colour, for pipeline tests only' },
    validation: { images: 0, accuracy: null, dataset: 'none' },
    description: 'TEST ONLY. Classifies by the average colour of the photo. Not a diagnosis model: never use it on real crops.' };
  return { onnx: onnx, card: card };
}

if (require.main === module) {
  const a = process.argv.slice(2);
  const opt = function (n, d) { const i = a.indexOf('--' + n); return i >= 0 ? a[i + 1] : d; };
  try {
    if (a[0] === 'keygen') { const k = keygen(a[1] || 'publisher', opt('out', '.')); console.log('private key: ' + k.private + ' (keep it off the server)\npublic key:  ' + k.public + '\nkey id:      ' + k.key_id); }
    else if (a[0] === 'pack') {
      const pkg = pack(fs.readFileSync(opt('onnx')), JSON.parse(fs.readFileSync(opt('card'), 'utf8')), fs.readFileSync(opt('key'), 'utf8'));
      fs.writeFileSync(opt('out'), JSON.stringify(pkg)); console.log('written ' + opt('out') + ' (key id ' + pkg.signature.key_id + ', model sha256 ' + pkg.onnx_sha256.slice(0, 16) + '…)');
    } else if (a[0] === 'verify') { const v = verify(JSON.parse(fs.readFileSync(a[1], 'utf8')), fs.readFileSync(opt('pub'), 'utf8')); console.log(v.reason); process.exit(v.ok ? 0 : 1); }
    else if (a[0] === 'test-model') { const t = testModel(); fs.writeFileSync(opt('out', 'test.ghnmodel'), JSON.stringify(pack(t.onnx, t.card, fs.readFileSync(opt('key'), 'utf8')))); console.log('TEST-ONLY package written: ' + opt('out', 'test.ghnmodel')); }
    else { console.log(fs.readFileSync(__filename, 'utf8').split('*/')[0]); process.exit(1); }
  } catch (e) { console.error(e.message); process.exit(1); }
}

module.exports = { keygen: keygen, pack: pack, verify: verify, testModel: testModel, keyId: keyId, canonical: canonical };
