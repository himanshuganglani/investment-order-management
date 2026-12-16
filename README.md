# Order Splitter API

A proof-of-concept REST API that splits a BUY/SELL amount across a robo-advisor's model portfolio, tells the caller **how many shares** of each stock to trade, **when** to execute, and exposes **historic orders**.

Node.js · TypeScript · Express · in-memory storage (nothing survives a restart).

## Run it

Requires Node 18+.

```bash
npm install
npm run dev          # watch mode on http://localhost:3000
# or
npm run build && npm start
```

```bash
npm test             # unit, property and API tests
npm run test:coverage  # fails below coverage thresholds
npm run typecheck
npm run lint && npm run format:check
```

### Configuration (environment variables)

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `3000` | HTTP port |
| `QUANTITY_DECIMAL_PLACES` | `3` | Max decimals for share quantity (0–10). Change to `7` to allow 7 dp. |
| `DEFAULT_STOCK_PRICE` | `100` | Fixed price used when the partner doesn't supply one |
| `MARKET_TIMEZONE` | `America/New_York` | Market timezone |
| `MARKET_OPEN` / `MARKET_CLOSE` | `09:30` / `16:00` | Trading hours (Mon–Fri) |
| `MARKET_HOLIDAYS` | _(none)_ | Comma-separated `YYYY-MM-DD` exchange holidays, e.g. `2026-12-25,2027-01-01` |
| `RATE_LIMIT_PER_MINUTE` | `120` | Requests per IP per minute (`0` disables) |

See `.env.example`. A full machine-readable API description is in [`openapi.yaml`](openapi.yaml).

Invalid values fail fast at startup.

## API

Base path: `/api/v1`

### `POST /orders` – split an order
Request body (JSON):

| Field | Type | Notes |
|---|---|---|
| `orderType` | `"BUY"` \| `"SELL"` | required |
| `amount` | number or numeric string | USD, > 0, max 2 decimals |
| `holdings[]` | array | 1–500 items |
| `holdings[].symbol` | string | ticker, case-insensitive, unique |
| `holdings[].weight` | number or numeric string | percent (60 = 60%), > 0, max 4 decimals; **must sum to exactly 100** |
| `prices` | object, optional | `{ "AAPL": 187.5 }` market prices (max 6 decimals); override the fixed price per symbol. Keys must match a holding symbol. |

```bash
curl -s -X POST localhost:3000/api/v1/orders \
  -H 'Content-Type: application/json' \
  -d '{
    "orderType": "BUY",
    "amount": 100,
    "holdings": [
      { "symbol": "AAPL", "weight": 60 },
      { "symbol": "TSLA", "weight": 40 }
    ]
  }'
```

**Idempotency.** Optionally send an `Idempotency-Key` header (1–255 printable ASCII characters) for duplicate POST protection within the running process. The same key with the same body returns the original order (`200`, `Idempotent-Replayed: true`); the same key with a different body returns `422 IDEMPOTENCY_KEY_REUSED`. Entries expire after 24 hours and expired entries are removed first. The in-memory store is bounded; a new unique key receives `503 IDEMPOTENCY_STORE_FULL` when it is full. Idempotency is process-local and is not shared across instances or restarts.

```bash
curl -s -X POST localhost:3000/api/v1/orders -H 'Idempotency-Key: 7f3c-req-001' -H 'Content-Type: application/json' -d '{...}'
```

Response `201 Created` (+ `Location` header):

```json
{
  "id": "d72b1c97-cc48-4385-895a-b6698458f52a",
  "createdAt": "2026-12-03T14:59:21.110Z",
  "orderType": "BUY",
  "currency": "USD",
  "requestedAmount": "100.00",
  "quantityDecimalPlaces": 3,
  "execution": {
    "executeAt": "2026-12-03T14:59:21.110Z",
    "marketOpenNow": true,
    "timezone": "America/New_York",
    "reason": "Market is open; schedule at the current eligible instant."
  },
  "status": "SCHEDULED",
  "orders": [
    { "symbol": "AAPL", "weight": "60", "price": "100", "priceSource": "DEFAULT",
      "allocatedAmount": "60.00", "quantity": "0.600", "estimatedAmount": "60.00" },
    { "symbol": "TSLA", "weight": "40", "price": "100", "priceSource": "DEFAULT",
      "allocatedAmount": "40.00", "quantity": "0.400", "estimatedAmount": "40.00" }
  ],
  "summary": { "totalAllocated": "100.00", "totalEstimated": "100.00", "unallocated": "0.00" }
}
```

With partner prices:

```bash
curl -s -X POST localhost:3000/api/v1/orders -H 'Content-Type: application/json' -d '{
  "orderType": "SELL", "amount": 1000,
  "holdings": [{"symbol":"AAPL","weight":50},{"symbol":"MSFT","weight":50}],
  "prices": {"AAPL": 187.5}
}'
```
AAPL uses `187.5` (`priceSource: "PARTNER"`), MSFT falls back to `100` (`"DEFAULT"`).
Supplying a price for a symbol not in `holdings` (for example, a ticker typo) returns `400 VALIDATION_ERROR` rather than silently ignoring it. An order is also rejected with `400 VALIDATION_ERROR` if the configured share precision produces zero shares for every holding.

