const assert = require('node:assert/strict');
const { after, before, test } = require('node:test');
const bcrypt = require('bcryptjs');
const { Client } = require('pg');
require('dotenv').config();

const {
  assertConnectedTestDatabase,
  assertSafeTestDatabaseUrl,
} = require('./helpers/postgres-test-safety.cjs');

const enabled = Boolean(process.env.STS_TEST_DATABASE_URL)
  && process.env.STS_RUN_PG_INTEGRATION === 'YES';
const prefix = 'sts-qa03-fixture';
const port = 5093;
const baseUrl = `http://127.0.0.1:${port}/api`;
const password = 'Qa03-fixture-only-Strong-2026!';

let db;
let app;
let ids = {};
let tokens = {};

async function request(path, { token, method = 'GET', body } = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      Connection: 'close',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { status: response.status, data };
}

async function waitForServer() {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    try {
      const response = await fetch(`${baseUrl}/health`);
      if (response.ok) return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('QA-03 test API did not start.');
}

async function insertUser(role, email, name, hash) {
  const result = await db.query(
    `INSERT INTO users(role_id,email,password_hash,full_name,is_active)
     SELECT id,$1,$2,$3,TRUE FROM roles WHERE code=$4 RETURNING id`,
    [email, hash, name, role],
  );
  return result.rows[0].id;
}

async function createFixture() {
  const collision = await db.query(
    `SELECT EXISTS(SELECT 1 FROM companies WHERE slug LIKE $1)
       OR EXISTS(SELECT 1 FROM users WHERE email LIKE $2) AS exists`,
    [`${prefix}%`, `%@${prefix}.invalid`],
  );
  if (collision.rows[0].exists) throw new Error('QA-03 fixture collision.');

  const hash = await bcrypt.hash(password, 4);
  await db.query('BEGIN');
  try {
    ids.customer = await insertUser('CUSTOMER', `customer@${prefix}.invalid`, 'QA03 Customer', hash);
    ids.otherCustomer = await insertUser('CUSTOMER', `other@${prefix}.invalid`, 'QA03 Other Customer', hash);
    ids.companyUser = await insertUser('COMPANY_ADMIN', `company@${prefix}.invalid`, 'QA03 Company', hash);
    ids.otherCompanyUser = await insertUser('COMPANY_ADMIN', `other-company@${prefix}.invalid`, 'QA03 Other Company', hash);
    ids.platform = await insertUser('PLATFORM_ADMIN', `platform@${prefix}.invalid`, 'QA03 Platform', hash);

    const references = await db.query(
      `SELECT
        (SELECT id FROM destinations WHERE status='ACTIVE' ORDER BY id LIMIT 1) destination_id,
        (SELECT id FROM tour_categories WHERE is_active=TRUE ORDER BY id LIMIT 1) category_id`,
    );
    if (!references.rows[0].destination_id || !references.rows[0].category_id) {
      throw new Error('QA-03 requires active destination and category reference data.');
    }
    ids.destination = references.rows[0].destination_id;
    ids.category = references.rows[0].category_id;

    const company = await db.query(
      `INSERT INTO companies(account_user_id,name,slug,contact_email,status)
       VALUES($1,'STS QA03 Company',$2,$3,'ACTIVE') RETURNING id`,
      [ids.companyUser, `${prefix}-company`, `company@${prefix}.invalid`],
    );
    ids.company = company.rows[0].id;
    const otherCompany = await db.query(
      `INSERT INTO companies(account_user_id,name,slug,contact_email,status)
       VALUES($1,'STS QA03 Other Company',$2,$3,'ACTIVE') RETURNING id`,
      [ids.otherCompanyUser, `${prefix}-other-company`, `other-company@${prefix}.invalid`],
    );
    ids.otherCompany = otherCompany.rows[0].id;

    const tour = await db.query(
      `INSERT INTO tours(company_id,destination_id,category_id,title,slug,description,duration_days,travel_style,cancellation_policy,status,published_at)
       VALUES($1,$2,$3,'QA03 Published Tour',$4,'QA03 integration fixture',2,'RELAX','Fixture policy','PUBLISHED',NOW()) RETURNING id`,
      [ids.company, ids.destination, ids.category, `${prefix}-published`],
    );
    ids.tour = tour.rows[0].id;
    const draftTour = await db.query(
      `INSERT INTO tours(company_id,destination_id,category_id,title,slug,description,duration_days,travel_style,cancellation_policy,status)
       VALUES($1,$2,$3,'QA03 Draft Tour',$4,'QA03 draft fixture',2,'RELAX','Fixture policy','DRAFT') RETURNING id`,
      [ids.company, ids.destination, ids.category, `${prefix}-draft`],
    );
    ids.draftTour = draftTour.rows[0].id;
    const suspendedTour = await db.query(
      `INSERT INTO tours(company_id,destination_id,category_id,title,slug,description,duration_days,travel_style,cancellation_policy,status,published_at)
       VALUES($1,$2,$3,'QA03 Suspended Company Tour',$4,'QA03 suspended fixture',1,'RELAX','Fixture policy','PUBLISHED',NOW()) RETURNING id`,
      [ids.otherCompany, ids.destination, ids.category, `${prefix}-suspended`],
    );
    ids.suspendedTour = suspendedTour.rows[0].id;

    const departures = await db.query(
      `INSERT INTO tour_departures(tour_id,departure_date,price_per_person,capacity,status)
       VALUES
        ($1,CURRENT_DATE+60,1250000,3,'SCHEDULED'),
        ($1,CURRENT_DATE-2,1250000,3,'SCHEDULED'),
        ($1,CURRENT_DATE+61,1250000,1,'SCHEDULED'),
        ($2,CURRENT_DATE+60,900000,5,'SCHEDULED')
       RETURNING id,departure_date`,
      [ids.tour, ids.suspendedTour],
    );
    [ids.departure, ids.pastDeparture, ids.fullDeparture, ids.suspendedDeparture] = departures.rows.map((row) => row.id);
    await db.query('COMMIT');
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  }
}

async function cleanup() {
  if (!db) return;
  await db.query('BEGIN');
  try {
    await db.query(`DELETE FROM recommendation_items WHERE recommendation_run_id IN (SELECT id FROM recommendation_runs WHERE user_id=ANY($1::int[]))`, [[ids.customer, ids.otherCustomer]]);
    await db.query(`DELETE FROM recommendation_runs WHERE user_id=ANY($1::int[])`, [[ids.customer, ids.otherCustomer]]);
    await db.query(`DELETE FROM user_preferences WHERE user_id=ANY($1::int[])`, [[ids.customer, ids.otherCustomer]]);
    await db.query(`DELETE FROM reviews WHERE booking_id IN (SELECT id FROM bookings WHERE user_id=ANY($1::int[]))`, [[ids.customer, ids.otherCustomer]]);
    await db.query(`DELETE FROM payments WHERE booking_id IN (SELECT id FROM bookings WHERE user_id=ANY($1::int[]))`, [[ids.customer, ids.otherCustomer]]);
    await db.query(`DELETE FROM bookings WHERE user_id=ANY($1::int[])`, [[ids.customer, ids.otherCustomer]]);
    await db.query(`DELETE FROM tour_embedding_cache WHERE tour_id=ANY($1::int[])`, [[ids.tour, ids.draftTour, ids.suspendedTour]]);
    await db.query(`DELETE FROM tours WHERE id=ANY($1::int[])`, [[ids.tour, ids.draftTour, ids.suspendedTour]]);
    await db.query(`DELETE FROM companies WHERE id=ANY($1::int[])`, [[ids.company, ids.otherCompany]]);
    await db.query(`DELETE FROM users WHERE id=ANY($1::int[])`, [[ids.customer, ids.otherCustomer, ids.companyUser, ids.otherCompanyUser, ids.platform]]);
    await db.query('COMMIT');
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  }
}

async function login(email) {
  const response = await request('/auth/login', { method: 'POST', body: { email, password } });
  assert.equal(response.status, 200);
  return response.data.accessToken;
}

before(async () => {
  if (!enabled) return;
  try {
  assertSafeTestDatabaseUrl(process.env.STS_TEST_DATABASE_URL);
  const testUrl = new URL(process.env.STS_TEST_DATABASE_URL);
  if (!['localhost', '127.0.0.1', '::1', '[::1]'].includes(testUrl.hostname)) throw new Error('Test database host must be loopback.');
  db = new Client({ connectionString: process.env.STS_TEST_DATABASE_URL });
  await db.connect();
  const target = (await db.query("SELECT current_database() name, inet_server_addr() IN ('127.0.0.1'::inet, '::1'::inet) AS local")).rows[0];
  assertConnectedTestDatabase(target.name);
  if (!target.local) throw new Error('Test database server must be loopback.');
  await createFixture();

  process.env.DB_HOST = testUrl.hostname;
  process.env.DB_PORT = testUrl.port || '5432';
  process.env.DB_USER = decodeURIComponent(testUrl.username);
  process.env.DB_PASSWORD = decodeURIComponent(testUrl.password);
  process.env.DB_TARGET_NAME = target.name;
  process.env.PAYMENT_SIMULATION_ENABLED = 'true';
  process.env.MIGRATION_DATABASE_URL = '';
  process.env.DATABASE_URL = '';
  process.env.AI_EMBEDDING_PROVIDER = 'gemini';
  process.env.GEMINI_API_KEY = '';
  process.env.OPENAI_API_KEY = '';
  const { ValidationPipe } = require('@nestjs/common');
  const { NestFactory } = require('@nestjs/core');
  const { AppModule } = require('../dist/app.module');
  app = await NestFactory.create(AppModule, { logger: false });
  app.setGlobalPrefix('api');
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
  await app.listen(port, '127.0.0.1');
  await waitForServer();
  tokens.customer = await login(`customer@${prefix}.invalid`);
  tokens.otherCustomer = await login(`other@${prefix}.invalid`);
  tokens.company = await login(`company@${prefix}.invalid`);
  tokens.otherCompany = await login(`other-company@${prefix}.invalid`);
  tokens.platform = await login(`platform@${prefix}.invalid`);
  } catch (error) {
    console.error('QA03 setup failed:', error);
    throw error;
  }
});

after(async () => {
  if (!enabled) return;
  if (app) await app.close();
  await cleanup();
  const residue = await db.query(`SELECT
    (SELECT count(*) FROM users WHERE email LIKE $1)::int users,
    (SELECT count(*) FROM companies WHERE slug LIKE $2)::int companies,
    (SELECT count(*) FROM tours WHERE slug LIKE $2)::int tours`, [`%@${prefix}.invalid`, `${prefix}%`]);
  assert.deepEqual(residue.rows[0], { users: 0, companies: 0, tours: 0 });
  await db.end();
});

test('favorites API enforces customer ownership and persists across reads', { skip: !enabled }, async () => {
  const path = `/favorites/${ids.tour}`;
  assert.equal((await request('/favorites')).status, 401);
  assert.equal((await request('/favorites', { token: tokens.company })).status, 403);
  assert.equal((await request(`/favorites/${ids.draftTour}`, { token: tokens.customer, method: 'POST' })).status, 404);
  assert.equal((await request(path, { token: tokens.customer, method: 'POST' })).status, 201);
  assert.equal((await request(path, { token: tokens.customer, method: 'POST' })).status, 201);
  assert.equal((await request(path, { token: tokens.customer })).data.favorite, true);
  assert.equal((await request(path, { token: tokens.otherCustomer })).data.favorite, false);
  assert.equal((await request('/favorites', { token: tokens.customer })).data.filter((tour) => tour.id === ids.tour).length, 1);
  assert.equal((await request('/favorites', { token: tokens.otherCustomer })).data.some((tour) => tour.id === ids.tour), false);
  const { RecommendationRepository } = require('../dist/recommendation/repositories/recommendation.repository');
  const recommendation = new RecommendationRepository({ query: (sql, args) => db.query(sql, args) });
  assert.ok((await recommendation.getFavoriteTours(ids.customer)).some((tour) => tour.tourId === ids.tour));
  await request(path, { token: tokens.otherCustomer, method: 'DELETE' });
  assert.equal((await request(path, { token: tokens.customer })).data.favorite, true);
  await request(path, { token: tokens.customer, method: 'DELETE' });
  assert.equal((await request(path, { token: tokens.customer })).data.favorite, false);
  assert.equal((await recommendation.getFavoriteTours(ids.customer)).length, 0);
});

test('FLOW-01 customer booking enforces eligibility, capacity, and serialized overbooking', { skip: !enabled, timeout: 30000 }, async () => {
  const publicTours = await request('/tours/public');
  assert.equal(publicTours.status, 200);
  assert.ok(publicTours.data.some((tour) => tour.id === ids.tour));
  assert.ok(!publicTours.data.some((tour) => tour.id === ids.draftTour));

  const payload = { tourDepartureId: ids.departure, guestCount: 1, contactName: 'QA03 Customer', contactEmail: `customer@${prefix}.invalid`, contactPhone: '0901234567' };
  const booking = await request('/bookings', { token: tokens.customer, method: 'POST', body: payload });
  assert.equal(booking.status, 201);
  ids.booking = booking.data.booking.id;
  assert.equal(Number(booking.data.booking.unitPrice), 1250000);
  assert.equal(booking.data.booking.historicalDataSource, 'SNAPSHOT_V1');

  const snapshot = (await db.query(
    `SELECT tour_title_snapshot,company_name_snapshot,departure_date_snapshot,
            duration_days_snapshot,currency_snapshot,snapshot_version
       FROM bookings WHERE id=$1`,
    [ids.booking],
  )).rows[0];
  assert.equal(snapshot.tour_title_snapshot, 'QA03 Published Tour');
  assert.equal(snapshot.company_name_snapshot, 'STS QA03 Company');
  assert.equal(snapshot.duration_days_snapshot, 2);
  assert.equal(snapshot.currency_snapshot, 'VND');
  assert.equal(snapshot.snapshot_version, 1);
  assert.ok(snapshot.departure_date_snapshot);
  const companyDepartures = await request(`/tours/${ids.tour}/departures`, { token: tokens.company });
  const publicDepartures = await request(`/tours/public/${prefix}-company/${prefix}-published/departures`);
  const companyDeparture = companyDepartures.data.find((entry) => entry.id === ids.departure);
  const publicDeparture = publicDepartures.data.find((entry) => entry.id === ids.departure);
  const expected = (await db.query(`SELECT TO_CHAR(departure_date + 1, 'YYYY-MM-DD') end_date FROM tour_departures WHERE id=$1`, [ids.departure])).rows[0];
  assert.equal(companyDeparture.endDate, expected.end_date);
  assert.equal(companyDeparture.reservedSlots, 1);
  assert.equal(companyDeparture.availableSlots, 2);
  assert.equal(companyDeparture.availableSlots, publicDeparture.availableSlots);

  const massAssigned = await request('/bookings', {
    token: tokens.customer,
    method: 'POST',
    body: { ...payload, tourTitleSnapshot: 'Forged title', snapshotVersion: 1 },
  });
  assert.equal(massAssigned.status, 400);

  await db.query(
    `UPDATE tours SET title='Changed live title',duration_days=9 WHERE id=$1`,
    [ids.tour],
  );
  await db.query(
    `UPDATE companies SET name='Changed live company' WHERE id=$1`,
    [ids.company],
  );
  const preserved = await request(`/bookings/${ids.booking}`, { token: tokens.customer });
  assert.equal(preserved.data.tourTitle, 'QA03 Published Tour');
  assert.equal(preserved.data.companyName, 'STS QA03 Company');
  assert.equal(preserved.data.durationDays, 2);
  assert.equal(preserved.data.historicalDataSource, 'SNAPSHOT_V1');
  const companyView = await request(`/bookings/company/${ids.booking}`, { token: tokens.company });
  assert.equal(companyView.data.durationDays, 2);
  await db.query(`UPDATE tours SET title='QA03 Published Tour',duration_days=2 WHERE id=$1`, [ids.tour]);
  await db.query(`UPDATE companies SET name='STS QA03 Company' WHERE id=$1`, [ids.company]);

  const legacy = await db.query(
    `INSERT INTO bookings(user_id,tour_departure_id,guest_count,unit_price,
       contact_name,contact_email,contact_phone,status,cancelled_at)
     VALUES($1,$2,1,1250000,'Legacy customer',$3,'0900000000','CANCELLED',NOW())
     RETURNING id`,
    [ids.otherCustomer, ids.departure, `other@${prefix}.invalid`],
  );
  ids.legacyBooking = legacy.rows[0].id;
  const legacyView = await request(`/bookings/${ids.legacyBooking}`, { token: tokens.otherCustomer });
  assert.equal(legacyView.data.historicalDataSource, 'LEGACY_LIVE');
  assert.equal(legacyView.data.tourTitle, 'QA03 Published Tour');

  await assert.rejects(
    db.query(
      `INSERT INTO bookings(user_id,tour_departure_id,guest_count,unit_price,
         contact_name,contact_email,contact_phone,snapshot_version)
       VALUES($1,$2,1,1250000,'Partial snapshot',$3,'0900000000',1)`,
      [ids.otherCustomer, ids.departure, `other@${prefix}.invalid`],
    ),
    /ck_bookings_snapshot_complete/,
  );

  const past = await request('/bookings', { token: tokens.customer, method: 'POST', body: { ...payload, tourDepartureId: ids.pastDeparture } });
  assert.equal(past.status, 409);

  const fullPayload = { ...payload, tourDepartureId: ids.fullDeparture };
  const simultaneous = await Promise.all([
    request('/bookings', { token: tokens.customer, method: 'POST', body: fullPayload }),
    request('/bookings', { token: tokens.otherCustomer, method: 'POST', body: { ...fullPayload, contactName: 'Other', contactEmail: `other@${prefix}.invalid` } }),
  ]);
  assert.deepEqual(simultaneous.map((item) => item.status).sort(), [201, 409]);
});

test('customer cancellation releases capacity exactly once and enforces ownership', { skip: !enabled }, async () => {
  const departure = (await db.query(`INSERT INTO tour_departures(tour_id,departure_date,price_per_person,capacity,status)
    VALUES($1,CURRENT_DATE+90,900000,4,'SCHEDULED') RETURNING id`, [ids.tour])).rows[0].id;
  const created = await request('/bookings', { token: tokens.customer, method: 'POST', body: {
    tourDepartureId: departure, guestCount: 2, contactName: 'Cancellation fixture',
    contactEmail: `customer@${prefix}.invalid`, contactPhone: '0901234567',
  } });
  assert.equal(created.status, 201);
  const id = created.data.booking.id;
  const available = async () => Number((await db.query(`SELECT td.capacity - COALESCE(SUM(b.guest_count)
    FILTER (WHERE b.status IN ('PENDING','CONFIRMED')), 0) AS available
    FROM tour_departures td LEFT JOIN bookings b ON b.tour_departure_id=td.id
    WHERE td.id=$1 GROUP BY td.id`, [departure])).rows[0].available);
  const publicAvailable = async () => {
    const response = await request(`/tours/public/${prefix}-company/${prefix}-published/departures`);
    assert.equal(response.status, 200);
    return response.data.find((entry) => entry.id === departure)?.availableSlots;
  };
  assert.equal(await available(), 2);
  assert.equal(await publicAvailable(), 2);
  assert.equal((await request(`/bookings/${id}/cancel`, { token: tokens.otherCustomer, method: 'PATCH' })).status, 404);
  assert.equal(await available(), 2);
  assert.equal((await request(`/bookings/${id}/cancel`, { token: tokens.customer, method: 'PATCH' })).status, 200);
  assert.equal(await available(), 4);
  assert.equal(await publicAvailable(), 4);
  assert.equal((await request(`/bookings/${id}/cancel`, { token: tokens.customer, method: 'PATCH' })).status, 409);
  assert.equal(await available(), 4);
  assert.equal(await publicAvailable(), 4);
  const other = await request('/bookings', { token: tokens.otherCustomer, method: 'POST', body: {
    tourDepartureId: departure, guestCount: 1, contactName: 'Other fixture',
    contactEmail: `other@${prefix}.invalid`, contactPhone: '0901234567',
  } });
  assert.equal(other.status, 201);
  assert.equal(await available(), 3);
  assert.equal(await publicAvailable(), 3);
});

test('SNAPSHOT booking creation follows company-tour-departure locks without deadlock', { skip: !enabled, timeout: 30000 }, async () => {
  await db.query('BEGIN');
  try {
    await db.query('SELECT id FROM companies WHERE id=$1 FOR UPDATE', [ids.company]);
    const pendingBooking = request('/bookings', {
      token: tokens.otherCustomer,
      method: 'POST',
      body: {
        tourDepartureId: ids.departure,
        guestCount: 1,
        contactName: 'Concurrent snapshot customer',
        contactEmail: `other@${prefix}.invalid`,
        contactPhone: '0901234567',
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
    await db.query('SELECT id FROM tours WHERE id=$1 FOR UPDATE', [ids.tour]);
    await db.query('SELECT id FROM tour_departures WHERE id=$1 FOR UPDATE', [ids.departure]);
    await db.query(`UPDATE tours SET title='Concurrent snapshot title' WHERE id=$1`, [ids.tour]);
    await db.query('COMMIT');

    const created = await pendingBooking;
    assert.equal(created.status, 201);
    const stored = (await db.query(
      'SELECT tour_title_snapshot,snapshot_version FROM bookings WHERE id=$1',
      [created.data.booking.id],
    )).rows[0];
    assert.deepEqual(stored, {
      tour_title_snapshot: 'Concurrent snapshot title',
      snapshot_version: 1,
    });
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  } finally {
    await db.query(`UPDATE tours SET title='QA03 Published Tour' WHERE id=$1`, [ids.tour]);
  }
});

test('SNAPSHOT transaction rollback leaves no partial booking', { skip: !enabled }, async () => {
  const marker = `rollback@${prefix}.invalid`;
  await db.query('BEGIN');
  try {
    await db.query(
      `INSERT INTO bookings(user_id,tour_departure_id,guest_count,unit_price,
         contact_name,contact_email,contact_phone,tour_title_snapshot,
         company_name_snapshot,departure_date_snapshot,duration_days_snapshot,
         currency_snapshot,snapshot_version)
       SELECT $1,td.id,1,td.price_per_person,'Rollback snapshot',$2,'0900000000',
         t.title,c.name,td.departure_date,t.duration_days,'VND',1
       FROM tour_departures td
       JOIN tours t ON t.id=td.tour_id
       JOIN companies c ON c.id=t.company_id
       WHERE td.id=$3`,
      [ids.customer, marker, ids.departure],
    );
    await db.query('ROLLBACK');
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  }
  const residue = await db.query('SELECT count(*)::int count FROM bookings WHERE contact_email=$1', [marker]);
  assert.equal(residue.rows[0].count, 0);
});

test('FLOW-02 payment success confirms once; failure and duplicate payment remain safe', { skip: !enabled, timeout: 30000 }, async () => {
  const created = await request('/payments', { token: tokens.customer, method: 'POST', body: { bookingId: ids.booking } });
  assert.equal(created.status, 201);
  ids.payment = created.data.payment.id;
  const success = await request(`/payments/${ids.payment}/simulate`, { token: tokens.customer, method: 'POST', body: { result: 'SUCCESS' } });
  assert.equal(success.status, 201);
  const booking = await request(`/bookings/${ids.booking}`, { token: tokens.customer });
  assert.equal(booking.data.status, 'CONFIRMED');
  assert.equal(booking.data.payment.status, 'SUCCESS');
  const duplicateSimulation = await request(`/payments/${ids.payment}/simulate`, { token: tokens.customer, method: 'POST', body: { result: 'SUCCESS' } });
  assert.equal(duplicateSimulation.status, 201);
  assert.equal(duplicateSimulation.data.status, 'SUCCESS');
  const duplicate = await request('/payments', { token: tokens.customer, method: 'POST', body: { bookingId: ids.booking } });
  assert.equal(duplicate.status, 201);
  assert.equal(duplicate.data.payment.id, ids.payment);
  assert.equal((await db.query('SELECT count(*)::int n FROM payments WHERE booking_id=$1 AND status=$2', [ids.booking, 'SUCCESS'])).rows[0].n, 1);

  const pending = (await db.query(`SELECT id FROM bookings WHERE user_id=$1 AND tour_departure_id=$2`, [ids.customer, ids.fullDeparture])).rows[0];
  if (pending) {
    const failedPayment = await request('/payments', { token: tokens.customer, method: 'POST', body: { bookingId: pending.id } });
    if (failedPayment.status === 201) {
      const failed = await request(`/payments/${failedPayment.data.payment.id}/simulate`, { token: tokens.customer, method: 'POST', body: { result: 'FAILED', failureReason: 'QA fixture' } });
      assert.equal(failed.status, 201);
      const state = await db.query('SELECT status FROM bookings WHERE id=$1', [pending.id]);
      assert.equal(state.rows[0].status, 'PENDING');
    }
  }
});

test('FLOW-03 company booking APIs enforce tenant ownership and consistent payment state', { skip: !enabled }, async () => {
  const own = await request(`/bookings/company/${ids.booking}`, { token: tokens.company });
  assert.equal(own.status, 200);
  assert.equal(own.data.status, 'CONFIRMED');
  assert.equal(own.data.payment.status, 'SUCCESS');
  const foreign = await request(`/bookings/company/${ids.booking}`, { token: tokens.otherCompany });
  assert.equal(foreign.status, 404);
});

test('FLOW-04 completed booking review is unique, tenant scoped, and accepts null sentiment', { skip: !enabled }, async () => {
  const publicPath = `/tours/public/${prefix}-company/${prefix}-published/reviews`;
  const empty = await request(publicPath);
  assert.equal(empty.status, 200);
  assert.equal(empty.data.totalReviews, 0);
  assert.equal(empty.data.averageRating, null);
  assert.equal((await request(`/tours/public/${prefix}-company/${prefix}-draft/reviews`)).status, 404);
  assert.equal((await request('/reviews', { token: tokens.otherCustomer, method: 'POST', body: { bookingId: ids.booking, rating: 5, comment: 'Not mine' } })).status, 404);
  assert.equal((await request('/reviews', { token: tokens.customer, method: 'POST', body: { bookingId: ids.booking, rating: 5, comment: 'Not completed' } })).status, 409);
  await db.query(`UPDATE bookings SET status='COMPLETED',completed_at=NOW() WHERE id=$1`, [ids.booking]);
  assert.equal((await request('/reviews', { token: tokens.customer, method: 'POST', body: { bookingId: ids.booking, rating: 6, comment: 'Invalid' } })).status, 400);
  const review = await request('/reviews', { token: tokens.customer, method: 'POST', body: { bookingId: ids.booking, rating: 5, comment: 'QA03 review' } });
  assert.equal(review.status, 201);
  ids.review = review.data.id;
  const duplicate = await request('/reviews', { token: tokens.customer, method: 'POST', body: { bookingId: ids.booking, rating: 4, comment: 'Duplicate' } });
  assert.equal(duplicate.status, 409);
  assert.equal((await request(`/reviews/mine/${ids.review}`, { token: tokens.otherCustomer, method: 'PATCH', body: { rating: 1, comment: 'Not mine' } })).status, 404);
  const edited = await request(`/reviews/mine/${ids.review}`, { token: tokens.customer, method: 'PATCH', body: { rating: 4, comment: 'Updated review' } });
  assert.equal(edited.status, 200);
  const publicReviews = await request(publicPath);
  assert.equal(publicReviews.data.totalReviews, 1);
  assert.equal(publicReviews.data.averageRating, 4);
  assert.equal(publicReviews.data.items[0].comment, 'Updated review');
  assert.deepEqual(Object.keys(publicReviews.data.items[0]).sort(), ['comment', 'createdAt', 'id', 'rating']);
  await db.query('UPDATE reviews SET sentiment_label=NULL,sentiment_confidence=NULL,sentiment_model_version=NULL,sentiment_analyzed_at=NULL WHERE id=$1', [ids.review]);
  const companyReviews = await request('/reviews/company', { token: tokens.company });
  assert.equal(companyReviews.status, 200);
  const item = companyReviews.data.items.find((entry) => entry.id === ids.review);
  assert.ok(item);
  assert.equal(item.sentimentLabel, null);
});

test('FLOW-05 recommendations use eligible catalog and fallback without fake embeddings', { skip: !enabled, timeout: 30000 }, async () => {
  await db.query(`UPDATE companies SET status='SUSPENDED' WHERE id=$1`, [ids.otherCompany]);
  const recommendations = await request('/recommendations?limit=20', { token: tokens.otherCustomer });
  await db.query(`UPDATE companies SET status='ACTIVE' WHERE id=$1`, [ids.otherCompany]);
  assert.equal(recommendations.status, 200);
  assert.ok(recommendations.data.items.some((item) => item.tour.tourId === ids.tour));
  assert.ok(!recommendations.data.items.some((item) => [ids.draftTour, ids.suspendedTour].includes(item.tour.tourId)));
  assert.equal(recommendations.data.meta.algorithm, 'RULE_BASED_HYBRID_FALLBACK');
  const cache = await db.query('SELECT count(*)::int count FROM tour_embedding_cache WHERE tour_id=ANY($1::int[])', [[ids.tour, ids.draftTour, ids.suspendedTour]]);
  assert.equal(cache.rows[0].count, 0);
});

test('FLOW-06 role and tenant isolation reject cross-portal access', { skip: !enabled }, async () => {
  assert.equal((await request('/analytics/company', { token: tokens.customer })).status, 403);
  assert.equal((await request('/analytics/platform', { token: tokens.customer })).status, 403);
  assert.equal((await request('/analytics/platform', { token: tokens.company })).status, 403);
  assert.equal((await request('/tours/mine', { token: tokens.platform })).status, 403);
  assert.equal((await request(`/tours/mine/${ids.tour}`, { token: tokens.otherCompany })).status, 404);
  const foreignRequests = [
    [`/tours/mine/${ids.tour}`, 'PATCH', { title: 'Foreign edit' }],
    ...['publish', 'pause', 'archive'].map((action) => [`/tours/mine/${ids.tour}/${action}`, 'PATCH']),
    [`/tours/mine/${ids.tour}/images`, 'PUT', { images: [] }],
    [`/tours/mine/${ids.tour}/itinerary`, 'PUT', { days: [] }],
    [`/tours/mine/${ids.tour}/services`, 'PUT', { services: [] }],
    [`/tours/${ids.tour}/departures`, 'POST', { departureDate: '2099-12-01', pricePerPerson: 100000, capacity: 3 }],
    [`/tours/${ids.tour}/departures/${ids.departure}`, 'PATCH', { capacity: 3 }],
    [`/tours/${ids.tour}/departures/${ids.departure}`, 'DELETE'],
    [`/bookings/company/${ids.booking}/status`, 'PATCH', { status: 'COMPLETED' }],
  ];
  for (const [path, method, body] of foreignRequests) {
    const response = await request(path, { token: tokens.otherCompany, method, body });
    assert.equal(response.status, 404, `${method} ${path} must be tenant scoped`);
  }
  await db.query(`UPDATE companies SET status='SUSPENDED' WHERE id=$1`, [ids.otherCompany]);
  const suspendedPublic = await request(`/tours/public/${prefix}-other-company/${prefix}-suspended`);
  assert.equal(suspendedPublic.status, 404);
});

test('FLOW-07 analytics match PostgreSQL booking value and successful payments without attempt multiplication', { skip: !enabled }, async () => {
  const api = await request('/analytics/platform', { token: tokens.platform });
  assert.equal(api.status, 200);
  const expected = await db.query(`SELECT
    (SELECT count(*)::int FROM bookings) bookings,
    (SELECT COALESCE(sum(guest_count*unit_price),0)::numeric FROM bookings) booking_value,
    (SELECT count(*)::int FROM payments WHERE status='SUCCESS') success_count,
    (SELECT COALESCE(sum(amount),0)::numeric FROM payments WHERE status='SUCCESS') success_value,
    (SELECT count(*)::int FROM (SELECT booking_id FROM payments WHERE status='SUCCESS' GROUP BY booking_id HAVING count(*)>1) x) duplicate_success`);
  assert.equal(api.data.overview.totalBookings, expected.rows[0].bookings);
  assert.equal(api.data.overview.totalBookingValue, Number(expected.rows[0].booking_value));
  assert.equal(api.data.overview.successfulPaymentCount, expected.rows[0].success_count);
  assert.equal(api.data.overview.totalSuccessfulPaymentValue, Number(expected.rows[0].success_value));
  assert.equal(api.data.overview.totalRevenue, null);
  assert.equal(api.data.overview.verifiedRealRevenue, null);
  assert.equal(expected.rows[0].duplicate_success, 0);
  assert.ok(Number(expected.rows[0].booking_value) >= Number(expected.rows[0].success_value));
  const methods = await db.query(`SELECT payment_method, count(*)::int AS count, COALESCE(sum(amount),0)::numeric AS amount
    FROM payments WHERE status='SUCCESS' GROUP BY payment_method`);
  for (const method of ['SIMULATED', 'VNPAY']) {
    const row = methods.rows.find((item) => item.payment_method === method);
    assert.deepEqual(api.data.overview.successfulPaymentsByMethod[method], {
      count: row?.count ?? 0,
      amount: Number(row?.amount ?? 0),
    });
  }
  const statuses = await db.query('SELECT status, count(*)::int AS count FROM bookings GROUP BY status ORDER BY status');
  assert.deepEqual(api.data.bookingStatuses, statuses.rows);
  const monthly = await db.query(`SELECT to_char(date_trunc('month', created_at), 'YYYY-MM') AS month,
    count(*)::int AS "bookingCount", COALESCE(sum(guest_count*unit_price) FILTER
    (WHERE status IN ('CONFIRMED','COMPLETED')), 0)::numeric AS revenue
    FROM bookings GROUP BY date_trunc('month', created_at) ORDER BY date_trunc('month', created_at)`);
  assert.deepEqual(api.data.monthlyBookings, monthly.rows.map((row) => ({ ...row, revenue: Number(row.revenue) })));
});

test('platform destination CRUD protects dependencies and enforces roles', { skip: !enabled }, async () => {
  const slug = `${prefix}-destination`;
  const body = { name: 'QA03 Destination', slug, locationName: 'Da Lat', latitude: 11.940419, longitude: 108.458313, status: 'ACTIVE' };
  let id;
  try {
    for (const token of [undefined, tokens.customer, tokens.company]) {
      assert.equal((await request('/destinations/admin', { token, method: 'POST', body })).status, token ? 403 : 401);
    }
    assert.equal((await db.query('SELECT count(*)::int n FROM destinations WHERE slug=$1', [slug])).rows[0].n, 0);
    const invalidLatitude = await request('/destinations/admin', { token: tokens.platform, method: 'POST', body: { ...body, latitude: 91 } });
    assert.equal(invalidLatitude.status, 400);
    assert.ok(invalidLatitude.data.message.includes('Vĩ độ phải nằm trong khoảng -90 đến 90.'));
    const precision = await request('/destinations/admin', { token: tokens.platform, method: 'POST', body: { ...body, latitude: 11.1234567 } });
    assert.equal(precision.status, 400);
    assert.ok(precision.data.message.some((message) => message.includes('tối đa 6 chữ số thập phân')));
    const missing = { ...body }; delete missing.longitude;
    assert.equal((await request('/destinations/admin', { token: tokens.platform, method: 'POST', body: missing })).status, 400);
    const created = await request('/destinations/admin', { token: tokens.platform, method: 'POST', body });
    assert.equal(created.status, 201); id = created.data.id;
    const duplicate = await request('/destinations/admin', { token: tokens.platform, method: 'POST', body });
    assert.equal(duplicate.status, 409);
    assert.equal(duplicate.data.message, 'Slug điểm đến đã tồn tại.');
    assert.equal((await request(`/destinations/admin/${id}`, { token: tokens.platform })).status, 200);
    assert.equal((await request(`/destinations/admin/${id}`, { token: tokens.customer, method: 'PATCH', body: { name: 'Foreign' } })).status, 403);
    assert.equal((await request(`/destinations/admin/${id}`, { token: tokens.platform, method: 'PATCH', body: { name: 'Updated QA03', status: 'INACTIVE' } })).status, 200);
    assert.ok(!(await request('/destinations')).data.some((item) => item.id === id));
    const used = await request(`/destinations/admin/${ids.destination}`, { token: tokens.platform, method: 'DELETE' });
    assert.equal(used.status, 409);
    assert.equal(used.data.message, 'Điểm đến đang được sử dụng và không thể xóa.');
    assert.equal((await request(`/destinations/admin/${id}`, { token: tokens.company, method: 'DELETE' })).status, 403);
    assert.equal((await request(`/destinations/admin/${id}`, { token: tokens.platform, method: 'DELETE' })).status, 200);
    id = undefined;
  } finally {
    if (id) await db.query('DELETE FROM destinations WHERE id=$1 AND slug=$2', [id, slug]);
  }
});

test('registration setting rejects new customers in Vietnamese and preserves login', { skip: !enabled }, async () => {
  const email = `registration@${prefix}.invalid`;
  const baseline = await request('/platform/settings', { token: tokens.platform });
  assert.equal(baseline.status, 200);
  assert.equal((await db.query('SELECT count(*)::int n FROM users WHERE email=$1', [email])).rows[0].n, 0);
  let created = false;
  try {
    assert.equal((await request('/platform/settings', { token: tokens.platform, method: 'PATCH', body: { allowCustomerRegistration: false } })).status, 200);
    const registration = { email, password, fullName: 'QA Registration' };
    const denied = await request('/auth/register', { method: 'POST', body: registration });
    assert.equal(denied.status, 403);
    assert.equal(denied.data.message, 'Hệ thống đang tạm ngừng tiếp nhận đăng ký tài khoản khách hàng mới.');
    assert.equal((await request('/auth/login', { method: 'POST', body: { email: `customer@${prefix}.invalid`, password } })).status, 200);
    assert.equal((await request('/platform/settings', { token: tokens.platform, method: 'PATCH', body: { allowCustomerRegistration: true } })).status, 200);
    const accepted = await request('/auth/register', { method: 'POST', body: registration });
    assert.equal(accepted.status, 201);
    created = true;
  } finally {
    try {
      const restored = await request('/platform/settings', { token: tokens.platform, method: 'PATCH', body: { allowCustomerRegistration: baseline.data.allowCustomerRegistration } });
      assert.equal(restored.status, 200);
    } finally {
      if (created) await db.query('DELETE FROM users WHERE email=$1', [email]);
    }
  }
});

test('platform write endpoints reject other roles without changing data', { skip: !enabled }, async () => {
  const before = await db.query(`SELECT (SELECT row_to_json(c) FROM companies c WHERE id=$1) company,
    (SELECT row_to_json(c) FROM tour_categories c WHERE id=$2) category,
    (SELECT row_to_json(d) FROM destinations d WHERE id=$3) destination,
    (SELECT row_to_json(s) FROM platform_settings s WHERE id=1) settings`, [ids.otherCompany, ids.category, ids.destination]);
  const actions = [
    [`/companies/${ids.otherCompany}/approve`, 'PATCH'],
    [`/companies/${ids.otherCompany}/status`, 'PATCH', { status: 'ACTIVE' }],
    ['/categories', 'POST', { code: 'QA03_FORBIDDEN', name: 'Forbidden category' }],
    [`/categories/${ids.category}`, 'PATCH', { name: 'Forbidden edit' }],
    [`/categories/${ids.category}/status`, 'PATCH', { isActive: false }],
    ['/destinations/admin', 'POST', { name: 'Forbidden', slug: 'qa03-forbidden', locationName: 'Da Lat', latitude: 11, longitude: 108 }],
    [`/destinations/admin/${ids.destination}`, 'PATCH', { name: 'Forbidden edit' }],
    [`/destinations/admin/${ids.destination}`, 'DELETE'],
    ['/platform/settings', 'PATCH', { platformName: 'Forbidden edit' }],
  ];
  for (const [path, method, body] of actions) {
    for (const token of [undefined, tokens.customer, tokens.company]) {
      const response = await request(path, { token, method, body });
      assert.equal(response.status, token ? 403 : 401, `${method} ${path}`);
    }
  }
  const after = await db.query(`SELECT (SELECT row_to_json(c) FROM companies c WHERE id=$1) company,
    (SELECT row_to_json(c) FROM tour_categories c WHERE id=$2) category,
    (SELECT row_to_json(d) FROM destinations d WHERE id=$3) destination,
    (SELECT row_to_json(s) FROM platform_settings s WHERE id=1) settings`, [ids.otherCompany, ids.category, ids.destination]);
  assert.deepEqual(after.rows, before.rows);
  assert.equal((await db.query("SELECT count(*)::int n FROM tour_categories WHERE code='QA03_FORBIDDEN'")).rows[0].n, 0);
  assert.equal((await db.query("SELECT count(*)::int n FROM destinations WHERE slug='qa03-forbidden'")).rows[0].n, 0);
});

test('platform company lifecycle enforces active company and public booking eligibility', { skip: !enabled }, async () => {
  await db.query("UPDATE companies SET status='PENDING' WHERE id=$1", [ids.otherCompany]);
  const path = `/tours/public/${prefix}-other-company/${prefix}-suspended`;
  assert.equal((await request('/companies/active-context', { token: tokens.otherCompany })).status, 403);
  assert.equal((await request(`/companies/${ids.otherCompany}/approve`, { token: tokens.platform, method: 'PATCH' })).status, 200);
  assert.equal((await request('/companies/active-context', { token: tokens.otherCompany })).status, 200);
  assert.equal((await request(path)).status, 200);
  assert.equal((await request(`/companies/${ids.otherCompany}/status`, { token: tokens.platform, method: 'PATCH', body: { status: 'SUSPENDED' } })).status, 200);
  assert.equal((await request('/companies/active-context', { token: tokens.otherCompany })).status, 403);
  assert.equal((await request(path)).status, 404);
  const booking = await request('/bookings', { token: tokens.customer, method: 'POST', body: { tourDepartureId: ids.suspendedDeparture, guestCount: 1, contactName: 'QA Customer', contactEmail: `customer@${prefix}.invalid` } });
  assert.notEqual(booking.status, 201);
  assert.equal((await request(`/companies/${ids.otherCompany}/status`, { token: tokens.platform, method: 'PATCH', body: { status: 'ACTIVE' } })).status, 200);
  assert.equal((await request(path)).status, 200);
});

test('platform category and settings writes validate and restore fixture state', { skip: !enabled }, async () => {
  const settings = await request('/platform/settings', { token: tokens.platform });
  const code = 'QA03_PLATFORM_TEST';
  let categoryId;
  try {
    const created = await request('/categories', { token: tokens.platform, method: 'POST', body: { code, name: 'QA03 Platform Category' } });
    assert.equal(created.status, 201); categoryId = created.data.id;
    assert.equal((await request('/categories', { token: tokens.platform, method: 'POST', body: { code, name: 'QA03 Different' } })).status, 409);
    assert.equal((await request('/categories', { token: tokens.platform, method: 'POST', body: { code: '', name: '' } })).status, 400);
    assert.equal((await request(`/categories/${categoryId}`, { token: tokens.platform, method: 'PATCH', body: { name: 'QA03 Category Updated' } })).status, 200);
    assert.equal((await request(`/categories/${categoryId}/status`, { token: tokens.platform, method: 'PATCH', body: { isActive: false } })).status, 200);
    assert.ok(!(await request('/categories')).data.some((item) => item.id === categoryId));
    assert.equal((await request(`/categories/${categoryId}/status`, { token: tokens.platform, method: 'PATCH', body: { isActive: true } })).status, 200);
    assert.ok((await request('/categories')).data.some((item) => item.id === categoryId));
    assert.equal((await request('/platform/settings', { token: tokens.platform, method: 'PATCH', body: { roleCode: 'PLATFORM_ADMIN' } })).status, 400);
    assert.equal((await request('/platform/settings', { token: tokens.platform, method: 'PATCH', body: { supportEmail: 'invalid' } })).status, 400);
    assert.equal((await request('/platform/settings', { token: tokens.platform, method: 'PATCH', body: { platformName: 'QA03 Platform' } })).status, 200);
    const changed = await request('/platform/settings', { token: tokens.platform });
    assert.equal(changed.data.platformName, 'QA03 Platform');
    assert.equal(changed.data.maintenanceMode, settings.data.maintenanceMode);
  } finally {
    try { assert.equal((await request('/platform/settings', { token: tokens.platform, method: 'PATCH', body: { platformName: settings.data.platformName } })).status, 200); }
    finally { if (categoryId) await db.query('DELETE FROM tour_categories WHERE id=$1 AND code=$2', [categoryId, code]); }
  }
});
