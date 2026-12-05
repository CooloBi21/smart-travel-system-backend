const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Client } = require('pg');
const { randomUUID } = require('node:crypto');
const { assertSafeTestDatabaseUrl, assertConnectedTestDatabase } = require('./helpers/postgres-test-safety.cjs');
const { FavoritesRepository } = require('../dist/favorites/favorites.repository');

test('favorites PostgreSQL ownership, idempotency and rollback', { skip: process.env.STS_RUN_PG_INTEGRATION !== 'YES' }, async () => {
  const url = process.env.STS_TEST_DATABASE_URL;
  assertSafeTestDatabaseUrl(url);
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    assertConnectedTestDatabase((await client.query('SELECT current_database() name')).rows[0].name);
    await client.query('BEGIN');
    const email = `favorites-${randomUUID()}@example.invalid`;
    const createUser = async (address) => (await client.query(`INSERT INTO users(role_id,email,password_hash,full_name,is_active)
      SELECT id,$1,'fixture','fixture',true FROM roles WHERE code='CUSTOMER' RETURNING id`, [address])).rows[0].id;
    const first = await createUser(email), second = await createUser(`second-${email}`);
    const ref = (await client.query("SELECT (SELECT id FROM destinations WHERE status='ACTIVE' LIMIT 1) destination, (SELECT id FROM tour_categories WHERE is_active LIMIT 1) category")).rows[0];
    assert.ok(ref.destination && ref.category, 'Test database requires reference data');
    const admin = (await client.query("INSERT INTO users(role_id,email,password_hash,full_name,is_active) SELECT id,$1,'fixture','fixture',true FROM roles WHERE code='COMPANY_ADMIN' RETURNING id", [`admin-${email}`])).rows[0].id;
    const slug = `favorites-${randomUUID()}`;
    const company = (await client.query("INSERT INTO companies(account_user_id,name,slug,contact_email,status) VALUES($1,'fixture',$2,$3,'ACTIVE') RETURNING id", [admin,slug,`admin-${email}`])).rows[0].id;
    const tour = (await client.query("INSERT INTO tours(company_id,destination_id,category_id,title,slug,description,duration_days,travel_style,status,published_at) VALUES($1,$2,$3,'fixture',$4,'fixture',2,'RELAX','PUBLISHED',NOW()) RETURNING id", [company,ref.destination,ref.category,slug])).rows[0];
    const repo = new FavoritesRepository({ query: (sql, args) => client.query(sql, args) });
    assert.equal(await repo.status(first, tour.id), false);
    assert.equal(await repo.add(first, tour.id), true);
    assert.equal(await repo.add(first, tour.id), true);
    assert.equal((await repo.list(first)).filter((x) => x.id === tour.id).length, 1);
    assert.equal(await repo.status(second, tour.id), false);
    await repo.remove(second, tour.id);
    assert.equal(await repo.status(first, tour.id), true);
    await repo.remove(first, tour.id);
    assert.equal(await repo.status(first, tour.id), false);
    await client.query('ROLLBACK');
    assert.equal(Number((await client.query('SELECT count(*) n FROM users WHERE email=$1', [email])).rows[0].n), 0);
  } finally { await client.query('ROLLBACK').catch(() => {}); await client.end(); }
});
