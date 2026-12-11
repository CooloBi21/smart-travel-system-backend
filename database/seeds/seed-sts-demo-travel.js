require('dotenv').config({ quiet: true });

const bcrypt = require('bcryptjs');
const { Client } = require('pg');
const { COMPANIES, TOURS } = require('./sts-demo-catalog');
const { requireActiveTravelStyle } = require('../scripts/validate-travel-style');

const EXPECTED_DATABASE = 'smart_travel_system_v2';
const APPLY_CONFIRMATION = 'APPLY_STS_DEMO_DATA';
const REQUIRED_MIGRATIONS = [
  '001_identity_and_companies.sql',
  '002_travel_core.sql',
  '003_booking_review_core.sql',
  '009_tour_services.sql',
];

function parseMode(args) {
  const apply = args.includes('--apply');
  const dryRun = args.includes('--dry-run') || !apply;
  if (apply && args.includes('--dry-run')) {
    throw new Error('Choose either --dry-run or --apply, not both.');
  }
  return {
    apply,
    dryRun,
    confirmed: args.includes(`--confirm=${APPLY_CONFIRMATION}`),
  };
}

function validateCatalog(now = new Date()) {
  const errors = [];
  const companySlugs = new Set();
  const tourKeys = new Set();

  for (const company of COMPANIES) {
    if (!company.name.startsWith('STS Demo Travel')) errors.push(`Invalid demo company name: ${company.name}`);
    if (companySlugs.has(company.slug)) errors.push(`Duplicate company slug: ${company.slug}`);
    companySlugs.add(company.slug);
  }

  for (const tour of TOURS) {
    const key = `${tour.companySlug}/${tour.slug}`;
    if (tourKeys.has(key)) errors.push(`Duplicate tour key: ${key}`);
    tourKeys.add(key);
    if (!companySlugs.has(tour.companySlug)) errors.push(`Unknown company for tour: ${key}`);
    if (tour.durationDays < 1 || tour.durationDays > 7) errors.push(`Invalid duration: ${key}`);
    if (tour.categoryCode === 'DAY_TOUR' && tour.durationDays !== 1) errors.push(`DAY_TOUR must last one day: ${key}`);
    if (tour.itinerary.length !== tour.durationDays) errors.push(`Itinerary length mismatch: ${key}`);
    if (tour.itinerary.some((day, index) => day.dayNumber !== index + 1)) errors.push(`Itinerary day mismatch: ${key}`);
    if (tour.images.length < 3 || tour.images.filter((image) => image.isPrimary).length !== 1) errors.push(`Invalid gallery: ${key}`);
    if (tour.images.some((image) => !image.url.startsWith('https://images.unsplash.com/') || !image.altText.trim())) errors.push(`Unapproved or incomplete image: ${key}`);
    if (tour.services.length === 0 || !tour.services.some((service) => service.included) || !tour.services.some((service) => !service.included)) errors.push(`Invalid services: ${key}`);
    if (tour.departures.length < 2 || tour.departures.length > 3) errors.push(`Invalid departure count: ${key}`);
    for (const departure of tour.departures) {
      if (new Date(`${departure.date}T00:00:00+07:00`) <= now) errors.push(`Departure is not in the future: ${key}/${departure.date}`);
      if (departure.price < 0 || !Number.isInteger(departure.capacity) || departure.capacity <= 0) errors.push(`Invalid departure values: ${key}/${departure.date}`);
    }
  }
  if (COMPANIES.length !== 3) errors.push('Catalog must contain exactly 3 demo companies.');
  if (TOURS.length !== 15) errors.push('Catalog must contain exactly 15 demo tours.');
  if (errors.length) throw new Error(`Demo catalog validation failed:\n- ${errors.join('\n- ')}`);
}

