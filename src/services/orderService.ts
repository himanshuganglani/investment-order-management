import { randomUUID } from "node:crypto";
import { AppConfig } from "../config";
import { getExecutionWindow } from "../domain/marketCalendar";
import { splitOrder } from "../domain/orderSplitter";
import { IdempotencyKeyReuseError, NotFoundError } from "../errors";
import { OrderPage, OrderRepository } from "../repository/orderRepository";
import { CreateOrderInput, ListOrdersQuery } from "../schemas";
import { OrderRecord } from "../types";

export type Clock = () => Date;

const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;
const IDEMPOTENCY_MAX_ENTRIES = 10_000;

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (value && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    return `{${Object.keys(obj)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableStringify(obj[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

export interface CreateResult {
  order: OrderRecord;
  replayed: boolean;
}

export class OrderService {
  private readonly idempotency = new Map<
    string,
    { fingerprint: string; expiresAt: number; result: Promise<OrderRecord> }
  >();

  constructor(
    private readonly repo: OrderRepository,
    private readonly config: AppConfig,
    private readonly clock: Clock = () => new Date(),
  ) {}

  /**
   * Creates an order at most once per Idempotency-Key. Same key + same body returns the original
   * order; same key + different body is rejected. Concurrent duplicates share one in-flight creation.
   */
  async createOrderIdempotent(
    input: CreateOrderInput,
    key?: string,
  ): Promise<CreateResult> {
    if (!key) return { order: await this.createOrder(input), replayed: false };

    const fingerprint = stableStringify(input);
    const nowMs = this.clock().getTime();
    for (const [entryKey, entry] of this.idempotency) {
      if (entry.expiresAt <= nowMs) this.idempotency.delete(entryKey);
    }
    const existing = this.idempotency.get(key);
    if (existing) {
      if (existing.fingerprint !== fingerprint)
        throw new IdempotencyKeyReuseError();
      return { order: await existing.result, replayed: true };
    }

    if (this.idempotency.size >= IDEMPOTENCY_MAX_ENTRIES) {
      const oldestKey = this.idempotency.keys().next().value as
        string | undefined;
      if (oldestKey) this.idempotency.delete(oldestKey);
    }

    const result = this.createOrder(input);
    this.idempotency.set(key, {
      fingerprint,
      expiresAt: nowMs + IDEMPOTENCY_TTL_MS,
      result,
    });
    try {
      return { order: await result, replayed: false };
    } catch (err) {
      this.idempotency.delete(key); // do not cache a failed creation
      throw err;
    }
  }

  /** Splits and stores an order, with a timezone-aware execution recommendation. */
  async createOrder(input: CreateOrderInput): Promise<OrderRecord> {
    const now = this.clock();
    const split = splitOrder(input, {
      quantityDecimalPlaces: this.config.quantityDecimalPlaces,
      defaultPrice: this.config.defaultPrice,
    });
    const execution = getExecutionWindow(now, {
      timezone: this.config.marketTimezone,
      open: this.config.marketOpen,
      close: this.config.marketClose,
      holidays: this.config.marketHolidays,
    });

    const record: OrderRecord = {
      id: randomUUID(),
      createdAt: now.toISOString(),
      status: "SCHEDULED",
      orderType: input.orderType,
      currency: "USD",
      requestedAmount: input.amount,
      quantityDecimalPlaces: this.config.quantityDecimalPlaces,
      execution,
      orders: split.lines,
      summary: {
        totalAllocated: split.totalAllocated,
        totalEstimated: split.totalEstimated,
        unallocated: split.unallocated,
      },
    };
    await this.repo.save(record);
    return record;
  }

  async getOrder(id: string): Promise<OrderRecord> {
    const order = await this.repo.findById(id);
    if (!order) throw new NotFoundError(`Order ${id} not found`);
    return order;
  }

  listOrders(query: ListOrdersQuery): Promise<OrderPage> {
    return this.repo.list(query);
  }
}
