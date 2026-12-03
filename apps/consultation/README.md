# consultation service

The health assessment and the **Metabolic-Weight Profile** today; bookings, video visits with
Dr. Dieter, reports and messages come next (one part at a time).

|               |                                                                         |
| ------------- | ----------------------------------------------------------------------- |
| Package       | `@ryh/consultation`                                                     |
| Port          | **3002**                                                                |
| Database      | `consultation` (login `consultation_svc`)                               |
| Events out    | `consultation.*` through the outbox → RabbitMQ (`ryh.events`)           |
| Gateway paths | `/v1/assessment/questions`, `/v1/assessments`, `/v1/admin/assessments`, |
|               | `/v1/admin/assessment/questions`                                        |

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
    jobs/                  hourly: delete old guest assessments, empty sent PDF events
  db/schema.ts             assessments, assessment_answers, outbox_messages
```

## Settings

| Variable                     | Default   |                                                          |
| ---------------------------- | --------- | -------------------------------------------------------- |
| `CONSULTATION_DATABASE_URL`  | —         | its own database                                         |
| `CONSULTATION_DATABASE_NAME` | —         | Render: the `consultation` database on the shared server |
| `APP_URL`                    | —         | links in emails                                          |
| `GUEST_ASSESSMENT_DAYS`      | `30`      | unclaimed guest assessments are deleted after this       |
| `PROFILE_EMAILS_PER_HOUR`    | `3`       | "Email my profile" limit per assessment                  |
| `JOBS_INTERVAL_MS`           | `3600000` | how often the clean-up runs                              |

Endpoints: [API reference → Health assessment](../../docs/api-reference.md#health-assessment-consultation).
