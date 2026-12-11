require('dotenv').config({ quiet: true });

const { Client } = require('pg');
const { crawlSources } = require('./vietnam-tour-sources');
const { normalizeAndDeduplicate } = require('./vietnam-tour-normalizer');
const { DESTINATIONS: PLANNED_DESTINATIONS } = require('../seeds/seed-vietnam-destinations');
const { requireActiveTravelStyle } = require('../scripts/validate-travel-style');

const EXPECTED_DATABASE = 'smart_travel_system_v2';
const APPLY_CONFIRMATION = 'APPLY_STS_CRAWLED_CATALOG';
const DEFAULT_COMPANY_SLUG = 'sts-demo-travel-horizon';

function parseOptions(args) {
  const apply = args.includes('--apply');
  if (apply && args.includes('--dry-run')) throw new Error('Choose either --dry-run or --apply.');
  const value = (name) => args.find((entry) => entry.startsWith(`${name}=`))?.slice(name.length + 1);
  const limit = Number(value('--limit') || 75);
  const source = value('--source')?.toUpperCase() || null;
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error('--limit must be an integer from 1 to 100.');
  if (source && !['VIETRAVEL','BESTPRICE','SAIGONTOURIST'].includes(source)) throw new Error('Unsupported --source value.');
  return {
    apply,
    confirmed: args.includes(`--confirm=${APPLY_CONFIRMATION}`),
    companySlug: value('--company-slug') || DEFAULT_COMPANY_SLUG,
    limit,
    source,
  };
}

function databaseConfig() {
  return {
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT || 5432),
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_TARGET_NAME,
  };
}

async function readContext(client, companySlug, apply) {
  const database = (await client.query('SELECT current_database() AS name')).rows[0]?.name;
  if (database !== EXPECTED_DATABASE || process.env.DB_TARGET_NAME !== EXPECTED_DATABASE) {
    throw new Error(`Safety stop: expected ${EXPECTED_DATABASE}, connected to ${database}.`);
  }
  const migrations = await client.query(
    `SELECT version FROM public.schema_migrations
     WHERE version=ANY($1::text[])`,
    [['001_identity_and_companies.sql', '002_travel_core.sql', '003_booking_review_core.sql', '009_tour_services.sql']],
  );
  if (migrations.rowCount !== 4) throw new Error('Required catalog migrations are not all applied.');

  const company = await client.query(
    `SELECT id,slug,name,status FROM public.companies
     WHERE slug=$1 ${apply ? 'FOR UPDATE' : ''}`,
    [companySlug],
  );
  let tenant = company.rows[0];
  if (!tenant && !apply && companySlug.startsWith('sts-demo-travel-')) {
    tenant = { id: null, slug: companySlug, name: 'STS Demo Travel (planned tenant)', status: 'MISSING', missing: true };
  }
  if (!tenant || (apply && tenant.status !== 'ACTIVE') || !tenant.name.startsWith('STS Demo Travel')) {
    throw new Error('Crawler imports require an existing ACTIVE STS Demo Travel tenant.');
  }
  const destinations = (await client.query("SELECT id,slug,name FROM public.destinations WHERE status='ACTIVE'")).rows;
  if (!apply) {
    const existingSlugs = new Set(destinations.map((destination) => destination.slug));
    for (const destination of PLANNED_DESTINATIONS) {
      if (!existingSlugs.has(destination.slug)) destinations.push({ id: null, slug: destination.slug, name: destination.name, planned: true });
    }
  }
  const categories = (await client.query('SELECT id,code FROM public.tour_categories WHERE is_active=TRUE')).rows;
  const provenanceColumns = await client.query(
    `SELECT column_name FROM information_schema.columns
     WHERE table_schema='public' AND table_name='tours'
       AND column_name=ANY($1::text[])`,
    [['source_provider','source_tour_code','source_url','source_collected_at']],
  );
  const provenanceSchemaReady = provenanceColumns.rowCount === 4;
  if (apply && !provenanceSchemaReady) throw new Error('Migration 012_tour_source_provenance.sql must be applied before crawler APPLY.');
  return { tenant, destinations, categories, provenanceSchemaReady };
}

