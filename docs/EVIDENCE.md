# Phase 1 Evidence

## Scope

Phase 1 PostgreSQL foundation verification only. No Phase 2 work was added.

## Database connection verification

Verified on 2026-12-04 using Docker/PostgreSQL commands:

- Container `marketsphere-postgres`: running and healthy (`postgres:16`).
- Port mapping: `0.0.0.0:5434->5432`.
- `pg_isready`: `127.0.0.1:5432 - accepting connections` inside the container.
- `marketsphere_dev` and `marketsphere_test`: both exist.
- Credentials are stored only in the ignored root `.env`; passwords were not printed or committed.

## Commands and results

Run from the repository root:

```text
npm.cmd run db:migrate
Applied migration 001_initial_schema.sql

npm.cmd run db:seed
Seed completed with synthetic records. Passwords are not logged.

npm.cmd run db:seed
Seed completed with synthetic records. Passwords are not logged.

$env:NODE_ENV='test'; npm.cmd run db:migrate
Applied migration 001_initial_schema.sql

$env:NODE_ENV='test'; npm.cmd run db:test
PASS tests/database.test.ts
Test Suites: 1 passed, 1 total
Tests:       4 passed, 4 total

npm.cmd run db:migrate
# no output: existing migration was correctly skipped

npm.cmd run build
tsc -p tsconfig.json
```

The test suite verified:

- all 13 required tables;
- migration repeatability;
- seed repeatability and valid foreign keys;
- non-negative stock and reserved quantities;
- reserved quantity cannot exceed stock;
- SKU uniqueness;
- stock-ledger idempotency-key uniqueness;
- payment provider-event uniqueness;
- quantity, money, and foreign-key constraints.

## Development database inspection

Direct SQL inspection of `marketsphere_dev` reported:

- 13 core tables: `cart_items, carts, commissions, order_items, orders, payments, products, reservations, returns, sellers, skus, stock_ledger, users`.
- 22 foreign-key constraints.
- 28 check constraints.
- Required partial/unique indexes: `carts_one_active_per_customer` and `payments_provider_event_id_uq`.
- Seeded counts: 4 users, 2 sellers, 3 products, 4 SKUs, 4 stock-ledger rows, 1 cart, 2 cart items.

## Files changed or created

- `.env` — local development/test connection settings and synthetic seed password; ignored and not staged.
- `apps/api/src/config/env.ts` — loads the existing root `.env` consistently when scripts run through `npm --prefix apps/api`.
- `docs/EVIDENCE.md` — this record of actual verification commands and results.

The existing migration, runner, seed, tests, package scripts, and `.env.example` were reused.

## Phase 2 implementation and verification

Implemented:

- `POST /auth/register` — always creates a `customer`, returns a short-lived access token, and sets an HttpOnly refresh cookie.
- `POST /auth/login` — bcrypt verification with inactive-account rejection.
- `POST /auth/refresh` — rotating hashed refresh sessions with expiration checks and family revocation on reuse.
- `POST /auth/logout` — revokes the refresh session and clears the cookie.
- `GET /auth/me` — loads the current active account from PostgreSQL.
- `GET /health` — health response.
- `GET /admin/check` — protected role demonstration route.

Reusable middleware covers request IDs, Zod validation, authentication, exact role checks, seller ownership, customer-order ownership, safe 404s, and centralized safe errors. Access-token claims do not determine authorization; current role and account status are loaded from PostgreSQL.

Actual Phase 2 verification:

```text
npm.cmd run db:migrate
Applied migration 002_refresh_sessions.sql

$env:NODE_ENV='test'; npm.cmd run db:test
Test Suites: 2 passed, 2 total
Tests:       14 passed, 14 total

npm.cmd run build
tsc -p tsconfig.json
```

The tests cover registration, duplicate email, role escalation prevention, bcrypt login, invalid/wrong/expired access tokens, refresh rotation, refresh reuse family revocation, logout, inactive accounts, admin role enforcement, seller/customer ownership 404s, request IDs, Zod 400 responses, safe errors, and all Phase 1 regression tests.

