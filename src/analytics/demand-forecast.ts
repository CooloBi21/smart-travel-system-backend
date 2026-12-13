// DATA-04 prototype. Dates are fixed by DATA05_READINESS, not wall-clock time.
const START = '2026-07-01';
const END = '2026-12-06';
const DAYS = 159;
const HORIZON = 7;
const MS_DAY = 86_400_000;
const round = (value: number) => Number(value.toFixed(6));
const dateAt = (index: number) => new Date(Date.parse(START + 'T00:00:00Z') + index * MS_DAY)
  .toISOString().slice(0, 10);

type DemandRow = { day: string | null; n: number | null };

export function buildDemandForecast(rows: DemandRow[], companyId: number | null) {
  const scope = companyId === null ? 'PLATFORM' : 'COMPANY';
  const meta = {
    source: 'DATA04_SYNTHETIC_ONLY', scope, companyId,
    timezone: 'Asia/Ho_Chi_Minh',
    demandDefinition: 'BOOKINGS_CREATED_ALL_STATUSES',
    coverage: { start: START, end: END, days: DAYS },
    asOf: END, horizonDays: HORIZON,
    model: 'HISTORICAL_MEAN', modelVersion: 'sts-forecast-v1',
    quality: 'EXPERIMENTAL_LOW_RELIABILITY',
  };
  const dates = Array.from({ length: DAYS }, (_, i) => dateAt(i));
  const index = new Map(dates.map((date, i) => [date, i]));
  const counts = dates.map(() => 0);
  const seen = new Set<string>();
  for (const row of rows) {
    if (row.day === null && row.n === null && rows.length === 1) continue;
    if (row.day === null || row.n === null || !index.has(row.day) || seen.has(row.day)
      || !Number.isSafeInteger(row.n) || row.n <= 0) {
      throw new Error('Invalid synthetic demand row');
    }
    seen.add(row.day);
    counts[index.get(row.day)!] = row.n;
  }
  const bookings = counts.reduce((a, b) => a + b, 0);
  // No evidence of a populated fixture for this scope is not zero future demand.
  if (bookings === 0) {
    return { ...meta, status: 'INSUFFICIENT_DATA', reason: 'NO_SYNTHETIC_BOOKINGS', forecast: null };
  }
  const expected = companyId === null ? 150 : ({ 1: 18, 3: 44, 4: 44, 5: 44 } as Record<number, number>)[companyId];
  if (bookings !== expected) throw new Error('Synthetic fixture count changed');
  const mean = bookings / DAYS;
  return {
    ...meta, status: 'READY',
    history: { bookings, zeroDays: counts.filter(n => n === 0).length,
      daily: dates.map((date, i) => ({ date, bookings: counts[i] })) },
    forecast: {
      start: dateAt(DAYS), end: dateAt(DAYS + HORIZON - 1),
      expectedBookings: round(mean * HORIZON),
      daily: Array.from({ length: HORIZON }, (_, i) => ({ date: dateAt(DAYS + i), expectedBookings: round(mean) })),
    },
    // The forecast is an expectation, not a guaranteed integer booking count.
    note: 'Synthetic historical replay only. Not a live forecast; no calibrated prediction interval.',
  };
}
