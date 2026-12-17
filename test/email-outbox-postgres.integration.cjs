'use strict';

require('dotenv').config({ quiet: true });
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { Client, Pool } = require('pg');
const { EmailOutboxRepository } = require('../dist/email-notifications/email-outbox.repository.js');
const { EmailOutboxWorker } = require('../dist/email-notifications/email-outbox.worker.js');
const { ResendEmailError } = require('../dist/email-notifications/resend-email.provider.js');
const { UsersRepository } = require('../dist/auth/repositories/users.repository.js');
const { EmailNotificationsService } = require('../dist/email-notifications/email-notifications.service.js');

const expectedDatabase = 'smart_travel_system_v2_data03_test';
const allowedHosts = new Set(['127.0.0.1', 'localhost', '::1']);
const runKey = `email02-it-${randomUUID()}`;

function assertConfig() {
  if (process.env.STS_CLOUD_DATABASE_URL || process.env.MIGRATION_DATABASE_URL) {
    throw new Error('Safety stop: non-local connection override is present.');
  }
  if (process.env.DB_TARGET_NAME !== expectedDatabase || !allowedHosts.has(process.env.DB_HOST)) {
    throw new Error('Safety stop: PostgreSQL target must be the approved LOCAL TEST database and loopback host.');
  }
  if (!process.env.DB_USER || !process.env.DB_PASSWORD) throw new Error('LOCAL PostgreSQL credentials are unavailable.');
}

function databaseService(pool) {
  return {
    query: (sql, params) => pool.query(sql, params),
    withTransaction: async (operation) => {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const result = await operation(client);
        await client.query('COMMIT');
        return result;
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally { client.release(); }
    },
  };
}

async function runWorkerChild(mode) {
  assertConfig();
  const pool = new Pool({
    host: process.env.DB_HOST, port: Number(process.env.DB_PORT || 5432),
    user: process.env.DB_USER, password: process.env.DB_PASSWORD,
    database: expectedDatabase, ssl: false, max: 2,
  });
  const repository = new EmailOutboxRepository(databaseService(pool));
  const token = randomUUID();
  try {
    const [item] = await repository.claimBatch(1, 30, token);
    if (!item) throw new Error('Worker child did not claim the expected fixture.');
    if (mode === '--recover-fixture') {
      const accepted = await repository.markAccepted(item.id, token, `mock-process-recovery-${item.id}`);
      if (!accepted) throw new Error('Restarted worker lost its fencing token.');
    }
    console.log(JSON.stringify({ id: item.id, claimed: true, recovered: mode === '--recover-fixture' }));
  } finally { await pool.end(); }
}

function runChild(mode) {
  const result = spawnSync(process.execPath, [__filename, mode], {
    cwd: process.cwd(), env: process.env, encoding: 'utf8', timeout: 15000,
    windowsHide: true,
  });
  if (result.error || result.status !== 0) throw new Error(`Worker child failed (${mode}).`);
  try { return JSON.parse(result.stdout.trim()); }
  catch { throw new Error(`Worker child returned invalid evidence (${mode}).`); }
}

