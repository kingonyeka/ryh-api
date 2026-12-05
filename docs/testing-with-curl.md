# Testing the API with curl

Everything here runs in a terminal with **curl**, so there's no Postman to set up. Every flow that
exists today is covered: sign-up, log-in, passwordless links, forgot password, sessions,
profile, photo, email and phone changes, password changes, notification preferences, the
notification bell, the video catalog, the admin app, the health assessment (profile, PDF,
email) and payments (checkout, installments, receipts, refunds).

There are two ways to use it:

1. **Run everything at once:** `bash scripts/e2e.sh` tests every flow end to end and prints a
   ✔ or ✘ for each step.
2. **Run one request at a time:** copy the commands below.

---

## Before you start

### Use Git Bash

The commands are written for **Git Bash**, which comes with Git for Windows. In VS Code, open the
terminal, click the **⌄** next to **+**, and pick **Git Bash**. (PowerShell's `curl` is a
different program and its quoting is different.)

### Run the stack

```bash
pnpm infra:up                         # Postgres, RabbitMQ, Mailpit, MinIO, Kong
pnpm --filter @ryh/identity dev       # terminal 1
pnpm --filter @ryh/comms dev          # terminal 2: sends the emails and texts
pnpm --filter @ryh/video dev          # terminal 3 (optional): the video catalog
```

### Where codes and links appear

| Where          | Emails (codes, links)                   | Texts (SMS codes)         |
| -------------- | --------------------------------------- | ------------------------- |
| Your laptop    | Mailpit: <http://localhost:8025>        | the comms terminal        |
| Your laptop    | also the identity terminal (`DEV ONLY`) |                           |
| Render staging | your real inbox (Resend; check spam)    | ryh-comms' logs in Render |
| Render staging | also identity's logs (`DEV_LOG_AUTH_…`) | also identity's logs      |

Locally every email goes to Mailpit, **including emails to real addresses**. On staging, Resend
only delivers to the Resend account's own address (techillionaire@gmail.com) until a domain is
verified.

---

## 1. The end-to-end scripts

One script per flow, in [`scripts/e2e/`](../scripts/e2e/README.md):

```bash
bash scripts/e2e/run-all.sh            # every flow, one summary at the end
bash scripts/e2e/02-login.sh           # one flow
bash scripts/e2e/run-all.sh 05 09      # some flows (by number)
```

| Script                           | Flow                                                        |
| -------------------------------- | ----------------------------------------------------------- |
| `00-health.sh`                   | Kong and every service answer                               |
| `01-signup.sh`                   | 3-step sign-up, with every mistake a member can make        |
| `02-login.sh`                    | Password log-in, and the 15-minute lockout                  |
| `03-sessions.sh`                 | Tokens, refresh, stolen-cookie detection, CSRF, two devices |
| `04-magic-link.sh`               | Passwordless sign-in link                                   |
| `05-forgot-password.sh`          | Forgot password → reset link → new password                 |
| `06-profile.sh`                  | Name, time zone, address, emergency contact, photo          |
| `07-notification-preferences.sh` | The Notifications tab                                       |
| `08-contact-change.sh`           | Change email and mobile number                              |
| `09-password-change.sh`          | Change password                                             |
| `10-notifications.sh`            | The bell (comms)                                            |
| `11-videos.sh`                   | Video catalog                                               |
| `12-gateway.sh`                  | CORS, request IDs, rate limits, body limit, direct calls    |
| `13-staff.sh`                    | Admin app: staff invite, 2FA, roles, members (local)        |
| `14-commerce-products.sh`        | Products and prices                                         |
| `15-commerce-checkout.sh`        | Pay in full, Idempotency-Key, declines, resume              |
| `16-commerce-installments.sh`    | 3 payments, receipts for each                               |
| `17-commerce-orders.sh`          | My orders, cancel unpaid                                    |
| `18-commerce-admin.sh`           | Admin orders, refunds (local)                               |
| `19-assessment-guest.sh`         | Assessment without an account                               |
| `20-assessment-member.sh`        | Assessment signed in                                        |
| `21-assessment-doctor.sh`        | Dr. Dieter's call answers, full profile (local)             |
| `22-booking-availability.sh`     | Visit types and Dr. Dieter's times                          |
| `23-booking-guest.sh`            | Guest books and pays, account by link                       |
| `24-booking-member.sh`           | Member books and pays                                       |
| `25-booking-schedule.sh`         | Staff hours and time off (local)                            |
| `26-commerce-pricing-credits.sh` | Prices by country, plans, consultation credit               |
| `27-visits.sh`                   | Waiting room, reschedule, cancel, calendar                  |
| `28-reports.sh`                  | Call → AI draft → publish → PDF (local)                     |
| `29-videos.sh`                   | Free and premium videos, progress (local)                   |
| `30-observability.sh`            | Monitoring: traces, logs, metrics, errors, analytics        |
| `31-coaching-signup.sh`          | 12-week program: hold a place, pay (full / 3), waitlist     |
| `32-coaching-classes.sh`         | Live class, rating, recording → replay, move/cancel (local) |
| `33-coaching-coursework.sh`      | Assignment, upload, Dr. Dieter's feedback, quiz (local)     |
| `34-coaching-admin.sh`           | Program editor, cohorts, enrol by hand, pause (local)       |

