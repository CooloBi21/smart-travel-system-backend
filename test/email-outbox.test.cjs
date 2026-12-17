'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { EmailNotificationsService } = require('../dist/email-notifications/email-notifications.service.js');
const { EmailManagementService } = require('../dist/email-notifications/email-management.service.js');
const { EmailManagementController } = require('../dist/email-notifications/email-management.controller.js');
const { EmailOutboxWorker } = require('../dist/email-notifications/email-outbox.worker.js');
const { EmailOutboxRepository } = require('../dist/email-notifications/email-outbox.repository.js');
const { ResendEmailError } = require('../dist/email-notifications/resend-email.provider.js');
const { AuthService } = require('../dist/auth/auth.service.js');
const {
  assertCloudDatabaseIdentity,
  assertCloudEmail016Approval,
  assertMigrationApplyTarget,
  buildCloudConnectionConfig,
  getMode,
} = require('../database/scripts/migrate.js');

function config(values = {}) { return { get: (key) => values[key] }; }

test('email capture snapshots the effective test recipient and immutable provider payload', async () => {
  let query;
  const outbox = { enqueue: async (_client, input) => { query = input; } };
  const service = new EmailNotificationsService(config({
    EMAIL_ENABLED: 'true', EMAIL_TEST_MODE: 'true', EMAIL_TEST_RECIPIENT: 'qa@example.invalid',
    EMAIL_PROVIDER: 'mock', EMAIL_IDEMPOTENCY_NAMESPACE: 'local-test',
    EMAIL_FROM_ADDRESS: 'noreply@example.invalid', FRONTEND_URL: 'https://sts.example.test',
  }), outbox);
  await service.enqueueWelcome({ query: async () => ({ rows: [] }) }, {
    userId: 20, email: 'customer@example.invalid', fullName: 'Test User',
  });
  assert.equal(query.eventKey, 'welcome:20');
  assert.equal(query.recipient, 'qa@example.invalid');
  assert.equal(query.testMode, true);
  assert.equal(query.payload.to, 'qa@example.invalid');
  assert.equal(query.payload.idempotencyKey, 'local-test:welcome:20');
  assert.match(query.payload.subject, /^\[TEST\]/);
});

test('LOCAL TEST and CLOUD receive distinct stable provider idempotency keys for the same event', async () => {
  const records = [];
  const outbox = { enqueue: async (_client, input) => { records.push(input); } };
  const makeService = (namespace, target, host) => new EmailNotificationsService(config({
    EMAIL_ENABLED: 'true', EMAIL_TEST_MODE: 'true', EMAIL_TEST_RECIPIENT: 'qa@example.invalid',
    EMAIL_PROVIDER: 'mock', EMAIL_IDEMPOTENCY_NAMESPACE: namespace,
    DB_TARGET_NAME: target, DB_HOST: host,
    EMAIL_FROM_ADDRESS: 'noreply@example.invalid', FRONTEND_URL: 'https://sts.example.test',
  }), outbox);
  const event = { userId: 205, email: 'customer@example.invalid', fullName: 'Test User' };
  const client = { query: async () => ({ rows: [] }) };
  await makeService('local-test', 'smart_travel_system_v2_data03_test', '127.0.0.1').enqueueWelcome(client, event);
  await makeService('cloud-demo', 'smart_travel_system_v2', 'render-db.internal').enqueueWelcome(client, event);
  const bookingClient = { query: async () => ({ rows: [{
    bookingId: 693, userId: 205, customerName: 'Test User', recipient: 'customer@example.invalid',
    tourName: 'Test Tour', companyName: 'Test Company', destinationName: 'Test Destination',
    departureDate: '2027-01-15', durationDays: 2, guestCount: 1, totalAmount: 100000,
    paymentMethod: 'SIMULATED', paidAt: '2026-12-17T00:00:00Z',
  }] }) };
  await makeService('local-test').enqueueBookingConfirmation(bookingClient, 693);
  await makeService('cloud-demo').enqueueBookingConfirmation(bookingClient, 693);

  assert.equal(records[0].eventKey, records[1].eventKey, 'database event identity remains stable');
  assert.equal(records[0].payload.idempotencyKey, 'local-test:welcome:205');
  assert.equal(records[1].payload.idempotencyKey, 'cloud-demo:welcome:205');
  assert.notEqual(records[0].payload.idempotencyKey, records[1].payload.idempotencyKey);
  assert.equal(records[2].eventKey, 'booking-confirmation:693');
  assert.equal(records[2].payload.idempotencyKey, 'local-test:booking-confirmation:693');
  assert.equal(records[3].payload.idempotencyKey, 'cloud-demo:booking-confirmation:693');
  await assert.rejects(
    makeService('local-test', 'smart_travel_system_v2', 'render-db.internal').enqueueWelcome(client, event),
    /namespace does not match CLOUD/,
  );
});

