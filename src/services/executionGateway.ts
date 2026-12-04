import { Fill, OrderRecord } from '../types';

/** Port to the brokerage / exchange. Swap the implementation for a real broker in production. */
export interface ExecutionGateway {
  execute(order: OrderRecord): Promise<Fill[]>;
}

/** PoC broker: fills every line in full at the order's price. */
export class SimulatedBroker implements ExecutionGateway {
  async execute(order: OrderRecord): Promise<Fill[]> {
    return order.orders.map((line) => ({
      symbol: line.symbol,
      quantity: line.quantity,
      price: line.price,
      amount: line.estimatedAmount,
    }));
  }
}
