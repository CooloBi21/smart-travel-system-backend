const test=require('node:test');
const assert=require('node:assert/strict');
const {processCandidates}=require('../database/crawlers/data03-wikidata-import');
test('INSERT followed by same-transaction plan handles six-decimal coordinates',async()=>{
  const client={query:async()=>({rows:[{id:1}]})};
  const all=[], actions=[];
  const item={qid:'Q999999999',name:'Fixture',latitude:20.123456789,longitude:106.999722222,
    source:'https://www.wikidata.org/wiki/Q999999999',license:'CC0-1.0',collectedAt:'2026-01-01T00:00:00Z'};
  await processCandidates(client,all,actions,[item],true);
  await processCandidates(client,all,actions,[item],false);
  assert.deepEqual(actions.map(x=>x.action),['INSERT','SKIP']);
});
