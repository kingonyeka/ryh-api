# RYH API reference

Everything the frontend needs to call the API: base URLs, how sign-in and tokens work, every
endpoint, and every error code.

**Services covered so far:** identity (authentication, account, and the admin app's staff
sign-in, team, roles and members), comms (the notification bell) and video (the catalog). This
file grows with each service.

---

## Contents

0. [Start here: staging is live](#start-here-staging-is-live)
1. [Basics](#basics)
2. [Sessions and tokens (read this first)](#sessions-and-tokens-read-this-first)
3. [Errors](#errors)
4. [Screens → endpoints](#screens--endpoints)
5. [Endpoints](#endpoints)
   - [Sign up](#sign-up)
   - [Log in with a password](#log-in-with-a-password)
   - [Sign-in link (passwordless)](#sign-in-link-passwordless)
   - [Forgot password](#forgot-password)
   - [Google and Apple](#google-and-apple)
   - [Session](#session)
   - [Account](#account)
   - [Videos (video service, in progress)](#videos-video-service-in-progress)
   - [Notifications (the bell)](#notifications-the-bell)
   - [Admin app: staff sign-in](#admin-app-staff-sign-in)
   - [Admin app: team, roles and members](#admin-app-team-roles-and-members)
   - [Health assessment (consultation)](#health-assessment-consultation)
   - [Payments (commerce)](#payments-commerce)
   - [The 12-week program (coaching)](#the-12-week-program-coaching)
   - [System](#system)
6. [Error codes](#error-codes)
7. [Open questions for frontend](#open-questions-for-frontend)

---

## Start here: staging is live

You can build against the deployed API now. Auth is complete: sign-up, log-in, sign-in links,
forgot password, sessions and Google. Apple is wired up but switched off for now.

| What             | Value                                                                       |
| ---------------- | --------------------------------------------------------------------------- |
| **Base URL**     | `https://ryh-gateway.onrender.com`                                          |
| Allowed origin   | `http://localhost:3000` (run your dev server there, or ask us to add yours) |
| Health check     | `GET https://ryh-gateway.onrender.com/health` → `{"status":"ok"}`           |
| Google Client ID | Ask the backend team (the same ID goes in your Google button)               |

```env
# .env.local (Next.js)
NEXT_PUBLIC_API_URL=https://ryh-gateway.onrender.com
```

```ts
// Every call: send cookies, send JSON, send the access token when you have one.
export async function api<T>(path: string, init: RequestInit = {}, accessToken?: string) {
  const res = await fetch(`${process.env.NEXT_PUBLIC_API_URL}${path}`, {
    ...init,
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
      ...init.headers,
    },
  });
  const body = res.status === 204 ? undefined : await res.json();
  if (!res.ok) throw body; // RFC 9457 error: branch on body.code
  return body as T;
}
```

### Things that are different on staging (for now)

- **The first request after a quiet spell is slow.** Staging runs on free servers that sleep
  after 15 minutes without traffic; waking takes up to a minute or two. Show a loading state and
  don't use short fetch timeouts. After that, it's normal speed.
- **Emails are real; texts are not yet.** Emails go out through Resend, but until our domain is
  verified they only reach the team's test inbox. SMS codes are printed in the backend's logs.
  Ask the backend team for a code or link when you test with your own email or phone. The links point
  to `http://localhost:3000/auth/sign-in-link?token=…` and
  `http://localhost:3000/auth/reset-password?token=…`, so they open in your local app.
- **Use Chrome for testing.** The API and your app are on different sites, so the refresh
  cookie is `SameSite=None; Secure`. Chrome accepts it; Safari and Brave may block it, which
  makes "stay logged in" fail after a page reload. This goes away when the app and API share a
  domain (`app.…` / `api.…`).
- **Google sign-in is in test mode.** Only Google accounts added as test users can sign in;
  send your Gmail address to the backend team. Others see an "access blocked" screen.
- **Apple sign-in answers `503 provider_not_configured`.** Hide or disable the Apple button on
  that code until it's switched on.
- **Always call the gateway URL above.** The identity service's own URL refuses requests that
  don't come through the gateway (`403 gateway_required`).
- **Test data may be reset.** The staging database is for development and can be wiped.

---

## Basics

| Environment | Base URL                                                      |
| ----------- | ------------------------------------------------------------- |
| Local       | `http://localhost:8000` (the Kong gateway, for every service) |
| Staging     | `https://ryh-gateway.onrender.com`                            |

- **JSON everywhere.** Send `Content-Type: application/json`. Bodies are limited to 100 KB.
- **Always send cookies:** use `credentials: 'include'` with `fetch`, or
  `withCredentials: true` with axios. Without it the refresh cookie never reaches the server.
- **Authenticated calls** send `Authorization: Bearer <accessToken>`.
- **Times** are ISO 8601 in UTC, e.g. `"2026-11-30T09:54:27.290Z"`.
- **Emails** are trimmed and lowercased by the server, so `Tolu@Example.com` and
  `tolu@example.com` are the same account.
- **Phone numbers** need the country code. Spaces, brackets and dashes are fine:
  `"+1 (555) 014-2290"` is stored as `"+15550142290"`.
- **Request IDs:** every response has an `X-Request-Id` header, and every error body has a
  `requestId`. Include it when you report a bug, so the backend can find the logs.
- **Trace IDs:** with monitoring on (staging and production), every response also has an
  `X-Trace-Id` header and every error body a `traceId`: the whole request, step by step, in
  Grafana. Show it on error screens ("Reference: …") next to the request ID. The frontend may
  send a W3C `traceparent` header to join its own traces to ours.
- **CORS:** the gateway allows the origins in the backend's `CORS_ORIGINS` (locally
  `http://localhost:3000`). Tell the backend team if your dev server uses another port.
- **Rate limits:** per IP, 20 requests a minute to the sign-in, sign-up, sign-in link and
  password-reset endpoints (including Google/Apple), and 300 a minute to everything else.
  `RateLimit-Remaining` and `RateLimit-Reset` headers show where you are.

---

## Sessions and tokens (read this first)

Every successful sign-in (sign-up, password, link, Google, Apple) returns the **same shape**:

```json
{
  "accessToken": "eyJhbGciOiJFUzI1NiIs…",
  "accessTokenExpiresAt": "2026-11-30T10:09:27.000Z",
  "user": {
    "id": "0b5c5f0e-1f6a-4c1e-9d0a-2a7f5f6b8c11",
    "fullName": "Tolu Adebayo",
    "email": "tolu@example.com",
    "phone": "+15550142290",
    "emailVerified": true,
    "phoneVerified": true,
    "createdAt": "2026-11-30T09:54:27.290Z"
  }
}
```

and sets a cookie:

```
Set-Cookie: ryh_refresh=…; Path=/v1/auth; HttpOnly; Secure; SameSite=Lax[; Expires=…]
```

There are two tokens:

| Token             | Where it lives                                                    | Lifetime                                                                           | Used for                   |
| ----------------- | ----------------------------------------------------------------- | ---------------------------------------------------------------------------------- | -------------------------- |
| **Access token**  | Your app's **memory** (a variable or store, **not** localStorage) | 15 minutes                                                                         | `Authorization: Bearer …`  |
| **Refresh token** | httpOnly cookie. JavaScript **cannot** read it, by design         | 30 days with "Keep me logged in"; otherwise until the browser closes (12-hour max) | Getting a new access token |

### The pattern to implement

1. **On app start** (and after a page reload, since memory is cleared), call
   `POST /v1/auth/refresh`.
   - `200` → you have an access token; the user is signed in. Then call `GET /v1/account/me`.
   - `401 session_expired` → show the log-in page.
2. **On any `401` with `code: "token_expired"`**, call `/v1/auth/refresh` **once**, then retry
   the original request. If the refresh fails, send the user to log in.
3. **Only one refresh at a time.** The cookie is rotated on every refresh, so two refreshes
   running in parallel would make the server think a token was reused. It would then end the
   session. Share one in-flight promise:

```ts
let refreshing: Promise<string | null> | null = null;

export function refreshAccessToken(): Promise<string | null> {
  refreshing ??= fetch(`${API_URL}/v1/auth/refresh`, { method: 'POST', credentials: 'include' })
    .then(async (res) => (res.ok ? ((await res.json()).accessToken as string) : null))
    .finally(() => {
      refreshing = null;
    });
  return refreshing;
}
```

4. **Log out:** `POST /v1/auth/logout`, then clear the access token from memory.

---

## Errors

Every error uses the same JSON format, [RFC 9457](https://www.rfc-editor.org/rfc/rfc9457)
problem details, with `Content-Type: application/problem+json`:

```json
{
  "type": "about:blank",
  "title": "That password doesn't match",
  "status": 401,
  "detail": "That password doesn't match",
  "code": "invalid_password",
  "requestId": "fad31451-7c9b-4186-905d-37d9b1d2536d",
  "traceId": "4bf92f3577b34da6a3ce929d0e0e4736",
  "attemptsRemaining": 2
}
```

- **Branch on `code`**, never on `title` or `detail`. The wording may change; codes won't.
- `detail` is written for people and is safe to show as-is.
- Some errors carry **extra fields** for the screen (`attemptsRemaining`, `retryAfterSeconds`,
  `maskedEmail`, …). They are listed with each endpoint.
- When `retryAfterSeconds` is present, the `Retry-After` header carries the same number.

**One exception: the gateway's own errors.** When the gateway refuses a request before it
reaches a service, the body is just `{ "message": "…" }`, with no `code`:

| Status | When                                      | What to do                                          |
| ------ | ----------------------------------------- | --------------------------------------------------- |
| 429    | Rate limit hit (`Retry-After` header set) | Show `message`; allow a retry after `Retry-After` s |
| 413    | Body over 1 MB                            | Shouldn't happen with normal forms                  |
| 404    | No such route                             | A wrong URL                                         |

A safe rule: if a `429` has no `code`, it came from the gateway.

**Validation errors** (`400 validation_failed`) list every bad field, so you can show each
message under its input:

```json
{
  "status": 400,
  "code": "validation_failed",
  "detail": "Some fields are invalid",
  "errors": [
    { "field": "email", "message": "Enter a valid email address" },
    {
      "field": "phone",
      "message": "Enter your mobile number with the country code, e.g. +1 555 014 2290"
    }
  ]
}
```

### Field rules

| Field      | Rule                                                               |
| ---------- | ------------------------------------------------------------------ |
| `fullName` | 2–100 characters                                                   |
| `email`    | A valid email, max 254 characters                                  |
| `phone`    | `+` country code + number, 8–15 digits                             |
| `password` | 8–128 characters, **at least one number and one uppercase letter** |
| `code`     | Exactly 6 digits                                                   |

---

## Screens → endpoints

| Screen                                                         | Endpoint(s)                                                                      |
| -------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| Sign up · Step 1 "Your details"                                | `POST /v1/auth/register`                                                         |
| Sign up · Step 2 "Verify it's you"                             | `POST /v1/auth/register/verify`                                                  |
| "Didn't get it? Resend code"                                   | `POST /v1/auth/register/resend`                                                  |
| "Wrong email or number? Go back and edit"                      | `POST /v1/auth/register` again with the corrected details                        |
| Sign up · Step 3 "Create a password"                           | `POST /v1/auth/register/complete`                                                |
| "You're all set"                                               | (shown after a `201` from complete, Google or Apple)                             |
| Log in                                                         | `POST /v1/auth/login`                                                            |
| "Wrong password · N tries left"                                | `401 invalid_password` → `attemptsRemaining`                                     |
| "Log-in paused for 15 minutes"                                 | `423 account_locked` → `retryAfterSeconds`                                       |
| "We couldn't find that account"                                | `404 account_not_found` → `maskedEmail`                                          |
| "Email me a sign-in link" / "Check your inbox" / "Resend link" | `POST /v1/auth/magic-link`                                                       |
| Sign-in link landing page (`/auth/sign-in-link?token=…`)       | `POST /v1/auth/magic-link/verify`                                                |
| "Reset your password" / "Send a new reset link"                | `POST /v1/auth/password/forgot`                                                  |
| Reset link landing page (`/auth/reset-password?token=…`)       | `POST /v1/auth/password/reset/check`                                             |
| "This link has expired"                                        | `410 reset_link_expired` from check or reset                                     |
| "Choose a new password" → "Update password"                    | `POST /v1/auth/password/reset`                                                   |
| "Continue with Google" / "Sign up with Google"                 | `POST /v1/auth/google`                                                           |
| "Continue with Apple" / "Sign up with Apple"                   | `POST /v1/auth/apple`                                                            |
| App start / page reload                                        | `POST /v1/auth/refresh` → `GET /v1/account/me`                                   |
| Dashboard "Welcome, Tolu"                                      | `GET /v1/account/me`                                                             |
| Log out                                                        | `POST /v1/auth/logout`                                                           |
| Profile & settings → Profile                                   | `GET /v1/account/me`, `PATCH /v1/account/profile`                                |
| Update your profile photo (Save / Remove / Undo)               | `PUT` / `DELETE /v1/account/photo`, `POST …/photo/undo`                          |
| Change email or mobile number                                  | `POST /v1/account/email/change` → `…/email/verify`                               |
| Profile & settings → Notifications                             | `GET` / `PUT` / `DELETE /v1/account/notification-preferences`                    |
| Profile & settings → Security                                  | `POST /v1/account/password`                                                      |
| Assessment intro → "Start assessment"                          | `POST /v1/assessments` (guests keep `guestToken`)                                |
| Question 1–6 ("Saved"), "Skip", "Prefer not to say"            | `PUT /v1/assessments/:id/answers/:key`                                           |
| "Review your answers" / "Edit"                                 | `GET /v1/assessments/:id`, then `PUT …/answers/:key`                             |
| "Submit answers" → "Building your profile"                     | `POST /v1/assessments/:id/submit`                                                |
| "Here's your Metabolic-Weight Profile"                         | `GET /v1/assessments/:id/profile`                                                |
| "Download PDF" / "Email my profile"                            | `GET …/profile/pdf` / `POST …/profile/email`                                     |
| Dashboard "Your assessment profile"                            | `GET /v1/assessments/latest`                                                     |
| Product / program page, "Pay in full" / "Pay in 3"             | `GET /v1/products/:slug`, `GET /v1/checkout/quote`                               |
| "Your consultation fee is credited"                            | `GET /v1/credits`, `credit` in the quote                                         |
| "Pay" button                                                   | `POST /v1/checkout` → mount `clientSecret` or go to `checkoutUrl`                |
| "Payment successful" / "Waiting for confirmation"              | `POST /v1/orders/:id/sync`, then `GET /v1/orders/:id`                            |
| "Payment didn't go through · Try again"                        | `POST /v1/orders/:id/installments/1/pay`                                         |
| My orders / Billing history                                    | `GET /v1/orders`                                                                 |
| Order details, installments, "Pay now"                         | `GET /v1/orders/:id`, `POST …/installments/:n/pay`                               |
| "Download receipt"                                             | `GET /v1/orders/:id/payments/:paymentId/receipt`                                 |
| Book · "Choose your consultation"                              | `GET /v1/consultations/types`                                                    |
| Book · calendar and times, "Next available"                    | `GET /v1/consultations/availability`                                             |
| Picking a time ("Held for 10:00")                              | `POST /v1/bookings` (guests keep `guestToken`)                                   |
| "That time was just booked"                                    | `409 slot_taken` → `nextAvailable`                                               |
| "Change" (time)                                                | `PATCH /v1/bookings/:id`                                                         |
| Book · "Your details"                                          | `PUT /v1/bookings/:id/details`                                                   |
| Book · Pay                                                     | `POST /v1/checkout` with the booking's `checkout` payload                        |
| "You're booked"                                                | `GET /v1/bookings/:id` until `status: confirmed`                                 |
| Email link "Sign in securely" (`/auth/booking-link?token=…`)   | `POST /v1/auth/booking-link`                                                     |
| "Confirm it's you" · "Send to email instead" · "Resend code"   | `POST /v1/auth/booking-link/resend`                                              |
| Code (+ optional password) → dashboard                         | `POST /v1/auth/booking-link/confirm`                                             |
| Dashboard "Your next consultation"                             | `GET /v1/bookings`                                                               |
| "Reschedule" / "Cancel"                                        | `POST /v1/bookings/:id/reschedule` / `…/cancel`                                  |
| "Add to calendar" (subscribe)                                  | `POST /v1/bookings/calendar-feed`                                                |
| Waiting room ("Dr. Dieter will let you in")                    | `GET /v1/bookings/:id/visit`, `POST …/visit/check-in`                            |
| In call                                                        | `POST /v1/bookings/:id/visit/join` → Daily                                       |
| Reports list · report · "Share"                                | `GET /v1/reports`, `GET /v1/reports/:id`, `…/pdf`                                |
| 12-week program page, "No cohort open right now"               | `GET /v1/coaching/program`                                                       |
| "Pick your start date" → "Continue to payment"                 | `GET /v1/coaching/cohorts`, `POST /v1/coaching/cohorts/:id/holds`                |
| Program checkout, "You're in"                                  | `POST /v1/checkout` with the hold's `checkout`, `GET /v1/coaching/me`            |
| "Join the waitlist"                                            | `POST /v1/coaching/waitlist`                                                     |
| Program dashboard / Overview                                   | `GET /v1/coaching/enrolments/:id`                                                |
| Schedule · Replays · Assignments · Quizzes tabs                | `GET /v1/coaching/enrolments/:id/{schedule,replays,assignments,quizzes}`         |
| Class lobby → "Join class" → in class → "Rate tonight's class" | `GET` / `POST …/sessions/:id/join`, `PUT …/sessions/:id/rating`                  |
| "Watch replay", transcript                                     | `POST /v1/coaching/sessions/:id/replay`, `GET …/transcript`                      |
| Assignment page, "Attach your log", "Submit"                   | `GET` / `PUT …/assignments/:week`, `POST …/files`, `…/submit`                    |
| Quiz, results, "Retake"                                        | `POST …/quizzes/:week/attempts`, `PUT` / `POST /v1/coaching/quiz-attempts/:id/…` |
| "Add classes to your calendar"                                 | `POST /v1/coaching/calendar`                                                     |

---

## Endpoints

Legend: 🔓 public · 🍪 uses the refresh cookie · 🔑 needs `Authorization: Bearer`

### Sign up

Three steps: details → 6-digit code (sent by SMS **and** email) → password. The account is only
created at step 3.

#### `POST /v1/auth/register` 🔓

Step 1. Also used for "Go back and edit": send the corrected details and you get a new
`registrationId`.

```json
{ "fullName": "Tolu Adebayo", "email": "tolu@example.com", "phone": "+1 555 014 2290" }
```

**201**

```json
{
  "registrationId": "8f0e2c1a-5b7d-4e8f-9a1b-2c3d4e5f6a7b",
  "email": "tolu@example.com",
  "phoneMasked": "+1•••••••2290",
  "codeExpiresAt": "2026-11-30T10:04:27.000Z",
  "resendAvailableAt": "2026-11-30T09:54:57.000Z"
}
```

Use `resendAvailableAt` for the "Resend code in 0:30" countdown. The code is valid for 10
minutes.

| Status | `code`                     | When                                              |
| ------ | -------------------------- | ------------------------------------------------- |
| 400    | `validation_failed`        | Bad fields                                        |
| 409    | `email_already_registered` | That email has an account. Offer "Log in instead" |
| 409    | `phone_already_registered` | That phone number belongs to another account      |
| 429    | `resend_too_soon`          | Same email again within 30 s. `retryAfterSeconds` |

#### `POST /v1/auth/register/resend` 🔓

```json
{ "registrationId": "8f0e2c1a-5b7d-4e8f-9a1b-2c3d4e5f6a7b" }
```

**200**: same body as step 1, with new `codeExpiresAt` and `resendAvailableAt`. The previous
code stops working.

| Status | `code`                   | When                                              |
| ------ | ------------------------ | ------------------------------------------------- |
| 404    | `registration_not_found` | Unknown or already finished. Restart sign-up      |
| 429    | `resend_too_soon`        | Within 30 s of the last code. `retryAfterSeconds` |

#### `POST /v1/auth/register/verify` 🔓

Step 2.

```json
{ "registrationId": "8f0e2c1a-5b7d-4e8f-9a1b-2c3d4e5f6a7b", "code": "482913" }
```

**200**

```json
{ "registrationToken": "q8Zk…", "expiresAt": "2026-11-30T10:24:27.000Z" }
```

Keep `registrationToken` in memory for step 3. It's valid for 30 minutes.

| Status | `code`                   | When                                                          |
| ------ | ------------------------ | ------------------------------------------------------------- |
| 400    | `code_invalid`           | Wrong or expired code. `attemptsRemaining` (5 tries per code) |
| 429    | `too_many_attempts`      | 5 wrong tries. The user must tap "Resend code"                |
| 404    | `registration_not_found` | Restart sign-up                                               |

#### `POST /v1/auth/register/complete` 🔓

Step 3. Creates the account and signs in.

```json
{ "registrationToken": "q8Zk…", "password": "Reclaim2026", "rememberMe": true }
```

`rememberMe` defaults to `true` here.

**201**: [the session response](#sessions-and-tokens-read-this-first), with the cookie set.

| Status | `code`                                                  | When                                         |
| ------ | ------------------------------------------------------- | -------------------------------------------- |
| 400    | `validation_failed`                                     | Password breaks the rules                    |
| 401    | `registration_token_invalid`                            | Expired or already used. Restart sign-up     |
| 409    | `email_already_registered` / `phone_already_registered` | Someone finished first with the same details |

---

### Log in with a password

#### `POST /v1/auth/login` 🔓

```json
{ "email": "tolu@example.com", "password": "Reclaim2026", "rememberMe": false }
```

**200**: the session response, with the cookie set.

| Status | `code`              | Extra fields                       | Show                                                              |
| ------ | ------------------- | ---------------------------------- | ----------------------------------------------------------------- |
| 404    | `account_not_found` | `maskedEmail` (`t•••@example.com`) | "We couldn't find that account"                                   |
| 401    | `invalid_password`  | `attemptsRemaining`                | "That password doesn't match · N tries left"                      |
| 423    | `account_locked`    | `retryAfterSeconds`, `lockedUntil` | "Log-in paused for 15 minutes" (after 5 wrong tries)              |
| 401    | `password_not_set`  | —                                  | Account was made with Google/Apple. Offer those or a sign-in link |
| 403    | `account_disabled`  | —                                  | "Contact support"                                                 |

---

### Sign-in link (passwordless)

#### `POST /v1/auth/magic-link` 🔓

"Email me a sign-in link", and also "Resend link".

```json
{ "email": "tolu@example.com", "rememberMe": false }
```

**202**

```json
{
  "email": "tolu@example.com",
  "expiresAt": "2026-11-30T10:09:27.000Z",
  "resendAvailableAt": "2026-11-30T09:55:12.000Z"
}
```

The email links to **`{APP_URL}/auth/sign-in-link?token=…`**. The link is valid for
**15 minutes**, works **once**, and sending a new one cancels older ones. `rememberMe` is
remembered with the link.

| Status | `code`              | When                                              |
| ------ | ------------------- | ------------------------------------------------- |
| 404    | `account_not_found` | `maskedEmail`                                     |
| 403    | `account_disabled`  |                                                   |
| 429    | `resend_too_soon`   | Within 45 s of the last link. `retryAfterSeconds` |

#### `POST /v1/auth/magic-link/verify` 🔓

Call this from the `/auth/sign-in-link` page, using the `token` from the URL.

```json
{ "token": "the-token-from-the-url" }
```

**200**: the session response, with the cookie set.

| Status | `code`                    | When                                                          |
| ------ | ------------------------- | ------------------------------------------------------------- |
| 400    | `link_invalid_or_expired` | Expired, already used, replaced, or made up. Offer a new link |

---

### Booking sign-in link (after paying as a guest)

A guest who books and pays gets an account automatically (from the name, email and mobile on
the booking) and a "You're booked — sign in" email with a link to
`/auth/booking-link?token=…` (valid 24 hours, works once). The page confirms it's them with a
6-digit code, then lets them set a password (optional) and lands them on the dashboard. The
booking, the order and the assessment are already on the account.

#### `POST /v1/auth/booking-link` 🔓

`{ "token": "…" }` → `200`, and a code is texted to the mobile (emailed if there's no mobile):

```json
{
  "challengeId": "c1f0…",
  "channel": "sms",
  "destination": "•••• 4567",
  "channels": { "sms": true, "email": true },
  "codeExpiresAt": "2026-12-03T17:50:00.000Z",
  "resendAvailableAt": "2026-12-03T17:40:30.000Z",
  "firstName": "Tolu"
}
```

`410 link_expired`: made up, used or over 24 hours old (show "Email me a sign-in link" instead).

#### `POST /v1/auth/booking-link/resend` 🔓

`{ "challengeId": "…", "channel": "email" }` ("Send to email instead"; `channel` optional =
same as before). Same answer, new code. `429 resend_too_soon` (`retryAfterSeconds`, 30 s),
`400 no_phone`, `404 challenge_not_found`.

#### `POST /v1/auth/booking-link/confirm` 🔓

`{ "challengeId": "…", "code": "123456", "password": "…", "rememberMe": true }` (`password`
optional; same rules as sign-up) → `200`, same as log-in plus `"passwordSet": true|false`.
`400 code_invalid` (`attemptsRemaining`, 5 tries, code valid 10 minutes),
`429 too_many_attempts` (resend), `400 password_contains_email`.

### Forgot password

#### `POST /v1/auth/password/forgot` 🔓

"Email me a reset link", and also "Send a new reset link".

```json
{ "email": "tolu@example.com" }
```

**202**, **always**, whether or not the account exists. That way nobody can use this form to
find out who has an account.

```json
{ "email": "tolu@example.com", "resendAvailableAt": "2026-11-30T09:55:12.000Z" }
```

Show "If an account uses this email, we've sent a link". The email links to
**`{APP_URL}/auth/reset-password?token=…`** and is valid for **30 minutes**.

#### `POST /v1/auth/password/reset/check` 🔓

Call it when the reset page opens, to choose between the form and the "expired" screen.

```json
{ "token": "the-token-from-the-url" }
```

**200**: `{ "email": "tolu@example.com" }` → show "Choose a new password".

| Status | `code`               | Extra fields                   | Show                                                                 |
| ------ | -------------------- | ------------------------------ | -------------------------------------------------------------------- |
| 410    | `reset_link_expired` | `email`, `sentAt`, `expiredAt` | "This link has expired" + "Send a new reset link" (pre-fill `email`) |
| 400    | `link_invalid`       | —                              | "This reset link is not valid"                                       |

#### `POST /v1/auth/password/reset` 🔓

```json
{ "token": "the-token-from-the-url", "password": "NewPassword1" }
```

**200**: `{ "passwordUpdated": true }`

**Every device is signed out**, including this one, so send the user to log in with the new
password. A "your password was changed" email is sent. Errors are the same as `check`, plus
`400 validation_failed`.

---

### Google and Apple

The provider's own button gives you an **ID token**; send it here. One endpoint does both
sign-up and log-in.

> Until the client IDs are configured on the server, both endpoints answer
> `503 provider_not_configured`. Hide or disable the buttons on that code.

#### `POST /v1/auth/google` 🔓

```json
{
  "idToken": "<credential from Google Identity Services>",
  "rememberMe": false,
  "nonce": "optional"
}
```

#### `POST /v1/auth/apple` 🔓

```json
{
  "idToken": "<authorization.id_token from Sign in with Apple JS>",
  "fullName": "Ada Obi",
  "rememberMe": false,
  "nonce": "optional"
}
```

Apple sends the user's name **only on their very first sign-in** (`user.name` in the Apple JS
response). When it's there, pass it as `fullName`. Otherwise the name falls back to the part of
the email before `@`.

`nonce` is optional. If you pass a nonce to Google/Apple when starting sign-in, send the same
value here and the server checks it matches.

**Responses**: the session response, with the cookie set, plus `isNewUser`:

- **201**, `"isNewUser": true` → a new account was created → show "You're all set".
- **200**, `"isNewUser": false` → existing account → go to the dashboard. If an account already
  used the same email, Google/Apple is linked to it; its password keeps working too.

Accounts created this way have **no phone number** (`phone: null`) and no password (`hasPassword: false` on `/me`).

| Status | `code`                           | When                                                      |
| ------ | -------------------------------- | --------------------------------------------------------- |
| 401    | `provider_token_invalid`         | Expired, wrong app, tampered. Ask the user to try again   |
| 409    | `email_not_verified_by_provider` | No verified email from the provider. Offer another method |
| 409    | `sign_in_conflict`               | Two first sign-ins at the same moment. Retry once         |
| 403    | `account_disabled`               |                                                           |
| 503    | `provider_not_configured`        | Not switched on yet                                       |
| 503    | `provider_unavailable`           | Couldn't reach Google/Apple. Try again shortly            |

---

### Session

These use the cookie, so they need `credentials: 'include'`. They refuse requests from an
origin that isn't on the allowed list (`403 origin_not_allowed`).

#### `POST /v1/auth/refresh` 🍪

No body. **200**:

```json
{ "accessToken": "eyJ…", "accessTokenExpiresAt": "2026-11-30T10:24:27.000Z" }
```

The cookie is replaced with a new one each time. See
[the pattern to implement](#the-pattern-to-implement).

| Status | `code`            | When                                                                            |
| ------ | ----------------- | ------------------------------------------------------------------------------- |
| 401    | `session_expired` | No cookie, expired, logged out, password reset, or reuse detected. Log in again |

#### `POST /v1/auth/logout` 🍪

No body. **204**, and the cookie is cleared. It's safe to call even when already logged out.

---

### Account

Profile & settings: Profile, Notifications and Security tabs. Every endpoint needs
`Authorization: Bearer`. Payments & receipts will come from the commerce service (not built
yet). The bell's list is under [Notifications](#notifications-the-bell).

#### `GET /v1/account/me` 🔑

**200**: everything the Profile and Security tabs show. `hasPassword` chooses between "Change
password" and "Set a password"; `passwordChangedAt` is for "Last changed 3 months ago".
`firstName`/`lastName` are filled in from `fullName` for older accounts.

```json
{
  "id": "0b5c5f0e-1f6a-4c1e-9d0a-2a7f5f6b8c11",
  "fullName": "Tolu Adebayo",
  "firstName": "Tolu",
  "lastName": "Adebayo",
  "email": "tolu@example.com",
  "phone": "+15550142290",
  "emailVerified": true,
  "phoneVerified": true,
  "avatarUrl": "https://res.cloudinary.com/…/avatars/0b5c…/Xr2…webp",
  "timeZone": "America/New_York",
  "createdAt": "2026-11-30T09:54:27.290Z",
  "hasPassword": true,
  "passwordChangedAt": "2026-09-01T10:00:00.000Z",
  "address": {
    "line1": "12 Main St",
    "line2": null,
    "city": "New York",
    "region": "NY",
    "postalCode": "10001",
    "country": "US"
  },
  "emergencyContact": { "name": "Ade Adebayo", "relationship": "Brother", "phone": "+15550102000" }
}
```

`avatarUrl`, `address` and `emergencyContact` are `null` until set. Sign-in responses
(`user` in login, sign-up, Google…) include `firstName`, `lastName`, `avatarUrl` and `timeZone` too.

| Status | `code`          | When                                          |
| ------ | --------------- | --------------------------------------------- |
| 401    | `token_missing` | No `Authorization` header                     |
| 401    | `token_expired` | Refresh, then retry                           |
| 401    | `token_invalid` | Bad token, or the account is gone or disabled |

#### `PATCH /v1/account/profile` 🔑

"Save changes". Send only what changed; each section can save on its own. `null` clears the
address or emergency contact. Returns the same body as `GET /v1/account/me`, and the toast is
"Your details are saved".

```json
{
  "firstName": "Tolu",
  "lastName": "Adebayo",
  "timeZone": "America/New_York",
  "address": {
    "line1": "12 Main St",
    "city": "New York",
    "region": "NY",
    "postalCode": "10001",
    "country": "US"
  },
  "emergencyContact": {
    "name": "Ade Adebayo",
    "relationship": "Brother",
    "phone": "+1 555 010 2000"
  }
}
```

Rules: names 1–50 characters; `timeZone` is an IANA name (`America/New_York`,
`Africa/Lagos`); `country` is 2 letters; the phone needs a country code. Email and phone are
**not** changed here (see below). `400 validation_failed` lists the bad fields.

#### `PUT /v1/account/photo` 🔑

"Save photo". Send `multipart/form-data` with one file in the field **`photo`**: JPG, PNG or
WebP, up to 5 MB. Do the crop and zoom in the browser, then upload the cropped image (canvas
→ JPEG). The server checks it really is an image, makes it a 512×512 WebP and removes hidden
data such as GPS location. Returns the same body as `GET /v1/account/me`, with the new
`avatarUrl`.

```ts
const form = new FormData();
form.append('photo', croppedBlob, 'photo.jpg');
await fetch(`${API_URL}/v1/account/photo`, {
  method: 'PUT',
  headers: { Authorization: `Bearer ${token}` }, // no Content-Type: the browser sets it
  body: form,
});
```

HEIC (iPhone): the server can't read it. Safari can draw HEIC on a canvas, so export the crop
as JPEG before uploading.

| Status | `code`              | When                                        |
| ------ | ------------------- | ------------------------------------------- |
| 400    | `photo_missing`     | No file in the `photo` field                |
| 413    | `photo_too_large`   | Over 5 MB                                   |
| 415    | `photo_unsupported` | Not a JPG, PNG or WebP (or not an image)    |
| 429    | `rate_limited`      | More than 10 uploads a minute (the gateway) |

#### `DELETE /v1/account/photo` 🔑

"Remove photo". Returns the profile with `avatarUrl: null`.

#### `POST /v1/account/photo/undo` 🔑

"Undo" on the "Profile photo updated" toast. Brings back the photo from before the last
change or removal (and calling it again swaps back). `400 nothing_to_undo` if there was never
a photo.

#### Changing email or mobile number 🔑

A 6-digit code goes to the **new** email (or by SMS to the new number). The change only
happens when the code is entered; the old address is then told about it. Codes last 10
minutes, can be resent after 30 seconds, and stop working after 5 wrong tries.

| Endpoint                        | Body                   | Success                                                                  |
| ------------------------------- | ---------------------- | ------------------------------------------------------------------------ |
| `POST /v1/account/email/change` | `{ "email": "…" }`     | `202 { kind, sentTo: "t•••@example.com", expiresAt, resendAvailableAt }` |
| `POST /v1/account/email/verify` | `{ "code": "048216" }` | `200` the profile, with the new email                                    |
| `POST /v1/account/phone/change` | `{ "phone": "+1 …" }`  | `202 { kind, sentTo: "+1••••••2290", expiresAt, resendAvailableAt }`     |
| `POST /v1/account/phone/verify` | `{ "code": "048216" }` | `200` the profile, with the new number                                   |

| Status | `code`                        | When                                        |
| ------ | ----------------------------- | ------------------------------------------- |
| 400    | `unchanged`                   | That is already their email/number          |
| 409    | `email_taken` / `phone_taken` | Another account uses it                     |
| 429    | `resend_too_soon`             | Wait `retryAfterSeconds`                    |
| 400    | `code_invalid`                | Wrong or expired code (`attemptsRemaining`) |
| 429    | `too_many_attempts`           | 5 wrong codes: send a new code              |
| 404    | `no_pending_change`           | No code was sent, or it was already used    |

On staging, codes sent by email arrive by email; codes sent by SMS are printed in comms' Render
logs.

#### `POST /v1/account/password` 🔑

Security → "Update password".

```json
{ "currentPassword": "Reclaim2026", "newPassword": "Fresh2026Start" }
```

`currentPassword` is required when `hasPassword` is true; Google/Apple accounts without a
password leave it out to set their first one. Rules: 8+ characters, a number, an uppercase
letter, and not containing their email. This device stays signed in, **every other device is
signed out**, and a confirmation email is sent.

**200**: `{ "passwordUpdated": true, "passwordChangedAt": "…", "otherDevicesSignedOut": 2 }`

| Status | `code`                      | When                                        |
| ------ | --------------------------- | ------------------------------------------- |
| 400    | `current_password_required` | Account has a password but none was sent    |
| 400    | `current_password_invalid`  | Current password is wrong                   |
| 400    | `password_unchanged`        | New password is the same as the current one |
| 400    | `password_contains_email`   | New password contains their email           |
| 400    | `validation_failed`         | Breaks a rule (see `errors`)                |

#### Notification preferences 🔑

| Endpoint                                      | Purpose                   |
| --------------------------------------------- | ------------------------- |
| `GET /v1/account/notification-preferences`    | The table and quiet hours |
| `PUT /v1/account/notification-preferences`    | "Save preferences"        |
| `DELETE /v1/account/notification-preferences` | "Reset to default"        |

All three return:

```json
{
  "channels": {
    "visitReminders": { "email": true, "sms": true, "inApp": true },
    "reportsAndResults": { "email": true, "sms": false, "inApp": true },
    "planReminders": { "email": false, "sms": false, "inApp": true },
    "consultationTeamMessages": { "email": true, "sms": true, "inApp": true },
    "courseUpdates": { "email": true, "sms": false, "inApp": true },
    "paymentsAndReceipts": { "email": true, "sms": false, "inApp": true },
    "newsAndOffers": { "email": false, "sms": false, "inApp": false }
  },
  "required": ["visitReminders", "paymentsAndReceipts"],
  "quietHours": { "enabled": true, "start": "21:00", "end": "07:00" },
  "timeZone": "America/New_York",
  "isDefault": true
}
```

`PUT` takes the changed rows only, or all of them:
`{ "channels": { "newsAndOffers": { "email": true, "sms": false, "inApp": true } }, "quietHours": { "enabled": false } }`.
Rows in `required` must keep `email: true` (`400 validation_failed` otherwise). Quiet hours
use the member's `timeZone`; visit reminders still come through. For "Undo", `PUT` the
previous values back.

---

### Videos (video service)

Free and premium standalone videos, hosted on **Vimeo**. Not the 12-week program (that comes from
the coaching service, [below](#the-12-week-program-coaching)). Free videos play for anyone, signed in or not; premium videos for
members who bought them (or were given them), whenever they like, for good.

Every video is hidden on vimeo.com and plays **only inside our app's domains** (Vimeo
domain-level privacy). The API hands out the player URL only to people allowed to watch.

#### `GET /v1/videos` 🔓 (token optional)

Published videos in catalog order. With `Authorization: Bearer`, premium videos the member
owns show `access: "owned"`.

```json
{
  "videos": [
    {
      "id": "6f1c…",
      "slug": "metabolic-masterclass",
      "title": "Metabolic Masterclass",
      "description": "…",
      "tier": "premium",
      "durationSeconds": 1820,
      "thumbnailUrl": "https://…",
      "publishedAt": "2026-12-01T09:00:00.000Z",
      "access": "locked"
    }
  ]
}
```

`access`: `free` (free video), `owned` (bought or given), `locked` (premium, show "Buy").

#### `GET /v1/videos/:slug` 🔓 (token optional)

One video, same fields. `404 video_not_found` for unknown or unpublished videos.

#### `POST /v1/videos/:id/playback` 🔓 (free) or 🔑 (premium)

`:id` is the video's ID or slug.

```json
{
  "videoId": "6f1c…",
  "provider": "vimeo",
  "vimeoId": "1029384756",
  "embedUrl": "https://player.vimeo.com/video/1029384756?h=…&dnt=1&title=0&byline=0&portrait=0&badge=0#t=2m5s",
  "startAt": 125,
  "durationSeconds": 1820,
  "saveProgress": true
}
```

Put `embedUrl` in an `<iframe allow="autoplay; fullscreen; picture-in-picture">`, or use Vimeo's
Player SDK (`@vimeo/player`) to read the position for progress. `#t=` starts where they stopped.
`401 sign_in_required` (premium, signed out); `403 video_locked` with
`purchase: { kind: "video", refId: "<slug>" }`: show "Buy", price from
`GET /v1/products?kind=video&refId=<slug>`, then the usual checkout. `409 video_not_ready`.

#### `PUT /v1/videos/:id/progress` 🔑

`{ "positionSeconds": 125 }` every ~15 seconds and on pause →
`{ videoId, positionSeconds, durationSeconds, percent, completed }`. At 90% it's completed
(once: `video.completed.v1`). Signed out, don't call it (`saveProgress: false`).

#### `GET /v1/videos/continue-watching` 🔑 · `GET /v1/videos/library` 🔑

"Continue watching": started (10 s+), not finished, newest first. "My videos": the premium
videos they own (`source`: `purchase` | `grant`, `ownedSince`). Each:
`{ id, slug, title, tier, thumbnailUrl, durationSeconds, positionSeconds, percent, completed, lastWatchedAt }`.

#### Buying

Premium videos are commerce products with `kind: "video"` and `refId` = the video's slug. When
the payment goes through, access arrives by event (a second or two: poll the video's `access`).
Guests get it once their account exists. A full refund takes it away; "Your video is ready" is
emailed.

#### Admin app: videos 🔑 (staff)

| Endpoint                                     | Permission            |                                                                                                                                                                                                                 |
| -------------------------------------------- | --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /v1/admin/videos?status=`               | `videos:manage`       | All videos (`draft`, `processing`, `ready`, `failed`, `published`, `archived`), with `vimeoId`, `playerUrl`, `owners`                                                                                           |
| `POST /v1/admin/videos`                      | `videos:manage`       | `{ "title", "tier": "free" \| "premium", "slug"?, "description"?, "sortOrder"? }` → `201` draft. `409 slug_taken`                                                                                               |
| `GET` / `PATCH /v1/admin/videos/:id`         | `videos:manage`       | Edit `title`, `slug`, `description`, `tier`, `sortOrder`, `thumbnailUrl`                                                                                                                                        |
| `POST /v1/admin/videos/:id/upload`           | `videos:manage`       | `{ "size": bytes }` → `{ video, upload: { approach: "tus", uploadUrl } }`: send the file from the browser straight to Vimeo with tus (`tus-js-client`, resumable, up to 200 GB)                                 |
| `POST /v1/admin/videos/:id/link`             | `videos:manage`       | `{ "vimeo": "https://vimeo.com/1029384756" }` (link or ID): a video already on Vimeo, made private and locked to our domains. `400 invalid_vimeo_link`, `404 provider_video_not_found`, `409 vimeo_video_taken` |
| `POST /v1/admin/videos/:id/sync`             | `videos:manage`       | "Check Vimeo now" (a job also checks every minute): `processing` → `ready` (duration, thumbnail) or `failed` (`processingError`)                                                                                |
| `POST /v1/admin/videos/:id/publish`          | `videos:manage`       | `ready` or `archived` → in the catalog. `409 video_not_ready`                                                                                                                                                   |
| `POST /v1/admin/videos/:id/archive`          | `videos:manage`       | Out of the catalog; owners keep watching                                                                                                                                                                        |
| `PUT /v1/admin/videos/order`                 | `videos:manage`       | `{ "ids": [first, …] }`                                                                                                                                                                                         |
| `GET /v1/admin/videos/:id/grants`            | `video_access:manage` | Who has it                                                                                                                                                                                                      |
| `POST /v1/admin/videos/:id/grants`           | `video_access:manage` | `{ "userId" }`: give it (no payment)                                                                                                                                                                            |
| `DELETE /v1/admin/videos/:id/grants/:userId` | `video_access:manage` | Take it back. `404 grant_not_found`                                                                                                                                                                             |

---

### Notifications (the bell)

From the comms service. Emails and texts are sent by the backend; these endpoints are only for
the in-app list.

#### `GET /v1/notifications` 🔑

`?limit=20` (max 50) and, for the next page, `&before=<nextBefore>`. Newest first.

```json
{
  "notifications": [
    {
      "id": "8d2f…",
      "category": "reportsAndResults",
      "title": "Your consultation report is ready",
      "body": "Reviewed and approved by your consultant.",
      "link": "/reports/123",
      "readAt": null,
      "createdAt": "2026-12-02T11:05:00.000Z"
    }
  ],
  "unreadCount": 2,
  "nextBefore": null
}
```

`unreadCount` is the "2 new" badge. `category` is `null` for account and security messages.
Use `createdAt` for "Today" / "Earlier" and `link` for where tapping goes.

#### `POST /v1/notifications/:id/read` 🔑

Opened one. Returns the notification with `readAt` and the new `unreadCount`.
`404 notification_not_found` if it isn't theirs.

#### `POST /v1/notifications/read-all` 🔑

"Mark all read". `{ "updated": 2, "unreadCount": 0 }`.

### Admin app: staff sign-in

For the **admin web app** only. Staff are separate from members: their own accounts, cookie and
endpoints (`/v1/staff/*`). Nobody signs up as staff: the first super admin is created by the
backend team, and everyone else is invited. **Every staff member must use an authenticator app**
(Google Authenticator, Microsoft Authenticator, 1Password…).

How it works:

```
Invite email → "Set up your account" (password) → scan QR code → 6-digit code → signed in
Log in       → email + password → 6-digit code (or a recovery code) → signed in
```

- A correct password doesn't sign you in. It returns `{ mfa, mfaToken, mfaTokenExpiresAt }`.
  `mfa: "setup"` means show the QR code screen; `"verify"` means ask for the code. The
  `mfaToken` lasts **5 minutes and 5 wrong codes**; after that, `401 mfa_token_invalid` → back
  to the log-in screen.
- Signed in = `{ accessToken, accessTokenExpiresAt, staff }` plus an httpOnly cookie
  `ryh_staff_refresh` (path `/v1/staff/auth`). Same pattern as members: keep the access token in
  memory, call `POST /v1/staff/auth/refresh` on app start and when it expires. Sessions end
  after 12 hours or when the browser closes.
- `staff.permissions` (e.g. `["members:read", "staff:manage"]`) tells the admin app which
  sections and buttons to show. The API checks them again on every request.
- The admin app's URL must be in `CORS_ORIGINS` (locally `http://localhost:3100`).

The `staff` object (also `GET /v1/staff/me` and every item in the staff list):

```json
{
  "id": "…",
  "email": "ada@reclaimyourhealth.com",
  "fullName": "Ada Obi",
  "status": "active",
  "roles": [{ "id": "…", "key": "support", "name": "Support" }],
  "permissions": ["members:manage", "members:read"],
  "mfaEnabled": true,
  "inviteExpiresAt": null,
  "lastLoginAt": "2026-12-03T09:12:00.000Z",
  "passwordChangedAt": "2026-12-01T10:00:00.000Z",
  "deactivatedAt": null,
  "createdAt": "2026-12-01T09:58:00.000Z"
}
```

`status` is `invited` (hasn't set a password yet), `active` or `deactivated`.

| Endpoint                                      | Body                                                 | Answer                                                                                 |
| --------------------------------------------- | ---------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `POST /v1/staff/auth/login` 🔓                | `{ email, password }`                                | `200 { mfa, mfaToken, mfaTokenExpiresAt }`                                             |
| `POST /v1/staff/auth/mfa/setup` 🔓            | `{ mfaToken }`                                       | `200 { secret, otpauthUrl }`: draw `otpauthUrl` as a QR code; show `secret` for typing |
| `POST /v1/staff/auth/mfa/setup/confirm` 🔓    | `{ mfaToken, code }`                                 | Signed in, plus `recoveryCodes` (10, **shown once**)                                   |
| `POST /v1/staff/auth/mfa/verify` 🔓           | `{ mfaToken, code }` or `{ mfaToken, recoveryCode }` | Signed in (`recoveryCodesRemaining` when a recovery code was used)                     |
| `POST /v1/staff/auth/refresh` 🍪              | —                                                    | `200 { accessToken, accessTokenExpiresAt }`                                            |
| `POST /v1/staff/auth/logout` 🍪               | —                                                    | `204`                                                                                  |
| `POST /v1/staff/auth/invite/check` 🔓         | `{ token }` (from `/auth/accept-invite?token=…`)     | `200 { email, fullName, expiresAt }`                                                   |
| `POST /v1/staff/auth/invite/accept` 🔓        | `{ token, password, fullName? }`                     | `200 { mfa: "setup", mfaToken, … }` → QR code screen                                   |
| `POST /v1/staff/auth/password/forgot` 🔓      | `{ email }`                                          | Always `202 { email, resendAvailableAt }`                                              |
| `POST /v1/staff/auth/password/reset/check` 🔓 | `{ token }` (from `/auth/reset-password?token=…`)    | `200 { email }`                                                                        |
| `POST /v1/staff/auth/password/reset` 🔓       | `{ token, password }`                                | `200 { passwordUpdated: true }`; every admin session ends                              |
| `GET /v1/staff/me` 🔑                         | —                                                    | `200 staff`                                                                            |
| `PATCH /v1/staff/me` 🔑                       | `{ fullName }`                                       | `200 staff`                                                                            |
| `POST /v1/staff/me/password` 🔑               | `{ currentPassword, newPassword }`                   | `200 { passwordUpdated, passwordChangedAt }`; other sessions end                       |
| `POST /v1/staff/me/recovery-codes` 🔑         | `{ code }` (a current 6-digit code)                  | `200 { recoveryCodes }` (the old ones stop working)                                    |

Links in staff emails point to the admin app: `/auth/accept-invite?token=…` (72 hours) and
`/auth/reset-password?token=…` (30 minutes).

| Error                     | When                                                           |
| ------------------------- | -------------------------------------------------------------- |
| `401 invalid_credentials` | Wrong email or password (the same answer for both, on purpose) |
| `423 account_locked`      | 5 wrong passwords: paused 15 minutes (`retryAfterSeconds`)     |
| `403 account_disabled`    | The staff member was deactivated                               |
| `401 mfa_code_invalid`    | Wrong or already-used code (`attemptsRemaining`)               |
| `401 mfa_token_invalid`   | The 2FA step expired or had 5 wrong codes: log in again        |
| `400 mfa_wrong_step`      | Called setup when 2FA exists, or verify before it does         |
| `410 link_expired`        | Invite or reset link used or expired (`email` included)        |
| `400 link_invalid`        | Unknown link                                                   |
| `403 staff_only`          | A member's token on a staff or admin endpoint                  |

### Admin app: team, roles and members

Every endpoint needs a staff access token and the permission shown. Missing permission →
`403 forbidden`. Lists take `limit` (1–100, default 20) and `offset`, and answer with `total`.

| Endpoint                                 | Permission       | Body / query                                            | Answer                                                  |
| ---------------------------------------- | ---------------- | ------------------------------------------------------- | ------------------------------------------------------- |
| `GET /v1/admin/staff`                    | `staff:read`     | `?q=&status=invited\|active\|deactivated&roleId=`       | `{ staff: [staff], total }`                             |
| `GET /v1/admin/staff/:id`                | `staff:read`     |                                                         | `staff`                                                 |
| `POST /v1/admin/staff/invites`           | `staff:manage`   | `{ email, fullName, roleIds: [uuid] }`                  | `201 staff` (invite emailed)                            |
| `POST /v1/admin/staff/:id/invite/resend` | `staff:manage`   |                                                         | `staff`                                                 |
| `DELETE /v1/admin/staff/:id/invite`      | `staff:manage`   | Cancels an invite not yet accepted                      | `204`                                                   |
| `PATCH /v1/admin/staff/:id`              | `staff:manage`   | `{ fullName?, roleIds? }`                               | `staff`                                                 |
| `POST /v1/admin/staff/:id/deactivate`    | `staff:manage`   | Signs them out everywhere                               | `staff`                                                 |
| `POST /v1/admin/staff/:id/reactivate`    | `staff:manage`   |                                                         | `staff`                                                 |
| `POST /v1/admin/staff/:id/mfa/reset`     | `staff:manage`   | Lost phone: they set up 2FA again at next log-in        | `staff`                                                 |
| `GET /v1/admin/permissions`              | `staff:read`     | For the role editor's checkboxes                        | `{ permissions: [{ key, area, label }] }`               |
| `GET /v1/admin/roles`                    | `staff:read`     |                                                         | `{ roles: [role] }`                                     |
| `POST /v1/admin/roles`                   | `roles:manage`   | `{ name, description?, permissions: [key] }`            | `201 role`                                              |
| `PATCH /v1/admin/roles/:id`              | `roles:manage`   | `{ name?, description?, permissions? }`                 | `role`                                                  |
| `DELETE /v1/admin/roles/:id`             | `roles:manage`   |                                                         | `204`                                                   |
| `GET /v1/admin/members`                  | `members:read`   | `?q=` (name, email or phone) `&status=active\|disabled` | `{ members: [member], total }`                          |
| `GET /v1/admin/members/:id`              | `members:read`   |                                                         | member + `address`, `emergencyContact`, `signInMethods` |
| `POST /v1/admin/members/:id/disable`     | `members:manage` | `{ reason? }`. Signs them out everywhere                | member                                                  |
| `POST /v1/admin/members/:id/enable`      | `members:manage` |                                                         | member                                                  |

A `role`: `{ id, key, name, description, permissions, allPermissions, isSystem, staffCount }`.
The **Super admin** role (`key: "super_admin"`, `isSystem: true`) has every permission and can't
be edited or deleted. A `member` is the member's profile (as in `GET /v1/account/me`) plus
`status`.

Rules the API enforces (show these errors as messages):

| Error                         | When                                                                                                                               |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `403 permission_escalation`   | Giving, removing or editing permissions you don't have yourself (`missingPermissions`), or managing someone more powerful than you |
| `409 last_super_admin`        | It would leave no active super admin                                                                                               |
| `400 cannot_change_self`      | Deactivating yourself or resetting your own 2FA                                                                                    |
| `409 staff_exists`            | The email already belongs to a staff member                                                                                        |
| `409 staff_already_invited`   | They already have an invite: resend it instead                                                                                     |
| `409 invite_already_accepted` | Resend or cancel on someone who has accepted                                                                                       |
| `409 role_in_use`             | Deleting a role someone still has (`staffCount`)                                                                                   |
| `403 role_locked`             | Editing or deleting the super admin role                                                                                           |

Role changes apply at once on these endpoints; other services see them on the next token
refresh (at most 15 minutes).

---

### Health assessment (consultation)

Anyone can take it, signed in or not. **Guests:** `POST /v1/assessments` returns a
`guestToken`. Keep it (local storage) and send it on every assessment request as
`X-Assessment-Token: <guestToken>`. **Members** just send their access token. Someone else's
assessment always answers `404 assessment_not_found`.

#### `GET /v1/assessment/questions` 🔓

The 6 online questions, in order, with everything needed to draw them.

```json
{
  "sections": [{ "key": "goals_body", "title": "Goals & body" }, …],
  "questions": [
    {
      "key": "main_goal",
      "section": "goals_body",
      "position": 1,
      "type": "single",
      "prompt": "What's your main goal?",
      "help": "Pick the one that matters most right now. You can add more later.",
      "options": [{ "value": "lose_weight", "label": "Lose weight and keep it off", "description": "A plan that lasts beyond the first month" }, …],
      "fields": null,
      "allowPreferNotToSay": false
    }
  ],
  "total": 6,
  "estimatedSeconds": 120,
  "scale": { "maxScore": 32, "levels": [{ "key": "low", "label": "Low", "min": 0, "max": 7 }, …] }
}
```

The values to send, by question:

| Key                   | `value`                                                                                                                                                           |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `main_goal`           | `"lose_weight"`, `"health_markers"`, `"more_energy"`, `"understand_metabolism"`                                                                                   |
| `body`                | `{ "heightCm": 170, "weightKg": 105, "dateOfBirth": "1984-03-14", "units": "metric" }` (convert ft/in and lb to metric; `units` is how they typed it; 18 or over) |
| `tried_before`        | `["calorie_counting", "keto_low_carb", …]` (`"nothing_yet"` alone)                                                                                                |
| `high_blood_pressure` | `{ "answer": "yes", "medication": "yes_prescribed" \| "no" \| "not_sure", "medicationName": "Lisinopril, 10 mg" }` or `{ "answer": "no" }`                        |
| `late_eating`         | `1`–`5` (Never … Most nights)                                                                                                                                     |
| `emotional_eating`    | `"rarely_never"`, `"sometimes"`, `"often"`, `"most_days"`                                                                                                         |
| any                   | `null` = skip / "Prefer not to say"                                                                                                                               |

#### `POST /v1/assessments` 🔓 (token optional)

Body (optional): `{ "restart": true }` to start again instead of resuming (members).

→ `201` new, or `200` a member's unfinished one:

```json
{
  "assessment": {
    "id": "…",
    "reference": "RYH-A-1BEE56",
    "status": "draft",
    "progress": { "answered": 0, "skipped": 0, "total": 6, "nextQuestion": "main_goal" },
    "answers": [],
    "derived": {},
    "hasProfile": false,
    "claimed": false
  },
  "guestToken": "x7Q…(43 characters, guests only)"
}
```

#### `GET /v1/assessments/:id` 🔓 + guest token or 🔑

The review page: `progress`, every `answers[]` (`questionKey`, `value`, `skipped`, `source`) in
question order, and `derived` (`bmi`, `age`). `status`: `draft` → `submitted` → `completed`.

#### `PUT /v1/assessments/:id/answers/:key` 🔓 + guest token or 🔑

`{ "value": … }` (see the table). Saves at once: show "Saved" on `200`.

```json
{
  "questionKey": "body",
  "skipped": false,
  "value": { "heightCm": 170, "weightKg": 105, "dateOfBirth": "1984-03-14", "units": "metric" },
  "derived": { "bmi": 36.3, "age": 42 },
  "progress": { "answered": 2, "skipped": 0, "total": 6, "nextQuestion": "tried_before" }
}
```

Errors: `400 validation_failed` (with `errors[].field`), `404 question_not_found`,
`403 question_for_call` (one of Dr. Dieter's questions), `409 assessment_completed`.

#### `POST /v1/assessments/:id/submit` 🔓 + guest token or 🔑

"Submit answers" → `200` the profile (below). `400 nothing_answered` if everything was skipped.
Changing an answer later re-scores it automatically.

#### `GET /v1/assessments/:id/profile` 🔓 + guest token or 🔑

```json
{
  "stage": "preliminary",
  "answered": 6,
  "total": 12,
  "score": 15,
  "maxScore": 32,
  "level": { "key": "moderate", "label": "Moderate", "title": "Moderate metabolic-weight pattern", "summary": "Several patterns…", "min": 13, "max": 20 },
  "scale": [{ "key": "low", "label": "Low", "min": 0, "max": 7 }, …],
  "drivers": [
    { "key": "belly_waist", "label": "Belly & waist", "description": "…", "score": 4, "level": "high" },
    { "key": "energy_crashes", "label": "Energy crashes", "description": "…", "score": null, "level": null }
  ],
  "standsOut": { "headline": "Your weight is driven by blood sugar, belly & waist and cravings.", "drivers": ["blood_sugar", "belly_waist", "cravings"] },
  "primaryGoal": { "key": "lose_weight", "label": "Lose weight and keep it off" },
  "readiness": null,
  "measurements": { "bmi": 36.3, "age": 42, "heightCm": 170, "weightKg": 105 },
  "flags": { "highBloodPressure": true, "onBloodPressureMedication": true, "medicationName": "Lisinopril, 10 mg once a day" },
  "banners": [{ "key": "keep_taking_medication", "title": "Keep taking your medication as prescribed", "text": "…" }],
  "recommendation": {
    "primary": { "slug": "fit-consultation", "kind": "consultation", "title": "Metabolic Reset Fit Consultation", "blurb": "…", "reasons": ["Your moderate pattern (15 of 32) has 3 drivers working together.", "…"] },
    "alternatives": [{ "slug": "strategy-consultation", … }, { "slug": "complete-course", … }]
  },
  "summary": [{ "section": "goals_body", "title": "Goals & body", "lines": ["Lose weight and keep it off", "170 cm · 105 kg · BMI 36.3 · age 42"] }]
}
```

- `stage`: `preliminary` (online answers only: show "Assessment only · not yet reviewed") or
  `complete` (after the call: "12 of 12 answered").
- A driver with `score: null` hasn't been asked yet (blurred/locked until the call).
- `recommendation.*.slug` is the commerce product slug: `GET /v1/products/:slug` for its price.
  `409 assessment_not_submitted` before submitting.

#### `GET /v1/assessments/:id/profile/pdf` 🔓 + guest token or 🔑

"Download PDF": `application/pdf`, `Content-Disposition: attachment; filename="reclaim-assessment-RYH-A-….pdf"`.

#### `POST /v1/assessments/:id/profile/email` 🔓 + guest token or 🔑

"Email my profile" with the PDF attached. Members: always their account email (the body is
ignored). Guests: `{ "email": "tolu@example.com", "fullName": "Tolu Adebayo" }` (name optional).
→ `202 { "sentTo": "tolu@example.com" }`. `429 too_many_emails` after 3 in an hour.

#### `POST /v1/assessments/:id/claim` 🔑 + guest token

After a guest signs up: their assessment moves to the account, and the guest token stops working.
`400 guest_token_required`. (After paying as a guest, this will happen automatically.)

#### `GET /v1/assessments/latest` 🔑 · `GET /v1/assessments` 🔑

The dashboard's "Your assessment profile" (`{ assessment, profile }`, `404` if none) and the
member's assessments for Reports, newest first.

#### Admin app: assessments 🔑 (staff)

| Endpoint                                     | Permission             |                                                          |
| -------------------------------------------- | ---------------------- | -------------------------------------------------------- |
| `GET /v1/admin/assessment/questions`         | `consultations:read`   | All 12, including Dr. Dieter's 6 for the call            |
| `GET /v1/admin/assessments`                  | `consultations:read`   | `userId`, `status`, `limit` (≤ 100), `offset`            |
| `GET /v1/admin/assessments/:id`              | `consultations:read`   | Answers, profile, `callQuestionsOpen` (still to ask)     |
| `PUT /v1/admin/assessments/:id/answers/:key` | `consultations:manage` | `{ "value": … }` an answer given on the call (or a fix)  |
| `POST /v1/admin/assessments/:id/complete`    | `consultations:manage` | Scores all answers: the full profile; locks member edits |
| `GET /v1/admin/assessments/:id/profile/pdf`  | `consultations:read`   | The PDF                                                  |

Call question values: `measurements` `{ "waistCm": 108, "goalWeightKg": 85, "bloodPressure": "142/90" }`,
`energy_crashes` `1`–`5`, `lifestyle` `{ "activity": "low|moderate|high", "sleepHours": 6, "stress": "low|moderate|high" }`,
`life_stage` `"none|perimenopause|menopause|low_testosterone|postpartum"`,
`blood_sugar_history` `"normal|not_checked|borderline|diabetes"`, `readiness` `1`–`5`.

### Booking a consultation (consultation)

Dr. Dieter's hours are Mon, Tue, Wed, Fri and Sat, 9–12 and 1–5 **New York time**, with no
breaks between calls. Every time is stored and sent in **UTC** (`startsAt`); send the viewer's
time zone (`Intl.DateTimeFormat().resolvedOptions().timeZone`) and the API adds labels in that
zone. Bookings open from 2 hours to 60 days ahead.

**The flow:** pick a type → pick a time (`POST /v1/bookings` holds it for **10 minutes**) →
"Your details" (`PUT …/details`) → pay (`POST /v1/checkout` with the booking's `checkout`
payload) → the booking becomes `confirmed` when the payment goes through. Guests (no account)
keep the `guestToken` from the hold and send it as **`X-Booking-Token`**; checkout gives them an
`X-Order-Token` too (see Payments). If the hold runs out before paying and someone else takes
the time, the booking ends as `conflict` and the payment is refunded by staff.

#### `GET /v1/consultations/types` 🔓

`{ "types": [{ "key": "fit", "name": "Metabolic Reset Fit Consultation", "shortName": "Fit Consultation", "minutes": 30, "productSlug": "fit-consultation", "description": "…" }, { "key": "strategy", …, "minutes": 75 }] }`.
Price: `GET /v1/products/:productSlug`.

#### `GET /v1/consultations/availability` 🔓

`?visitType=fit&from=2026-12-07&days=7&timeZone=Africa/Lagos` (`from` default today, `days`
1–14, default 7; `timeZone` default New York).

```json
{
  "visitType": { "key": "fit", "name": "…", "minutes": 30 },
  "clinician": { "id": "…", "name": "Dr. Dieter", "title": "Lead physician" },
  "timeZone": "Africa/Lagos",
  "zoneLabel": "GMT+1",
  "from": "2026-12-03",
  "to": "2026-12-09",
  "nextAvailable": "2026-12-04T14:00:00.000Z",
  "days": [
    { "date": "2026-12-03", "weekday": "Thu", "open": 0, "closed": true, "slots": [] },
    {
      "date": "2026-12-04",
      "weekday": "Fri",
      "open": 11,
      "closed": false,
      "slots": [
        {
          "startsAt": "2026-12-04T14:00:00.000Z",
          "endsAt": "…",
          "label": "3:00 PM",
          "period": "afternoon",
          "available": true
        }
      ]
    }
  ]
}
```

`days` are dates in the viewer's zone; `open` = free times that day (dots on the calendar).

#### `POST /v1/bookings` 🔓 or 🔑

`{ "visitType": "fit", "startsAt": "2026-12-05T20:00:00.000Z", "timeZone": "Africa/Lagos", "assessmentId": "…" }`
(`assessmentId` optional: guests also send `X-Assessment-Token`). → `201`:

```json
{
  "booking": {
    "id": "1748…",
    "reference": "BK-CXAL7X",
    "status": "held",
    "visitType": { "key": "fit", "name": "…", "shortName": "Fit Consultation", "minutes": 30 },
    "clinician": { "name": "Dr. Dieter", "title": "Lead physician" },
    "startsAt": "2026-12-05T20:00:00.000Z",
    "endsAt": "2026-12-05T20:30:00.000Z",
    "timeZone": "Africa/Lagos",
    "local": { "date": "Sat, Dec 5", "time": "9:00 PM", "zone": "GMT+1" },
    "hold": { "expiresAt": "…", "secondsLeft": 599 },
    "details": { "fullName": null, "email": null, "phone": null },
    "detailsComplete": false,
    "checkout": null,
    "orderId": null
  },
  "guestToken": "DA_Pkuj…"
}
```

Members get their name and email filled in and no `guestToken`; a member's new hold replaces
their previous one (`cancelReason: "replaced"`). `409 slot_taken` → `nextAvailable` (3 times);
`400 slot_unavailable`, `slot_too_soon`, `slot_too_far`.

#### `GET /v1/bookings/:id` 🔓 + booking token or 🔑

The booking (as above). `hold` is `null` once it's not held. Poll it after paying until
`status` is `confirmed`. Statuses: `held`, `confirmed`, `expired` (hold ran out), `cancelled`,
`conflict` (paid after the hold ran out and the time was taken).

#### `PATCH /v1/bookings/:id` 🔓 + booking token or 🔑

"Change": `{ "startsAt": "…" }` → the booking, held again for 10 minutes.
`409 booking_not_held` once paid or expired.

#### `PUT /v1/bookings/:id/details` 🔓 + booking token or 🔑

`{ "fullName": "Tolu Adebayo", "email": "tolu@example.com", "phone": "+2348031234567" }` → the
booking with `detailsComplete: true` and `checkout`:

```json
{
  "productSlug": "fit-consultation",
  "metadata": {
    "bookingId": "…",
    "visitType": "fit",
    "startsAt": "…",
    "durationMinutes": "30",
    "timeZone": "Africa/Lagos",
    "clinician": "Dr. Dieter"
  },
  "guest": { "fullName": "Tolu Adebayo", "email": "tolu@example.com", "phone": "+2348031234567" }
}
```

Send it to `POST /v1/checkout` as `items: [{ productId, metadata }]` (+ `guest` for guests;
`guest` is `null` for members).

#### `DELETE /v1/bookings/:id/hold` 🔓 + booking token or 🔑

Let the time go (leaving the page) → `204`. `409 booking_not_held` once paid.

#### `GET /v1/bookings` 🔑

`{ "upcoming": [booking…], "past": [booking…] }`: confirmed bookings, soonest first.

#### Admin app: bookings and Dr. Dieter's schedule 🔑 (staff)

| Endpoint                                 | Permission             |                                                                                                                             |
| ---------------------------------------- | ---------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `GET /v1/admin/bookings`                 | `consultations:read`   | `status`, `from`, `to`, `userId`, `limit` (≤ 100), `offset`                                                                 |
| `GET /v1/admin/bookings/:id`             | `consultations:read`   | One booking                                                                                                                 |
| `GET /v1/admin/schedule`                 | `consultations:read`   | `{ clinician, weekly: [{ weekday, blocks: [{start,end}] }], timeOff }`                                                      |
| `PUT /v1/admin/schedule`                 | `consultations:manage` | `{ "weekly": [{ "weekday": 1, "blocks": [{ "start": "09:00", "end": "12:00" }] }] }` (0 = Sunday, clinic time, no overlaps) |
| `POST /v1/admin/schedule/time-off`       | `consultations:manage` | `{ "startsAt", "endsAt", "reason" }` → `201`                                                                                |
| `DELETE /v1/admin/schedule/time-off/:id` | `consultations:manage` | `204`                                                                                                                       |

### The visit: waiting room, call, reschedule, cancel (consultation)

Once paid, a booking has a `visit` (on `GET /v1/bookings/:id` and in `GET /v1/bookings`):

```json
"visit": {
  "state": "scheduled",
  "runningLateMinutes": null,
  "rescheduleCount": 0,
  "changeBy": "2026-12-04T14:00:00.000Z",
  "canReschedule": true,
  "canCancel": true,
  "checkInFrom": "2026-12-05T13:45:00.000Z",
  "canCheckIn": false
}
```

States: `scheduled` → `waiting` (checked in) → `admitted` (Dr. Dieter let them in) →
`in_progress` → `completed`; or `no_show` (never came), `missed` (waited, the call didn't
happen: the care team rebooks). **Rules:** reschedule or cancel (refunded in full) until **24
hours** before, reschedule **twice**; inside 24 hours only staff can. The waiting room opens
**15 minutes** before. Guests use `X-Booking-Token` on all of these.

**The call** is Daily.co. The waiting room is ours: the app polls `GET …/visit` every few seconds;
when `admitted` is `true`, `POST …/visit/join` gives the room and a personal token. Open it with
Daily's client (`@daily-co/daily-js`): `callObject.join({ url: roomUrl, token })` or Daily
Prebuilt. Locally and on staging (`VIDEO_PROVIDER=fake`) `roomUrl` is a test page, no video.

| Endpoint                               |                          |                                                                                                                                                                                  |
| -------------------------------------- | ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /v1/bookings/:id/visit`           | 🔓 + booking token or 🔑 | Waiting room: `{ state, startsAt, checkInFrom, canCheckIn, checkedInAt, admitted, clinician: { name, inRoom, runningLateMinutes }, minutesToStart }`                             |
| `POST /v1/bookings/:id/visit/check-in` | same                     | "I'm here" → the same. `409 too_early` (`checkInFrom`), `visit_over`                                                                                                             |
| `POST /v1/bookings/:id/visit/join`     | same                     | `{ provider: "daily", roomUrl, token, expiresAt }`. `409 not_admitted`, `visit_over`; `502 video_provider_unavailable` (try again)                                               |
| `POST /v1/bookings/:id/reschedule`     | same                     | `{ "startsAt" }` (a free time, same type) → the booking. `409 too_late_to_change` (`changeBy`), `reschedule_limit`, `slot_taken` (`nextAvailable`), `same_time`, `visit_started` |
| `POST /v1/bookings/:id/cancel`         | same                     | `{ "reason"? }` → the booking (`cancelled`); commerce refunds the order in full. `409 too_late_to_change`                                                                        |
| `POST /v1/bookings/calendar-feed`      | 🔑                       | "Subscribe in your calendar" → `201 { url, webcalUrl }`. Each call makes a new link (the old one stops). Phones: open `webcalUrl`; Google Calendar: "From URL" with `url`        |
| `GET /v1/calendar/<token>.ics`         | the link is the key      | The feed: upcoming and last-30-day visits; moved ones update, cancelled ones show cancelled                                                                                      |

Emails, texts and in-app (comms): new time (with the updated invite), reminders the day before
and an hour before, "running about N minutes late", "Dr. Dieter is ready for you", "We missed
you", "We're sorry" (missed), cancelled (refunded).

#### Admin app: Dr. Dieter's day 🔑 (staff)

| Endpoint                                 | Permission             |                                                                                                                                                   |
| ---------------------------------------- | ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /v1/admin/visits?date=2026-12-05`   | `consultations:read`   | The clinic day (New York; default today): each visit's `state`, member, `assessmentId`, `waitingMinutes`, `clinicianInRoom`, `runningLateMinutes` |
| `POST /v1/admin/visits/:id/join`         | `visits:conduct`       | Dr. Dieter's room link and **owner** token (can record, remove people)                                                                            |
| `POST /v1/admin/visits/:id/admit`        | `visits:conduct`       | Let them in. `409 member_not_waiting`                                                                                                             |
| `POST /v1/admin/visits/:id/running-late` | `visits:conduct`       | `{ "minutes": 10 }` (5–60): the member is told                                                                                                    |
| `POST /v1/admin/visits/:id/complete`     | `visits:conduct`       | "End visit"                                                                                                                                       |
| `POST /v1/admin/visits/:id/no-show`      | `visits:conduct`       | After the start time only                                                                                                                         |
| `POST /v1/admin/bookings/:id/reschedule` | `consultations:manage` | `{ "startsAt", "reason"? }`: any time, no limit                                                                                                   |
| `POST /v1/admin/bookings/:id/cancel`     | `consultations:manage` | `{ "reason", "refund": true }` (refund also needs `orders:refund`)                                                                                |

A job every minute sends reminders and closes visits that ran out (`no_show` at the end, `missed`
15 minutes after, `completed` an hour after if nobody pressed "End visit").

### Reports after the call (consultation)

When Dr. Dieter ends the visit, its report starts. In the waiting room the member is asked
"May we transcribe the call for Dr. Dieter's notes?": send it with check-in
(`POST /v1/bookings/:id/visit/check-in` `{ "transcriptConsent": true }`). Dr. Dieter's join answer
has `transcriptConsent`; only when `true` does his app start Daily's transcription
(`callObject.startTranscription()`). When Daily finishes it, the transcript arrives by webhook;
without one, staff paste it (or work from notes).

**Flow:** `awaiting_transcript` → transcript or notes → `drafting` (Claude Haiku 5.5 writes the
draft, usually in seconds; the screen polls) → `draft_ready` (Dr. Dieter checks the call answers
it heard, edits, publishes) → `published` (the member gets "Your report is ready", never its
contents by email). `draft_failed`: "Draft with AI" again, or write it by hand.

`content` (what the member reads; Dr. Dieter can change all of it):

```json
{
  "summary": "Thanks for a great call, Tolu. Small, steady changes first.",
  "whatWeFound": [{ "title": "Energy dips after lunch", "detail": "About four days a week." }],
  "plan": [{ "area": "nutrition", "title": "Protein at breakfast", "detail": "Every day." }],
  "nextSteps": ["Start on Monday."],
  "recommendation": { "offerSlug": "12-week-reset", "reason": "We agreed the Reset fits you." },
  "followUp": "Check in after 4 weeks."
}
```

`area`: nutrition, activity, sleep, stress, medical, other. `offerSlug`: a product slug or `none`.

| Endpoint                  |     |                                                                                                                |
| ------------------------- | --- | -------------------------------------------------------------------------------------------------------------- |
| `GET /v1/reports`         | 🔑  | "Reports": `{ reports: [{ id, bookingId, visitName, clinician, visitDate, timeZone, publishedAt, summary }] }` |
| `GET /v1/reports/:id`     | 🔑  | The report: the above plus `content`                                                                           |
| `GET /v1/reports/:id/pdf` | 🔑  | "Share" / "Download": the PDF                                                                                  |

#### Admin app: reports 🔑 (staff)

| Endpoint                                   | Permission           |                                                                                                                                                                                                                                                                           |
| ------------------------------------------ | -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /v1/admin/reports?status=draft_ready` | `consultations:read` | The review queue (default: everything not published)                                                                                                                                                                                                                      |
| `GET /v1/admin/visits/:id/report`          | `consultations:read` | `{ status, transcript: { available, source, text }, clinicianNotes, draft: { model, error, flags, callAnswers: [{ questionKey, prompt, value, valid, summary, evidence }] }, content, privateNotes }`                                                                     |
| `PUT /v1/admin/visits/:id/transcript`      | `visits:conduct`     | `{ "text" }` (pasted, or a WebVTT file's contents) → starts a draft. `409 report_published`                                                                                                                                                                               |
| `PUT /v1/admin/visits/:id/report/notes`    | `visits:conduct`     | `{ "clinicianNotes" }`: rough notes from the call (private)                                                                                                                                                                                                               |
| `POST /v1/admin/visits/:id/report/draft`   | `visits:conduct`     | "Draft with AI" (again) → `202`; poll the report. `409 nothing_to_draft`                                                                                                                                                                                                  |
| `PUT /v1/admin/visits/:id/report`          | `visits:conduct`     | `{ "content"?, "privateNotes"? }`. `409 report_drafting`, `report_published`                                                                                                                                                                                              |
| `POST /v1/admin/visits/:id/report/answers` | `visits:conduct`     | `{ "answers": [{ "questionKey": "readiness", "value": 4 }] }`: the call answers (the draft's suggestions, checked) → saved to the assessment and re-scored: `{ profile: { answered: 12, total: 12, stage: "complete" } }`. `409 no_assessment`, `400 not_a_call_question` |
| `POST /v1/admin/visits/:id/report/publish` | `visits:conduct`     | → `published`. `409 report_not_ready`                                                                                                                                                                                                                                     |

**Daily webhook** `POST /v1/webhooks/daily` (signed with `DAILY_WEBHOOK_SECRET`): on
`transcript.ready-to-download` the transcript is downloaded and the draft starts. Transcripts
are deleted 90 days after publishing (`TRANSCRIPT_RETENTION_DAYS`); the report and notes stay.

### Payments (commerce)

Money is always an **integer in the smallest unit**: cents for USD, kobo for NGN
(`15000` USD = $150.00, `7500000` NGN = ₦75,000.00).

**Where the buyer is decides how they pay.** Send `country` (two letters: from the member's
address, or your best guess for a guest). Nigeria (and any other African country switched on in
`PAYSTACK_COUNTRIES`: Ghana GHS, Kenya KES, South Africa ZAR) pays in its own currency through
**Paystack**; everyone else pays in **USD through Stripe**. A product with no price in the local
currency is sold in USD. You can still send `currency` to force one.

**Stripe is embedded** (Stripe Embedded Checkout): the card form sits inside our page, no redirect.
The payment comes back with `mode: "embedded"`, a `clientSecret` and `publishableKey`; mount it
with Stripe.js: `stripe.createEmbeddedCheckoutPage({ clientSecret })` (`@stripe/react-stripe-js`:
`EmbeddedCheckoutProvider`). Paystack (and the test page) are `mode: "redirect"`: open
`checkoutUrl` (or Paystack Popup with `clientSecret`, its access code). On staging, until real
keys are added, everything uses the **test checkout page** with Pay and "Card declined" buttons.

**`Idempotency-Key` header.** `POST /v1/checkout`, `…/installments/:n/pay` and admin refunds
need one: a new UUID (`crypto.randomUUID()`) per click of the button, reused if you retry the
same click. The same key and body give back the first answer, so a double click or a retry after
a timeout never pays twice. Same key, different body → `422 idempotency_key_reused`; still
running → `409 request_in_progress`.

**The flow on the frontend:**

1. Product page: `GET /v1/products/:slug` (or `?kind=video&refId=…` from another service's page),
   then `GET /v1/checkout/quote?productId=…&country=…[&installments=3]` for the price to show:
   currency, "Pay in full" / "3 payments of $549", and credits taken off today's payment.
2. "Pay" → `POST /v1/checkout` → `payment.mode` `embedded`: mount Stripe's form with
   `payment.clientSecret`; `redirect`: send the browser to `payment.checkoutUrl`.
3. The member comes back to **`/checkout/complete?order=<id>`** (or `/checkout/cancelled?order=<id>`
   if they backed out) on the client app. On that page call `POST /v1/orders/:id/sync` and show
   the status: `active` or `paid` = success; still `pending_payment` = "Waiting for
   confirmation" (poll `GET /v1/orders/:id` every few seconds; the webhook usually lands within
   seconds).

**Order statuses:** `pending_payment` (not paid yet) · `active` (installments under way) ·
`overdue` (an installment is late) · `paid` · `cancelled` · `refunded`.

#### `GET /v1/products` 🔓

Query (all optional): `kind` (`consultation`, `video`, `program`, `other`), `refId`, `currency`.

```json
{
  "currencies": ["NGN", "USD"],
  "products": [
    {
      "id": "5c8d…",
      "slug": "12-week-reset",
      "kind": "program",
      "refId": "12-week-reset",
      "name": "12-Week Metabolic Reset",
      "description": "Pay in full, or in 3 monthly installments.",
      "active": true,
      "creditFor": [],
      "prices": [
        {
          "currency": "USD",
          "unitAmount": 149700,
          "maxInstallments": 3,
          "installmentAmount": 54900,
          "plans": [
            { "installments": 1, "amount": 149700, "total": 149700 },
            { "installments": 3, "amount": 54900, "total": 164700 }
          ]
        }
      ]
    }
  ]
}
```

`plans` are the buttons: "Pay in full $1,497" and "3 payments of $549". `installmentAmount: null`
means the price is split evenly. `creditFor` lists what this product's fee counts toward (the
Fit Consultation → `12-week-reset`).

#### `GET /v1/checkout/quote` 🔓 or 🔑

`?productId=…&country=NG&installments=3&useCredit=true` (all but `productId` optional;
`currency` forces one). Signed in, the member's credits are counted.

```json
{
  "currency": "USD",
  "country": "US",
  "provider": "stripe",
  "checkoutMode": "embedded",
  "items": [
    {
      "productId": "…",
      "slug": "12-week-reset",
      "name": "12-Week Metabolic Reset",
      "unitAmount": 149700
    }
  ],
  "installments": 3,
  "subtotal": 164700,
  "credit": { "available": 14900, "applied": 14900 },
  "total": 149800,
  "dueToday": 40000,
  "schedule": [
    { "number": 1, "amount": 40000 },
    { "number": 2, "amount": 54900 },
    { "number": 3, "amount": 54900 }
  ]
}
```

Credits come off the **first** payment, never below the provider's minimum ($0.50).
`400 installments_not_allowed` (`maxInstallments`; a fixed plan like 3 × $549 is 1 or 3 payments
only), `400 product_unavailable`.

#### `GET /v1/checkout/config` 🔓

`{ "stripePublishableKey": "pk_live_…" | null, "currencies": ["NGN", "USD"] }`: load Stripe.js
once with the key.

#### `GET /v1/credits` 🔑

"Your credits" (usable ones, soonest to expire first):

```json
{
  "credits": [
    {
      "id": "…",
      "currency": "USD",
      "amount": 14900,
      "remaining": 14900,
      "appliesTo": [{ "slug": "12-week-reset", "name": "12-Week Metabolic Reset" }],
      "reason": "Metabolic Reset Fit Consultation fee",
      "status": "active",
      "expiresAt": "2027-03-03T…",
      "createdAt": "…"
    }
  ]
}
```

A paid Fit Consultation gives its fee as a credit toward the 12-week Reset for **90 days**
(guests: once their account exists). It's used automatically at checkout (`useCredit: false` to
keep it), comes back if that order is cancelled or refunded, and is taken back if the
consultation is refunded.

#### `GET /v1/products/:idOrSlug` 🔓

One product, same shape. `404 product_not_found`.

#### `POST /v1/checkout` 🔑 or 🔓 guest + `Idempotency-Key`

```json
{
  "country": "NG",
  "items": [{ "productId": "5c8d…", "metadata": { "bookingId": "…" } }],
  "installments": 3,
  "useCredit": true
}
```

`country` picks the currency (see above), or send `currency` (`USD`, `NGN`, `GHS`, `KES`, `ZAR`).
`installments`: 1 (default) = pay in full. `useCredit` (default `true`) uses the member's credits. `metadata` (optional, up to 10 string values) is
passed on to the service that sold the item.

**Guests** (not signed in) add `"guest": { "fullName", "email", "phone" }` (without it:
`400 guest_details_required`). The answer has a `guestToken`: send it as **`X-Order-Token`** to
`GET /v1/orders/:id`, `…/sync`, `…/installments/:n/pay`, `…/cancel` and the receipt. When the
payment goes through, the account is created and everything moves onto it. Staff can't check
out (`403`).

→ `201`

```json
{
  "order": {
    "id": "9224…",
    "reference": "ORD-C7SC8NAZ",
    "status": "pending_payment",
    "currency": "NGN",
    "country": "NG",
    "subtotal": 45000000,
    "creditApplied": 0,
    "total": 45000000,
    "amountPaid": 0,
    "amountRefunded": 0,
    "amountDue": 45000000,
    "paymentPlan": "installments",
    "installmentCount": 3,
    "lines": [
      {
        "id": "…",
        "productId": "5c8d…",
        "kind": "program",
        "refId": "12-week-reset",
        "name": "12-Week Metabolic Reset",
        "unitAmount": 45000000,
        "quantity": 1,
        "total": 45000000,
        "metadata": {}
      }
    ],
    "installments": [
      { "number": 1, "amount": 15000000, "dueAt": "…", "status": "pending", "paidAt": null },
      { "number": 2, "amount": 15000000, "dueAt": "…", "status": "pending", "paidAt": null },
      { "number": 3, "amount": 15000000, "dueAt": "…", "status": "pending", "paidAt": null }
    ],
    "nextInstallment": {
      "number": 1,
      "amount": 15000000,
      "dueAt": "…",
      "status": "pending",
      "paidAt": null
    },
    "pendingPayment": {
      "id": "…",
      "provider": "paystack",
      "mode": "redirect",
      "checkoutUrl": "https://checkout.paystack.com/…",
      "clientSecret": "…",
      "expiresAt": "…"
    },
    "payments": [],
    "refunds": [],
    "confirmedAt": null,
    "paidAt": null,
    "cancelledAt": null,
    "createdAt": "…"
  },
  "payment": {
    "id": "…",
    "provider": "paystack",
    "amount": 15000000,
    "currency": "NGN",
    "mode": "redirect",
    "checkoutUrl": "https://checkout.paystack.com/…",
    "clientSecret": "access-code…",
    "publishableKey": null,
    "expiresAt": "…"
  },
  "credit": null
}
```

Stripe (USD): `"mode": "embedded"`, `"checkoutUrl": null`, `"clientSecret": "cs_…_secret_…"`,
`"publishableKey": "pk_…"`. `subtotal` is before credits, `creditApplied` what credits paid,
`total` what's charged. `credit: { "applied": 14900 }` when credits were used.

The checkout link works for 30 minutes; after that the order is cancelled. Errors:
`400 idempotency_key_required`, `400 installments_not_allowed`, `400 product_unavailable`
(inactive or no price in that currency), `400 currency_not_supported`,
`401 token_outdated` (sign in again), `502 payment_provider_unavailable` (try again).

#### `GET /v1/orders` 🔑

"My orders", newest first. Query: `status`, `limit` (≤ 50, default 20), `offset`.
→ `200 { "orders": [order, …], "total": 3 }`

#### `GET /v1/orders/:id` 🔑

One order (shape above). `payments` lists the successful ones:
`{ id, installmentNumber, amount, receiptNumber, paidAt }`. `404 order_not_found` (also for
someone else's order).

#### `POST /v1/orders/:id/sync` 🔑

Asks the provider now (the "complete" page). → `200` the order.

#### `POST /v1/orders/:id/installments/:number/pay` 🔑 + `Idempotency-Key`

"Pay now" for an installment (also "Try again" after a declined card on installment 1).
→ `200 { "payment": { … } }` (same as checkout's: mount or redirect by `mode`). An
unfinished checkout for the same installment is returned again rather than duplicated.
Errors: `409 installment_out_of_order` (pay the earlier one first), `409 installment_paid`,
`409 order_not_payable`, `404 installment_not_found`.

#### `POST /v1/orders/:id/cancel` 🔑

Abandon an order that was never paid. → `200` the order (`cancelled`).
`409 order_not_cancellable` once anything is paid.

#### `GET /v1/orders/:id/payments/:paymentId/receipt` 🔑

```json
{
  "receiptNumber": "RYH-2026-000042",
  "paidAt": "…",
  "orderReference": "ORD-C7SC8NAZ",
  "billedTo": "lee@example.com",
  "currency": "NGN",
  "amount": 15000000,
  "amountFormatted": "₦150,000.00",
  "refunded": 0,
  "refundedFormatted": null,
  "paymentMethod": "Paystack",
  "installment": { "number": 1, "count": 3 },
  "lines": [
    { "name": "12-Week Metabolic Reset", "amount": 45000000, "amountFormatted": "₦450,000.00" }
  ]
}
```

`?format=html` → a printable page ("Download receipt" can open it in a new tab with the token,
or fetch it and print). `409 no_receipt` for a payment that didn't go through.

#### `POST /v1/webhooks/stripe` · `POST /v1/webhooks/paystack`

For the providers only (signed). Not for the frontend.

#### Admin app: credits 🔑 (staff)

| Endpoint                        | Permission      |                                                                                                                  |
| ------------------------------- | --------------- | ---------------------------------------------------------------------------------------------------------------- |
| `GET /v1/admin/credits?userId=` | `orders:read`   | All a member's credits (used, expired, revoked too)                                                              |
| `POST /v1/admin/credits`        | `orders:refund` | Goodwill: `{ "userId", "amount", "currency": "USD", "appliesTo": ["12-week-reset"], "reason", "validDays": 90 }` |
| `DELETE /v1/admin/credits/:id`  | `orders:refund` | Take back what's left                                                                                            |

#### Admin app: orders and products 🔑 (staff)

| Endpoint                                                | Permission        |                                                                                                                                                                                    |
| ------------------------------------------------------- | ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /v1/admin/orders`                                  | `orders:read`     | Search: `q` (reference, email), `status`, `userId`, `from`, `to`, `limit` (≤ 100), `offset`                                                                                        |
| `GET /v1/admin/orders/summary`                          | `orders:read`     | Orders and totals by currency and status (dashboard cards)                                                                                                                         |
| `GET /v1/admin/orders/:id`                              | `orders:read`     | Everything, including failed payments and provider IDs                                                                                                                             |
| `POST /v1/admin/orders/:id/sync`                        | `orders:read`     | Re-check with the provider                                                                                                                                                         |
| `POST /v1/admin/orders/:id/refunds` + `Idempotency-Key` | `orders:refund`   | `{ "paymentId", "amount"?, "reason" }`; no amount = all that's left. `400 refund_too_large`, `409 payment_not_refundable`, `502 refund_failed`                                     |
| `POST /v1/admin/orders/:id/cancel`                      | `orders:refund`   | `{ "reason" }`: cancel an unpaid order                                                                                                                                             |
| `GET /v1/admin/products`                                | `products:manage` | Every product, including inactive ones                                                                                                                                             |
| `POST /v1/admin/products`                               | `products:manage` | `{ "kind", "name", "slug"?, "refId"?, "description"?, "creditFor"?, "prices": [{ "currency", "unitAmount", "maxInstallments", "installmentAmount"? }] }` → `201`; `409 slug_taken` |
| `GET` / `PATCH /v1/admin/products/:id`                  | `products:manage` | Edit `name`, `description`, `active`, `refId`, `creditFor`                                                                                                                         |
| `PUT /v1/admin/products/:id/prices/:currency`           | `products:manage` | `{ "unitAmount", "maxInstallments", "installmentAmount" }`: set or change a price (orders keep the old one)                                                                        |
| `DELETE /v1/admin/products/:id/prices/:currency`        | `products:manage` | Stop selling in that currency                                                                                                                                                      |

Refunds by Stripe usually finish at once; Paystack's finish a little later (the refund shows
`pending`, then `succeeded`). A full refund makes the order `refunded` and removes access.

### The 12-week program (coaching)

The **12-Week Metabolic Reset**: four cohorts a year (winter, spring, summer, fall), 15 places
each, 12 weekly live classes with Dr. Dieter (plus an optional welcome call, week 0). After each
class: an assignment (Dr. Dieter gives feedback) and a 5-question quiz (pass at 80%, retake as
often as you like). Classes are recorded; replays are ready within about 2 hours and kept for 12
months after the last class. Times are in the cohort's time zone (US Eastern by default) and
stay at the same local time when the clocks change.

#### Sign-up

| Endpoint                                        |     |                                                                                                                                                                                                                                                                                                                  |
| ----------------------------------------------- | --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /v1/coaching/program`                      | 🔓  | The landing page: `program` (title, weeks, `maxPeople`, `coach`), `week` ("What a week looks like"), the 12 `weeks`, `nextCohort`, `otherCohorts`, `cohorts` (full ones too), `nextSignupsOpenAt` ("No cohort open right now: sign-ups open …"), `stats` (`cohortsCompleted`, `attendanceRate`, `averageRating`) |
| `GET /v1/coaching/cohorts`                      | 🔓  | "Pick your start date": open cohorts not started yet                                                                                                                                                                                                                                                             |
| `POST /v1/coaching/cohorts/:id/holds`           | 🔑  | `{ "displayName"? }` → `201` place held for 15 minutes: `{ holdId, cohortId, expiresAt, checkout: { productSlug, metadata } }`. A new hold replaces the old one. `409 cohort_full`, `signups_not_open`, `waitlist_priority` (`opensToEveryoneAt`), `signups_closed`, `already_enrolled`                          |
| `DELETE /v1/coaching/holds/:id`                 | 🔑  | "Back": let the place go → `204`                                                                                                                                                                                                                                                                                 |
| `GET /v1/coaching/me`                           | 🔑  | `{ enrolments: [{ id, status, state: "upcoming" \| "running" \| "finished", cohort }], currentEnrolmentId, hold, onWaitlist }`: where to send them (landing, "You're in", dashboard)                                                                                                                             |
| `GET` / `POST` / `DELETE /v1/coaching/waitlist` | 🔑  | "Join the waitlist": `{ onWaitlist, position, signupsOpenAt, priorityHours: 48, cohort }`. People on it are emailed when sign-ups open and choose first for 48 hours                                                                                                                                             |

**Paying.** Send the hold's `checkout` to commerce, with the program's product and the plan:

```json
POST /v1/checkout
{ "country": "US", "installments": 3,
  "items": [{ "productId": "<12-week-reset id>", "metadata": { "coachingHoldId": "…", "cohortId": "…" } }] }
```

`installments: 1` = $1,497 in full; `3` = 3 × $549. When the first payment goes through, the
place is confirmed by event (a second or two): poll `GET /v1/coaching/me` until the enrolment
shows, then show "You're in" ("You're in" is also emailed). A missed instalment pauses the place
(`status: "paused"`: the dashboard opens with a "paused" banner, classes, assignments, quizzes and
replays answer `403 enrolment_paused`); paying resumes it. A refund ends it.

#### The dashboard and tabs 🔑

| Endpoint                                      |                                                                                                                                                                                                                                                                                                                 |
| --------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /v1/coaching/enrolments/:id`             | Dashboard + Overview: `progress` (`week`, `of`, `percent`, `startsInDays`), `thisWeek` (title, the class, `todo` with `done`, `resources`), `welcomeCall`, `weeks` (each: class, `live`, `assignment.status`, `quiz.status`, `lessons`), `comingUp`, `stats`, `members` (initials, "Tolu A."), latest `replays` |
| `GET /v1/coaching/enrolments/:id/schedule`    | Schedule tab: every class with `state`, `attended`, `replay`                                                                                                                                                                                                                                                    |
| `GET /v1/coaching/enrolments/:id/replays`     | Replays tab: `replays` (watched / in progress, `hasSlides`, `hasTranscript`), `stats`, `availableUntil`, `readyWithinHours: 2`                                                                                                                                                                                  |
| `GET /v1/coaching/enrolments/:id/assignments` | Assignments tab: each week's `state`, `dueAt`, `late`; `dueThisWeek`; `stats` (submitted, reviewed, on time, `averageReviewHours`)                                                                                                                                                                              |
| `GET /v1/coaching/enrolments/:id/quizzes`     | Quizzes tab: each week's `state`, `scorePercent`, `attempts`, `closesAt`; `stats` (`averagePercent`, `best`, `retakesUsed`)                                                                                                                                                                                     |
| `POST /v1/coaching/calendar`                  | "Add all classes to your calendar": `{ url, webcalUrl, googleUrl, outlookUrl }` (Apple opens `webcalUrl`). Classes, due dates and quiz targets; moved classes update. A new link retires the old one                                                                                                            |

Class `state`: `upcoming`, `today` ("Tonight"), `joinable` (10 minutes before), `live`,
`ended`, `cancelled`. Assignment `state`: `opens_with_week`, `open`, `draft`, `submitted`,
`reviewed`. Quiz `state`: `opens_with_week`, `open`, `in_progress`, `passed`, `not_passed`.

#### Live classes 🔑

| Endpoint                                        |                                                                                                                                                                                                                                          |
| ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /v1/coaching/sessions/:id`                 | The lobby: the class, `joinOpensAt`, `coach`, `classmates: { joined, members }`, `you: { attended, rating }`, `recorded: true`                                                                                                           |
| `POST /v1/coaching/sessions/:id/join`           | `{ "name"? }` → `{ roomUrl, token, expiresAt }`: open Daily Prebuilt (`@daily-co/daily-js`) with `url: roomUrl, token`. `409 class_not_open` (`joinOpensAt`), `class_over`, `class_cancelled`                                            |
| `PUT /v1/coaching/sessions/:id/rating`          | "How useful was tonight's class?" `{ "rating": 1-5 }` (after joining; `409 not_attended`)                                                                                                                                                |
| `POST /v1/coaching/sessions/:id/replay`         | "Watch replay": `{ playerUrl, durationSeconds, positionSeconds, slides: { name, url }, transcriptAvailable, availableUntil }`. Put `playerUrl` in an iframe (Vimeo, plays only on our domains). `409 replay_not_ready`, `replay_expired` |
| `PUT /v1/coaching/sessions/:id/replay/progress` | `{ "positionSeconds" }` every ~15 s → `{ watched }` (90%)                                                                                                                                                                                |
| `GET /v1/coaching/sessions/:id/transcript`      | `{ text }` ("Dr. Dieter: …" lines). `404 transcript_not_found`                                                                                                                                                                           |

#### Assignments and quizzes 🔑

| Endpoint                                                  |                                                                                                                                                                    |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET /v1/coaching/enrolments/:id/assignments/:week`       | Instructions, `questions`, `lookFor`, `template` (download link), `dueAt`, `state`, `submission` (answers, files, `feedback`, `focusNext`, `reviewerName`)         |
| `PUT /v1/coaching/enrolments/:id/assignments/:week`       | "Save draft": `{ "answers": { "q1": "…" } }` (only the keys you send change). `409 assignment_not_open`, `already_submitted`                                       |
| `POST …/assignments/:week/files`                          | "Attach your log": multipart, field `file`, PDF / PNG / JPG up to 10 MB, 5 per assignment. `415 file_type_not_allowed`, `413 file_too_large`, `409 too_many_files` |
| `DELETE …/assignments/:week/files/:fileId`                | Remove a file → `204`                                                                                                                                              |
| `POST …/assignments/:week/submit`                         | Every question answered (`400 answers_missing` lists them). Late is fine. Dr. Dieter reviews within 48 hours; "You have feedback" is emailed                       |
| `POST /v1/coaching/enrolments/:id/quizzes/:week/attempts` | "Start quiz" (or carry on): `{ attemptId, questions: [{ key, prompt, options: [{ key, text }] }], answers }`. `409 quiz_not_open`                                  |
| `PUT /v1/coaching/quiz-attempts/:id/answers`              | `{ "questionKey": "q1", "option": "a" }`, saved as they go                                                                                                         |
| `POST /v1/coaching/quiz-attempts/:id/submit`              | → `result: { correct, total, scorePercent, passed, quizAveragePercent, review: [{ yourAnswer, correctAnswer, explanation }] }`. Then "Retake" = start again        |
| `GET /v1/coaching/quiz-attempts/:id`                      | The attempt (and its result once submitted)                                                                                                                        |

#### Admin app: coaching 🔑 (staff)

| Endpoint                                                                     | Permission          |                                                                                                                                |
| ---------------------------------------------------------------------------- | ------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `GET /v1/admin/coaching/program`                                             | `programs:manage`   | Weeks, lessons, resources, assignments, quizzes                                                                                |
| `PATCH /v1/admin/coaching/program/weeks/:week`                               | `programs:manage`   | `{ title?, summary?, lessons?: [{ title, minutes, videoId? }] }`                                                               |
| `POST` / `DELETE /v1/admin/coaching/program/weeks/:week/resources[/:fileId]` | `programs:manage`   | Week resources (multipart `file`: PDF, PNG, JPG, PPTX, 10 MB)                                                                  |
| `PUT /v1/admin/coaching/program/weeks/:week/assignment`                      | `programs:manage`   | `{ title, instructions, questions: [{ prompt }], lookFor, minutes }`; `POST …/assignment/template` (multipart)                 |
| `PUT /v1/admin/coaching/program/weeks/:week/quiz`                            | `programs:manage`   | `{ title, passPercent: 80, questions: [{ prompt, options: [{ text }], answer: <index>, explanation }] }`                       |
| `GET /v1/admin/coaching/cohorts` · `GET …/cohorts/:id`                       | `enrolments:read`   | Cohorts with places, classes and members                                                                                       |
| `POST /v1/admin/coaching/cohorts`                                            | `programs:manage`   | `{ startsOn, firstClassAt, welcomeCallAt?, classMinutes?, capacity?, timeZone?, signupsOpenAt?, status? }` → 12 weekly classes |
| `PATCH /v1/admin/coaching/cohorts/:id`                                       | `programs:manage`   | `{ name?, capacity?, status?: draft \| open \| closed \| cancelled, signupsOpenAt? }`                                          |
| `PATCH /v1/admin/coaching/sessions/:id` · `POST …/cancel`                    | `programs:manage`   | Move a class (`startsAt`, `minutes`, `title`) or cancel it (`reason`): members are emailed with a calendar invite              |
| `POST /v1/admin/coaching/sessions/:id/join` · `…/end`                        | `coaching:teach`    | Dr. Dieter opens the class from 30 minutes before (host: recording and transcript start), and ends it                          |
| `POST /v1/admin/coaching/sessions/:id/slides` · `…/replay/check`             | `coaching:teach`    | Slides for the replay (multipart); "Check for the recording now"                                                               |
| `GET /v1/admin/coaching/sessions/:id/attendance`                             | `enrolments:read`   | Who came, ratings                                                                                                              |
| `GET /v1/admin/coaching/submissions?status=submitted\|reviewed&cohortId=`    | `coaching:teach`    | Dr. Dieter's queue (oldest first); `GET …/submissions/:id`                                                                     |
| `POST /v1/admin/coaching/submissions/:id/review`                             | `coaching:teach`    | `{ feedback, focusNext? }`: the member is emailed (the first time)                                                             |
| `GET /v1/admin/coaching/cohorts/:id/quiz-results`                            | `enrolments:read`   | Best scores per member and week                                                                                                |
| `POST /v1/admin/coaching/cohorts/:id/enrolments` · `PATCH …/enrolments/:id`  | `enrolments:manage` | Enrol by hand `{ userId, email?, displayName? }`; `{ status: active \| paused \| cancelled }` (refunds: commerce)              |
| `GET /v1/admin/coaching/waitlist`                                            | `enrolments:read`   | Who's waiting, in order                                                                                                        |

### System

| Endpoint                     | Purpose                                                                     |
| ---------------------------- | --------------------------------------------------------------------------- |
| `GET /health/live`           | The process is up: `{"status":"ok"}`                                        |
| `GET /health/ready`          | Dependencies are up: `{"status":"ok","checks":{"database":"ok"}}`, or `503` |
| `GET /.well-known/jwks.json` | Identity's public keys (used by the other services)                         |

---

## Error codes

All codes the API can return, in one list.

| Code                                                                           | Status                | Meaning                                                                  |
| ------------------------------------------------------------------------------ | --------------------- | ------------------------------------------------------------------------ |
| `validation_failed`                                                            | 400                   | Some fields are invalid (see `errors`)                                   |
| `invalid_json`                                                                 | 400                   | Body isn't valid JSON                                                    |
| `payload_too_large`                                                            | 413                   | Body over 100 KB                                                         |
| `route_not_found`                                                              | 404                   | No such endpoint                                                         |
| `internal_error`                                                               | 500                   | Unexpected. Report it with the `requestId`                               |
| `email_already_registered`                                                     | 409                   | Sign-up: email has an account                                            |
| `phone_already_registered`                                                     | 409                   | Sign-up: phone has an account                                            |
| `registration_not_found`                                                       | 404                   | Sign-up: restart                                                         |
| `code_invalid`                                                                 | 400                   | Sign-up: wrong/expired code (`attemptsRemaining`)                        |
| `too_many_attempts`                                                            | 429                   | Sign-up: 5 wrong codes, resend needed                                    |
| `registration_token_invalid`                                                   | 401                   | Sign-up: step 3 too late, restart                                        |
| `resend_too_soon`                                                              | 429                   | Wait `retryAfterSeconds`                                                 |
| `account_not_found`                                                            | 404                   | Log-in / link: no account (`maskedEmail`)                                |
| `invalid_password`                                                             | 401                   | Wrong password (`attemptsRemaining`)                                     |
| `account_locked`                                                               | 423                   | Paused 15 min (`retryAfterSeconds`, `lockedUntil`)                       |
| `password_not_set`                                                             | 401                   | Google/Apple account without a password                                  |
| `account_disabled`                                                             | 403                   | Disabled by staff                                                        |
| `link_invalid_or_expired`                                                      | 400                   | Sign-in link no good                                                     |
| `link_invalid`                                                                 | 400                   | Reset link not valid                                                     |
| `reset_link_expired`                                                           | 410                   | Reset link expired/used (`email`, `sentAt`, `expiredAt`)                 |
| `provider_token_invalid`                                                       | 401                   | Google/Apple token rejected                                              |
| `email_not_verified_by_provider`                                               | 409                   | Google/Apple gave no verified email                                      |
| `sign_in_conflict`                                                             | 409                   | Simultaneous first sign-in, retry                                        |
| `provider_not_configured`                                                      | 503                   | Google/Apple not switched on                                             |
| `provider_unavailable`                                                         | 503                   | Google/Apple keys unreachable                                            |
| `session_expired`                                                              | 401                   | Refresh failed, log in again                                             |
| `origin_not_allowed`                                                           | 403                   | Cookie call from an unknown site                                         |
| `token_missing`                                                                | 401                   | No bearer token                                                          |
| `token_expired`                                                                | 401                   | Access token expired, refresh                                            |
| `token_invalid`                                                                | 401                   | Bad token                                                                |
| `gateway_required`                                                             | 403                   | Called a service's own URL instead of the gateway                        |
| `forbidden`                                                                    | 403                   | Signed in but not allowed                                                |
| `photo_missing`                                                                | 400                   | Photo upload: no file in `photo`                                         |
| `photo_too_large`                                                              | 413                   | Photo over 5 MB                                                          |
| `photo_unsupported`                                                            | 415                   | Photo isn't a JPG, PNG or WebP                                           |
| `nothing_to_undo`                                                              | 400                   | Photo undo: no earlier photo                                             |
| `unchanged`                                                                    | 400                   | Email/phone change: same as now                                          |
| `email_taken`                                                                  | 409                   | Email change: used by another account                                    |
| `phone_taken`                                                                  | 409                   | Phone change: used by another account                                    |
| `no_pending_change`                                                            | 404                   | Email/phone verify: no code sent                                         |
| `current_password_required`                                                    | 400                   | Change password: current one missing                                     |
| `current_password_invalid`                                                     | 400                   | Change password: current one wrong                                       |
| `password_unchanged`                                                           | 400                   | Change password: same as current                                         |
| `password_contains_email`                                                      | 400                   | Change password: contains email                                          |
| `video_not_found`                                                              | 404                   | Video doesn't exist or isn't published                                   |
| `notification_not_found`                                                       | 404                   | Notification doesn't exist or isn't theirs                               |
| `assessment_not_found`                                                         | 404                   | Assessment doesn't exist or isn't yours (or wrong token)                 |
| `question_not_found`                                                           | 404                   | No question with that key                                                |
| `question_for_call`                                                            | 403                   | One of Dr. Dieter's questions, asked on the call                         |
| `assessment_not_submitted`                                                     | 409                   | Profile/PDF/email before submitting                                      |
| `assessment_completed`                                                         | 409                   | Dr. Dieter completed it; answers are locked                              |
| `nothing_answered`                                                             | 400                   | Submit with every question skipped                                       |
| `too_many_emails`                                                              | 429                   | "Email my profile" more than 3 times in an hour                          |
| `guest_token_required`                                                         | 400                   | Claim without `X-Assessment-Token`                                       |
| `idempotency_key_required`                                                     | 400                   | Checkout / pay / refund without `Idempotency-Key`                        |
| `idempotency_key_reused`                                                       | 422                   | Same `Idempotency-Key` with a different body                             |
| `request_in_progress`                                                          | 409                   | Same `Idempotency-Key` still being processed                             |
| `product_not_found`                                                            | 404                   | Product doesn't exist                                                    |
| `product_unavailable`                                                          | 400                   | Product inactive or not sold in that currency                            |
| `currency_not_supported`                                                       | 400                   | Payments in that currency are switched off                               |
| `installments_not_allowed`                                                     | 400                   | More installments than the product allows                                |
| `token_outdated`                                                               | 401                   | Checkout: the token has no email; sign in again                          |
| `payment_provider_unavailable`                                                 | 502                   | Stripe/Paystack didn't answer; try again                                 |
| `order_not_found`                                                              | 404                   | Order doesn't exist or isn't theirs                                      |
| `order_not_payable`                                                            | 409                   | Order is cancelled or refunded                                           |
| `order_not_cancellable`                                                        | 409                   | Something is already paid                                                |
| `installment_not_found`                                                        | 404                   | No installment with that number                                          |
| `installment_out_of_order`                                                     | 409                   | Pay the earlier installment first                                        |
| `installment_paid`                                                             | 409                   | That installment is already paid                                         |
| `payment_not_found`                                                            | 404                   | Payment doesn't exist on that order                                      |
| `no_receipt`                                                                   | 409                   | That payment didn't go through                                           |
| `payment_not_refundable`                                                       | 409                   | Admin refund: the payment didn't succeed                                 |
| `refund_too_large`                                                             | 400                   | Admin refund: more than what's left on the payment                       |
| `refund_failed`                                                                | 502                   | Admin refund: the provider refused; try again                            |
| `slug_taken`                                                                   | 409                   | Admin: another product uses this slug                                    |
| `credit_not_found`                                                             | 404                   | Admin: no such credit                                                    |
| `visit_not_booked`                                                             | 409                   | The booking isn't paid (or is cancelled)                                 |
| `too_early`                                                                    | 409                   | The waiting room isn't open yet (`checkInFrom`)                          |
| `not_admitted`                                                                 | 409                   | Dr. Dieter hasn't let them in yet                                        |
| `visit_over` / `visit_started`                                                 | 409                   | Too late for that action                                                 |
| `visit_not_started`                                                            | 409                   | Staff: end / no-show before it started                                   |
| `member_not_waiting`                                                           | 409                   | Staff: admit before they checked in                                      |
| `too_late_to_change`                                                           | 409                   | Reschedule/cancel inside 24 hours (`changeBy`)                           |
| `reschedule_limit`                                                             | 409                   | Already moved twice                                                      |
| `same_time`                                                                    | 409                   | Reschedule to the time it already has                                    |
| `calendar_not_found`                                                           | 404                   | Calendar link replaced or made up                                        |
| `video_provider_unavailable`                                                   | 502                   | Daily didn't answer: try again                                           |
| `report_not_found`                                                             | 404                   | Not published, or not yours                                              |
| `nothing_to_draft`                                                             | 409                   | Add a transcript or notes first                                          |
| `report_drafting` / `report_published` / `report_not_ready`                    | 409                   | Wrong moment for that action                                             |
| `no_assessment` / `not_a_call_question`                                        | 409 / 400             | Call answers: no assessment on the booking / not one of Dr. Dieter's six |
| `ai_unavailable`                                                               | 502                   | Claude didn't answer (the draft is retried)                              |
| `video_not_found` / `video_locked` / `sign_in_required`                        | 404 / 403 / 401       | Videos: unknown, not bought, signed out                                  |
| `video_not_ready` / `video_published` / `no_video_file`                        | 409                   | Videos: no playable file yet / unpublished only / upload or link first   |
| `invalid_vimeo_link` / `provider_video_not_found` / `vimeo_video_taken`        | 400 / 404 / 409       | Linking a Vimeo video                                                    |
| `grant_not_found`                                                              | 404                   | That member has no access to take back                                   |
| `guest_details_required`                                                       | 400                   | Checkout signed out without `guest`                                      |
| `slot_taken`                                                                   | 409                   | That time was just booked (`nextAvailable`)                              |
| `slot_unavailable`                                                             | 400                   | Dr. Dieter isn't working at that time                                    |
| `slot_too_soon`                                                                | 400                   | Less than 2 hours away                                                   |
| `slot_too_far`                                                                 | 400                   | More than 60 days ahead                                                  |
| `booking_not_found`                                                            | 404                   | Booking doesn't exist or isn't yours (or wrong token)                    |
| `booking_not_held`                                                             | 409                   | Change/details/release after paying or expiry                            |
| `time_off_not_found`                                                           | 404                   | Admin: no such time off                                                  |
| `link_expired`                                                                 | 410                   | Booking sign-in link made up, used or over 24 hours old                  |
| `challenge_not_found`                                                          | 404                   | Booking link: start again from the link                                  |
| `no_phone`                                                                     | 400                   | Booking link: "send by text" but no mobile on file                       |
| `cohort_full` / `signups_not_open` / `signups_closed`                          | 409                   | Coaching sign-up: no places / not open yet / already started             |
| `waitlist_priority`                                                            | 409                   | Waitlist members choose first for 48 h (`opensToEveryoneAt`)             |
| `already_enrolled` / `hold_not_found` / `not_on_waitlist`                      | 409 / 404 / 404       | Coaching sign-up                                                         |
| `enrolment_not_found` / `enrolment_paused`                                     | 404 / 403             | Not a member of that cohort / place paused (instalment overdue)          |
| `class_not_open` / `class_over` / `class_cancelled` / `class_not_found`        | 409 / 404             | Live classes                                                             |
| `not_attended`                                                                 | 409                   | Rate a class after joining it                                            |
| `replay_not_ready` / `replay_expired` / `transcript_not_found`                 | 409 / 404             | Replays                                                                  |
| `assignment_not_open` / `already_submitted` / `answers_missing`                | 409 / 400             | Assignments                                                              |
| `file_type_not_allowed` / `file_too_large` / `file_missing` / `too_many_files` | 415 / 413 / 400 / 409 | Uploads: PDF, PNG or JPG (staff: PPTX too), 10 MB, 5 per assignment      |
| `quiz_not_open` / `attempt_submitted` / `not_an_option`                        | 409 / 409 / 400       | Quizzes                                                                  |
| `capacity_below_members` / `bad_dates` / `answer_not_an_option`                | 409 / 400 / 400       | Admin: coaching                                                          |

---

## Open questions for frontend

1. **Email link pages.** The emails point to `/auth/sign-in-link?token=…` and
   `/auth/reset-password?token=…` on the client app. Are those the paths you're using?
2. **Phone for Google/Apple sign-ups.** These accounts currently have no phone number. Should
   the app ask for one after sign-up?
3. **Domains.** Will the app and API share a parent domain on staging (e.g. `app.…` and
   `api.…`)? This decides the cookie's `SameSite` setting.
