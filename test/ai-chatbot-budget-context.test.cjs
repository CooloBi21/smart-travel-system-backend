'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const file = ['../dist/chatbot/chatbot.service.js','../dist/src/chatbot/chatbot.service.js']
  .map(p=>path.resolve(__dirname,p)).find(p=>fs.existsSync(p));
if (!file) throw Error('Build backend first');
const {ChatbotService} = require(file);
function setup(ai) {
  const history=[];
  const repo={createSession:async()=>({id:2}),findSessionByIdForUser:async(id,user)=>id===2&&user===7?{id}:null,
    saveMessage:async(sessionId,senderType,messageText)=>{const m={sessionId,senderType,messageText};history.push(m);return m;},
    getMessages:async()=>[...history]};
  const candidates=[{id:6,name:'Đà Lạt',days:1,price:890000},{id:7,name:'Đà Nẵng',days:3,price:800000}];
  const rec={generateChatbotRecommendations:async()=>candidates.map(x=>({tour:{tourId:x.id,title:'Tour '+x.name,slug:'tour-'+x.id,destinationName:x.name,durationDays:x.days,travelStyle:'CULTURE',categoryCode:'DOMESTIC',description:null,itineraryText:null,servicesText:null,primaryImageUrl:null,minPrice:x.price},breakdown:{finalScore:0.8},reason:'Tour còn lịch.'}))};
  const dep={findBookableByTourIds:async()=>candidates.map(x=>({id:100+x.id,tourId:x.id,departureDate:new Date('2099-06-15T03:00:00Z'),pricePerPerson:x.price,capacity:24,reservedSlots:0}))};
  return {svc:new ChatbotService(repo,rec,dep,{getAll:async()=>[]},ai),history};
}
const staleAI={extractIntent:async()=>({budget:{min:null,max:2500000},duration:{min:null,max:3},destinationNames:[],model:'mock'}),generateFollowUp:async()=>null};
test('BUDGET-01: exact four-turn browser regression, stale AI cannot override new thousand budget',async()=>{
  const {svc,history}=setup(staleAI);
  const a=await svc.generateResponse(7,'Tour không quá hai triệu rưỡi mỗi người và tối đa ba ngày.');
  assert.equal(a.appliedFilters.budgetMax,2500000);
  assert.equal(a.appliedFilters.durationMax,3);
  const b=await svc.generateResponse(7,'Tôi muốn đi Đà Lạt.',a.sessionId);
  assert.deepEqual(b.recommendations.map(x=>x.tourId),[6]);
  const c=await svc.generateResponse(7,'Ngân sách tối đa 2 triệu.',a.sessionId);
  assert.equal(c.appliedFilters.budgetMax,2000000);
  const d=await svc.generateResponse(7,'Ngân sách tối đa 1 nghìn đồng.',a.sessionId);
  assert.equal(d.sessionId,a.sessionId);
  assert.equal(d.appliedFilters.budgetMax,1000);
  assert.equal(d.appliedFilters.budgetMin,null);
  assert.equal(d.appliedFilters.durationMax,3);
  assert.deepEqual(d.appliedFilters.destinationNames,['da lat']);
  assert.deepEqual(d.recommendations,[]);
  assert.match(d.message,/chưa tìm thấy/);
  assert.equal(history.length,8);
});
test('BUDGET-02: thousand update works without Gemini',async()=>{
  const {svc}=setup();
  const a=await svc.generateResponse(7,'Tour Đà Lạt tối đa 3 ngày dưới 2 triệu');
  const b=await svc.generateResponse(7,'Ngân sách tối đa 1 nghìn đồng.',a.sessionId);
  assert.equal(b.appliedFilters.budgetMax,1000);
  assert.deepEqual(b.recommendations,[]);
  assert.equal(b.appliedFilters.durationMax,3);
});
test('BUDGET-03: ngan and k aliases',async()=>{
  for(const msg of ['Ngân sách dưới 500 ngàn','Ngân sách dưới 500k']){
    const b=await setup().svc.generateResponse(7,msg);
    assert.equal(b.appliedFilters.budgetMax,500000);
    assert.deepEqual(b.recommendations,[]);
  }
});
test('BUDGET-04: same-unit thousand range and minimum',async()=>{
  const a=await setup().svc.generateResponse(7,'Ngân sách 800-900 nghìn');
  assert.equal(a.appliedFilters.budgetMin,800000);
  assert.equal(a.appliedFilters.budgetMax,900000);
  assert.deepEqual(a.recommendations.map(x=>x.tourId),[6,7]);
  const b=await setup().svc.generateResponse(7,'Ngân sách tối thiểu 850 nghìn');
  assert.equal(b.appliedFilters.budgetMin,850000);
  assert.equal(b.appliedFilters.budgetMax,null);
  assert.deepEqual(b.recommendations.map(x=>x.tourId),[6]);
});
