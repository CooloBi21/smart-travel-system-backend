require('dotenv').config({ quiet: true });
const { Client } = require('pg');

// Coordinates: UNESCO WHC component 678-001, N16 28 10 / E107 34 40.
const DESTINATION = Object.freeze({
  name: 'Kinh thành Huế', slug: 'kinh-thanh-hue', location: 'Huế, Việt Nam',
  latitude: 16.469444, longitude: 107.577778,
  description: 'Kinh thành Huế thuộc Quần thể di tích Cố đô Huế. Tọa độ tham khảo UNESCO: https://whc.unesco.org/en/list/678/maps/',
});

function actionFor(rows) {
  if (!rows.length) return 'INSERT';
  if (rows.length !== 1) return 'CONFLICT';
  const row = rows[0];
  return row.slug === DESTINATION.slug && row.name === DESTINATION.name &&
    Number(row.latitude) === DESTINATION.latitude && Number(row.longitude) === DESTINATION.longitude
    ? 'SKIP' : 'CONFLICT';
}

async function run(args = process.argv.slice(2)) {
  if (args.some((arg) => !['--dry-run', '--apply', '--confirm=DATA03_TEST_ONLY'].includes(arg)) ||
      (args.includes('--dry-run') && args.includes('--apply'))) throw new Error('Invalid mode.');
  const apply = args.includes('--apply');
  if (apply && !args.includes('--confirm=DATA03_TEST_ONLY')) throw new Error('Test APPLY requires confirmation.');
  if (process.env.DB_TARGET_NAME !== 'smart_travel_system_v2_test' ||
      !['127.0.0.1', 'localhost', '::1'].includes(process.env.DB_HOST)) throw new Error('Only local smart_travel_system_v2_test is permitted.');
  const client = new Client({ host: process.env.DB_HOST, port: Number(process.env.DB_PORT || 5432),
    database: 'smart_travel_system_v2_test', user: process.env.DB_USER, password: process.env.DB_PASSWORD });
  await client.connect();
  try {
    const identity = (await client.query(`SELECT current_database() AS db,
      COALESCE(inet_server_addr() <<= inet '127.0.0.0/8' OR inet_server_addr() = inet '::1', false) AS local_server,
      COALESCE(inet_client_addr() <<= inet '127.0.0.0/8' OR inet_client_addr() = inet '::1', false) AS local_client`)).rows[0];
    if (identity.db !== 'smart_travel_system_v2_test' || !identity.local_server || !identity.local_client) throw new Error('Database safety verification failed.');
    await client.query(apply ? 'BEGIN ISOLATION LEVEL SERIALIZABLE' : 'BEGIN TRANSACTION READ ONLY');
    try {
      if (apply) await client.query("SELECT pg_advisory_xact_lock(hashtext('sts_data03_destination_v1'))");
      const rows = (await client.query(
        'SELECT slug,name,latitude,longitude FROM public.destinations WHERE slug=$1 OR lower(name)=lower($2) OR (latitude=$3 AND longitude=$4)',
        [DESTINATION.slug, DESTINATION.name, DESTINATION.latitude, DESTINATION.longitude],
      )).rows;
      const action = actionFor(rows);
      if (action === 'CONFLICT') throw new Error('Existing destination conflicts; no data changed.');
      if (apply && action === 'INSERT') await client.query(
        `INSERT INTO public.destinations(name,slug,description,location_name,latitude,longitude,status)
         VALUES($1,$2,$3,$4,$5,$6,'ACTIVE')`,
        [DESTINATION.name, DESTINATION.slug, DESTINATION.description, DESTINATION.location, DESTINATION.latitude, DESTINATION.longitude]);
      await client.query(apply ? 'COMMIT' : 'ROLLBACK');
      console.log(JSON.stringify({ mode: apply ? 'APPLY_TEST' : 'DRY_RUN_TEST', database: identity.db, destination: DESTINATION.slug, action }));
    } catch (error) { await client.query('ROLLBACK'); throw error; }
  } finally { await client.end(); }
}

if (require.main === module) run().catch((error) => { console.error(`DATA03 stopped: ${error.message}`); process.exitCode = 1; });
module.exports = { DESTINATION, actionFor, run };
