'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { test } = require('../harness');
const auth = require('../../src/lib/auth');
const rm = require('../../src/lib/releaseManifest');

test('token: signed token verifies and carries its claims', function () {
  const t = auth.sign({ sub: 5, tv: 2 }, 60);
  const c = auth.verify(t);
  assert.strictEqual(c.sub, 5); assert.strictEqual(c.tv, 2); assert.ok(c.exp > c.iat);
});
test('token: a changed payload or signature is refused', function () {
  const t = auth.sign({ sub: 5, tv: 0 }, 60).split('.');
  const forged = Buffer.from(JSON.stringify({ sub: 1, tv: 0, exp: 9999999999 })).toString('base64').replace(/=+$/, '');
  assert.strictEqual(auth.verify(t[0] + '.' + forged + '.' + t[2]), null);
  assert.strictEqual(auth.verify(t[0] + '.' + t[1] + '.AAAA'), null);
  assert.strictEqual(auth.verify('nonsense'), null);
});
test('token: an expired token is refused', function () { assert.strictEqual(auth.verify(auth.sign({ sub: 1 }, -10)), null); });
test('password policy: 8+ characters with letters and digits', function () {
  ['short1', 'allletters', '12345678', ''].forEach(function (p) { assert.throws(function () { auth.checkPasswordPolicy(p); }, /at least 8/); });
  auth.checkPasswordPolicy('Greenhouse2026');
});
test('password hash: scrypt, salted, verifies only the right password', async function () {
  const h1 = await auth.hashPassword('Tomato123'), h2 = await auth.hashPassword('Tomato123');
  assert.ok(/^scrypt\$/.test(h1)); assert.notStrictEqual(h1, h2);
  assert.strictEqual(await auth.verifyPassword('Tomato123', h1), true);
  assert.strictEqual(await auth.verifyPassword('Tomato124', h1), false);
  assert.strictEqual(await auth.verifyPassword('Tomato123', 'garbage'), false);
});
test('permissions: exact, module wildcard and admin', function () {
  assert.ok(auth.can({ permissions: ['reports:read'] }, 'reports:read'));
  assert.ok(!auth.can({ permissions: ['reports:read'] }, 'reports:write'));
  assert.ok(auth.can({ permissions: ['reports:*'] }, 'reports:write'));
  assert.ok(auth.can({ permissions: ['*'] }, 'finance:read'));
  assert.ok(!auth.can(null, 'reports:read'));
});
test('release manifest: canonical JSON is key-order independent', function () {
  assert.strictEqual(rm.canonical({ b: 1, a: [2, { d: 3, c: 4 }] }), rm.canonical({ a: [2, { c: 4, d: 3 }], b: 1 }));
});
test('release manifest: ed25519 signature verifies; any change to a file entry breaks it', function () {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ghn-unit-'));
  try {
    fs.writeFileSync(path.join(dir, 'app.bin'), 'payload');
    const k = crypto.generateKeyPairSync('ed25519', { publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });
    const m = rm.sign(dir, ['app.bin'], k.privateKey, '1.2.3', 'test');
    assert.strictEqual(m.files[0].sha256, crypto.createHash('sha256').update('payload').digest('hex'));
    assert.strictEqual(rm.verify(m, k.publicKey), true);
    const bad = JSON.parse(JSON.stringify(m)); bad.files[0].sha256 = '0'.repeat(64);
    assert.strictEqual(rm.verify(bad, k.publicKey), false);
    const other = crypto.generateKeyPairSync('ed25519', { publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });
    assert.strictEqual(rm.verify(m, other.publicKey), false);
  } finally { fs.rmdirSync(dir, { recursive: true }); }
});
