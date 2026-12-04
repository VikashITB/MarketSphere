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

## Final status

All Phase 3 acceptance checks passed. No cart, checkout, reservation, payment, order, or frontend work was added. The local `.env` remains ignored and no secrets are staged.