They sign in as **Lee Owonikoko, techillionaire@gmail.com** (signing up first if needed), read
codes and links from Mailpit by themselves, print every request as a curl command, and put the
account back as they found it. Settings (who, where, staging) are in
[`scripts/e2e/README.md`](../scripts/e2e/README.md).

---

## 2. One request at a time

Set these once per terminal:

```bash
API=http://localhost:8000          # or https://ryh-gateway.onrender.com
EMAIL=techillionaire@gmail.com
```

- Requests that need a signed-in member use `-H "Authorization: Bearer $TOKEN"`. Set `TOKEN`
  from the `accessToken` in a log-in response: `TOKEN=eyJ...`
- Cookie endpoints (`/v1/auth/*`) use `-b cookies.txt -c cookies.txt`. That file holds the
  refresh cookie, the way a browser would.
- Add `-i` to any command to see the status code and headers.

### Health

```bash
curl "$API/health"                       # Kong: {"status":"ok"}
curl "$API/.well-known/jwks.json"        # identity's public keys, through Kong
```

### Sign up (3 steps)

```bash
# Step 1: details. A 6-digit code goes out by email and SMS.
curl -X POST "$API/v1/auth/register" -H 'Content-Type: application/json' \
  -d '{"fullName":"Lee Owonikoko","email":"techillionaire@gmail.com","phone":"+2349031106037"}'
# → 201 {"registrationId":"…","phoneMasked":"+2•••••••5678","codeExpiresAt":"…","resendAvailableAt":"…"}

REG_ID=paste-the-registrationId

# Didn't get it? (after 30 seconds)
curl -X POST "$API/v1/auth/register/resend" -H 'Content-Type: application/json' \
  -d "{\"registrationId\":\"$REG_ID\"}"

# Step 2: the code
curl -X POST "$API/v1/auth/register/verify" -H 'Content-Type: application/json' \
  -d "{\"registrationId\":\"$REG_ID\",\"code\":\"123456\"}"
# → 200 {"registrationToken":"…","expiresAt":"…"}

REG_TOKEN=paste-the-registrationToken

# Step 3: password. Creates the account and signs in.
curl -X POST "$API/v1/auth/register/complete" -H 'Content-Type: application/json' \
  -b cookies.txt -c cookies.txt \
  -d "{\"registrationToken\":\"$REG_TOKEN\",\"password\":\"Reclaim2026\",\"rememberMe\":true}"
# → 201 {"accessToken":"…","user":{…}} and the refresh cookie in cookies.txt
```

### Log in with a password

```bash
curl -X POST "$API/v1/auth/login" -H 'Content-Type: application/json' \
  -b cookies.txt -c cookies.txt \
  -d '{"email":"techillionaire@gmail.com","password":"Reclaim2026","rememberMe":true}'

TOKEN=paste-the-accessToken
curl "$API/v1/account/me" -H "Authorization: Bearer $TOKEN"
```