async function lockAndInspectTour(client, companyId, item, apply, provenanceSchemaReady = true) {
  if (!provenanceSchemaReady) {
    const legacy = await client.query(
      'SELECT id,status FROM public.tours WHERE company_id=$1 AND slug=$2',
      [companyId, item.slug],
    );
    return legacy.rows[0] ? { ...legacy.rows[0], provenanceConflict: true, hasHistory: false } : null;
  }
  const tour = await client.query(
    `SELECT id,status,slug,destination_id,category_id,title,description,duration_days,travel_style,
            source_provider,source_tour_code,source_url
     FROM public.tours
     WHERE company_id=$1 AND (
       (source_provider=$2 AND source_tour_code=$3) OR
       (source_provider=$2 AND source_url=$4) OR slug=$5
     ) ${apply ? 'FOR UPDATE' : ''}`,
    [companyId, item.sourceCode, item.sourceId, item.sourceUrl, item.slug],
  );
  const ids = new Set(tour.rows.map((row) => row.id));
  if (ids.size > 1) throw new Error(`Source identity collision for ${item.sourceCode}/${item.sourceId || item.sourceUrl}.`);
  const current = tour.rows[0];
  if (!current) return null;
  const provenanceMatch = current.source_provider === item.sourceCode
    && ((item.sourceId && current.source_tour_code === item.sourceId) || current.source_url === item.sourceUrl);
  if (!provenanceMatch) return { ...current, provenanceConflict: true, hasHistory: false };
  if (apply) await client.query('SELECT id FROM public.tour_departures WHERE tour_id=$1 ORDER BY id FOR UPDATE', [current.id]);
  const history = await client.query(
    `SELECT EXISTS(
       SELECT 1 FROM public.tour_departures td
       INNER JOIN public.bookings b ON b.tour_departure_id=td.id
       WHERE td.tour_id=$1
     ) AS exists`,
    [current.id],
  );
  return { ...current, provenanceConflict: false, hasHistory: history.rows[0]?.exists === true };
}

function sameTour(current, item, destinationId, categoryId) {
  return current.destination_id === destinationId
    && current.category_id === categoryId
    && current.title === item.title
    && current.slug === item.slug
    && current.description === item.description
    && current.duration_days === item.durationDays
    && current.travel_style === item.travelStyle
    && current.status === 'DRAFT'
    && current.source_provider === item.sourceCode
    && current.source_tour_code === item.sourceId
    && current.source_url === item.sourceUrl;
}

async function planAndImport(client, context, items, apply) {
  const summary = {
    mode: apply ? 'APPLY' : 'DRY_RUN',
    INSERT: { tours: 0, images: 0, itineraryDays: 0, services: 0, departures: 0 },
    UPDATE: { tours: 0, images: 0, itineraryDays: 0, services: 0, departures: 0 },
    SKIP: { tours: 0, protectedTours: 0, invalidTours: 0, provenanceConflicts: 0, unchangedTours: 0 },
  };
  const categoryByCode = new Map(context.categories.map((row) => [row.code, row.id]));
  const destinationBySlug = new Map(context.destinations.map((row) => [row.slug, row]));

  for (const item of items) {
    const destination = destinationBySlug.get(item.destinationSlug);
    if (item.validation !== 'READY_DRAFT' || !categoryByCode.has(item.categoryCode) || !destination || destination.id === null) {
      summary.SKIP.tours += 1;
      summary.SKIP.invalidTours += 1;
      continue;
    }
    const existing = await lockAndInspectTour(client, context.tenant.id, item, apply, context.provenanceSchemaReady);
    if (existing?.provenanceConflict) {
      summary.SKIP.tours += 1;
      summary.SKIP.provenanceConflicts += 1;
      continue;
    }
    if (existing?.hasHistory) {
      summary.SKIP.tours += 1;
      summary.SKIP.protectedTours += 1;
      continue;
    }
    const destinationId = destination.id;
    const categoryId = categoryByCode.get(item.categoryCode);
    if (existing && sameTour(existing, item, destinationId, categoryId)) {
      summary.SKIP.tours += 1;
      summary.SKIP.unchangedTours += 1;
      continue;
    }
    if (!existing || existing.travel_style !== item.travelStyle) {
      await requireActiveTravelStyle(client, item.travelStyle, apply);
    }
    summary[existing ? 'UPDATE' : 'INSERT'].tours += 1;
    if (!apply) continue;

    const result = existing ? await client.query(
      `UPDATE public.tours SET
         destination_id=$1,category_id=$2,title=$3,slug=$4,description=$5,duration_days=$6,
         travel_style=$7,source_tour_code=$8,source_url=$9,source_collected_at=NOW()
       WHERE id=$10 AND company_id=$11 AND status='DRAFT' AND source_provider=$12
         AND (source_tour_code=$8 OR source_url=$9)
         AND NOT EXISTS (
           SELECT 1 FROM public.tour_departures td
           INNER JOIN public.bookings b ON b.tour_departure_id=td.id
           WHERE td.tour_id=tours.id
         ) RETURNING id`,
      [destinationId,categoryId,item.title,item.slug,item.description,item.durationDays,item.travelStyle,item.sourceId,item.sourceUrl,existing.id,context.tenant.id,item.sourceCode],
    ) : await client.query(
      `INSERT INTO public.tours(
         company_id,destination_id,category_id,title,slug,description,duration_days,
         travel_style,cancellation_policy,status,published_at,
         source_provider,source_tour_code,source_url,source_collected_at
       ) VALUES($1,$2,$3,$4,$5,$6,$7,$8,NULL,'DRAFT',NULL,$9,$10,$11,NOW())
       RETURNING id`,
      [context.tenant.id,destinationId,categoryId,item.title,item.slug,item.description,item.durationDays,item.travelStyle,item.sourceCode,item.sourceId,item.sourceUrl],
    );
    if (!result.rows[0]) throw new Error(`Concurrent protection blocked ${item.slug}.`);
  }
  return summary;
}

