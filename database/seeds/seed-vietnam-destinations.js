require('dotenv').config({ quiet: true });

const { Client } = require('pg');

const EXPECTED_DATABASE = 'smart_travel_system_v2';
const APPLY_CONFIRMATION = 'APPLY_STS_VIETNAM_DESTINATIONS';
const DESTINATIONS = [
  { name: 'M\u1ed9c Ch\u00e2u', slug: 'moc-chau', locationName: 'M\u1ed9c Ch\u00e2u, S\u01a1n La, Vi\u1ec7t Nam', latitude: 20.851400, longitude: 104.627300, description: 'Cao nguy\u00ean du l\u1ecbch t\u1ef1 nhi\u00ean t\u1ea1i S\u01a1n La.' },
  { name: 'Bu\u00f4n Ma Thu\u1ed9t', slug: 'buon-ma-thuot', locationName: 'Bu\u00f4n Ma Thu\u1ed9t, \u0110\u1eafk L\u1eafk, Vi\u1ec7t Nam', latitude: 12.666700, longitude: 108.050000, description: 'Trung t\u00e2m du l\u1ecbch v\u0103n h\u00f3a T\u00e2y Nguy\u00ean t\u1ea1i \u0110\u1eafk L\u1eafk.' },
  { name: 'H\u1ea1 Long', slug: 'ha-long', locationName: 'H\u1ea1 Long, Qu\u1ea3ng Ninh, Vi\u1ec7t Nam', latitude: 20.950000, longitude: 107.083300, description: '\u0110i\u1ec3m \u0111\u1ebfn v\u1ecbnh v\u00e0 di s\u1ea3n t\u1ea1i Qu\u1ea3ng Ninh.' },
  { name: 'C\u1ea7n Th\u01a1', slug: 'can-tho', locationName: 'C\u1ea7n Th\u01a1, Vi\u1ec7t Nam', latitude: 10.045200, longitude: 105.746900, description: '\u0110i\u1ec3m \u0111\u1ebfn \u0111\u00f4 th\u1ecb v\u00e0 s\u00f4ng n\u01b0\u1edbc t\u1ea1i \u0111\u1ed3ng b\u1eb1ng s\u00f4ng C\u1eedu Long.' },
  { name: 'Ch\u00e2u \u0110\u1ed1c', slug: 'chau-doc', locationName: 'Ch\u00e2u \u0110\u1ed1c, An Giang, Vi\u1ec7t Nam', latitude: 10.700000, longitude: 105.116700, description: '\u0110i\u1ec3m \u0111\u1ebfn v\u0103n h\u00f3a v\u00e0 sinh th\u00e1i t\u1ea1i An Giang.' },
  { name: 'M\u00f9 Cang Ch\u1ea3i', slug: 'mu-cang-chai', locationName: 'M\u00f9 Cang Ch\u1ea3i, Y\u00ean B\u00e1i, Vi\u1ec7t Nam', latitude: 21.850000, longitude: 104.083300, description: '\u0110i\u1ec3m \u0111\u1ebfn ru\u1ed9ng b\u1eadc thang v\u00e0 v\u0103n h\u00f3a v\u00f9ng cao T\u00e2y B\u1eafc.' },
];

function parseOptions(args) {
  const apply = args.includes('--apply');
  if (apply && args.includes('--dry-run')) throw new Error('Choose either --dry-run or --apply.');
  return { apply, confirmed: args.includes(`--confirm=${APPLY_CONFIRMATION}`) };
}

function databaseConfig() {
  return { host: process.env.DB_HOST, port: Number(process.env.DB_PORT || 5432), user: process.env.DB_USER, password: process.env.DB_PASSWORD, database: process.env.DB_TARGET_NAME };
}

async function execute(client, options) {
  const database = (await client.query('SELECT current_database() AS name')).rows[0]?.name;
  if (database !== EXPECTED_DATABASE || process.env.DB_TARGET_NAME !== EXPECTED_DATABASE) throw new Error(`Safety stop: expected ${EXPECTED_DATABASE}, connected to ${database}.`);
  const summary = { mode: options.apply ? 'APPLY' : 'DRY_RUN', INSERT: 0, SKIP: 0, CONFLICT: 0 };
  const manifest = [];
  for (const destination of DESTINATIONS) {
    const current = (await client.query('SELECT name,slug,location_name,latitude::text,longitude::text,status FROM public.destinations WHERE slug=$1', [destination.slug])).rows[0];
    const unchanged = current && current.name === destination.name && current.location_name === destination.locationName
      && Number(current.latitude) === destination.latitude && Number(current.longitude) === destination.longitude && current.status === 'ACTIVE';
    const action = !current ? 'INSERT' : unchanged ? 'SKIP' : 'CONFLICT';
    summary[action] += 1;
    manifest.push({ slug: destination.slug, name: destination.name, action });
    if (options.apply && action === 'INSERT') {
      await client.query(
        `INSERT INTO public.destinations(name,slug,description,location_name,latitude,longitude,status)
         VALUES($1,$2,$3,$4,$5,$6,'ACTIVE')`,
        [destination.name,destination.slug,destination.description,destination.locationName,destination.latitude,destination.longitude],
      );
    }
  }
  if (options.apply && summary.CONFLICT) throw new Error('Destination seed stopped because existing slugs have different data.');
  return { summary, manifest };
}

async function run(client, options) {
  await client.query(options.apply ? 'BEGIN' : 'BEGIN TRANSACTION READ ONLY');
  try {
    if (options.apply) {
      if (!options.confirmed) throw new Error(`APPLY requires --confirm=${APPLY_CONFIRMATION}.`);
      await client.query("SELECT pg_advisory_xact_lock(hashtext('sts_vietnam_destination_seed_v1'))");
    }
    const result = await execute(client, options);
    await client.query(options.apply ? 'COMMIT' : 'ROLLBACK');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }
}

async function main(args = process.argv.slice(2)) {
  const options = parseOptions(args);
  const client = new Client(databaseConfig());
  try {
    await client.connect();
    const result = await run(client, options);
    console.log(JSON.stringify(result, null, 2));
    if (!options.apply) console.log(`Dry-run only. Proposed command after approval: node database/seeds/seed-vietnam-destinations.js --apply --confirm=${APPLY_CONFIRMATION}`);
  } finally {
    await client.end();
  }
}

if (require.main === module) main().catch((error) => { console.error(`Destination seed failed: ${error.message}`); process.exitCode = 1; });

module.exports = { APPLY_CONFIRMATION, DESTINATIONS, parseOptions, execute, run };