A wrong password answers `401 invalid_password` with `attemptsRemaining`. After 5 in a row,
log-in pauses for 15 minutes (`423 account_locked`).

### Stay signed in, log out

```bash
curl -X POST "$API/v1/auth/refresh" -b cookies.txt -c cookies.txt   # → new accessToken
curl -X POST "$API/v1/auth/logout"  -b cookies.txt -c cookies.txt   # → 204
```

### Passwordless: sign-in link

```bash
curl -X POST "$API/v1/auth/magic-link" -H 'Content-Type: application/json' \
  -d '{"email":"techillionaire@gmail.com","rememberMe":true}'
# → 202. Open the email in Mailpit and copy the token from the link (…?token=XXXX)

curl -X POST "$API/v1/auth/magic-link/verify" -H 'Content-Type: application/json' \
  -b cookies.txt -c cookies.txt -d '{"token":"XXXX"}'
# → 200 {"accessToken":"…","user":{…}}
```

The link works once and lasts 15 minutes. A new one can be requested after 45 seconds.

### Forgot password

```bash
curl -X POST "$API/v1/auth/password/forgot" -H 'Content-Type: application/json' \
  -d '{"email":"techillionaire@gmail.com"}'
# → 202, the same answer even if there's no account. Copy the token from the email link.

curl -X POST "$API/v1/auth/password/reset/check" -H 'Content-Type: application/json' \
  -d '{"token":"XXXX"}'
# → 200 {"email":"…"}, or 410 reset_link_expired

curl -X POST "$API/v1/auth/password/reset" -H 'Content-Type: application/json' \
  -d '{"token":"XXXX","password":"NewReclaim2026"}'
# → 200. Every device is signed out; log in again with the new password.
```

### Google and Apple

These need an **ID token** that only Google's or Apple's sign-in button can give, so test them
from the frontend. To check that the endpoint is switched on:

```bash
curl -X POST "$API/v1/auth/google" -H 'Content-Type: application/json' -d '{"idToken":"x"}'
# 401 provider_token_invalid = switched on · 503 provider_not_configured = no client ID set
```

### Profile

```bash
curl -X PATCH "$API/v1/account/profile" -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"firstName":"Lee","lastName":"Owonikoko","timeZone":"Africa/Lagos",
       "address":{"line1":"12 Admiralty Way","city":"Lagos","region":"Lagos","postalCode":"106104","country":"NG"},
       "emergencyContact":{"name":"Ada Owonikoko","relationship":"Sister","phone":"+2348098765432"}}'
```

Send only what changed. `"address": null` or `"emergencyContact": null` clears them.

### Profile photo

```bash
curl -X PUT "$API/v1/account/photo" -H "Authorization: Bearer $TOKEN" -F "photo=@me.jpg"
curl -X DELETE "$API/v1/account/photo" -H "Authorization: Bearer $TOKEN"     # remove
curl -X POST "$API/v1/account/photo/undo" -H "Authorization: Bearer $TOKEN"  # undo
```

JPG, PNG or WebP, up to 5 MB. Locally the photo is in MinIO: <http://localhost:9001> (bucket
`ryh-dev`).

### Change email or phone

```bash
# A code goes to the NEW email
curl -X POST "$API/v1/account/email/change" -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' -d '{"email":"techillionaire+new@gmail.com"}'
curl -X POST "$API/v1/account/email/verify" -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' -d '{"code":"123456"}'

# A code goes to the NEW number by SMS (locally: the comms terminal)
curl -X POST "$API/v1/account/phone/change" -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' -d '{"phone":"+2348011112222"}'
curl -X POST "$API/v1/account/phone/verify" -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' -d '{"code":"123456"}'
```

### Change password

```bash
curl -X POST "$API/v1/account/password" -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"currentPassword":"Reclaim2026","newPassword":"Fresh2026Start"}'
# → 200 {"passwordUpdated":true,"otherDevicesSignedOut":1}. This device stays signed in.
```

Accounts made with Google or Apple leave out `currentPassword` to set their first password.

### Notification preferences