test('email capture rejects a missing or malformed provider-key namespace', async () => {
  let calls = 0;
  const service = new EmailNotificationsService(config({
    EMAIL_ENABLED: 'true', EMAIL_TEST_MODE: 'true', EMAIL_TEST_RECIPIENT: 'qa@example.invalid',
    EMAIL_PROVIDER: 'mock', EMAIL_FROM_ADDRESS: 'noreply@example.invalid',
    EMAIL_IDEMPOTENCY_NAMESPACE: 'local test',
  }), { enqueue: async () => { calls += 1; } });
  await assert.rejects(service.enqueueWelcome({ query: async () => ({ rows: [] }) }, {
    userId: 1, email: 'customer@example.invalid', fullName: 'Test User',
  }), /idempotency namespace/);
  assert.equal(calls, 0);
});

test('email capture disabled is a no-op; enabled test mode fails closed without test recipient', async () => {
  let calls = 0;
  const outbox = { enqueue: async () => { calls += 1; } };
  const client = { query: async () => ({ rows: [] }) };
  const disabled = new EmailNotificationsService(config({ EMAIL_ENABLED: 'false' }), outbox);
  await disabled.enqueueWelcome(client, { userId: 1, email: 'u@example.invalid', fullName: 'User' });
  assert.equal(calls, 0);

  const enabled = new EmailNotificationsService(config({
    EMAIL_ENABLED: 'true', EMAIL_TEST_MODE: 'true', EMAIL_FROM_ADDRESS: 'noreply@example.invalid',
  }), outbox);
  await assert.rejects(enabled.enqueueWelcome(client, { userId: 1, email: 'u@example.invalid', fullName: 'User' }));
  assert.equal(calls, 0);
});

test('registration enqueues inside transaction and creates access token only after commit', async () => {
  const order = [];
  const user = { id: 50, email: 'new@example.invalid', fullName: 'New User', phone: null, roleCode: 'CUSTOMER' };
  const service = new AuthService(
    { findByEmail: async () => null, createCustomer: async (_input, client) => { assert.ok(client); order.push('user'); return user; } },
    { signAsync: async () => { order.push('token'); return 'test-token'; } },
    { getSettings: async () => ({ allowCustomerRegistration: true }) },
    { enqueueWelcome: async (client, input) => { assert.ok(client); assert.equal(input.userId, 50); order.push('outbox'); } },
    { withTransaction: async (operation) => { order.push('begin'); const result = await operation({}); order.push('commit'); return result; } },
  );
  const result = await service.register({ email: user.email, password: 'validPassword123', fullName: user.fullName });
  assert.equal(result.accessToken, 'test-token');
  assert.deepEqual(order, ['begin', 'user', 'outbox', 'commit', 'token']);
});

test('outbox failure aborts registration and no success token is issued', async () => {
  let tokenIssued = false;
  const service = new AuthService(
    { findByEmail: async () => null, createCustomer: async () => ({ id: 51, email: 'new@example.invalid', fullName: 'New User', roleCode: 'CUSTOMER' }) },
    { signAsync: async () => { tokenIssued = true; return 'token'; } },
    { getSettings: async () => ({ allowCustomerRegistration: true }) },
    { enqueueWelcome: async () => { throw new Error('outbox unavailable'); } },
    { withTransaction: async (operation) => operation({}) },
  );
  await assert.rejects(service.register({ email: 'new@example.invalid', password: 'validPassword123', fullName: 'New User' }), /outbox unavailable/);
  assert.equal(tokenIssued, false);
});

