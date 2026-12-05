# coaching service

Owns the **12-Week Metabolic Reset**: four cohorts a year (winter, spring, summer, fall), 15
places each, 12 weekly live group classes with Dr. Dieter, an assignment and a 5-question quiz
after each class, replays, the calendar and the waitlist.

**Not here:** prices and payments (**commerce**: the program is the `12-week-reset` product,
$1,497 or 3 × $549), emails and texts (**comms**), the replay files (**video**, on Vimeo).

|               |                                                 |
| ------------- | ----------------------------------------------- |
| Package       | `@ryh/coaching`                                 |
| Port          | **3004**                                        |
| Database      | `coaching` (login `coaching_svc`)               |
| Gateway paths | `/v1/coaching/*`, `/v1/admin/coaching/*`        |
| Queue         | `coaching.events`                               |
| Commit scope  | `coaching`, e.g. `feat(coaching): quiz retakes` |

## Run it

```powershell
pnpm infra:up                              # Postgres, RabbitMQ, Kong, …
pnpm --filter @ryh/coaching db:migrate     # tables + the program and its 12 weeks
pnpm --filter @ryh/identity dev            # tokens are checked with identity's keys
pnpm --filter @ryh/commerce dev            # payments (and comms, video for emails and replays)
pnpm --filter @ryh/coaching dev            # http://localhost:3004/health/ready
pnpm --filter @ryh/coaching test
```

First time on a machine whose Postgres existed before this service: create the database once
(root README, "Adding the video, commerce or coaching database").

## How it fits

```mermaid
sequenceDiagram
  participant B as Browser
  participant CH as coaching
  participant CO as commerce
  participant MQ as RabbitMQ
  participant D as Daily
  participant V as video
  participant C as comms
  B->>CH: POST /v1/coaching/cohorts/:id/holds (15 min)
  B->>CO: POST /v1/checkout {metadata: {coachingHoldId, cohortId}}
  CO-->>MQ: commerce.order.confirmed.v1
  MQ->>CH: enrolment (once per event) → coaching.enrolment.confirmed.v1
  MQ->>C: "You're in"
  CH-->>MQ: job: class reminders (day before, hour before)
  B->>CH: POST /v1/coaching/sessions/:id/join → Daily room + token
  CH->>D: job: finished recording? transcript?
  CH-->>MQ: coaching.replay.recorded.v1 {downloadUrl}
  MQ->>V: Vimeo pulls the file
  V-->>MQ: video.replay.ready.v1 {playerUrl}
  MQ->>CH: replay ready
```

## The rules

- **Places.** A hold keeps a place for 15 minutes while the member pays; a new hold replaces the
  old one. Holds and members count against `capacity` (15). A payment that arrives after the
  hold ran out still gets a place (and is logged if it overfills the cohort).
- **Sign-ups** open at `signupsOpenAt` (or straight away). For the first 48 hours only people on
  the waitlist can hold a place (`waitlist_priority`); the job emails them when sign-ups open.
  Sign-ups close when the first class starts.
- **Payments drive the place:** `commerce.order.confirmed` / `reinstated` → active;
  `commerce.installment.overdue` → paused (the dashboard opens, nothing else does);
  `commerce.order.refunded` / `cancelled` → ended. Guests' places move to their new account on
  `identity.guest.provisioned`.
- **Classes** are made when the cohort is created: week 1 at `firstClassAt`, then every 7 days
  at the same local time (7:00 PM ET stays 7:00 PM across the clock change). Members join from
  10 minutes before until 30 minutes after the planned end (or until Dr. Dieter ends it).
  Dr. Dieter can open the room from 30 minutes before; his token starts the cloud recording
  and the transcript, so every class is recorded.
- **After the class:** the assignment and the quiz open. Assignment due: 5 days after the
  class, 11:59 PM local. Quiz target: 3 days after. Late assignments are accepted.
- **Replays:** a job checks Daily every `JOBS_INTERVAL_MS` once a class is over; when the
  recording is there it hands a download link to video (`coaching.replay.recorded.v1`). After
  24 hours without one: no replay. Kept for 12 months after the cohort's last class.
- **Quizzes:** best attempt counts, pass at `passPercent` (80), retakes unlimited. Answers are
  never sent before submitting.
- **Files** (assignment uploads, slides, templates, resources) are private: S3/MinIO or
  Cloudinary "authenticated" files, given out as links that expire. Checked by their first
  bytes: members PDF / PNG / JPG, staff also PPTX; 10 MB.
- **Every event is handled once** (`processed_events` in the same transaction); every event out
  goes through the outbox.

## Layout

```
src/
  config.ts, container.ts, app.ts (createServices), main.ts, migrate.ts, instrument.ts
  db/schema.ts            programs, weeks, assignments, quizzes, cohorts, cohort_sessions,
                          seat_holds, enrolments, attendance, progress, submissions,
                          quiz_attempts, waitlist, calendar_feeds, processed_events, outbox
  shared/                 time zones (time.ts), class dates (timeline.ts), events, outbox
  storage/                private files (S3, Cloudinary, memory) and the upload middleware
  modules/
    program/              staff: weeks, lessons, resources, assignments, quizzes
    cohorts/              landing page, holds, cohorts and classes (staff)
    enrolments/           places from commerce's events; access checks
    classes/              lobby, join, rating, Daily rooms, reminders, recordings → replays
    assignments/          drafts, files, submit, Dr. Dieter's review
    quizzes/              attempts, results, cohort results
    overview/             the dashboard and its tabs
    calendar/             the private calendar feed (.ics)
    waitlist/             join, leave, "sign-ups are open"
    events/               consumed events → the services above
    jobs/                 every minute: reminders, recordings, waitlist
    member.routes.ts, admin.routes.ts
  test/helpers.ts         test app with a movable clock, fake rooms, memory files
drizzle/                  migrations (0001 seeds the program and its 12 weeks)
```

## Settings

| Setting                                                | Default  |                                                                           |
| ------------------------------------------------------ | -------- | ------------------------------------------------------------------------- |
| `COACHING_DATABASE_URL`, `COACHING_DATABASE_SSL`       | —        |                                                                           |
| `COACHING_DATABASE_NAME`, `CREATE_DATABASE_IF_MISSING` | —        | Render's shared Postgres                                                  |
| `CLASSES_PROVIDER`                                     | `fake`   | `daily` for real classes (needs `DAILY_API_KEY`)                          |
| `ALLOW_FAKE_CLASSES`                                   | `false`  | `fake` in production only if `true` (staging)                             |
| `CLASS_JOIN_MINUTES_BEFORE`, `CLASS_MAX_PARTICIPANTS`  | 10, 25   |                                                                           |
| `STORAGE_DRIVER`                                       | `memory` | `s3` (MinIO locally) or `cloudinary` (Render); not `memory` in production |
| `RABBITMQ_URL`, `WAKE_URLS`                            | —        | events in and out; Render: wake comms and video                           |
| `JOBS_INTERVAL_MS`                                     | `60000`  | reminders, recordings, waitlist                                           |
| `APP_URL`, `PUBLIC_API_URL`                            | —        | links in the calendar feed and the test room                              |

With `CLASSES_PROVIDER=fake`, "Join class" opens a test page
(`GET /v1/coaching/dev-room/:name`) and every class "is recorded".

Endpoints: [docs/api-reference.md → The 12-week program](../../docs/api-reference.md#the-12-week-program-coaching).
End-to-end scripts: `bash scripts/e2e/run-all.sh 31 32 33 34`.