```bash
curl "$API/v1/account/notification-preferences" -H "Authorization: Bearer $TOKEN"

curl -X PUT "$API/v1/account/notification-preferences" -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"channels":{"newsAndOffers":{"email":true,"sms":false,"inApp":true}},"quietHours":{"enabled":false}}'

curl -X DELETE "$API/v1/account/notification-preferences" -H "Authorization: Bearer $TOKEN"  # reset
```

### The bell (in-app notifications)

```bash
curl "$API/v1/notifications?limit=20" -H "Authorization: Bearer $TOKEN"
curl -X POST "$API/v1/notifications/NOTIFICATION_ID/read" -H "Authorization: Bearer $TOKEN"
curl -X POST "$API/v1/notifications/read-all" -H "Authorization: Bearer $TOKEN"
```

Sign-up, password changes and email/phone changes each add one.

### Videos

```bash
curl "$API/v1/videos"                                         # anyone
curl "$API/v1/videos" -H "Authorization: Bearer $TOKEN"       # with owned / locked
curl "$API/v1/videos/metabolic-masterclass"
```

Signed in, a member also has:

```bash
curl "$API/v1/videos/library" -H "Authorization: Bearer $TOKEN"               # My videos
curl "$API/v1/videos/continue-watching" -H "Authorization: Bearer $TOKEN"
curl -X POST "$API/v1/videos/VIDEO_ID/playback" -H "Authorization: Bearer $TOKEN"   # → player URL (free videos: no token needed)
curl -X PUT "$API/v1/videos/VIDEO_ID/progress" -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' -d '{"positionSeconds":120}'
```

Staff add videos with `POST /v1/admin/videos`, then `/upload` (from the admin app) or `/link` (a
Vimeo link), then `/publish`. All the admin routes are in
[`api-reference.md`](api-reference.md); `29-videos.sh` runs the whole flow.

### The call (visits)

```bash
curl "$API/v1/bookings/BOOKING_ID/visit" -H "Authorization: Bearer $TOKEN"     # rules, times, state
curl -X POST "$API/v1/bookings/BOOKING_ID/visit/check-in" -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' -d '{"transcriptConsent":true}'          # from 15 min before
curl -X POST "$API/v1/bookings/BOOKING_ID/visit/join" -H "Authorization: Bearer $TOKEN"  # after Dr. Dieter admits
curl -X POST "$API/v1/bookings/BOOKING_ID/reschedule" -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' -d '{"startsAt":"…"}'                    # up to 2 times, 24 h before
curl -X POST "$API/v1/bookings/BOOKING_ID/cancel" -H "Authorization: Bearer $TOKEN"     # 24 h before; refunded
```

`27-visits.sh` covers Dr. Dieter's side too.

### Reports

```bash
curl "$API/v1/reports" -H "Authorization: Bearer $TOKEN"
curl "$API/v1/reports/REPORT_ID" -H "Authorization: Bearer $TOKEN"
curl "$API/v1/reports/REPORT_ID/pdf" -H "Authorization: Bearer $TOKEN" -o report.pdf
```

Dr. Dieter's side (draft, call answers, publish) is in `28-reports.sh`.

### Admin app (staff)

Staff sign in with a password **and** an authenticator code. Make a super admin first:

```bash
# Locally (prints the invite link; the email also lands in Mailpit)
pnpm staff:create --email you@example.com --name "Your Name"
```

On staging, set `BOOTSTRAP_ADMIN_EMAIL` and `BOOTSTRAP_ADMIN_NAME` on `ryh-identity` in Render;
the invite arrives by email (README → Deploying to Render).

