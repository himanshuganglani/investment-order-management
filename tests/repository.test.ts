import { describe, expect, it } from "vitest";
import { InMemoryOrderRepository } from "../src/repository/orderRepository";
import type { OrderRecord } from "../src/types";

function order(id: string, amount: number, symbol = "AAPL"): OrderRecord {
  return {
    id,
    createdAt: `${amount === 100 ? "2026-12-03" : "2026-12-04"}T15:00:00.000Z`,
    status: "SCHEDULED",
    orderType: "BUY",
    currency: "USD",
    requestedAmount: amount,
    quantityDecimalPlaces: 3,
    execution: {
      executeAt: "2026-12-03T15:00:00.000Z",
      marketOpenNow: true,
      timezone: "America/New_York",
      reason: "Market is open.",
    },
    orders: [
      {
        symbol,
        weight: 100,
        price: 100,
        priceSource: "DEFAULT",
        allocatedAmount: amount,
        quantity: amount / 100,
        estimatedAmount: amount,
      },
    ],
    summary: { totalAllocated: amount, totalEstimated: amount, unallocated: 0 },
  };
}

describe("InMemoryOrderRepository", () => {
  it("saves, retrieves and returns defensive copies", async () => {
    const repository = new InMemoryOrderRepository();
    const saved = order("one", 100);
    await repository.save(saved);

    saved.requestedAmount = 999;
    if (saved.orders[0]) saved.orders[0].quantity = 999;

    const retrieved = await repository.findById("one");
    expect(retrieved?.requestedAmount).toBe(100);
    expect(retrieved?.orders[0]?.quantity).toBe(1);
    if (retrieved) retrieved.summary.totalAllocated = 999;
    expect((await repository.findById("one"))?.summary.totalAllocated).toBe(
      100,
    );
  });

  it("lists newest first and supports pagination and filters", async () => {
    const repository = new InMemoryOrderRepository();
    await repository.save(order("old", 100, "AAPL"));
    await repository.save(order("new", 200, "MSFT"));

    const all = await repository.list({ limit: 10, offset: 0 });
    expect(all.items.map((item) => item.id)).toEqual(["new", "old"]);

    const msft = await repository.list({
      limit: 10,
      offset: 0,
      symbol: "MSFT",
    });
    expect(msft.items.map((item) => item.id)).toEqual(["new"]);

    const page = await repository.list({ limit: 1, offset: 1 });
    expect(page.items.map((item) => item.id)).toEqual(["old"]);
    expect(page.total).toBe(2);
  });

  it("loses no other required behavior in a fresh repository instance", async () => {
    const repository = new InMemoryOrderRepository();
    expect(await repository.findById("missing")).toBeUndefined();
    expect((await repository.list({ limit: 20, offset: 0 })).total).toBe(0);
  });
});
