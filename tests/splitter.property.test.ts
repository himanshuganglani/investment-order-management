import Decimal from "decimal.js";
import fc from "fast-check";
import { describe, it } from "vitest";
import { splitOrder } from "../src/domain/orderSplitter";
import { ValidationError } from "../src/errors";

/** Random portfolio: 1-8 holdings, weights with up to 4 decimals that sum to exactly 100. */
const weightsArb = fc
  .array(fc.integer({ min: 1, max: 1000 }), { minLength: 1, maxLength: 8 })
  .map((raw) => {
    const total = raw.reduce((a, b) => a + b, 0);
    const scaled = raw.map((w) => Math.floor((w * 1_000_000) / total)); // units of 0.0001%
    scaled[scaled.length - 1] += 1_000_000 - scaled.reduce((a, b) => a + b, 0);
    return scaled.map((w) => w / 10_000);
  });

const scenarioArb = fc.record({
  weights: weightsArb,
  cents: fc.integer({ min: 1, max: 1_000_000_000 }),
  priceCents: fc.option(fc.integer({ min: 1, max: 10_000_000 }), {
    nil: undefined,
  }),
  decimals: fc.integer({ min: 0, max: 7 }),
});

describe("splitOrder properties", () => {
  it("always allocates exactly the requested amount, never overspends, honours precision", () => {
    fc.assert(
      fc.property(scenarioArb, ({ weights, cents, priceCents, decimals }) => {
        const amount = (cents / 100).toFixed(2);
        const holdings = weights.map((weight, i) => ({
          symbol: `S${i}`,
          weight,
        }));
        const prices = priceCents
          ? Object.fromEntries(
              holdings.map((h) => [h.symbol, priceCents / 100]),
            )
          : undefined;
        let result: ReturnType<typeof splitOrder>;
        try {
          result = splitOrder(
            { orderType: "BUY", amount, holdings, prices },
            { quantityDecimalPlaces: decimals, defaultPrice: 100 },
          );
        } catch (error) {
          if (
            error instanceof ValidationError &&
            error.message === "Order does not produce any shares"
          ) {
            return true;
          }
          throw error;
        }

        const allocated = result.lines.reduce(
          (acc, l) => acc.plus(l.allocatedAmount),
          new Decimal(0),
        );
        if (!allocated.equals(new Decimal(amount))) return false; // parts sum exactly to the total

        for (const line of result.lines) {
          const qty = new Decimal(line.quantity);
          if (qty.lt(0)) return false;
          if (qty.decimalPlaces() > decimals) return false; // precision respected
          if (qty.times(line.price).gt(line.allocatedAmount)) return false; // never overspend
        }
        return (
          new Decimal(result.unallocated).gte(0) &&
          new Decimal(result.totalEstimated).lte(amount)
        );
      }),
      { numRuns: 500 },
    );
  });
});
