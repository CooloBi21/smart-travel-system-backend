const test = require('node:test');
const assert = require('node:assert/strict');

const { PaymentsService } = require('../dist/payments/payments.service.js');
const {
  buildVnpayPaymentUrl,
  signVnpayParameters,
  signVnpayRaw,
  verifyVnpaySignature,
} = require('../dist/payments/vnpay.js');

const SECRET = 'sandbox-test-secret';
const TMN_CODE = 'TESTCODE';

function configService(overrides = {}) {
  const values = {
    VNPAY_TEST_ENABLED: 'true',
    VNPAY_TEST_ENVIRONMENT: 'TEST',
    VNPAY_TEST_TMN_CODE: TMN_CODE,
    VNPAY_TEST_HASH_SECRET: SECRET,
    VNPAY_TEST_PAYMENT_URL: 'https://sandbox.vnpaytest.vn/paymentv2/vpcpay.html',
    VNPAY_TEST_QUERY_URL: '',
    VNPAY_TEST_RETURN_URL: 'https://merchant.example/api/payments/vnpay/return',
    VNPAY_TEST_IPN_URL: 'https://merchant.example/api/payments/vnpay/ipn',
    VNPAY_TEST_API_VERSION: '2.1.0',
    VNPAY_TEST_EXPIRE_MINUTES: '15',
    VNPAY_TMN_CODE: TMN_CODE,
    VNPAY_HASH_SECRET: SECRET,
    VNPAY_PAYMENT_URL: 'https://sandbox.vnpayment.vn/paymentv2/vpcpay.html',
    VNPAY_RETURN_URL: 'https://merchant.example/api/payments/vnpay/return',
    FRONTEND_URL: 'http://localhost:5173',
  };
  Object.assign(values, overrides);
  return { get: (key) => values[key] };
}

test('new VNPay TEST configuration rejects disabled or unsafe endpoints before writing', async () => {
  for (const override of [
    { VNPAY_TEST_ENABLED: 'false' },
    { VNPAY_TEST_ENVIRONMENT: 'PRODUCTION' },
    { VNPAY_TEST_PAYMENT_URL: 'http://sandbox.vnpaytest.vn/paymentv2/vpcpay.html' },
    { VNPAY_TEST_PAYMENT_URL: 'https://elsewhere.vnpaytest.vn/paymentv2/vpcpay.html' },
    { VNPAY_TEST_QUERY_URL: 'https://user:pass@sandbox.vnpaytest.vn/query' },
    { VNPAY_TEST_IPN_URL: '' },
    { VNPAY_TEST_API_VERSION: 'not-a-version' },
    { VNPAY_TEST_EXPIRE_MINUTES: '0' },
    { VNPAY_TEST_IPN_URL: 'https://other.example/api/payments/vnpay/ipn' },
    { VNPAY_TEST_RETURN_URL: 'https://merchant.example/wrong/return' },
  ]) {
    let wrote = false;
    const original = configService();
    const config = { get: (key) => override[key] ?? original.get(key) };
    const service = new PaymentsService({ withTransaction: async () => { wrote = true; } }, {}, config);
    await assert.rejects(service.createVnpayPayment(7, 41, '127.0.0.1'), /TEST|HTTPS|version|callbacks/);
    assert.equal(wrote, false);
  }
});

function signedCallback(overrides = {}) {
  const query = {
    vnp_Amount: '10000000',
    vnp_ResponseCode: '00',
    vnp_TmnCode: TMN_CODE,
    vnp_TransactionStatus: '00',
    vnp_TxnRef: 'VNP-TEST-1',
    ...overrides,
  };
  return {
    ...query,
    vnp_SecureHash: signVnpayParameters(query, SECRET),
  };
}

