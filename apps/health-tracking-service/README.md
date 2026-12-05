<!-- Generated from tools/generators/service/services.json — edit the manifest, then run `pnpm gen:service --docs-only`. -->
# Health Tracking service

`@ryh/health-tracking-service` · port `3012` · Phase 3 · Streaming and scale · **holds health data**

Weight, waist, feeling and notes; milestones and streaks; history and CSV export; weekly check-ins; symptom reports that alert the care team; data shared with the physician.

## Responsibilities and data

| | |
| --- | --- |
| Owns | measurements; check-ins; symptom reports |
| Database | `health_tracking` (its own PostgreSQL database; no other service reads it) |
| Designs | WJ·01–06, P2·47–48, HD·A1–B2 |

## Endpoints

All public routes go through the API gateway at `/v1/tracking/…`. `/internal/…` routes are reachable only inside the cluster (service token + mTLS) and are not exposed by the gateway. Webhook routes verify the provider's signature instead of a user token. Live, interactive docs: `http://localhost:3012/docs` (OpenAPI JSON at `/docs/openapi.json`).

| Method | Path | What it does | Who can call it | Idempotency-Key |
| --- | --- | --- | --- | --- |
| `GET` | `/health/live` | Liveness probe (process up) | Public | — |
| `GET` | `/health/ready` | Readiness probe (dependencies up) | Public | — |
| `GET` | `/v1/tracking/meta` | Service name, title and phase | Public | — |
| `POST` | `/v1/tracking/weights` | Log weight (and optional waist, feeling, note); unlikely values need confirmation | Patient | Yes |
| `PATCH` | `/v1/tracking/weights/{entryId}` | Edit an entry | Patient | — |
| `GET` | `/v1/tracking/weights` | History, trend and milestones | Patient | — |
| `GET` | `/v1/tracking/weights.csv` | Export history as CSV | Patient | — |
| `PUT` | `/v1/tracking/checkins/{week}` | Save or finish the weekly check-in | Patient | — |
| `POST` | `/v1/tracking/symptoms` | Report a symptom (urgent care-team alert) | Patient | Yes |
| `GET` | `/v1/tracking/patients/{patientId}` | Patient's trend for the physician | Staff · `clinical:read` | — |

Errors use [RFC 9457 problem details](../../docs/api/conventions.md#errors) (`application/problem+json`) with a stable `code`. Routes marked *Idempotency-Key: Yes* require the header; see [idempotency](../../docs/architecture/idempotency.md).

## Events

**Publishes** (through its transactional outbox)

- `weight.logged`
- `milestone.reached`
- `checkin.completed`
- `symptom.reported`

**Consumes** (idempotently, through its inbox)

- `enrolment.activated`

Payload schemas live in [`@ryh/contracts`](../../packages/contracts/src). Events from this service carry IDs only; consumers fetch health data through this service's API with their own permissions.

## Configuration

Shared settings (`DATABASE_URL`, `REDIS_URL`, `RABBITMQ_URL`, `AUTH_*`, `LOG_LEVEL`, `PORT`) are described in [`.env.example`](../../.env.example).

| Variable | Purpose |
| --- | --- |
| — | No service-specific settings yet |

## Run and test

```bash
pnpm infra:up                                  # Postgres, Redis, RabbitMQ, MinIO, Mailpit, Kong
pnpm --filter @ryh/health-tracking-service dev        # http://localhost:3012
pnpm --filter @ryh/health-tracking-service test       # unit + component tests
pnpm --filter @ryh/health-tracking-service test:cov   # with the 80% coverage gate
```
