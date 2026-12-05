<!-- Generated from tools/generators/flows/flows.py — edit there, then run it. -->

# Flow 1: Free assessment

Phase 1 · Consulting · Screens P2·01–P2·10B · Services: Assessment, Catalogue & Pricing, Client Profile

An anonymous visitor answers the assessment, gets a scored Metabolic-Weight Profile and a recommended consultation. Answers autosave and are linked to the patient after payment.

```mermaid
sequenceDiagram
    autonumber
    actor V as Visitor
    participant GW as API gateway
    participant AS as Assessment
    participant CA as Catalogue
    participant MQ as Event bus
    participant CP as Client Profile
    V->>GW: POST /v1/assessments (Idempotency-Key)
    GW->>AS: create anonymous session
    AS-->>V: 201 + session cookie
    loop each question
        V->>AS: PUT /current/answers/{questionId}
        AS-->>V: 200 saved (upsert)
    end
    V->>AS: POST /current/submit
    AS->>AS: score with current rule version (of 32, level, six drivers)
    AS->>CA: GET consultation types
    AS-->>V: 200 profile + recommended consultation
    Note over AS,CP: after payment (flow 2)
    AS->>MQ: assessment.completed (IDs only)
    MQ->>CP: link answers to the patient
```

## Steps

1. Start an anonymous session; the token is an HttpOnly cookie valid 7 days.
2. Save each answer as it is given (upsert by question), so nothing is lost on refresh.
3. Submit: score with the current rule version and return level, drivers, readiness and the recommended consultation.
4. After payment, link the session to the patient and publish `assessment.completed`.

## Failure paths

- Abandoned sessions are deleted after 30 days.
- Skipping the assessment is allowed; the booking then carries no answers.

## Automated tests

[`tests/e2e/src/flows/01-free-assessment.e2e-spec.ts`](../../tests/e2e/src/flows/01-free-assessment.e2e-spec.ts) — each scenario below is one test. Scenarios are `it.todo` until the flow's services are built, then become real tests in the same pull request.

- [ ] starts an anonymous session and returns a session cookie
- [ ] saves each answer and resumes the session with saved answers after a refresh
- [ ] overwrites an answer when the same question is saved again (no duplicates)
- [ ] computes BMI from height and weight in metric and imperial units
- [ ] scores 12 of 12 answers into the documented levels (Low 0–7, Mild 8–12, Moderate 13–20, High 21–32)
- [ ] returns the six drivers and the recommended consultation type
- [ ] replays the same result for a retried submit with the same Idempotency-Key
- [ ] records the scoring rule version with the result
- [ ] links the session to the patient after payment and publishes assessment.completed
- [ ] rejects a second link of the same session to a different patient
- [ ] never logs answers (redaction check on captured logs)
