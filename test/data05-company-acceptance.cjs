require('dotenv').config({quiet:true});
require('reflect-metadata');
const assert=require('node:assert/strict');
const {Client}=require('pg');
const {randomBytes}=require('node:crypto');
const bcrypt=require('bcryptjs');

async function main(){
  const database='smart_travel_system_v2_data03_test';
  process.env.DB_HOST='127.0.0.1';process.env.DB_TARGET_NAME=database;
  process.env.GEMINI_API_KEY='';process.env.OPENAI_API_KEY='';
  const c=new Client({host:'127.0.0.1',port:Number(process.env.DB_PORT||5432),user:process.env.DB_USER,password:process.env.DB_PASSWORD,database});
  await c.connect();
  let app;
  const snapshot=async()=>{
    const r={};
    for(const table of ['users','companies','bookings','payments']){
      r[table]=(await c.query(`SELECT count(*)::int n,md5(coalesce(string_agg(row_to_json(x)::text,',' ORDER BY x.id),'')) digest FROM public.${table} x`)).rows[0];
    }
    return r;
  };
  try{
    const identity=(await c.query("SELECT current_database() db,coalesce(inet_server_addr() <<= inet '127.0.0.0/8',false) server_local,coalesce(inet_client_addr() <<= inet '127.0.0.0/8',false) client_local")).rows[0];
    assert.equal(identity.db,database);assert.ok(identity.server_local&&identity.client_local);
    const baseline=await snapshot();
    await c.query('BEGIN');
    try{
      const company=(await c.query(`SELECT c.id,c.account_user_id FROM companies c JOIN users u ON u.id=c.account_user_id
        WHERE c.status='ACTIVE' AND NOT u.is_active AND EXISTS(SELECT 1 FROM tours t JOIN tour_departures d ON d.tour_id=t.id JOIN bookings b ON b.tour_departure_id=d.id WHERE t.company_id=c.id) ORDER BY c.id LIMIT 1`)).rows[0];
      const other=(await c.query('SELECT id FROM companies WHERE id<>$1 AND status=$2 ORDER BY id LIMIT 1',[company?.id,'ACTIVE'])).rows[0];
      assert.ok(company&&other);
      const email=`data05-company-${randomBytes(10).toString('hex')}@example.invalid`;
      const password=randomBytes(24).toString('hex');
      const passwordHash=await bcrypt.hash(password,10);
      const id=-5050001;
      assert.equal(Number((await c.query('SELECT count(*) n FROM users WHERE id=$1 OR lower(email)=lower($2)',[id,email])).rows[0].n),0);
      await c.query("INSERT INTO users(id,role_id,email,password_hash,full_name,is_active) SELECT $1,id,$2,$3,'DATA05 temporary company fixture',true FROM roles WHERE code='COMPANY_ADMIN'",[id,email,passwordHash]);
      assert.equal((await c.query('UPDATE companies SET account_user_id=$1 WHERE id=$2 AND account_user_id=$3',[id,company.id,company.account_user_id])).rowCount,1);
      const {NestFactory}=require('@nestjs/core');const {ValidationPipe}=require('@nestjs/common');
      const {AppModule}=require('../dist/app.module');const {DatabaseService}=require('../dist/database/database.service');
      app=await NestFactory.create(AppModule,{logger:false});
      const db=app.get(DatabaseService); let queue=Promise.resolve();
      db.query=(sql,args)=>{const result=queue.then(()=>c.query(sql,args));queue=result.then(()=>{},()=>{});return result;};
      app.setGlobalPrefix('api');app.useGlobalPipes(new ValidationPipe({whitelist:true,forbidNonWhitelisted:true,transform:true}));
      await app.listen(0,'127.0.0.1');const base=`http://127.0.0.1:${app.getHttpServer().address().port}/api`;
      const login=await fetch(`${base}/auth/login`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email,password})});
      assert.equal(login.status,200);const auth=await login.json();assert.ok(auth.accessToken);assert.equal(auth.user.roleCode,'COMPANY_ADMIN');
      const get=path=>fetch(`${base}${path}`,{headers:{Authorization:`Bearer ${auth.accessToken}`}});
      assert.equal((await get('/analytics/platform')).status,403);
      const response=await get('/analytics/company');assert.equal(response.status,200);const body=await response.json();
      const expected=(await c.query(`SELECT count(*)::int n,coalesce(sum(p.amount),0)::numeric amount FROM payments p
        JOIN bookings b ON b.id=p.booking_id JOIN tour_departures d ON d.id=b.tour_departure_id JOIN tours t ON t.id=d.tour_id
        WHERE t.company_id=$1 AND p.status='SUCCESS' AND p.payment_method='SIMULATED'`,[company.id])).rows[0];
      assert.equal(body.overview.simulatedPaymentCount,expected.n);assert.equal(body.overview.simulatedPaymentValue,Number(expected.amount));
      assert.equal(body.overview.totalRevenue,null);assert.equal(body.overview.verifiedRealRevenue,null);
      const attempted=await get(`/analytics/company?companyId=${other.id}`);assert.equal(attempted.status,200);
      assert.deepEqual((await attempted.json()).overview,body.overview);
      const otherDetail=await get(`/companies/${other.id}`);assert.ok([403,404].includes(otherDetail.status));
      await app.close();app=null;
      await c.query('ROLLBACK');
      assert.deepEqual(await snapshot(),baseline);
      console.log(JSON.stringify({status:'PASS',login:200,companyAnalytics:200,otherCompanyIdIgnored:true,otherCompanyDenied:otherDetail.status,platform:403,companySimulatedCount:expected.n,companySimulatedAmount:Number(expected.amount),verifiedRealRevenue:null,transaction:'ROLLED_BACK',baseline:'MATCH'}));
    }catch(e){if(app){await app.close();app=null;}await c.query('ROLLBACK');throw e;}
  }finally{if(app)await app.close();await c.end();}
}
main().catch(e=>{console.error(e.message);process.exitCode=1;});
