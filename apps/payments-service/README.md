<!-- Generated from tools/generators/service/services.json — edit the manifest, then run `pnpm gen:service --docs-only`. -->
# Payments service

`@ryh/payments-service` · port `3006` · Phase 1 · Consulting

Stripe (card, Apple Pay, Google Pay, instalment plans), PayPal and Paystack behind one adapter; 3-D Secure; signed webhooks; refunds; payouts; reconciliation and transactions export.

## Responsibilities and data

| | |
| --- | --- |
| Owns | payment attempts; provider references; webhook log; instalment schedules; payments ledger |
| Database | `payments` (its own PostgreSQL database; no other service reads it) |
| Designs | P2·13, P2·13b, P2·50, AD·04 |

## Endpoints

All public routes go through the API gateway at `/v1/payments/…`. `/internal/…` routes are reachable only inside the cluster (service token + mTLS) and are not exposed by the gateway. Webhook routes verify the provider's signature instead of a user token. Live, interactive docs: `http://localhost:3006/docs` (OpenAPI JSON at `/docs/openapi.json`).

| Method | Path | What it does | Who can call it | Idempotency-Key |
| --- | --- | --- | --- | --- |
| `GET` | `/health/live` | Liveness probe (process up) | Public | — |
| `GET` | `/health/ready` | Readiness probe (dependencies up) | Public | — |
| `GET` | `/v1/payments/meta` | Service name, title and phase | Public | — |
| `POST` | `/internal/v1/payments` | Create a payment for an order (Stripe PaymentIntent, PayPal order or Paystack transaction) | Service token (internal only) | Yes |
| `POST` | `/webhooks/stripe` | Stripe events; signature verified, stored once, acknowledged fast | Provider signature | — |
| `POST` | `/webhooks/paypal` | PayPal events; verified with PayPal's verify-signature API | Provider signature | — |
| `POST` | `/webhooks/paystack` | Paystack events; HMAC SHA-512 signature verified | Provider signature | — |
| `GET` | `/v1/payments/transactions` | All payments with filters and CSV export | Staff · `transactions:read` | — |
| `GET` | `/v1/payments/me/methods` | My saved cards | Patient | — |

Errors use [RFC 9457 problem details](../../docs/api/conventions.md#errors) (`application/problem+json`) with a stable `code`. Routes marked *Idempotency-Key: Yes* require the header; see [idempotency](../../docs/architecture/idempotency.md).

## Events

**Publishes** (through its transactional outbox)

- `payment.succeeded`
- `payment.failed`
- `instalment.due`
- `refund.succeeded`

**Consumes** (idempotently, through its inbox)

- `refund.requested`

Payload schemas live in [`@ryh/contracts`](../../packages/contracts/src). 

## Configuration

Shared settings (`DATABASE_URL`, `REDIS_URL`, `RABBITMQ_URL`, `AUTH_*`, `LOG_LEVEL`, `PORT`) are described in [`.env.example`](../../.env.example).

| Variable | Purpose |
| --- | --- |
| `STRIPE_SECRET_KEY` | Provider or service setting (required once the integration ships) |
| `STRIPE_WEBHOOK_SECRET` | Provider or service setting (required once the integration ships) |
| `PAYPAL_CLIENT_ID` | Provider or service setting (required once the integration ships) |
| `PAYPAL_CLIENT_SECRET` | Provider or service setting (required once the integration ships) |
| `PAYPAL_WEBHOOK_ID` | Provider or service setting (required once the integration ships) |
| `PAYSTACK_SECRET_KEY` | Provider or service setting (required once the integration ships) |

## Run and test

```bash
pnpm infra:up                                  # Postgres, Redis, RabbitMQ, MinIO, Mailpit, Kong
pnpm --filter @ryh/payments-service dev        # http://localhost:3006
pnpm --filter @ryh/payments-service test       # unit + component tests
pnpm --filter @ryh/payments-service test:cov   # with the 80% coverage gate
```
