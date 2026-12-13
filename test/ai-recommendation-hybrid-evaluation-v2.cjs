'use strict';
// STS prototype evaluation: retrospective masked synthetic favorite retrieval.
// Mask target history (including reviews), favorites and behavior; omit current preferences
// and global popularity to limit leakage. Current catalog is not a historical snapshot.
// No historical backtest, no database writes, no raw customer text sent to Gemini.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const {createRequire} = require('node:module');
const K = [3,5,10];
function metrics(ids, targets, k) {
  const top = ids.slice(0,k);
  const hits = top.filter(id=>targets.has(id)).length;
  const dcg = top.reduce((s,id,i)=>s+(targets.has(id)?1/Math.log2(i+2):0),0);
  const ideal = Array.from({length:Math.min(k,targets.size)},(_,i)=>1/Math.log2(i+2)).reduce((a,b)=>a+b,0);
  return {precision:hits/k,recall:hits/targets.size,hitRate:Number(hits>0),ndcg:dcg/ideal};
}
function maskedProfile(id,history,favorites,behavior,candidates){
  const allowed=new Set(candidates.map(t=>t.tourId));
  const historyIds=new Set(history.map(h=>h.tourId));
  const targets=new Set(favorites.map(f=>f.tourId).filter(t=>allowed.has(t)&&historyIds.has(t)));
  const maskedHistory=history.filter(h=>!targets.has(h.tourId));
  const completed=new Set(maskedHistory.filter(h=>h.bookingStatus==='COMPLETED').map(h=>h.tourId));
  return {id,prefs:null,history:maskedHistory,favorites:favorites.filter(f=>!targets.has(f.tourId)),behavior:behavior.filter(b=>!targets.has(b.tourId)),targets,completed};
}
function selfTest(){
  assert.deepEqual(metrics([1,2,3],new Set([1]),3),{precision:1/3,recall:1,hitRate:1,ndcg:1});
  assert.deepEqual(metrics([1,2,3],new Set([4]),3),{precision:0,recall:0,hitRate:0,ndcg:0});
  assert.ok(Math.abs(metrics([1,2,3],new Set([2]),3).ndcg-1/Math.log2(3))<1e-12);
  assert.equal(metrics([1,2],new Set([1,2,3]),3).recall,2/3);
  const p=maskedProfile(1,[{tourId:1,bookingStatus:'COMPLETED',reviewRating:5},{tourId:1,bookingStatus:'CONFIRMED'},{tourId:2,bookingStatus:'COMPLETED'}],[{tourId:1},{tourId:3}],[{tourId:1},{tourId:2},{tourId:null}],[{tourId:1},{tourId:2},{tourId:3}]);
  assert.deepEqual([...p.targets],[1]); assert.deepEqual([...p.completed],[2]);
  assert.deepEqual(p.history.map(x=>x.tourId),[2]);assert.deepEqual(p.favorites.map(x=>x.tourId),[3]);assert.deepEqual(p.behavior.map(x=>x.tourId),[2,null]);assert.equal(p.prefs,null);
  assert.equal(maskedProfile(2,[],[{tourId:1}],[],[{tourId:1}]).targets.size,0);
  assert.equal(maskedProfile(2,[{tourId:1,bookingStatus:'COMPLETED'}],[{tourId:1}],[],[{tourId:2}]).targets.size,0);
}
async function main(){
  selfTest();
  if(process.argv[2]==='--self-test'){console.log('PASS: metric and target-masking self-tests');return;}
  const plan=process.argv[2]==='--plan';
  assert.ok(plan||process.argv[2]==='--live-synthetic','Explicit --plan or --live-synthetic required');
  const root=process.cwd();
  assert.equal(JSON.parse(fs.readFileSync(path.join(root,'package.json'),'utf8')).name,'sts-backend');
  const req=createRequire(path.join(root,'package.json'));
  const key=process.env.GEMINI_API_KEY?.trim();
  if(!plan)assert.ok(key,'Missing session GEMINI_API_KEY');
  const env=req('dotenv').parse(fs.readFileSync(path.join(root,'.env')));
  const get=k=>process.env[k]??env[k];
  req('reflect-metadata');
  const load=rel=>{const f=['dist','dist/src'].map(b=>path.join(root,b,rel)).find(f=>fs.existsSync(f));assert.ok(f,'Compiled module missing: '+rel);return req(f);};
  const {RecommendationRepository}=load('recommendation/repositories/recommendation.repository.js');
  const {RecommendationService}=load('recommendation/recommendation.service.js');
  const {GeminiEmbeddingsService}=load('ai/gemini-embeddings.service.js');
  const {EmbeddingProviderService}=load('ai/embedding-provider.service.js');
  const {Client}=req('pg');
  const target='smart_travel_system_v2_data03_test';
  const c=new Client({host:'127.0.0.1',port:Number(get('DB_PORT')||5432),user:get('DB_USER'),password:get('DB_PASSWORD'),database:target,ssl:false,connectionTimeoutMillis:5000,options:'-c default_transaction_read_only=on'});
  let candidates, profiles=[];
  const skipped={noEligibleFavorite:0,insufficientCandidates:0};
  await c.connect();
  try{
    await c.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const identity=(await c.query(`SELECT current_database() db,inet_server_addr()='127.0.0.1'::inet server_local,inet_client_addr()='127.0.0.1'::inet client_local,current_setting('transaction_read_only') ro`)).rows[0];
    assert.equal(identity.db,target);assert.equal(identity.server_local,true);assert.equal(identity.client_local,true);assert.equal(identity.ro,'on');
    let queue=Promise.resolve();
    const db={query:(sql,args)=>{const p=queue.then(()=>c.query(sql,args));queue=p.then(()=>{},()=>{});return p;}};
    const repo=new RecommendationRepository(db);
    candidates=await repo.getCandidateTours();
    assert.ok(candidates.length>0&&candidates.length<=50,'Unexpected candidate count');
    assert.equal(new Set(candidates.map(t=>t.tourId)).size,candidates.length);
    assert.ok(candidates.every(t=>t.status==='PUBLISHED'&&!String(t.slug).startsWith('sts-data03-demo-')),'Unexpected candidate');
    const users=(await c.query(`SELECT u.id FROM public.users u JOIN public.roles r ON r.id=u.role_id WHERE u.email LIKE 'sts-data04-synthetic-%@example.invalid' AND u.is_active AND r.code='CUSTOMER' ORDER BY u.id`)).rows;
    assert.equal(users.length,40,'Expected 40 active synthetic customers');
    candidates=candidates.map(t=>({...t,popularityCount:0}));
    for(const {id} of users){
      const history=await repo.getCompletedTourHistory(id),favorites=await repo.getFavoriteTours(id),behavior=await repo.getBehaviorSignals(id);
      const p=maskedProfile(id,history,favorites,behavior,candidates);
      if(!p.targets.size){skipped.noEligibleFavorite++;continue;}
      if(candidates.filter(t=>!p.completed.has(t.tourId)).length<Math.min(...K)){skipped.insufficientCandidates++;continue;}
      for(const target of p.targets){
        assert.ok(!p.completed.has(target)&&!p.history.some(x=>x.tourId===target)&&!p.favorites.some(x=>x.tourId===target)&&!p.behavior.some(x=>x.tourId===target),'Target masking failed');
      }
      profiles.push(p);
    }
    await c.query('ROLLBACK');
  }finally{await c.end();}
  console.log('PASS: LOCAL TEST read-only snapshot; database connection closed');
  const cohortByK=Object.fromEntries(K.map(k=>[k,profiles.filter(p=>candidates.filter(t=>!p.completed.has(t.tourId)).length>=k).length]));
  console.log(JSON.stringify({evaluation:'RETROSPECTIVE_MASKED_SYNTHETIC_FAVORITES',syntheticCustomers:40,candidates:candidates.length,evaluable:profiles.length,labels:profiles.reduce((n,p)=>n+p.targets.size,0),skipped,cohortByK,requestUpperBound:candidates.length+profiles.length,masked:['target history/reviews','target favorites','target behavior','all current preferences','global popularity'],databaseWrites:0},null,2));
  assert.ok(profiles.length>0,'No evaluable synthetic favorite labels');
  if(plan){console.log('PASS_HYBRID_EVALUATION_PLAN_NO_API');return;}
  const settings={GEMINI_API_KEY:key,AI_EMBEDDING_PROVIDER:'gemini',GEMINI_EMBEDDING_MODEL:'gemini-embedding-001',GEMINI_EMBEDDING_TIMEOUT_MS:'15000'};
  const config={get:k=>settings[k]};
  const real=new EmbeddingProviderService(config,undefined,new GeminiEmbeddingsService(config));
  assert.equal(real.getModel(),'gemini:gemini-embedding-001:d768:retrieval-v1');
  let requests=0,documentRequests=0,queryRequests=0;
  const limit=candidates.length+profiles.length;
  const provider={isConfigured:()=>real.isConfigured(),getModel:()=>real.getModel(),embed:async(inputs,task)=>{
    const embeddings=[];
    for(const text of inputs){
      assert.ok(requests<limit,'Request cap exceeded');requests++;
      if(task==='RETRIEVAL_DOCUMENT')documentRequests++;else if(task==='RETRIEVAL_QUERY')queryRequests++;else throw new Error('Unexpected embedding task');
      const result=await real.embed([text],task);
      assert.equal(result.model,real.getModel());assert.equal(result.embeddings.length,1);
      const v=result.embeddings[0];assert.ok(v.length===768&&v.every(Number.isFinite)&&Math.hypot(...v)>0,'Invalid embedding');embeddings.push(v);
    }
    return {embeddings,model:real.getModel()};
  }};
  // Real service; snapshot reads and memory-only persistence adapter.
  const byId=new Map(profiles.map(p=>[p.id,p]));
  const cache=new Map();let captured;
  const adapter={
    getUserPreferences:async id=>byId.get(id).prefs,
    getCompletedTourHistory:async id=>byId.get(id).history,
    getFavoriteTours:async id=>byId.get(id).favorites,
    getBehaviorSignals:async id=>byId.get(id).behavior,
    getCandidateTours:async()=>candidates,
    getTourEmbeddingCache:async(id,model,hash)=>cache.get(JSON.stringify([id,model,hash]))??null,
    upsertTourEmbeddingCache:async(id,model,hash,v)=>{cache.set(JSON.stringify([id,model,hash]),v);},
    createRecommendationRunWithItems:async(run,items)=>{captured={run,items};return 1;}
  };
  const baseline=new RecommendationService(adapter);
  const hybrid=new RecommendationService(adapter,provider);
  const sums={rule:{},hybrid:{}};
  for(const mode of Object.keys(sums))for(const k of K)sums[mode][k]={precision:0,recall:0,hitRate:0,ndcg:0};
  let changedTop5=0,better=0,worse=0,tied=0;
  const start=Date.now();
  for(const [i,p] of profiles.entries()){
    const eligible=candidates.filter(t=>!p.completed.has(t.tourId));
    const rule=await baseline.generateRecommendations(p.id,eligible.length);
    assert.equal(rule.meta.algorithm,'RULE_BASED_HYBRID_FALLBACK');
    const ai=await hybrid.generateRecommendations(p.id,eligible.length);
    assert.equal(ai.meta.algorithm,'AI_EMBEDDING_HYBRID','Hybrid fallback; stop, do not report partial metrics');
    assert.equal(ai.meta.embeddingModel,real.getModel());assert.equal(captured.run.algorithmCode,ai.meta.algorithm);
    const r=rule.items.map(x=>x.tour.tourId), h=ai.items.map(x=>x.tour.tourId);
    const ids=eligible.map(x=>x.tourId).sort((a,b)=>a-b);
    for(const list of [r,h])assert.deepEqual([...list].sort((a,b)=>a-b),ids);
    const rmap=new Map(rule.items.map(x=>[x.tour.tourId,x.breakdown.finalScore]));
    for(const x of ai.items){const b=x.breakdown;assert.ok(Number.isFinite(b.semantic)&&b.semantic>=0&&b.semantic<=1);assert.equal(b.ruleBasedScore,rmap.get(x.tour.tourId));assert.ok(Number.isFinite(b.finalScore)&&b.finalScore>=0&&b.finalScore<=1);const expected=.8*b.ruleBasedScore+.2*b.semantic*(.5+.25*(b.budget+b.duration));assert.ok(Math.abs(expected-b.finalScore)<=1.1e-6,'Hybrid formula mismatch');}
    if(eligible.length>=5){
      if(r.slice(0,5).join(',')!==h.slice(0,5).join(','))changedTop5++;
      const delta=metrics(h,p.targets,5).ndcg-metrics(r,p.targets,5).ndcg;
      if(delta>1e-12)better++;else if(delta< -1e-12)worse++;else tied++;
    }
    for(const [mode,list] of [['rule',r],['hybrid',h]])for(const k of K){if(eligible.length<k)continue;const m=metrics(list,p.targets,k);for(const field of Object.keys(m))sums[mode][k][field]+=m[field];}
    if((i+1)%5===0||i+1===profiles.length)console.log(`Evaluated ${i+1}/${profiles.length}; Gemini requests ${requests}/${limit}`);
  }
  for(const mode of Object.keys(sums))for(const k of K)for(const field of Object.keys(sums[mode][k]))sums[mode][k][field]=cohortByK[k] ? Number((sums[mode][k][field]/cohortByK[k]).toFixed(6)) : null;
  console.log(JSON.stringify({evaluation:'RETROSPECTIVE_MASKED_SYNTHETIC_FAVORITES',model:real.getModel(),customers:40,evaluated:profiles.length,skipped,cohortByK,metrics:sums,top5OrderChanged:changedTop5,ndcg5:{evaluated:cohortByK[5],better,worse,tied},geminiRequests:{total:requests,document:documentRequests,query:queryRequests},elapsedMs:Date.now()-start,databaseWrites:0},null,2));
  console.log('PASS_HYBRID_PROTOTYPE_EVALUATION');
}
main().catch(e=>{const m=String(e?.message||'');const safe=/^(Missing session GEMINI_API_KEY|Expected 40 active synthetic customers|Unexpected candidate count|Unexpected candidate|No evaluable synthetic favorite labels|Hybrid formula mismatch|Hybrid fallback; stop, do not report partial metrics|Invalid embedding|Request cap exceeded|Target masking failed|Compiled module missing: [\w./-]+)$/;console.error('STOP:',safe.test(m)?m:`${e?.name||'Error'} (details suppressed)`);process.exitCode=1;});
