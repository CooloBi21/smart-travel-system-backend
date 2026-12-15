const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const dist = ['dist','dist/src'].find(d=>fs.existsSync(path.join(d,'ai/gemini-sentiment.service.js')));
assert.ok(dist,'Build backend first');
require('reflect-metadata');
const {GeminiSentimentService}=require(path.resolve(dist,'ai/gemini-sentiment.service.js'));
const {ReviewsService}=require(path.resolve(dist,'reviews/reviews.service.js'));
const {RuleBasedAiProvider}=require(path.resolve(dist,'ai/providers/rule-based-ai.provider.js'));
const text='[STS-SENTIMENT-TEST] Khách sạn không tốt.';
const expected={label:'NEGATIVE',confidence:null,modelVersion:'gemini:gemini-3.5-flash-lite:sts-sentiment-v1'};
function provider(overrides={}){const c={NODE_ENV:'test',GEMINI_SENTIMENT_LOCAL_TEST_ENABLED:'true',GEMINI_SENTIMENT_MODEL:'gemini-3.5-flash-lite',GEMINI_API_KEY:'mock-only',...overrides};return new GeminiSentimentService({get:k=>c[k]});}
function response(items=[{id:'review',label:'NEGATIVE'}],finishReason='STOP'){return {ok:true,json:async()=>({candidates:[{finishReason,content:{parts:[{text:JSON.stringify({items})}]}}]})};}
test('SENT-01: disabled outside explicit test environment or missing settings',async t=>{
 const m=t.mock.method(globalThis,'fetch',async()=>{throw Error('unexpected');});
 for(const o of [{NODE_ENV:'production'},{GEMINI_SENTIMENT_LOCAL_TEST_ENABLED:undefined},{GEMINI_API_KEY:undefined},{GEMINI_SENTIMENT_MODEL:'other'}])assert.equal(await provider(o).classify(text),null);
 assert.equal(m.mock.callCount(),0);
});
test('SENT-02: exact allowlist; no arbitrary or unmarked review leaves STS',async t=>{
 const m=t.mock.method(globalThis,'fetch',async()=>{throw Error('unexpected');});
 for(const s of ['Khách sạn không tốt.',text+' Email a@example.invalid','[STS-SENTIMENT-TEST] arbitrary review'])assert.equal(await provider().classify(s),null);
 assert.equal(m.mock.callCount(),0);
});
test('SENT-03: single synthetic text, header auth, no rating, null confidence',async t=>{
 t.mock.method(globalThis,'fetch',async(url,opts)=>{assert.match(url,/gemini-3\.5-flash-lite:generateContent$/);assert.equal(opts.headers['x-goog-api-key'],'mock-only');assert.equal(opts.redirect,'error');assert.ok(opts.signal);assert.deepEqual(JSON.parse(JSON.parse(opts.body).contents[0].parts[0].text),{items:[{id:'review',text:'Khách sạn không tốt.'}]});return response();});
 assert.deepEqual(await provider().classify(text),expected);
});
test('SENT-04: invalid labels, ids, extras, truncation and blocked output',async t=>{
 const replies=[response([{id:'review',label:'UNKNOWN'}]),response([{id:'bad',label:'NEGATIVE'}]),response([{id:'review',label:'NEGATIVE',confidence:1}]),response([]),response(undefined,'MAX_TOKENS'),{ok:true,json:async()=>({promptFeedback:{blockReason:'SAFETY'}})}];
 t.mock.method(globalThis,'fetch',async()=>replies.shift());for(let i=0;i<6;i++)assert.equal(await provider().classify(text),null);
});
test('SENT-05: HTTP failure/network abort fallback without retry',async t=>{
 let n=0;const m=t.mock.method(globalThis,'fetch',async()=>{if(++n===1)return {ok:false,status:429};throw Object.assign(Error('abort'),{name:'TimeoutError'});});
 assert.equal(await provider().classify(text),null);assert.equal(m.mock.callCount(),1);assert.equal(await provider().classify(text),null);assert.equal(m.mock.callCount(),2);
});
function setup(gemini){let review={id:1,bookingId:2,rating:5,comment:text,sentimentLabel:null};const calls=[];const repo={findByBookingId:async()=>null,create:async(b,u,r,c)=>({...review,rating:r,comment:c}),findByIdAndUserId:async()=>review,update:async(i,u,r,c)=>({...review,rating:r,comment:c}),updateSentiment:async(id,label,confidence,modelVersion,expectedComment)=>{calls.push({id,label,confidence,modelVersion,expectedComment});return {...review,comment:expectedComment,sentimentLabel:label,sentimentConfidence:confidence,sentimentModelVersion:modelVersion};}};return {svc:new ReviewsService(repo,{findById:async()=>({userId:7,status:'COMPLETED'})},new RuleBasedAiProvider(),gemini),calls};}
test('SENT-06: create and edit review persist Gemini metadata; rating not used',async t=>{
 t.mock.method(globalThis,'fetch',async()=>response());const {svc,calls}=setup(provider());
 const a=await svc.createReview(7,{bookingId:2,rating:5,comment:text});const b=await svc.updateReview(7,1,{rating:1,comment:text});
 assert.equal(a.sentimentLabel,'NEGATIVE');assert.equal(b.sentimentConfidence,null);assert.deepEqual(calls,[1,2].map(()=>({id:1,...expected,expectedComment:text})));
});
test('SENT-07: provider failure leaves existing rule-based result and review intact',async t=>{
 t.mock.method(globalThis,'fetch',async()=>({ok:false,status:429}));const {svc,calls}=setup(provider());const result=await svc.createReview(7,{bookingId:2,rating:1,comment:text});assert.equal(result.sentimentModelVersion,'rule-based-v2');assert.equal(calls.length,1);assert.equal(result.comment,text);
});
test('SENT-08: rule-based-v2 is persisted on both create and edit when Gemini is unavailable',async t=>{
 t.mock.method(globalThis,'fetch',async()=>({ok:false,status:429}));const {svc,calls}=setup(provider());
 const created=await svc.createReview(7,{bookingId:2,rating:1,comment:'Chuyến đi rất tuyệt vời.'});
 const updated=await svc.updateReview(7,1,{rating:1,comment:'Dịch vụ rất tệ.'});
 assert.deepEqual([created.sentimentLabel,updated.sentimentLabel],['POSITIVE','NEGATIVE']);
 assert.deepEqual([created.sentimentModelVersion,updated.sentimentModelVersion],['rule-based-v2','rule-based-v2']);
 assert.equal(calls.length,2);
});
