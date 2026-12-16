'use strict';
/**
 * Reorder alarms (SRS 3.10): an active material whose stock falls below its minimum (materials.min_stock) raises a
 * minor alarm stock:<material id> with the quantity on order; the alarm clears once stock (or stock plus what is on
 * order, when inventory.alarm_on_order is 'true') is back at the minimum. Runs every 15 minutes and after start.
 * Purchase suggestions (Purchasing) are unchanged; this makes the shortage visible in the alarm list and log.
 */
const db = require('../db');

async function check() {
  const engine = require('../cps/engine');
  const rows = await db.query("SELECT m.id, m.code, m.name, m.name_zh, m.unit, m.current_stock, m.min_stock, " +
    "IFNULL((SELECT SUM(GREATEST(0, l.quantity - l.received_qty)) FROM purchase_order_lines l JOIN purchase_orders po ON po.id=l.purchase_order_id WHERE l.material_id=m.id AND po.status IN ('ordered','partial')),0) AS on_order " +
    "FROM materials m WHERE m.status='active' AND m.min_stock > 0");
  const st = await db.one("SELECT svalue FROM settings WHERE skey='inventory.alarm_on_order'");
  const countOrder = st && st.svalue === 'true';
  const open = new Set((await db.query("SELECT alarm_key FROM alarms WHERE alarm_key LIKE 'stock:%' AND status IN ('active','acknowledged')")).map(function (a) { return a.alarm_key; }));
  let raised = 0, cleared = 0;
  for (const m of rows) {
    const key = 'stock:' + m.id; const have = Number(m.current_stock) + (countOrder ? Number(m.on_order) : 0);
    if (have < Number(m.min_stock)) {
      if (!open.has(key)) {
        await engine.raiseAlarm(key, { greenhouse_id: null, level: 'minor', metric: 'stock', value: Number(m.current_stock),
          message_en: m.code + ' ' + m.name + ': stock ' + Number(m.current_stock) + ' ' + m.unit + ' below the minimum ' + Number(m.min_stock) + (Number(m.on_order) > 0 ? ' (' + Number(m.on_order) + ' on order)' : ' - nothing on order'),
          message_zh: m.code + ' ' + (m.name_zh || m.name) + '：库存 ' + Number(m.current_stock) + ' ' + m.unit + ' 低于最低库存 ' + Number(m.min_stock) + (Number(m.on_order) > 0 ? '（在途 ' + Number(m.on_order) + '）' : '，无在途订单') });
        raised++;
      }
    } else if (open.has(key)) { engine.state.openAlarms.set(key, null); await engine.clearAlarm(key, null, m.code + ': stock back at or above the minimum', m.code + '：库存已恢复到最低库存以上'); cleared++; }
  }
  return { checked: rows.length, raised: raised, cleared: cleared };
}

let timer = null;
function start() {
  if (timer) return;
  const run = function () { check().catch(function (e) { console.error('[stock alerts]', e.message); }); };
  setTimeout(run, 25000);
  timer = setInterval(run, 15 * 60 * 1000);
  if (timer.unref) timer.unref();
}

module.exports = { check: check, start: start };
