'use strict';
/** Create the database (utf8mb4) and apply database/schema.sql. Use --drop to recreate from scratch. */
const fs = require('fs');
const path = require('path');
const config = require('../src/config');
const { Connection, escapeId } = require('../src/lib/mysql');

(async function () {
  const drop = process.argv.indexOf('--drop') >= 0;
  const c = await new Connection(Object.assign({}, config.db, { database: null })).connect();
  console.log('[db] connected to ' + config.db.host + ':' + config.db.port + ' (' + c.serverVersion + ')');
  if (drop) { await c.query('DROP DATABASE IF EXISTS ' + escapeId(config.db.database)); console.log('[db] dropped ' + config.db.database); }
  await c.query('CREATE DATABASE IF NOT EXISTS ' + escapeId(config.db.database) + ' CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci');
  await c.query('USE ' + escapeId(config.db.database));
  const sql = fs.readFileSync(path.join(config.SERVER_DIR, 'database', 'schema.sql'), 'utf8');
  await c.query(sql);
  const added = await require('../src/migrate').migrate(function (q, p) { return c.query(q, p); }, config.db.database);
  if (added.length) console.log('[db] migrated: ' + added.join(', '));
  const tables = await c.query('SHOW TABLES');
  console.log('[db] schema applied: ' + tables.length + ' tables in ' + config.db.database);
  c.close();
})().catch(function (e) { console.error('[db] init failed:', e.message); process.exit(1); });
