const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Client } = require('pg');
require('dotenv').config({ quiet: true });
const { TravelStylesRepository } = require('../dist/travel-styles/repositories/travel-styles.repository');
const { TravelStylesService } = require('../dist/travel-styles/travel-styles.service');
const { TravelStylesController } = require('../dist/travel-styles/travel-styles.controller');
const { requireActiveTravelStyle } = require('../database/scripts/validate-travel-style');

test('test database display includes inactive catalog and importer rejects it', { skip: process.env.STS_RUN_STYLE_COMPAT_PG !== 'YES' }, async () => {
  const client = new Client({ host: '127.0.0.1', port: Number(process.env.DB_PORT || 5432), user: process.env.DB_USER, password: process.env.DB_PASSWORD, database: 'smart_travel_system_v2_test' });
  await client.connect();
  try {
    const identity = (await client.query('SELECT current_database() AS db, inet_server_addr()::text AS server, inet_client_addr()::text AS client')).rows[0];
    assert.equal(identity.db, 'smart_travel_system_v2_test');
    assert.match(identity.server, /^127\./);
    assert.match(identity.client, /^127\./);
    const code = `STS_COMPAT_${process.pid}`;
    await client.query('BEGIN');
    try {
      await client.query('INSERT INTO public.travel_styles(code,name,is_active) VALUES($1,$2,FALSE)', [code, 'Style compatibility fixture']);
      const repository = new TravelStylesRepository(client);
      const service = new TravelStylesService(repository);
      const controller = new TravelStylesController(service);
      assert.deepEqual((await controller.getDisplayCatalog()).find((row) => row.code === code), { code, name: 'Style compatibility fixture', isActive: false });
      assert.equal((await service.getAllActive()).some((row) => row.code === code), false);
      await assert.rejects(requireActiveTravelStyle(client, code, true), /inactive/);
    } finally {
      await client.query('ROLLBACK');
    }
    assert.equal((await client.query('SELECT code FROM public.travel_styles WHERE code=$1', [code])).rowCount, 0);
  } finally {
    await client.end();
  }
});