test('new TEST payment URL uses configured merchant, API version, amount and unique TEST reference', async () => {
  const statements = [];
  const client = { query: async (sql, values) => {
    statements.push(sql);
    if (sql.includes('FROM public.bookings b')) return { rows: [{ id: 41, userId: 7, guestCount: 2, unitPrice: 125000, status: 'PENDING', departureDate: new Date(Date.now() + 86400000).toISOString() }] };
    if (sql.includes("status = 'SUCCESS'")) return { rows: [] };
    if (sql.includes("status = 'PENDING'") && sql.includes('FOR UPDATE')) return { rows: [] };
    if (sql.includes('INSERT INTO public.payments')) return { rows: [{ id: 91, bookingId: 41, amount: 250000, currency: 'VND', paymentMethod: 'VNPAY', status: 'PENDING', transactionReference: values[2], createdAt: new Date() }] };
    throw new Error(`Unexpected SQL: ${sql}`);
  } };
  const service = new PaymentsService({ withTransaction: (fn) => fn(client) }, {}, configService());
  const result = await service.createVnpayPayment(7, 41, '127.0.0.1');
  const url = new URL(result.paymentUrl);
  assert.equal(url.origin + url.pathname, 'https://sandbox.vnpaytest.vn/paymentv2/vpcpay.html');
  assert.equal(url.searchParams.get('vnp_TmnCode'), TMN_CODE);
  assert.equal(url.searchParams.get('vnp_Version'), '2.1.0');
  assert.equal(url.searchParams.get('vnp_Amount'), '25000000');
  assert.match(url.searchParams.get('vnp_CreateDate'), /^\d{14}$/);
  assert.match(url.searchParams.get('vnp_ExpireDate'), /^\d{14}$/);
  assert.equal(url.searchParams.get('vnp_CurrCode'), 'VND');
  assert.match(url.searchParams.get('vnp_TxnRef'), /^VNPT\d{13}[a-f0-9]{12}$/);
  assert.equal(url.searchParams.get('vnp_ReturnUrl'), 'https://merchant.example/api/payments/vnpay/return');
  assert.equal(verifyVnpaySignature(Object.fromEntries(url.searchParams), SECRET), true);
  assert.equal(result.payment.status, 'PENDING');
});

