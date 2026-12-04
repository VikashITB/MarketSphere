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

## Final status

All Phase 1 acceptance checks passed. No remaining blockers. No commit was created yet.
