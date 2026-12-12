require('dotenv').config({quiet:true});
const {Client}=require('pg');
const {spawnSync}=require('child_process');
const fs=require('fs');
const path=require('path');
const TARGET='smart_travel_system_v2_data03_restore_check';
const BACKUP='D:\\STS_Backups\\smart_travel_system_v2_pre_data03_20261212080942118.dump';
const COMMON={host:'127.0.0.1',port:Number(process.env.DB_PORT||5432),user:process.env.DB_USER,password:process.env.DB_PASSWORD};
async function verify(client,db){
  const r=(await client.query(`SELECT current_database() AS db,COALESCE(inet_server_addr() <<= inet '127.0.0.0/8',false) AS server_local,
    COALESCE(inet_client_addr() <<= inet '127.0.0.0/8',false) AS client_local`)).rows[0];
  if(r.db!==db||!r.server_local||!r.client_local) throw new Error('Unsafe database connection');
}
async function snapshot(client,withinTransaction=false){
  if(!withinTransaction) await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  try {
    const names=(await client.query(`SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename`)).rows.map(r=>r.tablename);
    const tables={};
    for(const name of names){
      const quoted='"'+name.replaceAll('"','""')+'"';
      tables[name]=(await client.query(`SELECT count(*) AS count,md5(COALESCE(string_agg(row_to_json(x)::text,',' ORDER BY row_to_json(x)::text),'')) AS digest FROM public.${quoted} x`)).rows[0];
    }
    const schema=(await client.query(`SELECT table_name,column_name,ordinal_position,data_type,udt_name,is_nullable,column_default,character_maximum_length,numeric_precision,numeric_scale
      FROM information_schema.columns WHERE table_schema='public' ORDER BY table_name,ordinal_position`)).rows;
    const constraints=(await client.query(`SELECT c.relname AS table_name,k.conname,pg_get_constraintdef(k.oid) AS definition,k.convalidated,k.conenforced
      FROM pg_constraint k JOIN pg_class c ON c.oid=k.conrelid JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='public' ORDER BY c.relname,k.conname`)).rows;
    const indexes=(await client.query("SELECT tablename,indexname,indexdef FROM pg_indexes WHERE schemaname='public' ORDER BY tablename,indexname")).rows;
    const sequences={};
    const seq=(await client.query("SELECT sequencename FROM pg_sequences WHERE schemaname='public' ORDER BY sequencename")).rows;
    for(const {sequencename} of seq){const quoted='"'+sequencename.replaceAll('"','""')+'"';sequences[sequencename]=(await client.query(`SELECT last_value,is_called FROM public.${quoted}`)).rows[0];}
    const history=(await client.query('SELECT version,checksum FROM schema_migrations ORDER BY version')).rows;
    if(!withinTransaction) await client.query('ROLLBACK');
    return {tables,schema,constraints,indexes,sequences,history};
  } catch(e){if(!withinTransaction) await client.query('ROLLBACK');throw e;}
}
async function main(){
  if(!fs.statSync(BACKUP).isFile()) throw new Error('Backup is not a file');
  const admin=new Client({...COMMON,database:'postgres'});await admin.connect();
  try {await verify(admin,'postgres');const exists=await admin.query('SELECT 1 FROM pg_database WHERE datname=$1',[TARGET]);
    if(exists.rowCount) throw new Error('Restore database already exists; no changes made');
    await admin.query('CREATE DATABASE smart_travel_system_v2_data03_restore_check');
  } finally {await admin.end();}
  const restoreClient=new Client({...COMMON,database:TARGET});await restoreClient.connect();
  try {await verify(restoreClient,TARGET);const r=await restoreClient.query("SELECT count(*) AS n FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN ('r','v','m','S')");
    if(Number(r.rows[0].n)!==0) throw new Error('Restore database is not empty');
  } finally {await restoreClient.end();}
  const env={...process.env,PGHOST:COMMON.host,PGPORT:String(COMMON.port),PGUSER:COMMON.user,PGPASSWORD:COMMON.password,PGDATABASE:TARGET,PGSSLMODE:'disable'};
  for(const key of ['PGSERVICE','PGSERVICEFILE','PGOPTIONS','PGHOSTADDR']) delete env[key];
  const result=spawnSync(path.join('C:\\Program Files\\PostgreSQL\\18\\bin','pg_restore.exe'),
    ['--exit-on-error','--no-owner','--no-privileges','--dbname',TARGET,BACKUP],{env,encoding:'utf8',timeout:180000,maxBuffer:4*1024*1024});
  if(result.error||result.status!==0) throw new Error(`Restore failed: ${result.error?.message||result.stderr}`);
  const dev=new Client({...COMMON,database:'smart_travel_system_v2'}), restored=new Client({...COMMON,database:TARGET});
  await dev.connect();await restored.connect();
  try {
    await verify(dev,'smart_travel_system_v2');await verify(restored,TARGET);
    const a=await snapshot(dev),b=await snapshot(restored);
    const expected={destinations:'14',tours:'34',bookings:'17',payments:'19'};
    for(const [table,count] of Object.entries(expected)) if(b.tables[table]?.count!==count) throw new Error(`Unexpected restored ${table} count`);
    const baseline={destinations:'3e6324bd791c4a9d44861518c90aab82',tours:'a12a3e2ba4a010c3c5341d80bc949711',
      bookings:'c075cc0977de52d2d3de91950466f8dd',payments:'5648503a3f39754fa6060eaeb2c175e7'};
    for(const [table,digest] of Object.entries(baseline)) if(b.tables[table]?.digest!==digest||a.tables[table]?.digest!==digest) throw new Error(`Baseline mismatch: ${table}`);
    for(const key of ['tables','schema','constraints','indexes','sequences','history']) if(JSON.stringify(a[key])!==JSON.stringify(b[key])) throw new Error(`Restore/Development mismatch: ${key}`);
    console.log(JSON.stringify({restore:TARGET,result:'PASS',counts:expected,tables:Object.keys(b.tables).length,
      schema:'MATCH',constraints:'MATCH',indexes:'MATCH',sequences:'MATCH',history:'MATCH',tableDigests:'MATCH'}));
  } finally {await dev.end();await restored.end();}
}
if(require.main===module) main().catch(e=>{console.error(`Restore verification stopped: ${e.message}`);process.exitCode=1;});
module.exports={verify,snapshot};
