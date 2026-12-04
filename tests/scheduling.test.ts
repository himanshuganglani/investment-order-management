import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildService, createApp } from '../src/app';
import { AppConfig } from '../src/config';
import { ExecutionGateway } from '../src/services/executionGateway';
import { OrderScheduler } from '../src/services/scheduler';
import { OrderRecord } from '../src/types';

const config: AppConfig = {
  port: 0,
  quantityDecimalPlaces: 3,
  defaultPrice: 100,
  marketTimezone: 'America/New_York',
  marketOpen: '09:30',
  marketClose: '16:00',
  schedulerIntervalMs: 1000,
  maxExecutionAttempts: 3,
  retryBackoffMs: 0,
  marketHolidays: [],
  rateLimitPerMinute: 0,
};

const SAT = '2026-12-05T17:00:00.000Z'; // market closed
const MON_OPEN = '2026-12-07T14:30:00.000Z'; // next open
const THU_OPEN_HOURS = '2026-12-03T15:00:00.000Z'; // market open

const input = {
  orderType: 'BUY' as const,
  amount: 100,
  holdings: [
    { symbol: 'AAPL', weight: 60 },
    { symbol: 'TSLA', weight: 40 },
  ],
};

function setup(startAt: string, gateway?: ExecutionGateway) {
  let now = new Date(startAt);
  const logger = { log: vi.fn(), error: vi.fn() };
  const service = buildService({ config, clock: () => now, gateway });
  return { service, logger, setNow: (iso: string) => (now = new Date(iso)) };
}

afterEach(() => vi.useRealTimers());

