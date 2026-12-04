# consultation service

The health assessment and the **Metabolic-Weight Profile**, and **booking** a consultation with
Dr. Dieter (guests and members). Video visits, reports and messages come next (one part at a time).

|               |                                                                         |
| ------------- | ----------------------------------------------------------------------- |
| Package       | `@ryh/consultation`                                                     |
| Port          | **3002**                                                                |
| Database      | `consultation` (login `consultation_svc`)                               |
| Events out    | `consultation.*` through the outbox → RabbitMQ (`ryh.events`)           |
| Gateway paths | `/v1/assessment/questions`, `/v1/assessments`, `/v1/admin/assessments`, |
|               | `/v1/admin/assessment/questions`, `/v1/consultations`, `/v1/bookings`,  |
|               | `/v1/admin/bookings`, `/v1/admin/schedule`                              |
| Events in     | queue `consultation.events`: `commerce.order.*`, `identity.guest.*`     |

## Run it

```powershell
pnpm infra:up
pnpm --filter @ryh/consultation db:migrate
pnpm --filter @ryh/consultation dev     # http://localhost:3002/health/ready
```

End to end (Git Bash): `bash scripts/e2e/run-all.sh 19 20 21`. With comms running, the "Email my
profile" email lands in Mailpit with the PDF attached.

## How the assessment works

1. **Start.** `POST /v1/assessments`. Guests (no account) get a `guestToken`: the app keeps it
   (local storage) and sends it as `X-Assessment-Token`. Members are recognised by their access
   token, and an unfinished assessment is resumed.
2. **Answer**, one question at a time: `PUT /v1/assessments/:id/answers/:key { "value": … }`.
   Each answer is saved immediately (the "Saved" badge); `null` skips ("Skip", "Prefer not to say").
   Height and weight come back with the BMI, so the app can show it as they type.
3. **Review** (`GET /v1/assessments/:id`) and **submit** (`POST …/submit`): the answers are scored
   into a **preliminary** profile. Editing an answer afterwards re-scores it.
4. **Profile** (`GET …/profile`), **PDF** (`GET …/profile/pdf`), **email** (`POST …/profile/email`).
5. **After signing up or paying**, the guest's assessment is claimed by the account
   (`POST …/claim` with the guest token). Unclaimed guest assessments are deleted after 30 days.
6. **On the call**, Dr. Dieter asks his 6 questions; his team records the answers
   (`PUT /v1/admin/assessments/:id/answers/:key`) and completes the profile
   (`POST /v1/admin/assessments/:id/complete`). The member's answers are then locked. Later, the AI
   notetaker will draft those answers from the call transcript for Dr. Dieter to confirm.

## How booking works

1. **Pick a time.** `GET /v1/consultations/availability` lists Dr. Dieter's free times: weekly
   blocks in his zone (New York; Mon/Tue/Wed/Fri/Sat 9–12, 1–5), every 30 minutes, minus time
   off and other bookings, from 2 hours to 60 days ahead. All times are UTC; labels are in the
   viewer's zone, DST included (plain `Intl`, no library).
2. **Hold.** `POST /v1/bookings` holds it for 10 minutes (`status: held`). A Postgres exclusion
   constraint (`bookings_no_overlap`, btree_gist) makes double booking impossible, even with two
   clicks at once: the loser gets `409 slot_taken` and the next free times. Guests get a
   `guestToken` (`X-Booking-Token`). A member's new hold replaces their old one.
3. **Details and pay.** `PUT …/details` returns the `checkout` payload; the app sends it to
   commerce. The booking ID travels as item `metadata`.
4. **Confirmed** when `commerce.order.confirmed.v1` arrives. If the hold had run out and the time
   was taken meanwhile, the booking becomes `conflict` (`consultation.booking.conflict.v1`: staff
   refund or move it). `cancelled` / `refunded` orders cancel the booking.
5. **Guests:** identity creates the account from the order (`identity.guest.provisioned.v1`);
   consultation moves the booking and its assessment onto it, commerce the order, and comms sends
   "You're booked — sign in" with the calendar invite. The link asks for a code (text or email),
   then an optional password.
