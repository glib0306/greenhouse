'use strict';
/** Signed release manifests: shared by server/tools/release-sign.js (signing) and lib/updates.js (verification). */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const FORMAT = 'ghn-release/1';

function canonical(v) {
  if (Array.isArray(v)) return '[' + v.map(canonical).join(',') + ']';
  if (v && typeof v === 'object') return '{' + Object.keys(v).sort().map(function (k) { return JSON.stringify(k) + ':' + canonical(v[k]); }).join(',') + '}';
  return JSON.stringify(v);
}
function keyId(pubPem) { return crypto.createHash('sha256').update(crypto.createPublicKey(pubPem).export({ type: 'spki', format: 'der' })).digest('hex').slice(0, 16); }
function sha256File(f) { return crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex'); }
function body(m) { const c = Object.assign({}, m); delete c.signature; return Buffer.from(FORMAT + '\n' + canonical(c), 'utf8'); }

function keygen(name, dir) {
  const k = crypto.generateKeyPairSync('ed25519', { publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, name + '.private.pem'), k.privateKey, { mode: 0o600 });
  fs.writeFileSync(path.join(dir, name + '.public.pem'), k.publicKey);
  return { private: path.join(dir, name + '.private.pem'), public: path.join(dir, name + '.public.pem'), key_id: keyId(k.publicKey), public_pem: k.publicKey };
}

/** Builds and signs a manifest for files in `dir`. */
function sign(dir, files, privatePem, version, notes) {
  const priv = crypto.createPrivateKey(privatePem);
  const pub = crypto.createPublicKey(priv).export({ type: 'spki', format: 'pem' });
  const m = { format: FORMAT, product: 'Greenhouse IIMS', version: version, created: new Date().toISOString(), notes: notes || '',
    files: files.map(function (f) { const full = path.join(dir, f); return { name: f.replace(/\\/g, '/'), size: fs.statSync(full).size, sha256: sha256File(full) }; }) };
  m.signature = { alg: 'ed25519', key_id: keyId(pub), value: crypto.sign(null, body(m), priv).toString('base64') };
  return m;
}
function verify(m, pubPem) { return crypto.verify(null, body(m), crypto.createPublicKey(pubPem), Buffer.from(m.signature.value, 'base64')); }

module.exports = { keygen: keygen, sign: sign, verify: verify, body: body, keyId: keyId, canonical: canonical, sha256File: sha256File, FORMAT: FORMAT };
