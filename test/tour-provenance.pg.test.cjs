const assert = require('node:assert/strict');
const test = require('node:test');
const { Client } = require('pg');

const { planAndImport } = require('../database/crawlers/crawl-vietnam-tours');
const { assertSafeTestDatabaseUrl, assertConnectedTestDatabase } = require('./helpers/postgres-test-safety.cjs');

const enabled = Boolean(process.env.STS_TEST_DATABASE_URL) && process.env.STS_RUN_PG_CONCURRENCY === 'YES';

async function insertUser(client, role, email) {
  const result = await client.query(
    `INSERT INTO users(role_id,email,password_hash,full_name,is_active)
     SELECT id,$1,'fixture-not-a-secret','Provenance Fixture',TRUE FROM roles WHERE code=$2 RETURNING id`,
    [email, role],
  );
  return result.rows[0].id;
}

test('crawler provenance is tenant-scoped, idempotent and booking-protected', { skip: !enabled, timeout: 30000 }, async () => {
  assertSafeTestDatabaseUrl(process.env.STS_TEST_DATABASE_URL);
  const client = new Client({ connectionString: process.env.STS_TEST_DATABASE_URL });
  await client.connect();
  assertConnectedTestDatabase((await client.query('SELECT current_database() AS name')).rows[0].name);
  await client.query('BEGIN');
  try {
    const columns = await client.query(
      `SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name='tours'
       AND column_name=ANY($1::text[])`,
      [['source_provider','source_tour_code','source_url','source_collected_at']],
    );
    assert.equal(columns.rowCount, 4);

    const companyUser = await insertUser(client, 'COMPANY_ADMIN', 'provenance-company@fixture.invalid');
    const otherCompanyUser = await insertUser(client, 'COMPANY_ADMIN', 'provenance-other@fixture.invalid');
    const customer = await insertUser(client, 'CUSTOMER', 'provenance-customer@fixture.invalid');
    const company = (await client.query(
      `INSERT INTO companies(account_user_id,name,slug,contact_email,status)
       VALUES($1,'STS Provenance Fixture','sts-provenance-fixture','provenance-company@fixture.invalid','ACTIVE') RETURNING id`,
      [companyUser],
    )).rows[0];
    const otherCompany = (await client.query(
      `INSERT INTO companies(account_user_id,name,slug,contact_email,status)
       VALUES($1,'STS Provenance Other','sts-provenance-other','provenance-other@fixture.invalid','ACTIVE') RETURNING id`,
      [otherCompanyUser],
    )).rows[0];
    const destination = (await client.query("SELECT id,slug FROM destinations WHERE status='ACTIVE' ORDER BY id LIMIT 1")).rows[0];
    const category = (await client.query("SELECT id,code FROM tour_categories WHERE code='PACKAGE_TOUR'")).rows[0];
    const item = {
      validation: 'READY_DRAFT', sourceCode: 'FIXTURE', sourceId: 'TOUR-001',
      sourceUrl: 'https://example.test/tour/001?id=42', slug: 'crawl-fixture-tour-001',
      title: 'Fixture tour', description: 'Fixture provenance tour', durationDays: 3,
      travelStyle: 'EXPLORE', destinationSlug: destination.slug, categoryCode: category.code,
    };
    const context = { tenant: company, destinations: [destination], categories: [category], provenanceSchemaReady: true };

    const inserted = await planAndImport(client, context, [item], true);
    assert.equal(inserted.INSERT.tours, 1);
    const unchanged = await planAndImport(client, context, [item], true);
    assert.equal(unchanged.SKIP.unchangedTours, 1);
    const changed = await planAndImport(client, context, [{ ...item, title: 'Fixture tour updated' }], true);
    assert.equal(changed.UPDATE.tours, 1);

    const other = await planAndImport(client, { ...context, tenant: otherCompany }, [item], true);
    assert.equal(other.INSERT.tours, 1);
    const tour = (await client.query('SELECT id FROM tours WHERE company_id=$1 AND source_provider=$2 AND source_tour_code=$3', [company.id,'FIXTURE','TOUR-001'])).rows[0];
    const departure = (await client.query(
      `INSERT INTO tour_departures(tour_id,departure_date,price_per_person,capacity,status)
       VALUES($1,CURRENT_DATE + 30,1000000,10,'SCHEDULED') RETURNING id`,
      [tour.id],
    )).rows[0];
    await client.query(
      `INSERT INTO bookings(user_id,tour_departure_id,guest_count,unit_price,contact_name,contact_email,status)
       VALUES($1,$2,1,1000000,'Fixture Customer','provenance-customer@fixture.invalid','PENDING')`,
      [customer,departure.id],
    );
    const protectedResult = await planAndImport(client, context, [{ ...item, title: 'Must not update' }], true);
    assert.equal(protectedResult.SKIP.protectedTours, 1);
    assert.equal((await client.query('SELECT title FROM tours WHERE id=$1', [tour.id])).rows[0].title, 'Fixture tour updated');
  } finally {
    await client.query('ROLLBACK');
    await client.end();
  }
});