## Phase 3 catalog and inventory

Implemented endpoints:

```text
GET    /products?search=...&category=...&page=1&limit=20
GET    /products/:productId
GET    /seller/products
POST   /seller/products
GET    /seller/products/:productId
PATCH  /seller/products/:productId
POST   /seller/products/:productId/skus
PATCH  /seller/skus/:skuId
POST   /seller/skus/:skuId/inventory-adjustments
```

Seller identity is resolved from the authenticated user and the `sellers` table. Foreign products and SKUs return safe 404 responses. Inactive seller accounts cannot manage catalog or inventory. Public discovery returns active products only, seller display information, SKU pricing, stock, reserved, and available quantities, with search, category filtering, and bounded pagination.

Inventory adjustments insert the stock-ledger row and perform an atomic conditional SKU stock update in one PostgreSQL transaction. The update requires resulting stock to be non-negative and no lower than `reserved_qty`. `Idempotency-Key` is unique in the existing `stock_ledger` table; replaying the same key and payload returns the existing balance without a second stock change, while a conflicting payload returns 409.

Actual Phase 3 verification:

```text
$env:NODE_ENV='test'; npm.cmd run db:test
Test Suites: 3 passed, 3 total
Tests:       27 passed, 27 total

npm.cmd run build
tsc -p tsconfig.json
```

The catalog suite verifies active discovery, search, category filtering, pagination, hidden inactive products, product detail/SKUs, seller CRUD ownership, SKU ownership, inventory additions/reductions, negative/reserved-stock rejection, idempotency, invalid input, and inactive-seller rejection. Phase 1 and Phase 2 regression suites also pass.

Known limitations: reservations, carts, checkout, payments, order workflows, frontend, rate limiting, and background jobs remain future phases.

## Phase 5 checkout, orders, and MOCK payments

Implemented endpoints:

```text
POST  /checkout
GET   /orders
GET   /orders/:orderId
GET   /seller/orders
GET   /admin/orders
PATCH /admin/orders/:orderId/status
POST  /webhooks/payments/mock
```

Checkout accepts customer-owned reservation IDs and an `Idempotency-Key`. It locks and validates reservations inside a transaction, snapshots product/SKU/seller/commission data into `order_items`, calculates totals from PostgreSQL prices, links reservations to one pending order, and preserves reserved inventory until payment succeeds or the order is cancelled/expired. Same-key/same-payload checkout returns the existing order; a different payload returns 409.

The order state machine allows `pending -> paid` only through verified payment success, `pending -> cancelled`, `paid -> shipped`, and `shipped -> delivered`. Customers see only their orders, sellers see only their own order items, and admins can view orders and manage fulfillment transitions. Returned status remains reserved for Phase 6.

The payment integration is explicitly MOCK-only. `POST /webhooks/payments/mock` verifies an HMAC-SHA256 signature using `MOCK_PAYMENT_WEBHOOK_SECRET` and a timing-safe comparison, validates event fields, deduplicates by the existing `payments.provider_event_id` uniqueness constraint, verifies amount/currency against the order, and performs payment state, reservation consumption, physical stock reduction, and sale-ledger writes transactionally. Success consumes reservations and changes the order to paid; failure cancels the pending order and releases reservations. The webhook never creates orders.

Local MOCK simulation:

```text
npm.cmd --prefix apps/api run payment:mock -- <order-id> succeeded <amount> INR
npm.cmd --prefix apps/api run payment:mock -- <order-id> failed <amount> INR
```

Actual Phase 5 verification:

```text
npm.cmd run build
tsc -p tsconfig.json

$env:NODE_ENV='test'; npm.cmd --prefix apps/api test
Test Suites: 5 passed, 5 total
Tests:       46 passed, 46 total
```

The critical duplicate-webhook test delivered the same valid success event five times concurrently. Exactly one payment record, one sale movement, one inventory consumption, and one paid order resulted. Invalid signatures caused no database changes. Phase 1–4 regression tests, including the 20-concurrent-reservation test, also passed.

