import { createHmac, timingSafeEqual } from 'node:crypto';

export type VnpayParameters = Record<string, string>;

function encodeValue(value: string): string {
  return encodeURIComponent(value).replace(/%20/g, '+');
}

export function normalizeVnpayParameters(
  input: Record<string, unknown>,
): VnpayParameters {
  return Object.fromEntries(
    Object.entries(input)
      .filter(([key, value]) =>
        key.startsWith('vnp_') &&
        key !== 'vnp_SecureHash' &&
        key !== 'vnp_SecureHashType' &&
        value !== undefined &&
        value !== null &&
        !Array.isArray(value),
      )
      .map(([key, value]) => [key, String(value)]),
  );
}

export function createVnpayQuery(
  parameters: VnpayParameters,
): string {
  return Object.keys(parameters)
    .sort()
    .map((key) => `${encodeValue(key)}=${encodeValue(parameters[key])}`)
    .join('&');
}

export function signVnpayParameters(
  parameters: VnpayParameters,
  secret: string,
): string {
  return createHmac('sha512', secret)
    .update(createVnpayQuery(parameters), 'utf8')
    .digest('hex');
}

export function signVnpayRaw(value: string, secret: string): string {
  return createHmac('sha512', secret).update(value, 'utf8').digest('hex');
}

export function verifyVnpayRawSignature(
  value: string,
  signature: unknown,
  secret: string,
): boolean {
  const received = String(signature ?? '').toLowerCase();
  if (!/^[a-f0-9]{128}$/.test(received)) return false;
  const expected = signVnpayRaw(value, secret);
  return timingSafeEqual(Buffer.from(received, 'hex'), Buffer.from(expected, 'hex'));
}

export function verifyVnpaySignature(
  input: Record<string, unknown>,
  secret: string,
): boolean {
  const received = String(input.vnp_SecureHash ?? '').toLowerCase();

  if (!/^[a-f0-9]{128}$/.test(received)) {
    return false;
  }

  const expected = signVnpayParameters(
    normalizeVnpayParameters(input),
    secret,
  );

  return timingSafeEqual(
    Buffer.from(received, 'hex'),
    Buffer.from(expected, 'hex'),
  );
}

export function buildVnpayPaymentUrl(
  paymentUrl: string,
  parameters: VnpayParameters,
  secret: string,
): string {
  const query = createVnpayQuery(parameters);
  const signature = signVnpayParameters(parameters, secret);
  return `${paymentUrl}?${query}&vnp_SecureHash=${signature}`;
}

export function formatVnpayDate(date: Date): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Ho_Chi_Minh',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? '';

  return `${get('year')}${get('month')}${get('day')}${get('hour')}${get('minute')}${get('second')}`;
}
