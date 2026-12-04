# End-to-end tests (curl)

Each file tests one flow through the Kong gateway with real requests, the way the frontend
uses the API. They print every request as a curl command, then ✔ or ✘. Run them in **Git Bash**
(VS Code terminal → ⌄ next to + → Git Bash), from the repo root.

```bash
bash scripts/e2e/run-all.sh            # every flow, with one summary at the end
bash scripts/e2e/02-login.sh           # one flow
bash scripts/e2e/run-all.sh 05 09      # only some flows (by number)
```

Before running: `pnpm infra:up`, then `pnpm --filter @ryh/identity dev` and
`pnpm --filter @ryh/comms dev` (and `@ryh/video` for 11, `@ryh/commerce` for 14–18). 13 and 18
need `ADMIN_APP_URL` in `.env`. 14–18 need the fake payment provider (`PAYMENT_PROVIDER_USD=fake`,
`PAYMENT_PROVIDER_NGN=fake`) and the sample products (`pnpm db:seed`). All the commerce flows:
`bash scripts/e2e/run-all.sh 14 15 16 17 18 26`. The assessment (19–21) needs `@ryh/consultation`
running: `bash scripts/e2e/run-all.sh 19 20 21`. Booking (22–25) needs identity, comms, commerce
and consultation all running with `RABBITMQ_URL` (the booking is confirmed by events):
`bash scripts/e2e/run-all.sh 22 23 24 25 27 28 29`. Email checks (receipts, profile PDF…) read
Mailpit, so comms must be running with `RABBITMQ_URL` set.

| Script                           | What it checks                                                                                                                                                                                                                                                                                                       |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `00-health.sh`                   | Kong, identity, comms, video, commerce and consultation answer; request IDs; unknown paths                                                                                                                                                                                                                           |
| `01-signup.sh`                   | 3-step sign-up on a fresh address: validation, resend timer, wrong code, unknown sign-up, weak password, completing twice, welcome email, duplicate email and phone                                                                                                                                                  |
| `02-login.sh`                    | Validation, unknown email, case-insensitive email, "Keep me logged in" cookie, `/me`; 5 wrong passwords → 15-minute pause (throwaway account)                                                                                                                                                                        |
| `03-sessions.sh`                 | Missing and broken tokens, refresh, cookie rotation, a reused (stolen) cookie ends the session, CSRF origin check, two devices, log-out                                                                                                                                                                              |
| `04-magic-link.sh`               | Unknown email, link emailed, 45-second timer, made-up link, sign in with the link, link works once                                                                                                                                                                                                                   |
| `05-forgot-password.sh`          | Same answer for unknown emails, link check, weak password, reset, confirmation email, link can't be reused, every device signed out, old password stops working                                                                                                                                                      |
| `06-profile.sh`                  | Name, time zone, address, emergency contact (save, clear, validation); photo upload, replace, undo, remove; fake image, over 5 MB, missing file                                                                                                                                                                      |
| `07-notification-preferences.sh` | Defaults, partial saves, quiet hours, required rows, unknown rows, reset                                                                                                                                                                                                                                             |
| `08-contact-change.sh`           | Email change: same email, invalid, code to the new address, timer, wrong code, old address told, log in with the new email, change back, email used by someone else; phone change (asks for the SMS code)                                                                                                            |
| `09-password-change.sh`          | Current password required/wrong, same password, contains email, weak; change, confirmation email, this device stays, other devices signed out, restore                                                                                                                                                               |
| `10-notifications.sh`            | The bell: paging, unread count, mark one/all read, unknown and invalid IDs, a new "Password updated" arrives                                                                                                                                                                                                         |
| `11-videos.sh`                   | Public catalog, with a token, broken token, unknown and invalid video, a video's page                                                                                                                                                                                                                                |
| `12-gateway.sh`                  | CORS preflight, request ID pass-through, rate-limit headers, 1 MB body limit, direct calls to identity refused                                                                                                                                                                                                       |
| `13-staff.sh`                    | Admin app (local only): `staff:create` → accept invite → set up 2FA → log in with a code and a recovery code; roles, inviting a colleague, members list, safety rules                                                                                                                                                |
| `14-commerce-products.sh`        | The shop: list, by slug or ID, filters (kind, refId, currency), unknown product; members refused from admin endpoints                                                                                                                                                                                                |
| `15-commerce-checkout.sh`        | Pay in full (USD): validation, Idempotency-Key (double click, reused key), resume an open checkout, declined card + "didn't go through" email, retry, pay + receipt email, paying twice changes nothing, receipt JSON and printable                                                                                  |
| `16-commerce-installments.sh`    | 12-week program in 3 (NGN): limits, parts add up, pay in order, a receipt email for each installment, paid in full                                                                                                                                                                                                   |
| `17-commerce-orders.sh`          | My orders: newest first, paging, status filters, one order, cancel unpaid, cancelled can't be paid, other members get 404                                                                                                                                                                                            |
| `18-commerce-admin.sh`           | Admin app (local only): search, dashboard totals, order detail, partial and full refunds + refund emails, refund replay, staff cancel, products and prices                                                                                                                                                           |
| `19-assessment-guest.sh`         | Assessment without an account: the questions, each answer saved and checked, skip / prefer not to say, review, submit, profile, edit after submitting, PDF download, "Email my profile" with the PDF (Mailpit), 3-an-hour limit, nobody else can see it                                                              |
| `20-assessment-member.sh`        | Signed in: resume, submit, dashboard's latest profile, Reports list, email to the account address (Mailpit), claim a guest assessment after signing up                                                                                                                                                               |
| `21-assessment-doctor.sh`        | Dr. Dieter's side (local only): the 12 questions, the call answers, complete the full profile, PDF, member edits locked                                                                                                                                                                                              |
| `22-booking-availability.sh`     | Visit types, Dr. Dieter's week (closed Thu/Sun, half-hour times), the same times in New York and Lagos, wrong type/zone/range                                                                                                                                                                                        |
| `23-booking-guest.sh`            | A guest end to end: assessment → hold → "That time was just booked" → change → details → guest checkout (declined, retry, paid) → confirmed → "You're booked — sign in" + ICS (Mailpit) → link → code by email → wrong code → password → booking, order and assessment on the account                                |
| `24-booking-member.sh`           | A member: details from the account, a second hold replaces the first, pay, "You're booked" + ICS (Mailpit), upcoming list, paid bookings can't be changed, nobody else can see it                                                                                                                                    |
| `25-booking-schedule.sh`         | Staff (local only): weekly hours, overlapping blocks refused, two weeks off hides every time, removing it brings them back, bookings list                                                                                                                                                                            |
| `26-commerce-pricing-credits.sh` | Quote by country (Nigeria naira, others USD), "3 payments of $549", a Fit Consultation's $149 becomes a credit, taken off the program's first payment, comes back on cancel, receipt shows it; staff goodwill credits (local)                                                                                        |
| `27-visits.sh`                   | After paying: the visit's rules, the waiting room before it opens, reschedule twice ("New time" email + invite), the limit, calendar feed (a new link retires the old), Dr. Dieter's day / running late / owner link (local), cancel 24 h ahead → commerce refunds, credit gone                                      |
| `28-reports.sh`                  | Local only: assessment → book and pay → visit moved to now (local database) → check in with transcript consent → admit → join → end → notes and transcript → AI draft → confirm call answers (12 of 12) → edit → publish → "Your report is ready" email (no health details) → read, PDF                              |
| `29-videos.sh`                   | Local only: staff link a free video and upload a premium one (fake Vimeo), publish, price it in commerce; anyone plays the free one; a member buys the premium one → "Your video is ready" → plays, progress, "Continue watching", "My videos", completed → refund locks it → staff grant → archive (owners keep it) |

