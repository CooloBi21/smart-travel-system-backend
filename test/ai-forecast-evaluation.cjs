'use strict';
// Offline DATA-04 forecasting experiment. No DB, network, or secrets.
const fs = require('node:fs');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const H = 7, TRAIN = 103, VALID = 28, N = 159;
const mean = a => a.reduce((s,x)=>s+x,0)/a.length;
const sum = a => a.reduce((s,x)=>s+x,0);
const digest = x => crypto.createHash('sha256').update(JSON.stringify(x)).digest('hex');
function readJSON(path) {
  const b=fs.readFileSync(path);
  let s;
  if (b[0]===255 && b[1]===254) s=b.subarray(2).toString('utf16le');
  else if (b[0]===254 && b[1]===255) s=Buffer.from(b.subarray(2)).swap16().toString('utf16le');
  else s=b.toString('utf8').replace(/^\uFEFF/,'');
  return JSON.parse(s.trim());
}
const models = [
  ['HISTORICAL_MEAN', h=>Array(H).fill(mean(h))],
  ['NAIVE', h=>Array(H).fill(h.at(-1))],
  ['SEASONAL_NAIVE_7', h=>h.slice(-H)],
  ...[7,14,28].map(w=>[`MOVING_AVERAGE_${w}`,h=>Array(H).fill(mean(h.slice(-w)))]),
  ...[0.2,0.5,0.8].map(a=>[`SES_${a}`,h=>Array(H).fill(h.slice(1).reduce((l,x)=>a*x+(1-a)*l,h[0]))])
];
const round = n => n===null?null:Number(n.toFixed(6));
function evaluate(series, model, start, end) {
  const weeks=[], errors=[], actuals=[];
  for(let i=start;i<end;i+=H) {
    const h=series.slice(0,i); // Strictly prior observations only.
    const y=series.slice(i,i+H), p=model(h);
    assert.equal(y.length,H); assert.equal(p.length,H);
    assert.ok(p.every(x=>Number.isFinite(x)&&x>=0));
    errors.push(...y.map((x,j)=>x-p[j])); actuals.push(...y);
    weeks.push({originIndex:i-1,actualTotal:sum(y),predictedTotal:round(sum(p)),absoluteWeeklyTotalError:round(Math.abs(sum(y)-sum(p)))});
  }
  const abs=sum(errors.map(Math.abs)), total=sum(actuals);
  return {MAE:abs/errors.length,RMSE:Math.sqrt(mean(errors.map(x=>x*x))),WAPE:total===0?null:100*abs/total,actualBookings:total,predictedBookings:sum(actuals)-sum(errors),weeks};
}
function verify(d) {
  assert.equal(d.status,'PASS_FORECAST_DATA_VALIDATION');
  assert.equal(d.source,'DATA04_SYNTHETIC_ONLY');
  assert.equal(d.timezone,'Asia/Ho_Chi_Minh');
  assert.equal(d.identity.db,'smart_travel_system_v2_data03_test');
  assert.equal(d.identity.read_only,'on');
  assert.ok(['127.0.0.1','::1'].includes(d.identity.server_host));
  assert.ok(['127.0.0.1','::1'].includes(d.identity.client_host));
  assert.equal(d.databaseWrites,0); assert.equal(d.externalApiCalls,0);
  assert.deepEqual(d.coverage,{start:'2026-07-01',end:'2026-12-06',days:N});
  const expected=[['train','2026-07-01','2026-10-11',103],['validation','2026-10-12','2026-11-08',28],['test','2026-11-09','2026-12-06',28]];
  for(const [k,start,end,days] of expected) assert.deepEqual(d.split[k],{start,end,days});
  assert.deepEqual(d.statuses,{CANCELLED:20,COMPLETED:120,PENDING:10});
  assert.deepEqual(d.companies.map(c=>c.companyId).sort((a,b)=>a-b),[1,3,4,5]);
  for(const s of [d.platform,...d.companies]) {
    const a=s.dailyCounts;
    assert.equal(a.length,N); assert.ok(a.every(x=>Number.isSafeInteger(x)&&x>=0));
    assert.equal(sum(a),s.bookings); assert.equal(s.days,N);
    assert.equal(a.filter(x=>x===0).length,s.zeroDays); assert.equal(N-s.zeroDays,s.nonzeroDays);
    assert.equal(Math.max(...a),s.maximumDaily);
    assert.deepEqual(s.splitBookings,{train:sum(a.slice(0,TRAIN)),validation:sum(a.slice(TRAIN,TRAIN+VALID)),test:sum(a.slice(TRAIN+VALID))});
  }
  assert.equal(d.platform.bookings,150); assert.equal(d.platform.zeroDays,58);
  for(let i=0;i<N;i++) assert.equal(sum(d.companies.map(c=>c.dailyCounts[i])),d.platform.dailyCounts[i],`scope mismatch day ${i}`);
}
function clean(m) {return {...m,MAE:round(m.MAE),RMSE:round(m.RMSE),WAPE:round(m.WAPE),predictedBookings:round(m.predictedBookings)};}
function validation(d) {
  const ranked=models.map(([name,fn],order)=>({name,order,...evaluate(d.platform.dailyCounts,fn,TRAIN,TRAIN+VALID)})).sort((a,b)=>a.MAE-b.MAE||a.RMSE-b.RMSE||a.order-b.order);
  const winner=ranked[0].name;
  const fn=models.find(m=>m[0]===winner)[1];
  return {status:'PASS_FORECAST_VALIDATION_EVALUATION',protocol:'sts-forecast-v1',dataDigest:digest(d),scriptDigest:crypto.createHash('sha256').update(fs.readFileSync(__filename)).digest('hex'),source:d.source,split:d.split,horizonDays:H,selection:'Platform validation MAE, then RMSE, then fixed model order. Same selected algorithm, separately fitted per scope.',modelOrder:models.map(m=>m[0]),selectedModel:winner,platformValidation:ranked.map(({order,...m})=>clean(m)),companyValidation:d.companies.map(c=>({companyId:c.companyId,selectedModel:winner,...clean(evaluate(c.dailyCounts,fn,TRAIN,TRAIN+VALID))})),testMetricsComputed:false,databaseWrites:0,externalApiCalls:0};
}
function test(d,locked) {
  const v=validation(d);
  assert.equal(locked.status,v.status); assert.equal(locked.protocol,v.protocol);
  assert.equal(locked.dataDigest,v.dataDigest); assert.equal(locked.scriptDigest,v.scriptDigest);
  assert.equal(locked.selectedModel,v.selectedModel); assert.equal(locked.testMetricsComputed,false);
  const fn=models.find(m=>m[0]===v.selectedModel)[1];
  const score=a=>clean(evaluate(a,fn,TRAIN+VALID,N));
  return {status:'PASS_FORECAST_HOLDOUT_EVALUATION',protocol:v.protocol,dataDigest:v.dataDigest,scriptDigest:v.scriptDigest,selectedModel:v.selectedModel,horizonDays:H,split:d.split,platformTest:score(d.platform.dailyCounts),platformReferenceBaselines:models.slice(0,3).map(([name,f])=>({name,...clean(evaluate(d.platform.dailyCounts,f,TRAIN+VALID,N))})),companyTest:d.companies.map(c=>({companyId:c.companyId,...score(c.dailyCounts)})),note:'Holdout is for reporting only; do not reselect models using these scores. Synthetic data; not evidence of real demand accuracy.',databaseWrites:0,externalApiCalls:0};
}
function selfTest(){
  const constant=Array(N).fill(2);
  for(const [,f] of models) assert.equal(evaluate(constant,f,TRAIN,TRAIN+VALID).MAE,0);
  assert.equal(evaluate(Array(N).fill(0),models[0][1],TRAIN,TRAIN+VALID).WAPE,null);
  const a=Array(N).fill(1), b=a.slice(); b.fill(999,TRAIN+VALID);
  for(const [,f] of models) assert.deepEqual(evaluate(a,f,TRAIN,TRAIN+VALID),evaluate(b,f,TRAIN,TRAIN+VALID));
  const c=a.slice(); c[TRAIN]=50;
  for(const [,f] of models) assert.equal(evaluate(a,f,TRAIN,TRAIN+VALID).weeks[0].predictedTotal,evaluate(c,f,TRAIN,TRAIN+VALID).weeks[0].predictedTotal);
  console.log('PASS_FORECAST_EVALUATION_SELF_TEST');
}
try {
  const [mode,input,lock]=process.argv.slice(2);
  if(mode==='--self-test') selfTest();
  else if(mode==='--validation'||mode==='--test') {
    assert.ok(input,'Missing data JSON path');
    const d=readJSON(input); verify(d);
    if(mode==='--test') assert.ok(lock,'Missing saved validation JSON path');
    console.log(JSON.stringify(mode==='--validation'?validation(d):test(d,readJSON(lock)),null,2));
  } else throw Error('Usage: --self-test | --validation DATA.json | --test DATA.json VALIDATION.json');
} catch(e){console.error('STOP:',e.message); process.exitCode=1;}
