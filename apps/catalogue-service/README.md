<!-- Generated from tools/generators/service/services.json — edit the manifest, then run `pnpm gen:service --docs-only`. -->
# Catalogue & Pricing service

`@ryh/catalogue-service` · port `3004` · Phase 1 · Consulting

Consultation types and prices (and whether each is credited to the program), the 12-week program and self-paced courses, payment plans, promo codes, credit rules and deadlines.

## Responsibilities and data

| | |
| --- | --- |
| Owns | products; prices; payment plans; promo codes; credit rules |
| Database | `catalogue` (its own PostgreSQL database; no other service reads it) |
| Designs | AD·17, L·B2, P2·10 |

## Endpoints

All public routes go through the API gateway at `/v1/catalogue/…`. `/internal/…` routes are reachable only inside the cluster (service token + mTLS) and are not exposed by the gateway. Webhook routes verify the provider's signature instead of a user token. Live, interactive docs: `http://localhost:3004/docs` (OpenAPI JSON at `/docs/openapi.json`).

| Method | Path | What it does | Who can call it | Idempotency-Key |
| --- | --- | --- | --- | --- |
| `GET` | `/health/live` | Liveness probe (process up) | Public | — |
| `GET` | `/health/ready` | Readiness probe (dependencies up) | Public | — |
| `GET` | `/v1/catalogue/meta` | Service name, title and phase | Public | — |
| `GET` | `/v1/catalogue/consultation-types` | Bookable consultation types with price, length and credit flag | Public | — |
| `GET` | `/v1/catalogue/products` | Program and courses with prices and payment plans | Public | — |
| `GET` | `/v1/catalogue/products/{slug}` | One product | Public | — |
| `POST` | `/v1/catalogue/promo-codes/validate` | Check a promo code for a product | Signed in (patient or staff) | — |
| `PUT` | `/v1/catalogue/consultation-types/{typeId}` | Edit a consultation type's price, length and credit flag | Staff · `settings:manage` | — |
| `POST` | `/v1/catalogue/products` | Create a product | Staff · `settings:manage` | Yes |
| `POST` | `/v1/catalogue/promo-codes` | Create a promo code | Staff · `settings:manage` | Yes |

Errors use [RFC 9457 problem details](../../docs/api/conventions.md#errors) (`application/problem+json`) with a stable `code`. Routes marked *Idempotency-Key: Yes* require the header; see [idempotency](../../docs/architecture/idempotency.md).

## Events

**Publishes** (through its transactional outbox)

- `product.published`
- `price.changed`

**Consumes** (idempotently, through its inbox)

- None

Payload schemas live in [`@ryh/contracts`](../../packages/contracts/src). 

## Configuration

Shared settings (`DATABASE_URL`, `REDIS_URL`, `RABBITMQ_URL`, `AUTH_*`, `LOG_LEVEL`, `PORT`) are described in [`.env.example`](../../.env.example).

| Variable | Purpose |
| --- | --- |
| — | No service-specific settings yet |

## Run and test

```bash
pnpm infra:up                                  # Postgres, Redis, RabbitMQ, MinIO, Mailpit, Kong
pnpm --filter @ryh/catalogue-service dev        # http://localhost:3004
pnpm --filter @ryh/catalogue-service test       # unit + component tests
pnpm --filter @ryh/catalogue-service test:cov   # with the 80% coverage gate
```
