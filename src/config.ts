import { DateTime } from "luxon";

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
  /** Exchange holidays as YYYY-MM-DD in the market timezone. */
  marketHolidays: string[];
  /** Max requests per IP per minute. 0 disables rate limiting. */
  rateLimitPerMinute: number;
}

function readInt(
  name: string,
  fallback: number,
  min: number,
  max: number,
): number {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(
      `Invalid ${name}: expected integer in [${min}, ${max}], got "${raw}"`,
    );
  }
  return value;
}

function readPositiveNumber(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`Invalid ${name}: expected positive number, got "${raw}"`);
  }
  return value;
}

function readTime(name: string, fallback: string): string {
  const raw = process.env[name] ?? fallback;
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(raw)) {
    throw new Error(`Invalid ${name}: expected HH:mm, got "${raw}"`);
  }
  return raw;
}

function readHolidays(): string[] {
  const raw = process.env.MARKET_HOLIDAYS;
  if (!raw) return [];
  const days = raw
    .split(",")
    .map((d) => d.trim())
    .filter(Boolean);
  for (const d of days) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) {
      throw new Error(
        `Invalid MARKET_HOLIDAYS entry "${d}": expected YYYY-MM-DD`,
      );
    }
    const parsed = DateTime.fromISO(d, { zone: "utc" });
    if (!parsed.isValid || parsed.toISODate() !== d) {
      throw new Error(
        `Invalid MARKET_HOLIDAYS entry "${d}": expected a valid YYYY-MM-DD date`,
      );
    }
  }
  return [...new Set(days)];
}

export function loadConfig(): AppConfig {
  const marketTimezone = process.env.MARKET_TIMEZONE ?? "America/New_York";
  if (!DateTime.now().setZone(marketTimezone).isValid) {
    throw new Error(`Invalid MARKET_TIMEZONE: "${marketTimezone}"`);
  }
  const marketOpen = readTime("MARKET_OPEN", "09:30");
  const marketClose = readTime("MARKET_CLOSE", "16:00");
  if (marketClose <= marketOpen) {
    throw new Error(
      "Invalid market hours: MARKET_CLOSE must be later than MARKET_OPEN",
    );
  }

  return {
    port: readInt("PORT", 3000, 0, 65535),
    quantityDecimalPlaces: readInt("QUANTITY_DECIMAL_PLACES", 3, 0, 10),
    defaultPrice: readPositiveNumber("DEFAULT_STOCK_PRICE", 100),
    marketTimezone,
    marketOpen,
    marketClose,
    marketHolidays: readHolidays(),
    rateLimitPerMinute: readInt("RATE_LIMIT_PER_MINUTE", 120, 0, 1_000_000),
  };
}
