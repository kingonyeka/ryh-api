<!-- Generated from tools/generators/flows/flows.py — edit there, then run it. -->

# Flow 6: Buy the 12-week program

Phase 2 · Coaching program · Screens P2·46, PC·01–12 · Services: Assessment, Orders & Checkout, Payments, Learning, Notifications

Free previews, a 4-question safety check that can block checkout, the $149 credit applied when signed in, payment in full or by instalments, enrolment with week 1 unlocked now.

```mermaid
sequenceDiagram
    autonumber
    actor C as Client
    participant LE as Learning
    participant AS as Assessment
    participant OR as Orders
    participant PA as Payments
    participant MQ as Event bus
    C->>LE: GET course page, play free previews
    C->>AS: POST /safety-checks (4 yes/no)
    alt any yes
        AS-->>C: blocked: book a consultation or message the care team
        AS->>MQ: safety.flagged
    else all no
        C->>OR: POST /orders (program, Idempotency-Key)
        OR->>OR: reserve unexpired $149 credit (credit + order unique)
        OR->>PA: payment in full or instalment plan
        PA->>MQ: payment.succeeded
        MQ->>OR: credit spent, receipt issued
        OR->>MQ: order.paid
        MQ->>LE: activate enrolment, unlock week 1
    end
```

## Steps

1. Free previews play without purchase.
2. Safety check: any yes blocks checkout and routes to a consultation or the care team.
3. Signed-in clients see their unexpired $149 credit and saved card.
4. Orders reserves the credit, Payments takes payment (full or instalments), Orders marks the credit spent and issues the receipt.
5. Learning activates the enrolment: week 1 now, the rest every Monday; the welcome setup stores learning days, reminder time and channel.

## Failure paths

- Payment fails or checkout is abandoned for 30 minutes: the credit reservation is released.

## Automated tests

[`tests/e2e/src/flows/06-buy-the-program.e2e-spec.ts`](../../tests/e2e/src/flows/06-buy-the-program.e2e-spec.ts) — each scenario below is one test. Scenarios are `it.todo` until the flow's services are built, then become real tests in the same pull request.

- [ ] plays free preview lessons without an enrolment
- [ ] blocks checkout when any safety answer is yes and publishes safety.flagged
- [ ] applies an unexpired $149 credit once
- [ ] does not apply an expired credit
- [ ] prevents the same credit being used in two checkouts at once
- [ ] releases the credit reservation after a failed payment or 30 minutes
- [ ] charges an instalment plan once per instalment
- [ ] activates one enrolment per paid order and unlocks week 1 immediately
- [ ] sends one receipt per order
