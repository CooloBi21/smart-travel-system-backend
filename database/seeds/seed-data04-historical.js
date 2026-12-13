/*
 * DATA-04 is synthetic and restricted to the local DATA-03 test database.
 * The 110 reviews use 33 core statements and variants: 66 positive, 22 neutral,
 * 22 negative by rating/content. They do not represent real customer experiences.
 * Simulated daily demand counts bookings by creation date, including cancelled
 * and pending bookings. Zero demand applies only to the declared simulation
 * window 2026-07-01 through 2026-12-06; outside it data is unknown.
 * These records are not real transactions, reviews, or revenue and must not be
 * imported into development or cloud as real data.
 * Default: rollback dry-run. --apply-test explicitly writes only the test DB.
 */
require('dotenv').config({ quiet: true });
const { Client } = require('pg');
const { reviewFor } = require('./data04-reviews');
const { convert } = require('../../test/data04-positive-id-rollback.cjs');

const DATABASE = 'smart_travel_system_v2_data03_test';
const FRESH_TEST = process.argv.slice(2).includes('--verify-insert-rollback');
const PREFIX = FRESH_TEST ? 'sts-data04-fresh-test' : 'sts-data04-synthetic';
const BASE = FRESH_TEST ? -4140000 : -4040000;
const expected = { users: 40, user_preferences: 40, favorites: 40, tour_departures: 150, bookings: 150, payments: 150, reviews: 110, behavior_logs: 1200 };

