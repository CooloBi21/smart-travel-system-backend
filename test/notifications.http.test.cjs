'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const bcrypt = require('bcryptjs');
const { Module } = require('@nestjs/common');
const { NestFactory } = require('@nestjs/core');
const { ConfigService } = require('@nestjs/config');
const { JwtModule, JwtService } = require('@nestjs/jwt');
const { PassportModule } = require('@nestjs/passport');
const { NotificationsController } = require('../dist/notifications/notifications.controller');
const { NotificationsService } = require('../dist/notifications/notifications.service');
const { AuthController } = require('../dist/auth/auth.controller');
const { AuthService } = require('../dist/auth/auth.service');
const { UsersRepository } = require('../dist/auth/repositories/users.repository');
const { JwtStrategy } = require('../dist/auth/strategies/jwt.strategy');

test('notification HTTP endpoints use actual login and JWT guards (mock persistence, no external services)', async (t) => {
  const secret = randomUUID(), password = randomUUID();
  const hash = await bcrypt.hash(password, 4);
  const users = ['CUSTOMER', 'CUSTOMER', 'COMPANY_ADMIN', 'PLATFORM_ADMIN'].map((roleCode, index) => ({
    id: index + 1, email: `notification-${index}@example.invalid`, fullName: 'Mock test',
    passwordHash: hash, isActive: true, roleCode,
  }));
  const records = new Map();
  const add = (userId, fields = {}) => {
    const id = records.size + 1;
    records.set(id, { id, userId, eventType: 'LOGIN_SUCCESS', title: 'Đăng nhập thành công',
      message: 'Mock test notification', href: '/account', createdAt: new Date().toISOString(), readAt: null, ...fields });
    return id;
  };
  const store = { query: async (sql, args) => {
    if (sql.startsWith('SELECT public.sts_notify_customer')) { add(args[0]); return { rows: [] }; }
    if (sql.includes('jsonb_agg')) {
      const all = [...records.values()].filter((row) => row.userId === args[0]).sort((a,b) => b.id-a.id);
      return { rows: [{ total: all.length, unreadCount: all.filter((row) => !row.readAt).length,
        items: all.slice(args[1],args[1]+30).map(({userId,...row}) => { assert.ok(userId); return row; }) }] };
    }
    if (sql.includes('COALESCE(read_at,now())')) {
      const row=records.get(args[0]); if(!row || row.userId!==args[1]) return {rows:[]};
      row.readAt ||= new Date().toISOString(); return {rows:[{id:row.id,readAt:row.readAt}]};
    }
    if (sql.startsWith('UPDATE public.notifications')) {
      let rowCount=0;
      for(const row of records.values()) if(row.userId===args[0] && !row.readAt){row.readAt=new Date().toISOString();rowCount++;}
      return {rows:[],rowCount};
    }
    throw new Error('Unexpected mock SQL');
  } };
  const userRepository = { findById: async (id) => users.find((u)=>u.id===id),
    findByEmail: async (email) => users.find((u)=>u.email===email) };
  const notifications = new NotificationsService(store);
  const jwt = new JwtService({secret});
  const auth = new AuthService(userRepository,jwt,{},undefined,undefined,notifications);
  class MockHttpModule {}
  Module({ imports: [PassportModule.register({defaultStrategy:'jwt'}),JwtModule.register({secret})],
    controllers: [AuthController,NotificationsController], providers: [
      {provide:ConfigService,useValue:{getOrThrow:()=>secret}},
      {provide:UsersRepository,useValue:userRepository},{provide:AuthService,useValue:auth},
      {provide:NotificationsService,useValue:notifications},JwtStrategy,
    ] })(MockHttpModule);
  const app=await NestFactory.create(MockHttpModule,{logger:false,abortOnError:false});
  try {
    app.setGlobalPrefix('api'); await app.listen(0,'127.0.0.1'); const base=await app.getUrl();
    const login=async(index,pw=password)=>fetch(`${base}/api/auth/login`,{method:'POST',
      headers:{'Content-Type':'application/json'},body:JSON.stringify({email:users[index].email,password:pw})});
    const request=(path='',token,method='GET')=>fetch(`${base}/api/notifications${path}`,{
      method,headers:token?{Authorization:`Bearer ${token}`}:{},
    });
    await t.test('anonymous 401; bad password creates no notification',async()=>{
      assert.equal((await request()).status,401); assert.equal((await login(0,'wrong')).status,401); assert.equal(records.size,0);
    });
    const tokens=[];
    for(let i=0;i<users.length;i++){const response=await login(i);assert.equal(response.status,200);tokens.push((await response.json()).accessToken);}
    await t.test('Customer login emits exactly one event; admin roles rejected with 403',async()=>{
      assert.equal(records.size,2);
      assert.equal((await request('',tokens[2])).status,403); assert.equal((await request('',tokens[3])).status,403);
    });
    await t.test('empty inbox returns a usable page',async()=>{
      records.clear(); const data=await (await request('',tokens[0])).json();
      assert.deepEqual(data,{items:[],total:0,unreadCount:0,page:1,pageSize:30});
    });
    for(let i=0;i<31;i++)add(1); const otherId=add(2);
    await t.test('pagination and caller-supplied userId never cross account boundary',async()=>{
      const first=await (await request('?page=1&userId=2',tokens[0])).json();
      const second=await (await request('?page=2',tokens[0])).json();
      assert.equal(first.total,31); assert.equal(first.items.length,30); assert.equal(second.items.length,1);
      assert.ok(first.items.every((row)=>row.id!==otherId));
      assert.equal((await request('?page=-1',tokens[0])).status,400);
      assert.equal((await request('/-1/read',tokens[0],'PATCH')).status,400);
    });
    await t.test('cross-account read 404; own read is idempotent and persists across GET',async()=>{
      assert.equal((await request(`/${otherId}/read`,tokens[0],'PATCH')).status,404);
      assert.equal((await request('/1/read',tokens[0],'PATCH')).status,200);
      const readAt=records.get(1).readAt;
      assert.equal((await request('/1/read',tokens[0],'PATCH')).status,200); assert.equal(records.get(1).readAt,readAt);
      assert.equal((await (await request('',tokens[0])).json()).unreadCount,30);
    });
    await t.test('read-all keeps history, scopes owner and session restore creates no login event',async()=>{
      assert.equal((await request('/read-all',tokens[0],'PATCH')).status,200);
      const data=await (await request('',tokens[0])).json(); assert.equal(data.total,31);assert.equal(data.unreadCount,0);
      assert.equal(records.get(otherId).readAt,null);
      const size=records.size;
      const me=await fetch(`${base}/api/auth/me`,{headers:{Authorization:`Bearer ${tokens[0]}`}});
      assert.equal(me.status,200); assert.equal(records.size,size);
    });
    await t.test('logout/login retains historical inbox and adds only actual login event',async()=>{
      assert.equal((await login(0)).status,200);
      assert.equal((await (await request('',tokens[0])).json()).total,32);
    });
  } finally { await app.close(); }
});
