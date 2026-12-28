const test=require('node:test');
const assert=require('node:assert/strict');
process.env.STS_MIGRATION_NO_DOTENV='true';
const {assertMigrationApplyTarget}=require('../database/scripts/migrate.js');
const {PartnersService}=require('../dist/partners/partners.service.js');
const {AuthService}=require('../dist/auth/auth.service.js');
const bcrypt=require('bcryptjs');
const local='smart_travel_system_v2_data03_test';
const pending=[{file:'017_in_app_notifications.sql',status:'SKIP'},{file:'018_partner_onboarding.sql',status:'APPLY'}];
test('018 restricted to isolated test with 017 applied',()=>{
 assert.doesNotThrow(()=>assertMigrationApplyTarget(pending,local,'apply',false));
 assert.throws(()=>assertMigrationApplyTarget(pending,'smart_travel_system_v2','apply',false));
 assert.throws(()=>assertMigrationApplyTarget(pending,'smart_travel_system_v2','apply-notifications-017',true));
 assert.throws(()=>assertMigrationApplyTarget([{file:'018_partner_onboarding.sql',status:'APPLY'}],local,'apply',false));
 assert.throws(()=>assertMigrationApplyTarget([...pending,{file:'015_travel_styles.sql',status:'APPLY'}],local,'apply',false));
});
test('submission writes application and audit only, does not create users or send email',async()=>{
 const calls=[];
 const db={withTransaction:async cb=>cb({query:async(sql,params)=>{calls.push([sql,params]);return sql.includes('FOR UPDATE OF u')?{rows:[{email:'rep@example.org'}]}:sql.includes('RETURNING id,status')?{rows:[{id:42,status:'PENDING'}]}:{rows:[],rowCount:0};}})};
 const service=new PartnersService(db,{enqueuePartnerMessage(){throw Error('unexpected email');}});
 const result=await service.submit(7,{companyName:'Demo Partner',taxCode:'1234567890',representative:'Demo Representative',phone:'0900000000',address:'Demo address'});
 assert.deepEqual(result,{id:42,status:'PENDING'});
 assert.equal(calls.length,3);
 assert.match(calls[1][0],/INSERT INTO public.company_applications/);
 assert.equal(calls[1][1][3],'rep@example.org');
 assert.equal(calls[1][1][7],7);
 assert.equal(calls[2][1][1],7);
 assert.ok(calls.every(([sql])=>!sql.includes('INSERT INTO public.users')));
});
test('approval stores hashed invitation and queues email, not account',async()=>{
 const calls=[];let mail;
 const row={id:42,status:'PENDING',email:'rep@example.org',company_name:'Demo Partner',invitation_version:0};
 const db={withTransaction:async cb=>cb({query:async(sql,params)=>{calls.push([sql,params]);return sql.includes('FOR UPDATE')?{rows:[row]}:{rows:[],rowCount:0};}})};
 const s=new PartnersService(db,{enqueuePartnerMessage:async(_c,input)=>{mail=input;}});
 assert.deepEqual(await s.decide(42,1,{status:'APPROVED',note:''}),{id:42,status:'APPROVED',emailQueued:true});
 assert.match(mail.activationToken,/^[a-f0-9]{64}$/);
 const update=calls.find(([sql])=>sql.includes('activation_hash='));
 assert.equal(update[1][3],require('node:crypto').createHash('sha256').update(mail.activationToken).digest('hex'));
 assert.notEqual(update[1][3],mail.activationToken);
 assert.ok(calls.every(([sql])=>!sql.includes('INSERT INTO public.users')));
});
test('non-pending decision cannot approve twice',async()=>{
 const s=new PartnersService({withTransaction:cb=>cb({query:async()=>({rows:[{id:42,status:'APPROVED'}]})})},{});
 await assert.rejects(s.decide(42,1,{status:'APPROVED',note:''}),e=>e.getStatus()===409);
});
test('invalid activation token cannot write company or user',async()=>{
 let requests=0;
 const s=new PartnersService({withTransaction:cb=>cb({query:async()=>{requests++;return{rows:[]};}})},{});
 await assert.rejects(s.activate({token:'a'.repeat(64),password:'DemoPass123'}),e=>e.getStatus()===400);
 assert.equal(requests,1);
});
test('customer cannot log in to company portal even with correct password',async()=>{
 const hash=await bcrypt.hash('DemoPass123',4);
 const auth=new AuthService({findByEmail:async()=>({id:1,roleCode:'CUSTOMER',passwordHash:hash,isActive:true})},{signAsync:()=>{throw Error('must not issue token');}},{});
 await assert.rejects(auth.login({email:'demo@example.org',password:'DemoPass123',portal:'COMPANY_ADMIN'}),e=>e.getStatus()===403);
});

