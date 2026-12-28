'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const vm = require('node:vm');
const moduleMock = { exports: {} };
const filename = path.resolve(__dirname, '../database/scripts/migrate.js');
vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
  require: (name) => name === 'dotenv' ? { config() {} } : require(name), module: moduleMock,
  exports: moduleMock.exports, process, console, URL, __dirname: path.dirname(filename),
}, { filename });
const runner = moduleMock.exports;
const migration = '017_in_app_notifications.sql';
const plan = Array.from({ length: 17 }, (_, i) => ({
  file: i === 16 ? migration : i === 13 ? '014_payment_gateway_lifecycle.sql' : `${String(i + 1).padStart(3, '0')}_previous.sql`,
  status: i === 16 ? 'APPLY' : i === 13 ? 'DEFERRED' : 'SKIP',
}));
const approval = {
  STS_CLOUD_NOTIFICATIONS017_APPROVED: 'YES',
  STS_CLOUD_NOTIFICATIONS017_CONFIRM_DATABASE: 'smart_travel_system_v2',
  STS_CLOUD_NOTIFICATIONS017_WRITERS_PAUSED: 'YES',
  STS_CLOUD_NOTIFICATIONS017_BACKUP_RESTORE_VERIFIED: 'YES',
  STS_CLOUD_NOTIFICATIONS017_BACKUP_SHA256: 'a'.repeat(64),
};

test('only explicit CLOUD 017 mode is accepted; generic Cloud APPLY remains blocked', () => {
  assert.equal(runner.getMode(['--cloud', '--apply-notifications-017']), 'apply-notifications-017');
  assert.throws(() => runner.getMode(['--apply-notifications-017']));
  assert.throws(() => runner.getMode(['--cloud', '--apply-notifications-017', '--apply']));
  assert.throws(() => runner.buildCloudConnectionConfig('apply', {}), /disabled/);
  const config = runner.buildCloudConnectionConfig('apply-notifications-017', {
    STS_CLOUD_DATABASE_URL: 'postgresql://mock:mock@mock.render.com/smart_travel_system_v2',
  });
  assert.equal(config.ssl.rejectUnauthorized, true);
  assert.equal(config.database, 'smart_travel_system_v2');
});

test('valid 017 approval permits exactly 017 and preserves deferred 014', () => {
  assert.doesNotThrow(() => runner.assertMigrationApplyTarget(plan, 'smart_travel_system_v2', 'apply-notifications-017', true, approval));
  assert.equal(plan[13].status, 'DEFERRED');
  assert.throws(() => runner.assertMigrationApplyTarget(plan, 'smart_travel_system_v2_data03_test', 'apply-notifications-017', false, approval));
  assert.throws(() => runner.assertMigrationApplyTarget(plan, 'smart_travel_system_v2', 'apply', true, approval), /restricted/);
});

test('missing approval, wrong target, unapplied prior migration and unexpected pending migration fail closed', () => {
  for (const key of Object.keys(approval)) {
    const missing = { ...approval }; delete missing[key];
    assert.throws(() => runner.assertCloudNotifications017Approval(plan, 'smart_travel_system_v2', missing));
  }
  assert.throws(() => runner.assertCloudNotifications017Approval(plan, 'smart_travel_system_v2_data03_test', approval));
  assert.throws(() => runner.assertCloudNotifications017Approval(plan.map((p, i) => i === 15 ? { ...p, status: 'APPLY' } : p), 'smart_travel_system_v2', approval));
  assert.throws(() => runner.assertCloudNotifications017Approval([...plan, { file: '018_other.sql', status: 'APPLY' }], 'smart_travel_system_v2', approval));
  assert.throws(() => runner.assertCloudNotifications017Approval(plan.map((p, i) => i === 16 ? { ...p, status: 'SKIP' } : p), 'smart_travel_system_v2', approval));
});

