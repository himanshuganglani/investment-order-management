export type OrderType = "BUY" | "SELL";
export type PriceSource = "PARTNER" | "DEFAULT";

export interface Holding {
  symbol: string;
  weight: number;
}

export interface SplitRequest {
  orderType: OrderType;
  amount: number | string;
  holdings: Holding[];
  prices?: Record<string, number>;
}

export interface OrderLine {
  symbol: string;
  weight: string;
  price: string;
  priceSource: PriceSource;
  allocatedAmount: string;
  quantity: string;
  estimatedAmount: string;
}

export interface SplitResult {
  lines: OrderLine[];
  totalAllocated: string;
  totalEstimated: string;
  unallocated: string;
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
  status: "SCHEDULED";
  orderType: OrderType;
  currency: "USD";
  requestedAmount: string;
  quantityDecimalPlaces: number;
  execution: ExecutionWindow;
  orders: OrderLine[];
  summary: {
    totalAllocated: string;
    totalEstimated: string;
    unallocated: string;
  };
}