test('019 is isolated to LOCAL TEST with 017 and 018 applied',()=>{
 const plan=[{file:'017_in_app_notifications.sql',status:'SKIP'},{file:'018_partner_onboarding.sql',status:'SKIP'},{file:'019_partner_account_link.sql',status:'APPLY'}];
 assert.doesNotThrow(()=>assertMigrationApplyTarget(plan,local,'apply',false));
 assert.throws(()=>assertMigrationApplyTarget(plan,'smart_travel_system_v2','apply',false));
 assert.throws(()=>assertMigrationApplyTarget(plan,'smart_travel_system_v2','apply-notifications-017',true));
 assert.throws(()=>assertMigrationApplyTarget(plan.slice(1),local,'apply',false));
 assert.throws(()=>assertMigrationApplyTarget([...plan,{file:'015_travel_styles.sql',status:'APPLY'}],local,'apply',false));
});
test('linked approval queues invitation for existing customer',async()=>{
 const row={id:42,applicant_user_id:7,status:'PENDING',email:'rep@example.org',company_name:'Demo Partner',invitation_version:0};
 let mail;
 const db={withTransaction:cb=>cb({query:async(sql)=>{
   if(sql.includes('FOR UPDATE OF u')) return {rows:[{email:row.email}]};
   if(sql.includes('FOR UPDATE')) return {rows:[row]};
   return {rows:[]};
 }})};
 const service=new PartnersService(db,{enqueuePartnerMessage:async(_c,input)=>{mail=input;}});
 await service.decide(42,1,{status:'APPROVED',note:''});
 assert.equal(mail.recipient,row.email);
 assert.match(mail.activationToken,/^[a-f0-9]{64}$/);
});
test('linked activation promotes the same id without inserting user or changing password',async()=>{
 const hash=await bcrypt.hash('DemoPass123',4);
 const row={id:42,applicant_user_id:7,email:'rep@example.org',company_name:'Demo Partner',phone:'0900000000'};
 const calls=[];
 const db={withTransaction:cb=>cb({query:async(sql,params)=>{
   calls.push([sql,params]);
   if(sql.includes('activation_hash=$1'))return {rows:[row]};
   if(sql.includes('FOR UPDATE OF u'))return {rows:[{email:row.email,password_hash:hash}]};
   if(sql.includes('FROM public.bookings'))return {rows:[],rowCount:0};
   if(sql.includes('UPDATE public.users'))return {rows:[{id:7}]};
   if(sql.includes('INSERT INTO public.companies'))return {rows:[{id:12}]};
   return {rows:[]};
 }})};
 const service=new PartnersService(db,{});
 assert.deepEqual(await service.activate({token:'a'.repeat(64),password:'DemoPass123'}),{status:'ACTIVATED'});
 assert.ok(!calls.some(([sql])=>sql.includes('INSERT INTO public.users')));
 assert.equal(calls.find(([sql])=>sql.includes('INSERT INTO public.companies'))[1][0],7);
 assert.equal(calls.find(([sql])=>sql.includes('UPDATE public.users'))[1][0],7);
 assert.ok(!calls.some(([sql])=>sql.includes('SET password_hash')));
});
test('linked activation rejects wrong password or open bookings before granting role',async()=>{
 const hash=await bcrypt.hash('DemoPass123',4);
 const row={id:42,applicant_user_id:7,email:'rep@example.org'};
 const calls=[];
 const service=new PartnersService({withTransaction:cb=>cb({query:async(sql)=>{
   calls.push(sql);
   if(sql.includes('activation_hash=$1'))return {rows:[row]};
   if(sql.includes('FOR UPDATE OF u'))return {rows:[{email:row.email,password_hash:hash}]};
   if(sql.includes('FROM public.bookings'))return {rows:[{}],rowCount:1};
   throw Error('unexpected write');
 }})},{});
 await assert.rejects(service.activate({token:'a'.repeat(64),password:'WrongPass123'}),e=>e.getStatus()===400);
 await assert.rejects(service.activate({token:'a'.repeat(64),password:'DemoPass123'}),e=>e.getStatus()===409);
 assert.ok(!calls.some(sql=>sql.includes('UPDATE public.users')));
});
test('my application query is ownership-scoped',async()=>{
 const s=new PartnersService({query:async(sql,params)=>{
   assert.match(sql,/WHERE applicant_user_id=\$1/);
   assert.deepEqual(params,[7]);
   return {rows:[{id:42,status:'PENDING'}]};
 }},{});
 assert.deepEqual(await s.myApplication(7),{id:42,status:'PENDING'});
});
test('JWT with obsolete role must not acquire newly granted privileges',async()=>{
 const {JwtStrategy}=require('../dist/auth/strategies/jwt.strategy.js');
 const strategy=new JwtStrategy({getOrThrow:()=> 'unit-test-secret-not-production'},{
   findById:async()=>({id:7,email:'rep@example.org',fullName:'Demo',roleCode:'COMPANY_ADMIN',isActive:true})
 });
 await assert.rejects(strategy.validate({sub:7,email:'rep@example.org',roleCode:'CUSTOMER'}),e=>e.getStatus()===401);
 assert.equal((await strategy.validate({sub:7,email:'rep@example.org',roleCode:'COMPANY_ADMIN'})).roleCode,'COMPANY_ADMIN');
});

