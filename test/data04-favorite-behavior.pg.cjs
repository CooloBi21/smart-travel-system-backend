require('dotenv').config({quiet:true});
const assert=require('node:assert/strict');
const {Client}=require('pg');
const {FavoritesRepository}=require('../dist/favorites/favorites.repository');
async function main(){
  const c=new Client({host:'127.0.0.1',port:Number(process.env.DB_PORT||5432),user:process.env.DB_USER,password:process.env.DB_PASSWORD,database:'smart_travel_system_v2_data03_test'});
  await c.connect();
  try {
    await c.query('BEGIN');
    const identity=(await c.query("SELECT current_database() db,coalesce(inet_server_addr() <<= inet '127.0.0.0/8',false) server_local,coalesce(inet_client_addr() <<= inet '127.0.0.0/8',false) client_local")).rows[0];
    assert.equal(identity.db,'smart_travel_system_v2_data03_test'); assert.ok(identity.server_local&&identity.client_local);
    const users=(await c.query("SELECT id FROM users WHERE email LIKE 'sts-data04-synthetic-%@example.invalid' ORDER BY id LIMIT 2")).rows;
    assert.equal(users.length,2);
    const first=users[0].id,second=users[1].id;
    const tour=(await c.query("SELECT t.id FROM tours t JOIN companies c ON c.id=t.company_id WHERE t.status='PUBLISHED' AND c.status='ACTIVE' AND NOT EXISTS(SELECT 1 FROM favorites f WHERE f.user_id=$1 AND f.tour_id=t.id) ORDER BY t.id LIMIT 1",[first])).rows[0];
    assert.ok(tour);
    const repo=new FavoritesRepository({query:(sql,args)=>c.query(sql,args)});
    const before=Number((await c.query('SELECT count(*) n FROM behavior_logs WHERE user_id=$1',[first])).rows[0].n);
    assert.equal(await repo.add(first,tour.id),true); assert.equal(await repo.add(first,tour.id),true);
    await repo.remove(second,tour.id); await repo.remove(first,tour.id); await repo.remove(first,tour.id);
    const logs=(await c.query('SELECT action_type FROM behavior_logs WHERE user_id=$1 ORDER BY id DESC LIMIT 2',[first])).rows.map(x=>x.action_type);
    assert.deepEqual(logs,['UNFAVORITE','FAVORITE']);
    assert.equal(Number((await c.query('SELECT count(*) n FROM behavior_logs WHERE user_id=$1',[first])).rows[0].n),before+2);
    await c.query('ROLLBACK');
    console.log('PASS real PostgreSQL favorite behavior writer, idempotency, ownership and rollback');
  } catch(e) { await c.query('ROLLBACK'); throw e; } finally { await c.end(); }
}
main().catch(e=>{console.error(e.message);process.exitCode=1});