function createSummary() {
  return {
    mode: 'DRY_RUN',
    INSERT: { users: 0, companies: 0, tours: 0, images: 0, itineraryDays: 0, services: 0, departures: 0 },
    UPDATE: { users: 0, companies: 0, tours: 0, images: 0, itineraryDays: 0, services: 0, departures: 0 },
    SKIP: { users: 0, companies: 0, tours: 0, protectedTours: 0, images: 0, itineraryDays: 0, services: 0, departures: 0 },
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

async function verifyDatabase(client) {
  const database = (await client.query('SELECT current_database() AS name')).rows[0]?.name;
  if (database !== EXPECTED_DATABASE || process.env.DB_TARGET_NAME !== EXPECTED_DATABASE) {
    throw new Error(`Safety stop: expected database ${EXPECTED_DATABASE}, connected to ${database}.`);
  }
  const migrations = await client.query(
    'SELECT version FROM public.schema_migrations WHERE version = ANY($1::text[])',
    [REQUIRED_MIGRATIONS],
  );
  const applied = new Set(migrations.rows.map((row) => row.version));
  const missing = REQUIRED_MIGRATIONS.filter((migration) => !applied.has(migration));
  if (missing.length) throw new Error(`Missing required migrations: ${missing.join(', ')}`);
  const role = await client.query("SELECT id FROM public.roles WHERE code='COMPANY_ADMIN' LIMIT 1");
  if (!role.rows[0]) throw new Error('COMPANY_ADMIN role is missing.');
  return role.rows[0].id;
}

async function inspectCompany(client, company) {
  const companyResult = await client.query(
    `SELECT c.id,c.name,c.slug,u.id AS user_id,u.email,r.code AS role_code
     FROM public.companies c
     JOIN public.users u ON u.id=c.account_user_id
     JOIN public.roles r ON r.id=u.role_id
     WHERE c.slug=$1`,
    [company.slug],
  );
  const userResult = await client.query(
    `SELECT u.id,u.email,r.code AS role_code,c.slug AS company_slug
     FROM public.users u
     JOIN public.roles r ON r.id=u.role_id
     LEFT JOIN public.companies c ON c.account_user_id=u.id
     WHERE LOWER(u.email)=LOWER($1) LIMIT 1`,
    [company.email],
  );
  const row = companyResult.rows[0] ?? null;
  const user = userResult.rows[0] ?? null;
  if ((row && !user) || (!row && user) || (row && user && row.user_id !== user.id)) {
    throw new Error(`Company/email collision for ${company.slug}.`);
  }
  if (row && (row.slug !== company.slug || row.email.toLowerCase() !== company.email || row.role_code !== 'COMPANY_ADMIN' || !row.name.startsWith('STS Demo Travel'))) {
    throw new Error(`Natural key collision with non-seed data: ${company.slug}.`);
  }
  return row;
}

async function ensureCompany(client, company, roleId, passwordHash, summary, apply) {
  const existing = await inspectCompany(client, company);
  if (existing) {
    summary.SKIP.users += 1;
    summary.SKIP.companies += 1;
    return existing.id;
  }
  summary.INSERT.users += 1;
  summary.INSERT.companies += 1;
  if (!apply) return null;
  const user = await client.query(
    `INSERT INTO public.users(role_id,email,password_hash,full_name,is_active)
     VALUES($1,$2,$3,$4,TRUE) RETURNING id`,
    [roleId, company.email, passwordHash, company.fullName],
  );
  const result = await client.query(
    `INSERT INTO public.companies(account_user_id,name,slug,description,contact_email,status)
     VALUES($1,$2,$3,$4,$5,'ACTIVE') RETURNING id`,
    [user.rows[0].id, company.name, company.slug, company.description, company.email],
  );
  return result.rows[0].id;
}

async function inspectTour(client, companyId, tour) {
  if (companyId === null) return null;
  const lockClause = tour.lockForUpdate ? 'FOR UPDATE OF t' : '';
  const result = await client.query(
    `SELECT t.id,t.destination_id,t.category_id,t.title,t.description,t.duration_days,
            t.travel_style,t.cancellation_policy,t.status,EXISTS(
       SELECT 1 FROM public.tour_departures td JOIN public.bookings b ON b.tour_departure_id=td.id
       WHERE td.tour_id=t.id
     ) AS has_history
     FROM public.tours t WHERE t.company_id=$1 AND t.slug=$2 LIMIT 1 ${lockClause}`,
    [companyId, tour.slug],
  );
  const existing = result.rows[0] ?? null;
  if (existing && tour.lockForUpdate) {
    await client.query(
      `SELECT id FROM public.tour_departures
       WHERE tour_id=$1 ORDER BY id FOR UPDATE`,
      [existing.id],
    );
    const history = await client.query(
      `SELECT EXISTS(
         SELECT 1 FROM public.tour_departures td
         INNER JOIN public.bookings b ON b.tour_departure_id=td.id
         WHERE td.tour_id=$1
       ) AS has_history`,
      [existing.id],
    );
    existing.has_history = history.rows[0]?.has_history === true;
  }
  return existing;
}

function normalizeText(value) {
  return value === null || value === undefined ? null : String(value);
}

function normalizeNumber(value) {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  if (!Number.isFinite(number)) throw new Error(`Invalid numeric value: ${value}`);
  return number;
}

function normalizeDate(value) {
  if (typeof value === 'string') {
    const match = value.match(/^(\d{4}-\d{2}-\d{2})/);
    if (match) return match[1];
  }
  if (value instanceof Date && Number.isFinite(value.getTime())) {
    return [value.getFullYear(), String(value.getMonth() + 1).padStart(2, '0'), String(value.getDate()).padStart(2, '0')].join('-');
  }
  throw new Error(`Invalid calendar date: ${value}`);
}

function sameValues(current, desired, fields) {
  return fields.every(([currentKey, desiredKey, normalize = normalizeText]) =>
    normalize(current[currentKey]) === normalize(desired[desiredKey]));
}

function classify(summary, key, current, desired, fields) {
  if (!current) {
    summary.INSERT[key] += 1;
    return 'INSERT';
  }
  if (sameValues(current, desired, fields)) {
    summary.SKIP[key] += 1;
    return 'SKIP';
  }
  summary.UPDATE[key] += 1;
  return 'UPDATE';
}

async function resolveReference(client, table, keyColumn, value, activePredicate) {
  const allowed = { destinations: 'slug', tour_categories: 'code' };
  if (allowed[table] !== keyColumn) throw new Error('Unsafe reference lookup.');
  const result = await client.query(
    `SELECT id FROM public.${table} WHERE ${keyColumn}=$1 AND ${activePredicate} LIMIT 1`,
    [value],
  );
  if (!result.rows[0]) throw new Error(`Missing active reference ${table}.${value}.`);
  return result.rows[0].id;
}

async function planChildren(client, tourId, tour, summary, apply) {
  const entities = [
    ['images', 'tour_images', 'sort_order', tour.images, 'sortOrder',
      'id,sort_order,image_url,alt_text,is_primary',
      [['image_url','url'],['alt_text','altText'],['is_primary','isPrimary',Boolean]]],
    ['itineraryDays', 'tour_itineraries', 'day_number', tour.itinerary, 'dayNumber',
      'id,day_number,title,description',
      [['title','title'],['description','description']]],
    ['services', 'tour_services', 'display_order', tour.services, 'displayOrder',
      'id,display_order,name,description,category,is_included',
      [['name','name'],['description','description'],['category','category'],['is_included','included',Boolean]]],
    ['departures', 'tour_departures', 'departure_date', tour.departures, 'date',
      'id,departure_date::text AS departure_date,price_per_person,capacity,status',
      [['price_per_person','price',normalizeNumber],['capacity','capacity',normalizeNumber],['status','status']]],
  ];
  const plans = new Map();
  for (const [summaryKey, table, column, items, itemKey, selectColumns, fields] of entities) {
    const rows = tourId === null ? [] : (await client.query(
      `SELECT ${selectColumns} FROM public.${table} WHERE tour_id=$1 ORDER BY ${column}`,
      [tourId],
    )).rows;
    const byKey = new Map();
    for (const row of rows) {
      const key = summaryKey === 'departures' ? normalizeDate(row[column]) : String(row[column]);
      if (byKey.has(key)) throw new Error(`Duplicate ${table} natural key for ${tour.slug}.`);
      byKey.set(key, row);
    }
    const entityPlan = [];
    for (const item of items) {
      const key = summaryKey === 'departures' ? normalizeDate(item[itemKey]) : String(item[itemKey]);
      const desired = summaryKey === 'departures' ? { ...item, status: 'SCHEDULED' } : item;
      entityPlan.push({ item, current: byKey.get(key), action: classify(summary, summaryKey, byKey.get(key), desired, fields) });
    }
    plans.set(summaryKey, entityPlan);
  }
  if (!apply) return;

  for (const { item: image, current, action } of plans.get('images')) {
    if (action === 'SKIP') continue;
    if (action === 'UPDATE') await client.query('UPDATE public.tour_images SET image_url=$1,alt_text=$2,is_primary=$3 WHERE id=$4', [image.url,image.altText,image.isPrimary,current.id]);
    else await client.query('INSERT INTO public.tour_images(tour_id,image_url,alt_text,is_primary,sort_order) VALUES($1,$2,$3,$4,$5)', [tourId,image.url,image.altText,image.isPrimary,image.sortOrder]);
  }
  for (const { item: day, current, action } of plans.get('itineraryDays')) {
    if (action === 'UPDATE') await client.query('UPDATE public.tour_itineraries SET title=$1,description=$2 WHERE id=$3', [day.title,day.description,current.id]);
    else if (action === 'INSERT') await client.query('INSERT INTO public.tour_itineraries(tour_id,day_number,title,description) VALUES($1,$2,$3,$4)', [tourId,day.dayNumber,day.title,day.description]);
  }
  for (const { item: service, current, action } of plans.get('services')) {
    if (action === 'UPDATE') await client.query('UPDATE public.tour_services SET name=$1,description=$2,category=$3,is_included=$4 WHERE id=$5', [service.name,service.description,service.category,service.included,current.id]);
    else if (action === 'INSERT') await client.query('INSERT INTO public.tour_services(tour_id,name,description,category,is_included,display_order) VALUES($1,$2,$3,$4,$5,$6)', [tourId,service.name,service.description,service.category,service.included,service.displayOrder]);
  }
  for (const { item: departure, current, action } of plans.get('departures')) {
    if (action === 'SKIP') continue;
    const result = action === 'INSERT' ? await client.query(
      `INSERT INTO public.tour_departures(tour_id,departure_date,price_per_person,capacity,status)
       VALUES($1,$2,$3,$4,'SCHEDULED') RETURNING id`,
      [tourId,departure.date,departure.price,departure.capacity],
    ) : await client.query(
      `UPDATE public.tour_departures
       SET price_per_person=$1,capacity=$2,status='SCHEDULED'
       WHERE id=$3 AND tour_id=$4 AND status='SCHEDULED'
         AND NOT EXISTS (SELECT 1 FROM public.bookings b WHERE b.tour_departure_id=tour_departures.id)
       RETURNING id`,
      [departure.price,departure.capacity,current.id,tourId],
    );
    if (!result.rows[0]) throw new Error(`Protected departure changed during seed: ${tour.slug}/${departure.date}.`);
  }
}

async function processTour(client, companyId, tour, summary, apply) {
  const existing = await inspectTour(client, companyId, { ...tour, lockForUpdate: apply });
  if (existing?.has_history) {
    summary.SKIP.tours += 1;
    summary.SKIP.protectedTours += 1;
    summary.SKIP.images += tour.images.length;
    summary.SKIP.itineraryDays += tour.itinerary.length;
    summary.SKIP.services += tour.services.length;
    summary.SKIP.departures += tour.departures.length;
    return;
  }
  let tourId = existing?.id ?? null;
  const destinationId = await resolveReference(client,'destinations','slug',tour.destinationSlug,"status='ACTIVE'");
  const categoryId = await resolveReference(client,'tour_categories','code',tour.categoryCode,'is_active=TRUE');
  const desiredTour = { ...tour, destinationId, categoryId, status: 'PUBLISHED' };
  if (!existing || existing.travel_style !== tour.travelStyle) {
    await requireActiveTravelStyle(client, tour.travelStyle, apply);
  }
  const tourAction = classify(summary, 'tours', existing, desiredTour, [
    ['destination_id','destinationId',normalizeNumber],['category_id','categoryId',normalizeNumber],
    ['title','title'],['description','description'],['duration_days','durationDays',normalizeNumber],
    ['travel_style','travelStyle'],['cancellation_policy','cancellationPolicy'],['status','status'],
  ]);
  if (apply && tourAction !== 'SKIP') {
    const result = tourAction === 'INSERT' ? await client.query(
      `INSERT INTO public.tours(company_id,destination_id,category_id,title,slug,description,duration_days,travel_style,cancellation_policy,status,published_at)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,'PUBLISHED',NOW()) RETURNING id`,
      [companyId,destinationId,categoryId,tour.title,tour.slug,tour.description,tour.durationDays,tour.travelStyle,tour.cancellationPolicy],
    ) : await client.query(
      `UPDATE public.tours SET destination_id=$1,category_id=$2,title=$3,description=$4,duration_days=$5,
         travel_style=$6,cancellation_policy=$7,status='PUBLISHED',published_at=COALESCE(published_at,NOW())
       WHERE id=$8 AND company_id=$9
         AND NOT EXISTS (
           SELECT 1 FROM public.tour_departures td
           INNER JOIN public.bookings b ON b.tour_departure_id=td.id
           WHERE td.tour_id=tours.id
         ) RETURNING id`,
      [destinationId,categoryId,tour.title,tour.description,tour.durationDays,tour.travelStyle,tour.cancellationPolicy,existing.id,companyId],
    );
    if (!result.rows[0]) throw new Error(`Protected tour changed during seed: ${tour.companySlug}/${tour.slug}.`);
    tourId = result.rows[0].id;
  }
  await planChildren(client,tourId,tour,summary,apply);
}

async function executeSeed(client, mode) {
  validateCatalog();
  const summary = createSummary();
  summary.mode = mode.apply ? 'APPLY' : 'DRY_RUN';
  const roleId = await verifyDatabase(client);
  let passwordHash = null;
  if (mode.apply) {
    if (!mode.confirmed) throw new Error(`APPLY requires --confirm=${APPLY_CONFIRMATION}.`);
    const password = process.env.STS_DEMO_COMPANY_PASSWORD;
    if (!password || password.length < 10) throw new Error('STS_DEMO_COMPANY_PASSWORD must contain at least 10 characters for APPLY.');
    passwordHash = await bcrypt.hash(password, 12);
    await client.query("SELECT pg_advisory_xact_lock(hashtext('sts_demo_travel_seed_v1'))");
  }
  const companyIds = new Map();
  for (const company of COMPANIES) companyIds.set(company.slug, await ensureCompany(client,company,roleId,passwordHash,summary,mode.apply));
  if (mode.apply) {
    const ids = [...companyIds.values()].sort((left, right) => left - right);
    for (const companyId of ids) {
      await client.query('SELECT id FROM public.companies WHERE id=$1 FOR UPDATE', [companyId]);
    }
  }
  for (const tour of TOURS) await processTour(client,companyIds.get(tour.companySlug),tour,summary,mode.apply);
  return summary;
}

async function runTransaction(client, mode, operation = executeSeed) {
  await client.query(mode.apply ? 'BEGIN' : 'BEGIN TRANSACTION READ ONLY');
  try {
    const result = await operation(client, mode);
    await client.query(mode.apply ? 'COMMIT' : 'ROLLBACK');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }
}

async function main(args = process.argv.slice(2)) {
  const mode = parseMode(args);
  const client = new Client(databaseConfig());
  try {
    await client.connect();
    const summary = await runTransaction(client, mode);
    console.log(JSON.stringify(summary, null, 2));
    if (!mode.apply) console.log(`Dry-run only. To apply after approval: node database/seeds/seed-sts-demo-travel.js --apply --confirm=${APPLY_CONFIRMATION}`);
    return summary;
  } finally {
    await client.end();
  }
}

if (require.main === module) main().catch((error) => { console.error(`STS demo seed failed: ${error.message}`); process.exitCode = 1; });

module.exports = {
  APPLY_CONFIRMATION,
  parseMode,
  validateCatalog,
  createSummary,
  runTransaction,
  executeSeed,
  processTour,
  main,
};