test('020 requires LOCAL TEST with 017–019 applied and no other pending migration',()=>{
 const plan=[{file:'017_in_app_notifications.sql',status:'SKIP'},{file:'018_partner_onboarding.sql',status:'SKIP'},{file:'019_partner_account_link.sql',status:'SKIP'},{file:'020_partner_feedback_notifications.sql',status:'APPLY'}];
 assert.doesNotThrow(()=>assertMigrationApplyTarget(plan,local,'apply',false));
 assert.throws(()=>assertMigrationApplyTarget(plan,'smart_travel_system_v2','apply',false));
 assert.throws(()=>assertMigrationApplyTarget(plan,'smart_travel_system_v2','apply-notifications-017',true));
 assert.throws(()=>assertMigrationApplyTarget(plan.filter(item=>!item.file.startsWith('019')),local,'apply',false));
 assert.throws(()=>assertMigrationApplyTarget([...plan,{file:'015_travel_styles.sql',status:'APPLY'}],local,'apply',false));
});
test('my-application exposes editable fields but no email credentials or activation hash',async()=>{
 const expected={id:42,company_name:'Example',tax_code:'1234567890',representative:'Demo',phone:'0900000000',address:'Example address',description:'Demo',status:'NEED_INFO',review_note:'Correct the address'};
 const s=new PartnersService({query:async(sql,params)=>{
   assert.match(sql,/WHERE applicant_user_id=\$1/);
   assert.deepEqual(params,[7]);
   for(const field of ['tax_code','representative','phone','address','description','review_note']) assert.ok(sql.includes(field));
   assert.doesNotMatch(sql,/activation_hash|password_hash/);
   return {rows:[expected]};
 }},{});
 assert.deepEqual(await s.myApplication(7),expected);
});

test('signed-in activation is scoped to approved unexpired applicant and promotes same user',async()=>{
 const hash=await bcrypt.hash('DemoPass123',4);
 const row={id:42,applicant_user_id:7,email:'rep@example.org',company_name:'Demo Partner'};
 const calls=[];
 const service=new PartnersService({withTransaction:cb=>cb({query:async(sql,params)=>{
   calls.push([sql,params]);
   if(sql.includes('FROM public.company_applications')){
     assert.match(sql,/applicant_user_id=\$1 AND status='APPROVED'/);
     assert.match(sql,/activation_expires_at>now\(\) FOR UPDATE/);
     assert.deepEqual(params,[7]);
     return {rows:[row]};
   }
   if(sql.includes('FOR UPDATE OF u'))return {rows:[{email:row.email,password_hash:hash}]};
   if(sql.includes('FROM public.bookings'))return {rows:[],rowCount:0};
   if(sql.includes('UPDATE public.users'))return {rows:[{id:7}]};
   if(sql.includes('INSERT INTO public.companies'))return {rows:[{id:12}]};
   return {rows:[]};
 }})},{});
 assert.deepEqual(await service.activateMyApplication(7,{password:'DemoPass123'}),{status:'ACTIVATED'});
 assert.equal(calls.find(([sql])=>sql.includes('UPDATE public.users'))[1][0],7);
 assert.ok(!calls.some(([sql])=>sql.includes('INSERT INTO public.users')||sql.includes('SET password_hash')));
 assert.match(calls.find(([sql])=>sql.includes('UPDATE public.company_applications'))[0],/activation_hash=NULL/);
});
test('signed-in activation refuses missing or foreign approval without writes',async()=>{
 for(const rows of [[],[{id:42,applicant_user_id:8}]]){
   const service=new PartnersService({withTransaction:cb=>cb({query:async(sql)=>{
     assert.match(sql,/SELECT \* FROM public.company_applications/);
     return {rows};
   }})},{});
   await assert.rejects(service.activateMyApplication(7,{password:'DemoPass123'}),e=>e.getStatus()===400);
 }
});
