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

## Final status

All Phase 5 acceptance checks passed. Returns, refunds, commissions, FastAPI, and frontend work were not added. The local `.env` remains ignored and no secrets are staged.