test('management API is guarded for PLATFORM_ADMIN and masks recipient', async () => {
  assert.deepEqual(Reflect.getMetadata('roles', EmailManagementController), ['PLATFORM_ADMIN']);
  const service = new EmailManagementService({
    summary: async () => [],
    list: async () => ({ rows: [{ effective_recipient: 'alice@example.invalid' }], total: 1 }),
  });
  const page = await service.list({});
  assert.equal(page.rows[0].recipient, 'a***e@example.invalid');
  assert.equal('effective_recipient' in page.rows[0], false);
});

test('worker pause prevents claims and bounded retry keeps deterministic backoff', async () => {
  let claims = 0;
  const worker = new EmailOutboxWorker(config({ EMAIL_ENABLED: 'true', EMAIL_WORKER_PAUSED: 'true' }),
    { claimBatch: async () => { claims += 1; return []; } }, {}, {});
  await worker.tick();
  assert.equal(claims, 0);

  const active = new EmailOutboxWorker(config({ EMAIL_ENABLED: 'true', EMAIL_WORKER_PAUSED: 'false' }), {}, {}, {});
  const row = { attempt_count: 1, first_attempt_at: new Date() };
  const failure = active.failureOutcome(row, new ResendEmailError('rate_limit', 429, '30'));
  assert.equal(failure.status, 'RETRY_WAIT');
  assert.equal(failure.errorCode, 'rate_limit');
  assert.ok(failure.nextRetryAt.getTime() >= Date.now() + 30_000);
});

test('ambiguous provider outcome stops automatic retries after the idempotency window', () => {
  const worker = new EmailOutboxWorker(config({}), {}, {}, {});
  const failure = worker.failureOutcome({ attempt_count: 2, first_attempt_at: new Date(Date.now() - 25 * 60 * 60 * 1000) }, new Error('network'));
  assert.equal(failure.status, 'UNKNOWN');
  assert.equal(failure.errorCode, 'ambiguous_outcome');
});

test('lease recovery stops ambiguous automatic retries at the 24-hour boundary', async () => {
  const statements = [];
  const repository = new EmailOutboxRepository({
    withTransaction: async (operation) => operation({ query: async (sql) => { statements.push(sql); return { rows: [] }; } }),
  });
  await repository.claimBatch(1, 30, '00000000-0000-4000-8000-000000000001');
  assert.equal(statements.length, 3);
  assert.match(statements[0], /first_attempt_at <= NOW\(\) - INTERVAL '24 hours'/);
  assert.match(statements[1], /first_attempt_at <= NOW\(\) - INTERVAL '24 hours'/);
});

test('worker retries a previously stored key unchanged after claim or restart', async () => {
  let sent;
  const worker = new EmailOutboxWorker(config({ EMAIL_ENABLED: 'true', EMAIL_WORKER_PAUSED: 'false' }), {
    claimBatch: async () => [{
      id: '27', provider: 'resend', attempt_count: 2, first_attempt_at: new Date(),
      immutable_payload: { idempotencyKey: 'welcome:205', to: 'qa@example.invalid' },
    }],
    markAccepted: async () => true,
    markFailure: async () => true,
  }, {}, {
    send: async (message) => { sent = message.idempotencyKey; return { messageId: 'mock-accepted' }; },
  });
  await worker.tick();
  assert.equal(sent, 'welcome:205');
});

test('migration 016 APPLY is restricted to the approved DATA-03 LOCAL test database', () => {
  const pending = [{ file: '016_email_outbox.sql', status: 'APPLY' }];
  assert.doesNotThrow(() => assertMigrationApplyTarget(pending, 'smart_travel_system_v2_data03_test', 'apply'));
  assert.throws(() => assertMigrationApplyTarget(pending, 'smart_travel_system_v2_test', 'apply'), /only be applied/);
  assert.throws(() => assertMigrationApplyTarget(pending, 'smart_travel_system_v2', 'apply'), /only be applied/);
  assert.doesNotThrow(() => assertMigrationApplyTarget(pending, 'smart_travel_system_v2', 'plan'));
});

