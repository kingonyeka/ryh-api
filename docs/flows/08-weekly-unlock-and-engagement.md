<!-- Generated from tools/generators/flows/flows.py — edit there, then run it. -->

# Flow 8: Weekly unlock, reminders and engagement

Phase 2 · Coaching program · Screens Learning Module page, PC·11, LA·07, LA·10 · Services: Learning, Notifications, Messaging

Every Monday in the learner's time zone the next week unlocks; reminders go on the learner's days and channel; quizzes, habits and daily cards update streaks and badges; 100% issues a certificate.

```mermaid
sequenceDiagram
    autonumber
    participant CRON as Scheduler (Monday 00:00 local)
    participant LE as Learning
    participant MQ as Event bus
    participant NO as Notifications
    participant ME as Messaging
    actor L as Learner
    CRON->>LE: unlock next week (key = enrolment + week)
    LE->>MQ: week.unlocked
    MQ->>NO: reminder on chosen days, time, channel
    NO-->>L: "Week 6 is ready"
    L->>LE: lessons, quiz, habit log, daily card
    LE->>LE: streaks, points, badges (once per item per day)
    LE->>ME: scripted coach check-in
    L->>LE: 100% complete
    LE-->>L: numbered certificate PDF + 90-day roadmap
```

## Steps

1. Every Monday 00:00 in the learner's time zone, unlock the next week (key: enrolment + week).
2. Send reminders on the learner's chosen days and time, by their channel.
3. Lessons, quizzes, habits and daily cards update streaks, points and badges.
4. At 100%, issue a numbered certificate and the 90-day roadmap.

## Failure paths

- A rerun of the unlock job unlocks nothing twice.

## Automated tests

[`tests/e2e/src/flows/08-weekly-unlock-and-engagement.e2e-spec.ts`](../../tests/e2e/src/flows/08-weekly-unlock-and-engagement.e2e-spec.ts) — each scenario below is one test. Scenarios are `it.todo` until the flow's services are built, then become real tests in the same pull request.

- [ ] unlocks the next week at Monday 00:00 in the learner's time zone
- [ ] unlocks nothing twice when the job runs again
- [ ] sends reminders only on the learner's chosen days and channel
- [ ] counts a habit log once per day
- [ ] never lets lesson progress go backwards
- [ ] issues one numbered certificate at 100%
