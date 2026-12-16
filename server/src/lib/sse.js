'use strict';
/** Server-Sent Events hub for live updates (readings, alarms, device states, irrigation). */
const clients = new Set();
const listeners = []; // other live channels (lib/ws.js) receive the same events

function subscribe(req, res) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.write('retry: 3000\n\n');
  const c = { res: res, user: req.user };
  clients.add(c);
  const ping = setInterval(function () { res.write(': ping\n\n'); }, 20000);
  req.on('close', function () { clearInterval(ping); clients.delete(c); });
}

function publish(type, data) {
  const msg = 'event: ' + type + '\ndata: ' + JSON.stringify(data) + '\n\n';
  clients.forEach(function (c) { try { c.res.write(msg); } catch (e) { clients.delete(c); } });
  listeners.forEach(function (fn) { try { fn(type, data); } catch (e) { console.error('[live]', e.message); } });
}
function onPublish(fn) { listeners.push(fn); }

module.exports = { subscribe: subscribe, publish: publish, onPublish: onPublish, count: function () { return clients.size; } };