```bash
INVITE=paste-the-token-from-the-link

# Set a password → answers { "mfa": "setup", "mfaToken": "…" }
curl -X POST "$API/v1/staff/auth/invite/accept" -H 'Content-Type: application/json' \
  -d "{\"token\":\"$INVITE\",\"password\":\"Admin2026Pass\"}"
MFA=paste-the-mfaToken

# The QR code: add "secret" to your authenticator app (Google Authenticator → + → Enter a setup key)
curl -X POST "$API/v1/staff/auth/mfa/setup" -H 'Content-Type: application/json' \
  -d "{\"mfaToken\":\"$MFA\"}"

# The 6-digit code from the app → signed in, with 10 recovery codes (keep them)
curl -X POST "$API/v1/staff/auth/mfa/setup/confirm" -H 'Content-Type: application/json' \
  -c staff-cookies.txt -d "{\"mfaToken\":\"$MFA\",\"code\":\"123456\"}"
STAFF_TOKEN=paste-the-accessToken

# Next time: password, then code
curl -X POST "$API/v1/staff/auth/login" -H 'Content-Type: application/json' \
  -d '{"email":"you@example.com","password":"Admin2026Pass"}'
curl -X POST "$API/v1/staff/auth/mfa/verify" -H 'Content-Type: application/json' \
  -c staff-cookies.txt -d '{"mfaToken":"…","code":"123456"}'

# Who am I, roles, members
curl "$API/v1/staff/me" -H "Authorization: Bearer $STAFF_TOKEN"
curl "$API/v1/admin/roles" -H "Authorization: Bearer $STAFF_TOKEN"
curl "$API/v1/admin/members?q=lee" -H "Authorization: Bearer $STAFF_TOKEN"

# Invite a colleague with a role (roleIds from /v1/admin/roles)
curl -X POST "$API/v1/admin/staff/invites" -H "Authorization: Bearer $STAFF_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"email":"colleague@example.com","fullName":"Ada Obi","roleIds":["…"]}'
```

`staff-cookies.txt` holds the staff refresh cookie. Delete it when you're done.

### Health assessment

```bash
# The questions (no sign-in needed)
curl "$API/v1/assessment/questions"

# Start as a guest → keep the guestToken
curl -X POST "$API/v1/assessments" -H 'Content-Type: application/json' -d '{}'
A=paste-assessment.id
G=paste-guestToken
H="X-Assessment-Token: $G"

# Answer (each one is saved straight away). null skips.
curl -X PUT "$API/v1/assessments/$A/answers/main_goal" -H "$H" -H 'Content-Type: application/json' \
  -d '{"value":"lose_weight"}'
curl -X PUT "$API/v1/assessments/$A/answers/body" -H "$H" -H 'Content-Type: application/json' \
  -d '{"value":{"heightCm":170,"weightKg":105,"dateOfBirth":"1984-03-14"}}'   # → derived.bmi 36.3
curl -X PUT "$API/v1/assessments/$A/answers/tried_before" -H "$H" -H 'Content-Type: application/json' \
  -d '{"value":["calorie_counting","keto_low_carb","gym_trainer"]}'
curl -X PUT "$API/v1/assessments/$A/answers/high_blood_pressure" -H "$H" -H 'Content-Type: application/json' \
  -d '{"value":{"answer":"yes","medication":"yes_prescribed","medicationName":"Lisinopril 10 mg"}}'
curl -X PUT "$API/v1/assessments/$A/answers/late_eating" -H "$H" -H 'Content-Type: application/json' \
  -d '{"value":4}'
curl -X PUT "$API/v1/assessments/$A/answers/emotional_eating" -H "$H" -H 'Content-Type: application/json' \
  -d '{"value":null}'                                                          # prefer not to say

# Review, submit, profile
curl "$API/v1/assessments/$A" -H "$H"
curl -X POST "$API/v1/assessments/$A/submit" -H "$H"
curl "$API/v1/assessments/$A/profile" -H "$H"

# Download PDF; email it (lands in Mailpit locally, with the PDF attached)
curl "$API/v1/assessments/$A/profile/pdf" -H "$H" -o profile.pdf
curl -X POST "$API/v1/assessments/$A/profile/email" -H "$H" -H 'Content-Type: application/json' \
  -d "{\"email\":\"$EMAIL\",\"fullName\":\"Tolu Adebayo\"}"

# After signing up: make it yours
curl -X POST "$API/v1/assessments/$A/claim" -H "Authorization: Bearer $TOKEN" -H "$H"
curl "$API/v1/assessments/latest" -H "Authorization: Bearer $TOKEN"

# Dr. Dieter's side (consultations:manage): the call answers, then complete
curl -X PUT "$API/v1/admin/assessments/$A/answers/readiness" -H "Authorization: Bearer $STAFF_TOKEN" \
  -H 'Content-Type: application/json' -d '{"value":4}'
curl -X POST "$API/v1/admin/assessments/$A/complete" -H "Authorization: Bearer $STAFF_TOKEN"
```