describe('execution and scheduling', () => {
  it('executes immediately when the market is open', async () => {
    const { service } = setup(THU_OPEN_HOURS);
    const o = await service.createOrder(input);
    expect(o).toMatchObject({ status: 'EXECUTED', attempts: 1, executedAt: THU_OPEN_HOURS });
    expect(o.fills).toEqual([
      { symbol: 'AAPL', quantity: 0.6, price: 100, amount: 60 },
      { symbol: 'TSLA', quantity: 0.4, price: 100, amount: 40 },
    ]);
  });

  it('keeps a closed-market order SCHEDULED until the next open, then executes it', async () => {
    const { service, setNow } = setup(SAT);
    const o = await service.createOrder(input);
    expect(o).toMatchObject({ status: 'SCHEDULED', attempts: 0 });
    expect(o.execution.executeAt).toBe(MON_OPEN);

    setNow('2026-12-07T14:29:59.000Z');
    expect(await service.processDueOrders()).toBe(0);
    expect((await service.getOrder(o.id)).status).toBe('SCHEDULED');

    setNow(MON_OPEN);
    expect(await service.processDueOrders()).toBe(1);
    const done = await service.getOrder(o.id);
    expect(done).toMatchObject({ status: 'EXECUTED', executedAt: MON_OPEN });
  });

  it('never executes an order twice', async () => {
    const execute = vi.fn().mockResolvedValue([]);
    const { service, setNow } = setup(SAT, { execute });
    await service.createOrder(input);
    setNow(MON_OPEN);
    await service.processDueOrders();
    await service.processDueOrders();
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it('guards against concurrent execution of the same order', async () => {
    let release!: () => void;
    const execute = vi.fn(() => new Promise<[]>((resolve) => (release = () => resolve([]))));
    const { service, setNow } = setup(SAT, { execute });
    const o = await service.createOrder(input);
    setNow(MON_OPEN);
    const first = service.executeOrder(o.id);
    await new Promise((r) => setImmediate(r));
    const second = await service.executeOrder(o.id);
    expect(second.status).toBe('EXECUTING');
    release();
    await first;
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it('retries failed executions and succeeds', async () => {
    const execute = vi
      .fn()
      .mockRejectedValueOnce(new Error('broker timeout'))
      .mockResolvedValueOnce([{ symbol: 'AAPL', quantity: 1, price: 100, amount: 100 }]);
    const { service, setNow } = setup(SAT, { execute });
    const o = await service.createOrder({ ...input, holdings: [{ symbol: 'AAPL', weight: 100 }] });
    setNow(MON_OPEN);
    await service.processDueOrders();
    expect(await service.getOrder(o.id)).toMatchObject({
      status: 'SCHEDULED',
      attempts: 1,
      failureReason: 'broker timeout',
    });
    await service.processDueOrders();
    expect(await service.getOrder(o.id)).toMatchObject({ status: 'EXECUTED', attempts: 2 });
  });

  it('marks the order FAILED after max attempts', async () => {
    const execute = vi.fn().mockRejectedValue(new Error('rejected'));
    const { service, setNow } = setup(SAT, { execute });
    const o = await service.createOrder(input);
    setNow(MON_OPEN);
    for (let i = 0; i < 5; i++) await service.processDueOrders();
    expect(await service.getOrder(o.id)).toMatchObject({
      status: 'FAILED',
      attempts: 3,
      failureReason: 'rejected',
    });
    expect(execute).toHaveBeenCalledTimes(3);
  });

  it('handles non-Error throws from the gateway', async () => {
    const { service } = setup(THU_OPEN_HOURS, { execute: () => Promise.reject('boom') });
    const o = await service.createOrder(input);
    expect(o.failureReason).toBe('Unknown execution error');
  });

  it('processes due orders oldest first', async () => {
    const order: string[] = [];
    const execute = vi.fn(async (o: OrderRecord) => {
      order.push(o.id);
      return [];
    });
    const { service, setNow } = setup(SAT, { execute });
    const a = await service.createOrder(input);
    const b = await service.createOrder(input);
    setNow(MON_OPEN);
    await service.processDueOrders();
    expect(order).toEqual([a.id, b.id]);
  });
});

describe('cancel', () => {
  it('cancels a scheduled order, which is then never executed', async () => {
    const execute = vi.fn().mockResolvedValue([]);
    const { service, setNow } = setup(SAT, { execute });
    const o = await service.createOrder(input);
    const c = await service.cancelOrder(o.id);
    expect(c).toMatchObject({ status: 'CANCELLED', cancelledAt: SAT });
    setNow(MON_OPEN);
    await service.processDueOrders();
    expect(execute).not.toHaveBeenCalled();
  });

  it('rejects cancelling executed or already-cancelled orders with 409', async () => {
    const app = createApp({
      config,
      clock: () => new Date(SAT),
      logger: { log: vi.fn(), error: vi.fn() },
    });
    const created = await request(app).post('/api/v1/orders').send(input);
    expect(created.body.status).toBe('SCHEDULED');
    expect((await request(app).post(`/api/v1/orders/${created.body.id}/cancel`)).body.status).toBe(
      'CANCELLED',
    );
    const again = await request(app).post(`/api/v1/orders/${created.body.id}/cancel`);
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('CONFLICT');

    const open = createApp({
      config,
      clock: () => new Date(THU_OPEN_HOURS),
      logger: { log: vi.fn(), error: vi.fn() },
    });
    const executed = await request(open).post('/api/v1/orders').send(input);
    expect(executed.body.status).toBe('EXECUTED');
    expect((await request(open).post(`/api/v1/orders/${executed.body.id}/cancel`)).status).toBe(409);
  });

  it('returns 404 when cancelling an unknown order', async () => {
    const app = createApp({ config, logger: { log: vi.fn(), error: vi.fn() } });
    expect((await request(app).post('/api/v1/orders/nope/cancel')).status).toBe(404);
  });

  it('filters history by status', async () => {
    const app = createApp({ config, clock: () => new Date(SAT), logger: { log: vi.fn(), error: vi.fn() } });
    const a = await request(app).post('/api/v1/orders').send(input);
    await request(app).post('/api/v1/orders').send(input);
    await request(app).post(`/api/v1/orders/${a.body.id}/cancel`);
    expect((await request(app).get('/api/v1/orders?status=CANCELLED')).body.pagination.total).toBe(1);
    expect((await request(app).get('/api/v1/orders?status=SCHEDULED')).body.pagination.total).toBe(1);
    expect((await request(app).get('/api/v1/orders?status=BOGUS')).status).toBe(400);
  });
});

describe('OrderScheduler', () => {
  it('ticks on an interval and stops cleanly', async () => {
    vi.useFakeTimers();
    const service = { processDueOrders: vi.fn().mockResolvedValue(2) };
    const logger = { log: vi.fn(), error: vi.fn() };
    const s = new OrderScheduler(service as never, 1000, logger);
    s.start();
    s.start(); // idempotent
    await vi.advanceTimersByTimeAsync(3000);
    expect(service.processDueOrders).toHaveBeenCalledTimes(3);
    expect(logger.log).toHaveBeenCalledWith('scheduler: processed 2 due order(s)');
    s.stop();
    await vi.advanceTimersByTimeAsync(3000);
    expect(service.processDueOrders).toHaveBeenCalledTimes(3);
  });

  it('skips a tick while the previous one is still running', async () => {
    let release!: (n: number) => void;
    const service = { processDueOrders: vi.fn(() => new Promise<number>((r) => (release = r))) };
    const s = new OrderScheduler(service as never, 1000, { log: vi.fn(), error: vi.fn() });
    const first = s.tick();
    expect(await s.tick()).toBe(0);
    release(0);
    await first;
    expect(service.processDueOrders).toHaveBeenCalledTimes(1);
  });

  it('survives errors and keeps ticking', async () => {
    const service = { processDueOrders: vi.fn().mockRejectedValueOnce(new Error('db')).mockResolvedValue(0) };
    const logger = { log: vi.fn(), error: vi.fn() };
    const s = new OrderScheduler(service as never, 1000, logger);
    expect(await s.tick()).toBe(0);
    expect(logger.error).toHaveBeenCalled();
    await s.tick();
    expect(service.processDueOrders).toHaveBeenCalledTimes(2);
  });
});

describe('retry backoff', () => {
  it('waits for exponential backoff between attempts', async () => {
    let now = new Date(THU_OPEN_HOURS);
    const execute = vi.fn().mockRejectedValue(new Error('down'));
    const service = buildService({
      config: { ...config, retryBackoffMs: 1000, maxExecutionAttempts: 3 },
      clock: () => now,
      gateway: { execute },
    });
    const o = await service.createOrder(input); // attempt 1 fails immediately
    expect(o).toMatchObject({ status: 'SCHEDULED', attempts: 1, nextAttemptAt: '2026-12-03T15:00:01.000Z' });

    now = new Date('2026-12-03T15:00:00.500Z');
    expect(await service.processDueOrders()).toBe(0); // too early
    now = new Date('2026-12-03T15:00:01.000Z');
    expect(await service.processDueOrders()).toBe(1); // attempt 2, next delay 2s
    expect((await service.getOrder(o.id)).nextAttemptAt).toBe('2026-12-03T15:00:03.000Z');

    now = new Date('2026-12-03T15:00:03.000Z');
    await service.processDueOrders(); // attempt 3 -> FAILED
    expect(await service.getOrder(o.id)).toMatchObject({ status: 'FAILED', attempts: 3 });
    expect((await service.getOrder(o.id)).nextAttemptAt).toBeUndefined();
  });
});
