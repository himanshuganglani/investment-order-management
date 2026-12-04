export type OrderType = 'BUY' | 'SELL';
export type PriceSource = 'PARTNER' | 'DEFAULT';

export interface Holding {
  symbol: string;
  weight: number;
}

export interface SplitRequest {
  orderType: OrderType;
  amount: number;
  holdings: Holding[];
  prices?: Record<string, number>;
}

export interface OrderLine {
  symbol: string;
  weight: number;
  price: number;
  priceSource: PriceSource;
  allocatedAmount: number;
  quantity: number;
  estimatedAmount: number;
}

export interface SplitResult {
  lines: OrderLine[];
  totalAllocated: number;
  totalEstimated: number;
  unallocated: number;
}

export interface ExecutionWindow {
  executeAt: string;
  marketOpenNow: boolean;
  timezone: string;
  reason: string;
}

export interface OrderRecord {
  id: string;
  createdAt: string;
  status: 'SCHEDULED';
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
