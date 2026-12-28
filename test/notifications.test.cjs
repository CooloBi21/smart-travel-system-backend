'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const { Reflector } = require('@nestjs/core');
const { NotificationsService } = require('../dist/notifications/notifications.service');
const { NotificationsController } = require('../dist/notifications/notifications.controller');
const { NotificationsWorker } = require('../dist/notifications/notifications.worker');
const { AuthService } = require('../dist/auth/auth.service');
const { RolesGuard } = require('../dist/auth/guards/roles.guard');

test('real NotificationsModule resolves its guards and paused worker without an AuthModule cycle', async () => {
  const { Module, Global } = require('@nestjs/common');
  const { NestFactory } = require('@nestjs/core');
  const { ConfigService } = require('@nestjs/config');
  const { DatabaseService } = require('../dist/database/database.service');
  const { NotificationsModule } = require('../dist/notifications/notifications.module');
  class TestDependencies {}
  Global()(TestDependencies);
  Module({providers:[{provide:DatabaseService,useValue:{query(){throw new Error('Unexpected startup database write');}}},
    {provide:ConfigService,useValue:{get:()=> 'true'}}],exports:[DatabaseService,ConfigService]})(TestDependencies);
  class Root {}
  Module({imports:[TestDependencies,NotificationsModule]})(Root);
  const app = await NestFactory.createApplicationContext(Root,{logger:false,abortOnError:false});
  await app.close();
});

test('inbox is paginated by 30 with parameterized authenticated ownership', async () => {
  const calls = [];
  const svc = new NotificationsService({ query: async (...args) => {
    calls.push(args); return { rows: [{ total: 65, unreadCount: 4, items: [] }] };
  } });
  const response = await new NotificationsController(svc).list({ id: 7 }, '2');
  assert.deepEqual(calls[0][1], [7, 30]);
  assert.match(calls[0][0], /ORDER BY created_at DESC,id DESC LIMIT 30 OFFSET \$2/);
  assert.equal(response.pageSize, 30); assert.equal(response.total, 65);
});

test('invalid pagination does not issue database queries', async () => {
  const svc = new NotificationsService({ query() { throw new Error('query should not run'); } });
  for (const page of ['0', '-1', '1.5', '1;SELECT', '9007199254740992', '1000001']) {
    await assert.rejects(svc.list(7, page), { status: 400 });
  }
});

test('read and read-all updates are scoped; idempotent read does not delete history', async () => {
  const calls = [];
  const svc = new NotificationsService({ query: async (...args) => {
    calls.push(args); return { rows: [{ id: 12, readAt: '2026-12-27' }], rowCount: 3 };
  } });
  await svc.markRead(7, 12); await svc.markAllRead(7);
  assert.deepEqual(calls[0][1], [12, 7]); assert.match(calls[0][0], /user_id=\$2/);
  assert.match(calls[0][0], /COALESCE\(read_at,now\(\)\)/);
  assert.deepEqual(calls[1][1], [7]); assert.match(calls[1][0], /user_id=\$1 AND read_at IS NULL/);
  assert.ok(calls.every(([sql]) => !/DELETE/.test(sql)));
});

test('another customer notification ID returns 404 without disclosing it', async () => {
  const svc = new NotificationsService({ query: async () => ({ rows: [] }) });
  await assert.rejects(svc.markRead(9, 12), { status: 404 });
  await assert.rejects(svc.markRead(9, -1), { status: 400 });
});

test('controller RBAC rejects Company and Platform roles and permits Customer', () => {
  const guard = new RolesGuard(new Reflector());
  for (const roleCode of ['CUSTOMER', 'COMPANY_ADMIN', 'PLATFORM_ADMIN']) {
    const context = { getHandler: () => NotificationsController.prototype.list,
      getClass: () => NotificationsController,
      switchToHttp: () => ({ getRequest: () => ({ user: { id: 7, roleCode } }) }) };
    if (roleCode === 'CUSTOMER') assert.equal(guard.canActivate(context), true);
    else assert.throws(() => guard.canActivate(context), { status: 403 });
  }
  const guards = Reflect.getMetadata('__guards__', NotificationsController);
  assert.ok(guards.some((guardClass) => guardClass.name === 'JwtAuthGuard'));
});

