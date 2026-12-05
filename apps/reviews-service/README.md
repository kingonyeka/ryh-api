<!-- Generated from tools/generators/service/services.json — edit the manifest, then run `pnpm gen:service --docs-only`. -->
# Reviews & Feedback service

`@ryh/reviews-service` · port `3017` · Phase 2 · Coaching program

Ratings, NPS, what went well, optional public reviews (first name and initial only), hide or edit later, poor-rating follow-up to the care team, lesson ratings.

## Responsibilities and data

| | |
| --- | --- |
| Owns | reviews; feedback; publish consent |
| Database | `reviews` (its own PostgreSQL database; no other service reads it) |
| Designs | RV·01–05 |

## Endpoints

All public routes go through the API gateway at `/v1/reviews/…`. `/internal/…` routes are reachable only inside the cluster (service token + mTLS) and are not exposed by the gateway. Webhook routes verify the provider's signature instead of a user token. Live, interactive docs: `http://localhost:3017/docs` (OpenAPI JSON at `/docs/openapi.json`).

| Method | Path | What it does | Who can call it | Idempotency-Key |
| --- | --- | --- | --- | --- |
| `GET` | `/health/live` | Liveness probe (process up) | Public | — |
| `GET` | `/health/ready` | Readiness probe (dependencies up) | Public | — |
| `GET` | `/v1/reviews/meta` | Service name, title and phase | Public | — |
| `POST` | `/v1/reviews` | Rate a consultation (one per visit) | Patient | Yes |
| `PATCH` | `/v1/reviews/{reviewId}` | Edit or hide my review | Patient | — |
| `GET` | `/v1/reviews/public` | Published reviews for landing pages | Public | — |

Errors use [RFC 9457 problem details](../../docs/api/conventions.md#errors) (`application/problem+json`) with a stable `code`. Routes marked *Idempotency-Key: Yes* require the header; see [idempotency](../../docs/architecture/idempotency.md).

## Events

**Publishes** (through its transactional outbox)

- `review.submitted`
- `feedback.negative`

**Consumes** (idempotently, through its inbox)

- `consultation.ended`

Payload schemas live in [`@ryh/contracts`](../../packages/contracts/src). 

## Configuration

Shared settings (`DATABASE_URL`, `REDIS_URL`, `RABBITMQ_URL`, `AUTH_*`, `LOG_LEVEL`, `PORT`) are described in [`.env.example`](../../.env.example).

| Variable | Purpose |
| --- | --- |
| — | No service-specific settings yet |

## Run and test

```bash
pnpm infra:up                                  # Postgres, Redis, RabbitMQ, MinIO, Mailpit, Kong
pnpm --filter @ryh/reviews-service dev        # http://localhost:3017
pnpm --filter @ryh/reviews-service test       # unit + component tests
pnpm --filter @ryh/reviews-service test:cov   # with the 80% coverage gate
```