Known limitations: the payment provider is mocked, there is no real gateway or asynchronous external delivery, returns/refunds/commissions remain future phases, and no frontend or production deployment is included.

## Phase 6 returns, MOCK refunds, and commissions

Implemented endpoints:

```text
POST /returns
GET  /returns
GET  /returns/:returnId
GET  /admin/returns
POST /admin/returns/:returnId/approve
POST /admin/returns/:returnId/reject
POST /commission/calculate       (FastAPI service)
```

Customers can request partial returns only for their own paid or delivered order items. Quantities and refund amounts are server-derived, remaining refundable quantity is enforced transactionally, and idempotency keys prevent duplicate return requests. Admin approval creates a MOCK refund exactly once; rejection creates no refund. Foreign resources return safe 404 responses.

The `004_refunds.sql` migration adds the minimal `refunds` table with unique `return_id`, `idempotency_key`, and `provider_refund_id` constraints. Refund processing locks the return/order item, derives the amount from the order-item price snapshot, records one MOCK refund, proportionally reverses the commission, and marks the return refunded. Full returns mark the order returned; partial returns do not. Returned inventory is intentionally not restocked because warehouse inspection is outside this phase.

Commission calculation uses the `order_items.commission_rate` snapshot:

```text
gross_amount       = unit_price * quantity
commission_amount  = gross_amount * commission_rate
```

The FastAPI service uses Pydantic Decimal validation and deterministic half-up rounding. Express calls it with a short timeout and uses a deterministic local fallback when unavailable. The database remains authoritative. No real payment/refund provider is contacted.

Actual Phase 6 verification:

```text
python -m pytest services/commission-api -q
5 passed in 0.56s

npm.cmd run build
tsc -p tsconfig.json

$env:NODE_ENV='test'; npm.cmd --prefix apps/api test
Test Suites: 6 passed, 6 total
Tests:       52 passed, 52 total
```

The critical refund test sent five concurrent approvals for the same return. Exactly one refund record and one financial reversal were created; all duplicate approvals returned the same refund. Commission reversal and no-restock behavior were verified. Existing 20-parallel-reservation and five-duplicate-payment-webhook regressions also passed.

Known limitations: refunds and payments are MOCK-only, there is no external provider settlement, no warehouse inspection or automatic restocking, and recommendations, FastAPI analytics expansion, frontend, and production deployment remain future work.

## Phase 7 product recommendations

The existing FastAPI application now also exposes:

```text
POST /recommendations
```

The endpoint accepts purchase history, candidate products, availability, popularity counts, and a maximum result count. With history it uses deterministic category affinity plus popularity ranking and excludes already purchased products. Without history it uses popular-item fallback. When all popularity counts are zero it explicitly returns a cold-start catalog fallback and does not claim that products are popular. Every recommendation includes a score and explanation.

Express exposes:

```text
GET /recommendations?limit=10
```

Customer history is loaded from the authenticated account’s paid, shipped, or delivered orders. Client-supplied customer IDs are ignored. Candidate products come from active, available PostgreSQL inventory and popularity comes from order-item quantities. Express calls FastAPI with a short timeout and uses a deterministic database ranking fallback for timeout or service errors. PostgreSQL remains the source of truth.

Actual Phase 7 verification:

```text
python -m pytest services/commission-api -q
8 passed in 0.51s

npm.cmd run build
tsc -p tsconfig.json

$env:NODE_ENV='test'; npm.cmd --prefix apps/api test
Test Suites: 7 passed, 7 total
Tests:       56 passed, 56 total
Time:        15.792 s
```

The commission endpoint and timeout fallback regression remain covered. Recommendations are deterministic, data-driven ranking logic, not machine-learning or AI recommendations.

Known limitations: recommendation ranking is intentionally simple, FastAPI is an optional local service with database fallback, and no frontend, cloud deployment, or background recommendation model was added.

## Phase 4 inventory reservations

Implemented endpoints:

```text
POST /checkout/reservations
GET  /reservations
GET  /reservations/:reservationId
POST /reservations/:reservationId/cancel
```

Only authenticated customers can use these endpoints. Customer identity is taken from the access token and PostgreSQL account; foreign reservations return 404. Reservation creation requires a positive quantity and `Idempotency-Key`, accepts only active products/eligible SKUs, and returns the reservation status, quantity, and expiry timestamp.

Reservation creation runs in one transaction. It first inserts the idempotent reservation record, then uses the conditional update `stock_on_hand - reserved_qty >= quantity` to increment `reserved_qty`, and finally writes a `reservation` ledger movement. Any failure rolls back all three effects. Concurrent requests therefore serialize on the SKU row without application-level locks.

Cancellation and expiry use `SELECT ... FOR UPDATE` reservation locks, decrement `reserved_qty` transactionally, write one `reservation_release` movement, and transition the reservation exactly once. The expiry worker uses PostgreSQL `FOR UPDATE SKIP LOCKED` batches and runs inside the API process with a controlled interval and graceful shutdown. Redis/BullMQ are intentionally skipped because PostgreSQL-backed expiry processing is sufficient for this project scope.

Actual Phase 4 verification:

```text
npm.cmd run db:migrate
Applied migration 003_reservation_movements.sql

npm.cmd run build
tsc -p tsconfig.json

$env:NODE_ENV='test'; npm.cmd --prefix apps/api test
Test Suites: 4 passed, 4 total
Tests:       36 passed, 36 total
```

The critical parallel test sent 20 simultaneous authenticated checkout requests for one SKU with one available unit. Result: exactly 1 request returned 201, 19 returned 409 insufficient-stock conflicts, exactly 1 active reservation existed, exactly 1 reservation ledger movement existed, `reserved_qty = 1`, `stock_on_hand = 1`, and available inventory was 0.

Additional coverage verifies normal reservations, insufficient stock, duplicate and conflicting idempotency keys, concurrent duplicate requests, expiry and repeated worker execution, ownership-safe reads/cancellation, exact-once cancellation release, rollback on failed reservation, invalid quantities, reservation availability bounds, and Phase 3 inventory-adjustment compatibility.

## Phase 8 marketplace frontend

The existing repository had no web application, so `apps/web` now contains a strict TypeScript Next.js App Router storefront with Tailwind, TanStack Query, React Hook Form, Zod validation, and Lucide icons. Routes are `/`, `/products`, `/products/:productId`, `/cart`, `/checkout`, `/orders`, `/orders/:orderId`, `/seller`, `/admin`, `/login`, and `/register`.

The customer flow uses real API contracts: public product listing/detail, authenticated persistent cart, `POST /checkout/reservations`, `POST /checkout` with an idempotency key, and order tracking. `POST /payments/mock/simulate` is a local-only authenticated demo action. In the Phase 9 Compose stack, the API sends the order-derived amount to the internal payment-mock service, which signs the event with the private webhook secret and sends it to the existing HMAC-verified webhook. No secret is exposed to the browser and no frontend code marks orders paid.

Because no cart API existed, the minimum PostgreSQL-backed API was added:

```text
GET    /cart
POST   /cart/items
PATCH  /cart/items/:itemId
DELETE /cart/items/:itemId
```

It validates active products/SKUs, availability, ownership, duplicate SKU consolidation, and server-derived totals without reserving stock when items are added. Seller and admin screens use the existing seller catalog/inventory, seller order, admin order, return, and fulfillment APIs. Frontend role navigation is convenience only; Express remains authoritative.

Actual Phase 8 verification:

```text
npm.cmd run web:typecheck
tsc --noEmit

npm.cmd run web:test
Test Suites: 1 passed, 1 total
Tests:       1 passed, 1 total

npm.cmd run web:build
Next.js 14.2.35
Compiled successfully
Generating static pages (12/12)

$env:NODE_ENV='test'; npm.cmd --prefix apps/api test
Test Suites: 8 passed, 8 total
Tests:       60 passed, 60 total
Time:        19.74 s
```

