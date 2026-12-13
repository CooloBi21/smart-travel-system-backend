const assert = require('node:assert/strict');
const { test, before, after } = require('node:test');
const { Client } = require('pg');
const { randomUUID } = require('node:crypto');
const { assertSafeTestDatabaseUrl, assertConnectedTestDatabase } = require('./helpers/postgres-test-safety.cjs');
const { PaymentsService } = require('../dist/payments/payments.service');
const { BookingsService } = require('../dist/bookings/bookings.service');
const { BookingsRepository } = require('../dist/bookings/repositories/bookings.repository');
const { PaymentsRepository } = require('../dist/payments/repositories/payments.repository');
const { signVnpayParameters, signVnpayRaw } = require('../dist/payments/vnpay');

const enabled = Boolean(process.env.STS_TEST_DATABASE_URL) && process.env.STS_RUN_PG_CONCURRENCY === 'YES';
const tag = `pay06b-${randomUUID()}`;
const secret = 'pay06b-fixture-secret';
const merchant = 'PAY06B';
const clients = [];
let observer, ids = {};

function deferred() {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
}

async function connect() {
  assertSafeTestDatabaseUrl(process.env.STS_TEST_DATABASE_URL);
  const c = new Client({ connectionString: process.env.STS_TEST_DATABASE_URL });
  await c.connect();
  clients.push(c);
  assertConnectedTestDatabase((await c.query('SELECT current_database() AS name')).rows[0].name);
  await c.query("SET lock_timeout='6s'");
  await c.query("SET statement_timeout='10s'");
  return c;
}

function database(client, barrier) {
  return {
    query: (sql, params) => client.query(sql, params),
    withTransaction: async (fn) => {
      await client.query('BEGIN');
      try {
        const wrapped = { query: async (sql, params) => {
          const result = await client.query(sql, params);
          if (barrier && /FOR UPDATE OF b/.test(sql)) {
            barrier.locked.resolve();
            await barrier.release.promise;
          }
          return result;
        } };
        const result = await fn(wrapped);
        await client.query('COMMIT');
        return result;
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      }
    },
  };
}

function services(client, barrier) {
  const db = database(client, barrier);
  const config = { get: (key) => ({ PAYMENT_SIMULATION_ENABLED: 'true', VNPAY_TMN_CODE: merchant, VNPAY_HASH_SECRET: secret, VNPAY_PAYMENT_URL: 'https://sandbox.vnpayment.vn/paymentv2/vpcpay.html', VNPAY_RETURN_URL: 'https://example.invalid/return', VNPAY_QUERY_URL: 'https://sandbox.vnpayment.vn/merchant_webapi/api/transaction' })[key] };
  const bookings = new BookingsRepository(db);
  const payments = new PaymentsRepository(db);
  return { payments: new PaymentsService(db, payments, config), bookings: new BookingsService(db, bookings, { emitToUser() {} }, payments) };
}

async function waitForBlock(pid, blockerPid) {
  const deadline = Date.now() + 4000;
  while (Date.now() < deadline) {
    const r = await observer.query('SELECT $2::int = ANY(pg_blocking_pids($1::int)) AS blocked', [pid, blockerPid]);
    if (r.rows[0].blocked) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`Expected backend ${pid} to wait on backend ${blockerPid}`);
}

async function race(first, second) {
  const a = await connect(), b = await connect();
  const gate = { locked: deferred(), release: deferred() };
  const firstResult = Promise.resolve().then(() => first(services(a, gate))).then((value) => ({ value }), (error) => ({ error }));
  try {
    await Promise.race([gate.locked.promise, firstResult.then((r) => { throw r.error || new Error('First operation ended before locking'); })]);
    const secondResult = Promise.resolve().then(() => second(services(b))).then((value) => ({ value }), (error) => ({ error }));
    try {
      await waitForBlock(b.processID, a.processID);
    } finally {
      gate.release.resolve();
    }
    return await Promise.all([firstResult, secondResult]);
  } finally {
    gate.release.resolve();
    await firstResult;
    await a.end(); await b.end();
  }
}

async function booking() {
  return (await observer.query(`INSERT INTO bookings(user_id,tour_departure_id,guest_count,unit_price,contact_name,contact_email,status)
    VALUES($1,$2,2,100000,'PAY06B fixture','fixture@example.invalid','PENDING') RETURNING id`, [ids.customer, ids.departure])).rows[0].id;
}

async function state(id) {
  const b = (await observer.query(`SELECT b.status, b.tour_departure_id, b.guest_count,
    (SELECT COALESCE(sum(x.guest_count),0)::int FROM bookings x WHERE x.tour_departure_id=b.tour_departure_id AND x.status IN ('PENDING','CONFIRMED')) reserved
    FROM bookings b WHERE b.id=$1`, [id])).rows[0];
  const p = (await observer.query('SELECT id,payment_method,status,transaction_reference FROM payments WHERE booking_id=$1 ORDER BY id', [id])).rows;
  return { booking: b.status, reserved: b.reserved, payments: p };
}

