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
| Return a SCHEDULED scheduling recommendation | Execute or queue a trade | The assignment asks when to execute, not actual broker execution |
| Bounded in-memory Idempotency-Key | None | Prevents duplicate POST submissions within one process |

## 2. What assumptions did you make?
- `weight` is a **percentage** (60 = 60%) and must sum to **exactly** 100. I chose strictness over silently normalising so a partner bug doesn't turn into a wrong trade.
- `amount` is in USD with at most 2 decimals. For SELL, `amount` is the dollar value to liquidate (not a share count).
- Quantities are **truncated**, not rounded, so we never spend/sell more than requested; the residual is surfaced as `summary.unallocated` rather than hidden.
- Cent allocations use the largest-remainder method so they always sum to the total.
- `executeAt` is computed at creation: open → current eligible instant; before open → today's open; after close, weekend, or holiday → the next trading-day open.
- Every created order remains `SCHEDULED`. The application does not execute trades, generate fills, retry broker calls, run an execution worker, or provide cancellation.
- Market hours are 09:30–16:00 US Eastern, Mon–Fri. Exchange holidays are configurable (`MARKET_HOLIDAYS`); early closes are not modelled and there is no built-in holiday calendar.
- Partner prices must be positive, have at most 6 decimal places, and refer to a symbol in the portfolio; unknown symbols are rejected. Holding symbols are normalised to upper case and must be unique.
- History is global to the running process; there's no partner/user identity in the PoC.
- Currency is USD only.

## 3. What challenges did you face?
- **Rounding correctness.** `100 × 33.33%` ×3 leaves a cent unaccounted for with naive rounding, and `0.1 + 0.2`-style float drift is real. Solved with decimal arithmetic plus largest-remainder allocation, with tests for both.
- **Ambiguous BUY/SELL semantics.** Chose a single symmetric sizing algorithm and documented the interpretation instead of adding unrequested inventory/position logic.
- **Time zones and DST.** Computing "next open" in UTC is wrong twice a year. Using luxon with the market timezone, plus a test across the US spring-forward boundary, handles it; the weekday must also be evaluated in market time (Friday 9 PM ET is already Saturday in UTC).
- **Removing false execution guarantees.** The earlier implementation suggested broker execution and had a real concurrent-claim issue. It was removed; the API now only calculates allocations and scheduling recommendations.
- **Getting `X-Response-Time` onto the response** before headers flush, rather than only logging it after.
- Keeping the config-driven decimal precision flowing through without leaking into validation concerns.

## 4. Changes and controls for a production environment
**Security**
- AuthN/AuthZ (OAuth2 client-credentials or signed API keys per partner via mTLS/JWT), scope orders to the calling partner, and enforce tenant isolation on history.
- Per-partner rate limits and quotas (the PoC has a per-IP limit), strict CORS, TLS everywhere. Request size limit (100 kB) and `helmet` headers are already in place.
- Secrets in a secret manager; dependency scanning (`npm audit`, Dependabot/Snyk), SAST, container image scanning.
- Audit log of every order request/response (immutable, PII-safe).

**Correctness / data**
- **Durable scheduling and execution:** only after the service assumes trade-execution responsibility, use a durable queue or database-backed worker with atomic claims, broker reconciliation and dead-letter handling.
- Real broker adapter: idempotent client order ids, partial fills, rejections, reconciliation and alerting. These are future production possibilities, not implemented features.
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

I used Copilot in VS Code to inspect specific behavior in the order-splitting path and to check it against the API contract. For example, we found that numeric strings such as `"100.000"` lost their original precision during conversion, and added a regression test for that case. I also used it to examine cent rounding in estimated amounts and to cover the case where a small order would otherwise be saved despite producing no shares.

For this review, I asked it to trace how supplied price keys are handled and found that an unknown ticker could be ignored. I changed the splitter to reject prices for symbols outside the portfolio and added an API regression test for the typo case. I reviewed the resulting changes and ran the test suite, typecheck, lint, and formatting checks locally.
