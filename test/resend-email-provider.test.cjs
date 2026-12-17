'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { ResendEmailProvider, ResendEmailError } = require('../dist/email-notifications/resend-email.provider.js');

const apiKey = 'resend-test-secret-do-not-log';
const message = {
  kind: 'booking-confirmation',
  idempotencyKey: 'booking-confirmation:456',
  to: 'qa@example.invalid',
  fromName: 'Smart Travel System',
  fromAddress: 'notification@sts.example.invalid',
  subject: '[TEST] Booking confirmed',
  html: '<p>Safe test content</p>',
  text: 'Safe test content',
};

function createProvider(config = {}) {
  return new ResendEmailProvider({ get: (key) => config[key] });
}

test('posts the expected request to fixed HTTPS endpoint and returns provider id', async (t) => {
  const originalFetch = global.fetch;
  t.after(() => { global.fetch = originalFetch; });
  let request;
  global.fetch = async (url, options) => {
    request = { url, options };
    return new Response(JSON.stringify({ id: 're_test_message_123' }), { status: 200 });
  };

  const result = await createProvider({ EMAIL_API_KEY: apiKey }).send(message);
  assert.equal(request.url, 'https://api.resend.com/emails');
  assert.equal(request.options.method, 'POST');
  assert.equal(request.options.redirect, 'error');
  assert.equal(request.options.headers.Authorization, `Bearer ${apiKey}`);
  assert.equal(request.options.headers['Idempotency-Key'], message.idempotencyKey);
  assert.deepEqual(JSON.parse(request.options.body), {
    from: 'Smart Travel System <notification@sts.example.invalid>',
    to: ['qa@example.invalid'],
    subject: message.subject,
    html: message.html,
    text: message.text,
  });
  assert.deepEqual(result, { messageId: 're_test_message_123' });
});

test('rejects missing configuration and unsafe addresses before network access', async (t) => {
  const originalFetch = global.fetch;
  t.after(() => { global.fetch = originalFetch; });
  let calls = 0;
  global.fetch = async () => { calls += 1; throw new Error('unexpected'); };
  await assert.rejects(createProvider().send(message), (error) => error.category === 'configuration');
  await assert.rejects(
    createProvider({ EMAIL_API_KEY: apiKey }).send({ ...message, to: 'victim@example.invalid\r\nBcc:x@y.invalid' }),
    (error) => error.category === 'invalid_request',
  );
  assert.equal(calls, 0);
});

test('classifies authentication, validation, throttling and provider errors without response body leakage', async (t) => {
  const originalFetch = global.fetch;
  t.after(() => { global.fetch = originalFetch; });
  for (const [status, category] of [[401, 'authentication'], [422, 'invalid_request'], [429, 'rate_limit'], [503, 'provider']]) {
    global.fetch = async () => new Response(JSON.stringify({ message: 'private recipient echoed here' }), {
      status,
      headers: status === 429 ? { 'Retry-After': '30' } : {},
    });
    await assert.rejects(createProvider({ EMAIL_API_KEY: apiKey }).send(message), (error) => {
      assert.ok(error instanceof ResendEmailError);
      assert.equal(error.category, category);
      assert.ok(!error.message.includes('private recipient'));
      if (status === 429) assert.equal(error.retryAfter, '30');
      return true;
    });
  }
});

test('rejects malformed success response and converts network failures to sanitized errors', async (t) => {
  const originalFetch = global.fetch;
  t.after(() => { global.fetch = originalFetch; });
  global.fetch = async () => new Response('{invalid', { status: 200 });
  await assert.rejects(createProvider({ EMAIL_API_KEY: apiKey }).send(message), (error) => error.category === 'provider');
  global.fetch = async () => { throw new Error(`${apiKey} private network details`); };
  await assert.rejects(createProvider({ EMAIL_API_KEY: apiKey }).send(message), (error) => {
    assert.equal(error.category, 'network');
    assert.ok(!error.message.includes(apiKey));
    return true;
  });
});