async function check(id, status, paymentStatus, method, reserved) {
  const s = await state(id);
  assert.equal(s.booking, status);
  assert.equal(s.reserved, reserved);
  assert.equal(s.payments.length, paymentStatus ? 1 : 0);
  if (paymentStatus) {
    assert.equal(s.payments[0].status, paymentStatus);
    assert.equal(s.payments[0].payment_method, method);
    if (method === 'VNPAY' || paymentStatus === 'SUCCESS') assert.ok(s.payments[0].transaction_reference);
  }
}

async function newScenario() {
  const id = await booking();
  const baseline = (await state(id)).reserved;
  return { id, baseline };
}

function callback(ref) {
  const q = { vnp_Amount: '20000000', vnp_ResponseCode: '00', vnp_TmnCode: merchant, vnp_TransactionStatus: '00', vnp_TxnRef: ref };
  return { ...q, vnp_SecureHash: signVnpayParameters(q, secret) };
}

function queryResponse(ref) {
  const fields = ['vnp_ResponseId','vnp_Command','vnp_ResponseCode','vnp_Message','vnp_TmnCode','vnp_TxnRef','vnp_Amount','vnp_BankCode','vnp_PayDate','vnp_TransactionNo','vnp_TransactionType','vnp_TransactionStatus','vnp_OrderInfo','vnp_PromotionCode','vnp_PromotionAmount'];
  const r = { vnp_ResponseId:'fixture', vnp_Command:'querydr', vnp_ResponseCode:'00', vnp_Message:'Success', vnp_TmnCode:merchant, vnp_TxnRef:ref, vnp_Amount:'20000000', vnp_BankCode:'NCB', vnp_PayDate:'20261203120000', vnp_TransactionNo:'123', vnp_TransactionType:'01', vnp_TransactionStatus:'00', vnp_OrderInfo:'fixture', vnp_PromotionCode:'', vnp_PromotionAmount:'' };
  return { ...r, vnp_SecureHash: signVnpayRaw(fields.map((key) => String(r[key] ?? '')).join('|'), secret) };
}

before(async () => {
  if (!enabled) return;
  observer = await connect();
  await observer.query('BEGIN');
  try {
    const ref = (await observer.query("SELECT (SELECT id FROM destinations WHERE status='ACTIVE' LIMIT 1) destination, (SELECT id FROM tour_categories WHERE is_active LIMIT 1) category")).rows[0];
    assert.ok(ref.destination && ref.category, 'Test database requires existing reference data');
    const users = await observer.query(`INSERT INTO users(role_id,email,password_hash,full_name,is_active)
      SELECT id,$1,'fixture-only','PAY06B',true FROM roles WHERE code=$2 RETURNING id`, [`${tag}-customer@example.invalid`, 'CUSTOMER']);
    ids.customer = users.rows[0].id;
    ids.companyUser = (await observer.query(`INSERT INTO users(role_id,email,password_hash,full_name,is_active)
      SELECT id,$1,'fixture-only','PAY06B Company',true FROM roles WHERE code='COMPANY_ADMIN' RETURNING id`, [`${tag}-company@example.invalid`])).rows[0].id;
    ids.company = (await observer.query("INSERT INTO companies(account_user_id,name,slug,contact_email,status) VALUES($1,'PAY06B fixture',$2,$3,'ACTIVE') RETURNING id", [ids.companyUser,tag,`${tag}-company@example.invalid`])).rows[0].id;
    ids.tour = (await observer.query("INSERT INTO tours(company_id,destination_id,category_id,title,slug,description,duration_days,travel_style,status,published_at) VALUES($1,$2,$3,'PAY06B',$4,'fixture',2,'RELAX','PUBLISHED',NOW()) RETURNING id", [ids.company,ref.destination,ref.category,tag])).rows[0].id;
    ids.departure = (await observer.query("INSERT INTO tour_departures(tour_id,departure_date,price_per_person,capacity,status) VALUES($1,CURRENT_DATE+90,100000,100,'SCHEDULED') RETURNING id", [ids.tour])).rows[0].id;
    await observer.query('COMMIT');
  } catch (error) { await observer.query('ROLLBACK'); throw error; }
});

after(async () => {
  if (!observer) return;
  try {
    await observer.query('BEGIN');
    await observer.query('DELETE FROM payments WHERE booking_id IN (SELECT id FROM bookings WHERE user_id=$1)', [ids.customer]);
    await observer.query('DELETE FROM bookings WHERE user_id=$1', [ids.customer]);
    await observer.query('DELETE FROM tour_departures WHERE id=$1', [ids.departure]);
    await observer.query('DELETE FROM tours WHERE id=$1', [ids.tour]);
    await observer.query('DELETE FROM companies WHERE id=$1', [ids.company]);
    await observer.query('DELETE FROM users WHERE id=ANY($1::int[])', [[ids.customer,ids.companyUser]]);
    await observer.query('COMMIT');
    assert.equal((await observer.query('SELECT count(*)::int AS n FROM users WHERE email LIKE $1', [`${tag}%`])).rows[0].n, 0);
  } catch (error) { await observer.query('ROLLBACK'); throw error; }
  finally { for (const c of clients) if (!c._ending) await c.end().catch(() => {}); }
});