The production web build generated all 12 routes. The component test verifies storefront product card price, seller, and availability presentation. Backend regressions include four real PostgreSQL cart integration tests. The API and web are started separately with `npm start` and `npm run web:dev`; the Next rewrite uses `API_URL` and defaults to `http://127.0.0.1:3000`. ESLint is not configured in the existing repository; `next lint` therefore opens its first-run interactive configuration prompt and was not used as a passing check.

Known limitations: images are intentionally represented by lightweight product visuals, the MOCK payment simulator is local development only, and seller/admin summaries are derived from available list endpoints rather than dedicated analytics APIs. No cloud deployment or real payment provider was added.

## Phase 9 Docker Compose, CI, and dependency security

The root Compose configuration contains PostgreSQL 16, Express API, Next.js storefront, FastAPI analytics, and the separate explicitly **MOCK** payment signer. The API waits for PostgreSQL and analytics health, then executes the existing transactional migrations and optional development seed before serving. The frontend waits for API and payment-mock health. All five services have healthchecks and restart policies. The API, web, analytics, and payment-mock runtime images use non-root users.

Network and persistence boundaries:

- Internal `database` network: only PostgreSQL and API. PostgreSQL has no published port.
- Separate internal `frontend`, `analytics`, and `payment` networks grant the API-to-web proxy, API-to-FastAPI, and API-to-payment-mock paths respectively.
- `edge` bridge: only API and web; their host ports are bound to loopback. Analytics/payment-mock are not host-published.
- Persistent volume `marketsphere_compose_pgdata`, resolved by Docker to `marketsphere_marketsphere_compose_pgdata`. This is separate from the protected `marketsphere_pgdata` mounted by `marketsphere-postgres` on port 5434. No `down -v` or database reset was used.
- `.env` and nested env files are excluded from Docker build contexts; Compose credentials are required environment variables with no committed default secrets.

Actual Compose and image results (2026-12-04):

```text
docker compose config --quiet
valid

docker compose pull postgres
Image postgres:16 Pulled

docker compose build --parallel
Image marketsphere-api Built
Image marketsphere-web Built
Image marketsphere-analytics Built
Image marketsphere-payment-mock Built

docker compose up --build -d
All five services started; final status reported healthy for postgres, api, web, analytics, and payment-mock.
```

The first startup attempt found an omitted FastAPI pin in the new requirements; that dependency was added and the analytics image rebuilt. The first API startup also caught a CRLF shell-entrypoint issue; the Dockerfile now normalizes the script before execution. The final stack and healthchecks passed after both corrections.

Host checks used actual configured ports 3100 (API) and 3101 (web), bound to `127.0.0.1`; `.env.example` defaults are 3200 and 3201:

```text
API /health: {"status":"ok"}
API /products: 3 seeded products from the Compose PostgreSQL database
Analytics /health: HTTP 200 {"status":"ok","service":"analytics"}
Payment mock /health: HTTP 200 {"status":"ok","mock":true}
Storefront: HTTP 200
Storefront /api/products proxy: HTTP 200, 3 products
API-to-analytics and API-to-payment-mock health requests: HTTP 200
Payment-mock-to-API health connectivity: HTTP 200
Web container could not resolve/reach payment-mock or PostgreSQL
PostgreSQL pg_isready: accepting connections
Protected marketsphere-postgres: remained running and healthy on port 5434
Compose PostgreSQL: healthy, no host port mapping
```

Migrations were run twice inside the API container and returned successfully. The Compose database retained four migration records, four synthetic seed users, and four seed SKUs. Restarting the API repeated startup initialization and remained healthy with the same counts, demonstrating migration/seed idempotence.

An actual seeded-customer purchase was completed through the running local stack:

```text
login=success
cart items=2
reservation=created
checkout=created
signed MOCK payment webhook=success
final order status=paid
total=1598.00 INR
```

