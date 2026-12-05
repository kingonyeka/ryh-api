<!-- Generated from tools/generators/service/services.json — edit the manifest, then run `pnpm gen:service --docs-only`. -->
# Consultation service

`@ryh/consultation-service` · port `3008` · Phase 1 · Consulting · **holds health data**

Session lifecycle, waiting room and admit, questions before and during the call, raised hands, shared cards, consent changes mid-call, AI report drafts, section-by-section review, physician checklist, approval and signature, and recommendations.

## Responsibilities and data

| | |
| --- | --- |
| Owns | sessions; questions; shared cards; reports and versions; signatures; recommendations |
| Database | `consultation` (its own PostgreSQL database; no other service reads it) |
| Designs | P2·20–33, F11·B, GA·06, AD·07, C·A, C·B |

## Endpoints

All public routes go through the API gateway at `/v1/consultations/…`. `/internal/…` routes are reachable only inside the cluster (service token + mTLS) and are not exposed by the gateway. Webhook routes verify the provider's signature instead of a user token. Live, interactive docs: `http://localhost:3008/docs` (OpenAPI JSON at `/docs/openapi.json`).

| Method | Path | What it does | Who can call it | Idempotency-Key |
| --- | --- | --- | --- | --- |
| `GET` | `/health/live` | Liveness probe (process up) | Public | — |
| `GET` | `/health/ready` | Readiness probe (dependencies up) | Public | — |
| `GET` | `/v1/consultations/meta` | Service name, title and phase | Public | — |
| `GET` | `/v1/consultations/me` | My consultations, recordings and recommendations | Patient | — |
| `POST` | `/v1/consultations/{sessionId}/waiting-room` | Enter the waiting room (device check and consent done) | Patient | — |
| `POST` | `/v1/consultations/{sessionId}/admit` | Admit the patient and join | Staff · `consultations:manage` | — |
| `POST` | `/v1/consultations/{sessionId}/questions` | Send a question before or during the call | Patient | Yes |
| `POST` | `/v1/consultations/{sessionId}/cards` | Share a card (e.g. "Your BMI") with the patient; saved to the report | Staff · `consultations:manage` | Yes |
| `POST` | `/v1/consultations/{sessionId}/end` | End the call | Staff · `consultations:manage` | — |
| `GET` | `/v1/consultations/reports/pending` | AI drafts waiting for a physician | Staff · `reports:approve` | — |
| `PATCH` | `/v1/consultations/reports/{reportId}/sections/{sectionId}` | Edit a section and mark it reviewed (edits are logged) | Staff · `reports:approve` | — |
| `POST` | `/v1/consultations/reports/{reportId}/approve` | Complete the checklist, sign and publish the report | Staff · `reports:approve` | Yes |
| `GET` | `/v1/consultations/reports/me` | My approved reports | Patient | — |
| `GET` | `/v1/consultations/reports/{reportId}/pdf` | Report PDF with reference number | Signed in (patient or staff) | — |

Errors use [RFC 9457 problem details](../../docs/api/conventions.md#errors) (`application/problem+json`) with a stable `code`. Routes marked *Idempotency-Key: Yes* require the header; see [idempotency](../../docs/architecture/idempotency.md).

## Events

**Publishes** (through its transactional outbox)

- `consultation.started`
- `consultation.ended`
- `report.approved`
- `recommendation.added`

**Consumes** (idempotently, through its inbox)

- `booking.confirmed`
- `report.drafted`
- `recording.ready`
- `consent.revoked`

Payload schemas live in [`@ryh/contracts`](../../packages/contracts/src). Events from this service carry IDs only; consumers fetch health data through this service's API with their own permissions.

## Configuration

Shared settings (`DATABASE_URL`, `REDIS_URL`, `RABBITMQ_URL`, `AUTH_*`, `LOG_LEVEL`, `PORT`) are described in [`.env.example`](../../.env.example).

| Variable | Purpose |
| --- | --- |
| `REPORT_SLA_HOURS` | Provider or service setting (required once the integration ships) |

## Run and test

```bash
pnpm infra:up                                  # Postgres, Redis, RabbitMQ, MinIO, Mailpit, Kong
pnpm --filter @ryh/consultation-service dev        # http://localhost:3008
pnpm --filter @ryh/consultation-service test       # unit + component tests
pnpm --filter @ryh/consultation-service test:cov   # with the 80% coverage gate
```