### Booking a consultation (guest, start to finish)

```bash
# Types and Dr. Dieter's free times, labelled in your time zone
curl "$API/v1/consultations/types"
curl "$API/v1/consultations/availability?visitType=fit&days=7&timeZone=Africa/Lagos"
SLOT=paste-a-startsAt-with-available-true

# Hold it (10 minutes) → keep the guestToken
curl -X POST "$API/v1/bookings" -H 'Content-Type: application/json' \
  -d "{\"visitType\":\"fit\",\"startsAt\":\"$SLOT\",\"timeZone\":\"Africa/Lagos\"}"
B=paste-booking.id
BH="X-Booking-Token: paste-guestToken"

# Your details → the checkout payload
curl -X PUT "$API/v1/bookings/$B/details" -H "$BH" -H 'Content-Type: application/json' \
  -d "{\"fullName\":\"Tolu Adebayo\",\"email\":\"$EMAIL\",\"phone\":\"+2348031234567\"}"

# Pay as a guest (FIT = the fit-consultation product's id; metadata = checkout.metadata above)
curl -X POST "$API/v1/checkout" -H "Idempotency-Key: $(uuidgen)" -H 'Content-Type: application/json' \
  -d "{\"currency\":\"USD\",\"items\":[{\"productId\":\"$FIT\",\"metadata\":{\"bookingId\":\"$B\"}}],\"guest\":{\"fullName\":\"Tolu Adebayo\",\"email\":\"$EMAIL\",\"phone\":\"+2348031234567\"}}"
# open payment.checkoutUrl and press Pay; then:
curl "$API/v1/bookings/$B" -H "$BH"                                   # status: confirmed

# The "You're booked — sign in" email (Mailpit) has /auth/booking-link?token=…
curl -X POST "$API/v1/auth/booking-link" -H 'Content-Type: application/json' -d '{"token":"paste"}'
C=paste-challengeId
curl -X POST "$API/v1/auth/booking-link/resend" -H 'Content-Type: application/json' \
  -d "{\"challengeId\":\"$C\",\"channel\":\"email\"}"            # code by email instead
curl -X POST "$API/v1/auth/booking-link/confirm" -H 'Content-Type: application/json' \
  -d "{\"challengeId\":\"$C\",\"code\":\"123456\",\"password\":\"Reclaim2026x\"}"
TOKEN=paste-accessToken
curl "$API/v1/bookings" -H "Authorization: Bearer $TOKEN"              # upcoming consultations
```

After paying (`$B` confirmed):

```bash
curl "$API/v1/bookings/$B/visit" -H "$BH"                              # the waiting room
curl -X POST "$API/v1/bookings/$B/visit/check-in" -H "$BH"            # from 15 min before
curl -X POST "$API/v1/bookings/$B/visit/join" -H "$BH"                # once admitted
curl -X POST "$API/v1/bookings/$B/reschedule" -H "$BH" -H 'Content-Type: application/json' \
  -d '{"startsAt":"paste-a-free-time"}'                                 # 24 h+ ahead, twice
curl -X POST "$API/v1/bookings/$B/cancel" -H "$BH" -H 'Content-Type: application/json' -d '{}'
curl -X POST "$API/v1/bookings/calendar-feed" -H "Authorization: Bearer $TOKEN"
# Dr. Dieter (staff token): the day, join, admit, running late, end
curl "$API/v1/admin/visits" -H "Authorization: Bearer $STAFF_TOKEN"
curl -X POST "$API/v1/admin/visits/$B/admit" -H "Authorization: Bearer $STAFF_TOKEN"
```

After the call (staff token), the report:

