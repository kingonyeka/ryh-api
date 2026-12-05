# Idempotency

Any operation a client, network, job or provider can repeat must give the same result when it runs twice. Three mechanisms, all in shared code so every service behaves the same.

## 1. `Idempotency-Key` on writes (client → API)

Implemented by [`@ryh/idempotency`](../../packages/idempotency). Mark a route with `@Idempotent()`:

```ts
@Post()
@Idempotent()
create(@Body() dto: CreateOrderDto) { … }
```

```mermaid
flowchart TD
    req["POST with Idempotency-Key"] --> valid{"key present and<br/>16–128 safe chars?"}
    valid -- no --> e400["400 validation_failed"]
    valid -- yes --> begin{"store.begin(user + method + route + key,<br/>sha256(method, route, canonical body))"}
    begin -- new --> run["run handler"]
    run -- success --> save["store response for 24 h"] --> ok["2xx"]
    run -- error --> release["release key"] --> err["error (client may retry)"]
    begin -- "completed, same body" --> replay["replay stored response<br/>Idempotent-Replayed: true"]
    begin -- "completed, different body" --> e422["422 idempotency_key_reused"]
    begin -- "in progress" --> e409["409 request_in_progress<br/>Retry-After: 1"]
```

- Keys are scoped by caller and route, so two users can never collide.
- Body hashing uses canonical JSON, so key order does not matter.
- Redis `SET NX PX` makes `begin` atomic; payment routes also keep a PostgreSQL copy.
- Clients generate a UUID per **user action** (not per HTTP attempt) and reuse it on retry.

## 2. Inbox for events and webhooks

Every consumer and webhook handler records the event ID with a unique constraint in the same transaction as its change ([`idempotentConsumer`](../../packages/messaging/src/idempotent-consumer.ts)). A duplicate is acknowledged and skipped.

## 3. Natural keys and unique constraints

Where the business has a natural identity, the database enforces it: one unlock per enrolment and week, one active hold per slot, one receipt per order, one review per visit.

Outbound calls send our own record ID as the provider's idempotency key (Stripe `Idempotency-Key`, PayPal `PayPal-Request-Id`, Paystack reference), so our retries never double-charge or double-refund.

## Register

Every idempotent operation, its key and what a duplicate does. Keep this table in step with the code.

| Operation                      | Service         | Key                                           | Duplicate result                 |
| ------------------------------ | --------------- | --------------------------------------------- | -------------------------------- |
| Save an assessment answer      | Assessment      | Session ID + question ID (upsert)             | Latest answer kept               |
| Submit assessment              | Assessment      | Session ID + rule version                     | Same score returned              |
| Request a sign-in link or code | Identity        | Email or phone + purpose, 45–60 s cooldown    | Not resent inside the cooldown   |
| Use a sign-in link             | Identity        | Token ID, single use                          | "Link expired"                   |
| Create patient at booking      | Identity        | Normalised email (unique)                     | Existing patient reused          |
| Hold a slot                    | Scheduling      | Slot ID (Redis lock + unique active hold)     | Another client gets `slot_taken` |
| Create order                   | Orders          | Idempotency-Key                               | Same order                       |
| Reserve credit                 | Orders          | Credit ID + order ID (unique)                 | Reserved once                    |
| Apply promo code               | Orders          | Order ID + code                               | Applied once                     |
| Create payment                 | Payments        | Order ID as provider key                      | Same payment                     |
| Payment webhook                | Payments        | Provider event ID (unique)                    | 200, skipped                     |
| Instalment charge              | Payments        | Schedule ID + instalment number               | Charged once                     |
| Mark order paid                | Orders          | State machine `pending → paid` only           | No second receipt or credit      |
| Issue receipt                  | Orders          | Order ID                                      | Same receipt number              |
| Issue $149 credit              | Orders          | Source order ID                               | One credit                       |
| Confirm booking                | Scheduling      | Hold ID; unique booking per slot              | Same booking                     |
| Staff payment link             | Orders          | Hold ID                                       | One link; second payment refused |
| Reschedule / cancel            | Scheduling      | Idempotency-Key + booking version             | Applied once                     |
| Upload video to Vimeo          | Video Streaming | Idempotency-Key                               | Same upload ticket               |
| Vimeo transcode webhook        | Video Streaming | x-vimeo-signature + Vimeo video ID            | 200, synced idempotently         |
| Checkout premium video         | Video Streaming | Idempotency-Key                               | Same checkout session            |
| Confirm video purchase         | Video Streaming | Idempotency-Key                               | Same purchase and entitlement    |
| Video payment webhook          | Video Streaming | x-payment-signature + purchase/provider ref   | 200, entitlement ensured once    |
| Video bus events (paid/refund) | Video Streaming | Inbox event ID                                | Skipped if already processed     |
| Consent change                 | Client Profile  | Session + consent type + sequence             | Recorded once, in order          |
| In-call question or card       | Consultation    | Client-generated ID                           | Shown once                       |
| Recording, transcription jobs  | Consultation, AI| Session ID + job type                         | One job                          |
| Draft report                   | AI              | Session + transcript version + prompt version | Existing draft                   |
| Approve report                 | Consultation    | Report ID + version (optimistic lock)         | No change, no second email       |
| Refund                         | Payments        | Refund request ID as provider key             | One refund                       |
| Enrolment / course unlock      | Learning        | Order ID                                      | One enrolment                    |
| Weekly unlock                  | Learning        | Enrolment ID + week                           | Not twice                        |
| Lesson progress                | Learning        | Enrolment + lesson, highest wins              | Never backwards                  |
| Quiz, habit, daily card        | Learning        | Enrolment + item + day                        | Counted once                     |
| Certificate                    | Learning        | Enrolment ID                                  | Same number                      |
| Assignment submission          | Learning        | Client-generated ID                           | One per attempt                  |
| Publish content version        | Learning, Media | Content ID + version                          | Once                             |
| Log weight                     | Health Tracking | Client-generated entry ID                     | One entry                        |
| Report a symptom               | Health Tracking | Client-generated ID                           | One alert                        |
| Send notification              | Notifications   | Event ID + channel + template                 | One per channel                  |
| Reminders                      | Notifications   | Booking ID + reminder type                    | Once                             |
| Send message                   | Messaging       | Client-generated ID                           | Once                             |
| Submit review                  | Reviews         | Booking ID + patient                          | One; edits update it             |
| File upload                    | Files           | Upload ID + checksum                          | Same file                        |
| Ad conversion                  | Analytics       | Order ID as event ID                          | Counted once                     |
| Outbox publish                 | All             | Outbox row ID = event ID                      | Consumers skip                   |
