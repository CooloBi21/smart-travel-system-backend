require('dotenv').config({quiet:true});
const assert=require('node:assert/strict');
const {Client}=require('pg');
const jwt=require('jsonwebtoken');
async function main(){
  const base=process.env.STS_DATA05_TEST_API;
  if(!/^http:\/\/127\.0\.0\.1:\d+\/api$/.test(base||'')) throw new Error('Unsafe test API URL');
  const c=new Client({host:'127.0.0.1',port:Number(process.env.DB_PORT||5432),user:process.env.DB_USER,password:process.env.DB_PASSWORD,database:'smart_travel_system_v2_data03_test'});
  await c.connect();
  try {
    await c.query('BEGIN READ ONLY');
    const identity=(await c.query("SELECT current_database() db,coalesce(inet_server_addr() <<= inet '127.0.0.0/8',false) s,coalesce(inet_client_addr() <<= inet '127.0.0.0/8',false) c")).rows[0];
    assert.equal(identity.db,'smart_travel_system_v2_data03_test');assert.ok(identity.s&&identity.c);
    const health=await (await fetch(`${base}/health`)).json();assert.equal(health.database?.name,identity.db);assert.equal(health.database?.status,'up');
    const admin=(await c.query("SELECT u.id FROM users u JOIN roles r ON r.id=u.role_id WHERE r.code='PLATFORM_ADMIN' AND u.is_active LIMIT 1")).rows[0];
    const company=(await c.query("SELECT u.id,c.id company_id FROM users u JOIN roles r ON r.id=u.role_id JOIN companies c ON c.account_user_id=u.id WHERE r.code='COMPANY_ADMIN' AND c.status='ACTIVE' AND u.is_active AND EXISTS(SELECT 1 FROM tours t JOIN tour_departures d ON d.tour_id=t.id JOIN bookings b ON b.tour_departure_id=d.id WHERE t.company_id=c.id) LIMIT 1")).rows[0];
    const customer=(await c.query("SELECT u.id FROM users u JOIN roles r ON r.id=u.role_id WHERE r.code='CUSTOMER' AND u.email LIKE 'sts-data04-synthetic-%@example.invalid' AND u.is_active LIMIT 1")).rows[0];
    if(!admin||!customer||!process.env.JWT_SECRET) {
      const companyRoles=(await c.query('SELECT r.code,u.is_active,c.status,count(*)::int n FROM companies c JOIN users u ON u.id=c.account_user_id JOIN roles r ON r.id=u.role_id GROUP BY r.code,u.is_active,c.status')).rows;
      throw new Error(`Missing test prerequisites: platform=${!!admin}, company=${!!company}, customer=${!!customer}, jwtConfigured=${!!process.env.JWT_SECRET}; companyAccounts=${JSON.stringify(companyRoles)}`);
    }
    const token=id=>jwt.sign({sub:id},process.env.JWT_SECRET,{expiresIn:'2m'});
    const get=(path,id)=>fetch(`${base}${path}`,{headers:id===undefined?{}:{Authorization:`Bearer ${token(id)}`},signal:AbortSignal.timeout(10000)});
    assert.equal((await get('/analytics/platform')).status,401);
    for(const path of ['/analytics/platform','/analytics/company']) assert.equal((await get(path,customer.id)).status,403);
    assert.equal((await get('/analytics/company',admin.id)).status,403);
    if(company) assert.equal((await get('/analytics/platform',company.id)).status,403);
    const p=await get('/analytics/platform',admin.id);assert.equal(p.status,200);const platform=await p.json();
    assert.equal(platform.overview.totalRevenue,null);assert.equal(platform.overview.verifiedRealRevenue,null);
    assert.equal(platform.overview.simulatedPaymentValue,555000000);assert.equal(platform.overview.successfulPaymentsByMethod.SIMULATED.count,120);
    if(company){
      const co=await get('/analytics/company',company.id);assert.equal(co.status,200);const data=await co.json();
      const expected=(await c.query(`SELECT count(*)::int n,coalesce(sum(p.amount),0)::numeric amount FROM payments p
        JOIN bookings b ON b.id=p.booking_id JOIN tour_departures d ON d.id=b.tour_departure_id JOIN tours t ON t.id=d.tour_id
        WHERE t.company_id=$1 AND p.status='SUCCESS' AND p.payment_method='SIMULATED'`,[company.company_id])).rows[0];
      assert.equal(data.overview.totalRevenue,null);assert.equal(data.overview.verifiedRealRevenue,null);
      assert.equal(data.overview.simulatedPaymentCount,expected.n);assert.equal(data.overview.simulatedPaymentValue,Number(expected.amount));
    }
    console.log(JSON.stringify({status:'PASS',platformAndCustomerRbac:'401/403/200',platformSimulatedCount:120,platformSimulatedAmount:555000000,verifiedRealRevenue:null,companyHttp:company?'PASS':'NOT_RUN_NO_ACTIVE_COMPANY_ADMIN'}));
    await c.query('ROLLBACK');
  }finally{await c.end();}
}
main().catch(e=>{console.error(e.message);process.exitCode=1});
