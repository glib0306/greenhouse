'use strict';
const assert = require('assert');
const http = require('http');
const { test } = require('../harness');
const cam = require('../../src/lib/cameraCapture');
const commLog = require('../../src/lib/commLog');

function png(w, h) {
  const { PNG } = require('pngjs'); const p = new PNG({ width: w, height: h });
  for (let i = 0; i < w * h; i++) { p.data[i * 4] = 40; p.data[i * 4 + 1] = 160; p.data[i * 4 + 2] = 50; p.data[i * 4 + 3] = 255; }
  return PNG.sync.write(p);
}
// smallest JPEG header that carries a frame size: SOI, APP0 (JFIF), SOF0 with 480x640
function jpegHeader() {
  return Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00,
    0xff, 0xc0, 0x00, 0x11, 0x08, 0x01, 0xe0, 0x02, 0x80, 0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01, 0xff, 0xd9]);
}
function serve(handler) {
  return new Promise(function (res) { const s = http.createServer(handler); s.listen(0, '127.0.0.1', function () { res({ url: 'http://127.0.0.1:' + s.address().port, close: function () { s.close(); } }); }); });
}

test('camera: snapshot URL and options checked', function () {
  assert.deepStrictEqual(cam.validate('http://192.168.1.64/snapshot.jpg', '{"interval_min":60,"hours":[6,20]}'), { interval_min: 60, hours: [6, 20] });
  assert.throws(function () { cam.validate('rtsp://192.168.1.64/stream1'); }, /http:\/\/ or https:\/\//);
  assert.throws(function () { cam.validate('http://admin:secret@192.168.1.64/snap.jpg'); }, /GHN_CAMERA_USERNAME/);
  assert.throws(function () { cam.validate('not a url'); }, /snapshot URL/);
  assert.throws(function () { cam.validate('http://cam/s.jpg', '{"interval_min":2}'); }, /5 or more/);
  assert.throws(function () { cam.validate('http://cam/s.jpg', '{"hours":[20,6]}'); }, /from < to/);
  assert.throws(function () { cam.validate('http://cam/s.jpg', '{"password":"x"}'); }, /unknown camera option password/);
});
test('camera: image size read from PNG and JPEG headers', function () {
  assert.deepStrictEqual(cam.imageSize(png(64, 48), 'image/png'), { w: 64, h: 48 });
  assert.deepStrictEqual(cam.imageSize(jpegHeader(), 'image/jpeg'), { w: 640, h: 480 });
});
test('camera: fetch a still image; HTTP errors, non-images, oversize and timeouts are reported', async function () {
  const img = png(32, 32);
  const srv = await serve(function (req, res) {
    if (req.url === '/ok.png') { res.writeHead(200, { 'Content-Type': 'image/png' }); return res.end(img); }
    if (req.url === '/auth') { res.writeHead(401, { 'WWW-Authenticate': 'Digest realm="cam"' }); return res.end(); }
    if (req.url === '/html') { res.writeHead(200, { 'Content-Type': 'text/html' }); return res.end('<html>login</html>'); }
    if (req.url === '/big') { res.writeHead(200, { 'Content-Type': 'image/jpeg' }); return res.end(Buffer.concat([jpegHeader(), Buffer.alloc(3000)])); }
    if (req.url === '/slow') return; // never answers
    res.writeHead(404); res.end();
  });
  try {
    const s = await cam.fetchSnapshot(srv.url + '/ok.png');
    assert.strictEqual(s.mime, 'image/png'); assert.strictEqual(s.buf.length, img.length);
    await assert.rejects(cam.fetchSnapshot(srv.url + '/auth'), /401.*Digest/);
    await assert.rejects(cam.fetchSnapshot(srv.url + '/html'), /did not return a JPEG or PNG/);
    await assert.rejects(cam.fetchSnapshot(srv.url + '/big', { maxBytes: 1000 }), /larger than 1 kB/);
    await assert.rejects(cam.fetchSnapshot(srv.url + '/nothing'), /HTTP 404/);
    await assert.rejects(cam.fetchSnapshot(srv.url + '/slow', { timeoutMs: 300 }), /no answer within 0.3 s/);
    await assert.rejects(cam.fetchSnapshot('http://127.0.0.1:1/x.jpg', { timeoutMs: 2000 }), /refused|ECONN|no answer/);
  } finally { srv.close(); }
});
test('communication log: ring per device, newest first, stats and filters', function () {
  const id = 'unit-' + Date.now();
  for (let i = 0; i < 105; i++) commLog.record(id, { dir: i % 10 === 0 ? 'write' : 'read', ok: i % 7 !== 0, ms: 10, detail: 'n=' + i, error: i % 7 === 0 ? 'timeout' : null });
  const all = commLog.get(id);
  assert.strictEqual(all.entries.length, commLog.PER_DEVICE); assert.strictEqual(all.entries[0].detail, 'n=104');
  assert.strictEqual(all.stats.ok + all.stats.fail, 105); assert.strictEqual(all.stats.fail, 15); assert.strictEqual(all.stats.avg_ms, 10);
  assert.ok(commLog.get(id, { errors: true }).entries.every(function (e) { return !e.ok && e.error === 'timeout'; }));
  assert.ok(commLog.get(id, { dir: 'write' }).entries.every(function (e) { return e.dir === 'write'; }));
  assert.strictEqual(commLog.summarize([{ metric: 'temperature', value: 21.4567, unit: '°C' }, { metric: 'humidity', value: 63, unit: '%' }]), 'temperature=21.457 °C, humidity=63 %');
  commLog.clear(id); assert.strictEqual(commLog.get(id).entries.length, 0);
});
