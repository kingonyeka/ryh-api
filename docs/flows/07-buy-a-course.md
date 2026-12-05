<!-- Generated from tools/generators/flows/flows.py — edit there, then run it. -->

# Flow 7: Buy a self-paced course

Phase 2 · Coaching program · Screens L·A1–L·A4 · Services: Catalogue & Pricing, Orders & Checkout, Payments, Learning

Free first lessons, promo code and tax at checkout, lifetime access, resume where the preview ended.

```mermaid
sequenceDiagram
    autonumber
    actor C as Client
    participant LE as Learning
    participant CA as Catalogue
    participant OR as Orders
    participant PA as Payments
    C->>LE: watch free lessons (progress kept)
    C->>CA: POST /promo-codes/validate
    C->>OR: POST /orders (course, promo, Idempotency-Key)
    OR->>OR: tax line
    OR->>PA: payment
    PA-->>OR: payment.succeeded
    OR-->>LE: order.paid
    LE-->>C: lifetime access, resume at next lesson
```

## Steps

1. Every course opens with free lessons; progress on them is kept.
2. Checkout applies a promo code and tax, then payment.
3. On success the course unlocks for life and the client resumes where the preview ended.

## Failure paths

- An invalid or expired promo code is rejected before payment.

## Automated tests

[`tests/e2e/src/flows/07-buy-a-course.e2e-spec.ts`](../../tests/e2e/src/flows/07-buy-a-course.e2e-spec.ts) — each scenario below is one test. Scenarios are `it.todo` until the flow's services are built, then become real tests in the same pull request.

- [ ] keeps preview progress after purchase
- [ ] applies a valid promo code once and rejects an expired one
- [ ] adds the tax line to the order
- [ ] unlocks lifetime access after payment
- [ ] resumes at the first unwatched lesson
