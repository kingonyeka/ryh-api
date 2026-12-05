# Reclaim Your Health — API

The backend for **Reclaim Your Health (RYH)**: medical weight-loss consultations, a 12-week
course, a shop, and the staff admin that runs it all.

It is **seven Express microservices** behind a **Kong API gateway**, in one TypeScript monorepo.
The client web app and the admin web app are separate frontends that only ever talk to Kong.

> **Frontend developers:** start with [`docs/api-reference.md`](docs/api-reference.md). It lists
> every endpoint, request, response and error code, plus which screen uses which endpoint.

---

## Contents

1. [Status](#status)
2. [Architecture](#architecture)
3. [The seven services](#the-seven-services)
4. [How the services communicate](#how-the-services-communicate)
5. [Major flows, step by step](#major-flows-step-by-step)
6. [Repository layout](#repository-layout)
7. [Getting started (Windows / PowerShell)](#getting-started-windows--powershell)
8. [Everyday commands](#everyday-commands)
9. [Conventions](#conventions)
10. [Security](#security)
11. [Deploying to Render (staging)](#deploying-to-render-staging)

---

## Status

| Part                          | Status                                                                                                                             |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Monorepo tooling              | ✅ pnpm workspaces, Turborepo, TypeScript, ESLint, Prettier, Jest                                                                  |
| Local infrastructure          | ✅ Postgres 17, Redis 8, RabbitMQ 4, Mailpit, MinIO (Compose)                                                                      |
| Shared packages               | ✅ `config`, `logger`, `http`, `auth`, `db`, `events`, `observability`, `testing`                                                  |
| **identity** — auth           | ✅ Sign-up, log-in, sign-in link, forgot password, Google, Apple                                                                   |
| identity — account            | ✅ Profile, photo, email/phone change, password, notifications                                                                     |
| identity — staff & roles      | ✅ Staff log-in with 2FA, invites, roles, permissions, member admin                                                                |
| Kong API gateway              | ✅ Local (`http://localhost:8000`): routing, CORS, rate limits                                                                     |
| **comms**                     | ✅ Email, SMS, in-app inbox, preferences, quiet hours, retries                                                                     |
| **video**                     | ✅ Vimeo (hidden, domain-locked), free for anyone, premium bought or granted, progress, admin uploads                              |
| **commerce**                  | ✅ Products, checkout, Stripe Embedded (USD), Paystack by country, 3 × $549 plans, credits, refunds                                |
| **consultation** — assessment | ✅ Health assessment (guests and members), profile, scoring, PDF, email, Dr. Dieter's call answers                                 |
| consultation — booking        | ✅ Dr. Dieter's times, 10-min holds, guest checkout, account by link + code, calendar invite                                       |
| consultation — visits         | ✅ Waiting room, Daily.co calls, running late, reschedule/cancel (24 h, refunds), reminders, calendar feed                         |
| consultation — reports        | ✅ Transcript (Daily, with consent) → Claude Haiku 5.5 draft → Dr. Dieter reviews, completes 12 of 12, publishes; PDF              |
| **coaching**                  | ✅ 12-week cohorts (4 a year), sign-up + payment, live classes (Daily), replays (Vimeo), assignments, quizzes, calendar, waitlist  |
| platform                      | ⏳ Planned                                                                                                                         |
| Monitoring                    | ✅ Sentry (errors), Grafana Cloud (logs, metrics, traces, uptime, alerts), PostHog: [docs/observability.md](docs/observability.md) |
| Render staging                | ✅ Live: identity, comms, commerce, consultation, video, coaching, Kong; emails via Resend, SMS in logs                            |
| Photo storage                 | ✅ MinIO locally, Cloudinary on Render, S3 on AWS                                                                                  |

---

## Architecture

```mermaid
flowchart LR
  WEB["Client web app"]
  ADMIN["Admin web app"]
  KONG["Kong API gateway<br/>routing, CORS, rate limits, request IDs"]
  MQ[("RabbitMQ")]

  ID["identity :3001"]
  CONS["consultation :3002"]
  COM["commerce :3003"]
  CCH["coaching :3004"]
  CMS["comms :3005"]
  PLT["platform :3006"]
  VID["video :3007"]

  IDDB[("identity DB")]
  CONSDB[("consultation DB")]
  COMDB[("commerce DB")]
  CCHDB[("coaching DB")]
  CMSDB[("comms DB")]
  PLTDB[("platform DB")]
  VIDDB[("video DB")]

  MAIL["Email and SMS<br/>Mailpit, Resend, SendGrid, Twilio"]
  PAY["Payments<br/>Stripe, Paystack"]
  OAUTH["Google and Apple sign-in"]

  WEB --> KONG
  ADMIN --> KONG
  KONG --> ID
  KONG --> CONS
  KONG --> COM
  KONG --> CCH
  KONG --> CMS
  KONG --> PLT
  KONG --> VID

  ID --- IDDB
  CONS --- CONSDB
  COM --- COMDB
  CCH --- CCHDB
  CMS --- CMSDB
  PLT --- PLTDB
  VID --- VIDDB

  ID -.->|events| MQ
  CONS -.->|events| MQ
  COM -.->|events| MQ
  CCH -.->|events| MQ
  VID -.->|events| MQ
  MQ -.->|events| CMS
  MQ -.->|events| CONS
  MQ -.->|events| CCH
  MQ -.->|events| VID

  CMS --> MAIL
  COM --> PAY
  ID --> OAUTH
```

The main ideas:

- **One way in.** Browsers only call Kong. Kong forwards `/v1/auth/*` and `/v1/account/*` to
  identity, `/v1/consultations/*` to consultation, `/v1/videos/*` to video, and so on. Services are never exposed directly.
- **One database per service.** Each service has its own Postgres database and its own login.
  A service never reads another service's tables. If it needs another service's data, it asks
  that service over HTTP or keeps its own copy, updated from events.
- **Identity is the only service that creates tokens.** Every service checks tokens on its own,
  using identity's public keys. A normal request never needs a call to identity.
- **Slow or optional work happens through events.** Sending an email, for example, never blocks
  the request that caused it.
- **Admin isn't a separate service.** Admin endpoints live inside the service that owns the
  data (for example `GET /v1/admin/consultations` in consultation). They are protected by staff
  permissions, and the admin app is just another frontend. Every permission is listed once, in
  [`packages/auth/src/permissions.ts`](packages/auth/src/permissions.ts).

---

## The seven services

| Service          | Port | Owns                                                                                          |
| ---------------- | ---- | --------------------------------------------------------------------------------------------- |
| **identity**     | 3001 | Members and staff, passwords, sign-in methods, sessions, access tokens, roles and permissions |
| **consultation** | 3002 | The health assessment and profile, bookings, visits and calls, reports; later messages        |
| **commerce**     | 3003 | Products and prices, checkout, payments (Stripe, Paystack), installments, orders, refunds     |
| **coaching**     | 3004 | The 12-Week Metabolic Reset: cohorts, live classes, replays, assignments, quizzes, waitlist   |
| **comms**        | 3005 | Every email, SMS and in-app notification for every service: templates, delivery log, inbox    |
| **platform**     | 3006 | Site content and settings, feature flags, audit log, uploads                                  |
| **video**        | 3007 | Standalone videos (3–6 free, premium to buy): catalog, access, playback, watch progress       |

**video vs coaching vs commerce.** The 12-week program lives in coaching (class replays are
stored on Vimeo through video, but coaching decides who watches them). The standalone free
and premium videos live in video. Prices and payments live in commerce: a premium video is sold
as a commerce product pointing at the video's ID, and commerce's `commerce.order.confirmed.v1` event
tells video to grant access. Video never takes money; commerce never decides who can watch.

Each service has the same shape:

```
apps/<service>/
  src/
    main.ts         starts the HTTP server
    migrate.ts      applies database migrations (run before each deploy)
    config.ts       every env var the service reads, validated at start-up
    container.ts    creates long-lived objects once (logger, DB, token tools)
    app.ts          builds the Express app: middleware + routers
    db/schema.ts    Drizzle table definitions
    modules/<feature>/
      <feature>.routes.ts    HTTP: parse the request, call the service, send the response
      <feature>.schemas.ts   Zod schemas for request bodies
      <feature>.service.ts   the business rules
      <feature>.test.ts      tests against a real Postgres
  drizzle/          generated SQL migrations
  Dockerfile
```

---

## How the services communicate

There are three ways, each used for a different job.

### 1. Frontend → Kong → service (HTTP, synchronous)

```mermaid
sequenceDiagram
  participant B as Browser
  participant K as Kong
  participant C as consultation
  B->>K: GET /v1/consultations<br/>Authorization: Bearer access-token
  K->>K: add X-Request-Id, apply rate limit
  K->>C: forward
  C->>C: verify token signature with identity's public key (cached)
  C->>C: check permission, e.g. consultations:read
  C-->>K: 200 JSON
  K-->>B: 200 JSON
```

- The **access token** is a short-lived (15 min) JWT signed by identity with **ES256**.
  It carries `sub` (user ID), `typ` (`client`, `staff` or `service`), `sid` (session ID) and
  `perms` (permissions).
- Each service fetches identity's public keys **once** from `GET /.well-known/jwks.json` and
  caches them (`@ryh/auth` → `remoteJwks`). After that, checking a token is pure CPU work.
- Shared middleware: `authenticate` (valid token?), `requireActorType('staff')`,
  `requirePermission('orders:refund')`.
- `X-Request-Id` is passed through every hop and written in every log line, so you can follow
  one request across services.

### 2. Service → RabbitMQ → service (events, asynchronous)

Used when something happened and other services may want to react: a member registered, a
password changed, an order was paid.

```mermaid
sequenceDiagram
  participant S as identity
  participant DB as identity DB
  participant R as Relay
  participant MQ as RabbitMQ
  participant C as comms
  S->>DB: BEGIN, write the change, write the event to outbox_messages, COMMIT
  R->>DB: read unsent outbox rows
  R->>MQ: publish identity.user.registered.v1
  R->>DB: mark as sent
  MQ->>C: deliver (queue comms.events)
  C->>C: already handled? settings, quiet hours → deliveries + inbox
  C->>C: dispatcher sends the welcome email (Mailpit / Resend / SendGrid)
```

- **Transactional outbox.** The event is saved in the **same database transaction** as the
  change. This means there's never "account created but welcome email lost", or "email sent but
  account rolled back". A relay (`@ryh/events` → `OutboxRelay`, started by each service when
  `RABBITMQ_URL` is set) publishes the saved rows to RabbitMQ afterwards.
- **One exchange, one queue per consumer.** Events go to the `ryh.events` topic exchange with
  the event type as routing key. comms reads `comms.events`. A failed event is retried every
  30 seconds, 5 times, then parked in `comms.events.dead` (visible in the RabbitMQ UI).
- **Event names** follow `<service>.<thing>.<what happened>.v<version>`, for example
  `identity.password.changed.v1`. The version lets a payload change without breaking consumers.
- Consumers must be **idempotent**: an event may be delivered more than once.

Identity's events so far:

| Event                                           | Sent when                            | comms sends                              |
| ----------------------------------------------- | ------------------------------------ | ---------------------------------------- |
| `identity.registration_code.requested.v1`       | Sign-up step 1, or resend            | 6-digit code by SMS and email            |
| `identity.user.registered.v1`                   | An account is created (any way)      | Welcome email + in-app                   |
| `identity.magic_link.requested.v1`              | "Email me a sign-in link"            | Sign-in link email                       |
| `identity.password_reset.requested.v1`          | "Forgot password"                    | Reset link email                         |
| `identity.password.changed.v1`                  | Password reset or changed            | "Your password was changed" + in-app     |
| `identity.contact_change_code.requested.v1`     | Changing email or phone              | Code to the **new** email or number      |
| `identity.contact.changed.v1`                   | Email or phone changed               | Alert to the old email + in-app          |
| `identity.user.updated.v1`                      | Name, photo, time zone… changed      | (updates comms' copy of the contact)     |
| `identity.notification_preferences.updated.v1`  | Notifications tab saved or reset     | (updates comms' copy of the preferences) |
| `identity.user.disabled.v1` / `enabled.v1`      | Staff disabled / re-enabled a member | —                                        |
| `identity.staff.invited.v1`                     | Staff invited (or `staff:create`)    | Invite email (admin app link)            |
| `identity.staff_password_reset.requested.v1`    | Staff "Forgot password"              | Reset link email (admin app link)        |
| `identity.staff.password_changed.v1`            | Staff password reset or changed      | "Your admin password was changed"        |
| `identity.staff.mfa_reset.v1`                   | An admin reset someone's 2FA         | "Two-step verification was reset"        |
| `identity.staff.updated.v1` / `role.changed.v1` | Staff or role edited (audit)         | —                                        |

Commerce's events (payload: the order with its `lines`, each `{ kind, refId, metadata }`):

| Event                             | Sent when                                       | Who reacts                                   |
| --------------------------------- | ----------------------------------------------- | -------------------------------------------- |
| `commerce.order.confirmed.v1`     | First payment in (full, or installment 1)       | consultation, video, coaching: grant access  |
| `commerce.order.paid.v1`          | Paid in full (last installment)                 | —                                            |
| `commerce.payment.succeeded.v1`   | Any payment succeeded                           | comms: receipt email + in-app                |
| `commerce.payment.failed.v1`      | A payment was declined                          | comms: "Payment didn't go through"           |
| `commerce.installment.due.v1`     | 3 days before an installment is due             | comms: reminder with a "Pay now" link        |
| `commerce.installment.overdue.v1` | An installment is 3 days late (order `overdue`) | comms: overdue notice; coaching: pause place |
| `commerce.refund.succeeded.v1`    | A refund went through                           | comms: refund email                          |
| `commerce.order.refunded.v1`      | Fully refunded                                  | consultation, video, coaching: revoke access |
| `commerce.order.cancelled.v1`     | Cancelled before payment, or by staff           | consultation, coaching: release the hold     |
| `commerce.order.reinstated.v1`    | A late payment arrived for a cancelled order    | treat like `confirmed`                       |

Consultation's events:

| Event                                                | Sent when                                   | Who reacts                                  |
| ---------------------------------------------------- | ------------------------------------------- | ------------------------------------------- |
| `consultation.assessment.submitted.v1`               | The online half was submitted (preliminary) | (dashboard, analytics)                      |
| `consultation.assessment.completed.v1`               | Dr. Dieter completed it after the call      | (reports)                                   |
| `consultation.profile.email_requested.v1`            | "Email my profile"                          | comms: the profile email + PDF              |
| `consultation.booking.confirmed.v1`                  | Paid: the booking is confirmed              | comms: "You're booked" + ICS                |
| `consultation.booking.cancelled.v1`                  | Order cancelled or refunded                 | comms: "Booking cancelled"                  |
| `consultation.booking.conflict.v1`                   | Paid after the hold ran out, time taken     | comms: "Find you a new time"                |
| `consultation.booking.rescheduled.v1`                | Moved (member or staff)                     | comms: "New time" + ICS                     |
| `consultation.booking.cancelled.v1` (`refund: true`) | Cancelled 24 h+ ahead, or staff refund      | commerce: refund the order                  |
| `consultation.visit.reminder.v1`                     | Day before / hour before                    | comms: email + in-app                       |
| `consultation.visit.running_late.v1`                 | Dr. Dieter is running late                  | comms: text, in-app, email                  |
| `consultation.visit.admitted.v1`                     | Let in from the waiting room                | comms: text + in-app                        |
| `consultation.visit.completed.v1`                    | Call ended                                  | reports (next part)                         |
| `consultation.visit.no_show.v1` / `missed.v1`        | Never came / call didn't happen             | comms: "We missed you" / "We're sorry"      |
| `consultation.report.published.v1`                   | Report published                            | comms: "Your report is ready" (no contents) |
| `video.access.granted.v1`                            | A premium video bought or given             | comms: "Your video is ready"                |
| `video.completed.v1`                                 | Watched 90%                                 | coaching: lesson ticked                     |

Coaching's events (and the video service's replies):

| Event                                              | Sent when                                 | Who reacts                                     |
| -------------------------------------------------- | ----------------------------------------- | ---------------------------------------------- |
| `coaching.enrolment.confirmed.v1`                  | Paid: the member has a place              | comms: "You're in"                             |
| `coaching.enrolment.paused.v1` / `resumed.v1`      | Instalment overdue / paid                 | comms: "Your place is paused" / "Welcome back" |
| `coaching.enrolment.cancelled.v1`                  | Refunded, cancelled or removed by staff   | comms: "Your place has ended"                  |
| `coaching.class.reminder.v1`                       | Day before / hour before a class          | comms: email, in-app (text the hour before)    |
| `coaching.class.rescheduled.v1` / `cancelled.v1`   | Staff moved or cancelled a class          | comms: email + calendar invite                 |
| `coaching.replay.recorded.v1`                      | Daily finished the class recording        | video: Vimeo fetches it                        |
| `video.replay.ready.v1` / `video.replay.failed.v1` | Vimeo finished (or failed) the replay     | coaching: "Watch replay"                       |
| `coaching.assignment.reviewed.v1`                  | Dr. Dieter left feedback                  | comms: "You have feedback"                     |
| `coaching.waitlist.opened.v1`                      | Sign-ups opened (waitlist first for 48 h) | comms: "Sign-ups are open"                     |

Identity's guest events: `identity.guest.provisioned.v1` (account made from a guest order, with
the sign-in link: commerce, consultation and comms react) and
`identity.sign_in_code.requested.v1` (comms: the code by text or email).

### How comms sends a notification

```mermaid
flowchart LR
  EV[event from any service] --> IN[intake<br/>once per event ID]
  IN --> CAT{catalog:<br/>who, category,<br/>what it says}
  CAT --> PREF{member's<br/>Notifications tab}
  PREF -- email/SMS --> DEL[(deliveries)]
  PREF -- in-app --> BELL[(notifications<br/>the bell)]
  DEL --> DIS[dispatcher<br/>quiet hours · retries]
  DIS --> SG[Mailpit / Resend / SendGrid]
  DIS --> TW[Twilio SMS / logs]
```

- **Account and security messages** (codes, links, password and contact changes) always go out
  and are never held.
- **Everything else has a category** (a row of the Notifications tab: visit reminders,
  reports, payments…). The member's choices decide email, SMS and in-app; "Required" rows
  always email. During quiet hours texts wait until the morning (in the member's time zone);
  visit reminders still come through.
- **Retries:** 30 s, 1 min, 2 min, 4 min, then `failed`. Codes and links are erased from the
  database once a message is sent.

### Adding a notification (when building any service)

1. Publish an event from the service, through its outbox, e.g. `consultation.booking.confirmed.v1`
   with a `userId` (comms already knows the member's email, phone and time zone).
2. In `apps/comms/src/catalog/`, add a definition: the event type, its category, who receives
   it, and the email / SMS / in-app text (see `identity.ts`).
3. Register the list in `apps/comms/src/catalog/index.ts`. comms already listens to
   `identity.#`, `consultation.#`, `commerce.#`, `coaching.#`, `video.#` and `platform.#`.

### 3. Service → service (HTTP, synchronous, rare)

Used only when a service needs an answer right now (for example, commerce asking consultation whether a
consultation slot is still free). The calling service sends a **service token**
(`typ: "service"`) with only the permissions it needs. _Planned: service tokens arrive with
the first service that needs one._

**Rule of thumb:** if the caller can carry on without waiting, use an event. If it needs the
answer to continue, use HTTP.

---

## Major flows, step by step

✅ = built, ⏳ = planned. Endpoint details are in the [API reference](docs/api-reference.md).

### ✅ Sign up (email + phone, 3 steps)

```mermaid
sequenceDiagram
  participant B as Browser
  participant I as identity
  participant MQ as RabbitMQ → comms
  B->>I: POST /v1/auth/register {fullName, email, phone}
  I->>I: email/phone free? save registration + hashed 6-digit code
  I-->>MQ: registration_code.requested (code by SMS + email)
  I-->>B: 201 {registrationId, phoneMasked, codeExpiresAt, resendAvailableAt}
  B->>I: POST /v1/auth/register/verify {registrationId, code}
  I-->>B: 200 {registrationToken}
  B->>I: POST /v1/auth/register/complete {registrationToken, password}
  I->>I: create user (email + phone verified), hash password (Argon2id), start session
  I-->>MQ: user.registered (welcome email)
  I-->>B: 201 {accessToken, user} + Set-Cookie ryh_refresh
```

- The code is valid for 10 minutes, can be resent after 30 seconds, and allows 5 wrong tries.
- Nothing is created in `users` until step 3, so abandoned sign-ups don't leave half-made
  accounts behind.

### ✅ Log in, stay logged in, log out

1. `POST /v1/auth/login` → access token in the body, refresh token in an **httpOnly cookie**
   (`ryh_refresh`, only sent to `/v1/auth/*`).
2. The frontend keeps the access token **in memory** and sends it as `Authorization: Bearer`.
3. When a call answers `401 token_expired`, the frontend calls `POST /v1/auth/refresh`. The
   browser sends the cookie automatically; identity returns a new access token and **rotates**
   the cookie.
4. If an old refresh token is ever reused (a sign it was stolen), identity ends that whole
   session.
5. "Keep me logged in" = 30-day cookie. Otherwise the cookie disappears when the browser closes,
   and the server also ends the session after 12 hours.
6. 5 wrong passwords → log-in paused for 15 minutes (`423 account_locked`).
7. `POST /v1/auth/logout` ends this device's session and clears the cookie.

### ✅ Passwordless (sign-in link)

`POST /v1/auth/magic-link` → event → comms emails a link to
`APP_URL/auth/sign-in-link?token=…` → that page calls `POST /v1/auth/magic-link/verify` →
signed in. The link works once and expires after 15 minutes. A new link cancels older ones.

### ✅ Forgot password

`POST /v1/auth/password/forgot` (always `202`, so nobody can use it to find out who has an
account) → email with `APP_URL/auth/reset-password?token=…` → the page calls
`/password/reset/check` (good, or `410` expired) → `POST /v1/auth/password/reset`. The new
password is saved, **every device is signed out**, and `password.changed` is sent.

### ✅ Google and Apple

The frontend gets an **ID token** from Google or Apple and sends it to `POST /v1/auth/google`
or `/apple`. Identity verifies it against the provider's public keys and checks that it was
issued for our client ID. Then:

- account already linked → log in;
- the same verified email already has an account → link, then log in;
- otherwise → create the account (`201`, `isNewUser: true`).

These endpoints stay switched off (`503 provider_not_configured`) until `GOOGLE_CLIENT_IDS` /
`APPLE_CLIENT_IDS` are set.

### ✅ Pay for anything (commerce)

```mermaid
sequenceDiagram
  participant B as Browser
  participant K as Kong
  participant CO as commerce
  participant P as Stripe (USD) / Paystack (NGN)
  participant MQ as RabbitMQ
  B->>K: POST /v1/checkout (Idempotency-Key) {currency, items, installments}
  K->>CO: forward
  CO->>CO: order + installments + payment (pending), in one transaction
  CO->>P: create a hosted checkout
  CO-->>B: 201 {order, payment.checkoutUrl}
  B->>P: pays on the provider's page
  P-->>B: back to APP_URL/checkout/complete?order=…
  P->>K: POST /v1/webhooks/stripe or /paystack (signed)
  K->>CO: forward
  CO->>CO: check signature, de-duplicate, re-fetch from the provider, apply (row lock)
  CO-->>MQ: commerce.order.confirmed.v1, commerce.payment.succeeded.v1 (outbox)
```

- **Two providers, one API.** The currency picks the provider: USD → Stripe, NGN → Paystack
  (`PAYMENT_PROVIDER_USD`, `PAYMENT_PROVIDER_NGN`). `fake` is a test checkout page with Pay and
  "Card declined" buttons for local work and staging before real keys.
- **Money is in minor units** (cents, kobo). `15000` USD = $150.00.
- **Never charged twice.** Checkout and "Pay now" need an `Idempotency-Key` (a UUID per click):
  the same key replays the first answer. Webhooks are de-duplicated by event ID, and a payment
  is applied under a row lock, so a webhook and the return page can't both count it.
- **The provider is the source of truth.** A webhook is only a hint: commerce re-fetches the
  payment, checks the amount and currency, then applies it. A job re-checks payments whose
  webhook never came, and `POST /v1/orders/:id/sync` checks on demand (the "complete" page).
- **Installments** (the 12-week program: 3). The first is paid at checkout; the rest are due
  every 30 days. A reminder goes 3 days before; 3 days late makes the order `overdue`. Members
  pay with `POST /v1/orders/:id/installments/:n/pay`.
- **Receipts** get numbers like `RYH-2026-000042`, as JSON or a printable page.
- **Refunds** by staff (`orders:refund`), full or partial, with an `Idempotency-Key`.

Details: [`apps/commerce/README.md`](apps/commerce/README.md).

### ✅ Health assessment and Metabolic-Weight Profile

```mermaid
sequenceDiagram
  participant B as Browser (guest or member)
  participant CA as consultation
  participant MQ as RabbitMQ
  participant CM as comms
  B->>CA: POST /v1/assessments (guests get a token)
  loop 6 questions, each saved as it's answered
    B->>CA: PUT /v1/assessments/:id/answers/:key
  end
  B->>CA: POST /v1/assessments/:id/submit
  CA-->>B: preliminary profile (score of 32, drivers, recommendation)
  B->>CA: GET …/profile/pdf · POST …/profile/email
  CA-->>MQ: consultation.profile.email_requested.v1 (PDF attached)
  MQ->>CM: email with the PDF
  Note over CA: On the call, Dr. Dieter asks his 6 questions,<br/>staff record the answers and complete the profile
```

- **12 questions in two halves.** 6 online (anyone, no account needed), 6 from Dr. Dieter's
  bank, asked out loud on the call. The online half gives a preliminary profile; with the call
  answers it becomes the full profile ("12 of 12").
- **Scoring (draft for Dr. Dieter to approve):** points out of 32 (Low 0–7, Mild 8–12,
  Moderate 13–20, High 21–32) and 6 drivers scored 0–5. Low → Complete Course, Mild/Moderate →
  Fit Consultation, High → Strategy Consultation.
- **Guests** keep a secret token (`X-Assessment-Token`). After they sign up or pay, the
  assessment is claimed by their account. Guest assessments nobody claims are deleted after 30 days.
- **PDF** made on our own server (pdfkit, nothing sent outside); "Email my profile" sends it
  through comms as an attachment (3 an hour per assessment).

Details: [`apps/consultation/README.md`](apps/consultation/README.md).

### ✅ Book and pay for a consultation (guest)

```mermaid
sequenceDiagram
  participant B as Browser
  participant CA as consultation
  participant CO as commerce
  participant MQ as RabbitMQ
  participant CM as comms
  participant ID as identity
  B->>CA: POST /v1/bookings (time) → held 10 min + guestToken
  B->>CA: PUT /v1/bookings/:id/details → checkout payload
  B->>CO: POST /v1/checkout (bookingId in metadata, guest details)
  Note over CO: payment provider confirms (webhook)
  CO-->>MQ: commerce.order.confirmed.v1 (no user yet)
  MQ->>CA: confirm the booking
  MQ->>ID: create the account + sign-in link
  ID-->>MQ: identity.guest.provisioned.v1
  MQ->>CO: order → account
  MQ->>CA: booking + assessment → account
  MQ->>CM: "You're booked — sign in" + calendar invite
  B->>ID: POST /v1/auth/booking-link → code (text or email) → confirm (+ password)
```

_Members skip the identity steps and get "You're booked" with the invite. The booking ID travels
as checkout item `metadata` and comes back in the event's `lines`._

### ✅ The consultation call (visit)

```mermaid
sequenceDiagram
  participant B as Browser (member)
  participant CA as consultation
  participant DR as Dr. Dieter (admin app)
  participant D as Daily.co
  participant MQ as RabbitMQ
  participant CM as comms
  CA-->>MQ: reminders (a day and an hour before)
  MQ->>CM: reminder email and SMS
  B->>CA: POST /v1/bookings/:id/visit/check-in (from 15 min before, with transcript consent)
  DR->>CA: POST /v1/admin/visits/:id/join, then /admit
  CA-->>MQ: consultation.visit.admitted.v1 (comms: "Dr. Dieter is ready for you")
  B->>CA: POST /v1/bookings/:id/visit/join → private room + meeting token
  B->>D: the call
  DR->>CA: POST /v1/admin/visits/:id/complete (or /no-show)
```

_Reschedule (`POST /v1/bookings/:id/reschedule`, up to 2 times) and cancel (`POST /v1/bookings/:id/cancel`, which commerce refunds) close 24 h before the visit. Dr. Dieter can send "running late". `GET /v1/calendar/:token` is a calendar feed._

### ✅ After the call: the report

```mermaid
sequenceDiagram
  participant D as Daily.co
  participant CA as consultation
  participant AI as Claude Haiku 5.5
  participant DR as Dr. Dieter (admin app)
  participant MQ as RabbitMQ
  participant CM as comms
  participant B as Browser (member)
  D->>CA: POST /v1/webhooks/daily (transcript ready, only with consent)
  CA->>AI: draft the report (in the background, up to 3 tries)
  DR->>CA: GET /v1/admin/visits/:id/report, then edit and record the call answers (12 of 12)
  DR->>CA: POST /v1/admin/visits/:id/report/publish
  CA-->>MQ: consultation.report.published.v1
  MQ->>CM: "Your report is ready" (no health details)
  B->>CA: GET /v1/reports/:id, /pdf
```

_Without consent there is no transcript: Dr. Dieter adds his notes and the draft uses those. Transcripts are deleted 90 days after publishing (`TRANSCRIPT_RETENTION_DAYS`)._

### ✅ Buy and watch a premium video

```mermaid
sequenceDiagram
  participant B as Browser
  participant V as video
  participant CO as commerce
  participant MQ as RabbitMQ
  participant P as Vimeo
  B->>V: GET /v1/videos (free / owned / locked per video)
  B->>CO: POST /v1/checkout {productId}
  Note over CO: payment provider confirms (webhook)
  CO-->>MQ: commerce.order.confirmed.v1 {lines: [{kind: "video", refId}]}
  MQ->>V: grant access (video_entitlements, idempotent)
  V-->>MQ: video.access.granted.v1 (comms: "Your video is ready")
  B->>V: POST /v1/videos/:id/playback (owner?)
  V-->>B: Vimeo player URL
  B->>P: plays (only on our domains)
  B->>V: PUT /v1/videos/:id/progress (every ~15 s)
```

A refund (`commerce.order.refunded.v1`) revokes access. Videos are hidden on vimeo.com and
embeddable only on our domains. Details: [`apps/video/README.md`](apps/video/README.md).

### ✅ The 12-week program (coaching)

Four cohorts a year (winter, spring, summer, fall), 15 places each, 12 weekly live classes with
Dr. Dieter, each followed by an assignment and a 5-question quiz.

```mermaid
sequenceDiagram
  participant B as Browser
  participant CH as coaching
  participant CO as commerce
  participant MQ as RabbitMQ
  participant D as Daily
  participant V as video
  B->>CH: GET /v1/coaching/cohorts ("Pick your start date")
  B->>CH: POST /v1/coaching/cohorts/:id/holds (place held 15 min)
  CH-->>B: checkout {productSlug, metadata}
  B->>CO: POST /v1/checkout (in full, or 3 × $549)
  CO-->>MQ: commerce.order.confirmed.v1
  MQ->>CH: place confirmed → coaching.enrolment.confirmed.v1 (comms: "You're in")
  B->>CH: POST /v1/coaching/sessions/:id/join (from 10 min before)
  CH->>D: private room + token (Dr. Dieter's starts the recording)
  Note over CH: after the class: assignment and quiz open
  CH->>D: job: finished recording + transcript
  CH-->>MQ: coaching.replay.recorded.v1 {downloadUrl}
  MQ->>V: Vimeo pulls the file (private, our domains only)
  V-->>MQ: video.replay.ready.v1 {playerUrl}
  MQ->>CH: "Watch replay" (kept 12 months)
```

- **Payments** go through commerce; a missed instalment pauses the place (the dashboard still
  opens, the course doesn't), paying resumes it, a refund ends it.
- **Waitlist:** people on it hear first when sign-ups open and choose first for 48 hours.
- **Calendar:** one private link (Google, Apple, Outlook) with every class, due date and quiz.
- Details: [`apps/coaching/README.md`](apps/coaching/README.md).

### ✅ Staff (admin app) access

Staff are separate from members (own tables, cookie and endpoints under `/v1/staff/*`), and
**every staff member uses an authenticator app (2FA)**. Nobody signs up as staff.

```mermaid
sequenceDiagram
  autonumber
  participant T as Terminal / start-up
  participant I as identity
  participant C as comms
  participant A as Admin app
  T->>I: staff:create (or BOOTSTRAP_ADMIN_* at start-up): first super admin
  I->>C: identity.staff.invited.v1
  C-->>A: invite email: /auth/accept-invite?token=…
  A->>I: POST /v1/staff/auth/invite/accept (password)
  I-->>A: { mfa: "setup", mfaToken }
  A->>I: POST /v1/staff/auth/mfa/setup → QR code
  A->>I: POST /v1/staff/auth/mfa/setup/confirm (6-digit code)
  I-->>A: accessToken (typ: staff, perms) + recovery codes + staff cookie
  A->>I: POST /v1/admin/staff/invites (invite colleagues with roles)
```

- **Roles** are named sets of permissions (e.g. "Support": `members:read`, `members:manage`).
  The **Super admin** role has every permission, including future ones, and can't be changed.
- **Staff tokens** carry `typ: "staff"` and the permissions from their roles. Each service
  protects its `/v1/admin/*` routes with `requirePermission('…')`.
- **Safety rules:** you can only give or remove permissions you hold yourself; there is always
  one active super admin; nobody can deactivate themselves or reset their own 2FA; deactivating
  someone signs them out everywhere.
- Endpoints: [API reference → Admin app](docs/api-reference.md#admin-app-staff-sign-in).

---

## Repository layout

```
ryh-api/
├── apps/
│   ├── gateway/             Kong: kong.template.yml (routes, plugins), Dockerfile
│   ├── identity/            the identity service
│   ├── comms/               the comms service (email, SMS, in-app notifications)
│   ├── video/               the video service (free and premium videos)
│   ├── commerce/            the commerce service (checkout, payments, installments, orders)
│   ├── consultation/        the consultation service (assessment, bookings, visits, reports)
│   ├── coaching/            the coaching service (the 12-week program: cohorts, classes, replays)
│   └── platform/            planned service (empty for now)
├── packages/                shared code, used by every service
│   ├── config/   @ryh/config   load + validate env vars with Zod
│   ├── logger/   @ryh/logger   pino JSON logs, secrets redacted
│   ├── http/     @ryh/http     Express base app, errors (RFC 9457), validation, CORS, health
│   ├── auth/     @ryh/auth     ES256 signing (identity only), verification, JWKS, middleware
│   ├── db/       @ryh/db       Drizzle + pg connection, migrations, error helpers
│   ├── events/   @ryh/events   RabbitMQ publish/consume, outbox relay, dead letters, tracing
│   ├── observability/ @ryh/observability  OpenTelemetry, Sentry, PostHog (docs/observability.md)
│   └── testing/  @ryh/testing  test keys and a silent logger
├── infra/
│   ├── docker-compose.yml   Postgres, Redis, RabbitMQ, Mailpit, MinIO for local development
│   ├── grafana/             the Grafana dashboard (import it in Grafana Cloud)
│   └── postgres/init.sql    one database + one login per service (7)
├── docs/
│   ├── api-reference.md     every endpoint, for the frontend
│   ├── observability.md     monitoring: accounts, keys, dashboard, alerts, day to day
│   └── testing-with-curl.md every flow as curl commands (no Postman)
├── scripts/e2e/             one end-to-end test script per flow (run-all.sh runs them all)
├── scripts/otel-sink.mjs    local stand-in for Grafana, Sentry and PostHog (pnpm otel:sink)
├── scripts/check-images.sh  checks each Dockerfile copies every package its service needs
├── .env.example             every variable, with safe local defaults
└── turbo.json, pnpm-workspace.yaml, tsconfig.base.json, eslint.config.mjs, …
```

---

## Getting started (Windows / PowerShell)

### Prerequisites

- **Node.js 22 or newer** (`node -v`)
- **pnpm**: `corepack enable` (the exact version is pinned in `package.json`)
- **Docker Desktop**, running
- **Git**

### First-time setup

```powershell
git clone <repo-url> ryh-api
cd ryh-api
pnpm install

# 1. .env: copies .env.example and generates the signing key and TOKEN_HASH_SECRET
pnpm env:init

# 2. Start Postgres, Redis, RabbitMQ, Mailpit, MinIO and Kong; build; create every service's tables;
#    add the example products
pnpm local:up

# 3. Run identity (and, in more terminals, comms, video, commerce and consultation)
pnpm --filter @ryh/identity dev
pnpm --filter @ryh/comms dev
pnpm --filter @ryh/video dev
pnpm --filter @ryh/commerce dev
pnpm --filter @ryh/consultation dev

# 4. (Admin app work) make yourself a super admin; open the printed link in the admin app
pnpm staff:create --email you@example.com --name "Your Name"
```

Then check it: <http://localhost:3001/health/ready> should answer
`{"status":"ok","checks":{"database":"ok"}}`.

The frontend calls the **gateway**, <http://localhost:8000>, never a service port. To check the
whole path (CORS, request IDs, sign-up → log-in → refresh → log-out through Kong):

```powershell
pnpm --filter @ryh/identity smoke:gateway
```

To see the emails and texts, run comms in another terminal (once: create its tables):

```powershell
pnpm --filter @ryh/comms db:migrate
pnpm --filter @ryh/comms dev
```

Emails land in Mailpit (<http://localhost:8025>); texts are printed in the comms terminal
(`SMS_DRIVER=log`). Sign-up codes and links are also printed in the identity terminal
(`DEV_LOG_AUTH_SECRETS=true`, local only; identity refuses to start with it in production).

### Adding the video, commerce or coaching database (machines set up before those services)

`infra/postgres/init.sql` only runs when Postgres starts with an empty volume. If your Postgres
already existed, create the missing database once (for commerce or coaching, swap `video` for
`commerce` or `coaching`):

```powershell
docker compose -f infra/docker-compose.yml exec postgres psql -U ryh_admin -d postgres -c "CREATE ROLE video_svc LOGIN PASSWORD 'video_dev'" -c "CREATE DATABASE video OWNER video_svc" -c "REVOKE CONNECT ON DATABASE video FROM PUBLIC"
pnpm gateway:reload
```

(Or `pnpm infra:reset` then `pnpm infra:up`, which deletes all local data.)

### Local tools

| Tool             | URL                      | Login                                             |
| ---------------- | ------------------------ | ------------------------------------------------- |
| RabbitMQ UI      | <http://localhost:15672> | `ryh` / `ryh_dev`                                 |
| Mailpit (emails) | <http://localhost:8025>  | —                                                 |
| Kong gateway     | <http://localhost:8000>  | — (Admin API, read-only: <http://localhost:8001>) |
| Postgres         | `localhost:5432`         | see `infra/postgres/init.sql`                     |
| MinIO (photos)   | <http://localhost:9001>  | `ryh_minio` / `ryh_minio_dev`                     |

---

## Everyday commands

| Command                                           | What it does                                            |
| ------------------------------------------------- | ------------------------------------------------------- |
| `pnpm infra:up` / `infra:down`                    | Start / stop local infrastructure                       |
| `pnpm infra:reset`                                | Stop **and delete** all local data (fresh start)        |
| `pnpm --filter @ryh/identity dev`                 | Run identity with auto-reload                           |
| `pnpm --filter @ryh/identity test`                | Identity's tests (needs `infra:up`)                     |
| `pnpm --filter @ryh/identity db:generate`         | Create a migration after changing `db/schema.ts`        |
| `pnpm --filter @ryh/identity db:migrate`          | Apply migrations locally                                |
| `pnpm build` / `lint` / `typecheck` / `test`      | Run across every package (Turborepo, cached)            |
| `pnpm format` / `format:check`                    | Prettier                                                |
| `pnpm gateway:check`                              | Kong validates `apps/gateway/kong.template.yml`         |
| `pnpm gateway:reload`                             | Restart Kong after editing its routes or plugins        |
| `pnpm gateway:logs`                               | Follow Kong's logs                                      |
| `pnpm --filter @ryh/identity smoke:gateway`       | End-to-end auth check through Kong                      |
| `bash scripts/e2e/run-all.sh` (Git Bash)          | Every flow end to end (see `docs/testing-with-curl.md`) |
| `pnpm --filter @ryh/comms dev`                    | Run comms with auto-reload (port 3005)                  |
| `pnpm --filter @ryh/comms test`                   | Comms' tests (needs `infra:up`)                         |
| `pnpm --filter @ryh/comms db:migrate`             | Apply comms' migrations locally                         |
| `pnpm --filter @ryh/video dev`                    | Run video with auto-reload (port 3007)                  |
| `pnpm --filter @ryh/video test`                   | Video's tests (needs `infra:up`)                        |
| `pnpm --filter @ryh/video db:generate`            | Video migration after changing its schema               |
| `pnpm --filter @ryh/video db:migrate`             | Apply video's migrations locally                        |
| `pnpm --filter @ryh/commerce dev`                 | Run commerce with auto-reload (port 3003)               |
| `pnpm --filter @ryh/commerce test`                | Commerce's tests (needs `infra:up`)                     |
| `pnpm --filter @ryh/commerce db:generate`         | Commerce migration after changing its schema            |
| `pnpm --filter @ryh/commerce db:migrate`          | Apply commerce's migrations locally                     |
| `pnpm db:seed` (or `--filter @ryh/commerce seed`) | Add the example products (safe to run again)            |
| `pnpm --filter @ryh/consultation dev`             | Run consultation with auto-reload (port 3002)           |
| `pnpm --filter @ryh/consultation test`            | Consultation's tests (needs `infra:up`)                 |
| `pnpm --filter @ryh/consultation db:migrate`      | Apply consultation's migrations locally                 |
| `pnpm events:dead list` / `replay` / `discard`    | Dead-letter queues (see `docs/observability.md`)        |
| `pnpm otel:sink`                                  | Local stand-in for Grafana, Sentry and PostHog          |
| `pnpm check:images`                               | Each Dockerfile copies every package (after `build`)    |

Build the identity image (from the repo root):

```powershell
docker build -f apps/identity/Dockerfile -t ryh-identity .
```

---

## Conventions

- **Branches:** `feat/<thing>`, `fix/<thing>`, `chore/<thing>`, `docs/<thing>`. Never commit
  straight to `main`; every change goes through a PR.
- **Commits:** [Conventional Commits](https://www.conventionalcommits.org), checked by
  commitlint, e.g. `feat(identity): google and apple sign-in`. Scopes: `identity`, `consultation`,
  `commerce`, `coaching`, `comms`, `platform`, `video`, `shared`, `gateway`, `infra`, `ci`,
  `docs`, `deps`, `repo`. Use several `-m` parts, each line under 100 characters.
- **Errors:** always RFC 9457 problem details with a stable `code`. The frontend branches on
  `code`, never on the message text.
- **Validation:** every request body is parsed with Zod (`parse(schema, req.body)`) before use.
- **Config:** every env var is declared in the service's `config.ts`. A missing or invalid value
  stops the service at start-up, with the variable named in the error.
- **Tests:** they run against a real Postgres and the coverage gate is 80% (identity is at ~99%).
- **Times:** stored and returned as ISO 8601 UTC.

---

## Security

- **Passwords:** Argon2id (OWASP settings: 19 MiB memory, 2 iterations), 8–128 characters with
  a number and an uppercase letter.
- **Codes, links and refresh tokens:** stored only as HMAC-SHA256 hashes (`TOKEN_HASH_SECRET`),
  compared in constant time, and single-use.
- **Access tokens:** ES256, 15 minutes. The private key exists only in identity.
- **Refresh tokens:** httpOnly, `Secure`, `SameSite` cookie scoped to `/v1/auth`. Rotated on
  every use, with reuse detection.
- **CORS:** handled once, at Kong, for every service (`CORS_VIA_GATEWAY=true`), so even Kong's
  own `429`/`413` answers reach the browser.
- **Gateway only:** Kong adds a shared `X-Gateway-Secret` header to every request it forwards
  (and strips any a client sends). Services refuse requests without it (`403 gateway_required`),
  so nobody can skip Kong's rate limits by calling a service's own URL. Health checks are exempt.
- **CSRF:** cookie endpoints refuse browser requests from origins that aren't in `CORS_ORIGINS`.
- **Staff:** separate accounts, cookie (`ryh_staff_refresh`, path `/v1/staff/auth`) and
  12-hour sessions. Authenticator app (TOTP) required for everyone; secrets encrypted with
  AES-256-GCM; each code works once; 10 single-use recovery codes. Permissions come from roles
  and are re-checked from the database on identity's admin endpoints.
- **Brute force:** 5 wrong codes per sign-up; 5 wrong passwords → 15-minute pause; resend
  timers. On top of that, Kong allows 20 requests a minute per IP to the sign-in, sign-up, link
  and reset endpoints, and 300 a minute elsewhere.
- **Privacy:** "forgot password" never reveals whether an account exists; logs redact
  passwords, tokens and cookies.
- **Secrets:** only in `.env` (git-ignored) or Render's environment. `.env.example` keeps secret
  values empty.
- **Containers:** multi-stage builds, production dependencies only, run as the non-root `node`
  user.

---

## Deploying to Render (staging)

Everything is automated by two files:

- **`render.yaml`**: a Render Blueprint describing every piece (Kong, identity, comms, commerce,
  Postgres).
- **`.github/workflows/ci.yml`**: lint, typecheck, build and test on every pull request and every
  push to `main`.

On every merge to `main`, CI runs; when it passes, Render rebuilds and redeploys only the
services whose files changed (`autoDeployTrigger: checksPass` + `buildFilter`).

| Piece              | Render type               | Plan | Notes                                                                |
| ------------------ | ------------------------- | ---- | -------------------------------------------------------------------- |
| `ryh-gateway`      | Web Service (Docker)      | Free | Kong; **the URL the frontend calls**                                 |
| `ryh-identity`     | Web Service (Docker)      | Free | Runs its migrations on start (free has no pre-deploy step)           |
| `ryh-comms`        | Web Service (Docker)      | Free | Creates its `comms` database in `ryh-postgres`, migrates on start    |
| `ryh-commerce`     | Web Service (Docker)      | Free | Its own `commerce` database in `ryh-postgres`; payments, orders      |
| `ryh-consultation` | Web Service (Docker)      | Free | Its own `consultation` database in `ryh-postgres`; the assessment    |
| `ryh-video`        | Web Service (Docker)      | Free | Its own `video` database; videos and class replays on Vimeo          |
| `ryh-coaching`     | Web Service (Docker)      | Free | Its own `coaching` database; the 12-week program                     |
| CloudAMQP          | RabbitMQ (outside Render) | Free | Events between services; `RABBITMQ_URL` on identity, comms, commerce |
| `ryh-postgres`     | Render Postgres           | Free | Private-network only; expires after 30 days, no backups              |

### First-time setup (once)

1. Generate identity's signing key: `pnpm --filter @ryh/identity keys:generate`.
2. Render Dashboard → **Blueprints → New Blueprint Instance** → pick this repo, branch `main`.
3. Render asks for the values marked `sync: false`: `JWT_SIGNING_KEY_ID`,
   `JWT_SIGNING_KEY_BASE64` (from step 1), `GOOGLE_CLIENT_IDS`, `CLOUDINARY_URL`
   (Cloudinary → API Keys → API environment variable), `RABBITMQ_URL` (CloudAMQP → your
   instance → AMQP URL; the same value on identity, comms, commerce and consultation) and
   `RESEND_API_KEY` (Resend → API Keys, Sending access), and `BOOTSTRAP_ADMIN_EMAIL` and `BOOTSTRAP_ADMIN_NAME` (the first
   super admin; see below). `TOKEN_HASH_SECRET` is generated by
   Render. On an existing Blueprint, add new `sync: false` values in the service's
   **Environment** tab before merging.
4. Click **Apply**. Check `https://ryh-gateway.onrender.com/health`.

**Monitoring on staging.** The services start without it. To turn it on, create the Grafana
Cloud, Sentry and PostHog accounts and add their keys to each service's **Environment** tab:
[docs/observability.md](docs/observability.md) walks through it.

**The first super admin on staging.** Render's free plan has no shell and the database only
accepts Render's services, so `staff:create` can't reach it. Instead, set
`BOOTSTRAP_ADMIN_EMAIL` and `BOOTSTRAP_ADMIN_NAME` on `ryh-identity`. On its next start, while
there are no staff at all, identity invites that person (the email goes out through comms; with
`DEV_LOG_AUTH_SECRETS=true` the link is also in identity's logs). After that it does nothing.

**Payments on staging.** `ryh-commerce` starts with `PAYMENT_PROVIDER_USD=fake` and
`PAYMENT_PROVIDER_NGN=fake`: checkout opens a test page with Pay / Card declined buttons, and
`SEED_SAMPLE_PRODUCTS=true` adds the example products. To switch to real test payments:

1. **Stripe** (test mode) → Developers → API keys: copy the secret key (`sk_test_…`) into
   `STRIPE_SECRET_KEY`. Developers → Webhooks → Add endpoint:
   `https://ryh-gateway.onrender.com/v1/webhooks/stripe`, events `checkout.session.completed`,
   `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`,
   `checkout.session.expired`, `refund.updated`, `refund.failed`; copy its signing secret
   (`whsec_…`) into `STRIPE_WEBHOOK_SECRET`. Set `PAYMENT_PROVIDER_USD=stripe`.
2. **Paystack** (test mode) → Settings → API Keys & Webhooks: copy the test secret key into
   `PAYSTACK_SECRET_KEY` and set the webhook URL to
   `https://ryh-gateway.onrender.com/v1/webhooks/paystack`. Set `PAYMENT_PROVIDER_NGN=paystack`.

If Render gives a service a different URL (because the name was taken), update `JWT_ISSUER`
and `IDENTITY_URL` in `render.yaml` to match.

### Free-plan limits (dev only)

- Services sleep after 15 minutes without traffic; the next request takes about a minute.
- identity has a public URL (free services can't receive private traffic), but it only serves
  requests carrying Kong's `GATEWAY_SECRET` (generated by Render in the `ryh-shared` group).
- **One free Postgres per account:** comms uses its own `comms` database inside `ryh-postgres`
  (`COMMS_DATABASE_NAME`, created on first start with `CREATE_DATABASE_IF_MISSING`).
- **comms sleeps too.** A sleeping comms can't read RabbitMQ, so identity pings it
  (`WAKE_URLS`) whenever it publishes events. The events wait in RabbitMQ, so the first email or
  text after a quiet spell can take about a minute.
- **Email on staging goes through Resend** (`EMAIL_DRIVER=resend`, `RESEND_API_KEY`): free
  Render services block SMTP ports, and Resend sends over HTTPS. Its test sender
  (`onboarding@resend.dev`) only emails your Resend login address; verify a domain in Resend
  and change `EMAIL_FROM` to email anyone. **SMS on staging is printed in comms' logs**
  (`SMS_DRIVER=log`). Sign-up codes and links are also printed in identity's logs
  (`DEV_LOG_AUTH_SECRETS=true`).
- **Production (AWS):** `EMAIL_DRIVER=sendgrid` + `SENDGRID_API_KEY`, and `SMS_DRIVER=twilio` +
  `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM`. No code change.
- **Before real users:** `NODE_ENV=production`,
  `DEV_LOG_AUTH_SECRETS=false`, paid plans, `preDeployCommand` for migrations and identity as a
  private service.
- `REFRESH_COOKIE_SAMESITE=none` because the frontend and API are on different sites; Safari
  may drop this cookie. A shared domain (`app.…` / `api.…`) fixes it.
