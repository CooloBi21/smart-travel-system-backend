'use strict';
// Read-only local test: actual repository reads, actual service, memory-only run persistence.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {createRequire} = require('node:module');
const target = 'smart_travel_system_v2_data03_test';
const check=(ok,label)=>assert.ok(ok,label);
async function main(){
  check(process.argv.length===3 && process.argv[2]==='--local-readonly','Require --local-readonly');
  const root=process.cwd();
  check(JSON.parse(fs.readFileSync(path.join(root,'package.json'),'utf8')).name==='sts-backend','Run in sts-backend root');
  const req=createRequire(path.join(root,'package.json'));
  const env=req('dotenv').parse(fs.readFileSync(path.join(root,'.env')));
  const get=k=>process.env[k]??env[k];
  req('reflect-metadata');
  const load=rel=>{const f=['dist','dist/src'].map(b=>path.join(root,b,rel)).find(f=>fs.existsSync(f));check(f,'Missing compiled module; build required');return req(f);};
  const {RecommendationRepository}=load('recommendation/repositories/recommendation.repository.js');
  const {RecommendationService}=load('recommendation/recommendation.service.js');
  const {Client}=req('pg');
  const client=new Client({host:'127.0.0.1',port:Number(get('DB_PORT')||5432),user:get('DB_USER'),password:get('DB_PASSWORD'),database:target,ssl:false,connectionTimeoutMillis:5000,options:'-c default_transaction_read_only=on'});
  await client.connect();
  try{
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const identity=(await client.query("SELECT current_database() db,inet_server_addr()='127.0.0.1'::inet server_local,inet_client_addr()='127.0.0.1'::inet client_local,current_setting('transaction_read_only') ro")).rows[0];
    assert.deepEqual(identity,{db:target,server_local:true,client_local:true,ro:'on'});
    let queue=Promise.resolve();
    const db={query:(sql,args)=>{const p=queue.then(()=>client.query(sql,args));queue=p.then(()=>{},()=>{});return p;}};
    const repo=new RecommendationRepository(db);
    const candidates=await repo.getCandidateTours();
    check(candidates.length>=5 && candidates.every(t=>t.status==='PUBLISHED'&&!String(t.slug).startsWith('sts-data03-demo-')),'Candidate catalog');
    const ids=new Set(candidates.map(t=>t.tourId));
    check(ids.size===candidates.length,'Unique candidate IDs');
    const users=(await client.query("SELECT u.id FROM public.users u JOIN public.roles r ON r.id=u.role_id WHERE u.email LIKE 'sts-data04-synthetic-%@example.invalid' AND u.is_active AND r.code='CUSTOMER' ORDER BY u.id")).rows;
    check(users.length===40,'Expected 40 active synthetic customers');
    const cold=(await client.query("SELECT u.id FROM public.users u JOIN public.roles r ON r.id=u.role_id WHERE u.email LIKE 'sts-ai-chatbot-browser@%' AND u.is_active AND r.code='CUSTOMER' AND NOT EXISTS(SELECT 1 FROM public.user_preferences p WHERE p.user_id=u.id) AND NOT EXISTS(SELECT 1 FROM public.favorites f WHERE f.user_id=u.id) AND NOT EXISTS(SELECT 1 FROM public.behavior_logs l WHERE l.user_id=u.id) AND NOT EXISTS(SELECT 1 FROM public.bookings b WHERE b.user_id=u.id) ORDER BY u.id LIMIT 1")).rows[0];
    let captured;
    const adapter={getUserPreferences:repo.getUserPreferences.bind(repo),getCompletedTourHistory:repo.getCompletedTourHistory.bind(repo),getFavoriteTours:repo.getFavoriteTours.bind(repo),getBehaviorSignals:repo.getBehaviorSignals.bind(repo),getCandidateTours:async()=>candidates,createRecommendationRunWithItems:async(run,items)=>{captured={run,items};return 1;}};
    const service=new RecommendationService(adapter);
    function verify(result,userId,eligible,personalized){
      const allowed=new Set(eligible.map(t=>t.tourId));
      check(result.meta.algorithm==='RULE_BASED_HYBRID_FALLBACK','Expected rule-based mode');
      check(result.meta.personalized===personalized,'Personalized flag');
      check(result.meta.embeddingModel===null && result.meta.scoreType==='COMPATIBILITY_SCORE','Metadata');
      check(result.items.length===Math.min(5,eligible.length),'Top 5 size');
      check(new Set(result.items.map(x=>x.tour.tourId)).size===result.items.length,'Duplicate results');
      for(const x of result.items){check(allowed.has(x.tour.tourId),'Ineligible result');check(Number.isFinite(x.breakdown.finalScore)&&x.breakdown.finalScore>=0&&x.breakdown.finalScore<=1,'Invalid score');check(typeof x.reason==='string'&&x.reason.length>0,'Missing explanation');}
      const sorted=[...result.items].sort((a,b)=>b.breakdown.finalScore-a.breakdown.finalScore||b.tour.popularityCount-a.tour.popularityCount||a.tour.tourId-b.tour.tourId);
      assert.deepEqual(result.items.map(x=>x.tour.tourId),sorted.map(x=>x.tour.tourId));
      check(captured.run.userId===userId&&captured.run.algorithmCode===result.meta.algorithm,'Run metadata mismatch');
      assert.deepEqual(captured.items,result.items.map((x,i)=>({tourId:x.tour.tourId,rankPosition:i+1,score:x.breakdown.finalScore,reason:x.reason})));
    }
    const top5=new Set();let excluded=0,withHistory=0;
    for(const {id} of users){
      const p=await service.buildRecommendationProfile(id);
      const eligible=candidates.filter(t=>!p.completedTourIds.includes(t.tourId));
      check(eligible.length>0,'No eligible tours');
      excluded+=candidates.length-eligible.length;withHistory+=Number(p.completedHistory.length>0);
      const result=await service.generateRecommendations(id,5);
      verify(result,id,eligible,true);top5.add(result.items.map(x=>x.tour.tourId).join(','));
    }
    console.log('PASS: full-profile personalization and ranking for 40 synthetic customers');
    console.log(JSON.stringify({customers:users.length,distinctOrderedTop5:top5.size,withHistory,excludedCompletedCandidatePairs:excluded},null,2));
    // Use an actual clean browser account if available, otherwise explicitly simulated empty profile.
    const coldId=cold?.id??-2147483000;
    const empty={...adapter,getUserPreferences:async()=>null,getCompletedTourHistory:async()=>[],getFavoriteTours:async()=>[],getBehaviorSignals:async()=>[]};
    const coldService=new RecommendationService(cold?adapter:empty);
    const coldResult=await coldService.generateRecommendations(coldId,5);
    verify(coldResult,coldId,candidates,false);
    console.log('PASS: cold start',JSON.stringify({source:cold?'actual clean TEST browser account':'simulated empty profile',userId:cold?coldId:null,personalized:coldResult.meta.personalized,top5:coldResult.items.map(x=>({tourId:x.tour.tourId,score:x.breakdown.finalScore,reason:x.reason}))}));
    // Two controlled profiles: same inputs except destination, no histories or favorites.
    const a=candidates[0],b=candidates.find(t=>t.destinationId!==a.destinationId);
    check(b,'Need two distinct destinations');
    for(const t of [a,b]){
      const profile={userId:coldId,preferredCategoryId:null,preferredDestinationId:t.destinationId,budgetMin:0,budgetMax:null,preferredDurationDays:null,travelStyle:null,travelWith:null};
      const s=new RecommendationService({...empty,getUserPreferences:async()=>profile});
      const result=await s.generateRecommendations(coldId,5);
      verify(result,coldId,candidates,true);
      check(result.items[0].tour.destinationId===t.destinationId,'Controlled destination did not rank first');
      console.log('PASS: destination preference changes ranking',JSON.stringify({preferredDestinationId:t.destinationId,topTourId:result.items[0].tour.tourId,topDestination:result.items[0].tour.destinationName}));
    }
    let calls=0;
    const provider={isConfigured:()=>true,getModel:()=> 'test-failure',embed:async()=>{calls++;throw new Error('Synthetic provider failure');}};
    const failingAdapter={...empty,getTourEmbeddingCache:async()=>null,upsertTourEmbeddingCache:async()=>{throw new Error('Unexpected cache write');}};
    const failing=new RecommendationService(failingAdapter,provider);
    const fallback=await failing.generateRecommendations(coldId,5);
    verify(fallback,coldId,candidates,false);
    check(calls===1,'Expected one simulated provider call');
    assert.deepEqual(fallback.items,coldResult.items);
    console.log('PASS: provider error fallback (simulated; no external API)');
    await client.query('ROLLBACK');
    console.log(JSON.stringify({database:target,databaseWrites:0,externalApiRequests:0,persistence:'memory only',candidates:candidates.length},null,2));
    console.log('PASS_RECOMMENDATION_PERSONALIZATION_LOCAL_READONLY');
  }finally{await client.end();}
}
main().catch(e=>{console.error('STOP:',e?.code==='ERR_ASSERTION'?String(e.message).slice(0,500):`${e?.name||'Error'} (details suppressed)`);process.exitCode=1;});
