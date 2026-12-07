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

The local MOCK browser action is `POST /payments/mock/simulate`, available only outside production to authenticated customers. The API sends the order-derived amount to the internal payment-mock service, which signs the event with `MOCK_PAYMENT_WEBHOOK_SECRET` and posts it to `/webhooks/payments/mock`; the secret never reaches the browser. CLI simulation remains available with `npm --prefix apps/api run payment:mock -- <order-id> succeeded <amount> INR`.

## Phase 9: local Docker Compose and CI

The root `docker-compose.yml` runs the existing Express API, Next.js storefront, FastAPI analytics/commission service, and a separate **MOCK** payment signer alongside PostgreSQL 16. The API applies the existing transactional migrations before it listens. Local synthetic seed data is enabled by `SEED_DEVELOPMENT_DATA=true`; the seed is repeatable and is not run by CI or a production configuration.

### Prepare and start locally

Copy `.env.example` to `.env` only if you do not already have a local `.env`. Otherwise, preserve it and fill in the Compose settings shown in `.env.example`. Set non-placeholder values for `POSTGRES_PASSWORD`, `SEED_PASSWORD`, `JWT_ACCESS_SECRET` (at least 32 characters), and `MOCK_PAYMENT_WEBHOOK_SECRET` (at least 16 characters). Use a URL-safe PostgreSQL password because it is included in the API's `DATABASE_URL`. Keep `.env` private and untracked.

```powershell
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
# Edit .env and replace the local-only placeholder credentials before starting.
docker compose up --build
```

The default storefront is [http://localhost:3201](http://localhost:3201) and the API is [http://localhost:3200](http://localhost:3200). Change `WEB_HOST_PORT` and `API_HOST_PORT` in `.env` to avoid local port conflicts. Only these two ports are published, bound to loopback; analytics, the payment mock, and PostgreSQL have no host port mapping.

Verify startup with:

```powershell
docker compose ps
Invoke-RestMethod http://localhost:3200/health
Invoke-RestMethod http://localhost:3200/products
Invoke-WebRequest http://localhost:3201
docker compose exec -T analytics python -c "import urllib.request; print(urllib.request.urlopen('http://localhost:8000/health').read().decode())"
docker compose exec -T payment-mock node -e "fetch('http://localhost:3002/health').then(async r => { console.log(await r.text()); if (!r.ok) process.exitCode = 1; }).catch(e => { console.error(e); process.exitCode = 1; })"
```

All five services should report `healthy` in `docker compose ps`. The public product listing reads seeded PostgreSQL data through the API. Sign in at `/login` with `admin@marketsphere.test`, `seller1@marketsphere.test`, `seller2@marketsphere.test`, or `customer@marketsphere.test`; use the local `SEED_PASSWORD` from `.env`. The seeded customer already has products in the cart. Complete checkout in the storefront and choose **Simulate MOCK payment**; the API sends only the order-derived amount to the internal payment-mock service, which signs the webhook with the private secret and delivers it to the API. The browser never receives the webhook secret.

Useful operations:

```powershell
docker compose logs -f api web analytics payment-mock
docker compose exec -T api node dist/src/db/migrate.js
docker compose stop
```

The migration command can be repeated safely. `docker compose stop` preserves the named database volume; `docker compose down` also preserves named volumes unless `-v` is supplied. Do not use `docker compose down -v` for this development data.

### Network and persistence

The internal `database` network contains only PostgreSQL and the API; PostgreSQL is not published to the host. Separate internal networks restrict communication: `frontend` connects web to API, `analytics` connects API to FastAPI, and `payment` connects API to the payment-mock webhook signer. A small edge bridge is attached only to the API and web so their ports can be published on host loopback; analytics, payment-mock, and PostgreSQL have no host mapping. The Next.js `/api/*` proxy uses `http://api:3000`, never a container-internal `localhost` URL. The Compose named volume is `marketsphere_compose_pgdata` (Docker's fully qualified volume name is prefixed by the Compose project); it is distinct from the existing `marketsphere_pgdata` used by the separately managed `marketsphere-postgres` container on host port 5434. Compose does not mount, replace, or expose that database.

Each service has a healthcheck. Compose waits for healthy PostgreSQL and analytics before the API starts migrations; the web waits for the healthy API and payment-mock. The API and payment mock run as non-root users in their runtime images and handle termination signals. The PostgreSQL image uses its standard privilege-dropping entrypoint.

### GitHub Actions

`.github/workflows/ci.yml` runs on pull requests and pushes to `main`:

- API: reproducible `npm ci`, PostgreSQL 16 service, migrations, isolated database tests, full Jest/Supertest suite, and TypeScript build.
- Frontend: reproducible install, TypeScript typecheck, Jest tests, and Next.js production build. ESLint is not run because this repository has no ESLint configuration.
- Analytics: pinned Python dependencies and the complete pytest suite.
- Docker: Compose configuration validation, PostgreSQL image pull, and builds of all four application images. Images are not published or deployed.

All CI credentials are synthetic and local to the workflow; no cloud credentials are required. No cloud deployment, production secrets, real payment provider, or production hosting configuration is included.

## Render free-tier deployment preparation

The repository includes a Render Blueprint and dashboard runbook at [`render.yaml`](render.yaml) and [`docs/DEPLOY_RENDER.md`](docs/DEPLOY_RENDER.md). They prepare the existing Docker services for free-tier deployment but do not create resources or claim a live URL. Check the Render workspace for an existing free PostgreSQL instance before syncing the Blueprint.

## Phase 10 local demonstration

Use Node.js 20+, Docker Desktop with Compose, and PowerShell. Copy `.env.example` to `.env` only when needed, replace placeholder local-only values, then start the isolated stack:

```powershell
docker compose up --build -d
docker compose ps
Invoke-RestMethod http://localhost:3200/health
Invoke-WebRequest http://localhost:3201
```

Open [http://localhost:3201](http://localhost:3201). Log in as `customer@marketsphere.test`, `seller1@marketsphere.test`, or `admin@marketsphere.test` using the private local `SEED_PASSWORD`. The demo sequence is: browse/search **Synthetic Trail Bottle**, open its detail page, add it to the cart, create an order, choose the clearly labelled **Simulate success** MOCK action, and verify the order becomes `paid`. Then show the seller catalog/inventory page, the admin order/return console, and the recommendation fallback. The payment action calls the internal signer and HMAC webhook; it is not a real charge.

API contract: [`docs/openapi.yaml`](docs/openapi.yaml). Importable requests: [`docs/postman/MarketSphere.postman_collection.json`](docs/postman/MarketSphere.postman_collection.json). Run local checks from the repository root:

```powershell
npm run build
npm run db:test
npm run web:typecheck
npm run web:test
npm run web:build
python -m pytest services/commission-api -q
npm.cmd --prefix apps/web run e2e
```

The browser test requires a running stack, `SEED_PASSWORD`, and a locally installed Playwright Chromium browser (`npx playwright install chromium`). Stop the stack with `docker compose stop`; this preserves the Compose database volume. Do not use `docker compose down -v` for the demonstration database.