async function main() {
  assertConfig();
  const connection = {
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT || 5432),
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: expectedDatabase,
    ssl: false,
    application_name: 'sts-email02-local-test',
    connectionTimeoutMillis: 5000,
  };
  const client = new Client(connection);
  const pool = new Pool({ ...connection, max: 4 });
  await client.connect();
  const identity = (await client.query(`SELECT current_database() AS db,
    inet_server_addr() <<= inet '127.0.0.0/8' AS server_loopback,
    inet_client_addr() <<= inet '127.0.0.0/8' AS client_loopback,
    current_setting('transaction_read_only') AS read_only`)).rows[0];
  if (identity.db !== expectedDatabase || !identity.server_loopback || !identity.client_loopback) {
    await pool.end(); await client.end();
    throw new Error('Safety stop: actual PostgreSQL connection is not the approved LOCAL loopback test database.');
  }
  if (identity.read_only !== 'off') {
    await pool.end(); await client.end();
    throw new Error('Safety stop: test connection cannot execute its approved fixtures.');
  }

  const migrationState = (await client.query(`SELECT
    (SELECT COUNT(*) FROM public.schema_migrations WHERE version=$1)::int AS migration016,
    (SELECT COUNT(*) FROM public.schema_migrations WHERE version=$2)::int AS migration014`,
  ['016_email_outbox.sql', '014_payment_gateway_lifecycle.sql'])).rows[0];
  assert.equal(Number(migrationState.migration016), 1);
  assert.equal(Number(migrationState.migration014), 0);

  const db = databaseService(pool);
  const outbox = new EmailOutboxRepository(db);
  const userId = (await client.query("SELECT u.id FROM public.users u JOIN public.roles r ON r.id=u.role_id WHERE r.code='CUSTOMER' AND u.is_active=true ORDER BY u.id LIMIT 1")).rows[0]?.id;
  if (!userId) { await pool.end(); await client.end(); throw new Error('No existing active customer is available for the temporary outbox fixture.'); }
  const before = Number((await client.query('SELECT COUNT(*)::int AS n FROM public.email_outbox')).rows[0].n);
  if (before !== 0) { await pool.end(); await client.end(); throw new Error('Safety stop: email_outbox already has data; refusing a global worker-claim test.'); }

  const payload = (key) => ({ kind: 'welcome', idempotencyKey: key, to: 'qa@example.invalid',
    fromName: 'STS TEST', fromAddress: 'qa@example.invalid', subject: '[TEST] outbox integration',
    html: '<p>synthetic integration fixture</p>', text: 'synthetic integration fixture' });
  const enqueue = (key) => outbox.enqueue(client, {
    eventKey: key, eventType: 'WELCOME', userId, recipient: 'qa@example.invalid',
    subject: '[TEST] outbox integration', payload: payload(key), provider: 'mock', testMode: true,
  });
  const results = {};

  try {
    const rollbackEmail = `${runKey}-rollback@example.invalid`;
    const userRepo = new UsersRepository(db);
    const emailService = new EmailNotificationsService({ get: (key) => ({
      EMAIL_ENABLED: 'true', EMAIL_TEST_MODE: 'true', EMAIL_TEST_RECIPIENT: 'qa@example.invalid',
      EMAIL_PROVIDER: 'mock', EMAIL_IDEMPOTENCY_NAMESPACE: 'local-test',
      EMAIL_FROM_ADDRESS: 'qa@example.invalid',
    })[key] }, outbox);
    await client.query('BEGIN');
    try {
      const created = await userRepo.createCustomer({
        email: rollbackEmail, passwordHash: 'test-only-non-authenticating-placeholder',
        fullName: 'Email Rollback Fixture', phone: null,
      }, client);
      await emailService.enqueueWelcome(client, { userId: created.id, email: created.email, fullName: created.fullName });
      throw new Error('intentional rollback after both inserts');
    } catch (error) {
      if (error.message !== 'intentional rollback after both inserts') throw error;
      await client.query('ROLLBACK');
    }
    const rolledBack = (await client.query(`SELECT
      (SELECT COUNT(*) FROM public.users WHERE email=$1) AS users,
      (SELECT COUNT(*) FROM public.email_outbox WHERE unique_event_key=$2) AS emails`, [rollbackEmail, `welcome:${runKey}`])).rows[0];
    assert.equal(Number(rolledBack.users), 0);
    assert.equal(Number(rolledBack.emails), 0);
    results.atomicRollback = 'PASS';

    const keys = [`${runKey}:a`, `${runKey}:b`, `${runKey}:c`];
    for (const key of keys.slice(0, 2)) {
      await client.query(`INSERT INTO public.email_outbox
        (unique_event_key,event_type,user_id,effective_recipient,subject,immutable_payload,provider,test_mode)
        VALUES($1,'WELCOME',$2,'qa@example.invalid','[TEST] outbox integration',$3::jsonb,'mock',TRUE)`,
      [key, userId, JSON.stringify(payload(key))]);
    }
    const tokenA = randomUUID(), tokenB = randomUUID();
    const [batchA, batchB] = await Promise.all([
      outbox.claimBatch(1, 30, tokenA), outbox.claimBatch(1, 30, tokenB),
    ]);
    assert.equal(batchA.length, 1);
    assert.equal(batchB.length, 1);
    assert.notEqual(batchA[0].id, batchB[0].id);
    results.concurrentAtomicClaim = 'PASS';

    await client.query('BEGIN');
    await assert.rejects(enqueue(keys[0]), (error) => error.code === '23505');
    await client.query('ROLLBACK');
    results.duplicateEventRejected = 'PASS';

    const expired = batchA[0];
    await client.query(`UPDATE public.email_outbox SET lease_expires_at=NOW()-INTERVAL '1 second'
      WHERE id=$1 AND processing_token=$2::uuid`, [expired.id, tokenA]);
    const newToken = randomUUID();
    const restartedWorkerRepository = new EmailOutboxRepository(db);
    const recovered = await restartedWorkerRepository.claimBatch(1, 30, newToken);
    assert.equal(recovered.length, 1);
    assert.equal(recovered[0].id, expired.id);
    assert.equal(await restartedWorkerRepository.markAccepted(expired.id, tokenA, 'stale-token-must-not-win'), false);
    assert.equal(await restartedWorkerRepository.markAccepted(expired.id, newToken, 'mock-recovered-message'), true);
    results.leaseRecoveryAndFencing = 'PASS';

    const restartKey = `${runKey}:restart`;
    await client.query(`INSERT INTO public.email_outbox
      (unique_event_key,event_type,user_id,effective_recipient,subject,immutable_payload,provider,test_mode)
      VALUES($1,'WELCOME',$2,'qa@example.invalid','[TEST] restart recovery',$3::jsonb,'mock',TRUE)`,
    [restartKey, userId, JSON.stringify(payload(restartKey))]);
    const restartRow = (await client.query('SELECT id FROM public.email_outbox WHERE unique_event_key=$1', [restartKey])).rows[0];
    const crashedProcess = runChild('--claim-fixture');
    assert.equal(Number(crashedProcess.id), Number(restartRow.id));
    await client.query(`UPDATE public.email_outbox SET lease_expires_at=NOW()-INTERVAL '1 second'
      WHERE id=$1 AND status='PROCESSING'`, [restartRow.id]);
    const restartedProcess = runChild('--recover-fixture');
    assert.equal(Number(restartedProcess.id), Number(restartRow.id));
    assert.equal(restartedProcess.recovered, true);
    const restartState = (await client.query(`SELECT status,attempt_count,provider_message_id
      FROM public.email_outbox WHERE id=$1`, [restartRow.id])).rows[0];
    assert.equal(restartState.status, 'ACCEPTED');
    assert.equal(Number(restartState.attempt_count), 2);
    assert.equal(restartState.provider_message_id, `mock-process-recovery-${restartRow.id}`);
    results.recoveryAfterProcessRestart = 'PASS';

    const retryKey = keys[2];
    await client.query(`INSERT INTO public.email_outbox
      (unique_event_key,event_type,user_id,effective_recipient,subject,immutable_payload,provider,test_mode)
      VALUES($1,'WELCOME',$2,'qa@example.invalid','[TEST] outbox integration',$3::jsonb,'mock',TRUE)`,
    [retryKey, userId, JSON.stringify(payload(retryKey))]);
    const retryRow = (await client.query('SELECT id FROM public.email_outbox WHERE unique_event_key=$1', [retryKey])).rows[0];
    const pausedWorker = new EmailOutboxWorker({ get: (key) => ({
      EMAIL_ENABLED: 'true', EMAIL_WORKER_PAUSED: 'true', EMAIL_WORKER_BATCH_SIZE: '1',
    })[key] }, new EmailOutboxRepository(db), { send: async () => { throw new Error('Paused worker must not dispatch'); } },
    { send: async () => { throw new Error('Resend must not be called'); } });
    await pausedWorker.tick();
    const pausedState = (await client.query('SELECT status,attempt_count FROM public.email_outbox WHERE id=$1', [retryRow.id])).rows[0];
    assert.equal(pausedState.status, 'PENDING');
    assert.equal(Number(pausedState.attempt_count), 0);
    results.pausedWorkerPreservesQueuedEmail = 'PASS';
    const mockProvider = { send: async () => { throw new ResendEmailError('rate_limit', 429, '0'); } };
    const outageWorker = new EmailOutboxWorker({ get: (key) => ({
      EMAIL_ENABLED: 'true', EMAIL_WORKER_PAUSED: 'false', EMAIL_WORKER_BATCH_SIZE: '1',
    })[key] }, new EmailOutboxRepository(db), mockProvider, { send: async () => { throw new Error('Resend must not be called'); } });
    await outageWorker.tick();
    let retryState = (await client.query('SELECT status,attempt_count FROM public.email_outbox WHERE id=$1', [retryRow.id])).rows[0];
    assert.equal(retryState.status, 'RETRY_WAIT');
    assert.equal(Number(retryState.attempt_count), 1);
    await client.query("UPDATE public.email_outbox SET next_retry_at=NOW()-INTERVAL '1 second' WHERE id=$1", [retryRow.id]);
    const recoveredWorker = new EmailOutboxWorker({ get: (key) => ({
      EMAIL_ENABLED: 'true', EMAIL_WORKER_PAUSED: 'false', EMAIL_WORKER_BATCH_SIZE: '1',
    })[key] }, new EmailOutboxRepository(db), { send: async (message) => ({ messageId: `mock-${message.idempotencyKey}` }) },
    { send: async () => { throw new Error('Resend must not be called'); } });
    await recoveredWorker.tick();
    retryState = (await client.query(`SELECT status,attempt_count,provider_message_id,
      immutable_payload->>'idempotencyKey' AS event_key FROM public.email_outbox WHERE id=$1`, [retryRow.id])).rows[0];
    assert.equal(retryState.status, 'ACCEPTED');
    assert.equal(Number(retryState.attempt_count), 2);
    assert.equal(retryState.provider_message_id, `mock-${retryState.event_key}`);
    results.mockOutageRetryRecovery = 'PASS';

    const fixtureState = await client.query(`SELECT unique_event_key,status,attempt_count,
      immutable_payload->>'idempotencyKey' AS payload_key FROM public.email_outbox WHERE unique_event_key LIKE $1`, [`${runKey}:%`]);
    assert.equal(fixtureState.rows.length, 4);
    for (const row of fixtureState.rows) assert.equal(row.unique_event_key, row.payload_key);
    results.stableIdempotencyKey = 'PASS';
  } finally {
    await client.query('ROLLBACK').catch(() => {});
    await client.query('DELETE FROM public.email_outbox WHERE unique_event_key LIKE $1', [`${runKey}:%`]);
    const remaining = Number((await client.query('SELECT COUNT(*)::int AS n FROM public.email_outbox')).rows[0].n);
    if (remaining !== before) throw new Error('Cleanup verification failed: email_outbox row count differs from baseline.');
    await pool.end();
    await client.end();
  }
  console.log(JSON.stringify({ database: expectedDatabase, loopback: true, migration016: 'APPLIED', migration014: 'DEFERRED', tests: results, outboxRowsAfterCleanup: before, cleanup: 'PASS' }));
}

const childMode = process.argv[2];
if (childMode === '--claim-fixture' || childMode === '--recover-fixture') {
  runWorkerChild(childMode).catch((error) => { console.error(error.message); process.exitCode = 1; });
} else {
  main().catch((error) => { console.error(error.message); process.exitCode = 1; });
}
