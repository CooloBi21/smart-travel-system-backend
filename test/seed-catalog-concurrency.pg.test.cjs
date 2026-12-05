const assert = require('node:assert/strict');
const test = require('node:test');
const { Client } = require('pg');

const { COMPANIES, TOURS } = require('../database/seeds/sts-demo-catalog');
const { createSummary, processTour } = require('../database/seeds/seed-sts-demo-travel');
const {
  TEST_DATABASE,
  assertSafeTestDatabaseUrl,
  assertConnectedTestDatabase,
} = require('./helpers/postgres-test-safety.cjs');

const enabled = Boolean(process.env.STS_TEST_DATABASE_URL)
  && process.env.STS_RUN_PG_CONCURRENCY === 'YES';
const FIXTURE_COMPANY_SLUG = 'sts-concurrency-fixture-company';
const FIXTURE_COMPANY_EMAIL = 'sts-concurrency-company@fixture.invalid';
const FIXTURE_CUSTOMER_EMAIL = 'sts-concurrency-customer@fixture.invalid';

function cloneTour(overrides = {}) {
  return JSON.parse(JSON.stringify({ ...TOURS[0], ...overrides }));
}

async function connect() {
  assertSafeTestDatabaseUrl(process.env.STS_TEST_DATABASE_URL);
  const client = new Client({ connectionString: process.env.STS_TEST_DATABASE_URL });
  await client.connect();
  const database = (await client.query('SELECT current_database() AS name')).rows[0]?.name;
  assertConnectedTestDatabase(database);
  await client.query("SET lock_timeout='5s'");
  await client.query("SET statement_timeout='15s'");
  return client;
}

async function insertUser(client, roleCode, email, fullName) {
  const result = await client.query(
    `INSERT INTO public.users(role_id,email,password_hash,full_name,is_active)
     SELECT id,$1,'fixture-not-a-login-secret',$2,TRUE
     FROM public.roles WHERE code=$3 RETURNING id`,
    [email, fullName, roleCode],
  );
  if (!result.rows[0]) throw new Error(`Missing role ${roleCode}; migrate the test database first.`);
  return result.rows[0].id;
}

async function createFixture(client) {
  const collision = await client.query(
    `SELECT EXISTS(SELECT 1 FROM public.companies WHERE slug=$1) OR
            EXISTS(SELECT 1 FROM public.users WHERE LOWER(email) IN (LOWER($2),LOWER($3))) AS exists`,
    [FIXTURE_COMPANY_SLUG, FIXTURE_COMPANY_EMAIL, FIXTURE_CUSTOMER_EMAIL],
  );
  if (collision.rows[0]?.exists) throw new Error('Fixture collision: clean the dedicated test database before retrying.');

  await client.query('BEGIN');
  try {
    const companyUserId = await insertUser(client, 'COMPANY_ADMIN', FIXTURE_COMPANY_EMAIL, 'Concurrency Fixture Company');
    const customerId = await insertUser(client, 'CUSTOMER', FIXTURE_CUSTOMER_EMAIL, 'Concurrency Fixture Customer');
    const company = await client.query(
      `INSERT INTO public.companies(account_user_id,name,slug,contact_email,status)
       VALUES($1,'STS Concurrency Fixture',$2,$3,'ACTIVE') RETURNING id`,
      [companyUserId, FIXTURE_COMPANY_SLUG, FIXTURE_COMPANY_EMAIL],
    );
    const companyId = company.rows[0].id;
    await client.query('SELECT id FROM public.companies WHERE id=$1 FOR UPDATE', [companyId]);
    await processTour(client, companyId, cloneTour(), createSummary(), true);
    const departure = await client.query(
      `SELECT td.id,td.price_per_person,t.id AS tour_id,t.title
       FROM public.tours t INNER JOIN public.tour_departures td ON td.tour_id=t.id
       WHERE t.company_id=$1 AND t.slug=$2 ORDER BY td.id LIMIT 1`,
      [companyId, TOURS[0].slug],
    );
    await client.query('COMMIT');
    return {
      companyId,
      companyUserId,
      customerId,
      tourId: departure.rows[0].tour_id,
      departureId: departure.rows[0].id,
      originalTitle: departure.rows[0].title,
      originalPrice: Number(departure.rows[0].price_per_person),
    };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }
}

async function insertBookingWithLocks(client, fixture) {
  await client.query('SELECT id FROM public.companies WHERE id=$1 FOR UPDATE', [fixture.companyId]);
  await client.query(
    `SELECT t.id,td.id FROM public.tours t
     INNER JOIN public.tour_departures td ON td.tour_id=t.id
     WHERE t.id=$1 AND td.id=$2 FOR UPDATE OF t,td`,
    [fixture.tourId, fixture.departureId],
  );
  return client.query(
    `INSERT INTO public.bookings(
       user_id,tour_departure_id,guest_count,unit_price,contact_name,contact_email,status
     ) VALUES($1,$2,1,$3,'Concurrency Customer',$4,'PENDING') RETURNING id`,
    [fixture.customerId, fixture.departureId, fixture.originalPrice, FIXTURE_CUSTOMER_EMAIL],
  );
}

async function runSeedUpdate(client, fixture, tour) {
  await client.query('BEGIN');
  try {
    await client.query('SELECT id FROM public.companies WHERE id=$1 FOR UPDATE', [fixture.companyId]);
    const summary = createSummary();
    await processTour(client, fixture.companyId, tour, summary, true);
    await client.query('COMMIT');
    return summary;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }
}

