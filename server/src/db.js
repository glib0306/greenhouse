'use strict';
const config = require('./config');
const { Pool, escapeId, formatDate } = require('./lib/mysql');

const pool = new Pool(config.db);

async function query(sql, params) { return pool.query(sql, params); }
async function one(sql, params) { const r = await pool.query(sql, params); return r[0] || null; }
function now() { return formatDate(new Date()); }
function today() { return now().slice(0, 10); }

module.exports = { pool: pool, query: query, one: one, transaction: pool.transaction.bind(pool), escapeId: escapeId, formatDate: formatDate, now: now, today: today };
