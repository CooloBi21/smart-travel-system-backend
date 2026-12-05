const assert = require('node:assert/strict');
const test = require('node:test');

const { extractListing, crawlSources } = require('../database/crawlers/vietnam-tour-sources');
const { parseDuration, parsePrice, resolveDestination, isInternationalTour, canonicalizeSourceUrl, normalizeAndDeduplicate } = require('../database/crawlers/vietnam-tour-normalizer');
const { parseOptions, run, sameTour, planAndImport } = require('../database/crawlers/crawl-vietnam-tours');
const { DESTINATIONS, execute: planDestinations } = require('../database/seeds/seed-vietnam-destinations');

test('duration and VND price parsing preserve catalog semantics', () => {
  assert.equal(parseDuration('Phú Quốc 3N2Đ'), 3);
  assert.equal(parseDuration('Hành trình 4 ngày 3 đêm'), 4);
  assert.equal(parsePrice('Giá từ 4.379.000 ₫'), 4379000);
  assert.equal(parsePrice('Liên hệ'), null);
});

test('source adapter extracts only same-host tour detail candidates', () => {
  const html = `
    <article><a href="/tour/phu-quoc-3n2d" title="Phú Quốc nghỉ dưỡng 3N2Đ">Chi tiết</a><span>Giá 4.379.000 đ</span></article>
    <a href="https://example.com/tour/foreign">Tour ngoài 2N1Đ 2.000.000 đ</a>`;
  const items = extractListing(html, {
    code: 'SAIGONTOURIST', listingUrl: 'https://saigontourist.net/tours/phu-quoc',
    hosts: ['saigontourist.net'], detailPath: /\/tour\//,
  }, 10);
  assert.equal(items.length, 1);
  assert.equal(items[0].sourceUrl, 'https://saigontourist.net/tour/phu-quoc-3n2d');
});

test('Vietravel structured card keeps source code, departure, duration and exact VND price', () => {
  const html = `<ol><li>
    <a href="moc-chau-2n1d" data-field="tourName">M\u1ed9c Ch\u00e2u 2N1\u0110</a>
    <span data-field="tourCode">NDHAN120-015-080527XE</span>
    <span data-field="departureFrom">H\u00e0 N\u1ed9i</span>
    <span data-field="duration">2N1\u0110</span>
    <span data-field="priceFrom" data-price="2190000">2190000</span>
  </li></ol>`;
  const [item] = extractListing(html, {
    code: 'VIETRAVEL', listingUrl: 'https://travel.com.vn/en/du-lich-viet-nam.aspx',
    hosts: ['travel.com.vn'], detailPath: /moc-chau/,
  }, 10);
  assert.equal(item.sourceId, 'NDHAN120-015-080527XE');
  assert.equal(item.departureFrom, 'H\u00e0 N\u1ed9i');
  assert.equal(parseDuration(item.context), 2);
  assert.equal(parsePrice(item.context), 2190000);
});

test('source filter fetches Vietravel only', async () => {
  const requested = [];
  const listing = `<li><a href="moc-chau-2n1d" data-field="tourName">M\u1ed9c Ch\u00e2u 2N1\u0110</a>
    <span data-field="tourCode">NDHAN120-015-080527XE</span><span data-field="departureFrom">H\u00e0 N\u1ed9i</span>
    <span data-field="duration">2N1\u0110</span><span data-field="priceFrom" data-price="2190000">2190000</span></li>`;
  const result = await crawlSources({
    limit: 10, sourceCodes: ['VIETRAVEL'],
    fetcher: async (url) => { requested.push(url); return url.includes('du-lich-viet-nam') ? listing : '<h1>M\u1ed9c Ch\u00e2u 2N1\u0110</h1>'; },
  });
  assert.equal(result.report.length, 1);
  assert.equal(result.report[0].source, 'VIETRAVEL');
  assert.equal(requested.some((url) => url.includes('bestprice') || url.includes('saigontourist')), false);
});

