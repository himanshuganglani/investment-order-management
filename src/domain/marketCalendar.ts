import { DateTime } from "luxon";
import { ExecutionWindow } from "../types";

export interface MarketHours {
  timezone: string;
  open: string; // HH:mm
  close: string; // HH:mm
  /** Exchange holidays, YYYY-MM-DD in the market timezone. */
  holidays?: readonly string[];
}

const MAX_LOOKAHEAD_DAYS = 366;

function parseTime(value: string): { hour: number; minute: number } {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value);
  if (!match) throw new Error(`Invalid time "${value}", expected HH:mm`);
  return { hour: Number(match[1]), minute: Number(match[2]) };
}

const isWeekday = (dt: DateTime): boolean => dt.weekday >= 1 && dt.weekday <= 5; // Mon=1..Fri=5

/**
 * Determines when an order submitted at `now` should be scheduled for eligibility.
 *  - Trading day, between open and close: schedule at the current eligible instant.
 *  - Trading day, before open: today's open.
 *  - After close, weekend or holiday: the next trading day's open.
 * A trading day is a weekday that is not in `hours.holidays`.
 */
export function getExecutionWindow(
  now: Date,
  hours: MarketHours,
): ExecutionWindow {
  const open = parseTime(hours.open);
  const close = parseTime(hours.close);
  if (
    close.hour < open.hour ||
    (close.hour === open.hour && close.minute <= open.minute)
  ) {
    throw new Error(
      `Market close "${hours.close}" must be later than market open "${hours.open}"`,
    );
  }
  const holidays = new Set(hours.holidays ?? []);
  const local = DateTime.fromJSDate(now, { zone: hours.timezone });
  if (!local.isValid) throw new Error(`Invalid timezone "${hours.timezone}"`);

  const isHoliday = (dt: DateTime): boolean =>
    holidays.has(dt.toISODate() ?? "");
  const isTradingDay = (dt: DateTime): boolean =>
    isWeekday(dt) && !isHoliday(dt);

  const openToday = local.set({ ...open, second: 0, millisecond: 0 });
  const closeToday = local.set({ ...close, second: 0, millisecond: 0 });
  const result = (
    executeAt: string,
    marketOpenNow: boolean,
    reason: string,
  ): ExecutionWindow => ({
    executeAt,
    marketOpenNow,
    timezone: hours.timezone,
    reason,
  });

  if (isTradingDay(local) && local >= openToday && local < closeToday) {
    return result(
      now.toISOString(),
      true,
      "Market is open; schedule at the current eligible instant.",
    );
  }

  if (isTradingDay(local) && local < openToday) {
    return result(
      openToday.toUTC().toISO() as string,
      false,
      "Market has not opened yet today; schedule for today's market open.",
    );
  }

  let next = openToday.plus({ days: 1 });
  for (let i = 0; i < MAX_LOOKAHEAD_DAYS && !isTradingDay(next); i++)
    next = next.plus({ days: 1 });
  if (!isTradingDay(next))
    throw new Error(
      "No trading day found within one year; check MARKET_HOLIDAYS",
    );

  let reason =
    "Market is closed for the day; schedule for the next trading day.";
  if (!isWeekday(local))
    reason = "Market is closed on weekends; schedule for the next trading day.";
  else if (isHoliday(local))
    reason =
      "Market is closed for a holiday; schedule for the next trading day.";
  return result(next.toUTC().toISO() as string, false, reason);
}