```bash
curl -X PUT "$API/v1/admin/visits/$B/transcript" -H "Authorization: Bearer $STAFF_TOKEN" \
  -H 'Content-Type: application/json' -d '{"text":"Dr. Dieter: How are you sleeping?\nTolu: About six hours."}'
curl "$API/v1/admin/visits/$B/report" -H "Authorization: Bearer $STAFF_TOKEN"   # poll: draft_ready
curl -X POST "$API/v1/admin/visits/$B/report/publish" -H "Authorization: Bearer $STAFF_TOKEN"
curl "$API/v1/reports" -H "Authorization: Bearer $TOKEN"                         # the member
```

Dr. Dieter's hours (staff): `GET` / `PUT $API/v1/admin/schedule`, time off with
`POST $API/v1/admin/schedule/time-off '{"startsAt":"…","endsAt":"…","reason":"…"}'`.

### The 12-week program (coaching)

```bash
curl "$API/v1/coaching/program"                                   # landing page (anyone)
curl "$API/v1/coaching/cohorts"                                   # "Pick your start date"
COHORT=paste-a-cohort-id

# Hold a place (15 minutes), then pay with the hold's "checkout" (see Payments below)
curl -X POST "$API/v1/coaching/cohorts/$COHORT/holds" -H "Authorization: Bearer $TOKEN"
# → {"holdId":"…","checkout":{"productSlug":"12-week-reset","metadata":{"coachingHoldId":"…","cohortId":"…"}}}
curl -X POST "$API/v1/checkout" -H "Authorization: Bearer $TOKEN" \
  -H "Idempotency-Key: $(node -p 'crypto.randomUUID()')" -H 'Content-Type: application/json' \
  -d '{"country":"US","installments":3,"items":[{"productId":"PRODUCT_ID","metadata":{"coachingHoldId":"HOLD_ID","cohortId":"COHORT_ID"}}]}'
curl -X POST "$API/v1/dev/checkout/PAY-XXXXXXXXXXXX/pay"         # test checkout page: Pay

curl "$API/v1/coaching/me" -H "Authorization: Bearer $TOKEN"      # → enrolments[0].id
E=paste-the-enrolment-id
curl "$API/v1/coaching/enrolments/$E" -H "Authorization: Bearer $TOKEN"            # dashboard
curl "$API/v1/coaching/enrolments/$E/schedule" -H "Authorization: Bearer $TOKEN"
curl -X POST "$API/v1/coaching/calendar" -H "Authorization: Bearer $TOKEN"         # calendar links

# A class (from 10 minutes before)
curl "$API/v1/coaching/sessions/SESSION_ID" -H "Authorization: Bearer $TOKEN"      # lobby
curl -X POST "$API/v1/coaching/sessions/SESSION_ID/join" -H "Authorization: Bearer $TOKEN"
curl -X POST "$API/v1/coaching/sessions/SESSION_ID/replay" -H "Authorization: Bearer $TOKEN"

# Week 1's assignment (after the class) and quiz
curl -X PUT "$API/v1/coaching/enrolments/$E/assignments/1" -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' -d '{"answers":{"q1":"Around 9 pm"}}'
curl -X POST "$API/v1/coaching/enrolments/$E/assignments/1/files" -H "Authorization: Bearer $TOKEN" \
  -F "file=@log.pdf;type=application/pdf"
curl -X POST "$API/v1/coaching/enrolments/$E/assignments/1/submit" -H "Authorization: Bearer $TOKEN"
curl -X POST "$API/v1/coaching/enrolments/$E/quizzes/1/attempts" -H "Authorization: Bearer $TOKEN"
```