test('normalization is stable, deduplicated and never invents departures', () => {
  const raw = {
    sourceCode: 'TEST', sourceId: 'PQ-01', sourceUrl: 'https://example.test/tour/pq-01',
    title: 'Phú Quốc nghỉ dưỡng 3N2Đ', context: 'Giá từ 4.379.000 đ',
  };
  const items = normalizeAndDeduplicate([raw, raw], {
    destinations: [{ id: 1, slug: 'phu-quoc', name: 'Phú Quốc' }],
  });
  assert.equal(items.length, 1);
  assert.equal(items[0].durationDays, 3);
  assert.equal(items[0].categoryCode, 'PACKAGE_TOUR');
  assert.equal(items[0].departures.length, 0);
  assert.equal(items[0].status, 'DRAFT');
});

test('source provenance canonicalizes tracking parameters without dropping identity parameters', () => {
  assert.equal(
    canonicalizeSourceUrl('https://example.test/tour?id=42&utm_source=mail&variant=sea#details'),
    'https://example.test/tour?id=42&variant=sea',
  );
});

test('destination aliases resolve only canonical database destinations', () => {
  const destinations = [
    { slug: 'phu-quoc', name: 'Phú Quốc' },
    { slug: 'nha-co-phung-hung', name: 'Nhà cổ Phùng Hưng' },
  ];
  assert.equal(resolveDestination('Tour đảo Phú Quốc', destinations)?.slug, 'phu-quoc');
  assert.equal(resolveDestination('Khám phá Hội An', destinations), null);
  assert.equal(resolveDestination('Tham quan Nhà cổ Phùng Hưng', destinations)?.slug, 'nha-co-phung-hung');
});

test('destination matching ignores departure and selects the first itinerary destination', () => {
  const destinations = [
    { slug: 'can-tho', name: 'C\u1ea7n Th\u01a1' },
    { slug: 'chau-doc', name: 'Ch\u00e2u \u0110\u1ed1c' },
    { slug: 'mu-cang-chai', name: 'M\u00f9 Cang Ch\u1ea3i' },
  ];
  assert.equal(resolveDestination('H\u00e0 N\u1ed9i - M\u00f9 Cang Ch\u1ea3i - T\u00fa L\u1ec7', destinations, 'H\u00e0 N\u1ed9i').slug, 'mu-cang-chai');
  assert.equal(resolveDestination('Mi\u1ec1n T\u00e2y: Ch\u00e2u \u0110\u1ed1c - C\u1ea7n Th\u01a1', destinations).slug, 'chau-doc');
  assert.equal(isInternationalTour({ title: 'Nh\u1eadt B\u1ea3n Tokyo 5N4\u0110', sourceUrl: 'https://example.test/tokyo' }), true);
});

test('destination seed is insert-only and idempotent in dry-run planning', async () => {
  const current = new Map();
  const client = { query: async (sql, params) => {
    if (sql.includes('current_database')) return { rows: [{ name: 'smart_travel_system_v2' }] };
    if (sql.includes('FROM public.destinations WHERE slug')) return { rows: current.has(params[0]) ? [current.get(params[0])] : [] };
    throw new Error(`Unexpected SQL: ${sql}`);
  } };
  const first = await planDestinations(client, { apply: false });
  assert.equal(first.summary.INSERT, DESTINATIONS.length);
  for (const destination of DESTINATIONS) current.set(destination.slug, {
    name: destination.name, slug: destination.slug, location_name: destination.locationName,
    latitude: String(destination.latitude), longitude: String(destination.longitude), status: 'ACTIVE',
  });
  const second = await planDestinations(client, { apply: false });
  assert.equal(second.summary.INSERT, 0);
  assert.equal(second.summary.SKIP, DESTINATIONS.length);
});

test('apply requires explicit confirmation and dry-run is default', () => {
  assert.equal(parseOptions([]).apply, false);
  assert.equal(parseOptions(['--source=VIETRAVEL']).source, 'VIETRAVEL');
  assert.throws(() => parseOptions(['--source=UNKNOWN']));
  assert.throws(() => parseOptions(['--apply', '--dry-run']));
});

