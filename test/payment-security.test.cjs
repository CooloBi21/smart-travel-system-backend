const test = require('node:test');
const assert = require('node:assert/strict');
const { PaymentsService } = require('../dist/payments/payments.service');
const { BookingsRepository } = require('../dist/bookings/repositories/bookings.repository');

const enabled = { get: (key) => key === 'PAYMENT_SIMULATION_ENABLED' ? 'true' : '' };
const booking = { id: 41, userId: 7, status: 'PENDING', guestCount: 1, unitPrice: 100, departureDate: '2099-01-01' };

function simulateFixture(method, competing = false) {
  const statements = [];
  const payment = { id: 9, bookingId: 41, paymentMethod: method, status: 'PENDING', transactionReference: 'VNP-ORIGINAL' };
  const client = { query: async (sql) => {
    statements.push(sql);
    if (sql.includes('FROM public.bookings b')) return { rows: [booking] };
    if (sql.includes("payment_method = 'VNPAY'") && sql.includes('SELECT id')) return { rows: competing ? [{ id: 10 }] : [] };
    if (sql.includes('FROM public.payments') && sql.includes('FOR UPDATE')) return { rows: [payment] };
    if (sql.includes('UPDATE public.payments')) return { rows: [{ ...payment, status: 'SUCCESS' }] };
    if (sql.includes('UPDATE public.bookings')) return { rows: [{ id: 41 }] };
    throw new Error(`Unexpected query: ${sql}`);
  } };
  return { service: new PaymentsService({ withTransaction: (fn) => fn(client) }, {}, enabled), statements, payment };
}

for (const result of ['SUCCESS', 'FAILED']) {
  test(`simulation ${result} rejects VNPAY without mutations`, async () => {
    const fixture = simulateFixture('VNPAY');
    await assert.rejects(fixture.service.simulatePayment(7, 9, { result }), /Only simulated/);
    assert.equal(fixture.payment.status, 'PENDING');
    assert.equal(fixture.payment.transactionReference, 'VNP-ORIGINAL');
    assert.ok(fixture.statements.every((sql) => !/^\s*UPDATE/i.test(sql)));
  });
}

test('simulation disabled by default and by false string', async () => {
  for (const config of [undefined, { get: () => 'false' }]) {
    const service = new PaymentsService({}, {}, config);
    await assert.rejects(service.createPayment(7, 41), /disabled/);
    await assert.rejects(service.simulatePayment(7, 9, { result: 'SUCCESS' }), /disabled/);
  }
});

test('simulation rejects competing VNPay pending attempt', async () => {
  const fixture = simulateFixture('SIMULATED', true);
  await assert.rejects(fixture.service.simulatePayment(7, 9, { result: 'SUCCESS' }), /awaiting verification/);
  assert.ok(fixture.statements.every((sql) => !/^\s*UPDATE/i.test(sql)));
});

test('simulation succeeds only with guarded SQL', async () => {
  const fixture = simulateFixture('SIMULATED');
  const result = await fixture.service.simulatePayment(7, 9, { result: 'SUCCESS' });
  assert.equal(result.status, 'SUCCESS');
  assert.match(fixture.statements.find((sql) => sql.includes('UPDATE public.payments')), /payment_method = 'SIMULATED'/);
});

test('simulation cannot process another customer payment', async () => {
  const fixture = simulateFixture('SIMULATED');
  await assert.rejects(fixture.service.simulatePayment(99, 9, { result: 'SUCCESS' }), /Payment not found/);
  assert.ok(fixture.statements.every((sql) => !/^\s*UPDATE/i.test(sql)));
});

for (const mode of ['SIMULATED', 'VNPAY']) {
  test(`creating ${mode} rejects a competing pending attempt`, async () => {
    const statements = [];
    const client = { query: async (sql) => {
      statements.push(sql);
      if (sql.includes('FROM public.bookings b')) return { rows: [booking] };
      if (sql.includes("status = 'SUCCESS'")) return { rows: [] };
      if (sql.includes("status = 'PENDING'") && sql.includes('FOR UPDATE')) return { rows: [{ id: 10 }] };
      throw new Error(`Unexpected query: ${sql}`);
    } };
    const config = { get: (key) => ({ PAYMENT_SIMULATION_ENABLED: 'true', VNPAY_TEST_ENABLED: 'true', VNPAY_TEST_ENVIRONMENT: 'TEST', VNPAY_TEST_TMN_CODE: 'test', VNPAY_TEST_HASH_SECRET: 'test', VNPAY_TEST_PAYMENT_URL: 'https://sandbox.vnpaytest.vn/paymentv2/vpcpay.html', VNPAY_TEST_QUERY_URL: '', VNPAY_TEST_RETURN_URL: 'https://example.invalid/api/payments/vnpay/return', VNPAY_TEST_IPN_URL: 'https://example.invalid/api/payments/vnpay/ipn', VNPAY_TEST_API_VERSION: '2.1.0', VNPAY_TEST_EXPIRE_MINUTES: '15' })[key] };
    const service = new PaymentsService({ withTransaction: (fn) => fn(client) }, {}, config);
    const operation = mode === 'VNPAY' ? service.createVnpayPayment(7, 41, '127.0.0.1') : service.createPayment(7, 41);
    await assert.rejects(operation, /pending/i);
    assert.ok(statements.every((sql) => !/^\s*(INSERT|UPDATE)/i.test(sql)));
  });
}

for (const owner of ['User', 'Company']) {
  test(`${owner} cancellation blocks pending VNPay after locks`, async () => {
    const statements = [];
    const client = { query: async (sql) => {
      statements.push(sql);
      if (sql.includes('FOR UPDATE OF b')) return { rows: [{ id: 41 }] };
      if (sql.includes('FOR UPDATE OF p')) return { rows: [{ id: 9, paymentMethod: 'VNPAY', status: 'PENDING' }] };
      throw new Error('Unexpected mutation');
    } };
    const repo = new BookingsRepository({ withTransaction: (fn) => fn(client) });
    await assert.rejects(repo[`cancelPendingBy${owner}`](41, 7, 'PENDING'), /awaiting verification/);
    assert.equal(statements.length, 2);
  });
}
