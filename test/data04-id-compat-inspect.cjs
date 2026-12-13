require('dotenv').config({ quiet: true });
const { Client } = require('pg');
const { classify } = require('../database/seeds/seed-data04-historical');

async function main() {
  const client = new Client({ host: '127.0.0.1', port: Number(process.env.DB_PORT || 5432),
    user: process.env.DB_USER, password: process.env.DB_PASSWORD, database: 'smart_travel_system_v2_data03_test' });
  await client.connect();
  try {
    await client.query('BEGIN READ ONLY');
    const identity = (await client.query(`SELECT current_database() AS db,
      COALESCE(inet_server_addr() <<= inet '127.0.0.0/8', false) AS server_local,
      COALESCE(inet_client_addr() <<= inet '127.0.0.0/8', false) AS client_local`)).rows[0];
    if (identity.db !== 'smart_travel_system_v2_data03_test' || !identity.server_local || !identity.client_local) throw new Error('Unsafe target');
    const refs = (await client.query(`SELECT c.conrelid::regclass::text AS source, c.confrelid::regclass::text AS target,
      c.conname, c.confupdtype, c.condeferrable, pg_get_constraintdef(c.oid) AS definition
      FROM pg_constraint c WHERE c.contype='f' AND c.confrelid IN
      (SELECT oid FROM pg_class WHERE relnamespace='public'::regnamespace AND relname=ANY($1::text[])) ORDER BY 1,2,3`,
    [['users','user_preferences','favorites','tour_departures','bookings','payments','reviews','behavior_logs']])).rows;
    const counts = {};
    const sequences = {};
    for (const table of ['users','user_preferences','favorites','tour_departures','bookings','payments','reviews','behavior_logs']) {
      counts[table] = (await client.query(`SELECT count(*)::int AS n FROM public."${table}" WHERE id BETWEEN -4042000 AND -4040001`)).rows[0].n;
      sequences[table] = (await client.query('SELECT pg_get_serial_sequence($1,$2) AS seq', [`public.${table}`, 'id'])).rows[0].seq;
    }
    const fixtureState = await classify(client);
    console.log(JSON.stringify({ identity, fixtureState, legacyCounts: counts, sequences, refs }, null, 2));
    await client.query('ROLLBACK');
  } finally { await client.end(); }
}
main().catch(error => { console.error(error.message); process.exitCode=1; });
