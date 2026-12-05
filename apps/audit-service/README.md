<!-- Generated from tools/generators/service/services.json — edit the manifest, then run `pnpm gen:service --docs-only`. -->
# Audit service

`@ryh/audit-service` · port `3019` · Phase 0 · Foundations · **holds health data**

Append-only, read-only log of health-data access and changes, approvals, role changes, refunds and exports. Consumes every event; entries can never be edited or deleted. CSV export.

## Responsibilities and data

| | |
| --- | --- |
| Owns | audit events (write once, retained at least 6 years) |
| Database | `audit` (its own PostgreSQL database; no other service reads it) |
| Designs | GA·21 |

## Endpoints

All public routes go through the API gateway at `/v1/audit/…`. `/internal/…` routes are reachable only inside the cluster (service token + mTLS) and are not exposed by the gateway. Webhook routes verify the provider's signature instead of a user token. Live, interactive docs: `http://localhost:3019/docs` (OpenAPI JSON at `/docs/openapi.json`).

| Method | Path | What it does | Who can call it | Idempotency-Key |
| --- | --- | --- | --- | --- |
| `GET` | `/health/live` | Liveness probe (process up) | Public | — |
| `GET` | `/health/ready` | Readiness probe (dependencies up) | Public | — |
| `GET` | `/v1/audit/meta` | Service name, title and phase | Public | — |
| `GET` | `/v1/audit/events` | Search the audit log (who, module, action, time range) | Staff · `audit:read` | — |
| `GET` | `/v1/audit/events.csv` | Export the filtered log as CSV (the export itself is audited) | Staff · `audit:read` | — |
| `POST` | `/internal/v1/audit/events` | Record an access event that is not otherwise an event (e.g. a record viewed) | Service token (internal only) | Yes |

Errors use [RFC 9457 problem details](../../docs/api/conventions.md#errors) (`application/problem+json`) with a stable `code`. Routes marked *Idempotency-Key: Yes* require the header; see [idempotency](../../docs/architecture/idempotency.md).

## Events

**Publishes** (through its transactional outbox)

- None

**Consumes** (idempotently, through its inbox)

- Every event (audit trail)

Payload schemas live in [`@ryh/contracts`](../../packages/contracts/src). Events from this service carry IDs only; consumers fetch health data through this service's API with their own permissions.

## Configuration

Shared settings (`DATABASE_URL`, `REDIS_URL`, `RABBITMQ_URL`, `AUTH_*`, `LOG_LEVEL`, `PORT`) are described in [`.env.example`](../../.env.example).

| Variable | Purpose |
| --- | --- |
| `AUDIT_RETENTION_YEARS` | Provider or service setting (required once the integration ships) |

## Run and test

```bash
pnpm infra:up                                  # Postgres, Redis, RabbitMQ, MinIO, Mailpit, Kong
pnpm --filter @ryh/audit-service dev        # http://localhost:3019
pnpm --filter @ryh/audit-service test       # unit + component tests
pnpm --filter @ryh/audit-service test:cov   # with the 80% coverage gate
```
