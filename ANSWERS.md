# ANSWERS

## 1. What was your approach?
I started by separating the problem into three independent concerns and building them as small, testable layers:

1. **Pure domain logic** – `orderSplitter` (money → per-stock amount → shares) and `marketCalendar` (when to execute). No I/O, injectable inputs (price, decimals, clock), so they're trivial to unit test exhaustively.
2. **Service + repository** – `OrderService` orchestrates split + schedule + persist. Storage hides behind an `OrderRepository` interface, with an in-memory implementation (satisfies "data must not survive restart") that can be swapped for a database.
3. **HTTP layer** – a thin Express router, zod validation at the boundary, a central error handler and a timing middleware.

Design decisions driven by the brief: money uses `decimal.js`, not floats; quantity precision is an env setting read once into config (internal, not caller-controlled); partner prices override the fixed $100 per symbol; BUY and SELL share one endpoint via `orderType`. The REST resource is `orders` (`POST` creates a split, `GET` lists/reads history) so history falls out naturally from the same model.

### Key decisions and trade-offs
| Decision | Alternative | Why |
|---|---|---|
| Reject weights that don't sum to exactly 100 | Normalise silently | A partner bug should be an error, not a wrong trade |
| Truncate quantities, report `unallocated` | Round to nearest | Never overspend; the leftover is visible |
| Decimal maths and largest-remainder cents | Floats / naive rounding | Allocations always sum to the amount (property-tested with fast-check) |
| SELL `amount` is dollars | Share count | One symmetric algorithm |
| Queue closed-market orders, allow cancel | Reject | Answers "when should orders be executed" |
| Idempotency-Key on `POST /orders` | None | Retries must never create duplicate orders |
| Polling in-process scheduler | Queue / per-order timers | Simple and testable for a PoC; durable queue for production |

## 2. What assumptions did you make?
- `weight` is a **percentage** (60 = 60%) and must sum to **exactly** 100. I chose strictness over silently normalising so a partner bug doesn't turn into a wrong trade.
- `amount` is in USD with at most 2 decimals. For SELL, `amount` is the dollar value to liquidate (not a share count).
- Quantities are **truncated**, not rounded, so we never spend/sell more than requested; the residual is surfaced as `summary.unallocated` rather than hidden.
- Cent allocations use the largest-remainder method so they always sum to the total.
- `executeAt` is computed at creation: open → now; otherwise next market open. A scheduler then **executes due orders** through an `ExecutionGateway`; the PoC broker is simulated and fills everything at the order price.
- Orders follow a lifecycle (SCHEDULED → EXECUTING → EXECUTED / FAILED, or CANCELLED). Only SCHEDULED orders can be cancelled.
- Market hours are 09:30–16:00 US Eastern, Mon–Fri. Exchange holidays are configurable (`MARKET_HOLIDAYS`); early closes are not modelled and there is no built-in holiday calendar.
- Partner prices are trusted as supplied (positive, ≤ 6 dp); symbols are normalised to upper case and must be unique within a portfolio.
- History is global to the running process; there's no partner/user identity in the PoC.
- Currency is USD only.

## 3. What challenges did you face?
- **Rounding correctness.** `100 × 33.33%` ×3 leaves a cent unaccounted for with naive rounding, and `0.1 + 0.2`-style float drift is real. Solved with decimal arithmetic plus largest-remainder allocation, with tests for both.
- **Ambiguous BUY/SELL semantics.** Chose a single symmetric sizing algorithm and documented the interpretation instead of adding unrequested inventory/position logic.
- **Time zones and DST.** Computing "next open" in UTC is wrong twice a year. Using luxon with the market timezone, plus a test across the US spring-forward boundary, handles it; the weekday must also be evaluated in market time (Friday 9 PM ET is already Saturday in UTC).
- **Exactly-once execution.** A polling scheduler plus an HTTP request can both touch the same order. The status flip to EXECUTING happens synchronously before any await, and overlapping scheduler ticks are skipped; both are covered by tests (including a concurrency test).
- **Getting `X-Response-Time` onto the response** before headers flush, rather than only logging it after.
- Keeping the config-driven decimal precision flowing through without leaking into validation concerns.

## 4. Changes and controls for a production environment
**Security**
- AuthN/AuthZ (OAuth2 client-credentials or signed API keys per partner via mTLS/JWT), scope orders to the calling partner, and enforce tenant isolation on history.
- Per-partner rate limits and quotas (the PoC has a per-IP limit), strict CORS, TLS everywhere. Request size limit (100 kB) and `helmet` headers are already in place.
- Secrets in a secret manager; dependency scanning (`npm audit`, Dependabot/Snyk), SAST, container image scanning.
- Audit log of every order request/response (immutable, PII-safe).

**Correctness / data**
- **Durable scheduling:** replace the in-process poller with a durable queue/delayed jobs (SQS/Kafka + scheduler, or a DB `SELECT ... FOR UPDATE SKIP LOCKED` worker) so multiple instances share work without double-executing; leader election if a single scheduler is kept.
- Real broker adapter behind `ExecutionGateway`: idempotent client order ids, partial fills, rejections, reconciliation, backoff with jitter (the PoC already uses exponential backoff without jitter), dead-letter queue and alerting for FAILED orders.
- Persistent store (PostgreSQL) with transactions, money as `NUMERIC`, migrations, backups.
- **Idempotency:** the PoC keeps `Idempotency-Key` entries in memory for 24h; production needs a shared store (Redis or a unique DB constraint) with a TTL.
- Real market-data source with staleness checks instead of fixed/partner-supplied prices; sanity bounds on partner prices.
- A maintained exchange calendar (holidays and early closes) instead of a manual list; richer states for partial fills.
- Fractional-share eligibility per symbol and per-account position checks for SELL (can't sell what isn't held).
- Cursor-based pagination for history.

**Operations**
- Structured JSON logging with correlation IDs (replace console), metrics (p50/p95/p99 latency, error rates) and tracing via OpenTelemetry; health/readiness probes.
- CI and a Dockerfile are included; add deploy pipelines, blue/green or canary deploys, autoscaling, graceful shutdown (already handles SIGTERM).
- Contract tests against the included `openapi.yaml`; API versioning (`/v1` already in place).
- Config via a validated config service/feature flags so decimal precision can be changed without a redeploy.

## 5. How did you use LLMs?
> **Edit this section to match what you actually did** – the evaluators will ask you to explain it, so keep only claims you can speak to.

I used Claude to accelerate the build and then reviewed the result:
- **Scaffolding and boilerplate:** generated the Express/TypeScript/vitest project setup and the layered folder structure from the brief.
- **Edge-case brainstorming:** used it to enumerate rounding and scheduling edge cases (thirds that don't sum to a cent, truncation vs rounding for BUY, Friday-night-in-ET vs Saturday-in-UTC, DST boundary), which became specific test cases in `tests/`.
- **Test generation:** drafted the parametrised validation tests (`it.each` for 13 invalid payloads) and a property-based test that checks the splitter on random portfolios; I checked the expected values by hand (e.g. $100 at a $30 price → 3.333 shares, $0.01 residual).
- **Bug found by running it:** the first scaffold step silently created a literal `{domain,repository,...}` directory because of shell brace expansion; spotted from the tool errors and fixed.
- **What I verified myself:** that the largest-remainder allocation sums exactly, that quantity is truncated, and the response-time header/log behaviour by running the server with `curl`.
