import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app";
import { AppConfig } from "../src/config";
import { InMemoryOrderRepository } from "../src/repository/orderRepository";
import { OrderService } from "../src/services/orderService";
import { CreateOrderInput } from "../src/schemas";

const config: AppConfig = {
  port: 0,
  quantityDecimalPlaces: 3,
  defaultPrice: 100,
  marketTimezone: "America/New_York",
  marketOpen: "09:30",
  marketClose: "16:00",
  marketHolidays: [],
  rateLimitPerMinute: 0,
};
const SAT = "2026-12-05T17:00:00.000Z";
const body = {
  orderType: "BUY",
  amount: 100,
  holdings: [
    { symbol: "AAPL", weight: 60 },
    { symbol: "TSLA", weight: 40 },
  ],
};
const quiet = { log: vi.fn(), error: vi.fn() };

describe("Idempotency-Key", () => {
  it("returns the original order for a duplicate key and body", async () => {
    const app = createApp({
      config,
      clock: () => new Date(SAT),
      logger: quiet,
    });
    const first = await request(app)
      .post("/api/v1/orders")
      .set("Idempotency-Key", "abc-123")
      .send(body);
    const second = await request(app)
      .post("/api/v1/orders")
      .set("Idempotency-Key", "abc-123")
      .send(body);
    expect(first.status).toBe(201);
    expect(second.status).toBe(200);
    expect(second.headers["idempotent-replayed"]).toBe("true");
    expect(second.body).toEqual(first.body);
    expect(
      (await request(app).get("/api/v1/orders")).body.pagination.total,
    ).toBe(1);
  });

  it("treats equal bodies with different key order as the same request", async () => {
    const app = createApp({
      config,
      clock: () => new Date(SAT),
      logger: quiet,
    });
    await request(app)
      .post("/api/v1/orders")
      .set("Idempotency-Key", "k")
      .send({ ...body, prices: { AAPL: 1, TSLA: 2 } });
    const again = await request(app)
      .post("/api/v1/orders")
      .set("Idempotency-Key", "k")
      .send({
        prices: { TSLA: 2, AAPL: 1 },
        holdings: body.holdings,
        amount: 100,
        orderType: "BUY",
      });
    expect(again.status).toBe(200);
  });

  it("rejects the same key with a different body (422)", async () => {
    const app = createApp({
      config,
      clock: () => new Date(SAT),
      logger: quiet,
    });
    await request(app)
      .post("/api/v1/orders")
      .set("Idempotency-Key", "k")
      .send(body);
    const res = await request(app)
      .post("/api/v1/orders")
      .set("Idempotency-Key", "k")
      .send({ ...body, amount: 200 });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe("IDEMPOTENCY_KEY_REUSED");
  });

  it("creates separate orders for different keys and for requests without a key", async () => {
    const app = createApp({
      config,
      clock: () => new Date(SAT),
      logger: quiet,
    });
    await request(app)
      .post("/api/v1/orders")
      .set("Idempotency-Key", "a")
      .send(body);
    await request(app)
      .post("/api/v1/orders")
      .set("Idempotency-Key", "b")
      .send(body);
    await request(app).post("/api/v1/orders").send(body);
    await request(app).post("/api/v1/orders").send(body);
    expect(
      (await request(app).get("/api/v1/orders")).body.pagination.total,
    ).toBe(4);
  });

  it("validates the key format", async () => {
    const app = createApp({ config, logger: quiet });
    const res = await request(app)
      .post("/api/v1/orders")
      .set("Idempotency-Key", "has space")
      .send(body);
    expect(res.status).toBe(400);
  });

  it("collapses concurrent requests with the same key into one stored order", async () => {
    const app = createApp({
      config,
      clock: () => new Date("2026-12-03T15:00:00.000Z"),
      logger: quiet,
    });
    const [a, b] = await Promise.all([
      request(app)
        .post("/api/v1/orders")
        .set("Idempotency-Key", "race")
        .send(body),
      request(app)
        .post("/api/v1/orders")
        .set("Idempotency-Key", "race")
        .send(body),
    ]);
    expect(a.body.id).toBe(b.body.id);
    expect([a.status, b.status].sort()).toEqual([200, 201]);
  });

  it("does not cache a failed validation: a valid retry can succeed", async () => {
    const invalid = { ...body, amount: -1 };
    const app = createApp({
      config,
      clock: () => new Date(SAT),
      logger: quiet,
    });
    expect(
      (
        await request(app)
          .post("/api/v1/orders")
          .set("Idempotency-Key", "z")
          .send(invalid)
      ).status,
    ).toBe(400);
    expect(
      (
        await request(app)
          .post("/api/v1/orders")
          .set("Idempotency-Key", "z")
          .send(body)
      ).status,
    ).toBe(201);
  });

  it("never silently evicts an unexpired key and reports store capacity", async () => {
    let now = new Date(SAT);
    const repository = new InMemoryOrderRepository();
    const service = new OrderService(repository, config, () => now);
    const input = body as CreateOrderInput;

    for (let i = 0; i < 10_000; i++) {
      await service.createOrderIdempotent(input, `capacity-${i}`);
    }

    await expect(
      service.createOrderIdempotent(input, "capacity-0"),
    ).resolves.toMatchObject({ replayed: true });
    await expect(
      service.createOrderIdempotent(input, "capacity-new"),
    ).rejects.toMatchObject({
      statusCode: 503,
      code: "IDEMPOTENCY_STORE_FULL",
    });

    now = new Date(now.getTime() + 25 * 3600 * 1000);
    await expect(
      service.createOrderIdempotent(input, "after-expiry"),
    ).resolves.toMatchObject({ replayed: false });
  });

  it("expires keys after 24 hours", async () => {
    let now = new Date(SAT);
    const app = createApp({ config, clock: () => now, logger: quiet });
    await request(app)
      .post("/api/v1/orders")
      .set("Idempotency-Key", "old")
      .send(body);
    now = new Date(now.getTime() + 25 * 3600 * 1000);
    expect(
      (
        await request(app)
          .post("/api/v1/orders")
          .set("Idempotency-Key", "old")
          .send(body)
      ).status,
    ).toBe(201);
  });
});

describe("platform hardening", () => {
  it("rate limits with the standard error shape", async () => {
    const app = createApp({
      config: { ...config, rateLimitPerMinute: 2 },
      logger: quiet,
    });
    await request(app).get("/health");
    await request(app).get("/health");
    const res = await request(app).get("/health");
    expect(res.status).toBe(429);
    expect(res.body.error.code).toBe("RATE_LIMITED");
  });

  it("sets security headers and hides the framework", async () => {
    const app = createApp({ config, logger: quiet });
    const res = await request(app).get("/health");
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["x-powered-by"]).toBeUndefined();
  });
});
