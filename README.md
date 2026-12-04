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
npm test             # 98 unit, property and API tests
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
| `SCHEDULER_INTERVAL_MS` | `1000` | How often the scheduler looks for due orders |
| `MAX_EXECUTION_ATTEMPTS` | `3` | Attempts before an order is marked `FAILED` |
| `RETRY_BACKOFF_MS` | `1000` | Retry delay = base × 2^(attempt−1). `0` retries on the next tick |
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
| `holdings[].weight` | number | percent (60 = 60%), > 0; **must sum to exactly 100** |
| `prices` | object, optional | `{ "AAPL": 187.5 }` market prices; override the fixed price per symbol |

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

**Idempotency.** Send an `Idempotency-Key` header (1–255 printable ASCII characters) to make retries safe. The same key with the same body returns the original order (`200`, `Idempotent-Replayed: true`) instead of creating a second one; the same key with a different body returns `422 IDEMPOTENCY_KEY_REUSED`. Keys expire after 24 hours.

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
  "requestedAmount": 100,
  "quantityDecimalPlaces": 3,
  "execution": {
    "executeAt": "2026-12-03T14:59:21.110Z",
    "marketOpenNow": true,
    "timezone": "America/New_York",
    "reason": "Market is open; order can be executed immediately."
  },
  "status": "EXECUTED",
  "attempts": 1,
  "executedAt": "2026-12-03T14:59:21.110Z",
  "fills": [ { "symbol": "AAPL", "quantity": 0.6, "price": 100, "amount": 60 }, "..." ],
  "orders": [
    { "symbol": "AAPL", "weight": 60, "price": 100, "priceSource": "DEFAULT",
      "allocatedAmount": 60, "quantity": 0.6, "estimatedAmount": 60 },
    { "symbol": "TSLA", "weight": 40, "price": 100, "priceSource": "DEFAULT",
      "allocatedAmount": 40, "quantity": 0.4, "estimatedAmount": 40 }
  ],
  "summary": { "totalAllocated": 100, "totalEstimated": 100, "unallocated": 0 }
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

### `GET /orders` – history
Newest first. Query params: `limit` (1–100, default 20), `offset` (default 0), `orderType` (`BUY`/`SELL`), `symbol`, `status` (`SCHEDULED`/`EXECUTING`/`EXECUTED`/`CANCELLED`/`FAILED`).

```bash
curl -s 'localhost:3000/api/v1/orders?orderType=BUY&limit=10'
# → { "data": [ ...orders ], "pagination": { "total": 42, "limit": 10, "offset": 0 } }
```

### `GET /orders/:id` – single order
`200` with the order, or `404`.

### `POST /orders/:id/cancel` – cancel
Only `SCHEDULED` orders can be cancelled. Returns the order with `status: "CANCELLED"`; `409 CONFLICT` if it is already executing/executed/failed/cancelled; `404` if unknown.

```bash
curl -s -X POST localhost:3000/api/v1/orders/<id>/cancel
```

### `GET /health`

### Errors
All errors share one shape; validation errors list each problem:

```json
{ "error": { "code": "VALIDATION_ERROR", "message": "Request validation failed",
             "details": [ { "path": "holdings", "message": "Weights must sum to 100, got 90" } ] } }
```
Codes: `VALIDATION_ERROR` / `INVALID_JSON` (400), `NOT_FOUND` (404), `CONFLICT` (409), `IDEMPOTENCY_KEY_REUSED` (422), `RATE_LIMITED` (429), `PAYLOAD_TOO_LARGE` (413), `INTERNAL_ERROR` (500, no internals leaked).

### Performance instrumentation
Every request logs to the console and returns an `X-Response-Time` header:
```
POST /api/v1/orders 201 3.41ms
```

## How the splitting works
1. Each holding gets `amount × weight%`, floored to cents; leftover cents go to the holdings with the largest remainders (largest-remainder method) so allocations **sum exactly** to the request.
2. `quantity = allocatedAmount ÷ price`, **truncated** (never rounded up) to `QUANTITY_DECIMAL_PLACES`, so a BUY never overspends.
3. `summary.unallocated` reports the small residual caused by truncation.
4. All math uses `decimal.js` (no floating-point drift).

## Execution and scheduling

### Lifecycle
```
            market open                  gateway ok
 POST ───────────────────► SCHEDULED ──► EXECUTING ──► EXECUTED  (fills[], executedAt)
                               ▲  │           │
                               │  │ cancel    │ gateway error
   market closed: waits for    │  ▼           ▼
   executeAt (next open)       │ CANCELLED   attempts < max ? back to SCHEDULED (retry next tick)
                               └────────────────────────────  : FAILED (failureReason)
```
1. **When** – `executeAt` is calculated at creation: market open (Mon–Fri 09:30–16:00 America/New_York, DST-aware) → now; before open → today's open; after close/weekend → next weekday's open. Holidays come from `MARKET_HOLIDAYS`; early closes are not modelled.
2. **Open market** – the order is executed inside the `POST` request and returns `status: "EXECUTED"` with `fills`.
3. **Closed market** – the order is stored as `SCHEDULED`. An in-process **scheduler** wakes every `SCHEDULER_INTERVAL_MS`, asks the repository for `SCHEDULED` orders with `executeAt <= now` (oldest first) and executes each. Overlapping ticks are skipped.
4. **Execution** – goes through an `ExecutionGateway` port. The PoC ships a `SimulatedBroker` that fills every line in full at the order price; replace it with a real broker adapter in production.
5. **Safety** – the `SCHEDULED → EXECUTING` transition is made before any `await`, so an order can never be executed twice, even if two callers race. Failures are retried with exponential backoff (`nextAttemptAt` on the order) up to `MAX_EXECUTION_ATTEMPTS`, then marked `FAILED` with `failureReason`.
6. **Cancel** – only while `SCHEDULED`.

Scheduler state is in memory, so scheduled orders do not survive a restart (as required). See `ANSWERS.md` for the production design (durable queue, leader election).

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
| Queue closed-market orders, with cancel | Reject | Matches "when should orders be executed" |
| Money as JSON numbers (2 dp) | Strings or integer cents | Simpler for partners at 2 dp; strings are also accepted. Production could return strings or cents |
| Poll-based in-process scheduler | Per-order timers or a queue | Simple and testable; a durable queue is the production answer |
| In-memory idempotency map with 24h expiry | Redis / DB | Fits the no-persistence requirement |

## Project layout
```
src/
  domain/        orderSplitter.ts, marketCalendar.ts   (pure logic, no I/O)
  services/      orderService.ts, scheduler.ts, executionGateway.ts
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
