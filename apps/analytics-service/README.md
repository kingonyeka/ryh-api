<!-- Generated from tools/generators/service/services.json — edit the manifest, then run `pnpm gen:service --docs-only`. -->
# Reports & Analytics service

`@ryh/analytics-service` · port `3018` · Phase 3 · Streaming and scale

Admin overview (revenue, bookings, active patients, course performance), finance reports, landing-page stats and server-side ad conversions without health data. Built from events (read models).

## Responsibilities and data

| | |
| --- | --- |
| Owns | read models built from events |
| Database | `analytics` (its own PostgreSQL database; no other service reads it) |
| Designs | AD·01, GA·01, AD·08 |

## Endpoints

All public routes go through the API gateway at `/v1/analytics/…`. `/internal/…` routes are reachable only inside the cluster (service token + mTLS) and are not exposed by the gateway. Webhook routes verify the provider's signature instead of a user token. Live, interactive docs: `http://localhost:3018/docs` (OpenAPI JSON at `/docs/openapi.json`).

| Method | Path | What it does | Who can call it | Idempotency-Key |
| --- | --- | --- | --- | --- |
| `GET` | `/health/live` | Liveness probe (process up) | Public | — |
| `GET` | `/health/ready` | Readiness probe (dependencies up) | Public | — |
| `GET` | `/v1/analytics/meta` | Service name, title and phase | Public | — |
| `GET` | `/v1/analytics/overview` | Admin overview numbers | Staff · `transactions:read` | — |
| `GET` | `/v1/analytics/revenue` | Revenue by month and source | Staff · `transactions:read` | — |
| `GET` | `/v1/analytics/courses` | Enrolments and completion by course | Staff · `courses:edit` | — |

Errors use [RFC 9457 problem details](../../docs/api/conventions.md#errors) (`application/problem+json`) with a stable `code`. Routes marked *Idempotency-Key: Yes* require the header; see [idempotency](../../docs/architecture/idempotency.md).

## Events

**Publishes** (through its transactional outbox)

- `conversion.sent`

**Consumes** (idempotently, through its inbox)

- `order.paid`
- `refund.succeeded`
- `booking.confirmed`
- `enrolment.activated`
- `course.completed`
- `user.registered`

Payload schemas live in [`@ryh/contracts`](../../packages/contracts/src). 

## Configuration

Shared settings (`DATABASE_URL`, `REDIS_URL`, `RABBITMQ_URL`, `AUTH_*`, `LOG_LEVEL`, `PORT`) are described in [`.env.example`](../../.env.example).

| Variable | Purpose |
| --- | --- |
| `META_PIXEL_ID` | Provider or service setting (required once the integration ships) |
| `META_CAPI_TOKEN` | Provider or service setting (required once the integration ships) |
| `GOOGLE_ADS_CUSTOMER_ID` | Provider or service setting (required once the integration ships) |
| `TIKTOK_PIXEL_ID` | Provider or service setting (required once the integration ships) |
| `TIKTOK_ACCESS_TOKEN` | Provider or service setting (required once the integration ships) |

## Run and test

```bash
pnpm infra:up                                  # Postgres, Redis, RabbitMQ, MinIO, Mailpit, Kong
pnpm --filter @ryh/analytics-service dev        # http://localhost:3018
pnpm --filter @ryh/analytics-service test       # unit + component tests
pnpm --filter @ryh/analytics-service test:cov   # with the 80% coverage gate
```
