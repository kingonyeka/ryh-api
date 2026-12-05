<!-- Generated from tools/generators/service/services.json — edit the manifest, then run `pnpm gen:service --docs-only`. -->
# Client Profile service

`@ryh/client-profile-service` · port `3002` · Phase 1 · Consulting · **holds health data**

Patient demographics, contact details, time zone, assigned doctor, time-stamped consents (AI notes, recording, marketing, review sharing) and care-team-only notes.

## Responsibilities and data

| | |
| --- | --- |
| Owns | profiles; consent records (append-only, versioned); care-team notes |
| Database | `client_profile` (its own PostgreSQL database; no other service reads it) |
| Designs | P2·22, P2·45, AD·03 |

## Endpoints

All public routes go through the API gateway at `/v1/profiles/…`. `/internal/…` routes are reachable only inside the cluster (service token + mTLS) and are not exposed by the gateway. Webhook routes verify the provider's signature instead of a user token. Live, interactive docs: `http://localhost:3002/docs` (OpenAPI JSON at `/docs/openapi.json`).

| Method | Path | What it does | Who can call it | Idempotency-Key |
| --- | --- | --- | --- | --- |
| `GET` | `/health/live` | Liveness probe (process up) | Public | — |
| `GET` | `/health/ready` | Readiness probe (dependencies up) | Public | — |
| `GET` | `/v1/profiles/meta` | Service name, title and phase | Public | — |
| `GET` | `/v1/profiles/me` | My profile | Patient | — |
| `PATCH` | `/v1/profiles/me` | Update name, mobile, time zone, notification preferences | Patient | — |
| `GET` | `/v1/profiles/me/consents` | My consent history | Patient | — |
| `POST` | `/v1/profiles/me/consents` | Grant or revoke a consent (AI notes, recording, marketing, review sharing) with a time stamp | Patient | Yes |
| `GET` | `/v1/profiles/{patientId}` | Patient profile for the care team (assigned physicians only) | Staff · `patients:read` | — |
| `PATCH` | `/v1/profiles/{patientId}/assignment` | Assign a physician | Staff · `consultations:manage` | — |
| `POST` | `/v1/profiles/{patientId}/notes` | Add a care-team-only note | Staff · `clinical:read` | Yes |
| `GET` | `/v1/profiles` | Search patients (filters: consultation only, course only, both) | Staff · `patients:read` | — |

Errors use [RFC 9457 problem details](../../docs/api/conventions.md#errors) (`application/problem+json`) with a stable `code`. Routes marked *Idempotency-Key: Yes* require the header; see [idempotency](../../docs/architecture/idempotency.md).

## Events

**Publishes** (through its transactional outbox)

- `profile.updated`
- `consent.granted`
- `consent.revoked`

**Consumes** (idempotently, through its inbox)

- `user.registered`
- `assessment.completed`

Payload schemas live in [`@ryh/contracts`](../../packages/contracts/src). Events from this service carry IDs only; consumers fetch health data through this service's API with their own permissions.

## Configuration

Shared settings (`DATABASE_URL`, `REDIS_URL`, `RABBITMQ_URL`, `AUTH_*`, `LOG_LEVEL`, `PORT`) are described in [`.env.example`](../../.env.example).

| Variable | Purpose |
| --- | --- |
| — | No service-specific settings yet |

## Run and test

```bash
pnpm infra:up                                  # Postgres, Redis, RabbitMQ, MinIO, Mailpit, Kong
pnpm --filter @ryh/client-profile-service dev        # http://localhost:3002
pnpm --filter @ryh/client-profile-service test       # unit + component tests
pnpm --filter @ryh/client-profile-service test:cov   # with the 80% coverage gate
```
