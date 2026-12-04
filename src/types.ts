export type OrderType = 'BUY' | 'SELL';
export type OrderStatus = 'SCHEDULED' | 'EXECUTING' | 'EXECUTED' | 'CANCELLED' | 'FAILED';
export type PriceSource = 'PARTNER' | 'DEFAULT';

export interface Holding {
  symbol: string;
  /** Percentage of the portfolio, e.g. 60 means 60%. */
  weight: number;
}

export interface SplitRequest {
  orderType: OrderType;
  amount: number;
  holdings: Holding[];
  /** Optional partner-supplied market prices keyed by symbol. */
  prices?: Record<string, number>;
}

export interface OrderLine {
  symbol: string;
  weight: number;
  price: number;
  priceSource: PriceSource;
  /** Dollar amount allocated to this stock (sums exactly to the request amount). */
  allocatedAmount: number;
  /** Shares to buy/sell, truncated to the configured decimal places. */
  quantity: number;
  /** quantity * price: what will actually be transacted. */
  estimatedAmount: number;
}

export interface SplitResult {
  lines: OrderLine[];
  totalAllocated: number;
  totalEstimated: number;
  /** Amount left over because quantities are truncated. */
  unallocated: number;
}

export interface ExecutionWindow {
  /** ISO-8601 UTC instant at which orders should be executed. */
  executeAt: string;
  marketOpenNow: boolean;
  timezone: string;
  reason: string;
}

export interface Fill {
  symbol: string;
  quantity: number;
  price: number;
  amount: number;
}

export interface OrderRecord {
  status: OrderStatus;
  /** Number of execution attempts made so far. */
  attempts: number;
  /** When the next execution attempt is due (set after a failed attempt, for backoff). */
  nextAttemptAt?: string;
  executedAt?: string;
  cancelledAt?: string;
  failureReason?: string;
  fills?: Fill[];
  id: string;
  createdAt: string;
  orderType: OrderType;
  currency: 'USD';
  requestedAmount: number;
  quantityDecimalPlaces: number;
  execution: ExecutionWindow;
  orders: OrderLine[];
  summary: {
    totalAllocated: number;
    totalEstimated: number;
    unallocated: number;
  };
}
