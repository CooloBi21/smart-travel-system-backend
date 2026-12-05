const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const {
  assertSafeTestDatabaseUrl,
  assertConnectedTestDatabase,
} = require('./helpers/postgres-test-safety.cjs');

const source = fs.readFileSync(path.join(__dirname, '../database/seeds/seed-sts-demo-travel.js'), 'utf8');

test('seed uses company, tour and ordered departure locking', () => {
  const companyLock = source.indexOf("SELECT id FROM public.companies WHERE id=$1 FOR UPDATE");
  const tourLock = source.indexOf("FOR UPDATE OF t");
  const departureLock = source.indexOf("ORDER BY id FOR UPDATE");
  assert.ok(companyLock >= 0);
  assert.ok(tourLock >= 0);
  assert.ok(departureLock >= 0);
});

test('tour and departure upserts have booking-history guards', () => {
  assert.match(source, /UPDATE public\.tours[\s\S]*?WHERE id=\$8 AND company_id=\$9[\s\S]*?NOT EXISTS/);
  assert.match(source, /UPDATE public\.tour_departures[\s\S]*?status='SCHEDULED'[\s\S]*?NOT EXISTS/);
  assert.match(source, /departure_date::text AS departure_date/);
});

test('PostgreSQL concurrency safety rejects development and unknown databases', () => {
  assert.throws(
    () => assertSafeTestDatabaseUrl('postgresql://local.invalid/smart_travel_system_v2'),
    /development database/,
  );
  assert.throws(
    () => assertSafeTestDatabaseUrl('postgresql://local.invalid/another_database'),
    /dedicated test database/,
  );
  assert.equal(
    assertSafeTestDatabaseUrl('postgresql://local.invalid/smart_travel_system_v2_test'),
    'smart_travel_system_v2_test',
  );
  assert.throws(() => assertConnectedTestDatabase('smart_travel_system_v2'));
});
