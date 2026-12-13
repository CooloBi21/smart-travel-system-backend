'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');

async function main() {
  assert.equal(process.argv[2], '--local-readonly');
  const root = process.cwd();
  const localRequire = createRequire(path.join(root, 'package.json'));
  assert.equal(localRequire('./package.json').name, 'sts-backend');
  localRequire('dotenv').config({ path: path.join(root, '.env'), quiet: true });
  const { Client } = localRequire('pg');
  const base = ['dist', 'dist/src'].find((dir) => fs.existsSync(path.join(root, dir, 'analytics/analytics.service.js')));
  assert.ok(base, 'Build backend first');
  const { AnalyticsService } = localRequire(path.join(root, base, 'analytics/analytics.service.js'));
  const { AnalyticsRepository } = localRequire(path.join(root, base, 'analytics/repositories/analytics.repository.js'));
  const client = new Client({ host: '127.0.0.1', port: Number(process.env.DB_PORT || 5432),
    user: process.env.DB_USER, password: process.env.DB_PASSWORD,
    database: 'smart_travel_system_v2_data03_test', connectionTimeoutMillis: 5000,
    options: '-c default_transaction_read_only=on -c statement_timeout=10000' });
  await client.connect();
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const { rows: [identity] } = await client.query(`SELECT current_database() AS db,
      host(inet_server_addr()) AS server_host, host(inet_client_addr()) AS client_host,
      current_setting('transaction_read_only') AS read_only`);
    assert.equal(identity.db, 'smart_travel_system_v2_data03_test');
    assert.ok(['127.0.0.1', '::1'].includes(identity.server_host));
    assert.ok(['127.0.0.1', '::1'].includes(identity.client_host));
    assert.equal(identity.read_only, 'on');

    let queue = Promise.resolve();
    const repo = new AnalyticsRepository({ query: (sql, params) => {
      const result = queue.then(() => client.query(sql, params));
      queue = result.then(() => {}, () => {});
      return result;
    } });
    const service = new AnalyticsService(repo);
    const platform = await service.getDashboardInsights(null);
    const company = await service.getDashboardInsights(1);
    const secondCompany = await service.getDashboardInsights(3);
    const scalar = async (sql, params = []) => Number((await client.query(sql, params)).rows[0].n);
    const bookingTotal = await scalar('SELECT COUNT(*) AS n FROM public.bookings');
    assert.equal(platform.bookingTrend.reduce((n, row) => n + row.bookingCount, 0),
      bookingTotal, 'Monthly trend total');
    const companyBookings = await scalar(`SELECT COUNT(*) AS n FROM public.bookings b
      JOIN public.tour_departures td ON td.id=b.tour_departure_id
      JOIN public.tours t ON t.id=td.tour_id WHERE t.company_id=$1`, [1]);
    assert.equal(company.bookingTrend.reduce((n, row) => n + row.bookingCount, 0), companyBookings);
    const secondCompanyBookings = await scalar(`SELECT COUNT(*) AS n FROM public.bookings b
      JOIN public.tour_departures td ON td.id=b.tour_departure_id
      JOIN public.tours t ON t.id=td.tour_id WHERE t.company_id=$1`, [3]);
    assert.equal(secondCompany.bookingTrend.reduce((n, row) => n + row.bookingCount, 0), secondCompanyBookings);
    const reviewsTotal = await scalar('SELECT COUNT(*) AS n FROM public.reviews');
    assert.equal(platform.sentiment.totalReviews, reviewsTotal);
    assert.equal(platform.sentiment.unanalyzedReviews,
      await scalar('SELECT COUNT(*) AS n FROM public.reviews WHERE sentiment_label IS NULL'));
    assert.equal(platform.sentiment.distribution.reduce((n, row) => n + row.count, 0), reviewsTotal);
    const companyReviews = await scalar(`SELECT COUNT(*) AS n FROM public.reviews r
      JOIN public.bookings b ON b.id=r.booking_id
      JOIN public.tour_departures td ON td.id=b.tour_departure_id
      JOIN public.tours t ON t.id=td.tour_id WHERE t.company_id=$1`, [1]);
    assert.equal(company.sentiment.totalReviews, companyReviews);
    for (const row of platform.topTours) {
      const booked = await scalar(`SELECT COUNT(*) AS n FROM public.bookings b
        JOIN public.tour_departures td ON td.id=b.tour_departure_id WHERE td.tour_id=$1`, [row.tourId]);
      assert.equal(row.bookingCount, booked, 'Top tour count must not multiply across joins');
      assert.equal(row.viewCount,
        await scalar(`SELECT COUNT(*) AS n FROM public.behavior_logs
          WHERE tour_id=$1 AND action_type='VIEW'`, [row.tourId]));
      assert.equal(row.favoriteCount,
        await scalar('SELECT COUNT(*) AS n FROM public.favorites WHERE tour_id=$1', [row.tourId]));
    }
    for (const row of platform.topDestinations) {
      assert.equal(row.bookingCount, await scalar(`SELECT COUNT(*) AS n FROM public.bookings b
        JOIN public.tour_departures td ON td.id=b.tour_departure_id
        JOIN public.tours t ON t.id=td.tour_id WHERE t.destination_id=$1`, [row.destinationId]));
    }
    for (const row of company.topTours) {
      assert.equal(await scalar('SELECT COUNT(*) AS n FROM public.tours WHERE id=$1 AND company_id=$2', [row.tourId, 1]), 1);
    }
    for (const row of secondCompany.topTours) {
      assert.equal(await scalar('SELECT COUNT(*) AS n FROM public.tours WHERE id=$1 AND company_id=$2', [row.tourId, 3]), 1);
    }
    assert.equal(platform.behavior.scope, 'TOUR_LINKED_EVENTS');
    const { rows: testAccounts } = await client.query(`SELECT u.email, r.code AS role, c.id AS company_id
      FROM public.users u JOIN public.roles r ON r.id=u.role_id
      LEFT JOIN public.companies c ON c.account_user_id=u.id
      WHERE u.is_active AND r.code IN ('PLATFORM_ADMIN','COMPANY_ADMIN')
        AND (u.email LIKE '%.invalid' OR u.email LIKE '%@example.invalid')
        AND (r.code='PLATFORM_ADMIN' OR (c.status='ACTIVE' AND c.id=1))
      ORDER BY r.code, u.id`);
    await client.query('ROLLBACK');
    console.log(JSON.stringify({ status: 'PASS_DASHBOARD_READONLY', database: identity.db,
      platform: { bookings: bookingTotal, reviews: reviewsTotal,
        sentiment: platform.sentiment.distribution.map((row) => [row.label, row.count]),
        topTours: platform.topTours.length },
      company1: { bookings: companyBookings, reviews: companyReviews, topTours: company.topTours.length },
      company3: { bookings: secondCompanyBookings, topTours: secondCompany.topTours.length },
      testAccounts,
      databaseWrites: 0 }));
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally { await client.end(); }
}
main().catch((error) => { console.error('Dashboard validation failed:', error.message); process.exitCode = 1; });
