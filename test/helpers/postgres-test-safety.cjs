const DEVELOPMENT_DATABASE = 'smart_travel_system_v2';
const TEST_DATABASE = 'smart_travel_system_v2_test';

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
  return decodeURIComponent(url.pathname.replace(/^\//, ''));
}

function assertSafeTestDatabaseUrl(connectionString) {
  const database = databaseNameFromUrl(connectionString);
  if (database === DEVELOPMENT_DATABASE) {
    throw new Error('Safety stop: concurrency tests cannot target the development database.');
  }
  if (database !== TEST_DATABASE || !database.endsWith('_test')) {
    throw new Error(`Safety stop: expected dedicated test database ${TEST_DATABASE}.`);
  }
  return database;
}

function assertConnectedTestDatabase(database) {
  if (database !== TEST_DATABASE || database === DEVELOPMENT_DATABASE || !database.endsWith('_test')) {
    throw new Error(`Safety stop: connected database must be ${TEST_DATABASE}.`);
  }
}

module.exports = {
  DEVELOPMENT_DATABASE,
  TEST_DATABASE,
  databaseNameFromUrl,
  assertSafeTestDatabaseUrl,
  assertConnectedTestDatabase,
};
