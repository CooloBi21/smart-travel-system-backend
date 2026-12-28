'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const bcrypt = require('bcryptjs');
const { Client } = require('pg');
const { assertSafeTestDatabaseUrl } = require('./helpers/postgres-test-safety.cjs');
const { NotificationsService } = require('../dist/notifications/notifications.service');
const { FavoritesRepository } = require('../dist/favorites/favorites.repository');
const { BookingsService } = require('../dist/bookings/bookings.service');
const { BookingsRepository } = require('../dist/bookings/repositories/bookings.repository');
const { PaymentsService } = require('../dist/payments/payments.service');
const { PaymentsRepository } = require('../dist/payments/repositories/payments.repository');

test('LOCAL TEST notifications: transactions, lifecycle, deduplication, reminders and JWT ownership', {
  skip: process.env.STS_RUN_PG_INTEGRATION !== 'YES' ? 'LOCAL TEST opt-in/connection required' : false,
}, async (t) => {
  const url = process.env.STS_TEST_DATABASE_URL;
  assert.equal(assertSafeTestDatabaseUrl(url), 'smart_travel_system_v2_data03_test');
  assert.equal(Number(new URL(url).port || 5432), 5432);
  const client = new Client({ connectionString: url, connectionTimeoutMillis: 5000 });
  let app;
  await client.connect();
  try {
    const identity = (await client.query(`SELECT current_database() AS name,host(inet_server_addr()) AS server,
      host(inet_client_addr()) AS client,inet_server_port() AS port`)).rows[0];
    assert.equal(identity.name, 'smart_travel_system_v2_data03_test');
    assert.ok(['127.0.0.1','::1'].includes(identity.server));
    assert.ok(['127.0.0.1','::1'].includes(identity.client)); assert.equal(identity.port, 5432);
    const rehearsal = process.env.STS_NOTIFICATIONS_REHEARSAL === 'YES';
    const applied = (await client.query("SELECT count(*)::int n FROM public.schema_migrations WHERE version='017_in_app_notifications.sql'")).rows[0].n;
    assert.equal(applied, rehearsal ? 0 : 1, 'Unexpected migration 017 state');
    if (rehearsal) assert.equal((await client.query("SELECT to_regclass('public.notifications') IS NULL AS absent")).rows[0].absent,true);
    await client.query('BEGIN');
    if (rehearsal) {
      await client.query(require('node:fs').readFileSync('database/migrations/017_in_app_notifications.sql','utf8').replace(/^\uFEFF/,''));
      const restored=(await client.query(`SELECT count(*)::int n,
        count(*) FILTER(WHERE read_at IS NULL)::int unread,
        count(*) FILTER(WHERE event_type='LOGIN_SUCCESS')::int logins FROM public.notifications`)).rows[0];
      assert.ok(restored.n>0); assert.equal(restored.unread,0); assert.equal(restored.logins,0);
    }
    const key = `notif-${randomUUID()}`;
    const password = randomUUID(); const hash = await bcrypt.hash(password, 4);
    const user = async (role, suffix) => (await client.query(`INSERT INTO public.users(role_id,email,password_hash,full_name,is_active)
      SELECT id,$1,$2,'Notification test',true FROM public.roles WHERE code=$3 RETURNING id`, [`${key}-${suffix}@example.invalid`,hash,role])).rows[0].id;
    const a = await user('CUSTOMER','a'), b = await user('CUSTOMER','b'), admin = await user('COMPANY_ADMIN','admin');
    const company = (await client.query(`INSERT INTO public.companies(account_user_id,name,slug,contact_email,status)
      VALUES($1,'Notification test',$2,$3,'ACTIVE') RETURNING id`,[admin,key,`${key}@example.invalid`])).rows[0].id;
    const ref = (await client.query(`SELECT (SELECT id FROM public.destinations WHERE status='ACTIVE' LIMIT 1) d,
      (SELECT id FROM public.tour_categories WHERE is_active LIMIT 1) c,
      (SELECT code FROM public.travel_styles WHERE is_active LIMIT 1) s`)).rows[0];
    assert.ok(ref.d && ref.c && ref.s);
    const tour = (await client.query(`INSERT INTO public.tours(company_id,destination_id,category_id,title,slug,description,duration_days,travel_style,status,published_at)
      VALUES($1,$2,$3,'Notification test',$4,'Mock tour',1,$5,'PUBLISHED',now()) RETURNING id`,[company,ref.d,ref.c,key,ref.s])).rows[0].id;
    const query = (sql, params) => client.query(sql, params);
    let savepoint = 0;
    const db = { query, withTransaction: async (operation) => {
      const name = `notif_tx_${++savepoint}`; await client.query(`SAVEPOINT ${name}`);
      try { const result = await operation(client); await client.query(`RELEASE SAVEPOINT ${name}`); return result; }
      catch (error) { await client.query(`ROLLBACK TO SAVEPOINT ${name}`); throw error; }
    } };
    const inbox = new NotificationsService(db), favorites = new FavoritesRepository(db);
    const count = async (type) => (await client.query('SELECT count(*)::int n FROM public.notifications WHERE user_id=$1 AND event_type=$2',[a,type])).rows[0].n;
    await t.test('favorite change, duplicate add, no-op remove and rollback',async () => {
      await favorites.add(a,tour); await favorites.add(a,tour); assert.equal(await count('FAVORITE_ADDED'),1);
      await favorites.remove(b,tour); assert.equal(await count('FAVORITE_REMOVED'),0);
      await favorites.remove(a,tour); assert.equal(await count('FAVORITE_REMOVED'),1);
      await client.query('SAVEPOINT rollback_favorite'); await favorites.add(a,tour);
      await client.query('ROLLBACK TO SAVEPOINT rollback_favorite'); assert.equal(await count('FAVORITE_ADDED'),1);
      await favorites.add(a,tour);
    });
    let departure;
    await t.test('tour edits and departure create/update notify only on actual change',async () => {
      await client.query('UPDATE public.tours SET title=title WHERE id=$1',[tour]);
      assert.equal(await count('FAVORITE_TOUR_UPDATED'),0);
      await client.query("UPDATE public.tours SET title='Updated notification tour' WHERE id=$1",[tour]);
      assert.equal(await count('FAVORITE_TOUR_UPDATED'),1);
      departure = (await client.query(`INSERT INTO public.tour_departures(tour_id,departure_date,price_per_person,capacity,status)
        VALUES($1,(now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date+2,1000000,10,'SCHEDULED') RETURNING id`,[tour])).rows[0].id;
      assert.equal(await count('DEPARTURE_CREATED'),1);
      await client.query('UPDATE public.tour_departures SET price_per_person=1200000 WHERE id=$1',[departure]);
      assert.equal(await count('DEPARTURE_UPDATED'),1);
      await client.query('UPDATE public.tour_departures SET price_per_person=price_per_person WHERE id=$1',[departure]);
      assert.equal(await count('DEPARTURE_UPDATED'),1);
      await client.query('SAVEPOINT departure_edits');
      await client.query('UPDATE public.tour_departures SET departure_date=departure_date+1 WHERE id=$1',[departure]);
      await client.query('UPDATE public.tour_departures SET capacity=20 WHERE id=$1',[departure]);
      await client.query("UPDATE public.tour_departures SET status='CANCELLED' WHERE id=$1",[departure]);
      assert.equal(await count('DEPARTURE_UPDATED'),4);
      await client.query('ROLLBACK TO SAVEPOINT departure_edits');
    });
    const paymentRepo = new PaymentsRepository(db);
    const bookings = new BookingsService(db,new BookingsRepository(db),{emitToUser(){}},paymentRepo);
    const payments = new PaymentsService(db,paymentRepo,{get: (name) => name==='PAYMENT_SIMULATION_ENABLED'?'true':undefined});
    let booking;
    await t.test('Booking and SIMULATED success use existing services; retry does not duplicate events',async () => {
      booking = (await bookings.createBooking(a,{tourDepartureId:departure,guestCount:1,contactName:'Notification test',contactEmail:`${key}-a@example.invalid`,contactPhone:'0900000000'})).booking;
      assert.equal(await count('BOOKING_CREATED'),1);
      const { payment } = await payments.createPayment(a,booking.id);
      await payments.simulatePayment(a,payment.id,{result:'SUCCESS'});
      assert.equal(await count('PAYMENT_SUCCESS'),1); assert.equal(await count('BOOKING_CONFIRMED'),1);
      await payments.simulatePayment(a,payment.id,{result:'SUCCESS'});
      assert.equal(await count('PAYMENT_SUCCESS'),1); assert.equal(await count('BOOKING_CONFIRMED'),1);
    });
    await t.test('reminder worker repeat/restart and overlapping audiences deduplicate',async () => {
      await inbox.createDepartureReminders(); await new NotificationsService(db).createDepartureReminders();
      assert.equal(await count('DEPARTURE_REMINDER'),1);
      const reminder=(await client.query("SELECT href FROM public.notifications WHERE user_id=$1 AND event_type='DEPARTURE_REMINDER'",[a])).rows[0];
      assert.equal(reminder.href,'/my-bookings');
    });
    await t.test('Company completion uses existing service and rollback removes all related notifications',async () => {
      const before=(await inbox.list(a)).total;
      await client.query('SAVEPOINT terminal_event');
      const past=(await client.query(`INSERT INTO public.tour_departures(tour_id,departure_date,price_per_person,capacity,status)
        VALUES($1,current_date-10,1000000,10,'COMPLETED') RETURNING id`,[tour])).rows[0].id;
      const historical=(await client.query(`INSERT INTO public.bookings(user_id,tour_departure_id,guest_count,unit_price,contact_name,contact_email,status,confirmed_at)
        VALUES($1,$2,1,1000000,'Mock',$3,'CONFIRMED',now()-interval '12 days') RETURNING id`,[a,past,`${key}@example.invalid`])).rows[0].id;
      await client.query(`INSERT INTO public.payments(booking_id,amount,payment_method,status,transaction_reference,paid_at)
        VALUES($1,1000000,'SIMULATED','SUCCESS',$2,now()-interval '12 days')`,[historical,`${key}-historical`]);
      await bookings.updateCompanyBookingStatus(company,historical,'COMPLETED');
      assert.equal(await count('BOOKING_COMPLETED'),1);
      await client.query('ROLLBACK TO SAVEPOINT terminal_event'); assert.equal((await inbox.list(a)).total,before);
    });
    await t.test('failed payment and cancellation persist accurate events through existing services',async () => {
      await client.query('SAVEPOINT failure_events');
      const attempt=(await bookings.createBooking(a,{tourDepartureId:departure,guestCount:1,contactName:'Mock',contactEmail:`${key}@example.invalid`,contactPhone:'0900000000'})).booking;
      const {payment}=await payments.createPayment(a,attempt.id);
      await payments.simulatePayment(a,payment.id,{result:'FAILED'});
      assert.equal(await count('PAYMENT_FAILED'),1);
      const {payment:pending}=await payments.createPayment(a,attempt.id);
      await bookings.cancelMyBooking(a,attempt.id);
      assert.equal(await count('BOOKING_CANCELLED'),1);assert.equal(await count('PAYMENT_CANCELLED'),1);
      assert.equal((await client.query('SELECT status FROM public.payments WHERE id=$1',[pending.id])).rows[0].status,'CANCELLED');
      await client.query('ROLLBACK TO SAVEPOINT failure_events');
      assert.equal(await count('PAYMENT_FAILED'),0);assert.equal(await count('PAYMENT_CANCELLED'),0);
    });
    await t.test('real JWT login, anonymous 401, role 403 and cross-customer 404',async () => {
      const { Module } = require('@nestjs/common'); const { NestFactory } = require('@nestjs/core');
      const { JwtModule, JwtService } = require('@nestjs/jwt'); const { PassportModule } = require('@nestjs/passport');
      const { ConfigService } = require('@nestjs/config');
      const { DatabaseService } = require('../dist/database/database.service');
      const { UsersRepository } = require('../dist/auth/repositories/users.repository');
      const { AuthService } = require('../dist/auth/auth.service'); const { AuthController } = require('../dist/auth/auth.controller');
      const { JwtStrategy } = require('../dist/auth/strategies/jwt.strategy');
      const { NotificationsController } = require('../dist/notifications/notifications.controller');
      const secret=randomUUID(); const jwt = new JwtService({secret});
      const auth = new AuthService(new UsersRepository(db),jwt,{},undefined,db,inbox);
      class TestModule {}
      Module({imports:[PassportModule.register({defaultStrategy:'jwt'}),JwtModule.register({secret})],
        controllers:[AuthController,NotificationsController],providers:[
          {provide:DatabaseService,useValue:db},{provide:NotificationsService,useValue:inbox},
          {provide:AuthService,useValue:auth},{provide:ConfigService,useValue:{getOrThrow:()=>secret}},UsersRepository,JwtStrategy,
        ]})(TestModule);
      app=await NestFactory.create(TestModule,{logger:false}); app.setGlobalPrefix('api'); await app.listen(0,'127.0.0.1');
      const base=await app.getUrl();
      const login=async(suffix,pw=password)=>fetch(`${base}/api/auth/login`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:`${key}-${suffix}@example.invalid`,password:pw})});
      assert.equal((await login('a','wrong')).status,401); assert.equal(await count('LOGIN_SUCCESS'),0);
      const logged=await login('a'); assert.equal(logged.status,200); const token=(await logged.json()).accessToken;
      const other=(await (await login('b')).json()).accessToken;
      const adminToken=(await (await login('admin')).json()).accessToken;
      const get=(path,token,method='GET')=>fetch(`${base}/api/notifications${path}`,{method,headers:token?{Authorization:`Bearer ${token}`}:{}});
      assert.equal((await get('')).status,401); assert.equal((await get('',adminToken)).status,403);
      const own=await get('',token); assert.equal(own.status,200); const payload=await own.json();
      assert.ok(payload.total>0); assert.equal(await count('LOGIN_SUCCESS'),1);
      assert.equal((await get(`/${payload.items[0].id}/read`,other,'PATCH')).status,404);
      assert.equal((await get(`/${payload.items[0].id}/read`,token,'PATCH')).status,200);
      const persisted=(await (await get('',token)).json()).total;
      assert.equal((await get('/read-all',token,'PATCH')).status,200);
      const refreshed=await (await get('',token)).json(); assert.equal(refreshed.total,persisted); assert.equal(refreshed.unreadCount,0);
    });
  } finally {
    if(app) await app.close();
    await client.query('ROLLBACK'); await client.end();
  }
});
