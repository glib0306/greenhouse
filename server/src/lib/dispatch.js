'use strict';
/**
 * Runs an API request inside the server, as if it came from the caller: same router, authentication,
 * permissions, validation, business rules and audit log. Used by sync push (routes/sync.js) so a change made
 * offline on a device goes through exactly the checks it would meet online.
 */
const { Readable } = require('stream');

let handler = null;
function setHandler(h) { handler = h; }

/** -> Promise<{ status, body }>. `from` is the original request (its Authorization header and address are reused). */
function call(from, method, path, body) {
  if (!handler) return Promise.reject(new Error('dispatch handler not set'));
  return new Promise(function (resolve) {
    const data = body === undefined || body === null ? '' : JSON.stringify(body);
    let sent = false;
    const req = new Readable({ read: function () { if (!sent && data.length) { sent = true; this.push(Buffer.from(data)); } else this.push(null); } });
    req.method = method; req.url = '/api' + path;
    req.headers = { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(data)), authorization: from.headers.authorization || '', 'user-agent': 'ghn-sync', 'x-ghn-sync': '1' };
    req.socket = { remoteAddress: (from.socket && from.socket.remoteAddress) || '' };
    req.connection = req.socket;
    let status = 200; const chunks = [];
    const res = {
      headersSent: false, writableEnded: false, statusCode: 200,
      setHeader: function () {}, getHeader: function () { return undefined; }, removeHeader: function () {},
      writeHead: function (s) { status = s; this.statusCode = s; this.headersSent = true; return this; },
      write: function (c) { if (c) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(String(c))); return true; },
      end: function (c) { if (c) this.write(c); this.writableEnded = true; let out = Buffer.concat(chunks).toString('utf8'); try { out = out ? JSON.parse(out) : null; } catch (e) { /* not JSON */ } resolve({ status: status, body: out }); },
      on: function () { return this; }, once: function () { return this; }
    };
    Promise.resolve(handler(req, res)).catch(function (e) { resolve({ status: 500, body: { error: 'internal', message: e.message } }); });
  });
}

module.exports = { setHandler: setHandler, call: call };
