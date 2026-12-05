<!-- Generated from tools/generators/service/services.json — edit the manifest, then run `pnpm gen:service --docs-only`. -->
# Orders & Checkout service

`@ryh/orders-service` · port `3005` · Phase 1 · Consulting

Checkout, order state machine, the $149 credit ledger, promo codes, tax, receipts, refund requests and policy, and payment links for bookings made by staff.

## Responsibilities and data

| | |
| --- | --- |
| Owns | orders; order lines; credit ledger; receipts; refund requests |
| Database | `orders` (its own PostgreSQL database; no other service reads it) |
| Designs | PC·06–12, L·A3, AD·06 |

## Endpoints

All public routes go through the API gateway at `/v1/orders/…`. `/internal/…` routes are reachable only inside the cluster (service token + mTLS) and are not exposed by the gateway. Webhook routes verify the provider's signature instead of a user token. Live, interactive docs: `http://localhost:3005/docs` (OpenAPI JSON at `/docs/openapi.json`).

| Method | Path | What it does | Who can call it | Idempotency-Key |
| --- | --- | --- | --- | --- |
| `GET` | `/health/live` | Liveness probe (process up) | Public | — |
| `GET` | `/health/ready` | Readiness probe (dependencies up) | Public | — |
| `GET` | `/v1/orders/meta` | Service name, title and phase | Public | — |
| `POST` | `/v1/orders` | Create an order (consultation, program or course) and its payment | Signed in (patient or staff) | Yes |
| `GET` | `/v1/orders/{orderId}` | Order status (polled by the processing screen) | Signed in (patient or staff) | — |
| `GET` | `/v1/orders/me` | My purchases and receipts | Patient | — |
| `GET` | `/v1/orders/me/credits` | My credits and their deadlines | Patient | — |
| `GET` | `/v1/orders/{orderId}/receipt` | Receipt PDF link | Signed in (patient or staff) | — |
| `POST` | `/v1/orders/payment-links` | Create a payment link for a staff booking | Staff · `consultations:manage` | Yes |
| `POST` | `/v1/orders/{orderId}/refunds` | Request a refund (checked against policy and permission) | Staff · `refunds:issue` | Yes |

Errors use [RFC 9457 problem details](../../docs/api/conventions.md#errors) (`application/problem+json`) with a stable `code`. Routes marked *Idempotency-Key: Yes* require the header; see [idempotency](../../docs/architecture/idempotency.md).

## Events

**Publishes** (through its transactional outbox)

- `order.paid`
- `order.cancelled`
- `credit.issued`
- `credit.expired`
- `refund.requested`

**Consumes** (idempotently, through its inbox)

- `payment.succeeded`
- `payment.failed`
- `refund.succeeded`
- `booking.held`

Payload schemas live in [`@ryh/contracts`](../../packages/contracts/src). 

## Configuration

Shared settings (`DATABASE_URL`, `REDIS_URL`, `RABBITMQ_URL`, `AUTH_*`, `LOG_LEVEL`, `PORT`) are described in [`.env.example`](../../.env.example).

| Variable | Purpose |
| --- | --- |
| `CREDIT_VALID_DAYS` | Provider or service setting (required once the integration ships) |

## Run and test

```bash
pnpm infra:up                                  # Postgres, Redis, RabbitMQ, MinIO, Mailpit, Kong
pnpm --filter @ryh/orders-service dev        # http://localhost:3005
pnpm --filter @ryh/orders-service test       # unit + component tests
pnpm --filter @ryh/orders-service test:cov   # with the 80% coverage gate
```
