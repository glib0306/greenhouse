'use strict';
/**
 * Versioned settings: write a set of settings as one numbered change with the old and new
 * value of every key that really changed (platformSchema.js). Used by PUT /settings,
 * PUT /planning/settings and rollbacks.
 */
const db = require('../db');

async function save(req, values, meta) {
  meta = meta || {};
  const keys = Object.keys(values);
  if (!keys.length) return { change_id: null, changed: [] };
  const before = {};
  (await db.query('SELECT skey, svalue FROM settings WHERE skey IN (?)', [keys])).forEach(function (x) { before[x.skey] = x.svalue; });
  // null removes a key (rollback of a change that added it): the built-in default applies again
  const changed = keys.filter(function (k) { return values[k] === null ? before[k] !== undefined : (before[k] === undefined || before[k] !== String(values[k])); });
  if (!changed.length) return { change_id: null, changed: [] };
  let changeId = null;
  await db.transaction(async function (c) {
    const ins = await c.query('INSERT INTO settings_changes (user_id, username, action, reverts_id, note, keys_count) VALUES (?,?,?,?,?,?)', [req && req.user ? req.user.id : null, req && req.user ? req.user.username : null, meta.action || 'save', meta.reverts_id || null, meta.note ? String(meta.note).slice(0, 255) : null, changed.length]);
    changeId = ins.insertId;
    for (const k of changed) {
      const nv = values[k] === null ? null : String(values[k]);
      await c.query('INSERT INTO settings_history (change_id, skey, old_value, new_value) VALUES (?,?,?,?)', [changeId, k, before[k] === undefined ? null : before[k], nv]);
      if (nv === null) await c.query('DELETE FROM settings WHERE skey=?', [k]);
      else await c.query('INSERT INTO settings (skey, svalue, updated_at) VALUES (?,?,NOW()) ON DUPLICATE KEY UPDATE svalue=VALUES(svalue), updated_at=NOW()', [k, nv]);
    }
  });
  return { change_id: changeId, changed: changed };
}

module.exports = { save: save };