async function cleanup(client, fixture) {
  if (!fixture) return;
  await client.query('BEGIN');
  try {
    await client.query('DELETE FROM public.bookings WHERE user_id=$1', [fixture.customerId]);
    await client.query('DELETE FROM public.tours WHERE id=$1 AND company_id=$2', [fixture.tourId, fixture.companyId]);
    await client.query('DELETE FROM public.companies WHERE id=$1 AND slug=$2', [fixture.companyId, FIXTURE_COMPANY_SLUG]);
    await client.query('DELETE FROM public.users WHERE id=ANY($1::int[])', [[fixture.companyUserId, fixture.customerId]]);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }
}

test('seed and booking transactions serialize without history corruption', { skip: !enabled, timeout: 60000 }, async () => {
  assert.equal(TEST_DATABASE, 'smart_travel_system_v2_test');
  const setup = await connect();
  const bookingClient = await connect();
  const seedClient = await connect();
  let fixture;
  try {
    fixture = await createFixture(setup);
    const changed = cloneTour({ title: `${TOURS[0].title} concurrency update` });

    // Identical catalog data, including PostgreSQL DATE values, must be a true no-op.
    const unchanged = await runSeedUpdate(seedClient, fixture, cloneTour());
    assert.deepEqual(unchanged.INSERT, {
      users: 0, companies: 0, tours: 0, images: 0,
      itineraryDays: 0, services: 0, departures: 0,
    });
    assert.deepEqual(unchanged.UPDATE, {
      users: 0, companies: 0, tours: 0, images: 0,
      itineraryDays: 0, services: 0, departures: 0,
    });
    assert.equal(unchanged.SKIP.tours, 1);
    assert.equal(unchanged.SKIP.images, TOURS[0].images.length);
    assert.equal(unchanged.SKIP.itineraryDays, TOURS[0].itinerary.length);
    assert.equal(unchanged.SKIP.services, TOURS[0].services.length);
    assert.equal(unchanged.SKIP.departures, TOURS[0].departures.length);

    // Booking commits first: the waiting seed must observe history and skip.
    await bookingClient.query('BEGIN');
    await insertBookingWithLocks(bookingClient, fixture);
    const waitingSeed = runSeedUpdate(seedClient, fixture, changed);
    await new Promise((resolve) => setTimeout(resolve, 150));
    await bookingClient.query('COMMIT');
    const skipped = await waitingSeed;
    assert.equal(skipped.SKIP.protectedTours, 1);

    let state = await setup.query('SELECT title FROM public.tours WHERE id=$1', [fixture.tourId]);
    assert.equal(state.rows[0].title, fixture.originalTitle);
    await setup.query('DELETE FROM public.bookings WHERE user_id=$1', [fixture.customerId]);

    // A failure after catalog writes must leave no partial update.
    await seedClient.query('BEGIN');
    await seedClient.query('SELECT id FROM public.companies WHERE id=$1 FOR UPDATE', [fixture.companyId]);
    const changedSummary = createSummary();
    await processTour(seedClient, fixture.companyId, changed, changedSummary, true);
    assert.equal(changedSummary.UPDATE.tours, 1);
    assert.equal(changedSummary.INSERT.tours, 0);
    await seedClient.query('ROLLBACK');
    state = await setup.query('SELECT title FROM public.tours WHERE id=$1', [fixture.tourId]);
    assert.equal(state.rows[0].title, fixture.originalTitle);

    // Seed commits first: booking waits, then proceeds against the serialized state.
    await seedClient.query('BEGIN');
    await seedClient.query('SELECT id FROM public.companies WHERE id=$1 FOR UPDATE', [fixture.companyId]);
    await processTour(seedClient, fixture.companyId, changed, createSummary(), true);
    await bookingClient.query('BEGIN');
    const waitingBooking = insertBookingWithLocks(bookingClient, fixture);
    await new Promise((resolve) => setTimeout(resolve, 150));
    await seedClient.query('COMMIT');
    await waitingBooking;
    await bookingClient.query('COMMIT');

    state = await setup.query(
      `SELECT t.title,
         (SELECT COUNT(*)::int FROM public.tours WHERE company_id=$1 AND slug=$2) AS tour_count,
         (SELECT COUNT(*)::int FROM public.tour_departures WHERE tour_id=$3) AS departure_count,
         (SELECT COUNT(*)::int FROM public.bookings WHERE tour_departure_id=$4) AS booking_count
       FROM public.tours t WHERE t.id=$3`,
      [fixture.companyId, TOURS[0].slug, fixture.tourId, fixture.departureId],
    );
    assert.equal(state.rows[0].title, changed.title);
    assert.equal(state.rows[0].tour_count, 1);
    assert.equal(state.rows[0].departure_count, TOURS[0].departures.length);
    assert.equal(state.rows[0].booking_count, 1);

    const rerun = await runSeedUpdate(seedClient, fixture, changed);
    assert.equal(rerun.SKIP.protectedTours, 1);
  } finally {
    await bookingClient.query('ROLLBACK').catch(() => undefined);
    await seedClient.query('ROLLBACK').catch(() => undefined);
    await cleanup(setup, fixture);
    await Promise.all([setup.end(), bookingClient.end(), seedClient.end()]);
  }
});