The API forwarded the simulation to the internal payment-mock service; the order being paid confirms the signer-to-webhook HMAC flow. This was an exercised successful customer purchase, not a claim about a real payment provider.

Actual tests and dependency audits:

```text
API npm run build: passed (TypeScript)
API npm run test:database: 1 suite passed, 4 tests passed
API npm test: 8 suites passed, 60 tests passed
Frontend clean npm ci: passed (476 packages audited)
Frontend typecheck: passed
Frontend Jest: 1 suite passed, 1 test passed
Next.js 16.5.0 production build: passed; 11 routes generated
FastAPI pytest: 9 passed
Docker Next.js production build: compiled successfully
npm audit apps/api: 0 vulnerabilities
npm audit apps/web: 0 vulnerabilities
npm audit services/payment-mock: 0 vulnerabilities
```

The initial API audit had two high and one critical finding: `zod` high, and vulnerable `tar`/`@mapbox/node-pre-gyp` transitives from `bcrypt`. The frontend audit showed vulnerable Next.js, PostCSS, and Zod. Updated API bcrypt to 6.0.0 (removing the vulnerable pre-gyp/tar chain), Zod to 4.6.7, Next.js to 16.5.0, PostCSS to 8.5.23, and the React Hook Form Zod resolver to 5.2.2. The Zod v4 UUID validation difference was handled with its less restrictive GUID validator to preserve existing API behavior; the full API regression suite passed afterward. Post-update `npm audit` reported zero vulnerabilities in all three Node projects. npm deprecation notices remain for some test-only transitive packages; they were not reported as audit vulnerabilities.

`services/commission-api/requirements.txt` now pins the Python runtime and test dependency set. ESLint remains unconfigured, so it was not run; GitHub Actions has read-only API, frontend, analytics, and Docker jobs on pull requests and pushes to `main`, but a hosted Actions run was not triggered locally. The web build emits the upstream Next.js warning that React 18 is deprecated in Next.js 16 and will be removed in Next.js 17; the current locked React 18 app passes typecheck, tests, and production build. No cloud deployment, image publishing, real payment provider, Redis, or BullMQ was added.

The ignored local `.env` contains Compose-only generated credentials; it was not staged. The protected host PostgreSQL database `marketsphere_dev` was not reset or modified.

## Final status

Phase 8 and Phase 9 implementation and the listed local checks are complete. No cloud deployment was performed.

## Phase 10 final assessment evidence

This section is the submission-readiness record for the implementation at commit `95af791` plus the Phase 10 documentation/test artifacts. Results below distinguish executable local evidence from planned or unavailable hosted evidence.

### Architecture

```mermaid
flowchart LR
  browser[Browser] --> web[Next.js storefront]
  web -->|edge/frontend network| api[Express API]
  api -->|database network| db[(PostgreSQL 16)]
  api -->|analytics network| fastapi[FastAPI commission/recommendation service]
  api -->|payment network| mock[MOCK payment signer]
  mock -->|signed HMAC callback| api
  subgraph compose[Docker Compose]
    web
    api
    db
    fastapi
    mock
  end
```

PostgreSQL is not host-published. Only the API and storefront are bound to loopback host ports. FastAPI and the payment signer are explicit local services; neither represents a real third-party provider.

### Entity relationships

```mermaid
erDiagram
  USERS ||--o| SELLERS : owns
  USERS ||--o{ REFRESH_SESSIONS : has
  SELLERS ||--o{ PRODUCTS : lists
  PRODUCTS ||--o{ SKUS : contains
  SKUS ||--o{ STOCK_LEDGER : records
  USERS ||--o{ RESERVATIONS : creates
  SKUS ||--o{ RESERVATIONS : reserved
  USERS ||--o| CARTS : owns
  CARTS ||--o{ CART_ITEMS : contains
  SKUS ||--o{ CART_ITEMS : selected
  USERS ||--o{ ORDERS : places
  ORDERS ||--o{ ORDER_ITEMS : contains
  PRODUCTS ||--o{ ORDER_ITEMS : snapshots
  SKUS ||--o{ ORDER_ITEMS : snapshots
  SELLERS ||--o{ ORDER_ITEMS : fulfills
  ORDERS ||--o{ PAYMENTS : has
  ORDER_ITEMS ||--o{ RETURNS : requested_for
  RETURNS ||--o| REFUNDS : produces
  ORDER_ITEMS ||--o| COMMISSIONS : calculates
  SELLERS ||--o{ COMMISSIONS : receives
```