Every script makes sure Lee's account exists (signing up if needed) and leaves it as it found
it: the password, email, phone and notification settings are put back. Tests that would harm
the account (the lockout, "email already used") use throwaway accounts with addresses like
`techillionaire+lockout…@gmail.com`.

## Codes and links

Locally they're read from **Mailpit** automatically. SMS codes (phone change) aren't emailed:
the script asks you to paste the code from the comms or identity terminal, or skips it if you
press Enter. To make that automatic too, send identity's output to a file and point
`IDENTITY_LOG` at it:

```bash
pnpm --filter @ryh/identity dev 2>&1 | tee identity.log     # in identity's terminal
IDENTITY_LOG=identity.log bash scripts/e2e/run-all.sh
```

## Settings

| Variable                                                | Default                                                               |                                                   |
| ------------------------------------------------------- | --------------------------------------------------------------------- | ------------------------------------------------- |
| `API_URL`                                               | `http://localhost:8000`                                               | Kong                                              |
| `MAILPIT_URL`                                           | `http://localhost:8025`                                               | empty = paste codes yourself                      |
| `IDENTITY_DIRECT_URL`                                   | `http://localhost:3001`                                               | for 12-gateway's direct-call checks               |
| `IDENTITY_LOG`                                          | (none)                                                                | a file with identity's output, for codes          |
| `TRUSTED_ORIGIN`                                        | `http://localhost:3000`                                               | the frontend's origin                             |
| `NO_PROMPTS`                                            | `0`                                                                   | `1` = never ask; steps needing a code are skipped |
| `FIRST_NAME`, `LAST_NAME`, `EMAIL`, `PHONE`, `PASSWORD` | Lee, Owonikoko, techillionaire@gmail.com, +2349031106037, Reclaim2026 |                                                   |

**Staging:**
`API_URL=https://ryh-gateway.onrender.com MAILPIT_URL= IDENTITY_DIRECT_URL=https://ryh-identity.onrender.com bash scripts/e2e/run-all.sh`.
Paste each code when asked: emails arrive in your inbox (Resend), SMS codes are in ryh-comms'
Render logs. Each run there leaves a few throwaway accounts.

## Adding a flow

Copy a script, keep `source "$(dirname "$0")/lib.sh"` at the top and `finish` at the end. The
helpers: `call METHOD PATH [JSON]`, `check "what" STATUS field=value field~=regex`,
`ensure_member`, `new_member`, `log_in`, `use_jar` (another device), `get_code`,
`get_link_token`, `expect_mail`, `upload`, `skip`.
