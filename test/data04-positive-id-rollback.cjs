require('dotenv').config({ quiet: true });
const assert = require('node:assert/strict');
const { Client } = require('pg');

const expected = { users: 40, user_preferences: 40, favorites: 40, tour_departures: 150,
  bookings: 150, payments: 150, reviews: 110, behavior_logs: 1200 };
const order = Object.keys(expected);
const q = name => `"${name.replaceAll('"', '""')}"`;

async function convert(db, base = -4040000, prefix = 'sts-data04-synthetic') {
      const identity = (await db.query(`SELECT current_database() AS db,
        coalesce(inet_server_addr() <<= inet '127.0.0.0/8',false) AS server_local,
        coalesce(inet_client_addr() <<= inet '127.0.0.0/8',false) AS client_local`)).rows[0];
      assert.equal(identity.db, 'smart_travel_system_v2_data03_test');
      assert.ok(identity.server_local && identity.client_local);
      await db.query("SET LOCAL lock_timeout='5s'");
      const tables = (await db.query("SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename")).rows.map(r => r.tablename);
      await db.query(`LOCK TABLE ${tables.map(t => `public.${q(t)}`).join(',')} IN SHARE ROW EXCLUSIVE MODE`);
      for (const table of order) {
        await db.query(`CREATE TEMP TABLE ${q('saved_' + table)} ON COMMIT DROP AS SELECT * FROM public.${q(table)} WHERE id BETWEEN $1 AND $2`, [base - 2000, base - 1]);
        const n = (await db.query(`SELECT count(*)::int n FROM ${q('saved_' + table)}`)).rows[0].n;
        assert.equal(n, expected[table], `Unexpected fixture count in ${table}`);
      }
      assert.equal((await db.query('SELECT count(*)::int n FROM saved_users WHERE email LIKE $1', [`${prefix}-%@example.invalid`])).rows[0].n, 40);
      assert.equal((await db.query('SELECT count(*)::int n FROM saved_bookings WHERE special_request=$1', [prefix])).rows[0].n, 150);
      assert.equal((await db.query("SELECT count(*)::int n FROM saved_behavior_logs WHERE metadata->>'dataset'=$1", [prefix])).rows[0].n, 1200);
      const refs = (await db.query(`SELECT s.relname AS source,t.relname AS target,sa.attname AS source_col,ta.attname AS target_col,
        array_length(c.conkey,1) AS width FROM pg_constraint c JOIN pg_class s ON s.oid=c.conrelid JOIN pg_class t ON t.oid=c.confrelid
        JOIN pg_attribute sa ON sa.attrelid=s.oid AND sa.attnum=c.conkey[1]
        JOIN pg_attribute ta ON ta.attrelid=t.oid AND ta.attnum=c.confkey[1]
        WHERE c.contype='f' AND t.relnamespace='public'::regnamespace AND t.relname=ANY($1::text[])`, [order])).rows;
      for (const ref of refs) {
        assert.equal(ref.width, 1, 'Composite fixture references are not supported');
        assert.equal(ref.target_col, 'id', 'Unexpected foreign key target');
        const exclude = order.includes(ref.source) ? `AND NOT EXISTS (SELECT 1 FROM ${q('saved_' + ref.source)} z WHERE z.id=s.id)` : '';
        const n = (await db.query(`SELECT count(*)::int n FROM public.${q(ref.source)} s JOIN ${q('saved_' + ref.target)} t ON s.${q(ref.source_col)}=t.id WHERE true ${exclude}`)).rows[0].n;
        assert.equal(n, 0, `External references to ${ref.target} from ${ref.source}`);
      }
      const before = {};
      for (const table of tables) {
        const exclude = order.includes(table) ? `WHERE NOT EXISTS (SELECT 1 FROM ${q('saved_' + table)} s WHERE s.id=x.id)` : '';
        before[table] = (await db.query(`SELECT count(*)::int n,md5(coalesce(string_agg(row_to_json(x)::text,',' ORDER BY row_to_json(x)::text),'')) digest FROM public.${q(table)} x ${exclude}`)).rows[0];
      }
      for (const table of order) {
        const seq = (await db.query('SELECT pg_get_serial_sequence($1,$2) seq', [`public.${table}`, 'id'])).rows[0].seq;
        assert.ok(seq, `No sequence for ${table}`);
        await db.query(`CREATE TEMP TABLE ${q('map_' + table)} ON COMMIT DROP AS SELECT id AS old_id,nextval($1::regclass) AS new_id FROM ${q('saved_' + table)} ORDER BY id`, [seq]);
        const collisions = (await db.query(`SELECT count(*)::int n FROM ${q('map_' + table)} m LEFT JOIN public.${q(table)} x ON x.id=m.new_id WHERE m.new_id<=0 OR x.id IS NOT NULL`)).rows[0].n;
        assert.equal(collisions, 0, `Sequence collision in ${table}`);
      }
      for (const table of [...order].reverse()) await db.query(`DELETE FROM public.${q(table)} x USING ${q('saved_' + table)} s WHERE x.id=s.id`);
      for (const ref of refs.filter(r => order.includes(r.source))) {
        await db.query(`UPDATE ${q('saved_' + ref.source)} s SET ${q(ref.source_col)}=m.new_id FROM ${q('map_' + ref.target)} m WHERE s.${q(ref.source_col)}=m.old_id`);
      }
      for (const table of order) {
        await db.query(`UPDATE ${q('saved_' + table)} s SET id=m.new_id FROM ${q('map_' + table)} m WHERE s.id=m.old_id`);
        await db.query(`INSERT INTO public.${q(table)} SELECT * FROM ${q('saved_' + table)}`);
      }
      for (const table of order) {
        const differences = (await db.query(`SELECT count(*)::int n FROM ${q('saved_' + table)} s FULL JOIN public.${q(table)} x ON x.id=s.id
          WHERE s.id IS NOT NULL AND (x.id IS NULL OR row_to_json(s)::jsonb<>row_to_json(x)::jsonb)`)).rows[0].n;
        assert.equal(differences, 0, `Mapped fixture mismatch in ${table}`);
      }
      for (const table of tables) {
        const exclude = order.includes(table) ? `WHERE NOT EXISTS (SELECT 1 FROM ${q('map_' + table)} m WHERE m.new_id=x.id)` : '';
        const after = (await db.query(`SELECT count(*)::int n,md5(coalesce(string_agg(row_to_json(x)::text,',' ORDER BY row_to_json(x)::text),'')) digest FROM public.${q(table)} x ${exclude}`)).rows[0];
        assert.deepEqual(after, before[table], `Outside data changed in ${table}`);
      }
      return { target: identity.db, counts: expected, outsideData: 'MATCH', restoredRows: 'MATCH' };
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args.length === 1 && args[0] !== '--apply-test')) throw new Error('Invalid arguments');
  const apply = args[0] === '--apply-test';
  const db = new Client({ host: '127.0.0.1', port: Number(process.env.DB_PORT || 5432),
    user: process.env.DB_USER, password: process.env.DB_PASSWORD, database: 'smart_travel_system_v2_data03_test' });
  await db.connect();
  try {
    await db.query('BEGIN ISOLATION LEVEL SERIALIZABLE');
    try {
      const result = await convert(db);
      const { classify } = require('../database/seeds/seed-data04-historical');
      assert.equal(await classify(db), 'SKIP_POSITIVE', 'Seed does not recognize converted fixture');
      const sample = (await db.query(`SELECT b.id FROM bookings b JOIN tour_departures d ON d.id=b.tour_departure_id
        JOIN tours t ON t.id=d.tour_id WHERE b.special_request='sts-data04-synthetic' AND t.company_id=1 ORDER BY b.id LIMIT 1`)).rows[0];
      assert.ok(sample && sample.id > 0);
      await db.query(apply ? 'COMMIT' : 'ROLLBACK');
      console.log(JSON.stringify({ status: apply ? 'COMMITTED_TEST' : 'PASS_ROLLBACK', ...result, seedRerun: 'SKIP', companyBookingId: sample.id }));
    } catch (error) { await db.query('ROLLBACK'); throw error; }
  } finally { await db.end(); }
}
module.exports = { convert };
if (require.main === module) main().catch(error => { console.error(`Conversion rehearsal stopped: ${error.message}`); process.exitCode = 1; });
