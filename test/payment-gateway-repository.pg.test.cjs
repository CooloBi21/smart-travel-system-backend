const assert = require('node:assert/strict');
const { test } = require('node:test');
const { Client } = require('pg');
const { randomUUID } = require('node:crypto');
const { assertSafeTestDatabaseUrl, assertConnectedTestDatabase } = require('./helpers/postgres-test-safety.cjs');
const { PaymentGatewayRepository } = require('../dist/payments/repositories/payment-gateway.repository');

test('gateway DAL on isolated PostgreSQL', { skip: process.env.STS_RUN_PG_INTEGRATION !== 'YES', timeout: 90000 }, async (t) => {
  const url = process.env.STS_TEST_DATABASE_URL;
  assertSafeTestDatabaseUrl(url);
  const clients = [];
  const connect = async () => {
    const c = new Client({ connectionString: url });
    await c.connect(); clients.push(c);
    assertConnectedTestDatabase((await c.query('SELECT current_database() name')).rows[0].name);
    await c.query("SET lock_timeout='5s'");
    return c;
  };
  const a = await connect(), b = await connect(), observer = await connect();
  const repo = new PaymentGatewayRepository();
  const tag = `pay07b-${randomUUID()}`;
  let ids = {}, inTransaction = false;
  try {
    await a.query('BEGIN'); inTransaction = true;
    const refs = (await a.query("SELECT (SELECT id FROM destinations WHERE status='ACTIVE' LIMIT 1) destination, (SELECT id FROM tour_categories WHERE is_active LIMIT 1) category")).rows[0];
    assert.ok(refs.destination && refs.category);
    ids.user = (await a.query("INSERT INTO users(role_id,email,password_hash,full_name,is_active) SELECT id,$1,'fixture','fixture',true FROM roles WHERE code='CUSTOMER' RETURNING id", [`${tag}@example.invalid`])).rows[0].id;
    ids.admin = (await a.query("INSERT INTO users(role_id,email,password_hash,full_name,is_active) SELECT id,$1,'fixture','fixture',true FROM roles WHERE code='COMPANY_ADMIN' RETURNING id", [`${tag}-admin@example.invalid`])).rows[0].id;
    ids.company = (await a.query("INSERT INTO companies(account_user_id,name,slug,contact_email,status) VALUES($1,'fixture',$2,$3,'ACTIVE') RETURNING id", [ids.admin,tag,`${tag}-admin@example.invalid`])).rows[0].id;
    ids.tour = (await a.query("INSERT INTO tours(company_id,destination_id,category_id,title,slug,description,duration_days,travel_style,status,published_at) VALUES($1,$2,$3,'fixture',$4,'fixture',2,'RELAX','PUBLISHED',NOW()) RETURNING id", [ids.company,refs.destination,refs.category,tag])).rows[0].id;
    ids.departure = (await a.query("INSERT INTO tour_departures(tour_id,departure_date,price_per_person,capacity,status) VALUES($1,CURRENT_DATE+90,100000,100,'SCHEDULED') RETURNING id", [ids.tour])).rows[0].id;
    ids.booking = (await a.query("INSERT INTO bookings(user_id,tour_departure_id,guest_count,unit_price,contact_name,contact_email,status) VALUES($1,$2,1,100000,'fixture','fixture@example.invalid','PENDING') RETURNING id", [ids.user,ids.departure])).rows[0].id;
    ids.payment = (await a.query("INSERT INTO payments(booking_id,amount,payment_method,status,transaction_reference) VALUES($1,100000,'VNPAY','PENDING',$2) RETURNING id", [ids.booking,tag])).rows[0].id;
    ids.other = (await a.query("INSERT INTO payments(booking_id,amount,payment_method,status,transaction_reference) VALUES($1,100000,'VNPAY','PENDING',$2) RETURNING id", [ids.booking,`${tag}-other`])).rows[0].id;
    ids.sim = (await a.query("INSERT INTO payments(booking_id,amount,payment_method,status) VALUES($1,100000,'SIMULATED','PENDING') RETURNING id", [ids.booking])).rows[0].id;
    await a.query('COMMIT'); inTransaction = false;
    const event = { paymentId:ids.payment, provider:'VNPAY', environment:'SANDBOX', merchantId:'fixture', source:'IPN', merchantReference:tag, gatewayTransactionNumber:'123', responseCode:'00', transactionStatus:'00', amount:'100000.00', currency:'VND', receivedAt:new Date(), verifiedAt:new Date(), outcome:'UNRESOLVED' };
    let eventId, token;
    await t.test('insert, duplicate, sources and distinct gateway states/transactions', async () => {
      await a.query('BEGIN'); inTransaction = true;
      const first = await repo.insertOrGetEvent(a,event); eventId=first.event.id; assert.equal(first.inserted,true);
      const duplicate = await repo.insertOrGetEvent(a,{...event,source:'QUERYDR',outcome:'APPLIED'});
      assert.equal(duplicate.inserted,false); assert.equal(duplicate.event.id,eventId); assert.equal(duplicate.event.processing_outcome,'UNRESOLVED');
      await repo.insertOrGetEvent(a,{...event,transactionStatus:'04'});
      await repo.insertOrGetEvent(a,{...event,gatewayTransactionNumber:'124'});
      assert.equal((await repo.findEventsByPayment(a,ids.payment)).length,3);
      assert.equal((await repo.findEventsByGatewayTransaction(a,'VNPAY','SANDBOX','fixture','123')).length,2);
      assert.equal((await repo.findVerifiedSuccessesByBooking(a,ids.booking)).length,2);
      assert.ok(await repo.updateOutcome(a,eventId,'UNRESOLVED','EXCEPTION'));
      assert.equal(await repo.updateOutcome(a,eventId,'UNRESOLVED','APPLIED'),null);
      await a.query('COMMIT'); inTransaction=false;
    });
    await t.test('concurrent event insert waits and returns existing evidence', async () => {
      await a.query('BEGIN'); inTransaction=true;
      const first=await repo.insertOrGetEvent(a,{...event,gatewayTransactionNumber:'concurrent'});
      const second=repo.insertOrGetEvent(b,{...event,source:'QUERYDR',gatewayTransactionNumber:'concurrent'});
      const deadline=Date.now()+4000; let blocked=false;
      while(Date.now()<deadline) {
        blocked=(await observer.query('SELECT $2::int=ANY(pg_blocking_pids($1::int)) blocked',[b.processID,a.processID])).rows[0].blocked;
        if(blocked) break; await new Promise(r=>setTimeout(r,25));
      }
      assert.equal(blocked,true,'second insert must wait on first transaction');
      await a.query('COMMIT'); inTransaction=false;
      const result=await second; assert.equal(result.inserted,false); assert.equal(result.event.id,first.event.id);
    });
    await t.test('same gateway identity across payments is returned for conflict detection', async () => {
      await repo.insertOrGetEvent(a,{...event,paymentId:ids.other,merchantReference:`${tag}-other`});
      const events=await repo.findEventsByGatewayTransaction(a,'VNPAY','SANDBOX','fixture','123');
      assert.deepEqual(new Set(events.map(e=>e.payment_id)),new Set([ids.payment,ids.other]));
    });
    await t.test('constraints, exception dedup and rollback', async () => {
      await a.query('BEGIN'); inTransaction=true;
      const x=await repo.insertOrGetException(a,ids.payment,eventId,'123','LATE_SUCCESS'); assert.equal(x.inserted,true);
      assert.equal((await repo.insertOrGetException(a,ids.payment,eventId,'123','LATE_SUCCESS')).inserted,false);
      assert.equal((await repo.findExceptionsByPayment(a,ids.payment)).length,1);
      assert.equal((await repo.findExceptionsByBooking(a,ids.booking)).length,1);
      assert.ok((await repo.findOpenExceptions(a,100)).some(v=>v.id===x.exception.id));
      await a.query('SAVEPOINT bad');
      await assert.rejects(repo.insertOrGetException(a,ids.other,eventId,'123','LATE_SUCCESS'));
      await a.query('ROLLBACK TO SAVEPOINT bad');
      await assert.rejects(repo.insertOrGetEvent(a,{...event,gatewayTransactionNumber:'125',amount:'1.00'}));
      await a.query('ROLLBACK TO SAVEPOINT bad');
      await assert.rejects(repo.insertOrGetEvent(a,{...event,gatewayTransactionNumber:null}));
      await a.query('ROLLBACK TO SAVEPOINT bad');
      await repo.insertOrGetEvent(a,{...event,gatewayTransactionNumber:'rollback'});
      await a.query('ROLLBACK'); inTransaction=false;
      assert.equal((await repo.findExceptionsByPayment(a,ids.payment)).length,0);
      assert.equal((await repo.findEventsByPayment(a,ids.payment)).length,4);
    });
    await t.test('metadata is immutable and legacy remains null', async () => {
      assert.equal((await repo.getRequestMetadata(a,ids.other)).gateway_request_created_at,null);
      const start=new Date('2026-12-01T01:00:00Z'), end=new Date('2026-12-01T01:15:00Z');
      assert.ok(await repo.setRequestMetadata(a,ids.payment,start,end,'fixture'));
      assert.ok(await repo.setRequestMetadata(a,ids.payment,start,end,'fixture'));
      assert.equal(await repo.setRequestMetadata(a,ids.payment,start,new Date('2026-12-01T01:30:00Z'),'fixture'),null);
      assert.equal((await repo.getRequestMetadata(a,ids.payment)).gateway_request_expires_at.toISOString(),end.toISOString());
    });
    await t.test('two connections contend, token release and persistent cooldown', async () => {
      await a.query('BEGIN'); inTransaction=true;
      const first=await repo.tryAcquireReconciliationClaim(a,ids.payment,ids.user); assert.equal(first.acquired,true); token=first.reconciliation_claim_token;
      const second=repo.tryAcquireReconciliationClaim(b,ids.payment,ids.user);
      const deadline=Date.now()+4000; let blocked=false;
      while(Date.now()<deadline) {
        blocked=(await observer.query('SELECT $2::int=ANY(pg_blocking_pids($1::int)) blocked',[b.processID,a.processID])).rows[0].blocked;
        if(blocked) break; await new Promise(r=>setTimeout(r,25));
      }
      assert.equal(blocked,true,'second connection must wait on first transaction');
      await a.query('COMMIT'); inTransaction=false;
      assert.equal((await second).acquired,false);
      assert.equal(await repo.releaseReconciliationClaim(a,ids.payment,ids.user,randomUUID()),false);
      assert.equal(await repo.releaseReconciliationClaim(a,ids.payment,ids.user,token),true);
      const fresh=new PaymentGatewayRepository();
      assert.equal((await fresh.tryAcquireReconciliationClaim(b,ids.payment,ids.user)).acquired,false);
      assert.ok((await fresh.getReconciliationState(a,ids.payment,ids.user)).retry_at);
      assert.equal(await fresh.getReconciliationState(a,ids.payment,ids.user+999999),null);
    });
    await t.test('expired lease needs cooldown and then recovers', async () => {
      await a.query("UPDATE payments SET reconciliation_claim_token=$2,reconciliation_claim_expires_at=NOW()-INTERVAL '1 minute',reconciliation_last_attempt_at=NOW() WHERE id=$1",[ids.payment,randomUUID()]);
      assert.equal((await repo.tryAcquireReconciliationClaim(a,ids.payment,ids.user)).acquired,false);
      await a.query("UPDATE payments SET reconciliation_last_attempt_at=NOW()-INTERVAL '6 minutes' WHERE id=$1",[ids.payment]);
      const claim=await repo.tryAcquireReconciliationClaim(a,ids.payment,ids.user); assert.equal(claim.acquired,true);
      assert.equal(await repo.releaseReconciliationClaim(a,ids.payment,ids.user,token),false);
      assert.equal(await repo.releaseReconciliationClaim(a,ids.payment,ids.user,claim.reconciliation_claim_token),true);
    });
    await t.test('SUCCESS and SIMULATED cannot claim; booking and capacity unchanged', async () => {
      assert.equal((await repo.tryAcquireReconciliationClaim(a,ids.sim,ids.user)).acquired,false);
      await a.query("UPDATE payments SET status='SUCCESS',paid_at=NOW() WHERE id=$1",[ids.other]);
      assert.equal((await repo.tryAcquireReconciliationClaim(a,ids.other,ids.user)).acquired,false);
      const booking=(await a.query('SELECT status,guest_count FROM bookings WHERE id=$1',[ids.booking])).rows[0];
      assert.equal(booking.status,'PENDING'); assert.equal(booking.guest_count,1);
      assert.equal((await a.query('SELECT capacity FROM tour_departures WHERE id=$1',[ids.departure])).rows[0].capacity,100);
      assert.equal((await a.query('SELECT status FROM payments WHERE id=$1',[ids.payment])).rows[0].status,'PENDING');
    });
  } finally {
    if (inTransaction) await a.query('ROLLBACK').catch(()=>{});
    if (ids.user) {
      await a.query('BEGIN');
      try {
        await a.query('DELETE FROM payment_exceptions WHERE payment_id IN (SELECT id FROM payments WHERE booking_id=$1)',[ids.booking]);
        await a.query('DELETE FROM payment_gateway_events WHERE payment_id IN (SELECT id FROM payments WHERE booking_id=$1)',[ids.booking]);
        await a.query('DELETE FROM payments WHERE booking_id=$1',[ids.booking]);
        await a.query('DELETE FROM bookings WHERE id=$1',[ids.booking]);
        await a.query('DELETE FROM tour_departures WHERE id=$1',[ids.departure]);
        await a.query('DELETE FROM tours WHERE id=$1',[ids.tour]);
        await a.query('DELETE FROM companies WHERE id=$1',[ids.company]);
        await a.query('DELETE FROM users WHERE id=ANY($1::int[])',[[ids.user,ids.admin]]);
        await a.query('COMMIT');
      } catch(e) { await a.query('ROLLBACK'); throw e; }
      assert.equal((await a.query('SELECT count(*)::int n FROM users WHERE email=$1',[`${tag}@example.invalid`])).rows[0].n,0);
    }
    for (const c of clients) await c.end();
  }
});
