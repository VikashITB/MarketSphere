# MarketSphere

MarketSphere Phase 2 provides a PostgreSQL-backed marketplace foundation with a minimal Express API, secure customer authentication, rotating refresh sessions, and reusable role/ownership authorization middleware. It also contains the Phase 1 SQL migrations, transactional migration runner, repeatable synthetic seed data, and real PostgreSQL integration tests.

## Prerequisites

Install Node.js 20+ and PostgreSQL 15+. Create development and (preferably) isolated test databases, then copy `.env.example` to `.env` and set `DATABASE_URL`, `DATABASE_URL_TEST`, and a local `SEED_PASSWORD` of at least eight characters.

```powershell
Copy-Item .env.example .env
npm install --prefix apps/api
```

## Database commands

```powershell
npm run db:migrate
npm run db:seed
npm run db:setup
npm run db:test
npm run build
npm start
npm run web:dev
```

The API listens on port 3000 and the Next.js storefront listens on port 3001. The web app proxies `/api/*` to the API through `API_URL` (default `http://127.0.0.1:3000`), keeping browser requests and HttpOnly refresh cookies same-origin to the storefront. Install frontend dependencies with `npm install --prefix apps/web`; use `npm run web:build`, `npm run web:typecheck`, and `npm run web:test` for verification.

`db:setup` never drops or resets a database. Migrations are recorded in `schema_migrations` and run once, in filename order, transactionally. The seed uses synthetic accounts (`admin@marketsphere.test`, `seller1@marketsphere.test`, `seller2@marketsphere.test`, `customer@marketsphere.test`) and never logs the configured password.

## Architecture

PostgreSQL is authoritative. The schema has exactly 13 core business tables: users, sellers, products, skus, stock_ledger, reservations, carts, cart_items, orders, order_items, payments, returns, and commissions. Inventory stores physical `stock_on_hand` separately from `reserved_qty`; available inventory is their difference. Foreign keys, uniqueness, monetary/quantity checks, partial indexes for active carts/reservations, and idempotency keys protect replay-sensitive workflows. The API exposes catalog discovery, seller product/SKU management, transactional inventory adjustments, customer reservations, checkout/orders, signed local MOCK payments, returns, refunds, commissions, and deterministic recommendations. `pg`, parameterized SQL, strict TypeScript, Zod validation, bcrypt, dotenv, Express, and Jest are used without an ORM.

## Phase 8 storefront

Frontend routes are `/`, `/products`, `/products/:productId`, `/cart`, `/checkout`, `/orders`, `/orders/:orderId`, `/seller`, `/admin`, `/login`, and `/register`. The customer journey is product discovery → persistent PostgreSQL cart → server-side reservation → idempotent checkout → signed local MOCK payment simulation → order tracking. Seller and admin pages use existing ownership-protected APIs; frontend role navigation is not security enforcement.

The local MOCK browser action is `POST /payments/mock/simulate`, available only outside production to authenticated customers. The API creates and signs the event with `MOCK_PAYMENT_WEBHOOK_SECRET`, then posts it to `/webhooks/payments/mock`; the secret never reaches the browser. CLI simulation remains available with `npm --prefix apps/api run payment:mock -- <order-id> succeeded <amount> INR`.
