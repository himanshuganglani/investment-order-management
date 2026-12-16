import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app";
import { AppConfig } from "../src/config";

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

const makeApp = (
  overrides: Partial<AppConfig> = {},
  now = "2026-12-03T15:00:00.000Z",
) => {
  const logger = { log: vi.fn(), error: vi.fn() };
  const app = createApp({
    config: { ...config, ...overrides },
    clock: () => new Date(now),
    logger,
  });
  return { app, logger };
};

const body = {
  orderType: "BUY",
  amount: 100,
  holdings: [
    { symbol: "AAPL", weight: 60 },
    { symbol: "TSLA", weight: 40 },
  ],
};

describe("POST /api/v1/orders", () => {
  it("returns the split, execution window and a Location header", async () => {
    const { app } = makeApp();
    const res = await request(app).post("/api/v1/orders").send(body);
    expect(res.status).toBe(201);
    expect(res.headers.location).toBe(`/api/v1/orders/${res.body.id}`);
    expect(res.body.orders).toMatchObject([
      {
        symbol: "AAPL",
        allocatedAmount: "60.00",
        quantity: "0.600",
        price: "100",
      },
      {
        symbol: "TSLA",
        allocatedAmount: "40.00",
        quantity: "0.400",
        price: "100",
      },
    ]);
    expect(res.body.status).toBe("SCHEDULED");
    expect(res.body.execution).toMatchObject({ marketOpenNow: true });
    expect(res.body).not.toHaveProperty("fills");
    expect(res.body).not.toHaveProperty("attempts");
    expect(res.body.summary).toEqual({
      totalAllocated: "100.00",
      totalEstimated: "100.00",
      unallocated: "0.00",
    });
  });

  it("uses partner prices, normalises symbols and accepts numeric strings", async () => {
    const { app } = makeApp();
    const res = await request(app)
      .post("/api/v1/orders")
      .send({
        orderType: "SELL",
        amount: "100.00",
        holdings: [{ symbol: " aapl ", weight: "100" }],
        prices: { aapl: 250 },
      });
    expect(res.status).toBe(201);
    expect(res.body.orders[0]).toMatchObject({
      symbol: "AAPL",
      price: "250",
      priceSource: "PARTNER",
      quantity: "0.400",
    });
  });

  it("applies the configured quantity precision", async () => {
    const { app } = makeApp({ quantityDecimalPlaces: 7 });
    const res = await request(app)
      .post("/api/v1/orders")
      .send({
        ...body,
        holdings: [{ symbol: "AAPL", weight: 100 }],
        prices: { AAPL: 30 },
      });
    expect(res.body.orders[0].quantity).toBe("3.3333333");
  });

  it("rejects numeric strings with excess trailing decimal places", async () => {
    const { app } = makeApp();
    const amount = await request(app)
      .post("/api/v1/orders")
      .send({
        ...body,
        amount: "100.000",
      });
    expect(amount.status).toBe(400);

    const weight = await request(app)
      .post("/api/v1/orders")
      .send({
        ...body,
        holdings: [{ symbol: "AAPL", weight: "100.00000" }],
      });
    expect(weight.status).toBe(400);
  });

  it("rejects prices for symbols outside the portfolio", async () => {
    const { app } = makeApp();
    const res = await request(app)
      .post("/api/v1/orders")
      .send({ ...body, prices: { APPL: 200 } });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatchObject({
      code: "VALIDATION_ERROR",
      message: "Prices supplied for symbols not present in holdings: APPL",
    });
  });

  it("rejects orders when all holdings receive zero shares", async () => {
    const { app } = makeApp();
    const res = await request(app)
      .post("/api/v1/orders")
      .send({
        ...body,
        amount: 0.05,
        holdings: [{ symbol: "AAPL", weight: 100 }],
      });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatchObject({
      code: "VALIDATION_ERROR",
      message: "Order does not produce any shares",
    });
    expect(
      (await request(app).get("/api/v1/orders")).body.pagination.total,
    ).toBe(0);
  });

  it("schedules for the next trading day when the market is closed", async () => {
    const { app } = makeApp({}, "2026-12-05T17:00:00.000Z"); // Saturday
    const res = await request(app).post("/api/v1/orders").send(body);
    expect(res.body.status).toBe("SCHEDULED");
    expect(res.body.execution).toMatchObject({
      marketOpenNow: false,
      executeAt: "2026-12-07T14:30:00.000Z",
    });
    expect(res.body).not.toHaveProperty("fills");
  });

  it.each([
    ["unknown order type", { ...body, orderType: "HOLD" }],
    ["missing amount", { ...body, amount: undefined }],
    ["zero amount", { ...body, amount: 0 }],
    ["negative amount", { ...body, amount: -5 }],
    ["sub-cent amount", { ...body, amount: 10.001 }],
    ["non-numeric amount", { ...body, amount: "abc" }],
    ["empty holdings", { ...body, holdings: [] }],
    [
      "weights not summing to 100",
      {
        ...body,
        holdings: [
          { symbol: "A", weight: 50 },
          { symbol: "B", weight: 40 },
        ],
      },
    ],
    [
      "duplicate symbols",
      {
        ...body,
        holdings: [
          { symbol: "A", weight: 50 },
          { symbol: "a", weight: 50 },
        ],
      },
    ],
    ["invalid symbol", { ...body, holdings: [{ symbol: "$$", weight: 100 }] }],
    [
      "zero weight",
      {
        ...body,
        holdings: [
          { symbol: "A", weight: 0 },
          { symbol: "B", weight: 100 },
        ],
      },
    ],
    ["negative price", { ...body, prices: { AAPL: -1 } }],
    ["unknown field", { ...body, extra: true }],
  ])("rejects %s with 400", async (_name, payload) => {
    const { app } = makeApp();
    const res = await request(app).post("/api/v1/orders").send(payload);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("VALIDATION_ERROR");
  });

  it("rejects malformed JSON with 400", async () => {
    const { app } = makeApp();
    const res = await request(app)
      .post("/api/v1/orders")
      .set("Content-Type", "application/json")
      .send("{oops");
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("INVALID_JSON");
  });

  it("rejects oversized payloads with 413", async () => {
    const { app } = makeApp();
    const res = await request(app)
      .post("/api/v1/orders")
      .send({ ...body, pad: "x".repeat(200_000) });
    expect(res.status).toBe(413);
  });
});

