'use strict';
/**
 * DEMO data for the planning, fertigation, pest & harvest and site-map modules. Idempotent: every step skips what
 * already exists, so it can run on a fresh seed (called by seed.js) or on an existing database
 * (npm run db:seed-modules). All rows it creates are labelled demo.
 */
const db = require('../src/db');
const query = function (sql, params) { return db.query(sql, params); };

async function seedModules() {
  const out = {};
  out.plan = await require('../src/planSchema').seedDemo(query);
  out.fertigation = await require('../src/routes/fertigation').seedDemo(query);
  out.harvest = await require('../src/routes/harvest').seedDemo(query);
  out.siteMap = await require('../src/routes/studio').seedDemo(query);
  out.activity = await require('./seed-activity')();
  return out;
}

if (require.main === module) {
  (async function () {
    const config = require('../src/config');
    const added = await require('../src/migrate').migrate(query, config.db.database);
    if (added.length) console.log('[db] migrated: ' + added.join(', '));
    console.log('[seed-modules] ' + JSON.stringify(await seedModules()));
    await require('../src/lib/harvestModel').ensure();
    db.pool.end(); process.exit(0);
  })().catch(function (e) { console.error('[seed-modules] failed:', e); process.exit(1); });
}

module.exports = seedModules;
