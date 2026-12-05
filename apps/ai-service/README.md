<!-- Generated from tools/generators/service/services.json — edit the manifest, then run `pnpm gen:service --docs-only`. -->
# AI service

`@ryh/ai-service` · port `3013` · Phase 1 · Consulting · **holds health data**

Transcription, report drafting by section with transcript sources, assessment narrative, caption and transcript drafts for lessons, translation. Internal only: nothing reaches a patient without human approval.

## Responsibilities and data

| | |
| --- | --- |
| Owns | transcripts; drafts with model and prompt versions |
| Database | `ai` (its own PostgreSQL database; no other service reads it) |
| Designs | GA·06, AD·07 |

## Endpoints

All public routes go through the API gateway at `/v1/ai/…`. `/internal/…` routes are reachable only inside the cluster (service token + mTLS) and are not exposed by the gateway. Webhook routes verify the provider's signature instead of a user token. Live, interactive docs: `http://localhost:3013/docs` (OpenAPI JSON at `/docs/openapi.json`).

| Method | Path | What it does | Who can call it | Idempotency-Key |
| --- | --- | --- | --- | --- |
| `GET` | `/health/live` | Liveness probe (process up) | Public | — |
| `GET` | `/health/ready` | Readiness probe (dependencies up) | Public | — |
| `GET` | `/v1/ai/meta` | Service name, title and phase | Public | — |
| `POST` | `/internal/v1/ai/transcriptions` | Transcribe a recording (consent checked) | Service token (internal only) | Yes |
| `POST` | `/internal/v1/ai/report-drafts` | Draft a consultation report by section with sources | Service token (internal only) | Yes |
| `GET` | `/internal/v1/ai/jobs/{jobId}` | Job status | Service token (internal only) | — |
| `POST` | `/webhooks/assemblyai` | Transcription completed | Provider signature | — |

Errors use [RFC 9457 problem details](../../docs/api/conventions.md#errors) (`application/problem+json`) with a stable `code`. Routes marked *Idempotency-Key: Yes* require the header; see [idempotency](../../docs/architecture/idempotency.md).

## Events

**Publishes** (through its transactional outbox)

- `transcript.ready`
- `report.drafted`

**Consumes** (idempotently, through its inbox)

- `recording.ready`
- `media.ready`

Payload schemas live in [`@ryh/contracts`](../../packages/contracts/src). Events from this service carry IDs only; consumers fetch health data through this service's API with their own permissions.

## Configuration

Shared settings (`DATABASE_URL`, `REDIS_URL`, `RABBITMQ_URL`, `AUTH_*`, `LOG_LEVEL`, `PORT`) are described in [`.env.example`](../../.env.example).

| Variable | Purpose |
| --- | --- |
| `ASSEMBLYAI_API_KEY` | Provider or service setting (required once the integration ships) |
| `OPENAI_API_KEY` | Provider or service setting (required once the integration ships) |
| `AI_PROMPT_VERSION` | Provider or service setting (required once the integration ships) |

## Run and test

```bash
pnpm infra:up                                  # Postgres, Redis, RabbitMQ, MinIO, Mailpit, Kong
pnpm --filter @ryh/ai-service dev        # http://localhost:3013
pnpm --filter @ryh/ai-service test       # unit + component tests
pnpm --filter @ryh/ai-service test:cov   # with the 80% coverage gate
```
