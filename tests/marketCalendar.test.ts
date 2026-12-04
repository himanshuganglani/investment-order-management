import { describe, expect, it } from "vitest";
import { getExecutionWindow } from "../src/domain/marketCalendar";

const hours = { timezone: "America/New_York", open: "09:30", close: "16:00" };
const at = (iso: string) => getExecutionWindow(new Date(iso), hours);

describe("getExecutionWindow", () => {
  it("executes immediately while the market is open (Thu 10:00 ET)", () => {
    const w = at("2026-12-03T15:00:00.000Z");
    expect(w).toMatchObject({
      marketOpenNow: true,
      executeAt: "2026-12-03T15:00:00.000Z",
    });
  });

  it("treats the opening bell as open and the closing bell as closed", () => {
    expect(at("2026-12-03T14:30:00.000Z").marketOpenNow).toBe(true);
    expect(at("2026-12-03T21:00:00.000Z").marketOpenNow).toBe(false);
  });

  it("queues for today’s open when before the bell (Thu 08:00 ET)", () => {
    const w = at("2026-12-03T13:00:00.000Z");
    expect(w).toMatchObject({
      marketOpenNow: false,
      executeAt: "2026-12-03T14:30:00.000Z",
    });
  });

  it("queues for next day’s open after close (Thu 16:30 ET → Fri)", () => {
    expect(at("2026-12-03T21:30:00.000Z").executeAt).toBe(
      "2026-12-04T14:30:00.000Z",
    );
  });

  it("rolls Friday after close to Monday", () => {
    expect(at("2026-12-04T22:00:00.000Z").executeAt).toBe(
      "2026-12-07T14:30:00.000Z",
    );
  });

  it("rolls Saturday and Sunday to Monday", () => {
    expect(at("2026-12-05T17:00:00.000Z").executeAt).toBe(
      "2026-12-07T14:30:00.000Z",
    );
    expect(at("2026-12-06T17:00:00.000Z").executeAt).toBe(
      "2026-12-07T14:30:00.000Z",
    );
  });

  it("is DST-aware (Fri before US spring-forward → Mon 09:30 EDT = 13:30Z)", () => {
    expect(at("2026-03-06T22:00:00.000Z").executeAt).toBe(
      "2026-03-09T13:30:00.000Z",
    );
  });

  it("is DST-aware across US fall-back", () => {
    expect(at("2026-11-01T02:00:00.000Z").executeAt).toBe(
      "2026-11-02T14:30:00.000Z",
    );
  });

  it("evaluates the weekday in market time, not UTC (Fri 21:00 ET is Sat in UTC)", () => {
    const w = at("2026-12-05T02:00:00.000Z"); // Fri 21:00 ET
    expect(w.executeAt).toBe("2026-12-07T14:30:00.000Z");
  });

  it("throws on invalid configuration", () => {
    expect(() =>
      getExecutionWindow(new Date(), { ...hours, open: "9:30" }),
    ).toThrow(/Invalid time/);
    expect(() =>
      getExecutionWindow(new Date(), { ...hours, timezone: "Nowhere/Land" }),
    ).toThrow(/timezone/);
    expect(() =>
      getExecutionWindow(new Date(), {
        ...hours,
        open: "16:00",
        close: "09:30",
      }),
    ).toThrow(/close/);
  });
});

describe("holidays", () => {
  const withHolidays = (iso: string, holidays: string[]) =>
    getExecutionWindow(new Date(iso), { ...hours, holidays });

  it("treats a holiday as closed even at midday", () => {
    const w = withHolidays("2026-12-03T15:00:00.000Z", ["2026-12-03"]); // Thu 10:00 ET
    expect(w).toMatchObject({
      marketOpenNow: false,
      executeAt: "2026-12-04T14:30:00.000Z",
    });
    expect(w.reason).toMatch(/holiday/);
  });

  it("skips consecutive holidays and weekends", () => {
    const w = withHolidays("2026-12-03T22:00:00.000Z", [
      "2026-12-04",
      "2026-12-07",
    ]);
    expect(w.executeAt).toBe("2026-12-08T14:30:00.000Z");
  });

  it("queues for today’s open when the holiday is tomorrow, not today", () => {
    expect(
      withHolidays("2026-12-03T13:00:00.000Z", ["2026-12-04"]).executeAt,
    ).toBe("2026-12-03T14:30:00.000Z");
  });

  it("judges the holiday date in market time, not UTC", () => {
    // Thu 2026-12-03 21:00 ET is already 02:00Z on the 4th; holiday is the 3rd (ET).
    const w = withHolidays("2026-12-04T02:00:00.000Z", ["2026-12-03"]);
    expect(w.executeAt).toBe("2026-12-04T14:30:00.000Z");
  });

  it("fails clearly if no trading day exists within a year", () => {
    const everyDay = Array.from({ length: 400 }, (_, i) =>
      new Date(Date.UTC(2026, 11, 1 + i)).toISOString().slice(0, 10),
    );
    expect(() => withHolidays("2026-12-03T15:00:00.000Z", everyDay)).toThrow(
      /No trading day/,
    );
  });
});