async function execute(client, options, crawler = crawlSources) {
  const context = await readContext(client, options.companySlug, options.apply);
  const crawled = await crawler({ limit: options.limit, sourceCodes: options.source ? [options.source] : undefined });
  const items = normalizeAndDeduplicate(crawled.items, context);
  const summary = await planAndImport(client, context, items, options.apply);
  const reasonCounts = items.flatMap((item) => item.reasons).reduce((counts, reason) => {
    counts[reason] = (counts[reason] || 0) + 1;
    return counts;
  }, {});
  return {
    prerequisites: {
      targetDatabase: EXPECTED_DATABASE,
      tenantSlug: context.tenant.slug,
      tenantReady: context.tenant.status === 'ACTIVE' && !context.tenant.missing,
      provenanceSchemaReady: context.provenanceSchemaReady,
      sourceFilter: options.source,
    },
    sources: crawled.report,
    extracted: crawled.items.length,
    normalized: items.length,
    publishable: 0,
    draftReady: items.filter((item) => item.validation === 'READY_DRAFT').length,
    directDraftReady: items.filter((item) => item.validation === 'READY_DRAFT'
      && context.destinations.some((destination) => destination.slug === item.destinationSlug && destination.id !== null)).length,
    destinationSeedRequired: items.filter((item) => item.validation === 'READY_DRAFT'
      && context.destinations.some((destination) => destination.slug === item.destinationSlug && destination.id === null)).length,
    reasonCounts,
    incompatible: items.filter((item) => item.validation !== 'READY_DRAFT').map((item) => ({ source: item.sourceCode, sourceId: item.sourceId, reasons: item.reasons })),
    summary,
    manifest: items.map((item) => ({ source: item.sourceCode, sourceId: item.sourceId, sourceUrl: item.sourceUrl, slug: item.slug, status: item.status, durationDays: item.durationDays, priceReference: item.price, destinationSlug: item.destinationSlug, categoryCode: item.categoryCode, reasons: item.reasons })),
  };
}

async function run(client, options, operation = execute) {
  await client.query(options.apply ? 'BEGIN' : 'BEGIN TRANSACTION READ ONLY');
  try {
    if (options.apply) {
      if (!options.confirmed) throw new Error(`APPLY requires --confirm=${APPLY_CONFIRMATION}.`);
      await client.query("SELECT pg_advisory_xact_lock(hashtext('sts_vietnam_tour_crawler_v1'))");
    }
    const result = await operation(client, options);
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
    const report = await run(client, options);
    console.log(JSON.stringify(report, null, 2));
    if (!options.apply) console.log(`Dry-run only. Proposed command after approval: node database/crawlers/crawl-vietnam-tours.js --apply --confirm=${APPLY_CONFIRMATION}`);
    return report;
  } finally {
    await client.end();
  }
}

if (require.main === module) main().catch((error) => { console.error(`STS crawler failed: ${error.message}`); process.exitCode = 1; });

module.exports = { APPLY_CONFIRMATION, parseOptions, readContext, lockAndInspectTour, sameTour, planAndImport, execute, run, main };
