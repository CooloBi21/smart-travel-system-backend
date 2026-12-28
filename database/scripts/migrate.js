
if (process.env.STS_MIGRATION_NO_DOTENV !== 'true') {
  require('dotenv').config({ quiet: true });
}

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Client } = require('pg');

const MIGRATIONS_DIR = path.join(
  process.cwd(),
  'database',
  'migrations'
);

// Migration payment lifecycle is deferred.
const DEFERRED_MIGRATIONS = new Set([
  '014_payment_gateway_lifecycle.sql'
]);

// DATA-02: only approved LOCAL test databases.
const ALLOWED_TEST_DATABASES = new Set([
  'smart_travel_system_v2_test',
  'smart_travel_system_v2_data02_test',
  'smart_travel_system_v2_data03_test'
]);
const DATA03_TEST_DATABASE = 'smart_travel_system_v2_data03_test';
const CLOUD_EMAIL_OUTBOX_MIGRATION = '016_email_outbox.sql';
const NOTIFICATIONS_MIGRATION = '017_in_app_notifications.sql';
const PARTNER_MIGRATION = '018_partner_onboarding.sql';
const PARTNER_ACCOUNT_MIGRATION = '019_partner_account_link.sql';
const PARTNER_FEEDBACK_MIGRATION = '020_partner_feedback_notifications.sql';
const LOCAL_DEVELOPMENT_DATABASE = 'smart_travel_system_v2';
const RESTORE_CHECK_DATABASE = 'smart_travel_system_v2_data02_restore_check';

function isAllowedDatabase(database, mode) {
  return ALLOWED_TEST_DATABASES.has(database) || database === RESTORE_CHECK_DATABASE ||
    (database === LOCAL_DEVELOPMENT_DATABASE && (mode === 'plan' ||
      (process.env.STS_MIGRATION_ENV === 'local-development' &&
       process.env.STS_MIGRATION_CONFIRM === LOCAL_DEVELOPMENT_DATABASE)));
}

const ALLOWED_LOCAL_HOSTS = new Set([
  'localhost',
  '127.0.0.1',
  '::1'
]);

function getMode(argv = process.argv.slice(2)) {
  const cloudArgs = argv.filter((arg) => arg === '--cloud');
  const args = argv.filter((arg) => arg !== '--cloud');
  if (cloudArgs.length > 1) {
    throw new Error('Invalid arguments.');
  }

  // Safe default: read-only migration plan.
  if (args.length === 0) {
    return 'plan';
  }

  if (args.length === 1 && args[0] === '--plan') {
    return 'plan';
  }

  if (args.length === 1 && args[0] === '--apply') {
    return 'apply';
  }

  if (args.length === 1 && args[0] === '--apply-email-016') {
    if (cloudArgs.length !== 1) throw new Error('--apply-email-016 requires --cloud.');
    return 'apply-email-016';
  }

  if (args.length === 1 && args[0] === '--apply-notifications-017') {
    if (cloudArgs.length !== 1) throw new Error('--apply-notifications-017 requires --cloud.');
    return 'apply-notifications-017';
  }

  throw new Error(
    'Invalid arguments. Use --plan or --apply.'
  );
}

function buildCloudConnectionConfig(mode, env = process.env) {
  if (mode === 'apply') {
    throw new Error('CLOUD APPLY is disabled; use a dedicated guarded migration mode.');
  }
  if (!['plan', 'apply-email-016', 'apply-notifications-017'].includes(mode)) {
    throw new Error('Invalid CLOUD migration mode.');
  }
  if (!env.STS_CLOUD_DATABASE_URL || env.MIGRATION_DATABASE_URL) {
    throw new Error('CLOUD URL missing or conflicting migration URL configured.');
  }
  let url;
  try { url = new URL(env.STS_CLOUD_DATABASE_URL); } catch { throw new Error('Invalid CLOUD URL.'); }
  if (!['postgres:', 'postgresql:'].includes(url.protocol) ||
      !url.hostname.toLowerCase().endsWith('.render.com') ||
      decodeURIComponent(url.pathname.slice(1)) !== LOCAL_DEVELOPMENT_DATABASE ||
      !url.username || !url.password) {
    throw new Error('CLOUD target is not an approved Render database.');
  }
  const port = Number(url.port || 5432);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid CLOUD port.');
  return {
    host: url.hostname, port, database: LOCAL_DEVELOPMENT_DATABASE,
    user: decodeURIComponent(url.username), password: decodeURIComponent(url.password),
    ssl: { rejectUnauthorized: true, servername: url.hostname },
    connectionTimeoutMillis: 15000,
  };
}

