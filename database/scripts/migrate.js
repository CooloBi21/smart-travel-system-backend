
require('dotenv').config({ quiet: true });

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

  throw new Error(
    'Invalid arguments. Use --plan or --apply.'
  );
}

function buildCloudConnectionConfig(mode, env = process.env) {
  if (mode === 'apply') {
    throw new Error('CLOUD APPLY is disabled; use the guarded --apply-email-016 mode only.');
  }
  if (mode !== 'plan' && mode !== 'apply-email-016') {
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

async function main() {
  let client;
  let lockAcquired = false;

  try {
    const argv = process.argv.slice(2);
    const mode = getMode(argv);
    const cloud = argv.includes('--cloud');
    const config = cloud ? buildCloudConnectionConfig(mode) : buildConnectionConfig(mode);

    client = new Client(config);

    await client.connect();

    console.log('\n========================================');
    console.log(' Smart Travel System - DB Migration');
    console.log('========================================');
    console.log(`Mode: ${mode.toUpperCase()}`);

    // Verify actual target before any schema writes.
    if (cloud) {
      if (client.connection.stream.authorized !== true) throw new Error('CLOUD TLS verification failed.');
      const result = await client.query(`SELECT current_database() AS name,
        COALESCE((SELECT ssl FROM pg_stat_ssl WHERE pid = pg_backend_pid()), FALSE) AS tls`);
      assertCloudDatabaseIdentity(result.rows[0], config.database);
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
      console.log('\nMigration plan completed.');
      console.log('No database changes were made.');
      return;
    }

    if (pending.length === 0) {
      console.log('\nNo pending migrations to apply.');
      return;
    }

    const cloudEmailApply = cloud && mode === 'apply-email-016';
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
      '016_email_outbox.sql'
    ]);
    const data03Target = !cloud && config.database === 'smart_travel_system_v2_data03_test';
    if (!cloudEmailApply && pending.some((item) => data03Target ? !data03Migrations.has(item.file) : item.file !== '015_travel_styles.sql')) {
      throw new Error('Migration blocked: DATA-02 APPLY permits only migration 015.');
    }

    if (!cloudEmailApply) await ensureMigrationTable(client);

    let appliedCount = 0;

    for (const item of pending) {
      console.log(`\n[APPLY] ${item.file}`);

      await client.query('BEGIN');

      try {
        await client.query(item.sql);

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
  assertMigrationApplyTarget,
  buildCloudConnectionConfig,
  getMode,
};
