<!-- Generated from tools/generators/flows/flows.py — edit there, then run it. -->

# Flow 2: Book and pay for a consultation

Phase 1 · Consulting · Screens P2·11–P2·14, P2·49–50 · Services: Scheduling & Booking, Identity & Access, Orders & Checkout, Payments, Consultation, Notifications

The client holds a slot for 10 minutes, enters details, pays by card, Apple Pay, Google Pay or PayPal; the provider webhook confirms payment and the booking, consultation room, credit and confirmation email follow.

```mermaid
sequenceDiagram
    autonumber
    actor C as Client
    participant SC as Scheduling
    participant ID as Identity
    participant OR as Orders
    participant PA as Payments
    participant ST as Stripe / PayPal
    participant MQ as Event bus
    participant CO as Consultation
    participant NO as Notifications
    C->>SC: POST /v1/scheduling/holds (Idempotency-Key)
    SC-->>C: 201 hold, expiresAt = now + 10 min
    C->>OR: POST /v1/orders (holdId, details, Idempotency-Key)
    OR->>ID: find or create patient by email
    OR->>PA: create payment (key = order ID)
    PA->>ST: PaymentIntent / PayPal order (provider idempotency key)
    PA-->>C: client secret / approval URL
    C->>ST: pay (3-D Secure if asked)
    ST->>PA: webhook (signed)
    PA->>PA: verify signature, store event ID once
    PA->>MQ: payment.succeeded
    MQ->>OR: mark paid (pending to paid only)
    OR->>MQ: order.paid, credit.issued
    MQ->>SC: confirm booking from hold
    SC->>MQ: booking.confirmed
    MQ->>CO: prepare consultation room (key = booking ID)
    MQ->>NO: confirmation email + SMS, schedule reminders
```

## Steps

1. Hold the slot for 10 minutes; the countdown reads the server's expiry.
2. Create the order with the client's Idempotency-Key; find or create the patient by email.
3. Create the payment with the order ID as the provider idempotency key.
4. The signed webhook confirms payment; Orders marks the order paid and issues the $149 credit if the type is credited.
5. Scheduling confirms the booking; Consultation prepares the room; Notifications sends the booking email with a 24-hour sign-in link, an SMS and a calendar file.

## Failure paths

- Slot just taken: offer the next free slots (P2·49).
- Card declined: nothing charged, the hold stays, the client retries or changes method (P2·50).
- Payment confirmed after the hold expired: re-check the slot, then confirm, offer a new time or refund automatically.

## Automated tests

[`tests/e2e/src/flows/02-book-and-pay.e2e-spec.ts`](../../tests/e2e/src/flows/02-book-and-pay.e2e-spec.ts) — each scenario below is one test. Scenarios are `it.todo` until the flow's services are built, then become real tests in the same pull request.

- [ ] lists open slots in the client's time zone
- [ ] holds a slot for 10 minutes and returns its expiry
- [ ] returns 409 slot_taken to a second client holding the same slot
- [ ] creates one order for a retried POST with the same Idempotency-Key
- [ ] returns 422 for the same Idempotency-Key with a different body
- [ ] creates the patient at payment, or reuses the existing patient by email
- [ ] rejects a webhook with a bad signature (400) and processes nothing
- [ ] processes a duplicated Stripe webhook exactly once
- [ ] processes a duplicated PayPal webhook exactly once
- [ ] confirms the booking, creates one video room and issues one $149 credit after payment
- [ ] sends exactly one confirmation email and one SMS per booking
- [ ] keeps the hold after a declined card and charges nothing
- [ ] releases the hold and cancels the order when the hold expires unpaid
- [ ] refunds automatically when payment arrives after the slot was taken
- [ ] never puts health data in the email, SMS or Stripe metadata
