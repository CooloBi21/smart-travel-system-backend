'use strict';
// STS-FORECAST-02: aggregate DATA-04 only, local PostgreSQL, read-only.
const assert = require('node:assert/strict');
const path = require('node:path');
const { createRequire } = require('node:module');
const START = '2026-07-01';
const END = '2026-12-06';
const DAY = 86400000;
const dates = Array.from({ length: 159 }, (_, i) =>
  new Date(Date.parse(START + 'T00:00:00Z') + i * DAY).toISOString().slice(0, 10));
assert.equal(dates.at(-1), END);
const dateIndex = new Map(dates.map((date, i) => [date, i]));
const sum = a => a.reduce((x, y) => x + y, 0);
function summarize(counts) {
  return { days: counts.length, bookings: sum(counts),
    zeroDays: counts.filter(n => n === 0).length,
    nonzeroDays: counts.filter(n => n > 0).length,
    maximumDaily: Math.max(...counts),
    splitBookings: { train: sum(counts.slice(0, 103)),
      validation: sum(counts.slice(103, 131)), test: sum(counts.slice(131)) },
    dailyCounts: counts };
}
async function main() {
  const repoRequire = createRequire(path.join(process.cwd(), 'package.json'));
  assert.equal(repoRequire('./package.json').name, 'sts-backend', 'Run from sts-backend');
  repoRequire('dotenv').config({ path: path.join(process.cwd(), '.env'), quiet: true });
  const { Client } = repoRequire('pg');
  const db = new Client({ host: '127.0.0.1', port: Number(process.env.DB_PORT || 5432),
    user: process.env.DB_USER, password: process.env.DB_PASSWORD,
    database: 'smart_travel_system_v2_data03_test', connectionTimeoutMillis: 5000 });
  await db.connect();
  try {
    await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    await db.query("SET LOCAL statement_timeout = '10s'");
    const { rows: [identity] } = await db.query(`SELECT current_database() AS db,
      host(inet_server_addr()) AS server_host, host(inet_client_addr()) AS client_host,
      current_setting('transaction_read_only') AS read_only`);
    assert.equal(identity.db, 'smart_travel_system_v2_data03_test');
    assert.ok(['127.0.0.1', '::1'].includes(identity.server_host));
    assert.ok(['127.0.0.1', '::1'].includes(identity.client_host));
    assert.equal(identity.read_only, 'on');
    const { rows } = await db.query(`SELECT
      to_char((b.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date, 'YYYY-MM-DD') AS day,
      t.company_id, b.status, count(*)::int AS n
      FROM public.bookings b
      JOIN public.users u ON u.id = b.user_id
      LEFT JOIN public.tour_departures td ON td.id = b.tour_departure_id
      LEFT JOIN public.tours t ON t.id = td.tour_id
      WHERE b.special_request = 'sts-data04-synthetic'
        AND u.email LIKE 'sts-data04-synthetic-%@example.invalid'
      GROUP BY 1, 2, 3 ORDER BY 1, 2, 3`);
    const platform = Array(159).fill(0);
    const companies = new Map();
    const statuses = {};
    for (const row of rows) {
      assert.ok(dateIndex.has(row.day), `Fixture outside declared coverage: ${row.day}`);
      const companyId = Number(row.company_id);
      assert.ok(Number.isSafeInteger(companyId) && companyId > 0, 'Missing company ownership');
      assert.ok(Number.isSafeInteger(row.n) && row.n > 0, 'Invalid booking count');
      assert.ok(['COMPLETED', 'CANCELLED', 'PENDING'].includes(row.status), 'Unexpected fixture status');
      if (!companies.has(companyId)) companies.set(companyId, Array(159).fill(0));
      const i = dateIndex.get(row.day);
      platform[i] += row.n;
      companies.get(companyId)[i] += row.n;
      statuses[row.status] = (statuses[row.status] || 0) + row.n;
    }
    assert.equal(sum(platform), 150, 'DATA-04 booking count mismatch');
    assert.equal(statuses.COMPLETED, 120);
    assert.equal(statuses.CANCELLED, 20);
    assert.equal(statuses.PENDING, 10);
    assert.equal(platform.filter(n => n === 0).length, 58, 'Zero-day count mismatch');
    const companySeries = [...companies.entries()].sort((a,b) => a[0] - b[0]);
    for (let i = 0; i < dates.length; i++) {
      assert.equal(sum(companySeries.map(([, counts]) => counts[i])), platform[i], 'Company reconciliation mismatch');
    }
    await db.query('ROLLBACK');
    const report = { status: 'PASS_FORECAST_DATA_VALIDATION', identity,
      source: 'DATA04_SYNTHETIC_ONLY', demandDefinition: 'booking creation date, all statuses, count bookings not guests',
      timezone: 'Asia/Ho_Chi_Minh', coverage: { start: START, end: END, days: 159 },
      split: { train: { start: dates[0], end: dates[102], days: 103 },
        validation: { start: dates[103], end: dates[130], days: 28 },
        test: { start: dates[131], end: dates[158], days: 28 } },
      statuses, platform: summarize(platform),
      companies: companySeries.map(([companyId, counts]) => ({ companyId, ...summarize(counts) })),
      companyScopeNote: 'Only companies with DATA-04 bookings are listed; zero days are only within declared synthetic coverage.',
      dailyCountsIndex: 'Index 0 is coverage.start; consecutive calendar days.',
      databaseWrites: 0, externalApiCalls: 0 };
    console.log(JSON.stringify(report));
  } catch (error) {
    await db.query('ROLLBACK').catch(() => {});
    throw error;
  } finally { await db.end(); }
}
main().catch(error => { console.error('STOP:', error.message); process.exitCode = 1; });
