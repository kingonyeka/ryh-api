<!-- Generated from tools/generators/service/services.json — edit the manifest, then run `pnpm gen:service --docs-only`. -->
# Notifications service

`@ryh/notifications-service` · port `3015` · Phase 0 · Foundations

Email (Resend), SMS (Twilio), in-app and push; templates; reminders; preferences per channel, days and time; delivery tracking and retries. Messages never carry health detail.

## Responsibilities and data

| | |
| --- | --- |
| Owns | templates; preferences; delivery log; in-app feed |
| Database | `notifications` (its own PostgreSQL database; no other service reads it) |
| Designs | P2·14–15, P2·44, LG·04–05, PC·11 |

## Endpoints

All public routes go through the API gateway at `/v1/notifications/…`. `/internal/…` routes are reachable only inside the cluster (service token + mTLS) and are not exposed by the gateway. Webhook routes verify the provider's signature instead of a user token. Live, interactive docs: `http://localhost:3015/docs` (OpenAPI JSON at `/docs/openapi.json`).

| Method | Path | What it does | Who can call it | Idempotency-Key |
| --- | --- | --- | --- | --- |
| `GET` | `/health/live` | Liveness probe (process up) | Public | — |
| `GET` | `/health/ready` | Readiness probe (dependencies up) | Public | — |
| `GET` | `/v1/notifications/meta` | Service name, title and phase | Public | — |
| `GET` | `/v1/notifications` | My in-app notifications feed | Signed in (patient or staff) | — |
| `POST` | `/v1/notifications/{notificationId}/read` | Mark a notification as read | Signed in (patient or staff) | — |
| `GET` | `/v1/notifications/preferences` | My channel preferences | Signed in (patient or staff) | — |
| `PUT` | `/v1/notifications/preferences` | Update channel, days, time and quiet hours | Signed in (patient or staff) | — |
| `POST` | `/internal/v1/notifications` | Send a templated notification (used by services that need a direct send, e.g. sign-in links) | Service token (internal only) | Yes |
| `POST` | `/webhooks/resend` | Email delivery events (delivered, bounced) | Provider signature | — |
| `POST` | `/webhooks/twilio` | SMS status callbacks | Provider signature | — |

Errors use [RFC 9457 problem details](../../docs/api/conventions.md#errors) (`application/problem+json`) with a stable `code`. Routes marked *Idempotency-Key: Yes* require the header; see [idempotency](../../docs/architecture/idempotency.md).

## Events

**Publishes** (through its transactional outbox)

- `notification.sent`
- `notification.failed`

**Consumes** (idempotently, through its inbox)

- `user.registered`
- `booking.confirmed`
- `booking.rescheduled`
- `booking.cancelled`
- `report.approved`
- `order.paid`
- `refund.succeeded`
- `week.unlocked`
- `message.sent`
- `doctor.running_late`

Payload schemas live in [`@ryh/contracts`](../../packages/contracts/src). 

## Configuration

Shared settings (`DATABASE_URL`, `REDIS_URL`, `RABBITMQ_URL`, `AUTH_*`, `LOG_LEVEL`, `PORT`) are described in [`.env.example`](../../.env.example).

| Variable | Purpose |
| --- | --- |
| `RESEND_API_KEY` | Provider or service setting (required once the integration ships) |
| `RESEND_WEBHOOK_SECRET` | Provider or service setting (required once the integration ships) |
| `EMAIL_FROM` | Provider or service setting (required once the integration ships) |
| `TWILIO_ACCOUNT_SID` | Provider or service setting (required once the integration ships) |
| `TWILIO_AUTH_TOKEN` | Provider or service setting (required once the integration ships) |
| `TWILIO_MESSAGING_SERVICE_SID` | Provider or service setting (required once the integration ships) |

## Run and test

```bash
pnpm infra:up                                  # Postgres, Redis, RabbitMQ, MinIO, Mailpit, Kong
pnpm --filter @ryh/notifications-service dev        # http://localhost:3015
pnpm --filter @ryh/notifications-service test       # unit + component tests
pnpm --filter @ryh/notifications-service test:cov   # with the 80% coverage gate
```