### `GET /orders` – history
Newest first. Query params: `limit` (1–100, default 20), `offset` (default 0), `orderType` (`BUY`/`SELL`), and `symbol`.

```bash
curl -s 'localhost:3000/api/v1/orders?orderType=BUY&limit=10'
# → { "data": [ ...orders ], "pagination": { "total": 42, "limit": 10, "offset": 0 } }
```

### `GET /orders/:id` – single order
`200` with the order, or `404`.

### `GET /health`

### Errors
All errors share one shape; validation errors list each problem:

```json
{ "error": { "code": "VALIDATION_ERROR", "message": "Request validation failed",
             "details": [ { "path": "holdings", "message": "Weights must sum to 100, got 90" } ] } }
```
Codes: `VALIDATION_ERROR` / `INVALID_JSON` (400), `NOT_FOUND` (404), `IDEMPOTENCY_KEY_REUSED` (422), `RATE_LIMITED` (429), `PAYLOAD_TOO_LARGE` (413), `INTERNAL_ERROR` (500, no internals leaked), `IDEMPOTENCY_STORE_FULL` (503).

### Performance instrumentation
Every request logs to the console and returns an `X-Response-Time` header:
```
POST /api/v1/orders 201 3.41ms
```

## How the splitting works
1. Each holding gets `amount × weight%`, floored to cents; leftover cents go to the holdings with the largest remainders (largest-remainder method) so allocations **sum exactly** to the request.
2. `quantity = allocatedAmount ÷ price`, **truncated** (never rounded up) to `QUANTITY_DECIMAL_PLACES`, so a BUY never overspends.
3. `summary.unallocated` reports the amount left after quantity truncation; it can be material when share prices are high or configured precision is low.
4. If every holding's quantity is zero at the configured precision, the request is rejected instead of being stored as `SCHEDULED`.
5. All math uses `decimal.js` (no floating-point drift).

## Execution and scheduling

### Lifecycle
```
 POST ── calculate allocations ── calculate executeAt ── store SCHEDULED ── return response
```
1. **When** – `executeAt` is calculated at creation: market open (Mon–Fri 09:30–16:00 America/New_York, DST-aware) → now; before open → today's open; after close/weekend → next weekday's open. Holidays come from `MARKET_HOLIDAYS`; early closes are not modelled.
2. **Open market** – the returned `executeAt` is the current eligible instant, and the order remains `SCHEDULED`.
3. **Closed market** – the returned `executeAt` is today's open or the next eligible trading-day open.
4. This API does not execute trades, run a worker, retry broker calls, create fills, or expose cancellation. It only returns the split and scheduling recommendation.

## Docker
```bash
docker build -t order-splitter . && docker run -p 3000:3000 order-splitter
```

## Key decisions and trade-offs
| Decision | Alternative | Why |
|---|---|---|
| Reject weights that don't sum to exactly 100 | Normalise silently | A partner bug should be an error, not a wrong trade |
| Truncate quantities, report `unallocated` | Round to nearest | Never overspend; leftover is visible, not hidden |
| `decimal.js` and largest-remainder cents | Floats / naive rounding | Allocations sum exactly to the requested amount (property-tested) |
| SELL `amount` is dollars | Share count | One symmetric algorithm for BUY and SELL |
| Return a scheduling recommendation | Execute or queue a real trade | The API answers when to execute without claiming a trade occurred |
| Accept JSON numbers or numeric strings (2 dp) | Integer cents | Familiar dollar amounts for partners |
| In-memory idempotency map with 24h expiry | Redis / DB | Fits the no-persistence requirement |

## Project layout
```
src/
  domain/        orderSplitter.ts, marketCalendar.ts   (pure logic, no I/O)
  services/      orderService.ts
  repository/    orderRepository.ts                    (interface + in-memory impl)
  routes/        orders.ts
  middleware/    timing.ts, errorHandler.ts
  schemas.ts     zod request validation
  config.ts      env-driven config
tests/           splitter, calendar, config, API tests
```

## Dependencies
| Library | Why |
|---|---|
| `express` | HTTP framework |
| `zod` | Request validation + typed inputs |
| `decimal.js` | Exact decimal arithmetic for money/quantities |
| `luxon` | Timezone/DST-correct market-hours logic |
| `on-headers` | Set `X-Response-Time` just before headers flush |
| `helmet` | Security headers |
| `express-rate-limit` | Per-IP rate limiting |
| Dev: `typescript`, `tsx`, `vitest`, `@vitest/coverage-v8`, `supertest`, `fast-check` | Build, dev server, tests, property-based tests |
| Dev: `eslint`, `typescript-eslint`, `prettier` | Lint and formatting |