function payment(status = 'PENDING') {
  return {
    id: 91,
    bookingId: 41,
    amount: 100000,
    currency: 'VND',
    paymentMethod: 'VNPAY',
    status,
    transactionReference: 'VNP-TEST-1',
    paidAt: status === 'SUCCESS' ? new Date() : null,
    failureReason: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
}

function createIpnService(paymentStatus = 'PENDING', config = configService()) {
  const statements = [];
  const client = {
    query: async (text) => {
      statements.push(text);
      if (text.includes('FOR UPDATE OF b')) {
        return {
          rows: [{
            id: 41,
            userId: 7,
            guestCount: 1,
            unitPrice: 100000,
            status: 'PENDING',
            departureDate: '2026-12-01',
            paymentId: 91,
          }],
        };
      }
      if (text.includes('FROM public.payments') && text.includes('FOR UPDATE')) {
        return { rows: [payment(paymentStatus)] };
      }
      if (text.includes('UPDATE public.payments')) {
        return { rows: [{ id: 91 }] };
      }
      if (text.includes('UPDATE public.bookings')) {
        return { rows: [{ id: 41 }] };
      }
      throw new Error(`Unexpected SQL: ${text}`);
    },
  };
  let transactions = 0;
  const database = {
    withTransaction: async (operation) => {
      transactions += 1;
      return operation(client);
    },
  };
  return {
    service: new PaymentsService(database, {}, config),
    statements,
    getTransactions: () => transactions,
  };
}

const QUERY_RESPONSE_FIELDS = [
  'vnp_ResponseId', 'vnp_Command', 'vnp_ResponseCode', 'vnp_Message',
  'vnp_TmnCode', 'vnp_TxnRef', 'vnp_Amount', 'vnp_BankCode', 'vnp_PayDate',
  'vnp_TransactionNo', 'vnp_TransactionType', 'vnp_TransactionStatus',
  'vnp_OrderInfo', 'vnp_PromotionCode', 'vnp_PromotionAmount',
];

function signedQueryResponse(overrides = {}) {
  const response = {
    vnp_ResponseId: 'response-1',
    vnp_Command: 'querydr',
    vnp_ResponseCode: '00',
    vnp_Message: 'Success',
    vnp_TmnCode: TMN_CODE,
    vnp_TxnRef: 'VNP-TEST-1',
    vnp_Amount: '10000000',
    vnp_BankCode: 'NCB',
    vnp_PayDate: '20261022120000',
    vnp_TransactionNo: '15711577',
    vnp_TransactionType: '01',
    vnp_TransactionStatus: '00',
    vnp_OrderInfo: 'Thanh toan booking 41',
    vnp_PromotionCode: '',
    vnp_PromotionAmount: '',
    ...overrides,
  };
  const checksum = QUERY_RESPONSE_FIELDS
    .map((key) => String(response[key] ?? ''))
    .join('|');
  return { ...response, vnp_SecureHash: signVnpayRaw(checksum, SECRET) };
}

function createQueryService({ ownerId = 7, paymentStatus = 'PENDING', bookingStatus = 'PENDING', lockedStatus = paymentStatus, paymentMethod = 'VNPAY', transactionReference = 'VNP-TEST-1', config = configService() } = {}) {
  const statements = [];
  const record = { ...payment(paymentStatus), paymentMethod, transactionReference, userId: ownerId, bookingStatus };
  const client = {
    query: async (text) => {
      statements.push(text);
      if (text.includes('FOR UPDATE OF b')) {
        return { rows: [{ bookingId: 41, userId: ownerId, bookingStatus }] };
      }
      if (text.includes('FROM public.payments') && text.includes('FOR UPDATE')) {
        return { rows: [{ ...payment(lockedStatus), transactionReference }] };
      }
      if (text.includes('UPDATE public.payments')) {
        return { rows: [payment('SUCCESS')] };
      }
      if (text.includes('UPDATE public.bookings')) return { rows: [{ id: 41 }] };
      throw new Error(`Unexpected SQL: ${text}`);
    },
  };
  const database = {
    query: async (text) => {
      statements.push(text);
      return { rows: [record] };
    },
    withTransaction: async (operation) => operation(client),
  };
  return { service: new PaymentsService(database, {}, config), statements };
}

async function withQueryResponse(response, operation) {
  const originalFetch = global.fetch;
  global.fetch = async () => ({ ok: true, json: async () => response });
  try { return await operation(); } finally { global.fetch = originalFetch; }
}

test('VNPay HMAC-SHA512 signs sorted parameters and rejects tampering', () => {
  const parameters = {
    vnp_TxnRef: 'VNP-1',
    vnp_Amount: '10000000',
    vnp_TmnCode: TMN_CODE,
  };
  const hash = signVnpayParameters(parameters, SECRET);
  assert.equal(hash.length, 128);
  assert.equal(verifyVnpaySignature({ ...parameters, vnp_SecureHash: hash }, SECRET), true);
  assert.equal(verifyVnpaySignature({ ...parameters, vnp_Amount: '1', vnp_SecureHash: hash }, SECRET), false);
  const url = buildVnpayPaymentUrl('https://sandbox.example/pay', parameters, SECRET);
  assert.match(url, /^https:\/\/sandbox\.example\/pay\?/);
  assert.match(url, /vnp_SecureHash=[a-f0-9]{128}$/);
});

test('forged VNPay IPN cannot confirm a booking', async () => {
  const context = createIpnService();
  const result = await context.service.handleVnpayIpn({
    ...signedCallback(),
    vnp_SecureHash: '0'.repeat(128),
  });
  assert.deepEqual(result, { RspCode: '97', Message: 'Invalid signature' });
  assert.equal(context.getTransactions(), 0);
  assert.equal(context.statements.length, 0);
});

test('successful VNPay IPN locks booking before payment and confirms once', async () => {
  const context = createIpnService();
  const result = await context.service.handleVnpayIpn(signedCallback());
  assert.deepEqual(result, { RspCode: '00', Message: 'Confirm Success' });
  const bookingLock = context.statements.findIndex((sql) => sql.includes('FOR UPDATE OF b'));
  const paymentLock = context.statements.findIndex((sql) =>
    sql.includes('FROM public.payments') &&
    sql.includes('WHERE id = $1') &&
    sql.includes('FOR UPDATE'),
  );
  assert.ok(bookingLock >= 0 && bookingLock < paymentLock);
  assert.equal(context.statements.filter((sql) => sql.includes('UPDATE public.payments')).length, 1);
  assert.equal(context.statements.filter((sql) => sql.includes('UPDATE public.bookings')).length, 1);
  assert.match(context.statements.find((sql) => sql.includes('UPDATE public.payments')), /payment_method = 'VNPAY'/);
  assert.doesNotMatch(context.statements.find((sql) => sql.includes('UPDATE public.bookings')), /payment_method/);
});

test('new TEST merchant IPN uses its separate credentials and confirms the matching TEST reference', async () => {
  const context = createIpnService('PENDING', configService());
  const result = await context.service.handleVnpayIpn(signedCallback({ vnp_TxnRef: 'VNPT-TEST-1' }));
  assert.deepEqual(result, { RspCode: '00', Message: 'Confirm Success' });
  assert.equal(context.statements.filter((sql) => sql.includes('UPDATE public.payments')).length, 1);
  assert.equal(context.statements.filter((sql) => sql.includes('UPDATE public.bookings')).length, 1);
});

test('new TEST merchant return redirects to status only and does not mutate payment state', async () => {
  const service = new PaymentsService({}, {
    findByTransactionReference: async (reference) => ({ id: 91, bookingId: 41, amount: 100000, paymentMethod: 'VNPAY', transactionReference: reference }),
  }, configService());
  const redirect = await service.getVnpayReturnRedirect(signedCallback({ vnp_TxnRef: 'VNPT-TEST-1' }));
  assert.equal(redirect, 'http://localhost:5173/payment/41?vnpay=pending-confirmation');
});

test('duplicate successful VNPay IPN is idempotent', async () => {
  const context = createIpnService('SUCCESS');
  const result = await context.service.handleVnpayIpn(signedCallback());
  assert.deepEqual(result, { RspCode: '02', Message: 'Order already confirmed' });
  assert.equal(context.statements.some((sql) => sql.includes('UPDATE public.payments')), false);
  assert.equal(context.statements.some((sql) => sql.includes('UPDATE public.bookings')), false);
});

test('failed VNPay IPN marks only the pending attempt failed', async () => {
  const context = createIpnService();
  const result = await context.service.handleVnpayIpn(signedCallback({
    vnp_ResponseCode: '24',
    vnp_TransactionStatus: '02',
  }));
  assert.deepEqual(result, { RspCode: '00', Message: 'Confirm Success' });
  assert.equal(context.statements.filter((sql) => sql.includes('UPDATE public.payments')).length, 1);
  assert.equal(context.statements.some((sql) => sql.includes('UPDATE public.bookings')), false);
});

test('unresolved VNPay IPN statuses do not mark a pending payment failed', async () => {
  for (const [responseCode, transactionStatus] of [
    ['00', '01'], ['07', '07'], ['00', '04'], ['99', '02'], ['24', ''],
  ]) {
    const context = createIpnService();
    const result = await context.service.handleVnpayIpn(signedCallback({
      vnp_ResponseCode: responseCode,
      vnp_TransactionStatus: transactionStatus,
    }));
    assert.equal(result.RspCode, '99');
    assert.equal(context.statements.some((sql) => sql.includes('UPDATE public.payments')), false);
    assert.equal(context.statements.some((sql) => sql.includes('UPDATE public.bookings')), false);
  }
});

test('valid QueryDR confirms payment and booking in one transaction', async () => {
  const context = createQueryService();
  const result = await withQueryResponse(signedQueryResponse(), () =>
    context.service.reconcileVnpayPayment(7, 91, '127.0.0.1'));
  assert.equal(result.payment.status, 'SUCCESS');
  assert.equal(result.bookingStatus, 'CONFIRMED');
  assert.equal(context.statements.filter((sql) => sql.includes('UPDATE public.payments')).length, 1);
  assert.equal(context.statements.filter((sql) => sql.includes('UPDATE public.bookings')).length, 1);
});

test('new TEST merchant without a verified QueryDR endpoint rejects reconciliation without network calls', async () => {
  const reference = 'VNPT-TEST-NO-QUERY';
  const context = createQueryService({ transactionReference: reference, config: configService() });
  const originalFetch = global.fetch;
  let called = false;
  global.fetch = async () => { called = true; throw new Error('Unexpected network call'); };
  try {
    await assert.rejects(
      context.service.reconcileVnpayPayment(7, 91, '127.0.0.1'),
      /QueryDR is not configured/,
    );
  } finally {
    global.fetch = originalFetch;
  }
  assert.equal(called, false);
});

test('QueryDR rejects an invalid response signature without database updates', async () => {
  const context = createQueryService();
  const response = { ...signedQueryResponse(), vnp_SecureHash: '0'.repeat(128) };
  await assert.rejects(
    withQueryResponse(response, () => context.service.reconcileVnpayPayment(7, 91, '127.0.0.1')),
    /invalid QueryDR signature/,
  );
  assert.equal(context.statements.some((sql) => sql.includes('UPDATE public.')), false);
});

test('QueryDR rejects a signed amount mismatch without database updates', async () => {
  const context = createQueryService();
  await assert.rejects(
    withQueryResponse(signedQueryResponse({ vnp_Amount: '999' }), () =>
      context.service.reconcileVnpayPayment(7, 91, '127.0.0.1')),
    /does not match/,
  );
  assert.equal(context.statements.some((sql) => sql.includes('UPDATE public.')), false);
});

test('non-success QueryDR leaves the pending payment unchanged', async () => {
  const context = createQueryService({ bookingStatus: 'CONFIRMED' });
  const result = await withQueryResponse(
    signedQueryResponse({ vnp_TransactionStatus: '08' }),
    () => context.service.reconcileVnpayPayment(7, 91, '127.0.0.1'),
  );
  assert.equal(result.payment.status, 'PENDING');
  assert.equal(result.bookingStatus, 'CONFIRMED');
  assert.equal(context.statements.some((sql) => sql.includes('UPDATE public.')), false);
});

test('QueryDR reconciliation is idempotent for an already successful payment', async () => {
  const context = createQueryService({ paymentStatus: 'SUCCESS', bookingStatus: 'CONFIRMED' });
  const originalFetch = global.fetch;
  global.fetch = async () => { throw new Error('fetch must not run'); };
  try {
    const result = await context.service.reconcileVnpayPayment(7, 91, '127.0.0.1');
    assert.equal(result.payment.status, 'SUCCESS');
    assert.equal(result.bookingStatus, 'CONFIRMED');
  } finally { global.fetch = originalFetch; }
});

test('QueryDR reconciliation hides a payment owned by another customer', async () => {
  const context = createQueryService({ ownerId: 8 });
  await assert.rejects(
    context.service.reconcileVnpayPayment(7, 91, '127.0.0.1'),
    /Payment not found/,
  );
});

for (const scenario of ['timeout', 'network', 'http', 'json', 'missing', 'duplicate']) {
  test(`QueryDR ${scenario} preserves pending payment and booking`, async () => {
    const context = createQueryService();
    const originalFetch = global.fetch;
    const oldGet = context.service.configService.get;
    context.service.configService.get = (key) => key === 'VNPAY_QUERY_TIMEOUT_MS' ? '100' : oldGet(key);
    global.fetch = async (_url, options) => {
      if (scenario === 'timeout') return new Promise((_resolve, reject) => options.signal.addEventListener('abort', () => reject(new Error('aborted'))));
      if (scenario === 'network') throw new Error('offline');
      if (scenario === 'http') return { ok: false, status: 503 };
      if (scenario === 'json') return { ok: true, json: async () => { throw new SyntaxError('bad json'); } };
      return { ok: true, json: async () => scenario === 'missing' ? {} : signedQueryResponse({ vnp_ResponseCode: '94' }) };
    };
    try {
      await assert.rejects(context.service.reconcileVnpayPayment(7, 91, '127.0.0.1'));
      assert.equal(context.statements.some((sql) => sql.includes('UPDATE public.')), false);
    } finally { global.fetch = originalFetch; }
  });
}

test('concurrent QueryDR and cooldown allow only one gateway request', async () => {
  const context = createQueryService();
  const originalFetch = global.fetch;
  let release, entered;
  const waiting = new Promise((resolve) => { release = resolve; });
  const started = new Promise((resolve) => { entered = resolve; });
  let calls = 0;
  global.fetch = async () => { calls++; entered(); await waiting; return { ok: true, json: async () => signedQueryResponse({ vnp_TransactionStatus: '08' }) }; };
  try {
    const first = context.service.reconcileVnpayPayment(7, 91, '127.0.0.1');
    await started;
    await assert.rejects(context.service.reconcileVnpayPayment(7, 91, '127.0.0.1'), (error) => error.status === 429);
    release();
    await first;
    await assert.rejects(context.service.reconcileVnpayPayment(7, 91, '127.0.0.1'), (error) => error.status === 429);
    assert.equal(calls, 1);
  } finally { release(); global.fetch = originalFetch; }
});

test('QueryDR rejects a non-VNPay attempt', async () => {
  const context = createQueryService({ paymentMethod: 'SIMULATED' });
  await assert.rejects(context.service.reconcileVnpayPayment(7, 91, '127.0.0.1'), /Payment not found/);
  assert.equal(context.statements.some((sql) => sql.includes('UPDATE public.')), false);
});

test('QueryDR does not update when payment changes during gateway request', async () => {
  const context = createQueryService({ lockedStatus: 'CANCELLED' });
  await assert.rejects(withQueryResponse(signedQueryResponse(), () => context.service.reconcileVnpayPayment(7, 91, '127.0.0.1')), /processed while reconciliation/);
  assert.equal(context.statements.some((sql) => sql.includes('UPDATE public.')), false);
});
