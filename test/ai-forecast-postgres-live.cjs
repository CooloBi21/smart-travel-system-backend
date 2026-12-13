'use strict';
// Run from sts-backend after build. No HTTP server or external API.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const root = process.cwd();
const localRequire = createRequire(path.join(root, 'package.json'));
function readJson(file) {
  const bytes = fs.readFileSync(file);
  const text = bytes[0] === 255 && bytes[1] === 254 ? bytes.toString('utf16le') : bytes.toString('utf8');
  return JSON.parse(text.replace(/^\uFEFF/, ''));
}
async function main() {
  assert.equal(readJson(path.join(root,'package.json')).name, 'sts-backend');
  const [mode, snapshotFile] = process.argv.slice(2);
  assert.equal(mode, '--live-readonly', 'Use --live-readonly <DATA_VALIDATION.json>');
  const snapshot = readJson(snapshotFile);
  assert.equal(snapshot.status, 'PASS_FORECAST_DATA_VALIDATION');
  assert.equal(snapshot.source, 'DATA04_SYNTHETIC_ONLY');
  assert.deepEqual(snapshot.coverage, {start:'2026-07-01',end:'2026-12-06',days:159});
  assert.equal(snapshot.platform.bookings,150);
  assert.deepEqual(snapshot.companies.map(c=>c.companyId).sort((a,b)=>a-b),[1,3,4,5]);
  const dist = ['dist','dist/src'].map(d=>path.join(root,d)).find(d=>fs.existsSync(path.join(d,'analytics/analytics.service.js')) && fs.existsSync(path.join(d,'analytics/repositories/analytics.repository.js')));
  assert.ok(dist,'Run from backend with completed build');
  localRequire('dotenv').config({path:path.join(root,'.env'),quiet:true});
  process.env.NODE_ENV='test';
  process.env.STS_FORECAST_ENABLED='true';
  const {Client}=localRequire('pg');
  const {AnalyticsService}=require(path.join(dist,'analytics/analytics.service.js'));
  const {AnalyticsRepository}=require(path.join(dist,'analytics/repositories/analytics.repository.js'));
  const client=new Client({host:'127.0.0.1',port:Number(process.env.DB_PORT||5432),user:process.env.DB_USER,password:process.env.DB_PASSWORD,database:'smart_travel_system_v2_data03_test',connectionTimeoutMillis:5000,statement_timeout:10000});
  await client.connect();
  let begun=false;
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY'); begun=true;
    const {rows:[identity]}=await client.query("SELECT current_database() AS db, host(inet_server_addr()) AS server_host, host(inet_client_addr()) AS client_host, current_setting('transaction_read_only') AS read_only");
    assert.equal(identity.db,'smart_travel_system_v2_data03_test');
    assert.ok(['127.0.0.1','::1'].includes(identity.server_host));
    assert.ok(['127.0.0.1','::1'].includes(identity.client_host));
    assert.equal(identity.read_only,'on');
    let reads=0;
    const repo=new AnalyticsRepository({query(sql,params){assert.match(sql,/^\s*WITH identity AS MATERIALIZED/i);reads++;return client.query(sql,params);}});
    const service=new AnalyticsService(repo);
    const results=[];
    function verify(result, expected, companyId) {
      assert.equal(result.status,'READY'); assert.equal(result.source,'DATA04_SYNTHETIC_ONLY');
      assert.equal(result.scope,companyId===null?'PLATFORM':'COMPANY');
      assert.equal(result.companyId,companyId); assert.equal(result.model,'HISTORICAL_MEAN');
      assert.equal(result.quality,'EXPERIMENTAL_LOW_RELIABILITY');
      assert.equal(result.asOf,'2026-12-06'); assert.equal(result.horizonDays,7);
      assert.deepEqual(result.coverage,snapshot.coverage);
      assert.equal(result.history.bookings,expected.bookings);
      assert.equal(result.history.zeroDays,expected.zeroDays);
      assert.deepEqual(result.history.daily.map(d=>d.bookings),expected.dailyCounts);
      assert.deepEqual(result.history.daily.map(d=>d.date),Array.from({length:159},(_,i)=>new Date(Date.UTC(2026,6,1+i)).toISOString().slice(0,10)));
      assert.equal(result.forecast.start,'2026-12-07'); assert.equal(result.forecast.end,'2026-12-13');
      assert.equal(result.forecast.expectedBookings,Number((expected.bookings*7/159).toFixed(6)));
      assert.deepEqual(result.forecast.daily,Array.from({length:7},(_,i)=>({date:new Date(Date.UTC(2026,11,7+i)).toISOString().slice(0,10),expectedBookings:Number((expected.bookings/159).toFixed(6))})));
      results.push({scope:result.scope,companyId,historyBookings:result.history.bookings,zeroDays:result.history.zeroDays,expectedBookings:result.forecast.expectedBookings,dailySnapshot:'MATCH'});
    }
    verify(await service.getPlatformForecast(),snapshot.platform,null);
    for(const c of snapshot.companies) verify(await service.getCompanyForecast(c.companyId),c,c.companyId);
    const none=await service.getCompanyForecast(2);
    assert.equal(none.status,'INSUFFICIENT_DATA');assert.equal(none.forecast,null);
    delete process.env.STS_FORECAST_ENABLED;
    const disabled=await service.getPlatformForecast();assert.equal(disabled.status,'DISABLED');assert.equal(disabled.forecast,null);
    assert.equal(reads,6);
    await client.query('ROLLBACK');begun=false;
    console.log(JSON.stringify({status:'PASS_FORECAST_POSTGRES_READONLY',identity,results,company2:none.status,disabled:disabled.status,repositoryReads:reads,databaseWrites:0,externalApiCalls:0,transaction:'ROLLED_BACK',scope:'actual compiled AnalyticsService and AnalyticsRepository; pg adapter; not HTTP'},null,2));
  } finally {if(begun) await client.query('ROLLBACK');await client.end();}
}
main().catch(e=>{console.error('STOP:',e.message);process.exitCode=1;});
