<!-- Generated from tools/generators/flows/flows.py — edit there, then run it. -->

# Flow 11: Staff book a call for a patient

Phase 1 · Consulting · Screens AD·06 · Services: Scheduling & Booking, Orders & Checkout, Payments, Notifications

Staff pick a type and time; the slot is held and the patient gets a payment link; paying confirms the booking; unpaid links expire and release the slot.

```mermaid
sequenceDiagram
    autonumber
    actor S as Staff
    actor P as Patient
    participant SC as Scheduling
    participant OR as Orders
    participant NO as Notifications
    S->>SC: hold slot for patient
    S->>OR: POST /payment-links (holdId, Idempotency-Key)
    OR->>NO: send payment link
    NO-->>P: email / SMS
    P->>OR: pay link (flow 2, steps 3 to 5)
    Note over SC,OR: unpaid link expires and releases the slot
```

## Steps

1. Staff pick the type and time; Scheduling holds the slot; Orders sends the patient a payment link.
2. Paying the link confirms the booking as in flow 2.

## Failure paths

- An unpaid link expires and releases the slot.

## Automated tests

[`tests/e2e/src/flows/11-staff-books-for-a-patient.e2e-spec.ts`](../../tests/e2e/src/flows/11-staff-books-for-a-patient.e2e-spec.ts) — each scenario below is one test. Scenarios are `it.todo` until the flow's services are built, then become real tests in the same pull request.

- [ ] requires consultations:manage to create a payment link
- [ ] creates one payment link per hold
- [ ] confirms the booking when the link is paid
- [ ] refuses a second payment on the same link
- [ ] releases the slot when the link expires unpaid
