'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
function load(name) {
  for (const prefix of ['../dist','../dist/src']) {
    const file = path.join(__dirname,prefix,name);
    if (fs.existsSync(file)) return require(file);
  }
  throw new Error('Build backend first');
}
const {GeminiChatService} = load('ai/gemini-chat.service.js');
const {ChatbotService} = load('chatbot/chatbot.service.js');
const env = {NODE_ENV:'test',GEMINI_INTENT_LOCAL_TEST_ENABLED:'true',GEMINI_CHAT_ENABLED:'true',GEMINI_API_KEY:'mock-only',GEMINI_CHAT_MODEL:'gemini-test'};
const provider = (overrides={}) => new GeminiChatService({get:key=>({...env,...overrides})[key]});
const context = {messages:['Tour không quá hai triệu rưỡi và tối đa ba ngày'],destinationNames:['Đà Lạt','Đà Nẵng']};
const result = {budget:{min:null,max:2500000},duration:{min:null,max:3},destinationNames:[]};
const reply = (value, finishReason='STOP') => ({ok:true,json:async()=>({candidates:[{finishReason,content:{parts:[{text:JSON.stringify(value)}]}}]})});
test('INTENT-01: disabled without explicit test flags; no external call', async t=>{
  const mock=t.mock.method(globalThis,'fetch',async()=>{throw Error('unexpected');});
  for(const overrides of [{NODE_ENV:'production'},{GEMINI_INTENT_LOCAL_TEST_ENABLED:undefined},{GEMINI_CHAT_ENABLED:undefined}]) assert.equal(await provider(overrides).extractIntent(context),null);
  assert.equal(mock.mock.callCount(),0);
});
test('INTENT-02: structured Vietnamese criteria, bounded synthetic context',async t=>{
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    assert.match(url,/gemini-test:generateContent$/);
    assert.equal(opts.headers['x-goog-api-key'],'mock-only');
    assert.deepEqual(JSON.parse(JSON.parse(opts.body).contents[0].parts[0].text),context);
    return reply(result);
  });
  assert.deepEqual(await provider().extractIntent(context),{...result,model:'gemini-test'});
});
test('INTENT-03: reject invalid ranges, types, unknown destinations, extra fields and truncation',async t=>{
  const responses=[reply({...result,budget:{min:3,max:2}}),reply({...result,duration:{min:null,max:0}}),reply({...result,budget:{min:null,max:'2500000'}}),reply({...result,destinationNames:['Unknown']}),reply({...result,extra:true}),reply(result,'MAX_TOKENS')];
  t.mock.method(globalThis,'fetch',async()=>responses.shift());
  for(let i=0;i<6;i++) assert.equal(await provider().extractIntent(context),null);
});
test('INTENT-04: 429/network fallback; no retry',async t=>{
  let calls=0;
  const mock=t.mock.method(globalThis,'fetch',async()=>{if(++calls===1)return {ok:false,status:429};throw Error('mock network');});
  assert.equal(await provider().extractIntent(context),null);
  assert.equal(mock.mock.callCount(),1);
  assert.equal(await provider().extractIntent(context),null);
  assert.equal(mock.mock.callCount(),2);
});
test('INTENT-05: skip common contact patterns and oversized context',async t=>{
  const mock=t.mock.method(globalThis,'fetch',async()=>{throw Error('unexpected');});
  for(const messages of [['mail@example.invalid'],['0901234567'],['x'.repeat(2001)]]) assert.equal(await provider().extractIntent({...context,messages}),null);
  assert.equal(mock.mock.callCount(),0);
});
function setup(ai,history=[]){
  const repo={createSession:async()=>({id:1}),saveMessage:async(sessionId,senderType,messageText)=>{const x={sessionId,senderType,messageText};history.push(x);return x;},getMessages:async()=>[...history]};
  const candidates=[{id:1,name:'Đà Lạt',days:2,price:2000000},{id:2,name:'Đà Nẵng',days:4,price:4000000}];
  const rec={generateChatbotRecommendations:async()=>candidates.map(x=>({tour:{tourId:x.id,title:'Tour '+x.name,slug:'tour-'+x.id,destinationName:x.name,durationDays:x.days,travelStyle:'EXPLORE',categoryCode:'DOMESTIC',description:null,itineraryText:null,servicesText:null,primaryImageUrl:null,minPrice:x.price},breakdown:{finalScore:0.8},reason:'Tour còn lịch.'}))};
  const dep={findBookableByTourIds:async()=>candidates.map(x=>({id:100+x.id,tourId:x.id,departureDate:new Date('2099-06-15T03:00:00Z'),pricePerPerson:x.price,capacity:12,reservedSlots:2}))};
  return new ChatbotService(repo,rec,dep,{getAll:async()=>[]},ai);
}
function mockBoth(t,value){
  t.mock.method(globalThis,'fetch',async(_url,opts)=>{
    const input=JSON.parse(JSON.parse(opts.body).contents[0].parts[0].text);
    if('messages' in input){assert.ok(input.messages.every(x=>!x.includes('assistant-only')));return reply(value);}
    return reply({question:'Bạn có muốn xem thêm chi tiết không?'});
  });
}
test('INTENT-06: AI fills missing criteria before database departure filter',async t=>{
  mockBoth(t,result);
  const svc=setup(provider(),[{senderType:'AI_ASSISTANT',messageText:'assistant-only'}]);
  const output=await svc.generateResponse(7,context.messages[0]);
  assert.equal(output.intentMode,'GEMINI_ENRICHED');
  assert.equal(output.appliedFilters.budgetMax,2500000);
  assert.equal(output.appliedFilters.durationMax,3);
  assert.deepEqual(output.recommendations.map(x=>x.tourId),[1]);
  assert.equal(output.recommendations[0].minPrice,2000000);
  assert.equal(output.recommendations[0].departures[0].availableSeats,10);
});
test('INTENT-07: explicit deterministic criteria are not overwritten by AI',async t=>{
  mockBoth(t,{...result,budget:{min:null,max:1000000},duration:{min:5,max:5},destinationNames:['Đà Nẵng']});
  const output=await setup(provider()).generateResponse(7,'Tour Đà Lạt tối đa 3 ngày dưới 3 triệu');
  assert.equal(output.intentMode,'RULE_BASED');
  assert.equal(output.appliedFilters.budgetMax,3000000);
  assert.equal(output.appliedFilters.durationMax,3);
  assert.deepEqual(output.recommendations.map(x=>x.tourId),[1]);
});
test('INTENT-08: explicit destination clear stays cleared',async t=>{
  mockBoth(t,{...result,destinationNames:['Đà Lạt'],budget:{min:null,max:null},duration:{min:null,max:null}});
  const output=await setup(provider()).generateResponse(7,'Bất kỳ điểm đến nào');
  assert.equal(output.intentMode,'RULE_BASED');
  assert.deepEqual(output.recommendations.map(x=>x.tourId),[1,2]);
});
