import { OrderRecord, OrderStatus, OrderType } from '../types';

export interface OrderQuery {
  limit: number;
  offset: number;
  orderType?: OrderType;
  symbol?: string;
  status?: OrderStatus;
}

export interface OrderPage {
  items: OrderRecord[];
  total: number;
}

export interface OrderRepository {
  save(order: OrderRecord): Promise<void>;
  findById(id: string): Promise<OrderRecord | undefined>;
  list(query: OrderQuery): Promise<OrderPage>;
  /** SCHEDULED orders whose due time (executeAt, or nextAttemptAt after a failure) has passed, oldest first. */
  findDue(now: Date): Promise<OrderRecord[]>;
}

const dueAt = (o: OrderRecord): string => o.nextAttemptAt ?? o.execution.executeAt;

/** In-memory store: data intentionally does not survive a restart. */
export class InMemoryOrderRepository implements OrderRepository {
  private readonly orders = new Map<string, OrderRecord>();

  async save(order: OrderRecord): Promise<void> {
    this.orders.set(order.id, order);
  }

  async findById(id: string): Promise<OrderRecord | undefined> {
    return this.orders.get(id);
  }

  async list({ limit, offset, orderType, symbol, status }: OrderQuery): Promise<OrderPage> {
    // Map preserves insertion order; newest first for history views.
    const filtered = [...this.orders.values()]
      .reverse()
      .filter((o) => !orderType || o.orderType === orderType)
      .filter((o) => !status || o.status === status)
      .filter((o) => !symbol || o.orders.some((l) => l.symbol === symbol));
    return { items: filtered.slice(offset, offset + limit), total: filtered.length };
  }

  async findDue(now: Date): Promise<OrderRecord[]> {
    return [...this.orders.values()]
      .filter((o) => o.status === 'SCHEDULED' && new Date(dueAt(o)) <= now)
      .sort((a, b) => dueAt(a).localeCompare(dueAt(b)));
  }
}
