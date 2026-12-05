<!-- Generated from tools/generators/flows/flows.py — edit there, then run it. -->

# Flow 14: Reviews and feedback

Phase 2 · Coaching program · Screens RV·01–05 · Services: Reviews & Feedback, Messaging

Rating and NPS after the call, optional public review (first name and initial only), low ratings open a care-team follow-up within 1 business day.

```mermaid
sequenceDiagram
    autonumber
    actor P as Patient
    participant RV as Reviews
    participant MQ as Event bus
    participant ME as Messaging
    P->>RV: POST /reviews (rating, NPS, share?)
    RV->>MQ: review.submitted
    alt low rating
        RV->>MQ: feedback.negative
        MQ->>ME: care-team follow-up (1 business day)
    end
    P->>RV: PATCH /reviews/{id} (hide or edit)
```

## Steps

1. Rate the call and give an NPS score; sharing a public review is optional.
2. Public reviews show first name and initial only, never health details or weight.
3. A low rating opens a care-team follow-up within 1 business day.

## Failure paths

- A second review for the same visit updates the first.

## Automated tests

[`tests/e2e/src/flows/14-reviews-and-feedback.e2e-spec.ts`](../../tests/e2e/src/flows/14-reviews-and-feedback.e2e-spec.ts) — each scenario below is one test. Scenarios are `it.todo` until the flow's services are built, then become real tests in the same pull request.

- [ ] accepts one review per visit and updates it on a second submit
- [ ] publishes only with the patient's consent, as first name and initial
- [ ] never includes health details in a public review
- [ ] opens a care-team follow-up for a low rating
- [ ] hides a review when the patient asks
