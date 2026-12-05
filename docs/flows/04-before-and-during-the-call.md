<!-- Generated from tools/generators/flows/flows.py — edit there, then run it. -->

# Flow 4: Before and during the call

Phase 1 · Consulting · Screens P2·20–30 · Services: Consultation, Client Profile, Scheduling & Booking

Consent, device check, waiting room, admit, running-late notices, questions and shared cards in the call, consent switched off mid-call, reconnect and audio-only fallback.

```mermaid
sequenceDiagram
    autonumber
    actor C as Client
    actor D as Physician
    participant CP as Client Profile
    participant CO as Consultation
    participant SC as Scheduling
    C->>CP: POST consents (AI notes yes or no, time-stamped)
    C->>CO: join call inside join window (10 min before)
    C->>CO: POST /{sessionId}/waiting-room
    CO-->>D: waiting room: device check, AI consent, assessment
    opt doctor running late
        D->>SC: POST running-late
        SC-->>C: new estimate, free reschedule offered
    end
    D->>CO: POST /{sessionId}/admit
    C->>CO: POST questions (live)
    D->>CO: POST cards ("Your BMI"), saved to report
    opt client switches AI notes off
        C->>CP: revoke consent
        CP-->>CO: consent.revoked, recording stops at once
    end
```

## Steps

1. The join link opens 10 minutes before the start.
2. The client chooses AI-assisted or manual notes; the choice is stored with a time stamp.
3. Waiting room until the physician admits; running-late updates offer a free reschedule.
4. Questions, raised hands and shared cards go over our real-time channel and are saved to the session.
5. Recording and AI notes run only with consent; switching either off stops it at once and is logged.

## Failure paths

- Poor connection: automatic reconnect or audio only; the session stays open for the booked window.

## Automated tests

[`tests/e2e/src/flows/04-before-and-during-the-call.e2e-spec.ts`](../../tests/e2e/src/flows/04-before-and-during-the-call.e2e-spec.ts) — each scenario below is one test. Scenarios are `it.todo` until the flow's services are built, then become real tests in the same pull request.

- [ ] refuses a join token before the join window opens
- [ ] records the AI-notes consent with a time stamp and version
- [ ] shows the patient in the physician's waiting room with device check and consent status
- [ ] admits the patient only by the assigned physician
- [ ] publishes a running-late estimate and offers a free reschedule
- [ ] saves in-call questions once per client-generated ID
- [ ] saves a shared card to the report
- [ ] stops recording within seconds when consent is revoked mid-call, and logs it
- [ ] never records when the client chose manual notes
- [ ] keeps the session open for the booked window after a disconnect
