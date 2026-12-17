'use strict';

require('dotenv').config({ quiet: true });
require('reflect-metadata');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { Client } = require('pg');
const jwt = require('jsonwebtoken');
const { NestFactory } = require('@nestjs/core');
const { AppModule } = require('../dist/app.module.js');

const database = 'smart_travel_system_v2_data03_test';
const localHosts = new Set(['127.0.0.1', 'localhost', '::1']);

async function main() {
  if (process.env.STS_CLOUD_DATABASE_URL || process.env.MIGRATION_DATABASE_URL
    || process.env.DB_TARGET_NAME !== database || !localHosts.has(process.env.DB_HOST)) {
    throw new Error('Safety stop: HTTP acceptance is restricted to LOCAL TEST loopback.');
  }
  if (!process.env.JWT_SECRET) throw new Error('Local JWT configuration is unavailable.');
  const client = new Client({
    host: process.env.DB_HOST, port: Number(process.env.DB_PORT || 5432),
    user: process.env.DB_USER, password: process.env.DB_PASSWORD, database,
    ssl: false, connectionTimeoutMillis: 5000,
  });
  await client.connect();
  const identity = (await client.query(`SELECT current_database() AS db,
    inet_server_addr() <<= inet '127.0.0.0/8' AS server_loopback,
    inet_client_addr() <<= inet '127.0.0.0/8' AS client_loopback`)).rows[0];
  if (identity.db !== database || !identity.server_loopback || !identity.client_loopback) {
    await client.end();
    throw new Error('Safety stop: actual HTTP-test database connection is not LOCAL loopback.');
  }
  const users = (await client.query(`SELECT r.code,u.id,u.email FROM public.users u
    JOIN public.roles r ON r.id=u.role_id WHERE u.is_active=TRUE
      AND r.code IN ('PLATFORM_ADMIN','COMPANY_ADMIN','CUSTOMER')
    ORDER BY CASE r.code WHEN 'PLATFORM_ADMIN' THEN 1 WHEN 'COMPANY_ADMIN' THEN 2 ELSE 3 END,u.id`)).rows;
  const roles = new Map();
  for (const user of users) if (!roles.has(user.code)) roles.set(user.code, user);
  if (!roles.has('PLATFORM_ADMIN') || !roles.has('CUSTOMER')) {
    await client.end();
    throw new Error('An active LOCAL Platform Admin and Customer are required for HTTP role acceptance.');
  }
  const before = Number((await client.query('SELECT COUNT(*)::int AS n FROM public.email_outbox')).rows[0].n);
  const fixtureKey = `email02-http-${randomUUID()}`;
  const fixturePayload = { kind: 'welcome', idempotencyKey: fixtureKey, to: 'qa@example.invalid',
    fromName: 'STS TEST', fromAddress: 'qa@example.invalid', subject: '[TEST] retry acceptance',
    html: '<p>temporary acceptance fixture</p>', text: 'temporary acceptance fixture' };
  let fixtureId;
  let app;
  let clientEnded = false;
  const results = {};
  const tokenFor = (user) => jwt.sign({ sub: user.id, email: user.email, roleCode: user.code }, process.env.JWT_SECRET, { expiresIn: '1m' });
  try {
    fixtureId = (await client.query(`INSERT INTO public.email_outbox
      (unique_event_key,event_type,user_id,effective_recipient,subject,immutable_payload,provider,test_mode,status,attempt_count,last_error_code,last_error_summary)
      VALUES($1,'WELCOME',$2,'qa@example.invalid','[TEST] retry acceptance',$3::jsonb,'mock',TRUE,'FAILED',4,'rate_limit','Temporary mock failure') RETURNING id`,
    [fixtureKey, roles.get('PLATFORM_ADMIN').id, JSON.stringify(fixturePayload)])).rows[0].id;
    await client.end();
    clientEnded = true;

    process.env.EMAIL_ENABLED = 'false';
    process.env.EMAIL_WORKER_PAUSED = 'true';
    app = await NestFactory.create(AppModule, { logger: false });
    app.setGlobalPrefix('api');
    await app.listen(0, '127.0.0.1');
    const address = app.getHttpServer().address();
    const base = `http://127.0.0.1:${address.port}/api/platform/email-notifications`;

    let response = await fetch(`${base}/summary`);
    assert.equal(response.status, 401);
    results.unauthenticated = '401';

    response = await fetch(`${base}/summary`, { headers: { Authorization: `Bearer ${tokenFor(roles.get('PLATFORM_ADMIN'))}` } });
    assert.equal(response.status, 200);
    const summary = await response.json();
    assert.equal(summary.total, before + 1);
    results.platformAdmin = '200';

    response = await fetch(`${base}?page=1&pageSize=5&search=${encodeURIComponent(fixtureKey)}`, {
      headers: { Authorization: `Bearer ${tokenFor(roles.get('PLATFORM_ADMIN'))}` },
    });
    assert.equal(response.status, 200);
    const listed = await response.json();
    assert.equal(listed.total, 1);
    assert.equal(listed.rows[0].recipient, 'q***a@example.invalid');
    assert.equal('effective_recipient' in listed.rows[0], false);
    results.searchAndRecipientMask = 'PASS';

    response = await fetch(`${base}/${fixtureId}`, { headers: { Authorization: `Bearer ${tokenFor(roles.get('PLATFORM_ADMIN'))}` } });
    assert.equal(response.status, 200);
    const details = await response.json();
    assert.equal(details.test_mode, true);
    assert.equal('immutable_payload' in details, false);
    results.detailsPayloadProtection = 'PASS';

    response = await fetch(`${base}?page=1&pageSize=5&status=INVALID`, {
      headers: { Authorization: `Bearer ${tokenFor(roles.get('PLATFORM_ADMIN'))}` },
    });
    assert.equal(response.status, 400);
    results.platformFilterValidation = '400';

    response = await fetch(`${base}/summary`, { headers: { Authorization: `Bearer ${tokenFor(roles.get('CUSTOMER'))}` } });
    assert.equal(response.status, 403);
    results.customerDenied = '403';

    if (roles.has('COMPANY_ADMIN')) {
      response = await fetch(`${base}/summary`, { headers: { Authorization: `Bearer ${tokenFor(roles.get('COMPANY_ADMIN'))}` } });
      assert.equal(response.status, 403);
      results.companyAdminDenied = '403';
    }
    response = await fetch(`${base}/${fixtureId}/retry`, {
      method: 'POST', headers: { Authorization: `Bearer ${tokenFor(roles.get('PLATFORM_ADMIN'))}` },
    });
    assert.equal(response.status, 201);
    results.manualRetry = '201';
  } finally {
    if (app) await app.close();
    if (!clientEnded) await client.end().catch(() => {});
    const cleanup = new Client({
      host: process.env.DB_HOST, port: Number(process.env.DB_PORT || 5432),
      user: process.env.DB_USER, password: process.env.DB_PASSWORD, database,
      ssl: false, connectionTimeoutMillis: 5000,
    });
    await cleanup.connect();
    if (fixtureId) await cleanup.query('DELETE FROM public.email_outbox WHERE id=$1 AND unique_event_key=$2', [fixtureId, fixtureKey]);
    const after = Number((await cleanup.query('SELECT COUNT(*)::int AS n FROM public.email_outbox')).rows[0].n);
    await cleanup.end();
    assert.equal(after, before);
  }
  console.log(JSON.stringify({ database, loopback: true, endpoints: results, outboxCountUnchanged: true }));
}

main().catch(() => { console.error('Email management HTTP acceptance failed or was blocked; details withheld.'); process.exitCode = 1; });
