'use strict';
/**
 * HTTPS for the local network (SRS 8.3 "encrypted local communications"), fully offline.
 *
 * On first start a private certificate authority is created in <data>/tls (10 years), then a server certificate
 * signed by it for every name and address this PC answers on: localhost, the host name, <host>.local, 127.0.0.1,
 * each LAN IPv4 address and anything listed in GHN_TLS_HOSTS. Install the CA certificate once on each client
 * (Settings -> System Info -> Download CA certificate); after that browsers and the Android app trust this server
 * without warnings, also after the server certificate is renewed.
 *
 * The server certificate is reissued (same CA) when an address is missing from it or it expires within 30 days.
 * Private keys never leave <data>/tls (keep the folder private; it is not part of database backups).
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const config = require('../config');

const DIR = path.join(config.dataDir, 'tls');
const F = { caKey: path.join(DIR, 'ca.key'), caCrt: path.join(DIR, 'ca.crt'), key: path.join(DIR, 'server.key'), crt: path.join(DIR, 'server.crt'), meta: path.join(DIR, 'server.json') };
const LEAF_DAYS = 397, CA_DAYS = 3650, RENEW_DAYS = 30;

let rs = null;
function lib() { if (!rs) rs = require('jsrsasign'); return rs; }
function keyPair() { return crypto.generateKeyPairSync('rsa', { modulusLength: 2048, publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } }); }
function utc(d) { return d.toISOString().replace(/[-:T]/g, '').slice(2, 14) + 'Z'; }
function write(f, s, secret) { fs.writeFileSync(f, s, secret ? { mode: 0o600 } : undefined); }
function derOf(pem) { return Buffer.from(pem.replace(/-----[^-]+-----/g, '').replace(/\s+/g, ''), 'base64'); }
function fingerprint(pem) { return crypto.createHash('sha256').update(derOf(pem)).digest('hex').toUpperCase().match(/.{2}/g).join(':'); }
function notAfter(pem) { const x = new (lib().X509)(); x.readCertPEM(pem); const z = x.getNotAfter(); return new Date(Date.UTC(2000 + Number(z.slice(0, 2)), Number(z.slice(2, 4)) - 1, Number(z.slice(4, 6)), Number(z.slice(6, 8)), Number(z.slice(8, 10)), Number(z.slice(10, 12)))); }

/** Names and addresses the server certificate must cover. */
function wantedNames() {
  const host = os.hostname().toLowerCase();
  const dns = ['localhost', host, host + '.local'];
  const ip = ['127.0.0.1'];
  const ifs = os.networkInterfaces();
  Object.keys(ifs).forEach(function (n) { (ifs[n] || []).forEach(function (a) { if (a.family === 'IPv4' && !a.internal) ip.push(a.address); }); });
  String(process.env.GHN_TLS_HOSTS || '').split(',').map(function (s) { return s.trim(); }).filter(Boolean).forEach(function (h) { (/^\d{1,3}(\.\d{1,3}){3}$/.test(h) ? ip : dns).push(h.toLowerCase()); });
  const uniq = function (a) { return a.filter(function (v, i) { return a.indexOf(v) === i; }); };
  return { dns: uniq(dns), ip: uniq(ip) };
}

function makeCa() {
  const k = keyPair();
  const name = '/CN=Greenhouse IIMS local CA (' + os.hostname() + ')/O=Greenhouse IIMS';
  const now = new Date();
  const c = new (lib().KJUR.asn1.x509.Certificate)({ version: 3, serial: { hex: '01' + crypto.randomBytes(8).toString('hex') }, issuer: { str: name }, subject: { str: name },
    notbefore: utc(new Date(now.getTime() - 3600e3)), notafter: utc(new Date(now.getTime() + CA_DAYS * 864e5)), sbjpubkey: k.publicKey, sigalg: 'SHA256withRSA', cakey: k.privateKey,
    ext: [{ extname: 'basicConstraints', critical: true, cA: true, pathLen: 0 }, { extname: 'keyUsage', critical: true, names: ['keyCertSign', 'cRLSign'] }, { extname: 'subjectKeyIdentifier', kid: k.publicKey }] });
  write(F.caKey, k.privateKey, true); write(F.caCrt, c.getPEM());
}

