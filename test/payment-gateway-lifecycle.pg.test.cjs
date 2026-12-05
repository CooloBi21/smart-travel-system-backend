const assert = require('node:assert/strict');
const { test } = require('node:test');
const { Client } = require('pg');
const { randomUUID } = require('node:crypto');
const { assertSafeTestDatabaseUrl, assertConnectedTestDatabase } = require('./helpers/postgres-test-safety.cjs');

const enabled = process.env.STS_RUN_PG_INTEGRATION === 'YES';

test('payment gateway lifecycle schema on isolated PostgreSQL', { skip: !enabled }, async (t) => {
  const url = process.env.STS_TEST_DATABASE_URL;
  assertSafeTestDatabaseUrl(url);
  const client = new Client({ connectionString: url });
  await client.connect();
  const tag = `pay07a-${randomUUID()}`;
  let transaction = false;
  try {
    assertConnectedTestDatabase((await client.query('SELECT current_database() AS name')).rows[0].name);
    await t.test('migration 014 is registered', async () => {
      assert.equal((await client.query("SELECT count(*)::int AS n FROM schema_migrations WHERE version='014_payment_gateway_lifecycle.sql'")).rows[0].n, 1);
    });
    await client.query('BEGIN');
    transaction = true;
    const refs = (await client.query("SELECT (SELECT id FROM destinations WHERE status='ACTIVE' LIMIT 1) destination, (SELECT id FROM tour_categories WHERE is_active LIMIT 1) category")).rows[0];
    assert.ok(refs.destination && refs.category, 'Test reference data required');
    const user = (await client.query("INSERT INTO users(role_id,email,password_hash,full_name,is_active) SELECT id,$1,'fixture','fixture',true FROM roles WHERE code='CUSTOMER' RETURNING id", [`${tag}@example.invalid`])).rows[0].id;
    const admin = (await client.query("INSERT INTO users(role_id,email,password_hash,full_name,is_active) SELECT id,$1,'fixture','fixture',true FROM roles WHERE code='COMPANY_ADMIN' RETURNING id", [`${tag}-admin@example.invalid`])).rows[0].id;
    const company = (await client.query("INSERT INTO companies(account_user_id,name,slug,contact_email,status) VALUES($1,'fixture',$2,$3,'ACTIVE') RETURNING id", [admin,tag,`${tag}-admin@example.invalid`])).rows[0].id;
    const tour = (await client.query("INSERT INTO tours(company_id,destination_id,category_id,title,slug,description,duration_days,travel_style,status,published_at) VALUES($1,$2,$3,'fixture',$4,'fixture',2,'RELAX','PUBLISHED',NOW()) RETURNING id", [company,refs.destination,refs.category,tag])).rows[0].id;
    const departure = (await client.query("INSERT INTO tour_departures(tour_id,departure_date,price_per_person,capacity,status) VALUES($1,CURRENT_DATE+90,100000,100,'SCHEDULED') RETURNING id", [tour])).rows[0].id;
    const booking = (await client.query("INSERT INTO bookings(user_id,tour_departure_id,guest_count,unit_price,contact_name,contact_email,status) VALUES($1,$2,1,100000,'fixture','fixture@example.invalid','PENDING') RETURNING id", [user,departure])).rows[0].id;
    const payment = (await client.query("INSERT INTO payments(booking_id,amount,currency,payment_method,status,transaction_reference) VALUES($1,100000,'VND','VNPAY','PENDING',$2) RETURNING *", [booking,tag])).rows[0];
    const other = (await client.query("INSERT INTO payments(booking_id,amount,currency,payment_method,status,transaction_reference) VALUES($1,100000,'VND','VNPAY','PENDING',$2) RETURNING id", [booking,`${tag}-other`])).rows[0].id;
    const expectViolation = async (sql, params, code) => {
      await client.query('SAVEPOINT expected_failure');
      try { await assert.rejects(client.query(sql, params), (e) => e.code === code); }
      finally { await client.query('ROLLBACK TO SAVEPOINT expected_failure'); await client.query('RELEASE SAVEPOINT expected_failure'); }
    };
    const insertEvent = (source, status, txn = '123', reference = tag, paymentId = payment.id, amount = 100000) => client.query(`INSERT INTO payment_gateway_events
      (payment_id,provider,environment,merchant_id,event_source,merchant_transaction_reference,gateway_transaction_number,response_code,transaction_status,amount,currency,received_at,verified_at,processing_outcome)
      VALUES($1,'VNPAY','SANDBOX','merchant',$2,$3,$4,'00',$5,$6,'VND',NOW(),NOW(),'EXCEPTION') RETURNING id`, [paymentId,source,reference,txn,status,amount]);
    let event;
    await t.test('legacy payment and nullable metadata are valid', async () => {
      assert.equal(payment.gateway_request_created_at, null);
      assert.equal(payment.reconciliation_claim_token, null);
      assert.equal(payment.reconciliation_last_attempt_at, null);
    });
    await t.test('valid request metadata and reconciliation lease can be stored', async () => {
      const row = (await client.query(`UPDATE payments SET gateway_request_created_at=NOW(),
        gateway_request_expires_at=NOW()+INTERVAL '15 minutes', gateway_merchant_id='merchant',
        reconciliation_last_attempt_at=NOW(), reconciliation_claim_token=$2,
        reconciliation_claim_expires_at=NOW()+INTERVAL '1 minute' WHERE id=$1
        RETURNING reconciliation_claim_token`, [payment.id,randomUUID()])).rows[0];
      assert.ok(row.reconciliation_claim_token);
    });
    await t.test('valid gateway event persists', async () => { event = (await insertEvent('IPN','00')).rows[0].id; });
    await t.test('IPN and QueryDR duplicate state is rejected', async () => {
      await client.query('SAVEPOINT duplicate_event');
      try { await assert.rejects(insertEvent('QUERYDR','00'), (e) => e.code === '23505'); }
      finally { await client.query('ROLLBACK TO SAVEPOINT duplicate_event'); await client.query('RELEASE SAVEPOINT duplicate_event'); }
    });
    await t.test('new state and different gateway transaction remain distinct', async () => {
      await insertEvent('QUERYDR','04');
      await insertEvent('IPN','00','124');
      assert.equal((await client.query('SELECT count(*)::int n FROM payment_gateway_events WHERE payment_id=$1',[payment.id])).rows[0].n,3);
    });
    await t.test('late success and duplicate external success exceptions', async () => {
      for (const type of ['LATE_SUCCESS','DUPLICATE_EXTERNAL_SUCCESS','VERIFIED_SUCCESS_BOOKING_INELIGIBLE']) {
        const x = await client.query('INSERT INTO payment_exceptions(payment_id,gateway_event_id,gateway_transaction_number,exception_type) VALUES($1,$2,$3,$4) RETURNING resolution_status', [payment.id,event,'123',type]);
        assert.equal(x.rows[0].resolution_status,'OPEN');
      }
      await expectViolation('INSERT INTO payment_exceptions(payment_id,gateway_event_id,gateway_transaction_number,exception_type) VALUES($1,$2,$3,$4)', [payment.id,event,'123','LATE_SUCCESS'], '23505');
    });
    await t.test('exception cannot reference another payment or transaction', async () => {
      await expectViolation('INSERT INTO payment_exceptions(payment_id,gateway_event_id,gateway_transaction_number,exception_type) VALUES($1,$2,$3,$4)', [other,event,'123','LATE_SUCCESS'], '23503');
      await expectViolation('INSERT INTO payment_exceptions(payment_id,gateway_event_id,gateway_transaction_number,exception_type) VALUES($1,$2,$3,$4)', [payment.id,event,'wrong','LATE_SUCCESS'], '23503');
    });
    await t.test('event foreign key rejects mismatched payment amount', async () => {
      await client.query('SAVEPOINT bad_amount');
      try { await assert.rejects(insertEvent('IPN','00','125',tag,payment.id,1), (e) => e.code === '23503'); }
      finally { await client.query('ROLLBACK TO SAVEPOINT bad_amount'); await client.query('RELEASE SAVEPOINT bad_amount'); }
    });
    await t.test('only one successful payment per booking', async () => {
      await client.query("UPDATE payments SET status='SUCCESS',paid_at=NOW() WHERE id=$1", [payment.id]);
      await expectViolation("UPDATE payments SET status='SUCCESS',paid_at=NOW() WHERE id=$1", [other], '23505');
    });
    await t.test('checks reject incomplete timestamps, claim and fake resolution', async () => {
      await expectViolation('UPDATE payments SET gateway_request_created_at=NOW() WHERE id=$1', [other], '23514');
      await expectViolation('UPDATE payments SET reconciliation_claim_token=$2 WHERE id=$1', [other,randomUUID()], '23514');
      await expectViolation("UPDATE payment_exceptions SET resolution_status='RESOLVED',resolved_at=NOW() WHERE gateway_event_id=$1", [event], '23514');
      await expectViolation('DELETE FROM payment_gateway_events WHERE id=$1', [event], '23001');
    });
  } finally {
    if (transaction) await client.query('ROLLBACK');
    if (transaction) {
      const count = (await client.query('SELECT count(*)::int n FROM users WHERE email=$1', [`${tag}@example.invalid`])).rows[0].n;
      assert.equal(count, 0, 'Fixture transaction must roll back');
    }
    await client.end();
  }
});