test('guarded CLOUD mode requires explicit approval, verified backup evidence, and only migration 016 pending', () => {
  const plan = [
    ...Array.from({ length: 13 }, (_, index) => ({ file: `${String(index + 1).padStart(3, '0')}_legacy.sql`, status: 'SKIP' })),
    { file: '014_payment_gateway_lifecycle.sql', status: 'DEFERRED' },
    { file: '015_travel_styles.sql', status: 'SKIP' },
    { file: '016_email_outbox.sql', status: 'APPLY' },
  ];
  const approval = {
    STS_CLOUD_EMAIL016_APPROVED: 'YES',
    STS_CLOUD_EMAIL016_CONFIRM_DATABASE: 'smart_travel_system_v2',
    STS_CLOUD_EMAIL016_BACKUP_RESTORE_VERIFIED: 'YES',
    STS_CLOUD_EMAIL016_BACKUP_SHA256: 'a'.repeat(64),
  };
  assert.equal(getMode(['--cloud', '--apply-email-016']), 'apply-email-016');
  assert.throws(() => getMode(['--apply-email-016']), /requires --cloud/);
  const connection = buildCloudConnectionConfig('apply-email-016', {
    STS_CLOUD_DATABASE_URL: 'postgresql://release-user:dummy@db.oregon-postgres.render.com:5432/smart_travel_system_v2',
  });
  assert.equal(connection.database, 'smart_travel_system_v2');
  assert.equal(connection.ssl.rejectUnauthorized, true);
  assert.equal(connection.ssl.servername, 'db.oregon-postgres.render.com');
  assert.throws(() => buildCloudConnectionConfig('apply-email-016', {
    STS_CLOUD_DATABASE_URL: 'postgresql://release-user:dummy@elsewhere.example:5432/smart_travel_system_v2',
  }), /approved Render database/);
  assert.throws(() => buildCloudConnectionConfig('apply-email-016', {
    STS_CLOUD_DATABASE_URL: 'postgresql://release-user:dummy@db.oregon-postgres.render.com:5432/other_db',
  }), /approved Render database/);
  assert.throws(() => buildCloudConnectionConfig('apply-email-016', {
    STS_CLOUD_DATABASE_URL: 'postgresql://release-user:dummy@db.oregon-postgres.render.com:5432/smart_travel_system_v2',
    MIGRATION_DATABASE_URL: 'conflicting',
  }), /conflicting/);
  assert.doesNotThrow(() => assertCloudDatabaseIdentity({ name: 'smart_travel_system_v2', tls: true }, 'smart_travel_system_v2'));
  assert.throws(() => assertCloudDatabaseIdentity({ name: 'wrong_db', tls: true }, 'smart_travel_system_v2'), /database or TLS/);
  assert.throws(() => assertCloudDatabaseIdentity({ name: 'smart_travel_system_v2', tls: false }, 'smart_travel_system_v2'), /database or TLS/);
  assert.doesNotThrow(() => assertCloudEmail016Approval(plan, 'smart_travel_system_v2', approval));
  assert.throws(() => assertCloudEmail016Approval(plan, 'smart_travel_system_v2', {}), /approval and verified backup/);
  assert.throws(() => assertCloudEmail016Approval(plan, 'wrong_database', approval), /target/);
  assert.throws(() => assertCloudEmail016Approval(
    [...plan, { file: '015_travel_styles.sql', status: 'APPLY' }], 'smart_travel_system_v2', approval,
  ), /earlier migration/);
  assert.throws(() => assertCloudEmail016Approval(
    plan.map((item) => item.file.startsWith('001_') ? { ...item, status: 'APPLY' } : item),
    'smart_travel_system_v2', approval,
  ), /001-013/);
  assert.throws(() => assertCloudEmail016Approval(
    plan.filter((item) => !item.file.startsWith('014_')), 'smart_travel_system_v2', approval,
  ), /014 must remain deferred/);
  assert.throws(() => assertCloudEmail016Approval(
    plan.map((item) => item.file.startsWith('015_') ? { ...item, status: 'APPLY' } : item),
    'smart_travel_system_v2', approval,
  ), /015 must already be applied/);
  assert.throws(() => assertCloudEmail016Approval(
    plan.map((item) => item.file.startsWith('014_') ? { ...item, status: 'APPLY' } : item),
    'smart_travel_system_v2', approval,
  ), /only migration 016|014 must remain deferred/);
});
