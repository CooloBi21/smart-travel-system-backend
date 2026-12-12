require('dotenv').config({quiet:true});
const assert=require('node:assert/strict');
const {Client}=require('pg');
const jwt=require('jsonwebtoken');
const net=require('node:net');
const {spawn}=require('node:child_process');
async function freePort(){return new Promise((resolve,reject)=>{const s=net.createServer();s.on('error',reject);s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>resolve(p));});});}
async function main(){
  const db='smart_travel_system_v2_data03_test';
  const c=new Client({host:'127.0.0.1',port:Number(process.env.DB_PORT||5432),user:process.env.DB_USER,password:process.env.DB_PASSWORD,database:db});
  await c.connect();
  let server, user, tour, before=[], beforeAll=[], beforeRuns=[], fixtureUser, fixtureDeparture;
  try{
    const identity=(await c.query("SELECT current_database() db,coalesce(inet_server_addr() <<= inet '127.0.0.0/8',false) server_local,coalesce(inet_client_addr() <<= inet '127.0.0.0/8',false) client_local")).rows[0];
    assert.equal(identity.db,db);assert.ok(identity.server_local&&identity.client_local);
    user=(await c.query("SELECT id FROM users WHERE email='sts-data04-synthetic-01@example.invalid' AND is_active")).rows[0];assert.ok(user);
    tour=(await c.query("SELECT t.id FROM tours t JOIN companies c ON c.id=t.company_id WHERE t.status='PUBLISHED' AND c.status='ACTIVE' AND NOT EXISTS(SELECT 1 FROM favorites f WHERE f.user_id=$1 AND f.tour_id=t.id) ORDER BY t.id LIMIT 1",[user.id])).rows[0];assert.ok(tour);
    before=(await c.query('SELECT id FROM behavior_logs WHERE user_id=$1 AND tour_id=$2',[user.id,tour.id])).rows.map(r=>String(r.id));
    beforeAll=(await c.query('SELECT id FROM behavior_logs WHERE user_id=$1',[user.id])).rows.map(r=>String(r.id));
    beforeRuns=(await c.query('SELECT id FROM recommendation_runs WHERE user_id=$1',[user.id])).rows.map(r=>String(r.id));
    fixtureUser=(await c.query("INSERT INTO users(role_id,email,password_hash,full_name,is_active) SELECT id,$1,'!disabled!','DATA04 API fixture',true FROM roles WHERE code='CUSTOMER' RETURNING id",[`data04-api-${Date.now()}@example.invalid`])).rows[0];
    fixtureDeparture=(await c.query(`INSERT INTO tour_departures(tour_id,departure_date,price_per_person,capacity,status)
      SELECT $1,current_date+g.n,1000000,3,'SCHEDULED' FROM generate_series(30,90) g(n)
      WHERE NOT EXISTS(SELECT 1 FROM tour_departures WHERE tour_id=$1 AND departure_date=current_date+g.n) LIMIT 1 RETURNING id`,[tour.id])).rows[0];
    assert.ok(fixtureUser&&fixtureDeparture);
    if(!process.env.JWT_SECRET) throw new Error('JWT secret not configured');
    const supplied=process.env.STS_DATA04_TEST_API;
    if(supplied && !/^http:\/\/127\.0\.0\.1:\d+\/api$/.test(supplied)) throw new Error('Unsafe test API URL');
    const port=supplied?null:await freePort();
    if(!supplied) server=spawn(process.execPath,['dist/main.js'],{env:{...process.env,DB_HOST:'127.0.0.1',DB_TARGET_NAME:db,PORT:String(port),GEMINI_API_KEY:'',OPENAI_API_KEY:''},stdio:'ignore',windowsHide:true});
    const base=supplied||`http://127.0.0.1:${port}/api`;
    let ready=false;
    for(let i=0;i<60;i++){try{const h=await fetch(`${base}/health`,{signal:AbortSignal.timeout(1000)});const j=await h.json();if(j.database?.name===db&&j.database?.status==='up'){ready=true;break;}}catch{} await new Promise(r=>setTimeout(r,500));}
    assert.ok(ready,'test backend did not become ready on the test database');
    const token=jwt.sign({sub:user.id},process.env.JWT_SECRET,{expiresIn:'2m'});
    const request=method=>fetch(`${base}/favorites/${tour.id}`,{method,headers:{Authorization:`Bearer ${token}`},signal:AbortSignal.timeout(10000)});
    for(const method of ['POST','POST','DELETE','DELETE']){const response=await request(method);assert.ok(response.ok,`${method}: HTTP ${response.status}`);}
    const logs=(await c.query('SELECT id,action_type FROM behavior_logs WHERE user_id=$1 AND tour_id=$2 ORDER BY id',[user.id,tour.id])).rows.filter(r=>!before.includes(String(r.id)));
    assert.deepEqual(logs.map(r=>r.action_type),['FAVORITE','UNFAVORITE']);
    const event=(body,auth=token)=>fetch(`${base}/behavior`,{method:'POST',headers:{Authorization:`Bearer ${auth}`,'Content-Type':'application/json'},body:JSON.stringify(body)});
    assert.equal((await fetch(`${base}/behavior`,{method:'POST',headers:{'Content-Type':'application/json'},body:'{"action":"SEARCH"}'})).status,401);
    for(const body of [{action:'SEARCH'},{action:'VIEW',tourId:tour.id}]) assert.ok((await event(body)).ok);
    assert.equal((await event({action:'BOOKING',tourId:tour.id})).status,400);
    const recent=(await c.query('SELECT id,action_type,tour_id,metadata FROM behavior_logs WHERE user_id=$1 ORDER BY id',[user.id])).rows.filter(r=>!beforeAll.includes(String(r.id)));
    assert.deepEqual(recent.map(r=>r.action_type),['FAVORITE','UNFAVORITE','SEARCH','VIEW']);
    assert.ok(recent.every(r=>Object.keys(r.metadata).length===0));
    const rec=await fetch(`${base}/recommendations?limit=3`,{headers:{Authorization:`Bearer ${token}`},signal:AbortSignal.timeout(15000)});
    assert.ok(rec.ok,`recommendations: HTTP ${rec.status}`); const recommendation=await rec.json();
    assert.ok(Array.isArray(recommendation.items) && recommendation.items.length>0);
    assert.ok(recommendation.meta?.candidateCount>0 && recommendation.meta?.personalized);
    assert.ok(recommendation.items.every(item=>Number.isFinite(Number(item.breakdown?.finalScore))));
    const bookingToken=jwt.sign({sub:fixtureUser.id},process.env.JWT_SECRET,{expiresIn:'2m'});
    const book=guestCount=>fetch(`${base}/bookings`,{method:'POST',headers:{Authorization:`Bearer ${bookingToken}`,'Content-Type':'application/json'},body:JSON.stringify({tourDepartureId:fixtureDeparture.id,guestCount,contactName:'DATA04 fixture',contactEmail:'data04-api@example.invalid',contactPhone:'0912345678'})});
    assert.equal((await book(10)).status,409);
    assert.equal(Number((await c.query("SELECT count(*) n FROM behavior_logs WHERE user_id=$1 AND action_type='BOOKING'",[fixtureUser.id])).rows[0].n),0);
    const successful=await book(1);assert.ok(successful.ok,`booking: HTTP ${successful.status}`);
    assert.equal(Number((await c.query("SELECT count(*) n FROM behavior_logs WHERE user_id=$1 AND tour_id=$2 AND action_type='BOOKING'",[fixtureUser.id,tour.id])).rows[0].n),1);
    console.log('PASS HTTP JWT VIEW SEARCH BOOKING, failed booking, favorites and recommendation');
  }finally{
    if(server){server.kill(); await new Promise(resolve=>{if(server.exitCode!==null)return resolve();server.once('exit',resolve);setTimeout(resolve,3000);});}
    if(user&&tour){
      const rows=(await c.query('SELECT id FROM behavior_logs WHERE user_id=$1',[user.id])).rows.filter(r=>!beforeAll.includes(String(r.id)));
      if(rows.length) await c.query('DELETE FROM behavior_logs WHERE id=ANY($1::bigint[])',[rows.map(r=>r.id)]);
      await c.query('DELETE FROM favorites WHERE user_id=$1 AND tour_id=$2',[user.id,tour.id]);
      const runs=(await c.query('SELECT id FROM recommendation_runs WHERE user_id=$1',[user.id])).rows.filter(r=>!beforeRuns.includes(String(r.id)));
      if(runs.length) await c.query('DELETE FROM recommendation_runs WHERE id=ANY($1::bigint[])',[runs.map(r=>r.id)]);
    }
    if(fixtureUser){await c.query('DELETE FROM behavior_logs WHERE user_id=$1',[fixtureUser.id]);await c.query('DELETE FROM bookings WHERE user_id=$1',[fixtureUser.id]);}
    if(fixtureDeparture) await c.query('DELETE FROM tour_departures WHERE id=$1',[fixtureDeparture.id]);
    if(fixtureUser) await c.query('DELETE FROM users WHERE id=$1',[fixtureUser.id]);
    await c.end();
  }
}
main().catch(e=>{console.error(e.message);process.exitCode=1});
