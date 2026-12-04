export interface AppConfig {
  port: number;
  /** Max decimal places allowed for share quantities (internal setting). */
  quantityDecimalPlaces: number;
  /** Price used when the partner does not supply a market price. */
  defaultPrice: number;
  marketTimezone: string;
  /** "HH:mm" in market timezone. */
  marketOpen: string;
  marketClose: string;
  /** How often the scheduler looks for due orders (ms). */
  schedulerIntervalMs: number;
  /** Execution attempts before an order is marked FAILED. */
  maxExecutionAttempts: number;
  /** Base delay for exponential retry backoff (ms): delay = base * 2^(attempt-1). 0 = retry next tick. */
  retryBackoffMs: number;
  /** Exchange holidays as YYYY-MM-DD in the market timezone. */
  marketHolidays: string[];
  /** Max requests per IP per minute. 0 disables rate limiting. */
  rateLimitPerMinute: number;
}

function readInt(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`Invalid ${name}: expected integer in [${min}, ${max}], got "${raw}"`);
  }
  return value;
}

function readPositiveNumber(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`Invalid ${name}: expected positive number, got "${raw}"`);
  }
  return value;
}

function readHolidays(): string[] {
  const raw = process.env.MARKET_HOLIDAYS;
  if (!raw) return [];
  const days = raw
    .split(',')
    .map((d) => d.trim())
    .filter(Boolean);
  for (const d of days) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || Number.isNaN(Date.parse(d))) {
      throw new Error(`Invalid MARKET_HOLIDAYS entry "${d}": expected YYYY-MM-DD`);
    }
  }
  return [...new Set(days)];
}

export function loadConfig(): AppConfig {
  return {
    port: readInt('PORT', 3000, 0, 65535),
    quantityDecimalPlaces: readInt('QUANTITY_DECIMAL_PLACES', 3, 0, 10),
    defaultPrice: readPositiveNumber('DEFAULT_STOCK_PRICE', 100),
    marketTimezone: process.env.MARKET_TIMEZONE ?? 'America/New_York',
    marketOpen: process.env.MARKET_OPEN ?? '09:30',
    marketClose: process.env.MARKET_CLOSE ?? '16:00',
    schedulerIntervalMs: readInt('SCHEDULER_INTERVAL_MS', 1000, 50, 3_600_000),
    maxExecutionAttempts: readInt('MAX_EXECUTION_ATTEMPTS', 3, 1, 10),
    retryBackoffMs: readInt('RETRY_BACKOFF_MS', 1000, 0, 3_600_000),
    marketHolidays: readHolidays(),
    rateLimitPerMinute: readInt('RATE_LIMIT_PER_MINUTE', 120, 0, 1_000_000),
  };
}