describe("GET /api/v1/orders", () => {
  it("returns history newest first with pagination and filters", async () => {
    const { app } = makeApp();
    await request(app).post("/api/v1/orders").send(body);
    await request(app)
      .post("/api/v1/orders")
      .send({
        ...body,
        orderType: "SELL",
        holdings: [{ symbol: "MSFT", weight: 100 }],
      });
    await request(app)
      .post("/api/v1/orders")
      .send({ ...body, amount: 200 });

    const all = await request(app).get("/api/v1/orders");
    expect(all.body.pagination).toEqual({ total: 3, limit: 20, offset: 0 });
    expect(
      all.body.data.map((o: { requestedAmount: string }) => o.requestedAmount),
    ).toEqual(["200.00", "100.00", "100.00"]);

    const sells = await request(app).get("/api/v1/orders?orderType=SELL");
    expect(sells.body.pagination.total).toBe(1);

    const msft = await request(app).get("/api/v1/orders?symbol=msft");
    expect(msft.body.data).toHaveLength(1);

    const page = await request(app).get("/api/v1/orders?limit=1&offset=1");
    expect(page.body.data).toHaveLength(1);
    expect(page.body.pagination).toEqual({ total: 3, limit: 1, offset: 1 });
  });

  it("returns an empty list initially", async () => {
    const { app } = makeApp();
    const res = await request(app).get("/api/v1/orders");
    expect(res.body).toEqual({
      data: [],
      pagination: { total: 0, limit: 20, offset: 0 },
    });
  });

  it.each(["limit=0", "limit=1000", "offset=-1", "orderType=FOO", "limit=abc"])(
    "rejects bad query %s",
    async (q) => {
      const { app } = makeApp();
      expect((await request(app).get(`/api/v1/orders?${q}`)).status).toBe(400);
    },
  );
});

describe("GET /api/v1/orders/:id", () => {
  it("returns a stored order", async () => {
    const { app } = makeApp();
    const created = await request(app).post("/api/v1/orders").send(body);
    const res = await request(app).get(`/api/v1/orders/${created.body.id}`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual(created.body);
  });

  it("returns 404 for unknown ids", async () => {
    const { app } = makeApp();
    const res = await request(app).get("/api/v1/orders/does-not-exist");
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe("NOT_FOUND");
  });
});

describe("cross-cutting", () => {
  it("logs response time in ms and sets X-Response-Time", async () => {
    const { app, logger } = makeApp();
    const res = await request(app).get("/health");
    expect(res.headers["x-response-time"]).toMatch(/^\d+\.\d{2}ms$/);
    expect(logger.log).toHaveBeenCalledWith(
      expect.stringMatching(/^GET \/health 200 \d+\.\d{2}ms$/),
    );
  });

  it("returns JSON 404 for unknown routes", async () => {
    const { app } = makeApp();
    const res = await request(app).get("/nope");
    expect(res.status).toBe(404);
  });

  it("returns a generic 500 and logs when something unexpected fails", async () => {
    const logger = { log: vi.fn(), error: vi.fn() };
    const repo = {
      save: vi.fn().mockRejectedValue(new Error("db down")),
      findById: vi.fn(),
      list: vi.fn(),
    };
    const app = createApp({ config, repo, logger });
    const res = await request(app).post("/api/v1/orders").send(body);
    expect(res.status).toBe(500);
    expect(res.body.error.message).toBe("Internal server error"); // no leak
    expect(logger.error).toHaveBeenCalled();
  });
});