function assertCloudDatabaseIdentity(identity, expectedDatabase) {
  if (identity?.name !== expectedDatabase || identity?.tls !== true) {
    throw new Error('CLOUD database or TLS verification failed.');
  }
}

function buildConnectionConfig(mode) {
  // Never silently select a different target when a URL is configured.
  if (process.env.MIGRATION_DATABASE_URL) {
    throw new Error(
      'Migration blocked: MIGRATION_DATABASE_URL conflicts with local DB_* configuration.'
    );
  }

  const required = [
    'DB_HOST',
    'DB_USER',
    'DB_PASSWORD',
    'DB_TARGET_NAME'
  ];

  const missing = required.filter(
    (key) => !process.env[key]
  );

  if (missing.length > 0) {
    throw new Error(
      `Missing database configuration: ${missing.join(', ')}`
    );
  }

  const host = process.env.DB_HOST.trim();
  const database = process.env.DB_TARGET_NAME.trim();
  const port = Number(process.env.DB_PORT || 5432);

  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('Migration blocked: DB_PORT must be a valid port.');
  }
  if (process.env.STS_MIGRATION_ENV &&
      !(process.env.STS_MIGRATION_ENV === 'local-development' && database === LOCAL_DEVELOPMENT_DATABASE)) {
    throw new Error('Migration blocked: STS_MIGRATION_ENV conflicts with the selected database.');
  }

  if (!ALLOWED_LOCAL_HOSTS.has(host)) {
    throw new Error(
      'Migration blocked: DB_HOST must be LOCAL.'
    );
  }

  if (!isAllowedDatabase(database, mode)) {
    throw new Error(
      `Migration blocked: database "${database}" is not an approved DATA-02 test database.`
    );
  }

  return {
    host,
    port,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database,
    ssl:
      process.env.DB_SSL === 'true'
        ? { rejectUnauthorized: false }
        : false
  };
}

function checksum(content) {
  return crypto
    .createHash('sha256')
    .update(content)
    .digest('hex');
}

async function verifyDatabase(client, expectedDatabase, mode) {
  const result = await client.query(`
    SELECT
      current_database() AS database_name,
      current_user,
      inet_server_addr() AS server_address,
      inet_server_port() AS server_port,
      current_setting('server_version') AS postgres_version,
      COALESCE(
        inet_server_addr() <<= inet '127.0.0.0/8'
        OR inet_server_addr() = inet '::1',
        FALSE
      ) AS is_loopback
  `);

  const info = result.rows[0];

  console.table(result.rows);

  if (
    info.database_name !== expectedDatabase ||
    !isAllowedDatabase(info.database_name, mode) ||
    info.is_loopback !== true
  ) {
    throw new Error(
      'Migration blocked: actual PostgreSQL connection is not an approved LOCAL test database.'
    );
  }
}

