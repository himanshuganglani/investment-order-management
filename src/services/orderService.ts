import { randomUUID } from 'node:crypto';
import { AppConfig } from '../config';
import { getExecutionWindow } from '../domain/marketCalendar';
import { splitOrder } from '../domain/orderSplitter';
import { ConflictError, IdempotencyKeyReuseError, NotFoundError } from '../errors';
import { OrderPage, OrderRepository } from '../repository/orderRepository';
import { CreateOrderInput, ListOrdersQuery } from '../schemas';
import { OrderRecord } from '../types';
import { ExecutionGateway, SimulatedBroker } from './executionGateway';

export type Clock = () => Date;

const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;

/** JSON.stringify with sorted object keys, so equal requests always produce equal fingerprints. */
function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    return `{${Object.keys(obj)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

export interface CreateResult {
  order: OrderRecord;
  /** True when an earlier response for the same Idempotency-Key was returned. */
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
    private readonly gateway: ExecutionGateway = new SimulatedBroker(),
  ) {}

  /**
   * Creates an order at most once per Idempotency-Key. Same key + same body returns the original
   * order; same key + different body is rejected. Concurrent duplicates share one in-flight creation.
   */
  async createOrderIdempotent(input: CreateOrderInput, key?: string): Promise<CreateResult> {
    if (!key) return { order: await this.createOrder(input), replayed: false };

    const fingerprint = stableStringify(input);
    const nowMs = this.clock().getTime();
    const existing = this.idempotency.get(key);
    if (existing && existing.expiresAt > nowMs) {
      if (existing.fingerprint !== fingerprint) throw new IdempotencyKeyReuseError();
      return { order: await existing.result, replayed: true };
    }

    const result = this.createOrder(input);
    this.idempotency.set(key, { fingerprint, expiresAt: nowMs + IDEMPOTENCY_TTL_MS, result });
    try {
      return { order: await result, replayed: false };
    } catch (err) {
      this.idempotency.delete(key); // a failed attempt must not block a retry
      throw err;
    }
  }

  /** Splits, schedules and stores an order. If the market is open it is executed straight away. */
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
      status: 'SCHEDULED',
      attempts: 0,
      orderType: input.orderType,
      currency: 'USD',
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
    return execution.marketOpenNow ? this.executeOrder(record.id) : record;
  }

  /**
   * Executes one SCHEDULED order. The SCHEDULED -> EXECUTING transition happens synchronously
   * before any await, so two overlapping callers can never execute the same order twice.
   */
  async executeOrder(id: string): Promise<OrderRecord> {
    const order = await this.getOrder(id);
    if (order.status !== 'SCHEDULED') return order;

    const attempts = order.attempts + 1;
    await this.repo.save({ ...order, status: 'EXECUTING', attempts });
    const executing = { ...order, status: 'EXECUTING' as const, attempts };

    try {
      const fills = await this.gateway.execute(executing);
      const done: OrderRecord = {
        ...executing,
        status: 'EXECUTED',
        executedAt: this.clock().toISOString(),
        fills,
      };
      await this.repo.save(done);
      return done;
    } catch (err) {
      const reason = err instanceof Error ? err.message : 'Unknown execution error';
      const exhausted = attempts >= this.config.maxExecutionAttempts;
      const retryAt = new Date(this.clock().getTime() + this.config.retryBackoffMs * 2 ** (attempts - 1));
      const next: OrderRecord = exhausted
        ? { ...executing, status: 'FAILED', failureReason: reason, nextAttemptAt: undefined }
        : { ...executing, status: 'SCHEDULED', failureReason: reason, nextAttemptAt: retryAt.toISOString() };
      await this.repo.save(next);
      return next;
    }
  }

  /** Called by the scheduler: executes every order that is due. Returns how many were processed. */
  async processDueOrders(): Promise<number> {
    const due = await this.repo.findDue(this.clock());
    for (const order of due) await this.executeOrder(order.id);
    return due.length;
  }

  async cancelOrder(id: string): Promise<OrderRecord> {
    const order = await this.getOrder(id);
    if (order.status !== 'SCHEDULED') {
      throw new ConflictError(`Order is ${order.status} and can no longer be cancelled`);
    }
    const cancelled: OrderRecord = { ...order, status: 'CANCELLED', cancelledAt: this.clock().toISOString() };
    await this.repo.save(cancelled);
    return cancelled;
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
