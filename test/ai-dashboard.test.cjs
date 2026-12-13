'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const base = ['dist', 'dist/src'].find((dir) => fs.existsSync(path.join(dir, 'analytics/analytics.service.js')));
assert.ok(base, 'Build backend before running dashboard tests');
const { AnalyticsService } = require(path.resolve(base, 'analytics/analytics.service.js'));

function repository() {
  const scopes = [];
  const repo = {
    getBookingTrend: async (id) => { scopes.push(id); return [{ month: '2026-11', booking_count: '2' }, { month: '2026-10', booking_count: '3' }]; },
    getTopTours: async (id) => { scopes.push(id); return [{ tour_id: 7, title: 'Tour test', destination_name: 'Huế', booking_count: '3', view_count: '5', favorite_count: '2' }]; },
    getTopDestinations: async (id) => { scopes.push(id); return [{ destination_id: 2, name: 'Huế', booking_count: '3' }]; },
    getSentimentDistribution: async (id) => { scopes.push(id); return [{ label: 'POSITIVE', review_count: '2' }, { label: 'NEGATIVE', review_count: '1' }, { label: 'UNANALYZED', review_count: '1' }]; },
    getBehaviorSummary: async (id) => { scopes.push(id); return [{ action_type: 'VIEW', event_count: '5' }]; },
  };
  return { repo, scopes };
}

test('platform insight totals use saved labels, including unanalyzed and missing neutral', async () => {
  const { repo, scopes } = repository();
  const result = await new AnalyticsService(repo).getDashboardInsights(null);
  assert.deepEqual(scopes, [null, null, null, null, null]);
  assert.deepEqual(result.bookingTrend.map((row) => row.month), ['2026-10', '2026-11']);
  assert.deepEqual(result.sentiment, {
    totalReviews: 4, analyzedReviews: 3, unanalyzedReviews: 1,
    distribution: [
      { label: 'POSITIVE', count: 2, percentage: 50 },
      { label: 'NEUTRAL', count: 0, percentage: 0 },
      { label: 'NEGATIVE', count: 1, percentage: 25 },
      { label: 'UNANALYZED', count: 1, percentage: 25 },
    ], percentageBase: 'TOTAL_REVIEWS',
  });
  assert.equal(result.topTours[0].bookingCount, 3);
  assert.equal(result.topTours[0].viewCount, 5);
  assert.equal(result.behavior.favoriteEvents, 0);
});

test('company scope is passed to every repository read', async () => {
  const { repo, scopes } = repository();
  await new AnalyticsService(repo).getDashboardInsights(9);
  assert.deepEqual(scopes, [9, 9, 9, 9, 9]);
});

test('empty data does not manufacture percentages or counts', async () => {
  const { repo } = repository();
  Object.assign(repo, {
    getBookingTrend: async () => [], getTopTours: async () => [],
    getTopDestinations: async () => [], getSentimentDistribution: async () => [],
    getBehaviorSummary: async () => [],
  });
  const result = await new AnalyticsService(repo).getDashboardInsights(null);
  assert.deepEqual(result.topTours, []);
  assert.equal(result.sentiment.totalReviews, 0);
  assert.equal(result.sentiment.distribution[0].percentage, null);
});

test('existing revenue contract stays null when combining insights', async () => {
  const { repo } = repository();
  Object.assign(repo, {
    getPlatformOverview: async () => ({}),
    getBookingStatusStatistics: async () => [], getMonthlyBookings: async () => [],
    getCompanyOverview: async () => ({}),
    getCompanyBookingStatusStatistics: async () => [], getCompanyMonthlyBookings: async () => [],
  });
  const service = new AnalyticsService(repo);
  for (const result of [await service.getPlatformAnalytics(), await service.getCompanyAnalytics(9)]) {
    assert.equal(result.overview.totalRevenue, null);
    assert.equal(result.overview.verifiedRealRevenue, null);
    assert.equal(result.insights.topTours.length, 1);
  }
});