The names are taken from migrations `001_initial_schema.sql`, `002_refresh_sessions.sql`, and `004_refunds.sql`; `reservations.order_id` links reservations to orders after checkout.

### Customer purchase journey

```mermaid
sequenceDiagram
  participant B as Browser
  participant W as Next.js
  participant E as Express
  participant P as PostgreSQL
  participant R as Reservation engine
  participant O as Order service
  participant M as MOCK signer
  B->>W: Browse, login, add cart item
  W->>E: API proxy requests
  E->>P: Read cart/product data
  B->>W: Reserve and create order
  W->>E: POST reservation then checkout
  E->>R: Atomic conditional stock reservation
  R->>P: Transaction and reservation ledger
  E->>O: Create pending order
  B->>W: Simulate MOCK payment
  W->>E: POST /payments/mock/simulate
  E->>M: Send order-derived amount
  M->>E: HMAC-signed payment webhook
  E->>P: Deduplicate, verify amount, consume stock, mark paid
  E-->>B: Order status paid
```

### Incident simulations and RCA

| Incident | Evidence and result | Root cause / prevention | Limitation |
|---|---|---|---|
| A. Inventory overselling | `apps/api/tests/reservation.test.ts`: 20 concurrent checkout attempts; exactly one reservation succeeds. | Conditional `stock_on_hand - reserved_qty >= quantity` update inside a PostgreSQL transaction serializes on the SKU row. | Synthetic database test, not a production load test. |
| B. Duplicate payment event | `apps/api/tests/order-payment.test.ts`: five concurrent identical signed webhooks; one payment, sale movement, stock consumption, and paid order. | Unique `payments.provider_event_id` plus transaction handling makes replay harmless. | Provider delivery is MOCK-only. |
| C. Duplicate refund | `apps/api/tests/returns-commission.test.ts`: concurrent admin approvals; one refund and one commission reversal. | Return row/payment locks, unique `refund.return_id`, and idempotent service path. | Refund provider is MOCK-only and returned goods are not restocked. |
| D. Payment/order mismatch | `order-payment.test.ts`: invalid signature, amount mismatch, currency mismatch, unknown event, and late event tests reject without incorrect state changes. | HMAC verification and order amount/currency validation occur before transactional effects. | No external gateway contract test. |
| E. Catalog/search performance | `catalog.test.ts` covers search, category filtering, pagination, and inactive-product exclusion. Indexes include `products_status_category_idx` and `products_seller_idx`. | Parameterized SQL plus targeted PostgreSQL indexes. | No meaningful EXPLAIN ANALYZE benchmark was recorded; no invented latency claim is made. |
| F. Shipping callback | No test claimed. | Shipping provider callback is not implemented. | Known limitation; order fulfillment is admin state transition only. |

### Assessment matrix