Staff (cohorts, moving a class, Dr. Dieter's host link, reviews) are in
[`api-reference.md`](api-reference.md#admin-app-coaching-staff); the scripts `31`–`34` run every
flow. Locally a class can only be joined near its time: `32-coaching-classes.sh` moves week 1 to
now through the admin API.

### Payments (commerce)

Locally and on staging (until real keys) payments use the **test checkout page**: no real money.
Locally, add the example products once: `pnpm --filter @ryh/commerce seed`.

```bash
# The shop
curl "$API/v1/products"
curl "$API/v1/products/12-week-reset"
PRODUCT=paste-the-id

# The price for where you are: naira for Nigeria, USD elsewhere; 3 × $549; credits (signed in)
curl "$API/v1/checkout/quote?productId=$PRODUCT&country=NG"
curl "$API/v1/checkout/quote?productId=$PRODUCT&country=US&installments=3" -H "Authorization: Bearer $TOKEN"
curl "$API/v1/credits" -H "Authorization: Bearer $TOKEN"          # e.g. $149 from a Fit Consultation

# Checkout: 3 installments in naira. A new Idempotency-Key per click; resend the same one to retry.
KEY=$(node -p 'crypto.randomUUID()')
curl -X POST "$API/v1/checkout" -H "Authorization: Bearer $TOKEN" \
  -H "Idempotency-Key: $KEY" -H 'Content-Type: application/json' \
  -d "{\"currency\":\"NGN\",\"items\":[{\"productId\":\"$PRODUCT\"}],\"installments\":3}"
# → 201 {"order":{"id":"…","status":"pending_payment",…},"payment":{"checkoutUrl":"…/v1/dev/checkout/PAY-…"}}
ORDER=paste-order.id

# Open checkoutUrl in a browser and press Pay (or "Card declined"), or press it with curl:
curl -X POST "$API/v1/dev/checkout/PAY-XXXXXXXXXXXX/pay"      # → 303 back to the app

curl "$API/v1/orders/$ORDER" -H "Authorization: Bearer $TOKEN"  # → "status":"active", nextInstallment 2

# "Pay now" for installment 2 → a new checkoutUrl
curl -X POST "$API/v1/orders/$ORDER/installments/2/pay" -H "Authorization: Bearer $TOKEN" \
  -H "Idempotency-Key: $(node -p 'crypto.randomUUID()')"

# History and receipts
curl "$API/v1/orders" -H "Authorization: Bearer $TOKEN"
curl "$API/v1/orders/$ORDER/payments/PAYMENT_ID/receipt" -H "Authorization: Bearer $TOKEN"
curl "$API/v1/orders/$ORDER/payments/PAYMENT_ID/receipt?format=html" \
  -H "Authorization: Bearer $TOKEN" -o receipt.html                # open in a browser

# Admin (needs orders:read / orders:refund; a super admin has both)
curl "$API/v1/admin/orders?q=ORD-" -H "Authorization: Bearer $STAFF_TOKEN"
curl "$API/v1/admin/orders/summary" -H "Authorization: Bearer $STAFF_TOKEN"
curl -X POST "$API/v1/admin/orders/$ORDER/refunds" -H "Authorization: Bearer $STAFF_TOKEN" \
  -H "Idempotency-Key: $(node -p 'crypto.randomUUID()')" -H 'Content-Type: application/json' \
  -d '{"paymentId":"PAYMENT_ID","reason":"Customer asked"}'
```

Stripe test card: `4242 4242 4242 4242`, any future date, any CVC. Paystack test card:
`4084 0840 8408 4081`, any future date, CVV `408`, PIN `0000`, OTP `123456`.

---

## When something fails

| You see                                    | Meaning                                                              |
| ------------------------------------------ | -------------------------------------------------------------------- |
| `Failed to connect to localhost port 8000` | Kong isn't running: `pnpm infra:up`                                  |
| `502` or `503` from Kong                   | That service isn't running (start it with `pnpm --filter … dev`)     |
| `429` with no `code`                       | Kong's per-minute limit (20/min on sign-in endpoints). Wait a minute |
| `429 resend_too_soon`                      | A code or link was sent moments ago; wait `retryAfterSeconds`        |
| `401 token_expired`                        | Get a new token: `POST /v1/auth/refresh`, or log in again            |
| `403 gateway_required`                     | You called a service's own port: use Kong (`:8000`)                  |
| `409 email_already_registered`             | The account exists: log in instead                                   |
| No email in Mailpit                        | comms isn't running, or identity has no `RABBITMQ_URL` in `.env`     |
| `422 idempotency_key_reused`               | New request, old `Idempotency-Key`: make a new one                   |

Every error has a `code`. The full list is in [`api-reference.md`](api-reference.md#error-codes).
