// Next.js 12 config. Modules resolve from the shared ../node_modules.
// GHN_DESKTOP=1 builds the static export for the desktop app (server/tools/build-desktop.js): separate build folder,
// so it never disturbs a running `next dev`, and the UI calls the API on its own origin.
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

const desktop = process.env.GHN_DESKTOP === '1';
const securityHeaders = [{ key: 'X-Frame-Options', value: 'DENY' }, { key: 'X-Content-Type-Options', value: 'nosniff' }, { key: 'Referrer-Policy', value: 'no-referrer' }];

module.exports = {
  reactStrictMode: true,
  poweredByHeader: false,
  distDir: desktop ? '.next-desktop' : '.next',
  trailingSlash: desktop, // /greenhouse/ -> greenhouse/index.html in the export
  env: { NEXT_PUBLIC_API_URL: desktop ? 'same-origin' : (process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000') },
  // In the desktop build the API server sets these headers on the exported files instead.
  ...(desktop ? {} : { async headers() { return [{ source: '/:path*', headers: securityHeaders }]; } })
};
