import { OrderRecord, OrderType } from '../types';

export interface OrderQuery {
  limit: number;
  offset: number;
  orderType?: OrderType;
  symbol?: string;
}

export interface OrderPage {
  items: OrderRecord[];
  total: number;
}

export interface OrderRepository {
  save(order: OrderRecord): Promise<void>;
  findById(id: string): Promise<OrderRecord | undefined>;
  list(query: OrderQuery): Promise<OrderPage>;
}

/** In-memory store: data intentionally does not survive a restart. */
export class InMemoryOrderRepository implements OrderRepository {
  private readonly orders = new Map<string, OrderRecord>();

  async save(order: OrderRecord): Promise<void> {
    this.orders.set(order.id, order);
  }

  async findById(id: string): Promise<OrderRecord | undefined> {
    return this.orders.get(id);
  }

  async list({ limit, offset, orderType, symbol }: OrderQuery): Promise<OrderPage> {
    const filtered = [...this.orders.values()].reverse()
      .filter((order) => !orderType || order.orderType === orderType)
      .filter((order) => !symbol || order.orders.some((line) => line.symbol === symbol));
    return { items: filtered.slice(offset, offset + limit), total: filtered.length };
  }
}
