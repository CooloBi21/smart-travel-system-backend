require('dotenv').config({quiet:true});
const assert=require('node:assert/strict');
const {Client}=require('pg');
async function main(){
  const c=new Client({host:'127.0.0.1',port:Number(process.env.DB_PORT||5432),user:process.env.DB_USER,password:process.env.DB_PASSWORD,database:'smart_travel_system_v2_data03_test'});
  await c.connect();
  try{
    await c.query('BEGIN READ ONLY');
    const id=(await c.query("SELECT current_database() db,coalesce(inet_server_addr() <<= inet '127.0.0.0/8',false) s,coalesce(inet_client_addr() <<= inet '127.0.0.0/8',false) c")).rows[0];
    assert.equal(id.db,'smart_travel_system_v2_data03_test');assert.ok(id.s&&id.c);
    const result=(await c.query(`WITH days AS (SELECT d::date AS booking_day FROM generate_series('2026-07-01'::date,'2026-12-06'::date,interval '1 day') d),
      demand AS (SELECT (b.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date AS booking_day,count(*) n,count(*) FILTER(WHERE status='COMPLETED') completed,
        count(*) FILTER(WHERE status='CANCELLED') cancelled,count(*) FILTER(WHERE status='PENDING') pending
        FROM bookings b JOIN users u ON u.id=b.user_id WHERE true
        AND b.special_request='sts-data04-synthetic' AND u.email LIKE 'sts-data04-synthetic-%@example.invalid' GROUP BY (b.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date),
      daily AS (SELECT days.booking_day,coalesce(demand.n,0) n,coalesce(demand.completed,0) completed,coalesce(demand.cancelled,0) cancelled,coalesce(demand.pending,0) pending FROM days LEFT JOIN demand USING(booking_day))
      SELECT count(*)::int days,count(*) FILTER(WHERE n=0)::int zero_days,sum(n)::int bookings,sum(completed)::int completed,sum(cancelled)::int cancelled,sum(pending)::int pending FROM daily`)).rows[0];
    const source=(await c.query("SELECT count(*)::int n FROM bookings b JOIN users u ON u.id=b.user_id WHERE b.special_request='sts-data04-synthetic' AND u.email LIKE 'sts-data04-synthetic-%@example.invalid'")).rows[0];
    const reviews=(await c.query("SELECT count(*)::int n,count(DISTINCT r.comment)::int distinct_comments,count(*) FILTER(WHERE r.rating>=4)::int positive,count(*) FILTER(WHERE r.rating=3)::int neutral,count(*) FILTER(WHERE r.rating<=2)::int negative FROM reviews r JOIN bookings b ON b.id=r.booking_id JOIN users u ON u.id=b.user_id WHERE b.special_request='sts-data04-synthetic' AND u.email LIKE 'sts-data04-synthetic-%@example.invalid'")).rows[0];
    assert.equal(result.days,159);assert.equal(result.bookings,source.n);assert.equal(source.n,150);
    assert.deepEqual(reviews,{n:110,distinct_comments:110,positive:66,neutral:22,negative:22});
    console.log(JSON.stringify({status:'PASS',simulatedCoverage:'2026-07-01 through 2026-12-06',demandDefinition:'booking creation date; includes all statuses',daily:result,reviews},null,2));
    await c.query('ROLLBACK');
  } finally{await c.end();}
}
main().catch(e=>{console.error(e.message);process.exitCode=1});
