import Decimal from "decimal.js";
import { ValidationError } from "../errors";
import { OrderLine, SplitRequest, SplitResult } from "../types";

const D = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_UP });

export interface SplitOptions {
  quantityDecimalPlaces: number;
  defaultPrice: number;
}

const CENT = 2;

/**
 * Splits an amount across a model portfolio.
 *
 * - All arithmetic uses decimal.js to avoid binary floating point drift.
 * - Allocated amounts are rounded to cents using the largest-remainder method so
 *   that they always sum exactly to the requested amount.
 * - Quantities are truncated (never rounded up) to the configured number of decimal
 *   places so a BUY never overspends and a SELL never exceeds the requested proceeds.
 */
export function splitOrder(
  request: SplitRequest,
  options: SplitOptions,
): SplitResult {
  const { holdings, amount, prices } = request;
  const total = new D(amount);

  const weightSum = holdings.reduce(
    (acc, h) => acc.plus(new D(h.weight)),
    new D(0),
  );
  if (!weightSum.equals(100)) {
    throw new ValidationError(
      `Holding weights must sum to 100, got ${weightSum.toString()}`,
    );
  }

  const holdingSymbols = new Set(holdings.map((holding) => holding.symbol));
  const unknownPriceSymbols = Object.keys(prices ?? {}).filter(
    (symbol) => !holdingSymbols.has(symbol),
  );
  if (unknownPriceSymbols.length > 0) {
    throw new ValidationError(
      `Prices supplied for symbols not present in holdings: ${unknownPriceSymbols.join(", ")}`,
    );
  }

  // 1. Raw allocation, floored to cents, tracking remainders.
  const raw = holdings.map((h, index) => {
    const exact = total.times(new D(h.weight)).div(100);
    const floored = exact.toDecimalPlaces(CENT, D.ROUND_DOWN);
    return { index, floored, remainder: exact.minus(floored) };
  });

  // 2. Distribute leftover cents to the largest remainders (ties: portfolio order).
  const flooredSum = raw.reduce((acc, r) => acc.plus(r.floored), new D(0));
  let leftoverCents = total
    .minus(flooredSum)
    .times(100)
    .toDecimalPlaces(0, D.ROUND_HALF_UP);
  const byRemainder = [...raw].sort(
    (a, b) => b.remainder.comparedTo(a.remainder) || a.index - b.index,
  );
  const allocated: Decimal[] = raw.map((r) => r.floored);
  for (const r of byRemainder) {
    if (leftoverCents.lte(0)) break;
    allocated[r.index] = allocated[r.index].plus("0.01");
    leftoverCents = leftoverCents.minus(1);
  }

  // 3. Quantities.
  const lines: OrderLine[] = holdings.map((h, index) => {
    const partnerPrice = prices?.[h.symbol];
    const price = new D(partnerPrice ?? options.defaultPrice);
    const allocatedAmount = allocated[index];
    const quantity = allocatedAmount
      .div(price)
      .toDecimalPlaces(options.quantityDecimalPlaces, D.ROUND_DOWN);
    const estimated = quantity.times(price).toDecimalPlaces(CENT, D.ROUND_DOWN);
    return {
      symbol: h.symbol,
      weight: new D(h.weight).toString(),
      price: price.toString(),
      priceSource: partnerPrice !== undefined ? "PARTNER" : "DEFAULT",
      allocatedAmount: allocatedAmount.toFixed(2),
      quantity: quantity.toFixed(options.quantityDecimalPlaces, D.ROUND_DOWN),
      estimatedAmount: estimated.toFixed(2),
    };
  });

  if (!lines.some((line) => new D(line.quantity).gt(0))) {
    throw new ValidationError("Order does not produce any shares");
  }

  const totalAllocated = lines.reduce(
    (acc, l) => acc.plus(l.allocatedAmount),
    new D(0),
  );
  const totalEstimated = lines.reduce(
    (acc, l) => acc.plus(l.estimatedAmount),
    new D(0),
  );

  return {
    lines,
    totalAllocated: totalAllocated.toFixed(2),
    totalEstimated: totalEstimated.toFixed(2),
    unallocated: total.minus(totalEstimated).toDecimalPlaces(CENT).toFixed(2),
  };
}
