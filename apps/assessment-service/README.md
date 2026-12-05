<!-- Generated from tools/generators/service/services.json — edit the manifest, then run `pnpm gen:service --docs-only`. -->
# Assessment service

`@ryh/assessment-service` · port `3003` · Phase 1 · Consulting · **holds health data**

Anonymous free assessment with autosave, live BMI, versioned scoring (score of 32, level, six drivers, readiness), recommended consultation, and the program safety check.

## Responsibilities and data

| | |
| --- | --- |
| Owns | assessment sessions; answers; scores; scoring rule versions; safety-check results |
| Database | `assessment` (its own PostgreSQL database; no other service reads it) |
| Designs | P2·01–P2·10B, PC·04–05 |

## Endpoints

All public routes go through the API gateway at `/v1/assessments/…`. `/internal/…` routes are reachable only inside the cluster (service token + mTLS) and are not exposed by the gateway. Webhook routes verify the provider's signature instead of a user token. Live, interactive docs: `http://localhost:3003/docs` (OpenAPI JSON at `/docs/openapi.json`).

| Method | Path | What it does | Who can call it | Idempotency-Key |
| --- | --- | --- | --- | --- |
| `GET` | `/health/live` | Liveness probe (process up) | Public | — |
| `GET` | `/health/ready` | Readiness probe (dependencies up) | Public | — |
| `GET` | `/v1/assessments/meta` | Service name, title and phase | Public | — |
| `POST` | `/v1/assessments` | Start an anonymous assessment session (sets session cookie) | Public | Yes |
| `GET` | `/v1/assessments/current` | Resume the current session with saved answers | Public | — |
| `PUT` | `/v1/assessments/current/answers/{questionId}` | Save one answer (autosave, upsert) | Public | — |
| `POST` | `/v1/assessments/current/submit` | Score the answers and return the Metabolic-Weight Profile and recommendation | Public | Yes |
| `POST` | `/internal/v1/assessments/{sessionId}/link` | Link an anonymous session to a patient after payment | Service token (internal only) | Yes |
| `POST` | `/v1/assessments/safety-checks` | Submit the 4-question program safety check; any yes blocks checkout | Signed in (patient or staff) | Yes |
| `GET` | `/v1/assessments/patients/{patientId}` | Assessment snapshot for the care team | Staff · `clinical:read` | — |

Errors use [RFC 9457 problem details](../../docs/api/conventions.md#errors) (`application/problem+json`) with a stable `code`. Routes marked *Idempotency-Key: Yes* require the header; see [idempotency](../../docs/architecture/idempotency.md).

## Events

**Publishes** (through its transactional outbox)

- `assessment.completed`
- `safety.flagged`

**Consumes** (idempotently, through its inbox)

- `user.registered`

Payload schemas live in [`@ryh/contracts`](../../packages/contracts/src). Events from this service carry IDs only; consumers fetch health data through this service's API with their own permissions.

## Configuration

Shared settings (`DATABASE_URL`, `REDIS_URL`, `RABBITMQ_URL`, `AUTH_*`, `LOG_LEVEL`, `PORT`) are described in [`.env.example`](../../.env.example).

| Variable | Purpose |
| --- | --- |
| `ASSESSMENT_SESSION_TTL_DAYS` | Provider or service setting (required once the integration ships) |

## Run and test

```bash
pnpm infra:up                                  # Postgres, Redis, RabbitMQ, MinIO, Mailpit, Kong
pnpm --filter @ryh/assessment-service dev        # http://localhost:3003
pnpm --filter @ryh/assessment-service test       # unit + component tests
pnpm --filter @ryh/assessment-service test:cov   # with the 80% coverage gate
```