test('successful login creates exactly one persisted event; profile restore creates none', async () => {
  const events = [];
  const user = { id: 7, email: 'notification@example.invalid', passwordHash: await bcrypt.hash('mock-password', 4),
    fullName: 'Mock', isActive: true, roleCode: 'CUSTOMER' };
  const svc = new AuthService({ findByEmail: async () => user, findById: async () => user },
    { signAsync: async () => 'mock-token' }, {}, undefined, undefined,
    { loginSucceeded: async (id) => events.push(id) });
  await svc.login({ email: user.email, password: 'mock-password' });
  await svc.getProfile(7); await svc.getProfile(7);
  assert.deepEqual(events, [7]);
  await assert.rejects(svc.login({ email: user.email, password: 'wrong' }), { status: 401 });
  user.isActive = false;
  await assert.rejects(svc.login({ email: user.email, password: 'mock-password' }), { status: 403 });
  assert.deepEqual(events, [7]);
});

test('login does not return success if persistence fails; admin login creates no Customer event', async () => {
  const user = { id: 8, email: 'mock@example.invalid', passwordHash: await bcrypt.hash('mock-password', 4), isActive: true, roleCode: 'CUSTOMER' };
  const svc = new AuthService({ findByEmail: async () => user }, { signAsync: async () => 'mock-token' }, {}, undefined, undefined,
    { loginSucceeded: async () => { throw new Error('notification persistence failed'); } });
  await assert.rejects(svc.login({ email: user.email, password: 'mock-password' }), /persistence failed/);
  user.roleCode = 'COMPANY_ADMIN';
  assert.equal((await svc.login({ email: user.email, password: 'mock-password' })).accessToken, 'mock-token');
});

test('different actual logins have unique event keys', async () => {
  const keys = [];
  const svc = new NotificationsService({ query: async (sql, params) => { keys.push(params[1]); return { rows: [] }; } });
  await svc.loginSucceeded(7); await svc.loginSucceeded(7);
  assert.notEqual(keys[0], keys[1]);
});

test('reminders preserve VN calendar, snapshot date, eligibility and stable deduplication', async () => {
  let query;
  await new NotificationsService({ query: async (sql) => { query = sql; return { rows: [] }; } }).createDepartureReminders();
  assert.match(query, /Asia\/Ho_Chi_Minh/);
  assert.match(query, /today.day\+3/);
  assert.match(query, /b.status='CONFIRMED'/);
  assert.match(query, /COALESCE\(b.departure_date_snapshot,d.departure_date\)/);
  assert.match(query, /ON CONFLICT\(user_id,event_key\) DO NOTHING/);
});

test('worker pause, no overlap, recovery after a failed tick and shutdown', async () => {
  let count = 0; let complete;
  const svc = { createDepartureReminders: () => { count++; return new Promise((resolve) => { complete = resolve; }); } };
  const paused = new NotificationsWorker(svc, { get: () => 'true' });
  paused.onModuleInit(); await paused.onModuleDestroy(); assert.equal(count, 0);
  const worker = new NotificationsWorker(svc, { get: () => 'false' });
  const a = worker.tick(); const b = worker.tick();
  assert.equal(count, 1); complete(); await Promise.all([a, b]);
  svc.createDepartureReminders = async () => { throw new Error('mock outage'); };
  await worker.tick();
  svc.createDepartureReminders = async () => { count++; };
  await worker.tick(); assert.equal(count, 2);
  await worker.onModuleDestroy();
});

test('migration runner limits pending 017 to LOCAL TEST and preserves deferred 014', () => {
  // Avoid dotenv/environment loading when testing pure migration guards.
  const fs = require('node:fs'); const vm = require('node:vm');
  const path = require('node:path');
  const filename = path.resolve('database/scripts/migrate.js');
  const moduleMock = { exports: {} };
  const localRequire = (name) => name === 'dotenv' ? { config() {} } : require(name);
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { require: localRequire, module: moduleMock,
    exports: moduleMock.exports, process, console, URL }, { filename });
  const { assertMigrationApplyTarget } = moduleMock.exports;
  const plan = [ { file: '014_payment_gateway_lifecycle.sql', status: 'DEFERRED' },
    { file: '016_email_outbox.sql', status: 'SKIP' }, { file: '017_in_app_notifications.sql', status: 'APPLY' } ];
  assert.doesNotThrow(() => assertMigrationApplyTarget(plan, 'smart_travel_system_v2_data03_test', 'apply'));
  for (const db of ['smart_travel_system_v2', 'smart_travel_system_v2_test']) {
    assert.throws(() => assertMigrationApplyTarget(plan, db, 'apply'), /restricted/);
  }
  assert.throws(() => assertMigrationApplyTarget(plan, 'smart_travel_system_v2_data03_test', 'apply', true), /restricted/);
  assert.throws(() => assertMigrationApplyTarget([...plan, { file: '015_travel_styles.sql', status: 'APPLY' }],
    'smart_travel_system_v2_data03_test', 'apply'), /only pending/);
  assert.equal(plan[0].status, 'DEFERRED');
});
