require('dotenv').config({ quiet:true });
const assert = require('node:assert/strict');
const { Client } = require('pg');
async function main() {
  const db = 'smart_travel_system_v2_data03_test';
  const c = new Client({host:'127.0.0.1',port:Number(process.env.DB_PORT||5432),user:process.env.DB_USER,password:process.env.DB_PASSWORD,database:db});
  await c.connect();
  try {
    await c.query('BEGIN READ ONLY');
    const identity=(await c.query("SELECT current_database() db, COALESCE(inet_server_addr() <<= inet '127.0.0.0/8',false) server_local, COALESCE(inet_client_addr() <<= inet '127.0.0.0/8',false) client_local")).rows[0];
    assert.equal(identity.db,db); assert.ok(identity.server_local && identity.client_local);
    const errors=(await c.query(`SELECT
      (SELECT count(*) FROM bookings b JOIN tour_departures d ON d.id=b.tour_departure_id JOIN users u ON u.id=b.user_id WHERE b.special_request='sts-data04-synthetic' AND (b.created_at<u.created_at OR b.created_at>now() OR b.created_at>=d.departure_date OR (b.status='PENDING' AND d.departure_date<=current_date) OR (b.status='COMPLETED' AND (b.completed_at<d.departure_date OR b.completed_at>now())) OR b.unit_price<>d.price_per_person)) timeline,
      (SELECT count(*) FROM bookings b JOIN payments p ON p.booking_id=b.id WHERE b.special_request='sts-data04-synthetic' AND (p.amount<>b.unit_price*b.guest_count OR p.payment_method<>'SIMULATED' OR (b.status='COMPLETED' AND p.status<>'SUCCESS') OR (b.status='CANCELLED' AND p.status<>'CANCELLED') OR (b.status='PENDING' AND p.status<>'PENDING'))) payments,
      (SELECT count(*) FROM reviews r JOIN bookings b ON b.id=r.booking_id WHERE b.special_request='sts-data04-synthetic' AND (b.status<>'COMPLETED' OR r.created_at<b.completed_at)) reviews,
      (SELECT count(*) FROM tour_departure_availability a JOIN bookings b ON b.tour_departure_id=a.tour_departure_id WHERE b.special_request='sts-data04-synthetic' AND a.available_slots<0) capacity,
      (SELECT count(*) FROM behavior_logs l JOIN users u ON u.id=l.user_id WHERE u.email LIKE 'sts-data04-synthetic-%@example.invalid' AND (l.created_at<u.created_at OR l.metadata->>'dataset'<>'sts-data04-synthetic')) behavior,
      (SELECT count(*) FROM (SELECT booking_id FROM reviews GROUP BY booking_id HAVING count(*)>1) x) duplicate_reviews,
      (SELECT count(*) FROM (SELECT user_id,tour_id FROM favorites GROUP BY user_id,tour_id HAVING count(*)>1) x) duplicate_favorites`)).rows[0];
    assert.ok(Object.values(errors).every(n=>Number(n)===0),JSON.stringify(errors));
    const distributions=(await c.query(`SELECT
      (SELECT json_object_agg(status,n) FROM (SELECT status,count(*) n FROM bookings WHERE special_request='sts-data04-synthetic' GROUP BY status) x) bookings,
      (SELECT json_object_agg(rating,n) FROM (SELECT r.rating,count(*) n FROM reviews r JOIN bookings b ON b.id=r.booking_id WHERE b.special_request='sts-data04-synthetic' GROUP BY r.rating) x) ratings,
      (SELECT json_object_agg(action_type,n) FROM (SELECT action_type,count(*) n FROM behavior_logs WHERE metadata->>'dataset'='sts-data04-synthetic' GROUP BY action_type) x) events,
      (SELECT json_object_agg(travel_style,n) FROM (SELECT p.travel_style,count(*) n FROM user_preferences p JOIN users u ON u.id=p.user_id WHERE u.email LIKE 'sts-data04-synthetic-%@example.invalid' GROUP BY p.travel_style) x) styles,
      (SELECT count(*) FROM behavior_logs l JOIN users u ON u.id=l.user_id WHERE u.email='sts-data04-synthetic-01@example.invalid') recommendation_signals,
      (SELECT json_build_object('first',min(created_at)::date,'last',max(created_at)::date,'days',count(DISTINCT created_at::date)) FROM bookings WHERE special_request='sts-data04-synthetic') history`)).rows[0];
    assert.ok(Number(distributions.recommendation_signals)>0);
    console.log(JSON.stringify({status:'PASS',identity,errors,distributions},null,2));
    await c.query('ROLLBACK');
  } finally { await c.end(); }
}
main().catch(e=>{console.error(e.message);process.exitCode=1});
