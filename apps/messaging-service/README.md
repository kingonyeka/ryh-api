<!-- Generated from tools/generators/service/services.json — edit the manifest, then run `pnpm gen:service --docs-only`. -->
# Messaging service

`@ryh/messaging-service` · port `3014` · Phase 2 · Coaching program · **holds health data**

Patient and care-team threads by topic (report, billing), attachments, read receipts, response-time targets and scripted coach check-ins, delivered in real time over WebSockets.

## Responsibilities and data

| | |
| --- | --- |
| Owns | threads; messages; coach scripts |
| Database | `messaging` (its own PostgreSQL database; no other service reads it) |
| Designs | P2·33, P2·43, LC·05 |

## Endpoints

All public routes go through the API gateway at `/v1/messages/…`. `/internal/…` routes are reachable only inside the cluster (service token + mTLS) and are not exposed by the gateway. Webhook routes verify the provider's signature instead of a user token. Live, interactive docs: `http://localhost:3014/docs` (OpenAPI JSON at `/docs/openapi.json`).

| Method | Path | What it does | Who can call it | Idempotency-Key |
| --- | --- | --- | --- | --- |
| `GET` | `/health/live` | Liveness probe (process up) | Public | — |
| `GET` | `/health/ready` | Readiness probe (dependencies up) | Public | — |
| `GET` | `/v1/messages/meta` | Service name, title and phase | Public | — |
| `GET` | `/v1/messages/threads` | My threads (patient) or inbox (care team) | Signed in (patient or staff) | — |
| `POST` | `/v1/messages/threads` | Start a thread on a topic | Signed in (patient or staff) | Yes |
| `GET` | `/v1/messages/threads/{threadId}` | Messages in a thread | Signed in (patient or staff) | — |
| `POST` | `/v1/messages/threads/{threadId}/messages` | Send a message (client-generated ID) | Signed in (patient or staff) | Yes |
| `POST` | `/v1/messages/threads/{threadId}/read` | Mark as read | Signed in (patient or staff) | — |

Errors use [RFC 9457 problem details](../../docs/api/conventions.md#errors) (`application/problem+json`) with a stable `code`. Routes marked *Idempotency-Key: Yes* require the header; see [idempotency](../../docs/architecture/idempotency.md).

## Events

**Publishes** (through its transactional outbox)

- `message.sent`
- `message.overdue`

**Consumes** (idempotently, through its inbox)

- `report.approved`
- `feedback.negative`
- `symptom.reported`

Payload schemas live in [`@ryh/contracts`](../../packages/contracts/src). Events from this service carry IDs only; consumers fetch health data through this service's API with their own permissions.

## Configuration

Shared settings (`DATABASE_URL`, `REDIS_URL`, `RABBITMQ_URL`, `AUTH_*`, `LOG_LEVEL`, `PORT`) are described in [`.env.example`](../../.env.example).

| Variable | Purpose |
| --- | --- |
| `REPLY_SLA_BUSINESS_HOURS` | Provider or service setting (required once the integration ships) |

## Run and test

```bash
pnpm infra:up                                  # Postgres, Redis, RabbitMQ, MinIO, Mailpit, Kong
pnpm --filter @ryh/messaging-service dev        # http://localhost:3014
pnpm --filter @ryh/messaging-service test       # unit + component tests
pnpm --filter @ryh/messaging-service test:cov   # with the 80% coverage gate
```