async function ensureMigrationTable(client) {
  await client.query(`
    CREATE TABLE IF NOT EXISTS public.schema_migrations (
      version VARCHAR(255) PRIMARY KEY,
      checksum CHAR(64) NOT NULL,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
}

async function getAppliedMigrations(client) {
  const tableResult = await client.query(`
    SELECT
      to_regclass('public.schema_migrations')
        IS NOT NULL AS table_exists
  `);

  if (!tableResult.rows[0].table_exists) {
    return new Map();
  }

  const appliedResult = await client.query(`
    SELECT version, checksum
    FROM public.schema_migrations
    ORDER BY version
  `);

  return new Map(
    appliedResult.rows.map((row) => [
      row.version,
      row.checksum.trim()
    ])
  );
}

function getMigrationFiles() {
  if (!fs.existsSync(MIGRATIONS_DIR)) {
    throw new Error(
      'Migration directory does not exist.'
    );
  }

  const files = fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((file) => /^\d{3}_.+\.sql$/.test(file))
    .sort();

  if (files.length === 0) {
    throw new Error('No migration files found.');
  }

  const prefixes = new Set();

  for (const file of files) {
    const prefix = file.slice(0, 3);

    if (prefixes.has(prefix)) {
      throw new Error(
        `Duplicate migration number: ${prefix}`
      );
    }

    prefixes.add(prefix);
  }

  return files;
}

function buildMigrationPlan(files, applied) {
  // Do not ignore missing applied migration files.
  for (const version of applied.keys()) {
    if (!files.includes(version)) {
      throw new Error(
        `Applied migration "${version}" is missing from source.`
      );
    }
  }

  return files.map((file) => {
    const fullPath = path.join(MIGRATIONS_DIR, file);

    const sql = fs
      .readFileSync(fullPath, 'utf8')
      .replace(/^\uFEFF/, '');

    const fileChecksum = checksum(sql);

    // Applied migrations must always pass checksum
    // verification, including migration 014.
    if (applied.has(file)) {
      const storedChecksum = applied.get(file);

      if (storedChecksum !== fileChecksum) {
        throw new Error(
          `Migration "${file}" was already applied but its checksum changed.`
        );
      }

      return {
        file,
        sql,
        fileChecksum,
        status: 'SKIP'
      };
    }

    // Deferred migrations are not applied or recorded.
    if (DEFERRED_MIGRATIONS.has(file)) {
      return {
        file,
        sql,
        fileChecksum,
        status: 'DEFERRED'
      };
    }

    return {
      file,
      sql,
      fileChecksum,
      status: 'APPLY'
    };
  });
}

function assertCloudEmail016Approval(plan, database, env = process.env) {
  if (database !== LOCAL_DEVELOPMENT_DATABASE) {
    throw new Error('CLOUD email migration target is not smart_travel_system_v2.');
  }
  if (env.STS_CLOUD_EMAIL016_APPROVED !== 'YES'
      || env.STS_CLOUD_EMAIL016_CONFIRM_DATABASE !== LOCAL_DEVELOPMENT_DATABASE
      || env.STS_CLOUD_EMAIL016_BACKUP_RESTORE_VERIFIED !== 'YES'
      || !/^[a-f0-9]{64}$/i.test(env.STS_CLOUD_EMAIL016_BACKUP_SHA256 || '')) {
    throw new Error('CLOUD email migration requires explicit approval and verified backup/restore evidence.');
  }

  const emailMigration = plan.find((item) => item.file === CLOUD_EMAIL_OUTBOX_MIGRATION);
  if (!emailMigration || emailMigration.status !== 'APPLY') {
    throw new Error('Migration 016 is not the pending CLOUD migration.');
  }
  for (let prefix = 1; prefix <= 13; prefix += 1) {
    const number = String(prefix).padStart(3, '0');
    const migration = plan.find((item) => item.file.startsWith(`${number}_`));
    if (!migration || migration.status !== 'SKIP') {
      throw new Error('CLOUD migration blocked: migrations 001-013 must already be applied.');
    }
  }
  const paymentLifecycle = plan.find((item) => item.file === '014_payment_gateway_lifecycle.sql');
  if (!paymentLifecycle || !['SKIP', 'DEFERRED'].includes(paymentLifecycle.status)) {
    throw new Error('Migration 014 must remain deferred.');
  }
  const travelStyles = plan.find((item) => item.file === '015_travel_styles.sql');
  if (!travelStyles || travelStyles.status !== 'SKIP') {
    throw new Error('CLOUD migration blocked: migration 015 must already be applied.');
  }
  const unexpectedPrior = plan.filter((item) => item.file !== CLOUD_EMAIL_OUTBOX_MIGRATION
    && item.file !== '014_payment_gateway_lifecycle.sql' && item.status !== 'SKIP');
  if (unexpectedPrior.length > 0) {
    throw new Error('CLOUD migration blocked: every earlier migration must already be applied.');
  }
}

function assertMigrationApplyTarget(plan, database, mode, cloud = false, env = process.env) {
  if (mode !== 'plan' && plan.some(item=>item.file===PARTNER_FEEDBACK_MIGRATION && item.status==='APPLY')) {
    if (cloud || database !== DATA03_TEST_DATABASE || mode !== 'apply' || plan.filter(item=>item.status==='APPLY').length!==1 || ![NOTIFICATIONS_MIGRATION,PARTNER_MIGRATION,PARTNER_ACCOUNT_MIGRATION].every(file=>plan.some(item=>item.file===file && item.status==='SKIP'))) {
      throw new Error('Migration 020 requires LOCAL TEST, 017–019 applied; Cloud rollout is intentionally not enabled.');
    }
  }
  if (mode !== 'plan' && plan.some(item=>item.file===PARTNER_ACCOUNT_MIGRATION && item.status==='APPLY')) {
    if (cloud || database !== DATA03_TEST_DATABASE || mode !== 'apply' || plan.filter(item=>item.status==='APPLY').length!==1 || ![NOTIFICATIONS_MIGRATION,PARTNER_MIGRATION].every(file=>plan.some(item=>item.file===file && item.status==='SKIP'))) {
      throw new Error('Migration 019 requires LOCAL TEST, 017 and 018 applied; Cloud rollout is intentionally not enabled.');
    }
  }
  if (mode !== 'plan' && plan.some(item=>item.file===PARTNER_MIGRATION && item.status==='APPLY')) {
    if (cloud || database !== DATA03_TEST_DATABASE || mode !== 'apply' || plan.filter(item=>item.status==='APPLY').length!==1 || !plan.some(item=>item.file===NOTIFICATIONS_MIGRATION && item.status==='SKIP')) {
      throw new Error('Migration 018 requires LOCAL TEST and migration 017 applied; Cloud rollout is intentionally not enabled.');
    }
  }
  if (mode === 'apply-notifications-017') {
    if (!cloud) throw new Error('Guarded migration 017 mode is CLOUD-only.');
    assertCloudNotifications017Approval(plan, database, env);
    return;
  }
  if (plan.some((item) => item.file === '017_in_app_notifications.sql' && item.status === 'APPLY') && mode !== 'plan') {
    if (cloud || database !== DATA03_TEST_DATABASE) {
      throw new Error('Migration 017 is restricted to LOCAL smart_travel_system_v2_data03_test.');
    }
    if (plan.some((item) => item.status === 'APPLY' && item.file !== '017_in_app_notifications.sql') ||
        !plan.some((item) => item.file === CLOUD_EMAIL_OUTBOX_MIGRATION && item.status === 'SKIP')) {
      throw new Error('Migration 017 requires applied prerequisites and must be the only pending migration.');
    }
  }
  if (mode === 'apply-email-016') {
    if (!cloud) throw new Error('Guarded migration 016 mode is CLOUD-only.');
    assertCloudEmail016Approval(plan, database, env);
    return;
  }
  const emailOutboxPending = plan.some((item) =>
    item.file === '016_email_outbox.sql' && item.status === 'APPLY');
  if (mode === 'apply' && emailOutboxPending && database !== DATA03_TEST_DATABASE) {
    throw new Error('Migration 016 may only be applied to smart_travel_system_v2_data03_test.');
  }
}

function assertCloudNotifications017Approval(plan, database, env = process.env) {
  if (database !== LOCAL_DEVELOPMENT_DATABASE || env.STS_CLOUD_NOTIFICATIONS017_APPROVED !== 'YES' ||
      env.STS_CLOUD_NOTIFICATIONS017_CONFIRM_DATABASE !== LOCAL_DEVELOPMENT_DATABASE ||
      env.STS_CLOUD_NOTIFICATIONS017_WRITERS_PAUSED !== 'YES' ||
      env.STS_CLOUD_NOTIFICATIONS017_BACKUP_RESTORE_VERIFIED !== 'YES' ||
      !/^[a-f0-9]{64}$/i.test(env.STS_CLOUD_NOTIFICATIONS017_BACKUP_SHA256 || '')) {
    throw new Error('CLOUD notifications migration requires approval, paused writers and actual verified backup/restore evidence.');
  }
  for (let prefix = 1; prefix <= 16; prefix++) {
    const number = String(prefix).padStart(3, '0');
    const items = plan.filter((item) => item.file.startsWith(`${number}_`));
    if (items.length !== 1 || (prefix === 14 ? !['DEFERRED', 'SKIP'].includes(items[0].status) : items[0].status !== 'SKIP')) {
      throw new Error('CLOUD notifications migration requires verified 001-013, 015 and 016; 014 stays deferred if unapplied.');
    }
  }
  const pending = plan.filter((item) => item.status === 'APPLY');
  if (pending.length !== 1 || pending[0].file !== NOTIFICATIONS_MIGRATION) {
    throw new Error('CLOUD notifications migration must be the only pending migration (017).');
  }
}

function verifyNotificationsBackup(env = process.env) {
  const file = env.STS_CLOUD_NOTIFICATIONS017_BACKUP_FILE;
  const proofFile = env.STS_CLOUD_NOTIFICATIONS017_RESTORE_REPORT;
  if (!file || !proofFile || !path.isAbsolute(file) || !path.isAbsolute(proofFile)) {
    throw new Error('CLOUD notifications migration requires absolute backup and restore report paths.');
  }
  for (const candidate of [file, proofFile]) {
    for (const repository of [path.resolve(__dirname, '../..'), path.resolve(__dirname, '../../../sts-frontend')]) {
      const relative = path.relative(repository, fs.realpathSync(candidate));
      if (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative)) {
        throw new Error('CLOUD backup and recovery evidence must be outside both Git repositories.');
      }
    }
  }
  const bytes = fs.readFileSync(file);
  const hash = crypto.createHash('sha256').update(bytes).digest('hex');
  const report = JSON.parse(fs.readFileSync(proofFile, 'utf8').replace(/^\uFEFF/, ''));
  const age = Date.now() - Date.parse(report.backupCreatedAt);
  const restoreTime = Date.parse(report.restoreVerifiedAt);
  if (bytes.subarray(0, 5).toString() !== 'PGDMP' || hash !== (env.STS_CLOUD_NOTIFICATIONS017_BACKUP_SHA256 || '').toLowerCase() ||
      report.status !== 'PASS_RESTORE_VERIFICATION' || report.sourceDatabase !== LOCAL_DEVELOPMENT_DATABASE ||
      report.sourceHost !== new URL(env.STS_CLOUD_DATABASE_URL).hostname || report.sha256?.toLowerCase() !== hash ||
      report.backupBytes !== bytes.length || !Number.isFinite(age) || age < 0 || age > 24 * 60 * 60 * 1000 ||
      !Number.isFinite(restoreTime) || restoreTime < Date.parse(report.backupCreatedAt) || restoreTime > Date.now() ||
      report.pgDumpExit !== 0 || report.pgRestoreExit !== 0 || report.ledgerMatched !== true ||
      report.schemaMatched !== true || report.dataMatched !== true || report.notificationsAbsent !== true ||
      !/^sts_notifications017_restore_[a-z0-9_]+$/.test(report.restoreDatabase || '') ||
      !['127.0.0.1', '::1'].includes(report.restoreServerAddress) || !/^18\./.test(report.restoreServerVersion || '')) {
    throw new Error('CLOUD notifications backup/restore proof failed, mismatched, or older than 24 hours.');
  }
  return hash;
}

const quoteIdentifier = (value) => '"' + value.replaceAll('"', '""') + '"';

async function captureNotificationsBusinessData(client, names) {
  const result = {};
  for (const name of names) {
    result[name] = (await client.query(`SELECT count(*)::text AS count,
      md5(COALESCE(string_agg(row_to_json(x)::text,',' ORDER BY row_to_json(x)::text COLLATE "C"),'')) AS digest
      FROM public.${quoteIdentifier(name)} x`)).rows[0];
  }
  return result;
}

async function prepareCloudNotifications017(client) {
  await client.query("SET LOCAL lock_timeout='8s'; SET LOCAL statement_timeout='120s'; SET LOCAL TIME ZONE 'UTC'; SET LOCAL DateStyle='ISO, YMD'");
  const schema = (await client.query(`SELECT to_regclass('public.notifications') IS NULL AS absent,
    to_regprocedure('public.sts_notify_customer(integer,text,text,text,text,text)') IS NULL AS helper_absent,
    to_regprocedure('public.sts_notification_event()') IS NULL AS trigger_function_absent`)).rows[0];
  if (!Object.values(schema).every(Boolean)) throw new Error('CLOUD notifications schema conflicts with pending migration 017.');
  const names = (await client.query("SELECT tablename FROM pg_tables WHERE schemaname='public' AND tablename<>'schema_migrations' ORDER BY tablename COLLATE \"C\"")).rows.map((r) => r.tablename);
  for (const name of ['users', 'roles', 'favorites', 'behavior_logs', 'bookings', 'payments', 'tours', 'companies', 'tour_departures', 'email_outbox']) {
    if (!names.includes(name)) throw new Error('CLOUD notifications migration schema prerequisite missing.');
  }
  await client.query(`LOCK TABLE ${names.map((name) => `public.${quoteIdentifier(name)}`).join(',')} IN SHARE ROW EXCLUSIVE MODE`);
  const tables = await captureNotificationsBusinessData(client, names);
  const sequences = (await client.query("SELECT sequencename,last_value FROM pg_sequences WHERE schemaname='public' ORDER BY sequencename")).rows;
  const expected = (await client.query(`SELECT (
    (SELECT count(*) FROM bookings b JOIN tour_departures d ON d.id=b.tour_departure_id JOIN tours t ON t.id=d.tour_id
      JOIN users u ON u.id=b.user_id JOIN roles r ON r.id=u.role_id AND r.code='CUSTOMER'
      CROSS JOIN LATERAL (VALUES(b.created_at),(b.confirmed_at),(b.cancelled_at),(b.completed_at)) e(at) WHERE e.at IS NOT NULL AND e.at<=now()) +
    (SELECT count(*) FROM payments p JOIN bookings b ON b.id=p.booking_id JOIN users u ON u.id=b.user_id
      JOIN roles r ON r.id=u.role_id AND r.code='CUSTOMER' WHERE p.status='SUCCESS' AND p.paid_at IS NOT NULL AND p.paid_at<=now()) +
    (SELECT count(*) FROM behavior_logs l JOIN tours t ON t.id=l.tour_id JOIN users u ON u.id=l.user_id
      JOIN roles r ON r.id=u.role_id AND r.code='CUSTOMER' WHERE l.action_type IN ('FAVORITE','UNFAVORITE') AND l.created_at<=now()) +
    (SELECT count(*) FROM favorites f JOIN tours t ON t.id=f.tour_id JOIN users u ON u.id=f.user_id
      JOIN roles r ON r.id=u.role_id AND r.code='CUSTOMER' WHERE f.created_at<=now() AND NOT EXISTS(
        SELECT 1 FROM behavior_logs l WHERE l.user_id=f.user_id AND l.tour_id=f.tour_id AND l.action_type='FAVORITE'
        AND l.created_at>=f.created_at AND l.created_at<=now()))
    )::text AS count`)).rows[0].count;
  return { names, tables, sequences, expected };
}

async function verifyCloudNotifications017(client, before) {
  const tables = await captureNotificationsBusinessData(client, before.names);
  const sequences = (await client.query("SELECT sequencename,last_value FROM pg_sequences WHERE schemaname='public' AND sequencename<>'notifications_id_seq' ORDER BY sequencename")).rows;
  if (JSON.stringify(tables) !== JSON.stringify(before.tables) || JSON.stringify(sequences) !== JSON.stringify(before.sequences)) {
    throw new Error('CLOUD notifications migration changed preexisting business data or sequence states.');
  }
  const schema = (await client.query(`SELECT
    to_regclass('public.notifications') IS NOT NULL AS table_present,
    to_regclass('public.idx_notifications_user_history') IS NOT NULL AS history_index,
    to_regclass('public.idx_notifications_user_unread') IS NOT NULL AS unread_index,
    EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='public.notifications'::regclass AND contype='u' AND convalidated) AS unique_key,
    NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='public.notifications'::regclass AND NOT convalidated) AS constraints_valid,
    (SELECT count(*)=5 FROM pg_trigger WHERE tgname=ANY(ARRAY['trg_notifications_favorites','trg_notifications_bookings',
      'trg_notifications_payments','trg_notifications_tours','trg_notifications_departures']) AND NOT tgisinternal AND tgenabled='O') AS triggers_present,
    to_regprocedure('public.sts_notify_customer(integer,text,text,text,text,text)') IS NOT NULL AS helper_present,
    to_regprocedure('public.sts_notification_event()') IS NOT NULL AS trigger_function_present`)).rows[0];
  if (!Object.values(schema).every(Boolean)) throw new Error('CLOUD notifications schema postcondition failed.');
  const data = (await client.query(`SELECT count(*)::text AS count,count(*) FILTER(WHERE read_at IS NULL)::int AS unread,
    count(*) FILTER(WHERE event_type='LOGIN_SUCCESS')::int AS logins FROM public.notifications`)).rows[0];
  if (data.count !== before.expected || data.unread !== 0 || data.logins !== 0) throw new Error('CLOUD historical notification backfill postcondition failed.');
  const initial = await captureNotificationsBusinessData(client, ['notifications']);
  await client.query(`SELECT public.sts_notify_customer(user_id,event_type,title,message,href,event_key)
    FROM public.notifications ORDER BY id LIMIT 1`);
  const repeated = await captureNotificationsBusinessData(client, ['notifications']);
  if (JSON.stringify(initial) !== JSON.stringify(repeated)) throw new Error('CLOUD notifications duplicate-event postcondition failed.');
  console.log(`Notifications backfill verified: ${data.count} read historical events; business data and existing sequences MATCH.`);
}

async function main() {
  let client;
  let lockAcquired = false;

  try {
    const argv = process.argv.slice(2);
    const mode = getMode(argv);
    const cloud = argv.includes('--cloud');
    const config = cloud ? buildCloudConnectionConfig(mode) : buildConnectionConfig(mode);

    if (mode === 'apply-notifications-017') verifyNotificationsBackup();

    client = new Client(config);

    await client.connect();
    if (mode === 'plan') await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');

    console.log('\n========================================');
    console.log(' Smart Travel System - DB Migration');
    console.log('========================================');
    console.log(`Mode: ${mode.toUpperCase()}`);

    // Verify actual target before any schema writes.
    if (cloud) {
      if (client.connection.stream.authorized !== true) throw new Error('CLOUD TLS verification failed.');
      const result = await client.query(`SELECT current_database() AS name,
        host(inet_server_addr()) AS server,
        COALESCE((SELECT ssl FROM pg_stat_ssl WHERE pid = pg_backend_pid()), FALSE) AS tls`);
      assertCloudDatabaseIdentity(result.rows[0], config.database);
      if (['127.0.0.1', '::1'].includes(result.rows[0].server)) throw new Error('CLOUD server must not be loopback.');
      console.log('CLOUD database and TLS verified.');
    } else {
      await verifyDatabase(client, config.database, mode);
    }

    await client.query(
      `SELECT pg_advisory_lock(hashtext($1))`,
      ['smart_travel_system_schema_migrations']
    );

    lockAcquired = true;

    const applied = await getAppliedMigrations(client);
    const files = getMigrationFiles();

    // Validate all existing checksums before applying SQL.
    const plan = buildMigrationPlan(files, applied);
    assertMigrationApplyTarget(plan, config.database, mode, cloud);

    if (!cloud && mode !== 'plan' && plan.some((item) => [NOTIFICATIONS_MIGRATION,PARTNER_MIGRATION,PARTNER_ACCOUNT_MIGRATION,PARTNER_FEEDBACK_MIGRATION].includes(item.file) && item.status === 'APPLY')) {
      const target = (await client.query(`SELECT current_database() AS name,
        host(inet_server_addr()) AS server,host(inet_client_addr()) AS client,
        inet_server_port() AS port`)).rows[0];
      if (cloud || target.name !== DATA03_TEST_DATABASE || target.port !== 5432 ||
          !['127.0.0.1','::1'].includes(target.server) || !['127.0.0.1','::1'].includes(target.client)) {
        throw new Error('Migration 017/018/019/020 actual connection must be LOCAL TEST on loopback port 5432.');
      }
    }

    console.log('\n=== MIGRATION PLAN ===');

    console.table(
      plan.map(({ file, status }) => ({
        migration: file,
        status
      }))
    );

    const pending = plan.filter(
      (item) => item.status === 'APPLY'
    );

    const deferred = plan.filter(
      (item) => item.status === 'DEFERRED'
    );

    console.log(`Pending migrations: ${pending.length}`);
    console.log(`Deferred migrations: ${deferred.length}`);

    // Read-only mode: do not create schema_migrations
    // and do not execute migration SQL.
    if (mode === 'plan') {
      await client.query('ROLLBACK');
      console.log('\nMigration plan completed.');
      console.log('No database changes were made.');
      return;
    }

    if (pending.length === 0) {
      console.log('\nNo pending migrations to apply.');
      return;
    }

    const cloudEmailApply = cloud && mode === 'apply-email-016';
    const cloudNotificationsApply = cloud && mode === 'apply-notifications-017';
    if (cloudEmailApply) {
      if (pending.length !== 1 || pending[0].file !== CLOUD_EMAIL_OUTBOX_MIGRATION) {
        throw new Error('CLOUD migration blocked: plan must contain only migration 016.');
      }
      const prerequisites = await client.query(`
        SELECT to_regclass('public.users') IS NOT NULL AS users,
               to_regclass('public.bookings') IS NOT NULL AS bookings,
               to_regclass('public.email_outbox') IS NOT NULL AS email_outbox
      `);
      const schema = prerequisites.rows[0];
      if (!schema.users || !schema.bookings || schema.email_outbox) {
        throw new Error('CLOUD migration 016 schema preconditions failed.');
      }
    }

    const data03Migrations = new Set([
      '001_identity_and_companies.sql', '002_travel_core.sql', '003_booking_review_core.sql',
      '004_personalization_recommendation.sql', '005_data_freshness_ingestion.sql',
      '006_payment_core.sql', '007_chatbot.sql', '008_platform_settings.sql',
      '009_tour_services.sql', '010_vnpay_payment_method.sql', '011_tour_embedding_cache.sql',
      '012_tour_source_provenance.sql', '013_booking_snapshot.sql', '015_travel_styles.sql',
      '016_email_outbox.sql', '017_in_app_notifications.sql', '018_partner_onboarding.sql', '019_partner_account_link.sql', '020_partner_feedback_notifications.sql'
    ]);
    const data03Target = !cloud && config.database === 'smart_travel_system_v2_data03_test';
    if (!cloudEmailApply && !cloudNotificationsApply && pending.some((item) => data03Target ? !data03Migrations.has(item.file) : item.file !== '015_travel_styles.sql')) {
      throw new Error('Migration blocked: DATA-02 APPLY permits only migration 015.');
    }

    if (!cloudEmailApply && !cloudNotificationsApply) await ensureMigrationTable(client);

    let appliedCount = 0;

    for (const item of pending) {
      console.log(`\n[APPLY] ${item.file}`);

      await client.query('BEGIN');

      try {
        const notificationsBaseline = cloudNotificationsApply ? await prepareCloudNotifications017(client) : null;
        await client.query(item.sql);
        if (notificationsBaseline) await verifyCloudNotifications017(client, notificationsBaseline);

        if (cloudEmailApply) {
          const schema = (await client.query(`
            SELECT to_regclass('public.email_outbox') IS NOT NULL AS table_present,
                   to_regclass('public.idx_email_outbox_ready') IS NOT NULL AS ready_index,
                   to_regclass('public.idx_email_outbox_expired_lease') IS NOT NULL AS lease_index,
                   to_regclass('public.idx_email_outbox_admin_status_created') IS NOT NULL AS admin_index,
                   to_regclass('public.idx_email_outbox_booking') IS NOT NULL AS booking_index
          `)).rows[0];
          if (Object.values(schema).some((value) => value !== true)) {
            throw new Error('Migration 016 postcondition failed.');
          }
        }

        await client.query(
          `
          INSERT INTO public.schema_migrations (
            version,
            checksum
          )
          VALUES ($1, $2)
          `,
          [item.file, item.fileChecksum]
        );

        await client.query('COMMIT');

        appliedCount++;
        console.log(`[OK] ${item.file}`);

      } catch (err) {
        await client.query('ROLLBACK');

        throw new Error(
          `Migration "${item.file}" failed: ${err.message}`
        );
      }
    }

    console.log('\n========================================');
    console.log(`Applied migrations: ${appliedCount}`);
    console.log(`Deferred migrations: ${deferred.length}`);
    console.log('Database migration completed successfully.');
    console.log('========================================');

  } catch (err) {
    console.error('\nMIGRATION FAILED');
    if (process.argv.slice(2).includes('--cloud') && !/^(CLOUD|Invalid CLOUD|Applied migration|Migration \"|Duplicate migration|No migration|Migration directory)/.test(err.message)) {
      console.error('CLOUD connection or query failed; check configuration and TLS locally.');
    } else {
      console.error(err.message);
    }
    process.exitCode = 1;

  } finally {
    if (client && lockAcquired) {
      try {
        await client.query(
          `SELECT pg_advisory_unlock(hashtext($1))`,
          ['smart_travel_system_schema_migrations']
        );
      } catch (_) {
        // Ignore unlock errors during shutdown.
      }
    }

    if (client) {
      await client.end().catch(() => {});
    }
  }
}

if (require.main === module) void main();

module.exports = {
  assertCloudDatabaseIdentity,
  assertCloudEmail016Approval,
  assertCloudNotifications017Approval,
  verifyNotificationsBackup,
  prepareCloudNotifications017,
  verifyCloudNotifications017,
  assertMigrationApplyTarget,
  buildCloudConnectionConfig,
  getMode,
};