| Assessment | Status | Implementation / tests | Known limitation |
|---|---|---|---|
| 01 Storefront and seller UI | Implemented | `apps/web/app`, `apps/web/components`; Jest product-card test; Playwright Phase 10 test | UI is local-only; no visual regression suite. |
| 02 Commerce backend APIs | Implemented | `apps/api/src`; all Jest/Supertest suites | No public production deployment. |
| 03 Commerce database model | Implemented | `apps/api/src/db/migrations`; `database.test.ts` | PostgreSQL only. |
| 04 Marketplace security | Implemented | Auth, role/ownership tests, HMAC webhook tests | No rate limiting or external secret manager. |
| 05 Python pricing/feed engine | Partial | FastAPI commission calculation in `services/commission-api/main.py`; pytest | No separate feed engine or batch pipeline. |
| 06 FastAPI recommendation service | Implemented | `/recommendations`; recommendation pytest/Jest fallback tests | Deterministic ranking, not ML; optional service with DB fallback. |
| 07 Inventory reservation engine | Implemented | Reservation transaction/expiry tests including 20-way concurrency | PostgreSQL worker, not Redis/BullMQ. |
| 08 Third-party integrations | Mock | `services/payment-mock`, signed webhook and refund tests | No real payment, refund, shipping, email, or object storage provider. |
| 09 Docker marketplace environment | Implemented | `docker-compose.yml`, compose config/build/health evidence | Local Compose only. |
| 10 Git collaboration and reviews | Partial | Commit history and repository docs | No hosted PR/review evidence was available in this run. |
| 11 CI/CD | Partial | `.github/workflows/ci.yml` validates API, web, FastAPI, Docker on PR/main | Hosted Actions execution was not triggered/verified locally; no deployment job. |
| 12 Commerce test suite | Implemented | Jest/Supertest, database integration, frontend Jest, pytest, Playwright | Coverage percentage was not generated. |
| 13 API documentation | Implemented | `docs/openapi.yaml`, Postman collection | Contract is hand-maintained and should be reviewed when routes change. |
| 14 Deployment | Not done | No cloud manifests or hosted URL | Deliberately out of scope for Phase 10. |
| 15 Incident simulation | Implemented | Reservation, duplicate webhook/refund, mismatch regression tests and this RCA | Shipping callback is explicitly not implemented. |

Warehouse and support roles remain intentionally out of scope. Recommendations have a simple deterministic fallback. No claim is made for full test coverage, real payment/refunds, hosted CI success, cloud deployment, shipping, email, or object storage.

### Phase 10 verification record

The following commands were run locally. A failure remains a failure and was not hidden by weakening assertions:

```text
npm --prefix apps/api test
npm --prefix apps/api run test:database
npm --prefix apps/api run build
npm --prefix apps/web run typecheck
npm --prefix apps/web test
npm --prefix apps/web run build
python -m pytest services/commission-api -q
docker compose config --quiet
docker compose build --parallel
npm --prefix apps/web run e2e
```

Observed results:

- OpenAPI YAML and Postman JSON parsed successfully.
- API: 8 suites and 60 tests passed; database integration: 1 suite and 4 tests passed; TypeScript build passed.
- Frontend: typecheck passed; Jest 1 suite/1 test passed; Next production build passed with the existing React 18 deprecation warning.
- FastAPI: 9 tests passed.
- Playwright: both tests passed. The purchase journey returned 200 product/catalog responses, 200 login, 200 refresh after navigation, 201 cart/reservation/checkout responses, 200 MOCK payment simulation, and a paid order detail. The ownership test also passed.
- Root cause fixed: the API issued the HttpOnly refresh cookie with `Path=/auth`, but the browser-visible Next proxy path is `/api/auth/refresh`; after navigation the cookie was not sent, access-token memory was lost, and protected queries stayed in their loading/error state. The cookie path is now `/`. Production verification also required rebuilding Next with its build-time `API_URL`; the proxy target is not runtime-configurable through `next.config.mjs` rewrites.
- Docker Compose validation/build could not be rerun in this environment because access to the local Docker named pipe was denied (`permission denied while trying to connect to the docker API`). Docker context was `default`; `docker info` and `docker compose ps` both failed at the daemon socket. Existing Phase 9 Compose evidence remains unchanged; no hosted run was claimed.
- `npm audit` could not query the registry in this environment. Existing Phase 9 audit results are preserved, but no new audit result is claimed here.

The Playwright suite uses the real storefront, synthetic seeded account, backend role/ownership checks, and the labelled MOCK payment action. It requires a running stack and `SEED_PASSWORD`; it does not bypass backend validation. The passing verification used isolated local API, web, and payment-mock processes backed by the existing PostgreSQL development database; no database reset or volume deletion was performed.
