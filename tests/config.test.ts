import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config';

const keys = [
  'PORT',
  'QUANTITY_DECIMAL_PLACES',
  'DEFAULT_STOCK_PRICE',
  'SCHEDULER_INTERVAL_MS',
  'MAX_EXECUTION_ATTEMPTS',
];
afterEach(() => keys.forEach((k) => delete process.env[k]));

describe('loadConfig', () => {
  it('has sensible defaults', () => {
    expect(loadConfig()).toMatchObject({ port: 3000, quantityDecimalPlaces: 3, defaultPrice: 100 });
  });

  it('reads overrides from env', () => {
    process.env.QUANTITY_DECIMAL_PLACES = '7';
    process.env.DEFAULT_STOCK_PRICE = '42.5';
    expect(loadConfig()).toMatchObject({ quantityDecimalPlaces: 7, defaultPrice: 42.5 });
  });

  it.each([
    ['QUANTITY_DECIMAL_PLACES', '-1'],
    ['QUANTITY_DECIMAL_PLACES', '1.5'],
    ['QUANTITY_DECIMAL_PLACES', '99'],
    ['DEFAULT_STOCK_PRICE', '0'],
    ['PORT', 'abc'],
    ['SCHEDULER_INTERVAL_MS', '1'],
    ['MAX_EXECUTION_ATTEMPTS', '0'],
  ])('fails fast on invalid %s=%s', (k, v) => {
    process.env[k] = v;
    expect(() => loadConfig()).toThrow(/Invalid/);
  });
});

describe('new settings', () => {
  afterEach(() =>
    ['MARKET_HOLIDAYS', 'RETRY_BACKOFF_MS', 'RATE_LIMIT_PER_MINUTE'].forEach((k) => delete process.env[k]),
  );

  it('parses and de-duplicates holidays', () => {
    process.env.MARKET_HOLIDAYS = '2026-12-25, 2027-01-01,2026-12-25';
    expect(loadConfig().marketHolidays).toEqual(['2026-12-25', '2027-01-01']);
  });

  it.each(['2026-13-01', '25/12/2026', 'tomorrow'])('rejects bad holiday %s', (v) => {
    process.env.MARKET_HOLIDAYS = v;
    expect(() => loadConfig()).toThrow(/MARKET_HOLIDAYS/);
  });

  it('has defaults for backoff and rate limit', () => {
    expect(loadConfig()).toMatchObject({ retryBackoffMs: 1000, rateLimitPerMinute: 120, marketHolidays: [] });
  });
});