test('concurrent VNPay creations serialize to one pending attempt', {skip:!enabled,timeout:15000}, async () => {
  const {id,baseline}=await newScenario();
  const [a,b]=await race(s=>s.payments.createVnpayPayment(ids.customer,id,'127.0.0.1'), s=>s.payments.createVnpayPayment(ids.customer,id,'127.0.0.1'));
  assert.ok(a.value && b.error); await check(id,'PENDING','PENDING','VNPAY',baseline);
});

test('concurrent simulated and VNPay creation serialize to one attempt', {skip:!enabled,timeout:15000}, async () => {
  const {id,baseline}=await newScenario();
  const [a,b]=await race(s=>s.payments.createPayment(ids.customer,id), s=>s.payments.createVnpayPayment(ids.customer,id,'127.0.0.1'));
  assert.ok(a.value && b.error); await check(id,'PENDING','PENDING','SIMULATED',baseline);
});

for (const owner of ['customer','company']) for (const first of ['payment','cancel']) {
  test(`${owner} cancellation vs VNPay creation: ${first} locks first`, {skip:!enabled,timeout:15000}, async () => {
    const {id,baseline}=await newScenario();
    const cancel=s=>owner==='customer'?s.bookings.cancelMyBooking(ids.customer,id):s.bookings.updateCompanyBookingStatus(ids.company,id,'CANCELLED');
    const pay=s=>s.payments.createVnpayPayment(ids.customer,id,'127.0.0.1');
    if (owner==='company') await assert.rejects(services(observer).bookings.updateCompanyBookingStatus(ids.company+999999,id,'CANCELLED'));
    const [a,b]=await race(first==='payment'?pay:cancel,first==='payment'?cancel:pay);
    assert.ok(a.value && b.error);
    await check(id,first==='payment'?'PENDING':'CANCELLED',first==='payment'?'PENDING':null,'VNPAY',first==='payment'?baseline:baseline-2);
  });
}

for (const first of ['simulate','cancel']) {
  test(`simulated success vs cancellation: ${first} locks first`, {skip:!enabled,timeout:15000}, async () => {
    const {id,baseline}=await newScenario();
    const p=await services(observer).payments.createPayment(ids.customer,id);
    const sim=s=>s.payments.simulatePayment(ids.customer,p.payment.id,{result:'SUCCESS'});
    const cancel=s=>s.bookings.cancelMyBooking(ids.customer,id);
    const [a,b]=await race(first==='simulate'?sim:cancel,first==='simulate'?cancel:sim);
    assert.ok(a.value && b.error);
    await check(id,first==='simulate'?'CONFIRMED':'CANCELLED',first==='simulate'?'SUCCESS':'CANCELLED','SIMULATED',first==='simulate'?baseline:baseline-2);
  });
}

test('concurrent simulation success confirms only once', {skip:!enabled,timeout:15000}, async () => {
  const {id,baseline}=await newScenario();
  const p=await services(observer).payments.createPayment(ids.customer,id);
  const sim=s=>s.payments.simulatePayment(ids.customer,p.payment.id,{result:'SUCCESS'});
  const [a,b]=await race(sim,sim); assert.ok(a.value && b.value);
  assert.equal(a.value.status, 'SUCCESS'); assert.equal(b.value.status, 'SUCCESS');
  await check(id,'CONFIRMED','SUCCESS','SIMULATED',baseline);
});

for (const kind of ['IPN','QueryDR']) for (const first of ['gateway','cancel']) {
  test(`${kind} vs cancellation: ${first} locks first`, {skip:!enabled,timeout:15000}, async () => {
    const {id,baseline}=await newScenario();
    const p=await services(observer).payments.createVnpayPayment(ids.customer,id,'127.0.0.1');
    const ref=p.payment.transactionReference;
    const originalFetch=global.fetch;
    global.fetch=async () => ({ok:true,json:async()=>queryResponse(ref)});
    try {
      const gateway=s=>kind==='IPN'?s.payments.handleVnpayIpn(callback(ref)):s.payments.reconcileVnpayPayment(ids.customer,p.payment.id,'127.0.0.1');
      const cancel=s=>s.bookings.cancelMyBooking(ids.customer,id);
      const [a,b]=await race(first==='gateway'?gateway:cancel,first==='gateway'?cancel:gateway);
      if(first==='gateway') { assert.ok(a.value && b.error); await check(id,'CONFIRMED','SUCCESS','VNPAY',baseline); }
      else { assert.ok(a.error && b.value); await check(id,'CONFIRMED','SUCCESS','VNPAY',baseline); }
    } finally { global.fetch=originalFetch; }
  });
}
