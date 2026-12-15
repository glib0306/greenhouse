'use strict';
/** HTTPS status and the local CA certificate (lib/tls.js). The CA certificate is public: clients need it before they trust the server. */
const os = require('os');
const { Router, notFound, conflict } = require('../lib/http');
const { requirePerm, audit } = require('../lib/auth');
const config = require('../config');
const tls = require('../lib/tls');

const pub = new Router();
const r = new Router();
let state = { listening: false, error: null, server: null };

/** Called by server.js with the HTTPS server (or the error that stopped it). */
function attach(s) { state = Object.assign(state, s); }
/** Re-checks names and expiry; a new certificate is loaded into the running server without a restart. */
function refresh() {
  if (!state.server) return false;
  const t = tls.ensure();
  if (t.issued) { state.server.setSecureContext({ key: t.key, cert: t.cert }); console.log('[tls] server certificate reissued'); }
  return t.issued;
}

pub.get('/tls/ca.crt', function (req, res) {
  const pem = tls.caPem();
  if (!pem) throw notFound('HTTPS is not set up on this server');
  res.writeHead(200, { 'Content-Type': 'application/x-x509-ca-cert', 'Content-Disposition': 'attachment; filename="greenhouse-iims-ca.crt"', 'Cache-Control': 'no-store' });
  res.end(pem);
});

r.get('/tls/info', requirePerm('settings:read'), async function () {
  const i = tls.info();
  const names = (i.server ? i.server.ip.concat(i.server.dns) : []).filter(function (h) { return h !== 'localhost' && h !== '127.0.0.1'; });
  return { enabled: config.https, listening: state.listening, error: state.error, https_port: config.httpsPort, http_port: config.port, http_lan: config.httpLan,
    host: os.hostname(), urls: names.map(function (h) { return 'https://' + h + ':' + config.httpsPort; }), ca: i.ca, server: i.server };
});
r.post('/tls/renew', requirePerm('settings:write'), async function (req) {
  if (!state.server) throw conflict('HTTPS is not running' + (state.error ? ': ' + state.error : ''));
  const t = tls.renew();
  state.server.setSecureContext({ key: t.key, cert: t.cert });
  await audit(req, 'renew', 'tls', null, { names: tls.info().server });
  return { ok: true, server: tls.info().server };
});

module.exports = { pub: pub, router: r, attach: attach, refresh: refresh };
