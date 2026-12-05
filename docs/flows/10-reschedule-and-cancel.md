<!-- Generated from tools/generators/flows/flows.py — edit there, then run it. -->

# Flow 10: Reschedule and cancel

Phase 1 · Consulting · Screens RS·01–06 · Services: Scheduling & Booking, Orders & Checkout, Notifications

Move or cancel a booking; the old slot is released only when the new one is confirmed; inside 24 hours a separate policy applies.

```mermaid
sequenceDiagram
    autonumber
    actor C as Client
    participant SC as Scheduling
    participant MQ as Event bus
    participant NO as Notifications
    C->>SC: POST /bookings/{id}/reschedule (new slot, version, Idempotency-Key)
    SC->>SC: hold new slot, confirm, then release old slot (one saga)
    SC->>MQ: booking.rescheduled
    MQ->>NO: updated details + calendar files to client and physician
    C->>SC: POST /bookings/{id}/cancel
    alt more than 24 hours before
        SC->>MQ: booking.cancelled (free)
    else inside 24 hours
        SC-->>C: policy from Settings applies
    end
```

## Steps

1. Pick a new slot; hold it, confirm it, then release the old one (one saga).
2. More than 24 hours before: free reschedule or cancel. Inside 24 hours: the policy in Settings applies.
3. Notify the physician and care team; send updated calendar files.

## Failure paths

- If confirming the new slot fails, the original booking stays untouched.

## Automated tests

[`tests/e2e/src/flows/10-reschedule-and-cancel.e2e-spec.ts`](../../tests/e2e/src/flows/10-reschedule-and-cancel.e2e-spec.ts) — each scenario below is one test. Scenarios are `it.todo` until the flow's services are built, then become real tests in the same pull request.

- [ ] keeps the original booking when the new slot cannot be confirmed
- [ ] releases the old slot only after the new one is confirmed
- [ ] applies the reschedule once for a retried request
- [ ] rejects a reschedule with a stale booking version (409)
- [ ] cancels free of charge more than 24 hours before
- [ ] applies the inside-24-hours policy
- [ ] sends updated calendar files to client and physician