function makeLeaf(names) {
  const caKey = fs.readFileSync(F.caKey, 'utf8'), caCrt = fs.readFileSync(F.caCrt, 'utf8');
  const x = new (lib().X509)(); x.readCertPEM(caCrt);
  const k = keyPair();
  const now = new Date();
  const alt = names.dns.map(function (d) { return { dns: d }; }).concat(names.ip.map(function (i) { return { ip: i }; }));
  const c = new (lib().KJUR.asn1.x509.Certificate)({ version: 3, serial: { hex: '02' + crypto.randomBytes(8).toString('hex') }, issuer: { str: x.getSubjectString() }, subject: { str: '/CN=' + os.hostname() + '/O=Greenhouse IIMS' },
    notbefore: utc(new Date(now.getTime() - 3600e3)), notafter: utc(new Date(now.getTime() + LEAF_DAYS * 864e5)), sbjpubkey: k.publicKey, sigalg: 'SHA256withRSA', cakey: caKey,
    ext: [{ extname: 'basicConstraints', critical: true, cA: false }, { extname: 'keyUsage', critical: true, names: ['digitalSignature', 'keyEncipherment'] },
      { extname: 'extKeyUsage', array: [{ name: 'serverAuth' }] }, { extname: 'subjectAltName', array: alt },
      { extname: 'subjectKeyIdentifier', kid: k.publicKey }, { extname: 'authorityKeyIdentifier', kid: caCrt }] });
  write(F.key, k.privateKey, true); write(F.crt, c.getPEM());
  write(F.meta, JSON.stringify({ dns: names.dns, ip: names.ip, issued_at: now.toISOString() }, null, 1));
}

/** Creates the CA and server certificate when missing, reissues the server certificate when needed. */
function ensure() {
  fs.mkdirSync(DIR, { recursive: true });
  let issued = false;
  if (!fs.existsSync(F.caKey) || !fs.existsSync(F.caCrt)) { makeCa(); try { fs.unlinkSync(F.crt); } catch (e) { /* none yet */ } }
  const want = wantedNames();
  let meta = null;
  try { meta = JSON.parse(fs.readFileSync(F.meta, 'utf8')); } catch (e) { meta = null; }
  const covered = meta && want.dns.every(function (d) { return meta.dns.indexOf(d) >= 0; }) && want.ip.every(function (i) { return meta.ip.indexOf(i) >= 0; });
  const fresh = fs.existsSync(F.crt) && fs.existsSync(F.key) && notAfter(fs.readFileSync(F.crt, 'utf8')).getTime() - Date.now() > RENEW_DAYS * 864e5;
  if (!covered || !fresh) {
    // keep names from the old certificate too (a laptop that moves between networks keeps working on both)
    if (meta && fresh) { want.dns = want.dns.concat(meta.dns.filter(function (d) { return want.dns.indexOf(d) < 0; })); want.ip = want.ip.concat(meta.ip.filter(function (i) { return want.ip.indexOf(i) < 0; })).slice(0, 40); }
    makeLeaf(want); issued = true;
  }
  return { key: fs.readFileSync(F.key), cert: fs.readFileSync(F.crt), issued: issued };
}

function info() {
  const out = { dir: DIR, ca: null, server: null };
  if (fs.existsSync(F.caCrt)) { const p = fs.readFileSync(F.caCrt, 'utf8'); out.ca = { fingerprint_sha256: fingerprint(p), not_after: notAfter(p).toISOString().slice(0, 10) }; }
  if (fs.existsSync(F.crt)) {
    const p = fs.readFileSync(F.crt, 'utf8'); let meta = {};
    try { meta = JSON.parse(fs.readFileSync(F.meta, 'utf8')); } catch (e) { /* no meta */ }
    out.server = { fingerprint_sha256: fingerprint(p), not_after: notAfter(p).toISOString().slice(0, 10), dns: meta.dns || [], ip: meta.ip || [], issued_at: meta.issued_at || null };
  }
  return out;
}
function caPem() { return fs.existsSync(F.caCrt) ? fs.readFileSync(F.caCrt, 'utf8') : null; }
/** Forces a new server certificate (same CA), e.g. after adding names to GHN_TLS_HOSTS. */
function renew() { if (fs.existsSync(F.meta)) fs.unlinkSync(F.meta); return ensure(); }

module.exports = { ensure: ensure, info: info, caPem: caPem, renew: renew, wantedNames: wantedNames, DIR: DIR };
