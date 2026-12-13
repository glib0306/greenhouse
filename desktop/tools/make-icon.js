'use strict';
// Renders desktop/assets/icon.png (512x512, transparent corners) with Electron's offscreen renderer.
// Run: node_modules/electron/dist/electron.exe desktop/tools/make-icon.js
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');

const OUT = path.resolve(__dirname, '..', 'assets', 'icon.png');
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">' +
  '<defs><linearGradient id="bg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#0f2a4f"/><stop offset="1" stop-color="#061224"/></linearGradient>' +
  '<linearGradient id="lf" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#3fe07f"/><stop offset="1" stop-color="#12a04c"/></linearGradient></defs>' +
  '<rect x="16" y="16" width="480" height="480" rx="104" fill="url(#bg)"/>' +
  '<rect x="16" y="16" width="480" height="480" rx="104" fill="none" stroke="#1f7cff" stroke-opacity=".55" stroke-width="10"/>' +
  // Lucide "leaf" (ISC licence), scaled from its 24-unit grid
  '<g transform="translate(76 76) scale(15)" fill="none" stroke-linecap="round" stroke-linejoin="round">' +
  '<path d="M11 20A7 7 0 0 1 9.8 6.1C15.5 5 17 4.48 19 2c1 2 2 4.18 2 8 0 5.5-4.78 10-10 10Z" fill="url(#lf)" stroke="#7dffb0" stroke-width="1.1"/>' +
  '<path d="M2 21c0-3 1.85-5.36 5.08-6C9.5 14.52 12 13 13 12" stroke="#eaf2ff" stroke-width="1.6"/></g></svg>';

app.disableHardwareAcceleration();
app.whenReady().then(function () {
  const win = new BrowserWindow({ width: 512, height: 512, show: false, transparent: true, frame: false, webPreferences: { offscreen: true } });
  win.webContents.setFrameRate(5);
  let done = false;
  win.webContents.on('paint', function (e, dirty, image) {
    if (done || image.isEmpty()) return;
    const s = image.getSize(); if (s.width < 512) return;
    done = true;
    fs.mkdirSync(path.dirname(OUT), { recursive: true });
    fs.writeFileSync(OUT, image.toPNG());
    console.log('wrote', OUT, s);
    app.exit(0);
  });
  win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent('<html><body style="margin:0;background:transparent;overflow:hidden">' + SVG + '</body></html>'));
  setTimeout(function () { if (!done) { console.error('no paint'); app.exit(1); } }, 15000);
});
