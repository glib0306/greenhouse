'use strict';
/** Database-held value lists (table lookups, edited in Settings): validation helper for the record routes. */
const db = require('../db');
const { bad } = require('./http');

/**
 * Throw 400 unless value is an active code of the list. A record that keeps its current value passes even if that
 * code was deactivated later (old records stay editable).
 */
async function checkLookup(list, value, field, current) {
  if (value === undefined || value === null) return;
  if (current !== undefined && current !== null && String(value) === String(current)) return;
  const row = await db.one('SELECT is_active FROM lookups WHERE list=? AND code=?', [list, String(value)]);
  if (!row || !Number(row.is_active)) throw bad('Unknown or inactive ' + field + ': ' + value + ' (Settings -> Catalogues)', { field: field });
}

module.exports = { checkLookup: checkLookup };