async function identity(client) {
  const r = await client.query(`SELECT current_database() AS db,
    COALESCE(inet_server_addr() <<= inet '127.0.0.0/8', false) AS server_local,
    COALESCE(inet_client_addr() <<= inet '127.0.0.0/8', false) AS client_local`);
  if (r.rows[0].db !== DATABASE || !r.rows[0].server_local || !r.rows[0].client_local) throw new Error('Unsafe database target');
}
async function counts(client) {
  const r = {};
  for (const table of Object.keys(expected)) {
    const x = await client.query(`SELECT count(*)::int AS n FROM public.${table} WHERE id BETWEEN $1 AND $2`, [BASE - 2000, BASE - 1]);
    r[table] = x.rows[0].n;
  }
  return r;
}
async function existingDigests(client) {
  const result = {};
  for (const table of ['users', 'user_preferences', 'favorites', 'destinations', 'tours', 'tour_departures', 'bookings', 'payments', 'reviews', 'behavior_logs']) {
    const query = await client.query(`SELECT count(*)::int n, md5(COALESCE(string_agg(row_to_json(x)::text, ',' ORDER BY x.id),'')) digest FROM public.${table} x WHERE id NOT BETWEEN $1 AND $2`, [BASE - 2000, BASE - 1]);
    result[table] = query.rows[0];
  }
  return result;
}
async function classify(client) {
  const syntheticUsers = (await client.query('SELECT count(*)::int n FROM users WHERE email LIKE $1 AND id>0', [`${PREFIX}-%@example.invalid`])).rows[0].n;
  if (syntheticUsers) {
    const result = (await client.query(`WITH fixture_users AS (SELECT id FROM users WHERE id>0 AND email LIKE $1),
      fixture_bookings AS (SELECT b.id,b.tour_departure_id FROM bookings b JOIN fixture_users u ON u.id=b.user_id WHERE b.special_request=$2 AND b.id>0)
      SELECT (SELECT count(*)::int FROM fixture_users) users,
      (SELECT count(*)::int FROM user_preferences p JOIN fixture_users u ON u.id=p.user_id WHERE p.id>0) user_preferences,
      (SELECT count(*)::int FROM favorites f JOIN fixture_users u ON u.id=f.user_id WHERE f.id>0) favorites,
      (SELECT count(DISTINCT d.id)::int FROM tour_departures d JOIN fixture_bookings b ON b.tour_departure_id=d.id WHERE d.id>0) tour_departures,
      (SELECT count(*)::int FROM fixture_bookings) bookings,
      (SELECT count(*)::int FROM payments p JOIN fixture_bookings b ON b.id=p.booking_id WHERE p.id>0) payments,
      (SELECT count(*)::int FROM reviews r JOIN fixture_bookings b ON b.id=r.booking_id WHERE r.id>0) reviews,
      (SELECT count(*)::int FROM behavior_logs l JOIN fixture_users u ON u.id=l.user_id WHERE l.id>0 AND l.metadata->>'dataset'=$2) behavior_logs`,
    [`${PREFIX}-%@example.invalid`, PREFIX])).rows[0];
    if (Object.keys(expected).some(key => result[key] !== expected[key])) throw new Error('CONFLICT: incomplete positive-ID synthetic dataset');
    const legacy = await counts(client);
    if (Object.values(legacy).some(n => n !== 0)) throw new Error('CONFLICT: legacy and positive fixtures coexist');
    return 'SKIP_POSITIVE';
  }
  const current=await counts(client);
  if (Object.values(current).every(n=>n===0)) return 'INSERT';
  if (JSON.stringify(current)!==JSON.stringify(expected)) throw new Error('CONFLICT: dataset ID range is partially occupied');
  const owners=await client.query('SELECT count(*)::int n FROM users WHERE id BETWEEN $1 AND $2 AND email LIKE $3',[BASE-2000,BASE-1,`${PREFIX}-%@example.invalid`]);
  if(owners.rows[0].n!==expected.users) throw new Error('CONFLICT: dataset user ownership mismatch');
  return 'SKIP';
}
async function main() {
  const args = process.argv.slice(2);
  if (args.some(a => !['--apply-test','--repair-pending-test','--refresh-reviews-test','--verify-insert-rollback','--align-behavior-test'].includes(a)) || args.length > 1) throw new Error('Invalid DATA-04 command');
  const apply = args[0] === '--apply-test';
  const repair = args[0] === '--repair-pending-test';
  const refreshReviews = args[0] === '--refresh-reviews-test';
  const alignBehavior = args[0] === '--align-behavior-test';
  const client = new Client({ host: '127.0.0.1', port: Number(process.env.DB_PORT || 5432), user: process.env.DB_USER, password: process.env.DB_PASSWORD, database: DATABASE });
  await client.connect();
  try {
    await identity(client);
    await client.query('BEGIN ISOLATION LEVEL SERIALIZABLE');
    try {
      const initial = await counts(client);
      const currentState = await classify(client);
      if (currentState === 'SKIP_POSITIVE') {
        if (repair || refreshReviews || alignBehavior || FRESH_TEST) throw new Error('Legacy fixture maintenance is not supported for positive IDs');
        console.log(JSON.stringify({ mode: apply ? 'APPLY_TEST' : 'DRY_RUN', action: 'SKIP', counts: expected }));
        await client.query('ROLLBACK');
        return;
      }
      if (currentState === 'SKIP') {
        if (FRESH_TEST) throw new Error('CONFLICT: fresh test namespace is occupied');
        if (alignBehavior) {
          const oldData=await existingDigests(client);
          const search=await client.query(`UPDATE behavior_logs SET tour_id=NULL WHERE id BETWEEN $1 AND $2
            AND action_type='SEARCH' AND metadata->>'dataset'=$3 AND tour_id IS NOT NULL`,[BASE-1200,BASE-1,PREFIX]);
          for(let user=1;user<=40;user++) {
            const fav=(await client.query('SELECT tour_id,created_at FROM favorites WHERE id=$1 AND user_id=$1',[BASE-user])).rows[0];
            if(!fav) throw new Error('Synthetic favorite missing');
            const bookingIndex=user<=20?120+user:80+user;
            for(const [j,action] of [[1,'UNFAVORITE'],[2,'FAVORITE']]) {
              const eventId=BASE-((bookingIndex-1)*8+j+1);
              const changed=await client.query(`UPDATE behavior_logs SET action_type=$3,tour_id=$4,duration_seconds=NULL
                WHERE id=$1 AND user_id=$2 AND metadata->>'dataset'=$5
                AND ((action_type='VIEW' AND created_at>$6) OR (action_type=$3 AND tour_id=$4))`,[eventId,BASE-user,action,fav.tour_id,PREFIX,fav.created_at]);
              if(changed.rowCount!==1) throw new Error('Synthetic favorite event conflict');
            }
            const lastId=BASE-((bookingIndex-1)*8+3);
            await client.query('UPDATE favorites SET created_at=(SELECT created_at FROM behavior_logs WHERE id=$2) WHERE id=$1',[BASE-user,lastId]);
          }
          const check=(await client.query(`SELECT count(*) FILTER(WHERE action_type='SEARCH' AND tour_id IS NOT NULL)::int bad_search,
            count(*) FILTER(WHERE action_type='FAVORITE')::int favorite,count(*) FILTER(WHERE action_type='UNFAVORITE')::int unfavorite,
            count(*)::int total FROM behavior_logs WHERE id BETWEEN $1 AND $2 AND metadata->>'dataset'=$3`,[BASE-1200,BASE-1,PREFIX])).rows[0];
          if(check.bad_search||check.favorite!==40||check.unfavorite!==40||check.total!==1200||JSON.stringify(oldData)!==JSON.stringify(await existingDigests(client))) throw new Error('Behavior validation failed');
          await client.query('COMMIT'); console.log(JSON.stringify({mode:'ALIGN_BEHAVIOR_TEST',searchUpdated:search.rowCount,...check})); return;
        }
        if (refreshReviews) {
          const oldData=await existingDigests(client);
          const before=(await client.query(`SELECT r.id,r.booking_id,r.created_at FROM reviews r JOIN bookings b ON b.id=r.booking_id
            JOIN users u ON u.id=b.user_id WHERE r.id BETWEEN $1 AND $2 AND r.id=b.id AND b.status='COMPLETED'
            AND b.special_request=$3 AND u.email LIKE $4 ORDER BY r.id`,[BASE-110,BASE-1,PREFIX,`${PREFIX}-%@example.invalid`])).rows;
          if(before.length!==110) throw new Error('CONFLICT: synthetic review ownership mismatch');
          for(let i=1;i<=110;i++) {const review=reviewFor(i); await client.query('UPDATE reviews SET rating=$2,comment=$3 WHERE id=$1 AND booking_id=$1',[BASE-i,review.rating,review.comment]);}
          const after=(await client.query('SELECT id,booking_id,created_at FROM reviews WHERE id BETWEEN $1 AND $2 ORDER BY id',[BASE-110,BASE-1])).rows;
          if(JSON.stringify(before)!==JSON.stringify(after)||JSON.stringify(oldData)!==JSON.stringify(await existingDigests(client))) throw new Error('Review relations or other data changed');
          await client.query('COMMIT'); console.log(JSON.stringify({mode:'REFRESH_REVIEWS_TEST',updated:110})); return;
        }
        if (repair) {
          const oldData = await existingDigests(client);
          let repaired = 0;
          for (let i=141;i<=150;i++) {
            const current=(await client.query(`SELECT b.id,b.user_id,d.tour_id,d.departure_date,d.departure_date>current_date+14 future FROM bookings b JOIN users u ON u.id=b.user_id
              JOIN tour_departures d ON d.id=b.tour_departure_id JOIN payments p ON p.booking_id=b.id
              WHERE b.id=$1 AND d.id=$1 AND p.id=$1 AND b.status='PENDING' AND p.status='PENDING'
              AND p.payment_method='SIMULATED' AND b.special_request=$2 AND u.email LIKE $3`,[BASE-i,PREFIX,`${PREFIX}-%@example.invalid`])).rows[0];
            if (!current) throw new Error(`CONFLICT: pending fixture ${i} does not match`);
            if (current.future) continue;
            const free=(await client.query(`SELECT current_date+g.n AS new_date FROM generate_series(30,90) g(n)
              WHERE NOT EXISTS (SELECT 1 FROM tour_departures WHERE tour_id=$1 AND departure_date=current_date+g.n) ORDER BY g.n LIMIT 1`,[current.tour_id])).rows[0];
            if(!free) throw new Error('No future date available for synthetic pending booking');
            await client.query('UPDATE tour_departures SET departure_date=$2 WHERE id=$1',[BASE-i,free.new_date]);
            await client.query('UPDATE bookings SET departure_date_snapshot=$2 WHERE id=$1',[BASE-i,free.new_date]);
            repaired++;
          }
          if (JSON.stringify(oldData)!==JSON.stringify(await existingDigests(client))) throw new Error('Existing data changed');
          await client.query('COMMIT');
          console.log(JSON.stringify({mode:'REPAIR_PENDING_TEST',updated:repaired}));
          return;
        }
        console.log(JSON.stringify({ mode: apply ? 'APPLY_TEST' : 'DRY_RUN', action: 'SKIP', counts: initial }));
        await client.query('ROLLBACK');
        return;
      }
      if (repair || refreshReviews || alignBehavior) throw new Error('No synthetic dataset to update');
      const emailCollision = await client.query('SELECT count(*)::int n FROM users WHERE email LIKE $1', [`${PREFIX}-%@example.invalid`]);
      if (emailCollision.rows[0].n) throw new Error('CONFLICT: synthetic email prefix already exists');
      const oldData = await existingDigests(client);
      const role = (await client.query("SELECT id FROM roles WHERE code='CUSTOMER'")).rows[0];
      const tours = (await client.query(`SELECT t.id,t.title,t.duration_days,t.travel_style,t.destination_id,t.category_id,c.name company_name
        FROM tours t JOIN companies c ON c.id=t.company_id JOIN travel_styles s ON s.code=t.travel_style
        WHERE t.status='PUBLISHED' AND c.status='ACTIVE' AND s.is_active AND t.slug NOT LIKE 'sts-data03-demo-%'
        ORDER BY t.id`)).rows;
      if (!role || tours.length < 2) throw new Error('Not enough active published catalog dependencies');
      const anchor = (await client.query("SELECT date_trunc('month',current_date)::date AS d")).rows[0].d;
      const id = n => BASE - n;
      for (let i = 1; i <= 40; i++) {
        const t = tours[(i - 1) % tours.length];
        const email = `${PREFIX}-${String(i).padStart(2, '0')}@example.invalid`;
        await client.query("INSERT INTO users(id,role_id,email,password_hash,full_name,is_active,created_at,updated_at) VALUES($1,$2,$3,$4,$5,true,$6::date-interval '200 days',$6::date-interval '200 days')", [id(i),role.id,email,'!synthetic-login-disabled!',`Khách mô phỏng DATA-04 ${i}`,anchor]);
        await client.query("INSERT INTO user_preferences(id,user_id,preferred_category_id,preferred_destination_id,budget_min,budget_max,preferred_duration_days,travel_style,created_at,updated_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9::date-interval '190 days',$9::date-interval '190 days')", [id(i),id(i),t.category_id,t.destination_id,500000+(i%4)*500000,5000000+(i%6)*1000000,t.duration_days,t.travel_style,anchor]);
        await client.query("INSERT INTO favorites(id,user_id,tour_id,created_at) VALUES($1,$2,$3,$4::date-interval '185 days')", [id(i),id(i),t.id,anchor]);
      }
      for (let i = 1; i <= 150; i++) {
        const t = tours[(i - 1) % tours.length];
        const user = ((i - 1) % 40) + 1;
        const email = `${PREFIX}-${String(user).padStart(2, '0')}@example.invalid`;
        const state = i <= 120 ? 'COMPLETED' : i <= 140 ? 'CANCELLED' : 'PENDING';
        const desiredOffset = state === 'PENDING' ? Number((await client.query('SELECT current_date - $1::date AS n',[anchor])).rows[0].n) + 1 : -(i + t.duration_days + 3);
        const free = await client.query(`SELECT ($2::int + g.n * $3::int)::int offset_days FROM generate_series(0,$5::int) g(n)
          WHERE NOT EXISTS (SELECT 1 FROM tour_departures WHERE tour_id=$1 AND departure_date=$4::date+($2::int + g.n * $3::int)) ORDER BY g.n LIMIT 1`,
        [t.id,desiredOffset,state === 'PENDING' ? 1 : -1,anchor,state === 'PENDING' ? 6 : 365]);
        if (!free.rows.length) throw new Error('No unoccupied synthetic departure date');
        const offset = free.rows[0].offset_days;
        const price = 800000 + (i % 12) * 175000;
        const guests = 1 + i % 4;
        const when = `( $2::date + $3::int )`;
        await client.query(`INSERT INTO tour_departures(id,tour_id,departure_date,price_per_person,capacity,status,created_at,updated_at)
          VALUES($1,$4,${when},$5,8,$6,${when}-interval '30 days',${when}-interval '1 day')`, [id(i),anchor,offset,t.id,price,state === 'PENDING' ? 'SCHEDULED' : state === 'CANCELLED' ? 'CANCELLED' : 'COMPLETED']);
        await client.query(`INSERT INTO bookings(id,user_id,tour_departure_id,guest_count,unit_price,contact_name,contact_email,special_request,status,confirmed_at,cancelled_at,completed_at,created_at,updated_at,tour_title_snapshot,company_name_snapshot,departure_date_snapshot,duration_days_snapshot,currency_snapshot,snapshot_version)
          VALUES($1,$4,$1,$5,$6,$7,$8,$9,$10::text,CASE WHEN $10::text='COMPLETED' THEN ${when}-interval '6 days' END,CASE WHEN $10::text='CANCELLED' THEN ${when}-interval '4 days' END,CASE WHEN $10::text='COMPLETED' THEN ${when}+($11::int * interval '1 day') END,${when}-interval '7 days',CASE WHEN $10::text='COMPLETED' THEN ${when}+($11::int * interval '1 day') WHEN $10::text='CANCELLED' THEN ${when}-interval '4 days' ELSE ${when}-interval '7 days' END,$12,$13,${when},$11,'VND',1)`, [id(i),anchor,offset,id(user),guests,price,`Khách mô phỏng DATA-04 ${user}`,email,PREFIX,state,t.duration_days,t.title,t.company_name]);
        const paystate = state === 'COMPLETED' ? 'SUCCESS' : state === 'CANCELLED' ? 'CANCELLED' : 'PENDING';
        await client.query(`INSERT INTO payments(id,booking_id,amount,payment_method,status,transaction_reference,paid_at,created_at,updated_at)
          VALUES($1,$1,$4,'SIMULATED',$5::text,$6,CASE WHEN $5::text='SUCCESS' THEN ${when}-interval '6 days' END,${when}-interval '7 days',CASE WHEN $5::text='SUCCESS' THEN ${when}-interval '6 days' WHEN $5::text='CANCELLED' THEN ${when}-interval '4 days' ELSE ${when}-interval '7 days' END)`, [id(i),anchor,offset,price*guests,paystate,paystate === 'SUCCESS' ? `${PREFIX}-${i}` : null]);
        if (i <= 110) {
          const {rating,comment} = reviewFor(i);
          await client.query(`INSERT INTO reviews(id,booking_id,rating,comment,created_at,updated_at) VALUES($1,$1,$4,$5,${when}+($6::int * interval '1 day')+interval '1 hour',${when}+($6::int * interval '1 day')+interval '1 hour')`, [id(i),anchor,offset,rating,comment,t.duration_days]);
        }
        for (let j=0;j<8;j++) {
          const pairBooking = user<=20 ? 120+user : 80+user;
          const action = i===pairBooking && j===1 ? 'UNFAVORITE' : i===pairBooking && j===2 ? 'FAVORITE' : j === 6 ? 'BOOKING_INTENT' : j === 7 ? 'BOOKING' : j === 0 ? 'SEARCH' : 'VIEW';
          const eventTour = action==='SEARCH' ? null : action==='FAVORITE'||action==='UNFAVORITE' ? tours[(user-1)%tours.length].id : t.id;
          await client.query(`INSERT INTO behavior_logs(id,user_id,tour_id,action_type,duration_seconds,metadata,created_at) VALUES($1,$4,$5,$6,$7,$8::jsonb,${when}-interval '8 days'+($9::int * interval '1 hour'))`, [id((i-1)*8+j+1),anchor,offset,id(user),eventTour,action,action==='VIEW' ? 30+j*10 : null,JSON.stringify({ dataset:PREFIX, synthetic:true }),j===7 ? 24 : j]);
        }
      }
      for(let user=1;user<=40;user++) {
        const bookingIndex=user<=20?120+user:80+user;
        await client.query('UPDATE favorites SET created_at=(SELECT created_at FROM behavior_logs WHERE id=$2) WHERE id=$1',[id(user),id((bookingIndex-1)*8+3)]);
      }
      const after = await counts(client);
      if (JSON.stringify(after)!==JSON.stringify(expected)) throw new Error('Post-insert counts mismatch');
      const rerun=await classify(client);
      if(rerun!=='SKIP') throw new Error('Post-insert idempotency check failed');
      const invalid = (await client.query(`SELECT
        (SELECT count(*) FROM bookings b JOIN payments p ON p.booking_id=b.id WHERE b.id BETWEEN $1 AND $2 AND (p.amount<>b.unit_price*b.guest_count OR (b.status='COMPLETED' AND p.status<>'SUCCESS'))) AS payments,
        (SELECT count(*) FROM reviews r JOIN bookings b ON b.id=r.booking_id WHERE r.id BETWEEN $1 AND $2 AND (b.status<>'COMPLETED' OR r.created_at<b.completed_at)) AS reviews,
        (SELECT count(*) FROM tour_departure_availability WHERE tour_departure_id BETWEEN $1 AND $2 AND available_slots<0) AS capacity,
        (SELECT count(*) FROM bookings b JOIN tour_departures d ON d.id=b.tour_departure_id JOIN users u ON u.id=b.user_id WHERE b.id BETWEEN $1 AND $2 AND (b.created_at>now() OR b.created_at<u.created_at OR b.created_at>=d.departure_date OR (b.status='PENDING' AND d.departure_date<=current_date) OR (b.status='COMPLETED' AND b.completed_at>now()))) AS timeline`, [BASE-2000,BASE-1])).rows[0];
      if (Object.values(invalid).some(n => Number(n))) throw new Error('Dataset consistency validation failed');
      if (JSON.stringify(oldData)!==JSON.stringify(await existingDigests(client))) throw new Error('Existing data changed');
      const history = (await client.query('SELECT min(created_at)::date AS first, max(created_at)::date AS last, count(DISTINCT created_at::date)::int AS days FROM bookings WHERE id BETWEEN $1 AND $2', [BASE-2000,BASE-1])).rows[0];
      await convert(client, BASE, PREFIX);
      if (await classify(client) !== 'SKIP_POSITIVE') throw new Error('Positive-ID rerun validation failed');
      await client.query(apply ? 'COMMIT' : 'ROLLBACK');
      console.log(JSON.stringify({ mode:apply?'APPLY_TEST':'DRY_RUN',action:'INSERT',rerun,counts:after,history,invalid,synthetic:true },null,2));
    } catch (e) { await client.query('ROLLBACK'); throw e; }
  } finally { await client.end(); }
}
if (require.main === module) main().catch(e => { console.error(`DATA-04 stopped: ${e.message}`); process.exitCode=1; });
module.exports = { classify };
