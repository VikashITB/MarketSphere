<div align="center">

# MarketSphere — Multi-Vendor Marketplace

A full-stack multi-vendor marketplace with customer shopping, seller inventory management, administrative workflows, transactional inventory reservations, and an HMAC-verified **MOCK** payment integration.

[**Live application**](https://marketsphere-web-s1ly.onrender.com) · [**Repository**](https://github.com/VikashITB/MarketSphere) · [**OpenAPI spec**](docs/openapi.yaml) · [**Postman collection**](docs/postman/MarketSphere.postman_collection.json)

![TypeScript](https://img.shields.io/badge/TypeScript-5.x-3178C6?logo=typescript&logoColor=white)
![Express](https://img.shields.io/badge/Express-5-000000?logo=express&logoColor=white)
![Next.js](https://img.shields.io/badge/Next.js-16-000000?logo=nextdotjs&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-16-4169E1?logo=postgresql&logoColor=white)
![FastAPI](https://img.shields.io/badge/FastAPI-analytics-009688?logo=fastapi&logoColor=white)
![Docker](https://img.shields.io/badge/Docker-Compose-2496ED?logo=docker&logoColor=white)
![Render](https://img.shields.io/badge/Deployed%20on-Render%20free%20tier-46E3B7)

</div>

> **Payments and refunds are MOCK-only.** No real payment processor is integrated and no money moves. The live deployment runs on Render's free tier, so services sleep when idle and the first request can be slow.

## Table of Contents

1. [Overview](#overview)
2. [Key Features](#key-features)
3. [Screenshots](#screenshots)
4. [Architecture](#architecture)
5. [Technology Stack](#technology-stack)
6. [Repository Structure](#repository-structure)
7. [Database Design](#database-design)
8. [Engineering Decisions](#engineering-decisions)
9. [API Documentation](#api-documentation)
10. [Local Setup](#local-setup)
11. [Environment Variables](#environment-variables)
12. [Testing and Verification](#testing-and-verification)
13. [Deployment](#deployment)
14. [Demo Access](#demo-access)
15. [Known Limitations](#known-limitations)
16. [Future Improvements](#future-improvements)
17. [Author and Links](#author-and-links)

## Overview

MarketSphere models the core problem of a multi-vendor marketplace: many sellers share one storefront, and the platform must never oversell stock, double-apply a payment, or let one party touch another's data. PostgreSQL is the source of truth; the API enforces roles and ownership; inventory is reserved transactionally before an order is created.

| Role | Workflow |
|---|---|
| Customer | Register, browse and search products, fill a persistent cart, reserve stock, check out idempotently, simulate a MOCK payment, track orders, request returns |
| Seller | Manage own products and SKUs, adjust inventory through an idempotent ledger, view own order lines |
| Administrator | List all orders, advance order status, review return requests (approve or reject) |

The system is four services plus PostgreSQL: a Next.js storefront that proxies `/api/*` to an Express API, a FastAPI analytics service (commission calculation and recommendations), and a separate MOCK payment service that signs webhooks.

## Key Features

**Customer**
- Registration, login, refresh-token sessions (`/auth/*`)
- Public product browsing with search and filtering, product detail pages
- Persistent PostgreSQL cart (one active cart per customer)
- Server-side inventory reservations with expiry
- Idempotent checkout and order creation
- MOCK payment simulation through the payment service and an HMAC-signed webhook
- Order list and detail (own orders only)
- Return requests and return status
- Product recommendations

**Seller**
- Seller-scoped product create, read and update
- SKU create and update, with `stock_on_hand` and `reserved_qty` per SKU
- Inventory adjustments recorded in `stock_ledger` with an `Idempotency-Key`
- Seller order visibility (`/seller/orders`)

**Administrator**
- Order listing and status transitions: `pending → cancelled`, `paid → shipped`, `shipped → delivered`
- Return listing, approval and rejection

**Platform**
- Role-based access control (`customer`, `seller`, `admin`) and resource-ownership middleware
- PostgreSQL persistence with transactional SQL migrations
- Commission calculation and recommendations via FastAPI, with local fallbacks in the API
- Docker Compose for local runs; Render Blueprint for deployment
- GitHub Actions workflow definition (see [Testing](#testing-and-verification))

## Screenshots

The repository contains no screenshot or image files, so none are shown. Use the [live application](https://marketsphere-web-s1ly.onrender.com) to see the UI.

## Architecture

```mermaid
flowchart LR
    B[Browser] --> W["Next.js storefront<br/>(proxies /api/*)"]
    W --> A["Express API"]
    A --> DB[(PostgreSQL)]
    A -->|"commission / recommendations<br/>x-analytics-key"| F["FastAPI analytics"]
    A -->|"/simulate<br/>x-payment-mock-api-key"| P["MOCK payment service"]
    P -->|"HMAC-SHA256 signed webhook<br/>X-Mock-Payment-Signature"| A
```

| Service | Responsibility |
|---|---|
| `apps/web` | Next.js storefront; a catch-all route handler forwards `/api/*` to `API_URL`, keeping the HttpOnly refresh cookie same-origin |
| `apps/api` | Express 5 API: auth, catalog, cart, reservations, orders, payments webhook, returns, commissions, recommendations; runs a reservation-expiry worker |
| `services/commission-api` | FastAPI: `POST /commission/calculate`, `POST /recommendations`, `GET /health` |
| `services/payment-mock` | Express: authenticated `POST /simulate` that builds and signs a payment event and posts it to the API webhook |
| PostgreSQL | Authoritative state, migrations recorded in `schema_migrations` |

In Docker Compose, only the web and API ports are published (bound to `127.0.0.1`). PostgreSQL, analytics and the payment mock sit on internal networks with no host mapping.

## Technology Stack

| Category | Technology |
|---|---|
| Frontend | Next.js 16, React 18, TypeScript, Tailwind CSS, TanStack Query, React Hook Form, Zod, lucide-react |
| Backend | Node.js, Express 5, TypeScript, `pg` (no ORM), Zod |
| Database | PostgreSQL 16 (`pgcrypto`, `citext` extensions) |
| Authentication | JWT access tokens (`jsonwebtoken`), bcrypt, hashed rotating refresh tokens |
| Analytics | FastAPI, Pydantic, Uvicorn |
| Payment simulation | Standalone Express service, HMAC-SHA256 (Node `crypto`) |
| Testing | Jest, ts-jest, Supertest, pytest, React Testing Library, Playwright |
| DevOps | Docker, Docker Compose, GitHub Actions workflow |
| Deployment | Render (Docker services, Blueprint in `render.yaml`) |

## Repository Structure

```text
MarketSphere/
├── apps/
│   ├── api/                  # Express API (src/, tests/, Dockerfile, docker-entrypoint.sh)
│   │   └── src/
│   │       ├── auth/ cart/ catalog/ order/ payment/ reservation/
│   │       ├── return/ commission/ recommendation/
│   │       ├── db/           # client, migrate.ts, seed.ts, migrations/001-004
│   │       ├── http/         # app.ts, middleware.ts, errors.ts
│   │       └── services/payment-mock/   # CLI for signed MOCK events
│   └── web/                  # Next.js storefront (app/, components/, lib/, e2e/)
├── services/
│   ├── commission-api/       # FastAPI service (main.py, test_main.py)
│   └── payment-mock/         # MOCK payment signer (server.ts)
├── docs/
│   ├── openapi.yaml
│   ├── postman/MarketSphere.postman_collection.json
│   ├── DEPLOY_RENDER.md
│   └── EVIDENCE.md           # phase-by-phase verification log
├── .github/workflows/ci.yml
├── docker-compose.yml
├── render.yaml
└── .env.example
```

## Database Design

Fifteen tables exist: 13 core business tables (migration `001`), `refresh_sessions` (`002`), `refunds` (`004`), plus the `schema_migrations` bookkeeping table created by the migration runner. Migration `003` extends the allowed `stock_ledger.movement_type` values. Only key columns are shown below; see [`apps/api/src/db/migrations`](apps/api/src/db/migrations) for the full schema.

```mermaid
erDiagram
    users ||--o| sellers : "user_id"
    users ||--o{ refresh_sessions : "user_id"
    users ||--o{ carts : "customer_id"
    users ||--o{ orders : "customer_id"
    users ||--o{ reservations : "customer_id"
    users ||--o{ returns : "customer_id"
    sellers ||--o{ products : "seller_id"
    products ||--o{ skus : "product_id"
    skus ||--o{ stock_ledger : "sku_id"
    skus ||--o{ reservations : "sku_id"
    skus ||--o{ cart_items : "sku_id"
    carts ||--o{ cart_items : "cart_id"
    orders ||--o{ reservations : "order_id"
    orders ||--o{ order_items : "order_id"
    orders ||--o{ payments : "order_id"
    sellers ||--o{ order_items : "seller_id"
    order_items ||--o{ returns : "order_item_id"
    order_items ||--|| commissions : "order_item_id"
    returns ||--o| refunds : "return_id"
    payments ||--o{ refunds : "payment_id"

    skus {
        int stock_on_hand
        int reserved_qty
        numeric price
    }
    orders {
        text status
        text checkout_idempotency_key
        numeric total
    }
    payments {
        text provider_event_id
        text status
    }
```

Notable schema properties (all verified in the migrations):
- `skus.reserved_qty` is constrained to `0 <= reserved_qty <= stock_on_hand`; available stock is the difference.
- `stock_ledger`, `reservations`, `orders` (`checkout_idempotency_key`), `returns` and `refunds` carry unique idempotency keys.
- A partial unique index allows only one `active` cart per customer; partial indexes serve active and expired reservation lookups.
- `payments.provider_event_id` has a partial unique index (replay protection); `(provider, provider_payment_id)` is also unique.
- `order_items` snapshots product name, SKU code, unit price and commission rate; composite foreign keys tie items to the owning seller.
- Monetary and quantity columns use `CHECK` constraints; foreign keys are `ON DELETE RESTRICT` except where noted in the SQL.
- An `updated_at` trigger is applied to the core mutable tables.

## Engineering Decisions

| Decision | Implementation (verified in source) |
|---|---|
| Parameterized SQL, no ORM | `pg` with `$1…` placeholders throughout the service modules |
| Input validation | Zod schemas via `validate`, `validateParams` and `validateQuery` middleware |
| Conditional stock updates | Reservation does `UPDATE skus … WHERE stock_on_hand - reserved_qty >= $qty`; release guards `reserved_qty >= $qty` |
| Transactions | `withTransaction` wraps checkout, payment processing, inventory adjustment, cart changes and migrations |
| Row locking | `SELECT … FOR UPDATE` on orders, carts, reservations and refresh sessions; expiry worker uses `FOR UPDATE SKIP LOCKED` |
| Reservation expiry | Background worker releases `active` reservations past `expires_at`; TTL, interval and batch size are environment-configurable |
| Idempotency | `Idempotency-Key` header required for checkout and inventory adjustments; reused key with different data returns `409 IDEMPOTENCY_CONFLICT` for adjustments; checkout replay returns the existing order |
| Password hashing | bcrypt, cost factor 12 |
| Access tokens | Short-lived JWT (default 900 s) |
| Refresh tokens | 48 random bytes, only the SHA-256 hash is stored, rotated on use; presenting a revoked token revokes its whole token family; delivered as an `HttpOnly`, `SameSite=Lax` cookie (`Secure` in production) |
| Ownership enforcement | `sellerProductOwnership` / `sellerSkuOwnership` middleware for sellers; customer order queries scoped to the authenticated user (`orderForCustomer`) |
| Webhook authenticity | HMAC-SHA256 over the raw request body, header `X-Mock-Payment-Signature`, compared with `timingSafeEqual`; raw body limited to 32 kB |
| Payment replay protection | Duplicate `provider_event_id` returns a `duplicate` response without re-applying; order row is locked and the check repeated |
| Payment integrity | Event amount and currency must match the order, otherwise `409 PAYMENT_MISMATCH`; amount sent by the API is derived from the order, not from the browser |
| Payment simulator auth | Separate `X-Payment-Mock-Api-Key` header, checked with `timingSafeEqual`; service refuses to start without a 16+ character key and webhook secret |
| Analytics integration | API sends `x-analytics-key`; FastAPI enforces it when `ANALYTICS_API_KEY` is set. On timeout or error the API falls back to local commission arithmetic and a local recommendation ranking |

## API Documentation

- OpenAPI 3.1 specification: [`docs/openapi.yaml`](docs/openapi.yaml)
- Postman collection: [`docs/postman/MarketSphere.postman_collection.json`](docs/postman/MarketSphere.postman_collection.json)

Representative endpoints, taken from the route definitions in `apps/api/src`:

| Method | Path | Access |
|---|---|---|
| GET | `/health` | Public |
| POST | `/auth/register`, `/auth/login`, `/auth/refresh`, `/auth/logout` | Public |
| GET | `/auth/me` | Authenticated |
| GET | `/products`, `/products/:productId` | Public |
| GET | `/recommendations` | Optional auth |
| GET / POST | `/cart`, `/cart/items` | Customer |
| PATCH / DELETE | `/cart/items/:itemId` | Customer |
| POST | `/checkout/reservations` | Customer |
| POST | `/reservations/:reservationId/cancel` | Customer |
| POST | `/checkout` | Customer (`Idempotency-Key` required) |
| GET | `/orders`, `/orders/:orderId` | Customer (own orders) |
| POST | `/payments/mock/simulate` | Customer (own order) |
| POST | `/webhooks/payments/mock` | HMAC signature |
| POST / GET | `/returns`, `/returns/:returnId` | Customer |
| GET / POST | `/seller/products`, `/seller/products/:productId/skus` | Seller |
| PATCH | `/seller/products/:productId`, `/seller/skus/:skuId` | Seller (owner) |
| POST | `/seller/skus/:skuId/inventory-adjustments` | Seller (owner, `Idempotency-Key`) |
| GET | `/seller/orders` | Seller |
| GET | `/admin/orders`, `/admin/returns` | Admin |
| PATCH | `/admin/orders/:orderId/status` | Admin |
| POST | `/admin/returns/:returnId/approve`, `/admin/returns/:returnId/reject` | Admin |

The list is representative, not exhaustive; the OpenAPI file is the contract.

## Local Setup

### Prerequisites
- Docker with Compose (recommended path), or Node.js 20+ and PostgreSQL 15+ for a manual run
- Python 3 only if you run the analytics tests outside Docker

### Docker Compose

```powershell
# Windows PowerShell
git clone https://github.com/VikashITB/MarketSphere.git
cd MarketSphere
Copy-Item .env.example .env
# Edit .env: set POSTGRES_PASSWORD, SEED_PASSWORD, JWT_ACCESS_SECRET (32+ chars),
# MOCK_PAYMENT_WEBHOOK_SECRET (16+ chars), PAYMENT_MOCK_API_KEY (16+ chars).
docker compose up --build
```

```bash
# macOS / Linux
git clone https://github.com/VikashITB/MarketSphere.git
cd MarketSphere
cp .env.example .env
# Edit .env as above, then:
docker compose up --build
```

Use a URL-safe `POSTGRES_PASSWORD`; it is embedded in the API's `DATABASE_URL`. Keep `.env` private and untracked.

| Service | Local address |
|---|---|
| Storefront | http://localhost:3201 (`WEB_HOST_PORT`) |
| API | http://localhost:3200 (`API_HOST_PORT`) |
| Analytics, payment mock, PostgreSQL | Internal only, no host port |

Health checks:

```powershell
docker compose ps                                  # all five services should be healthy
Invoke-RestMethod http://localhost:3200/health
Invoke-RestMethod http://localhost:3200/products
Invoke-WebRequest http://localhost:3201
```

```bash
docker compose ps
curl http://localhost:3200/health
curl http://localhost:3200/products
```

Migrations run automatically in the API container entrypoint (transactional, recorded in `schema_migrations`, safe to repeat). The idempotent seed runs when `SEED_DEVELOPMENT_DATA=true`. `docker compose stop` preserves the named database volume; avoid `docker compose down -v` unless you want to delete the data.

### Manual run (without Docker)

```powershell
Copy-Item .env.example .env        # set DATABASE_URL, DATABASE_URL_TEST, SEED_PASSWORD, JWT_ACCESS_SECRET, MOCK_PAYMENT_WEBHOOK_SECRET
npm install --prefix apps/api
npm install --prefix apps/web
npm run db:setup                   # migrate + seed (never drops data)
npm run build
npm start                          # API on port 3000
npm run web:dev                    # storefront on port 3001; set API_URL (for example http://127.0.0.1:3000)
```

The manual path also needs the payment-mock and analytics services running if you want MOCK payments and FastAPI-backed analytics; the API falls back locally for commissions and recommendations when analytics is unreachable.

## Environment Variables

Names and purposes only. Values are never documented here; copy [`.env.example`](.env.example) and supply your own.

| Variable | Used by | Purpose |
|---|---|---|
| `DATABASE_URL` | API | PostgreSQL connection string |
| `DATABASE_URL_TEST` | API (tests) | Isolated test database, used when `NODE_ENV=test` |
| `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB` | Compose PostgreSQL, API | Database credentials for Compose |
| `SEED_PASSWORD` | API seed | Password for synthetic seed accounts (8+ chars) |
| `SEED_DEVELOPMENT_DATA` | API entrypoint | Run the synthetic seed at startup when `true` |
| `JWT_ACCESS_SECRET` | API | Signs access tokens (32+ chars) |
| `JWT_ACCESS_TTL_SECONDS`, `REFRESH_TOKEN_TTL_SECONDS` | API | Token lifetimes |
| `RESERVATION_TTL_SECONDS` | API | Reservation lifetime |
| `RESERVATION_WORKER_INTERVAL_MS`, `RESERVATION_WORKER_BATCH_SIZE` | API | Expiry worker cadence and batch size |
| `MOCK_PAYMENT_WEBHOOK_SECRET` | API, payment mock | HMAC key for webhook signing and verification (16+ chars) |
| `PAYMENT_MOCK_API_KEY` | API, payment mock | Authenticates API calls to the payment mock (16+ chars) |
| `PAYMENT_MOCK_SERVICE_URL` | API | Base URL of the payment mock |
| `API_WEBHOOK_URL` | Payment mock | Base URL of the API for webhook delivery |
| `MOCK_PAYMENT_API_URL` | API | Base URL used by the signed-event CLI |
| `ANALYTICS_API_KEY` | API, analytics | Shared key for API-to-analytics calls; analytics enforces it when set |
| `COMMISSION_SERVICE_URL`, `RECOMMENDATION_SERVICE_URL` | API | Analytics service base URLs |
| `COMMISSION_SERVICE_TIMEOUT_MS`, `RECOMMENDATION_SERVICE_TIMEOUT_MS` | API | Timeouts before local fallback |
| `API_URL` | Web | Upstream API for the `/api/*` proxy |
| `API_HOST_PORT`, `WEB_HOST_PORT` | Compose | Host ports for API and storefront |
| `PORT` | Payment mock | Listening port |
| `NODE_ENV` | API, web | `development`, `test` or `production` |

`ANALYTICS_API_KEY` is read by the API and analytics service but is not listed in `.env.example`.

## Testing and Verification

Previously recorded results (from earlier runs; not re-executed for this README):

| Check | Result |
|---|---|
| API full Jest run | 8 suites, 60 tests passed |
| FastAPI pytest | 9 tests passed |
| Playwright | 2 tests passed in a previously verified run |
| Frontend typecheck and production build | Passed |

After commit `b853338` (fix production mock payment simulation):

| Check | Result |
|---|---|
| Targeted production mock-payment regression test (`apps/api/tests/payment-route.test.ts`) | Passed |
| API build | Passed |
| Frontend production build and typecheck | Passed |

> **The full API test suite was not rerun after `b853338`**, because the local test PostgreSQL connection was unavailable. The 60-test result predates that commit. The regression test file added by the commit makes the current tree 9 test files, but that combined suite has not been run end to end.

Commands:

```powershell
npm run db:test            # API Jest suite (needs DATABASE_URL_TEST)
npm run build              # API TypeScript build
npm run web:typecheck
npm run web:test
npm run web:build
python -m pytest services/commission-api -q
npm --prefix apps/web run e2e   # needs a running stack, SEED_PASSWORD, and: npx playwright install chromium
```

CI: [`.github/workflows/ci.yml`](.github/workflows/ci.yml) defines API, frontend, analytics and Docker-build jobs for pull requests and pushes to `main`. No successful hosted GitHub Actions run has been verified, so no CI badge or pass claim is made.

## Deployment

The Render Blueprint ([`render.yaml`](render.yaml)) and runbook ([`docs/DEPLOY_RENDER.md`](docs/DEPLOY_RENDER.md)) define four Docker web services and a free PostgreSQL 16 database, all in Singapore.

| Service | URL | Role |
|---|---|---|
| Frontend | https://marketsphere-web-s1ly.onrender.com | Next.js storefront and `/api/*` proxy |
| API | https://marketsphere-api-8qm2.onrender.com | Express API, migrations and seed at startup |
| Analytics | https://marketsphere-analytics.onrender.com | FastAPI commission and recommendations |
| MOCK payment | https://marketsphere-payment-mock.onrender.com | Signs and delivers MOCK webhooks |

Secrets (`JWT_ACCESS_SECRET`, `MOCK_PAYMENT_WEBHOOK_SECRET`, `PAYMENT_MOCK_API_KEY`, `ANALYTICS_API_KEY`) are generated by Render; `SEED_PASSWORD` is entered in the dashboard. Free-tier caveats:
- Services sleep after inactivity; expect cold starts.
- Free PostgreSQL has small storage and connection limits, and its availability and retention can change. Back up with `pg_dump` as described in the runbook.
- The payment integration is MOCK-only. This is an assessment demo, not a production-grade deployment.
- Local alternative: [Docker Compose](#local-setup).

## Demo Access

Synthetic accounts for the customer, seller and admin roles are created by the seed when `SEED_DEVELOPMENT_DATA=true`, using the environment-supplied `SEED_PASSWORD`. No passwords, keys or tokens are published here. Evaluator credentials are distributed separately through the private assessment submission.

Suggested walkthrough: log in as the customer, search for `Synthetic Trail Bottle`, add it to the cart, reserve and check out, choose the labelled MOCK payment action, and confirm the order becomes `paid`; then view the seller and admin pages.

## Known Limitations

- Payments and refunds are MOCK-only; there is no real processor or settlement.
- No shipping provider integration or shipping callback; order status is advanced manually by an admin.
- No email provider, no cloud object storage.
- Only `customer`, `seller` and `admin` roles exist; warehouse and support roles are out of scope.
- No API rate limiting or CORS configuration was found in the source.
- Render free services sleep; free PostgreSQL has storage and retention limits.
- The full API test suite was not rerun after `b853338` (see [Testing](#testing-and-verification)).
- `POST /payments/mock/simulate` is no longer disabled in production (changed in `b853338` so the hosted demo can run). It remains limited to authenticated customers acting on their own orders and still routes through the API-key-protected payment service.

## Future Improvements

None of these are implemented.
- Real payment gateway integration
- Shipping provider integration
- Email notifications
- Automated cloud database backups
- Browser-based end-to-end regression in CI
- Production observability and API rate limiting
- Additional operational roles

## Author and Links

- Developer: [Vikash Gupta](https://github.com/VikashITB)
- Repository: https://github.com/VikashITB/MarketSphere
- Live application: https://marketsphere-web-s1ly.onrender.com
- Docs: [OpenAPI](docs/openapi.yaml) · [Postman](docs/postman/MarketSphere.postman_collection.json) · [Render runbook](docs/DEPLOY_RENDER.md) · [Verification evidence](docs/EVIDENCE.md)
