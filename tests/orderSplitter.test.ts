import Decimal from "decimal.js";
import { describe, expect, it } from "vitest";
import { splitOrder } from "../src/domain/orderSplitter";
import { ValidationError } from "../src/errors";

const opts = { quantityDecimalPlaces: 3, defaultPrice: 100 };

describe("splitOrder", () => {
  it("splits the example from the brief (60/40 of $100 at $100)", () => {
    const r = splitOrder(
      {
        orderType: "BUY",
        amount: 100,
        holdings: [
          { symbol: "AAPL", weight: 60 },
          { symbol: "TSLA", weight: 40 },
        ],
      },
      opts,
    );
    expect(
      r.lines.map((l) => [
        l.symbol,
        l.allocatedAmount,
        l.quantity,
        l.priceSource,
      ]),
    ).toEqual([
      ["AAPL", "60.00", "0.600", "DEFAULT"],
      ["TSLA", "40.00", "0.400", "DEFAULT"],
    ]);
    expect(r.totalAllocated).toBe("100.00");
    expect(r.totalEstimated).toBe("100.00");
    expect(r.unallocated).toBe("0.00");
  });

  it("prefers partner-supplied prices over the default, per symbol", () => {
    const r = splitOrder(
      {
        orderType: "BUY",
        amount: 100,
        holdings: [
          { symbol: "AAPL", weight: 50 },
          { symbol: "TSLA", weight: 50 },
        ],
        prices: { AAPL: 200 },
      },
      opts,
    );
    expect(r.lines[0]).toMatchObject({
      price: "200",
      priceSource: "PARTNER",
      quantity: "0.250",
    });
    expect(r.lines[1]).toMatchObject({
      price: "100",
      priceSource: "DEFAULT",
      quantity: "0.500",
    });
  });

  it("truncates quantity to the configured decimal places (never rounds up)", () => {
    const r = splitOrder(
      {
        orderType: "BUY",
        amount: 100,
        holdings: [{ symbol: "AAPL", weight: 100 }],
        prices: { AAPL: 30 },
      },
      opts,
    );
    expect(r.lines[0].quantity).toBe("3.333");
    expect(r.lines[0].estimatedAmount).toBe("99.99");
    expect(r.unallocated).toBe("0.01");
  });

  it("honours a larger configured precision", () => {
    const r = splitOrder(
      {
        orderType: "BUY",
        amount: 100,
        holdings: [{ symbol: "AAPL", weight: 100 }],
        prices: { AAPL: 30 },
      },
      { ...opts, quantityDecimalPlaces: 7 },
    );
    expect(r.lines[0].quantity).toBe("3.3333333");
  });

  it("supports zero decimal places (whole shares only)", () => {
    const r = splitOrder(
      {
        orderType: "SELL",
        amount: 250,
        holdings: [{ symbol: "AAPL", weight: 100 }],
      },
      { ...opts, quantityDecimalPlaces: 0 },
    );
    expect(r.lines[0].quantity).toBe("2");
    expect(r.unallocated).toBe("50.00");
  });

  it("never rounds estimated proceeds above the allocated amount", () => {
    const r = splitOrder(
      {
        orderType: "BUY",
        amount: 0.01,
        holdings: [{ symbol: "MICRO", weight: 100 }],
        prices: { MICRO: 0.006 },
      },
      { quantityDecimalPlaces: 3, defaultPrice: 100 },
    );
    expect(r.lines[0].estimatedAmount).toBe("0.00");
    expect(r.unallocated).toBe("0.01");
  });

  it("allocates cents with largest-remainder so the parts sum exactly to the total", () => {
    const r = splitOrder(
      {
        orderType: "BUY",
        amount: 100,
        holdings: [
          { symbol: "A", weight: 33.33 },
          { symbol: "B", weight: 33.33 },
          { symbol: "C", weight: 33.34 },
        ],
      },
      opts,
    );
    const sum = r.lines.reduce(
      (acc, l) => acc.plus(l.allocatedAmount),
      new Decimal(0),
    );
    expect(sum.toFixed(2)).toBe("100.00");
    expect(r.totalAllocated).toBe("100.00");
  });

  it("handles thirds without losing or inventing a cent", () => {
    const r = splitOrder(
      {
        orderType: "BUY",
        amount: 100,
        holdings: [
          { symbol: "A", weight: 33.3333 },
          { symbol: "B", weight: 33.3333 },
          { symbol: "C", weight: 33.3334 },
        ],
      },
      opts,
    );
    expect(r.totalAllocated).toBe("100.00");
  });

  it("does not suffer floating point drift (0.1 + 0.2 style)", () => {
    const r = splitOrder(
      {
        orderType: "BUY",
        amount: 0.3,
        holdings: [
          { symbol: "A", weight: 10 },
          { symbol: "B", weight: 90 },
        ],
      },
      opts,
    );
    expect(r.lines.map((l) => l.allocatedAmount)).toEqual(["0.03", "0.27"]);
  });

  it("rejects orders that produce zero shares across all holdings", () => {
    expect(() =>
      splitOrder(
        {
          orderType: "BUY",
          amount: 0.05,
          holdings: [{ symbol: "A", weight: 100 }],
        },
        opts,
      ),
    ).toThrow("Order does not produce any shares");
  });

  it("handles a single-stock portfolio", () => {
    const r = splitOrder(
      {
        orderType: "BUY",
        amount: 1234.56,
        holdings: [{ symbol: "A", weight: 100 }],
      },
      opts,
    );
    expect(r.lines[0]).toMatchObject({
      allocatedAmount: "1234.56",
      quantity: "12.345",
    });
  });

  it("preserves large quantities at precision 3 with a micro price", () => {
    const r = splitOrder(
      {
        orderType: "BUY",
        amount: 1_000_000_000,
        holdings: [{ symbol: "MICRO", weight: 100 }],
        prices: { MICRO: 0.000001 },
      },
      { quantityDecimalPlaces: 3, defaultPrice: 100 },
    );
    expect(r.lines[0].quantity).toBe("1000000000000000.000");
  });

  it("preserves large quantities at precision 7 with a micro price", () => {
    const r = splitOrder(
      {
        orderType: "BUY",
        amount: 999_999_999.99,
        holdings: [{ symbol: "MICRO", weight: 100 }],
        prices: { MICRO: 0.000001 },
      },
      { quantityDecimalPlaces: 7, defaultPrice: 100 },
    );
    expect(r.lines[0].quantity).toBe("999999999990000.0000000");
  });

  it("treats BUY and SELL identically for sizing", () => {
    const base = {
      amount: 500,
      holdings: [
        { symbol: "A", weight: 70 },
        { symbol: "B", weight: 30 },
      ],
    };
    expect(splitOrder({ ...base, orderType: "BUY" }, opts)).toEqual(
      splitOrder({ ...base, orderType: "SELL" }, opts),
    );
  });

  it("rejects weights that do not sum to 100", () => {
    expect(() =>
      splitOrder(
        {
          orderType: "BUY",
          amount: 100,
          holdings: [
            { symbol: "A", weight: 60 },
            { symbol: "B", weight: 30 },
          ],
        },
        opts,
      ),
    ).toThrow(ValidationError);
  });
});
