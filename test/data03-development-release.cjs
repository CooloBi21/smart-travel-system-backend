require('dotenv').config({quiet:true});
const {Client}=require('pg');
const {verify,snapshot}=require('./data03-restore-release-check.cjs');
const {processCandidates,formatDescription}=require('../database/crawlers/data03-wikidata-import');
const {normalizeArray}=require('./data03-restore-equivalence.cjs');
const data=require('../database/crawlers/data03-wikidata-candidate.json');
const common={host:'127.0.0.1',port:Number(process.env.DB_PORT||5432),user:process.env.DB_USER,password:process.env.DB_PASSWORD};
const quote=s=>'"'+s.replaceAll('"','""')+'"';
async function digest(client,table,excluded=[]){
  const where=excluded.length?' WHERE x.slug <> ALL($1::text[])':'';
  return (await client.query(`SELECT count(*) AS count,md5(COALESCE(string_agg(row_to_json(x)::text,',' ORDER BY row_to_json(x)::text),'')) AS digest FROM public.${quote(table)} x${where}`,excluded.length?[excluded]:[])).rows[0];
}
async function insertAndVerify(client, all, selected, tables, baseline, excludedSlugs){
  const plan=[];await processCandidates(client,all,plan,selected,false);
  if(plan.length!==2||plan.some(item=>item.action!=='INSERT')) throw new Error('Release plan is not exactly 2 INSERT');
  const actions=[];await processCandidates(client,all,actions,selected,true);
  if(actions.length!==2||actions.some(item=>item.action!=='INSERT')) throw new Error('Release write was not exactly 2 INSERT');
  for(const table of tables){
    const current=await digest(client,table,table==='destinations'?excludedSlugs:[]);
    if(JSON.stringify(current)!==JSON.stringify(baseline[table])) throw new Error(`Post-insert integrity mismatch: ${table}`);
  }
  const counts=(await client.query('SELECT count(*) AS n FROM destinations')).rows[0];
  if(Number(counts.n)!==Number(baseline.destinations.count)+2) throw new Error('Destination count mismatch');
  const rerun=[];await processCandidates(client,all,rerun,selected,false);
  if(rerun.length!==2||rerun.some(item=>item.action!=='SKIP')) throw new Error('Rerun plan is not exactly 2 SKIP');
  return {plan,actions,rerun};
}
async function testRollback(){
  const client=new Client({...common,database:'smart_travel_system_v2_data03_test'});await client.connect();
  try {
    await verify(client,'smart_travel_system_v2_data03_test');
    await client.query('BEGIN ISOLATION LEVEL SERIALIZABLE');
    try {
      const tables=(await client.query("SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename")).rows.map(r=>r.tablename);
      const baseline={};for(const table of tables) baseline[table]=await digest(client,table);
      const all=(await client.query('SELECT id,name,slug,description,latitude,longitude FROM destinations')).rows;
      const selected=[{qid:'Q999999991',name:'STS DATA03 Rollback One',latitude:1.23456789,longitude:101.23456789},
        {qid:'Q999999992',name:'STS DATA03 Rollback Two',latitude:2.34567891,longitude:102.34567891}]
        .map(item=>({...item,description:'Fixture tổng hợp',source:`https://www.wikidata.org/wiki/${item.qid}`,license:'CC0-1.0',collectedAt:'2026-01-01T00:00:00Z'}));
      const result=await insertAndVerify(client,all,selected,tables,baseline,['sts-data03-rollback-one','sts-data03-rollback-two']);
      await client.query('ROLLBACK');
      const remains=(await client.query("SELECT count(*) AS n FROM destinations WHERE slug=ANY($1::text[])",[['sts-data03-rollback-one','sts-data03-rollback-two']])).rows[0];
      if(Number(remains.n)!==0) throw new Error('Test fixtures survived rollback');
      console.log(JSON.stringify({database:'smart_travel_system_v2_data03_test',status:'PASS_ROLLBACK',...result}));
    } catch(error){await client.query('ROLLBACK');throw error;}
  } finally {await client.end();}
}
async function main(){
  if(process.argv.length===3&&process.argv[2]==='--test-rollback') return testRollback();
  if(process.argv.slice(2).length!==1||process.argv[2]!=='--apply-confirm-data03-local') throw new Error('Explicit release confirmation required');
  const selected=[['Q993402','Cát Bà','Q23442'],['Q19491','Nha Trang','Q3249005']].map(([id,name,type])=>{
    const item=data.observations.filter(row=>row.requestedId===id);
    if(item.length!==1) throw new Error(`Candidate count mismatch: ${id}`);
    const row=item[0];
    if(row.resolvedId!==id||row.labelVi!==name||!row.countries.includes('Q881')||!row.types.includes(type)) throw new Error(`Candidate identity mismatch: ${id}`);
    return {qid:id,name,description:row.descriptionVi,latitude:row.latitude,longitude:row.longitude,source:row.source,license:row.license,collectedAt:row.collectedAt};
  });
  const restored=new Client({...common,database:'smart_travel_system_v2_data03_restore_check'});
  const test=new Client({...common,database:'smart_travel_system_v2_data03_test'});
  const dev=new Client({...common,database:'smart_travel_system_v2'});
  await restored.connect();await test.connect();await dev.connect();
  try {
    await verify(restored,'smart_travel_system_v2_data03_restore_check');await verify(test,'smart_travel_system_v2_data03_test');await verify(dev,'smart_travel_system_v2');
    const backup=await snapshot(restored);
    await test.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const actual=(await test.query('SELECT name,description,latitude,longitude,slug FROM destinations WHERE slug=ANY($1::text[]) ORDER BY slug',[['cat-ba','nha-trang']])).rows;
    await test.query('ROLLBACK');
    for(const item of selected){
      const row=actual.find(r=>r.name===item.name);
      if(!row||row.description!==formatDescription(item)||Number(row.latitude)!==Number(item.latitude.toFixed(6))||Number(row.longitude)!==Number(item.longitude.toFixed(6))) throw new Error(`Reviewed test content mismatch: ${item.qid}`);
    }
    if(actual.length!==2) throw new Error('Reviewed test rows mismatch');
    await dev.query('BEGIN ISOLATION LEVEL READ COMMITTED');
    try {
      await dev.query("SET LOCAL lock_timeout='8s'");
      await dev.query("SET LOCAL statement_timeout='60s'");
      const tables=Object.keys(backup.tables);
      await dev.query(`LOCK TABLE ${tables.map(name=>'public.'+quote(name)).join(',')} IN ACCESS EXCLUSIVE MODE`);
      const actualTables=(await dev.query("SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename")).rows.map(r=>r.tablename);
      if(JSON.stringify(actualTables)!==JSON.stringify(tables)) throw new Error('Table list differs from backup');
      const current=await snapshot(dev,true);
      for(const key of ['tables','schema','indexes','history']) if(JSON.stringify(current[key])!==JSON.stringify(backup[key])) throw new Error(`Backup ${key} baseline mismatch`);
      if(current.constraints.length!==backup.constraints.length) throw new Error('Constraint count mismatch');
      for(let i=0;i<current.constraints.length;i++){
        const a=current.constraints[i],b=backup.constraints[i];
        if(a.table_name!==b.table_name||a.conname!==b.conname||a.convalidated!==b.convalidated||a.conenforced!==b.conenforced) throw new Error('Constraint metadata mismatch');
        if(a.definition!==b.definition && normalizeArray(a.definition)!==normalizeArray(b.definition)) throw new Error(`Constraint mismatch: ${a.conname}`);
      }
      for(const [table,count] of Object.entries({destinations:'14',tours:'34',bookings:'17',payments:'19'})) if(backup.tables[table]?.count!==count) throw new Error(`Unexpected baseline: ${table}`);
      const seq=current.sequences;
      if(JSON.stringify(Object.keys(seq))!==JSON.stringify(Object.keys(backup.sequences))) throw new Error('Sequence list differs from backup');
      for(const name of Object.keys(backup.sequences)){
        if(name==='destinations_id_seq') {
          if(backup.sequences[name].last_value!=='15'||!backup.sequences[name].is_called||seq[name].last_value!=='17'||!seq[name].is_called) throw new Error('Approved destination sequence exception does not match');
        } else if(JSON.stringify(seq[name])!==JSON.stringify(backup.sequences[name])) throw new Error(`Sequence baseline mismatch: ${name}`);
      }
      const sequenceDefs=async client=>(await client.query(`SELECT sequencename,data_type::text,start_value,min_value,max_value,increment_by,cycle,cache_size
        FROM pg_sequences WHERE schemaname='public' ORDER BY sequencename`)).rows;
      const [devDefs,restoreDefs]=await Promise.all([sequenceDefs(dev),sequenceDefs(restored)]);
      if(JSON.stringify(devDefs)!==JSON.stringify(restoreDefs)) throw new Error('Sequence attributes differ from backup');
      const destinationDef=devDefs.find(row=>row.sequencename==='destinations_id_seq');
      const maximum=(await dev.query('SELECT COALESCE(max(id),0) AS value FROM destinations')).rows[0];
      if(!destinationDef||Number(destinationDef.increment_by)!==1||destinationDef.cycle||BigInt(seq.destinations_id_seq.last_value)+1n<=BigInt(maximum.value)) throw new Error('Destination sequence cannot safely allocate next ID');
      const all=(await dev.query('SELECT id,name,slug,description,latitude,longitude FROM destinations')).rows;
      const {plan,actions,rerun}=await insertAndVerify(dev,all,selected,tables,backup.tables,['cat-ba','nha-trang']);
      await dev.query('COMMIT');
      console.log(JSON.stringify({status:'COMMITTED_LOCAL',database:'smart_travel_system_v2',plan,actions,rerun,
        counts:{destinations:16,tours:34,bookings:17,payments:19},allPreviousTableDigests:'MATCH',reviewedTestContent:'MATCH'}));
    } catch(error){await dev.query('ROLLBACK');throw error;}
  } finally {await restored.end();await test.end();await dev.end();}
}
main().catch(error=>{console.error(`Release stopped: ${error.message}`);process.exitCode=1;});
