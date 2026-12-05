<!-- Generated from tools/generators/service/services.json — edit the manifest, then run `pnpm gen:service --docs-only`. -->
# Scheduling & Booking service

`@ryh/scheduling-service` · port `3007` · Phase 1 · Consulting

Availability for several doctors, time zones, 10-minute slot holds, booking, staff booking on a patient's behalf, reschedule and cancel rules (inside 24 hours), join window, running-late status, reminders and calendar files.

## Responsibilities and data

| | |
| --- | --- |
| Owns | availability; slots; holds; bookings; booking policies |
| Database | `scheduling` (its own PostgreSQL database; no other service reads it) |
| Designs | P2·11, P2·49, RS·01–06, AD·05–06, GA·05 |

## Endpoints

All public routes go through the API gateway at `/v1/scheduling/…`. `/internal/…` routes are reachable only inside the cluster (service token + mTLS) and are not exposed by the gateway. Webhook routes verify the provider's signature instead of a user token. Live, interactive docs: `http://localhost:3007/docs` (OpenAPI JSON at `/docs/openapi.json`).

| Method | Path | What it does | Who can call it | Idempotency-Key |
| --- | --- | --- | --- | --- |
| `GET` | `/health/live` | Liveness probe (process up) | Public | — |
| `GET` | `/health/ready` | Readiness probe (dependencies up) | Public | — |
| `GET` | `/v1/scheduling/meta` | Service name, title and phase | Public | — |
| `GET` | `/v1/scheduling/slots` | Open slots by type, doctor and week, in the caller's time zone | Public | — |
| `POST` | `/v1/scheduling/holds` | Hold a slot for 10 minutes (returns the expiry the countdown reads) | Public | Yes |
| `DELETE` | `/v1/scheduling/holds/{holdId}` | Release a hold | Public | — |
| `GET` | `/v1/scheduling/bookings/me` | My upcoming and past bookings | Patient | — |
| `POST` | `/v1/scheduling/bookings/{bookingId}/reschedule` | Move a booking (old slot released only when the new one is confirmed) | Patient | Yes |
| `POST` | `/v1/scheduling/bookings/{bookingId}/cancel` | Cancel a booking (24-hour policy applies) | Patient | Yes |
| `GET` | `/v1/scheduling/bookings/{bookingId}/calendar.ics` | Calendar file | Signed in (patient or staff) | — |
| `GET` | `/v1/scheduling/calendar` | Team calendar across doctors | Staff · `consultations:read_all` | — |
| `PUT` | `/v1/scheduling/doctors/{doctorId}/availability` | Set a doctor's availability | Staff · `consultations:manage` | — |
| `POST` | `/v1/scheduling/bookings/{bookingId}/running-late` | Publish a new estimated start | Staff · `consultations:manage` | — |

Errors use [RFC 9457 problem details](../../docs/api/conventions.md#errors) (`application/problem+json`) with a stable `code`. Routes marked *Idempotency-Key: Yes* require the header; see [idempotency](../../docs/architecture/idempotency.md).

## Events

**Publishes** (through its transactional outbox)

- `booking.held`
- `booking.confirmed`
- `booking.rescheduled`
- `booking.cancelled`
- `doctor.running_late`

**Consumes** (idempotently, through its inbox)

- `order.paid`
- `order.cancelled`

Payload schemas live in [`@ryh/contracts`](../../packages/contracts/src). 

## Configuration

Shared settings (`DATABASE_URL`, `REDIS_URL`, `RABBITMQ_URL`, `AUTH_*`, `LOG_LEVEL`, `PORT`) are described in [`.env.example`](../../.env.example).

| Variable | Purpose |
| --- | --- |
| `HOLD_TTL_SECONDS` | Provider or service setting (required once the integration ships) |
| `JOIN_WINDOW_MINUTES` | Provider or service setting (required once the integration ships) |

## Run and test

```bash
pnpm infra:up                                  # Postgres, Redis, RabbitMQ, MinIO, Mailpit, Kong
pnpm --filter @ryh/scheduling-service dev        # http://localhost:3007
pnpm --filter @ryh/scheduling-service test       # unit + component tests
pnpm --filter @ryh/scheduling-service test:cov   # with the 80% coverage gate
```
