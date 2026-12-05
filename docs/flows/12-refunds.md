<!-- Generated from tools/generators/flows/flows.py — edit there, then run it. -->

# Flow 12: Refunds

Phase 1 · Consulting · Screens AD·04 · Services: Orders & Checkout, Payments, Scheduling & Booking, Learning, Notifications, Audit

Finance or Support start a refund; policy and permission are checked; the original provider refunds with an idempotency key; access is removed and a refund receipt is sent.

```mermaid
sequenceDiagram
    autonumber
    actor F as Finance admin
    participant OR as Orders
    participant PA as Payments
    participant ST as Stripe / PayPal / Paystack
    participant MQ as Event bus
    F->>OR: POST /orders/{id}/refunds (Idempotency-Key)
    OR->>OR: check policy + refunds:issue
    OR->>MQ: refund.requested
    MQ->>PA: refund via original provider (key = refund request ID)
    PA->>ST: refund
    ST->>PA: webhook (signed)
    PA->>MQ: refund.succeeded
    MQ->>OR: refund receipt
    MQ->>MQ: Learning / Scheduling remove access, Audit records who
```

## Steps

1. Check the refund against policy and the caller's permission.
2. Refund through the original provider with an idempotency key; wait for the webhook.
3. Remove access or the booking, send a refund receipt, record who did it.

## Failure paths

- A duplicated refund request or webhook refunds once.

## Automated tests

[`tests/e2e/src/flows/12-refunds.e2e-spec.ts`](../../tests/e2e/src/flows/12-refunds.e2e-spec.ts) — each scenario below is one test. Scenarios are `it.todo` until the flow's services are built, then become real tests in the same pull request.

- [ ] requires refunds:issue
- [ ] rejects a refund outside the policy
- [ ] refunds once for a retried request
- [ ] processes a duplicated refund webhook once
- [ ] removes course access or the booking after the refund
- [ ] records the refund in the audit log with the staff member