test('transaction rolls back an apply failure', async () => {
  const statements = [];
  const client = { query: async (sql) => { statements.push(sql); return { rows: [] }; } };
  await assert.rejects(() => run(client, { apply: true, confirmed: true }, async () => { throw new Error('stop'); }));
  assert.deepEqual(statements, [
    'BEGIN',
    "SELECT pg_advisory_xact_lock(hashtext('sts_vietnam_tour_crawler_v1'))",
    'ROLLBACK',
  ]);
});

test('import skips a tour protected by booking history', async () => {
  const statements = [];
  const client = {
    query: async (sql) => {
      statements.push(sql);
      if (sql.includes('FROM public.tours')) return { rows: [{
        id: 9, status: 'DRAFT', slug: 'crawl-test-pq', source_provider: 'TEST',
        source_tour_code: 'PQ-01', source_url: 'https://example.test/tour/pq-01',
      }] };
      if (sql.includes('SELECT EXISTS')) return { rows: [{ exists: true }] };
      return { rows: [] };
    },
  };
  const summary = await planAndImport(client, {
    tenant: { id: 3 }, destinations: [{ id: 4, slug: 'phu-quoc' }],
    categories: [{ id: 2, code: 'PACKAGE_TOUR' }], provenanceSchemaReady: true,
  }, [{
    validation: 'READY_DRAFT', categoryCode: 'PACKAGE_TOUR', destinationSlug: 'phu-quoc',
    sourceCode: 'TEST', sourceId: 'PQ-01', sourceUrl: 'https://example.test/tour/pq-01',
    slug: 'crawl-test-pq', title: 'Phú Quốc 3 ngày', description: 'Demo', durationDays: 3, travelStyle: 'BEACH',
  }], true);
  assert.equal(summary.SKIP.protectedTours, 1);
  assert.equal(statements.some((sql) => sql.includes('INSERT INTO public.tours')), false);
});

test('provenance identity is idempotent while internal NULL-source tours are protected', async () => {
  const item = {
    validation: 'READY_DRAFT', categoryCode: 'PACKAGE_TOUR', destinationSlug: 'phu-quoc',
    sourceCode: 'TEST', sourceId: 'PQ-01', sourceUrl: 'https://example.test/tour/pq-01?id=42',
    slug: 'crawl-test-pq', title: 'Phú Quốc 3 ngày', description: 'Demo', durationDays: 3, travelStyle: 'BEACH',
  };
  const current = {
    id: 10, status: 'DRAFT', slug: item.slug, destination_id: 4, category_id: 2,
    title: item.title, description: item.description, duration_days: 3, travel_style: 'BEACH',
    source_provider: 'TEST', source_tour_code: 'PQ-01', source_url: item.sourceUrl,
  };
  assert.equal(sameTour(current, item, 4, 2), true);

  const statements = [];
  const client = { query: async (sql) => {
    statements.push(sql);
    if (sql.includes('FROM public.tours')) return { rows: [current] };
    if (sql.includes('SELECT EXISTS')) return { rows: [{ exists: false }] };
    return { rows: [] };
  } };
  const context = {
    tenant: { id: 3 }, destinations: [{ id: 4, slug: 'phu-quoc' }],
    categories: [{ id: 2, code: 'PACKAGE_TOUR' }], provenanceSchemaReady: true,
  };
  const unchanged = await planAndImport(client, context, [item], false);
  assert.equal(unchanged.SKIP.unchangedTours, 1);
  assert.equal(unchanged.INSERT.tours, 0);
  assert.equal(unchanged.UPDATE.tours, 0);

  current.source_provider = null;
  current.source_tour_code = null;
  current.source_url = null;
  const internal = await planAndImport(client, context, [item], false);
  assert.equal(internal.SKIP.provenanceConflicts, 1);
  assert.equal(statements.some((sql) => sql.includes('INSERT INTO public.tours')), false);
});
