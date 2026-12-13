'use strict';
// STS SENTIMENT-04B: local TEST database only. No commits. Run from sts-backend.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const TARGET = 'smart_travel_system_v2_data03_test';
const MODEL = 'gemini-3.5-flash-lite';
const VERSION = `gemini:${MODEL}:sts-sentiment-v1`;
const NEG = '[STS-SENTIMENT-TEST] Khách sạn không tốt.';
const POS = '[STS-SENTIMENT-TEST] Tôi không hề thất vọng về chuyến đi này.';
const args = process.argv.slice(2);
const live = args[0] === '--live-rollback';
const check = (v, m) => assert.ok(v, m);
async function main() {
  check(args.length === 1 && (live || args[0] === '--plan'), 'Use --plan or --live-rollback');
  const root = process.cwd();
  const pkg = path.join(root, 'package.json');
  check(JSON.parse(fs.readFileSync(pkg, 'utf8')).name === 'sts-backend', 'Run from sts-backend');
  const req = createRequire(pkg);
  const env = fs.existsSync(path.join(root,'.env')) ? req('dotenv').parse(fs.readFileSync(path.join(root,'.env'))) : {};
  const get = k => process.env[k] ?? env[k];
  const key = process.env.GEMINI_API_KEY?.trim();
  if (live) check(key, 'Missing GEMINI_API_KEY in current terminal');
  req('reflect-metadata');
  const dist = ['dist','dist/src'].map(d=>path.join(root,d)).find(d=>fs.existsSync(path.join(d,'ai/gemini-sentiment.service.js')));
  check(dist, 'Build backend first');
  const {GeminiSentimentService} = req(path.join(dist,'ai/gemini-sentiment.service.js'));
  const {AiService} = req(path.join(dist,'ai/ai.service.js'));
  const {RuleBasedAiProvider} = req(path.join(dist,'ai/providers/rule-based-ai.provider.js'));
  const {ReviewsService} = req(path.join(dist,'reviews/reviews.service.js'));
  const {ReviewsRepository} = req(path.join(dist,'reviews/repositories/reviews.repository.js'));
  const port = Number(get('DB_PORT') || 5432);
  check(Number.isInteger(port) && port > 0 && port <= 65535, 'Invalid local DB port');
  const {Client} = req('pg');
  const c = new Client({host:'127.0.0.1',port,user:get('DB_USER'),password:get('DB_PASSWORD'),database:TARGET,ssl:false,connectionTimeoutMillis:5000,options:'-c default_transaction_read_only=on -c statement_timeout=10000 -c lock_timeout=3000 -c idle_in_transaction_session_timeout=30000'});
  let inTx=false, fixture, reviewId, calls=0, success=false;
  const identity=async ro=>{
    const row=(await c.query(`SELECT current_database() db, inet_server_addr()='127.0.0.1'::inet server_local, inet_client_addr()='127.0.0.1'::inet client_local, current_setting('transaction_read_only') ro`)).rows[0];
    assert.deepEqual(row,{db:TARGET,server_local:true,client_local:true,ro});
  };
  const selectFixture=async lock=> (await c.query(`SELECT b.id AS "bookingId", b.user_id AS "userId", t.company_id AS "companyId" FROM public.bookings b JOIN public.users u ON u.id=b.user_id JOIN public.roles ro ON ro.id=u.role_id JOIN public.tour_departures d ON d.id=b.tour_departure_id JOIN public.tours t ON t.id=d.tour_id WHERE b.status='COMPLETED' AND b.special_request='sts-data04-synthetic' AND u.email LIKE 'sts-data04-synthetic-%@example.invalid' AND u.is_active AND ro.code='CUSTOMER' AND b.id>0 AND u.id>0 AND EXISTS(SELECT 1 FROM public.payments p WHERE p.booking_id=b.id AND p.status='SUCCESS' AND p.payment_method='SIMULATED') AND NOT EXISTS(SELECT 1 FROM public.reviews r WHERE r.booking_id=b.id) ORDER BY b.id LIMIT 1 ${lock?'FOR UPDATE OF b':''}`)).rows[0];
  await c.connect();
  try {
    await c.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY'); inTx=true;
    await identity('on');
    fixture=await selectFixture(false);
    check(fixture,'No eligible unreviewed DATA04 completed synthetic booking');
    await c.query('ROLLBACK'); inTx=false;
    console.log(JSON.stringify({database:TARGET,fixture,maxExternalRequests:live?2:0,mode:live?'ROLLBACK_ONLY':'READ_ONLY_PLAN'}));
    if (!live) { console.log('PASS_SENTIMENT_POSTGRES_PLAN_NO_API'); return; }
    await c.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ WRITE'); inTx=true;
    await identity('off');
    const selected=await selectFixture(true); assert.deepEqual(selected,fixture,'Fixture changed; run plan again');
    const repo = new ReviewsRepository({query:(sql,params)=>c.query(sql,params)});
    // Booking lookup adapter is intentionally restricted to this verified synthetic booking.
    const bookings = {findById:async id=>id!==fixture.bookingId?null:(await c.query('SELECT user_id AS "userId", status FROM public.bookings WHERE id=$1',[id])).rows[0]??null};
    const config={NODE_ENV:'test',GEMINI_SENTIMENT_LOCAL_TEST_ENABLED:'true',GEMINI_SENTIMENT_MODEL:MODEL,GEMINI_API_KEY:key};
    const gemini = new GeminiSentimentService({get:k=>config[k]});
    const classify=gemini.classify.bind(gemini);
    const svc = new ReviewsService(repo,bookings,new AiService(new RuleBasedAiProvider()),{classify:async text=>{
      check((text===NEG || text===POS) && calls<2,'Unexpected classification input'); calls++; return classify(text);
    }});
    const verify=async (r,comment,rating,label)=>{
      check(r && r.id>0,'Missing review');
      check(r.comment===comment && r.rating===rating && r.bookingId===fixture.bookingId,'Review mismatch');
      check(r.sentimentModelVersion===VERSION, 'Gemini unavailable or fell back; live integration not accepted');
      check(r.sentimentLabel===label && r.sentimentConfidence===null,'Unexpected label or confidence');
      check(r.sentimentAnalyzedAt instanceof Date && Number.isFinite(r.sentimentAnalyzedAt.getTime()),'Missing analyzed timestamp');
      const saved=(await c.query('SELECT rating,comment,sentiment_label,sentiment_confidence,sentiment_model_version,sentiment_analyzed_at FROM public.reviews WHERE id=$1 AND booking_id=$2',[r.id,fixture.bookingId])).rows[0];
      check(saved && saved.rating===rating && saved.comment===comment && saved.sentiment_label===label && saved.sentiment_confidence===null && saved.sentiment_model_version===VERSION && saved.sentiment_analyzed_at instanceof Date,'DB metadata mismatch');
      const owned=await repo.findByIdAndUserId(r.id,fixture.userId);
      check(owned?.sentimentLabel===label && owned.sentimentModelVersion===VERSION,'Customer repository read mismatch');
      check(await repo.findByIdAndUserId(r.id,0)===null,'Ownership query failed');
      const company=(await repo.findByCompanyId(fixture.companyId)).find(x=>x.id===r.id);
      check(company?.sentimentLabel===label && company.sentimentConfidence===null,'Company repository read mismatch');
      console.log(JSON.stringify({reviewId:r.id,rating,label,confidence:null,modelVersion:VERSION,dbReadback:'PASS',customerRead:'PASS',companyRead:'PASS'}));
    };
    const a=await svc.createReview(fixture.userId,{bookingId:fixture.bookingId,rating:5,comment:NEG});
    reviewId=a?.id;
    await verify(a,NEG,5,'NEGATIVE');
    const b=await svc.updateReview(fixture.userId,reviewId,{rating:1,comment:POS});
    check(b.id===reviewId,'Review ID changed on edit');
    await verify(b,POS,1,'POSITIVE');
    check(calls===2,'Unexpected classify count');
    success=true;
  } finally {
    try {
      if (inTx) { await c.query('ROLLBACK'); inTx=false; console.log('ROLLBACK executed'); }
      if (live && fixture) {
        await c.query('BEGIN READ ONLY'); inTx=true; await identity('on');
        const remaining=(await c.query('SELECT count(*)::int n FROM public.reviews WHERE booking_id=$1 OR id=$2',[fixture.bookingId,reviewId??null])).rows[0].n;
        check(remaining===0,'Review exists after rollback; inspect TEST fixture (no automatic cleanup)');
        await c.query('ROLLBACK'); inTx=false;
        console.log(JSON.stringify({rollbackVerified:true,remainingFixtureReviews:remaining,classifyAttempts:calls,sequenceMayAdvance:true}));
      }
    } finally { if(inTx) await c.query('ROLLBACK').catch(()=>{}); await c.end(); }
  }
  if(success) console.log('PASS_SENTIMENT_POSTGRES_LIVE_ROLLBACK');
}
main().catch(e=>{console.error('STOP:',e?.code==='ERR_ASSERTION'?e.message.split('\n')[0]:`${e?.name||'Error'} (${e?.code||'details suppressed'})`);process.exitCode=1;});