6. **Expired holds** are released by the job every minute.

## The visit (after paying)

- `visit_state`: scheduled → waiting → admitted → in_progress → completed (or no_show, missed).
- **Waiting room** (ours): check in from 15 minutes before; Dr. Dieter admits; only then does the
  member get a Daily meeting token. Rooms are **private**, made on first join, open 30 minutes
  before and close (everyone removed) an hour after the end. Cloud recording and transcript
  storage are on for the room; only Dr. Dieter's owner token can record. Members never get
  recordings.
- **Reschedule / cancel**: members until 24 hours before (twice); staff any time. Cancelling
  emits `consultation.booking.cancelled.v1` with `refund: true`; commerce refunds the order.
- **Jobs** (every minute): reminders (day before, hour before); close visits that ran out.
- **Calendar feed**: `/v1/calendar/<token>.ics`, one secret link per member (only its hash kept).
- `VIDEO_PROVIDER=daily` + `DAILY_API_KEY` for real calls; `fake` (default) gives a test page (`GET /v1/consultations/dev-room/:name`, only with `fake`).

## Reports (after the call)

1. "End visit" makes the report (`awaiting_transcript`).
2. The transcript arrives from Daily (webhook, only if the member agreed at check-in) or staff
   paste it; Dr. Dieter can add rough notes.
3. **Claude Haiku 5.5** drafts it (Anthropic Messages API, structured outputs: the reply always
   matches the draft format, checked again with zod). It gets the assessment, the open call
   questions, the notes and the transcript, and is told to use nothing else, to flag medical
   issues for Dr. Dieter, and to treat the transcript as data. Runs in the background; retried
   3 times. `AI_PROVIDER=fake` gives a plain test draft.
4. Dr. Dieter confirms the call answers it heard → saved to the assessment, profile "12 of 12".
5. Edits, publishes → comms "Your report is ready". The member reads it or downloads the PDF.
6. Transcripts are deleted 90 days after publishing.

## The questions

| #   | Key                   | Asked   | Section          | Scores (of 32)                                  | Drivers                         |
| --- | --------------------- | ------- | ---------------- | ----------------------------------------------- | ------------------------------- |
| 1   | `main_goal`           | online  | Goals & body     | –                                               | – (primary goal)                |
| 2   | `body`                | online  | Goals & body     | BMI: <25 0 · <30 2 · <35 4 · <40 5 · 6          | Belly & waist; age → life stage |
| 3   | `tried_before`        | online  | History & health | 0 · 1 · 2–3 · 4+ things tried: 0–3              | Weight history                  |
| 4   | `high_blood_pressure` | online  | History & health | Yes: 3                                          | Blood sugar                     |
| 5   | `late_eating`         | online  | Eating habits    | Never 0 … most nights 4                         | Cravings                        |
| 6   | `emotional_eating`    | online  | Eating habits    | Rarely 0 … most days 3                          | Cravings                        |
| 7   | `measurements`        | on call | Measurements     | Waist ÷ height: <0.5 0 · <0.6 2 · 3             | Belly & waist                   |
| 8   | `energy_crashes`      | on call | Lifestyle        | 0–3                                             | Energy crashes                  |
| 9   | `lifestyle`           | on call | Lifestyle        | Low activity 1 · sleep <6.5 h 1 · high stress 1 | Energy crashes, cravings        |
| 10  | `life_stage`          | on call | Lifestyle        | Any (perimenopause, menopause…): 2              | Life stage                      |
| 11  | `blood_sugar_history` | on call | Measurements     | Not checked 1 · borderline/diabetes 2           | Blood sugar                     |
| 12  | `readiness`           | on call | Lifestyle        | – (readiness 1–5)                               | –                               |

- **Levels:** Low 0–7, Mild 8–12, Moderate 13–20, High 21–32.
- **Drivers** are scored 0–5 from what has been answered (`null` until something feeds them):
  4+ High, 3+ Notable, 2+ Mild, else Low. The top three (3 or more) make "What stands out".
- **Recommendation:** Low → Complete Course; Mild or Moderate → Fit Consultation ($149);
  High → Strategy Consultation ($397). Two alternatives are offered each time.
