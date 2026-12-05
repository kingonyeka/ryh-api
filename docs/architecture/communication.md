# How services communicate

Two ways, chosen by one question: **does the caller need the answer to finish its own request?**

|                  | Synchronous HTTP                                                                                    | Asynchronous events                                                                    |
| ---------------- | --------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| Use when         | The caller cannot continue without the answer (price a cart, create a payment intent, render a PDF) | Something happened that others may react to (payment succeeded, booking confirmed)     |
| Transport        | REST over HTTP/2 inside the cluster, mutual TLS (Linkerd), short-lived service token                | RabbitMQ topic exchange `ryh.events`, quorum queues, one queue per consumer            |
| Coupling         | Caller depends on callee being up                                                                   | Producer does not know its consumers                                                   |
| Failure handling | Timeout 2 s, up to 3 retries with backoff and jitter **only for idempotent calls**, circuit breaker | At-least-once delivery, inbox deduplication, 5 attempts then dead-letter queue + alert |
| Limit            | No more than two synchronous hops per user request                                                  | No limit; consumers scale independently                                                |

## Synchronous calls in use

```mermaid
flowchart LR
    orders["Orders"] -- "POST /internal/v1/patients" --> identity["Identity"]
    orders -- "POST /internal/v1/payments" --> payments["Payments"]
    orders -- "GET prices, validate promo" --> catalogue["Catalogue"]
    assessment["Assessment"] -- "GET consultation types" --> catalogue
    media["Media"] -- "entitlement check" --> learning["Learning"]
    consultation["Consultation"] -- "POST /internal/v1/files/pdfs" --> files["Files"]
    orders -- "receipt PDF" --> files
    learning -- "certificate PDF" --> files
    identity -- "POST /internal/v1/notifications<br/>(sign-in links)" --> notifications["Notifications"]
    ai["AI"] -- "consent check" --> profile["Client Profile"]
```

Every service also fetches Identity's JWKS (cached for 10 minutes) to verify tokens locally.

## Events

### Envelope

```json
{
  "eventId": "6f1c6c0e-8f54-4a0e-9a8b-0b1d1f2a3c4d",
  "type": "booking.confirmed",
  "version": 1,
  "occurredAt": "2026-11-27T10:30:00.000Z",
  "producer": "scheduling-service",
  "correlationId": "req-2f9a…",
  "causationId": "payment.succeeded:…",
  "subjectId": "bkg_01JD…",
  "data": { "bookingId": "bkg_01JD…", "patientId": "usr_01JD…", "startsAt": "2026-11-26T15:30:00Z" }
}
```

Rules (enforced by `@ryh/messaging` and `@ryh/contracts`):

- **Names** are `<entity>.<past_tense_action>`: `booking.confirmed`, not `ConfirmBooking`.
- **IDs, not health data.** Consumers that need health data call the owning service with their own permissions.
- **Versioned.** A breaking change publishes `version: 2` alongside `1` until every consumer has moved.
- **Tolerant readers.** Consumers ignore fields they do not know.
- **Correlation.** `correlationId` is the original request's `x-request-id`, so one search in the logs shows the whole journey.

### Reliable publishing: the transactional outbox

```mermaid
sequenceDiagram
    participant S as Service
    participant DB as Service database
    participant R as Outbox relay
    participant MQ as RabbitMQ
    S->>DB: BEGIN
    S->>DB: UPDATE booking SET status = 'confirmed'
    S->>DB: INSERT INTO outbox (event)
    S->>DB: COMMIT
    loop every 200 ms (or on NOTIFY)
        R->>DB: SELECT unpublished ORDER BY id LIMIT 100
        R->>MQ: publish (publisher confirms)
        R->>DB: mark published
    end
```

If the service crashes after the commit, the relay still publishes; if it crashes before, there is no change and no event. If the relay crashes between publish and mark, the event goes again, which the inbox absorbs.

### Exactly-once processing: the inbox

```mermaid
sequenceDiagram
    participant MQ as RabbitMQ
    participant C as Consumer
    participant DB as Consumer database
    MQ->>C: deliver event
    C->>DB: BEGIN
    C->>DB: INSERT INTO inbox (event_id, consumer) — unique
    alt already there
        C->>DB: ROLLBACK
        C->>MQ: ack (duplicate, skipped)
    else first time
        C->>DB: apply the change
        C->>DB: COMMIT
        C->>MQ: ack
    end
```

### Failures

```mermaid
flowchart LR
    q["consumer queue"] --> c{"handler"}
    c -- "ok" --> ack["ack"]
    c -- "error" --> retry["retry queue<br/>backoff 1s, 5s, 30s, 2m"]
    retry --> q
    c -- "5th failure" --> dlq["dead-letter queue"] --> alert["alert on-call<br/>replay after fix"]
```

## Long-running processes: sagas

Booking, checkout with credit, rescheduling and refunds span several services. Each is an **orchestrated saga**: one service owns the process state and runs compensating steps when a later step fails.

| Saga             | Orchestrator | Steps                                                                | Compensation                                                                                    |
| ---------------- | ------------ | -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Book and pay     | Orders       | hold slot → create order → payment → confirm booking → room → credit | payment failed or hold expired → release hold, cancel order; late payment with no slot → refund |
| Program checkout | Orders       | reserve credit → payment → spend credit → enrol                      | failure or 30 min → release credit                                                              |
| Reschedule       | Scheduling   | hold new slot → confirm → release old                                | new slot fails → keep original                                                                  |
| Refund           | Orders       | policy check → provider refund → remove access → receipt             | provider rejects → mark failed, alert finance                                                   |

Sequence diagrams for each are in [flows](../flows/README.md).
