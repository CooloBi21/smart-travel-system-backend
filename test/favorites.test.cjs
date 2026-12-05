require('reflect-metadata');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { GUARDS_METADATA } = require('@nestjs/common/constants');
const { FavoritesController } = require('../dist/favorites/favorites.controller');
const { FavoritesService } = require('../dist/favorites/favorites.service');
const { ROLES_KEY } = require('../dist/auth/decorators/roles.decorator');

test('favorites controller requires JWT and CUSTOMER role', () => {
  assert.deepEqual(Reflect.getMetadata(ROLES_KEY, FavoritesController), ['CUSTOMER']);
  assert.equal(Reflect.getMetadata(GUARDS_METADATA, FavoritesController).length, 2);
});

test('favorites service validates tour ID before querying', async () => {
  const service = new FavoritesService({ status: () => { throw new Error('unexpected query'); } });
  await assert.rejects(service.status(1, -1), /không hợp lệ/);
});
