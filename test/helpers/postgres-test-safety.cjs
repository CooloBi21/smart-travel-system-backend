const DEVELOPMENT_DATABASE = 'smart_travel_system_v2';
const TEST_DATABASE = 'smart_travel_system_v2_test';
const DATA03_TEST_DATABASE = 'smart_travel_system_v2_data03_test';
const ALLOWED_TEST_DATABASES = new Set([TEST_DATABASE, DATA03_TEST_DATABASE]);

function databaseNameFromUrl(connectionString) {
  if (!connectionString) throw new Error('TEST_DATABASE_REQUIRED: STS_TEST_DATABASE_URL is missing.');
  let url;
  try {
    url = new URL(connectionString);
  } catch {
    throw new Error('STS_TEST_DATABASE_URL must be a valid PostgreSQL URL.');
  }
  if (!['postgres:', 'postgresql:'].includes(url.protocol)) {
    throw new Error('STS_TEST_DATABASE_URL must use the postgres protocol.');
  }
  if (!['localhost', '127.0.0.1', '::1', '[::1]'].includes(url.hostname)) {
    throw new Error('Safety stop: test database host must be loopback.');
  }
  return decodeURIComponent(url.pathname.replace(/^\//, ''));
}

function assertSafeTestDatabaseUrl(connectionString) {
  const database = databaseNameFromUrl(connectionString);
  if (database === DEVELOPMENT_DATABASE) {
    throw new Error('Safety stop: concurrency tests cannot target the development database.');
  }
  if (!ALLOWED_TEST_DATABASES.has(database)) {
    throw new Error('Safety stop: database is not on the dedicated local test allowlist.');
  }
  return database;
}

function assertConnectedTestDatabase(database) {
  if (!ALLOWED_TEST_DATABASES.has(database) || database === DEVELOPMENT_DATABASE) {
    throw new Error('Safety stop: connected database is not on the dedicated local test allowlist.');
  }
}

module.exports = {
  DEVELOPMENT_DATABASE,
  TEST_DATABASE,
  DATA03_TEST_DATABASE,
  databaseNameFromUrl,
  assertSafeTestDatabaseUrl,
  assertConnectedTestDatabase,
};
