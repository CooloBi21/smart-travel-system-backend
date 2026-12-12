require('dotenv').config({quiet:true});
const {Client}=require('pg');
const {verify,snapshot}=require('./data03-restore-release-check.cjs');
const common={host:'127.0.0.1',port:Number(process.env.DB_PORT||5432),user:process.env.DB_USER,password:process.env.DB_PASSWORD};
function normalizeArray(definition) {
  const old=/\(\(ARRAY\[([^\]]+)\]\)::text\[\]\)/g;
  const restored=/\(ARRAY\[([^\]]+)\]\)/g;
  let count=0;
  function replace(pattern, token) {
    definition=definition.replace(pattern,(_,body)=>{
      count++;
      const values=body.split(', ').map(part=>{
        const match=part.match(token);
        if(!match) throw new Error('Unsupported array cast expression');
        return match[1];
      });
      return `__ARRAY_VARCHAR_TO_TEXT_${JSON.stringify(values)}__`;
    });
  }
  replace(old,/^'([A-Z_]+)'::character varying$/);
  replace(restored,/^\('([A-Z_]+)'::character varying\)::text$/);
  if(count!==1) throw new Error(`Expected exactly one recognized array cast; found ${count}`);
  return definition;
}
async function metadata(client){
  return (await client.query(`SELECT c.relname AS table_name,k.conname,k.contype,k.convalidated,k.conenforced,
    ARRAY(SELECT a.attname::text FROM unnest(k.conkey) WITH ORDINALITY x(attnum,ord) JOIN pg_attribute a ON a.attrelid=c.oid AND a.attnum=x.attnum ORDER BY x.ord) AS columns,
    ARRAY(SELECT format_type(a.atttypid,a.atttypmod) FROM unnest(k.conkey) WITH ORDINALITY x(attnum,ord) JOIN pg_attribute a ON a.attrelid=c.oid AND a.attnum=x.attnum ORDER BY x.ord) AS types
    FROM pg_constraint k JOIN pg_class c ON c.oid=k.conrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' ORDER BY c.relname,k.conname`)).rows;
}
async function evaluate(client,definition,meta,value,timeCase){
  const expr=definition.replace(/^CHECK\s*/, '');
  if(expr===definition) throw new Error('Non-CHECK expression');
  const params=meta.types.map((type,index)=>{
    if(type.startsWith('character varying')) return value;
    if(type==='timestamp with time zone') {
      const name=meta.columns[index];
      if(timeCase===0) return null;
      if(name==='started_at') return '2026-01-02T00:00:00Z';
      return timeCase===1 ? '2026-01-02T00:00:00Z' : timeCase===2 ? '2026-01-01T00:00:00Z' : '2026-01-03T00:00:00Z';
    }
    throw new Error(`Unexpected CHECK column type: ${type}`);
  });
  const select=meta.columns.map((column,index)=>`$${index+1}::${meta.types[index]} AS "${column.replaceAll('"','""')}"`).join(',');
  return (await client.query(`SELECT (${expr}) AS result FROM (SELECT ${select}) AS fixture`,params)).rows[0].result;
}
async function main(){
  const dev=new Client({...common,database:'smart_travel_system_v2'}), restore=new Client({...common,database:'smart_travel_system_v2_data03_restore_check'});
  await dev.connect();await restore.connect();
  try {
    await verify(dev,'smart_travel_system_v2');await verify(restore,'smart_travel_system_v2_data03_restore_check');
    const a=await snapshot(dev),b=await snapshot(restore);
    for(const key of ['tables','schema','indexes','sequences','history']) if(JSON.stringify(a[key])!==JSON.stringify(b[key])) throw new Error(`Mismatch: ${key}`);
    const m1=await metadata(dev),m2=await metadata(restore);
    if(JSON.stringify(m1)!==JSON.stringify(m2)) throw new Error('Constraint metadata mismatch');
    if(a.constraints.length!==b.constraints.length) throw new Error('Constraint count mismatch');
    let differences=0,cases=0;
    for(let i=0;i<a.constraints.length;i++){
      const left=a.constraints[i],right=b.constraints[i],meta=m1[i];
      if(left.table_name!==right.table_name||left.conname!==right.conname||left.convalidated!==right.convalidated) throw new Error('Constraint identity mismatch');
      if(left.definition===right.definition) continue;
      differences++;
      if(meta.contype!=='c'||!meta.convalidated||!meta.conenforced) throw new Error(`Not validated/enforced CHECK: ${left.conname}`);
      const canonical=normalizeArray(left.definition);
      if(canonical!==normalizeArray(right.definition)) throw new Error(`Structural mismatch: ${left.conname}`);
      const array=canonical.match(/__ARRAY_VARCHAR_TO_TEXT_(\[[^\]]+\])__/);
      if(!array) throw new Error(`Missing normalized array: ${left.conname}`);
      const values=[...JSON.parse(array[1]),null,'','INVALID','x','X'.repeat(300)];
      for(const value of values) for(let t=0;t<(meta.types.includes('timestamp with time zone')?4:1);t++){
        const [x,y]=await Promise.all([evaluate(dev,left.definition,meta,value,t),evaluate(restore,right.definition,meta,value,t)]);
        if(x!==y) throw new Error(`Behavior mismatch: ${left.conname}`);
        cases++;
      }
      console.log(`${left.table_name}.${left.conname}: PASS columns=${meta.columns.join(',')} types=${meta.types.join(',')}`);
    }
    if(differences!==17) throw new Error(`Expected 17 cast differences, found ${differences}`);
    console.log(JSON.stringify({status:'PASS',constraints:a.constraints.length,castDifferences:differences,behaviorCases:cases,
      tables:'MATCH',schema:'MATCH',indexes:'MATCH',sequences:'MATCH',migrationHistory:'MATCH'}));
  } finally {await dev.end();await restore.end();}
}
if(require.main===module) main().catch(e=>{console.error(`Verification stopped: ${e.message}`);process.exitCode=1;});
module.exports={normalizeArray};
