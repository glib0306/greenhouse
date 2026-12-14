'use strict';
/**
 * Serves the exported UI (desktop build) from config.uiDir. Read-only, GET/HEAD only, no directory listing,
 * and no path can escape uiDir. /greenhouse resolves to greenhouse/index.html (Next export with trailingSlash).
 */
const fs = require('fs');
const path = require('path');

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.woff': 'font/woff', '.txt': 'text/plain; charset=utf-8', '.map': 'application/json' };

function createStatic(root) {
  const base = path.resolve(root);
  function file(p) { try { const st = fs.statSync(p); return st.isFile() ? p : null; } catch (e) { return null; } }
  return function serve(req, res) {
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405, { Allow: 'GET, HEAD' }); res.end(); return; }
    let rel;
    try { rel = decodeURIComponent(String(req.url).split('?')[0].split('#')[0]); } catch (e) { res.writeHead(400); res.end(); return; }
    const target = path.resolve(base, '.' + path.posix.normalize('/' + rel));
    if (target !== base && target.indexOf(base + path.sep) !== 0) { res.writeHead(403); res.end(); return; }
    const found = file(target) || file(target + '.html') || file(path.join(target, 'index.html'));
    const notFound = !found;
    const send = found || file(path.join(base, '404.html')) || file(path.join(base, 'index.html'));
    if (!send) { res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('Not found'); return; }
    const ext = path.extname(send).toLowerCase();
    // Hashed build assets can be cached for good; pages must always be revalidated.
    const immutable = /[\\/]_next[\\/]static[\\/]/.test(send);
    res.writeHead(notFound ? 404 : 200, {
      'Content-Type': TYPES[ext] || 'application/octet-stream',
      'Cache-Control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
      'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer'
    });
    if (req.method === 'HEAD') { res.end(); return; }
    fs.createReadStream(send).on('error', function () { res.end(); }).pipe(res);
  };
}

module.exports = { createStatic: createStatic };
