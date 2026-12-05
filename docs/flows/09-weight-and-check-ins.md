<!-- Generated from tools/generators/flows/flows.py — edit there, then run it. -->

# Flow 9: Weight logging, weekly check-in and symptom alerts

Phase 3 · Streaming and scale · Screens WJ·01–06, P2·47–48 · Services: Health Tracking, Messaging, Notifications

Weight with optional waist, feeling and note; unlikely values confirmed; milestones and streaks; a 6-question weekly check-in; "report a symptom" alerts the care team at once.

```mermaid
sequenceDiagram
    autonumber
    actor P as Patient
    participant HT as Health Tracking
    participant MQ as Event bus
    participant ME as Messaging
    P->>HT: POST /weights (client entry ID)
    alt unlikely value
        HT-->>P: confirm (WJ·03)
    end
    HT->>MQ: weight.logged / milestone.reached
    P->>HT: PUT /checkins/{week} (save and finish later)
    P->>HT: POST /symptoms
    HT-->>P: emergency guidance at once
    HT->>MQ: symptom.reported
    MQ->>ME: urgent item for the care team
```

## Steps

1. Log weight (optionally waist, feeling, note); unlikely values ask the client to confirm.
2. Milestones (first kg, 5%, 10%, goal) and streaks update; the physician sees the trend.
3. Weekly check-in: 6 questions, can be saved and finished later.
4. Report a symptom: urgent care-team item and emergency guidance at once.

## Failure paths

- A retried log with the same client entry ID creates no duplicate.

## Automated tests

[`tests/e2e/src/flows/09-weight-and-check-ins.e2e-spec.ts`](../../tests/e2e/src/flows/09-weight-and-check-ins.e2e-spec.ts) — each scenario below is one test. Scenarios are `it.todo` until the flow's services are built, then become real tests in the same pull request.

- [ ] logs one entry per client entry ID
- [ ] asks for confirmation on an unlikely change
- [ ] publishes milestone.reached once per milestone
- [ ] saves a partial check-in and finishes it later
- [ ] creates one urgent care-team item per symptom report
- [ ] exports history as CSV with the patient's entries only
