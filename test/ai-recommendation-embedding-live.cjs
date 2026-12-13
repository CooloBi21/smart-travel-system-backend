'use strict';
// Run from sts-backend. Three synthetic Gemini embedding requests, no DB access.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { createRequire } = require('node:module');

async function main() {
  assert.equal(process.argv[2], '--live-synthetic', 'Explicit live synthetic flag required');
  const root = process.cwd();
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  assert.equal(pkg.name, 'sts-backend', 'Run from sts-backend');
  const key = process.env.GEMINI_API_KEY?.trim();
  assert.ok(key, 'Missing session GEMINI_API_KEY; do not use old .env key');
  const req = createRequire(path.join(root, 'package.json'));
  req('reflect-metadata');
  const load = rel => {
    const file = ['dist', 'dist/src'].map(base => path.join(root, base, rel)).find(f => fs.existsSync(f));
    assert.ok(file, `Compiled module missing: ${rel}`);
    return req(file);
  };
  const { GeminiEmbeddingsService } = load('ai/gemini-embeddings.service.js');
  const { EmbeddingProviderService } = load('ai/embedding-provider.service.js');
  const { RecommendationService } = load('recommendation/recommendation.service.js');
  const model = 'gemini-embedding-001';
  const settings = { GEMINI_API_KEY: key, AI_EMBEDDING_PROVIDER: 'gemini', GEMINI_EMBEDDING_MODEL: model, GEMINI_EMBEDDING_TIMEOUT_MS: '15000' };
  const config = { get: k => settings[k] };
  const provider = new EmbeddingProviderService(config, undefined, new GeminiEmbeddingsService(config));
  assert.equal(provider.isConfigured(), true);
  const expectedModel = `gemini:${model}:d768:retrieval-v1`;
  assert.equal(provider.getModel(), expectedModel);
  // TS private (not JS #private) method from the reviewed implementation.
  const cosine = RecommendationService.prototype.cosineSimilarity;
  assert.equal(typeof cosine, 'function');
  const close = (a,b) => assert.ok(Math.abs(a-b) < 1e-10, 'Cosine differs from independent calculation');
  close(cosine([1,0],[1,0]),1);
  close(cosine([1,0],[0,1]),0);
  close(cosine([1,0],[-1,0]),0); // STS clamps negative cosine to zero.
  close(cosine([0,0],[1,0]),0);
  close(cosine([1],[1,0]),0);
  console.log('PASS: STS cosine boundary cases');
  const started = Date.now();
  const query = await provider.embed(['Tôi thích nghỉ ngơi ở nơi yên tĩnh, khí hậu mát mẻ, nhiều cây xanh và gần gũi thiên nhiên.'], 'RETRIEVAL_QUERY');
  const docs = await provider.embed([
    'Đà Lạt: nghỉ dưỡng giữa rừng thông, dạo bộ bên hồ, tham quan vườn hoa và tận hưởng không khí trong lành vùng cao nguyên.',
    'Tour tham quan trung tâm thương mại, mua sắm thời trang, phố đêm sôi động và các khu vui chơi trong nhà tại đô thị.'
  ], 'RETRIEVAL_DOCUMENT');
  assert.equal(query.model, expectedModel);
  assert.equal(docs.model, expectedModel);
  assert.equal(query.embeddings.length,1);
  assert.equal(docs.embeddings.length,2);
  const [q,a,b] = [query.embeddings[0], ...docs.embeddings];
  const norm = v => Math.hypot(...v);
  for (const v of [q,a,b]) {
    assert.equal(v.length,768);
    assert.ok(v.every(Number.isFinite) && norm(v)>0, 'Non-finite or zero vector');
  }
  console.log('PASS: REAL GEMINI EMBEDDINGS (3 vectors x 768 dimensions)');
  const independent = (x,y) => Math.max(0,Math.min(1,x.reduce((sum,v,i)=>sum+(v/normX(x))*(y[i]/normX(y)),0)));
  function normX(v) { return norms.get(v); }
  const norms = new Map([q,a,b].map(v=>[v,norm(v)]));
  const scores = [a,b].map(v=> {
    const actual = cosine(q,v);
    close(actual, independent(q,v));
    assert.ok(Number.isFinite(actual) && actual>=0 && actual<=1);
    return actual;
  });
  console.log(JSON.stringify({model:query.model,dimensions:768,syntheticRequests:3,elapsedMs:Date.now()-started,scores:{natureRetreat:scores[0],urbanShopping:scores[1]},expectedOrder:scores[0]>scores[1]},null,2));
  console.log('PASS: STS cosine matches independent reference');
  if (!(scores[0]>scores[1])) throw new Error('Synthetic semantic ranking did not match expected order');
  console.log('PASS_REAL_EMBEDDING_AND_COSINE');
}
main().catch(err=>{
  // Only print known diagnostic messages; never print config, headers, or raw response bodies.
  const msg = String(err?.message || '');
  const http = msg.match(/^Gemini Embeddings API failed: HTTP (\d{3})$/);
  const safe = /^(Explicit live synthetic flag required|Run from sts-backend|Missing session GEMINI_API_KEY; do not use old \.env key|Compiled module missing: [\w./-]+|Cosine differs from independent calculation|Non-finite or zero vector|Synthetic semantic ranking did not match expected order|Invalid Gemini embedding response: expected 768 dimensions, received (\d+|missing))$/;
  console.error('STOP:', http ? `Gemini HTTP ${http[1]}` : safe.test(msg) ? msg : `${err?.name || 'Error'} (details suppressed)`);
  process.exitCode=1;
});
