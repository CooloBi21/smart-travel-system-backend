const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const dist = ['dist', 'dist/src'].map(d => path.resolve(d)).find(d => fs.existsSync(path.join(d,'analytics/demand-forecast.js')));
assert.ok(dist, 'Run npm run build first');
const { buildDemandForecast } = require(path.join(dist,'analytics/demand-forecast.js'));
const { AnalyticsService } = require(path.join(dist,'analytics/analytics.service.js'));
const { AnalyticsRepository } = require(path.join(dist,'analytics/repositories/analytics.repository.js'));
const row = (n, day='2026-07-01') => ({ allowed:true, day, n });
const withEnv = async (enabled, fn) => {
  const before = [process.env.NODE_ENV,process.env.STS_FORECAST_ENABLED];
  try {
    process.env.NODE_ENV = enabled ? 'test' : 'production';
    process.env.STS_FORECAST_ENABLED = 'true';
    await fn();
  } finally {
    for (const [i,k] of ['NODE_ENV','STS_FORECAST_ENABLED'].entries()) {
      if (before[i] === undefined) delete process.env[k]; else process.env[k] = before[i];
    }
  }
};
test('FORECAST-01: platform mean and fixed replay horizon', () => {
  const r = buildDemandForecast([row(140),row(10,'2026-12-06')],null);
  assert.equal(r.status,'READY'); assert.equal(r.history.bookings,150);
  assert.equal(r.history.daily.length,159); assert.equal(r.history.zeroDays,157);
  assert.equal(r.forecast.start,'2026-12-07'); assert.equal(r.forecast.end,'2026-12-13');
  assert.equal(r.forecast.daily.length,7); assert.equal(r.forecast.expectedBookings,6.603774);
  assert.ok(r.forecast.daily.every(d=>d.expectedBookings===0.943396));
  assert.equal(r.quality,'EXPERIMENTAL_LOW_RELIABILITY');
});
test('FORECAST-02: company own mean and no-history state', () => {
  const r = buildDemandForecast([row(18)],1);
  assert.equal(r.companyId,1); assert.equal(r.history.bookings,18);
  assert.equal(r.forecast.expectedBookings,0.792453);
  const none = buildDemandForecast([{day:null,n:null}],2);
  assert.equal(none.status,'INSUFFICIENT_DATA'); assert.equal(none.forecast,null);
});
test('FORECAST-03: invalid coverage, duplicates, invalid and changed counts', () => {
  for (const rows of [[row(150,'2026-12-07')],[row(75),row(75)],[row(-1)],[row(1.5)],[row(149)]]) {
    assert.throws(()=>buildDemandForecast(rows,null));
  }
});
test('FORECAST-04: production and missing opt-in do not read DB', async () => {
  const s = new AnalyticsService({getSyntheticDailyDemand(){throw Error('unexpected read')}});
  await withEnv(false,async()=>assert.equal((await s.getPlatformForecast()).status,'DISABLED'));
  await withEnv(true,async()=>{delete process.env.STS_FORECAST_ENABLED; assert.equal((await s.getPlatformForecast()).status,'DISABLED');});
});
test('FORECAST-05: unsafe database fails closed', async () => {
  await withEnv(true,async()=>{
    const s = new AnalyticsService({async getSyntheticDailyDemand(){return [{allowed:false,day:null,n:null}]}});
    assert.equal((await s.getPlatformForecast()).status,'UNAVAILABLE');
  });
});
test('FORECAST-06: service scope and invalid company', async () => {
  await withEnv(true,async()=>{
    const calls=[];
    const s = new AnalyticsService({async getSyntheticDailyDemand(id){calls.push(id);return [row(id===null?150:18)]}});
    assert.equal((await s.getPlatformForecast()).history.bookings,150);
    assert.equal((await s.getCompanyForecast(1)).history.bookings,18);
    assert.throws(()=>s.getCompanyForecast(0));
    assert.deepEqual(calls,[null,1]);
  });
});
test('FORECAST-07: repository uses same-statement identity gate and parameterized tenant', async()=>{
  let call;
  const r = new AnalyticsRepository({async query(sql,params){call={sql,params};return {rows:[row(18)]}}});
  await r.getSyntheticDailyDemand(1);
  assert.deepEqual(call.params,[1]);
  for(const pattern of [/current_database\(\)/,/inet_server_addr\(\)/,/inet_client_addr\(\)/,/WHERE i.allowed/,/t.company_id = \$1::bigint/,/Asia\/Ho_Chi_Minh/,/sts-data04-synthetic/]) assert.match(call.sql,pattern);
  assert.doesNotMatch(call.sql,/\b(INSERT|UPDATE|DELETE|TRUNCATE)\b/i);
});
test('FORECAST-08: service rejects incomplete fixture', async()=>{
  await withEnv(true,async()=>{
    const s = new AnalyticsService({async getSyntheticDailyDemand(){return [row(149)]}});
    assert.equal((await s.getPlatformForecast()).reason,'INVALID_SYNTHETIC_COVERAGE');
  });
});