- **Banner:** "Keep taking your medication as prescribed" when they take blood-pressure medication.

This is a **draft for Dr. Dieter to approve**. The rules live in
`src/modules/assessment/question-bank.ts` (questions, points) and `profile.ts` (levels, drivers,
recommendation); every profile stores the version it was scored with. Making them editable in the
admin app comes with the admin screens.

## Layout

```
src/
  modules/
    assessment/
      question-bank.ts     the 12 questions, their validation and scoring
      profile.ts           answers → profile (score, level, drivers, recommendation); pure
      profile-pdf.ts       the profile as a PDF (pdfkit, built-in fonts, no outside service)
      assessment.service.ts  start, answer, submit, claim, email, admin, clean-up
      assessment.routes.ts   member/guest and admin endpoints
    booking/
      visit-types.ts       Fit (30 min) and Strategy (75 min), and their product slugs
      availability.service.ts  free times, next available, the weekly hours and time off
      booking.service.ts   hold, change, details, release, confirm/cancel from orders, expiry
      booking.routes.ts    member/guest and admin endpoints
    events/                commerce and identity events → bookings and assessments
    jobs/                  every minute: expire holds; delete old guest assessments
  shared/time.ts           time zones with Intl (zone → UTC, DST, labels)
  db/schema.ts             assessments, answers, clinicians, availability_rules, time_off,
                           bookings, processed_events, outbox_messages
```

## Settings

| Variable                     | Default                 |                                                           |
| ---------------------------- | ----------------------- | --------------------------------------------------------- |
| `CONSULTATION_DATABASE_URL`  | —                       | its own database                                          |
| `CONSULTATION_DATABASE_NAME` | —                       | Render: the `consultation` database on the shared server  |
| `APP_URL`                    | —                       | links in emails                                           |
| `GUEST_ASSESSMENT_DAYS`      | `30`                    | unclaimed guest assessments are deleted after this        |
| `PROFILE_EMAILS_PER_HOUR`    | `3`                     | "Email my profile" limit per assessment                   |
| `JOBS_INTERVAL_MS`           | `60000`                 | how often the jobs run                                    |
| `BOOKING_HOLD_MINUTES`       | `10`                    | how long a picked time is held                            |
| `BOOKING_SLOT_STEP_MINUTES`  | `30`                    | start times every N minutes                               |
| `BOOKING_MIN_NOTICE_MINUTES` | `120`                   | earliest booking from now                                 |
| `BOOKING_MAX_DAYS_AHEAD`     | `60`                    | latest booking                                            |
| `RABBITMQ_URL`               | —                       | events in and out                                         |
| `VIDEO_PROVIDER`             | `fake`                  | `daily` for real calls (needs `DAILY_API_KEY`)            |
| `DAILY_API_KEY`              | —                       | Daily dashboard → Developers                              |
| `ALLOW_FAKE_VIDEO`           | `false`                 | `fake` in production only if `true` (staging)             |
| `VISIT_CHANGE_CUTOFF_HOURS`  | `24`                    | no member reschedule/refund inside this                   |
| `VISIT_MAX_RESCHEDULES`      | `2`                     | moves per booking                                         |
| `VISIT_CHECK_IN_MINUTES`     | `15`                    | the waiting room opens                                    |
| `PUBLIC_API_URL`             | `http://localhost:8000` | calendar feed links                                       |
| `AI_PROVIDER`                | `fake`                  | `anthropic` for Claude drafts (needs `ANTHROPIC_API_KEY`) |
| `AI_MODEL`                   | `claude-haiku-5-5`      | the model                                                 |
| `ALLOW_FAKE_AI`              | `false`                 | `fake` in production only if `true` (staging)             |
| `DAILY_WEBHOOK_SECRET`       | —                       | the Daily webhook's `hmac` (base64)                       |
| `TRANSCRIPT_RETENTION_DAYS`  | `90`                    | transcripts kept after publishing                         |

Endpoints: [API reference → Health assessment](../../docs/api-reference.md#health-assessment-consultation)
and [Booking a consultation](../../docs/api-reference.md#booking-a-consultation-consultation).