test('actual archive bytes and matching recent recovery report are mandatory (mock evidence only)', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'sts-notification-proof-test-'));
  const file = path.join(directory, 'mock.dump'), proof = path.join(directory, 'mock.json');
  const bytes = Buffer.from('PGDMP mock test archive; not a real backup');
  const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
  const env = { ...approval, STS_CLOUD_DATABASE_URL: 'postgresql://mock:mock@mock.render.com/smart_travel_system_v2',
    STS_CLOUD_NOTIFICATIONS017_BACKUP_FILE: file, STS_CLOUD_NOTIFICATIONS017_RESTORE_REPORT: proof,
    STS_CLOUD_NOTIFICATIONS017_BACKUP_SHA256: sha256 };
  const report = { status: 'PASS_RESTORE_VERIFICATION', sourceDatabase: 'smart_travel_system_v2', sourceHost: 'mock.render.com',
    sha256, backupBytes: bytes.length, backupCreatedAt: new Date(Date.now() - 60000).toISOString(), restoreVerifiedAt: new Date().toISOString(),
    pgDumpExit: 0, pgRestoreExit: 0, ledgerMatched: true, schemaMatched: true, dataMatched: true, notificationsAbsent: true,
    restoreDatabase: 'sts_notifications017_restore_mock', restoreServerAddress: '127.0.0.1', restoreServerVersion: '18.7' };
  try {
    fs.writeFileSync(file, bytes); fs.writeFileSync(proof, JSON.stringify(report));
    assert.equal(runner.verifyNotificationsBackup(env), sha256);
    for (const changed of [ { pgRestoreExit: 1 }, { dataMatched: false }, { sourceHost: 'other.render.com' },
      { notificationsAbsent: false }, { restoreServerAddress: '192.0.2.1' },
      { backupCreatedAt: new Date(Date.now() - 25 * 3600000).toISOString() } ]) {
      fs.writeFileSync(proof, JSON.stringify({ ...report, ...changed }));
      assert.throws(() => runner.verifyNotificationsBackup(env));
    }
    fs.writeFileSync(proof, JSON.stringify(report)); fs.appendFileSync(file, 'tampered');
    assert.throws(() => runner.verifyNotificationsBackup(env));
  } finally {
    fs.unlinkSync(file); fs.unlinkSync(proof); fs.rmdirSync(directory);
  }
});

function mockPostcondition({ changedData = false, unread = 0, schemaValid = true, duplicateChanged = false } = {}) {
  let notificationReads = 0;
  return { query: async (sql) => {
    if (sql.includes('FROM public."users"')) return { rows: [{ count: '2', digest: changedData ? 'changed' : 'original' }] };
    if (sql.includes('FROM pg_sequences')) return { rows: [] };
    if (sql.includes('AS table_present')) return { rows: [{ table_present: schemaValid, history_index: true, unread_index: true, unique_key: true, constraints_valid: true, triggers_present: true, helper_present: true, trigger_function_present: true }] };
    if (sql.includes('FILTER(WHERE read_at')) return { rows: [{ count: '3', unread, logins: 0 }] };
    if (sql.includes('FROM public."notifications"')) { notificationReads++; return { rows: [{ count: '3', digest: duplicateChanged && notificationReads > 1 ? 'changed' : 'same' }] }; }
    if (sql.includes('SELECT public.sts_notify_customer')) return { rows: [] };
    throw Error('Unexpected mock query');
  } };
}
const before = { names: ['users'], tables: { users: { count: '2', digest: 'original' } }, sequences: [], expected: '3' };

test('Cloud 017 postconditions accept preserved data, valid schema and idempotent backfill', async () => {
  await runner.verifyCloudNotifications017(mockPostcondition(), before);
});

test('business data drift, invalid schema, unread backfill or duplicate insertion block COMMIT', async () => {
  for (const option of [{ changedData: true }, { schemaValid: false }, { unread: 1 }, { duplicateChanged: true }]) {
    await assert.rejects(runner.verifyCloudNotifications017(mockPostcondition(option), before));
  }
  const source = fs.readFileSync(filename, 'utf8');
  assert.ok(source.indexOf('await verifyCloudNotifications017(client, notificationsBaseline)') < source.indexOf("await client.query('COMMIT')"));
  assert.match(source, /await client.query\('ROLLBACK'\)/);
  assert.match(source, /BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY/);
  assert.match(source, /IN SHARE ROW EXCLUSIVE MODE/);
});
