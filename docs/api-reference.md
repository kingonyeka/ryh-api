# RYH API reference

Everything the frontend needs to call the API: base URLs, how sign-in and tokens work, every
endpoint, and every error code.

**Services covered so far:** identity (authentication + account). This file grows with each
service.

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
- **No real emails or texts yet.** Sign-up codes, sign-in links and reset links are printed in
  the backend's logs. Ask the backend team for the code or link when you test. The links point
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

| Screen                                                         | Endpoint(s)                                               |
| -------------------------------------------------------------- | --------------------------------------------------------- |
| Sign up · Step 1 "Your details"                                | `POST /v1/auth/register`                                  |
| Sign up · Step 2 "Verify it's you"                             | `POST /v1/auth/register/verify`                           |
| "Didn't get it? Resend code"                                   | `POST /v1/auth/register/resend`                           |
| "Wrong email or number? Go back and edit"                      | `POST /v1/auth/register` again with the corrected details |
| Sign up · Step 3 "Create a password"                           | `POST /v1/auth/register/complete`                         |
| "You're all set"                                               | (shown after a `201` from complete, Google or Apple)      |
| Log in                                                         | `POST /v1/auth/login`                                     |
| "Wrong password · N tries left"                                | `401 invalid_password` → `attemptsRemaining`              |
| "Log-in paused for 15 minutes"                                 | `423 account_locked` → `retryAfterSeconds`                |
| "We couldn't find that account"                                | `404 account_not_found` → `maskedEmail`                   |
| "Email me a sign-in link" / "Check your inbox" / "Resend link" | `POST /v1/auth/magic-link`                                |
| Sign-in link landing page (`/auth/sign-in-link?token=…`)       | `POST /v1/auth/magic-link/verify`                         |
| "Reset your password" / "Send a new reset link"                | `POST /v1/auth/password/forgot`                           |
| Reset link landing page (`/auth/reset-password?token=…`)       | `POST /v1/auth/password/reset/check`                      |
| "This link has expired"                                        | `410 reset_link_expired` from check or reset              |
| "Choose a new password" → "Update password"                    | `POST /v1/auth/password/reset`                            |
| "Continue with Google" / "Sign up with Google"                 | `POST /v1/auth/google`                                    |
| "Continue with Apple" / "Sign up with Apple"                   | `POST /v1/auth/apple`                                     |
| App start / page reload                                        | `POST /v1/auth/refresh` → `GET /v1/account/me`            |
| Dashboard "Welcome, Tolu"                                      | `GET /v1/account/me`                                      |
| Log out                                                        | `POST /v1/auth/logout`                                    |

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

#### `GET /v1/account/me` 🔑

**200**: the user, plus whether they have a password (use it to choose between "Change
password" and "Set a password" in settings):

```json
{
  "id": "0b5c5f0e-1f6a-4c1e-9d0a-2a7f5f6b8c11",
  "fullName": "Tolu Adebayo",
  "email": "tolu@example.com",
  "phone": "+15550142290",
  "emailVerified": true,
  "phoneVerified": true,
  "createdAt": "2026-11-30T09:54:27.290Z",
  "hasPassword": true
}
```

| Status | `code`          | When                                          |
| ------ | --------------- | --------------------------------------------- |
| 401    | `token_missing` | No `Authorization` header                     |
| 401    | `token_expired` | Refresh, then retry                           |
| 401    | `token_invalid` | Bad token, or the account is gone or disabled |

_Profile settings endpoints (edit name, email, phone; change password; devices; delete
account) come next and will be added here._

---

### System

| Endpoint                     | Purpose                                                                     |
| ---------------------------- | --------------------------------------------------------------------------- |
| `GET /health/live`           | The process is up: `{"status":"ok"}`                                        |
| `GET /health/ready`          | Dependencies are up: `{"status":"ok","checks":{"database":"ok"}}`, or `503` |
| `GET /.well-known/jwks.json` | Identity's public keys (used by the other services)                         |

---

## Error codes

All codes identity can return, in one list.

| Code                             | Status | Meaning                                                  |
| -------------------------------- | ------ | -------------------------------------------------------- |
| `validation_failed`              | 400    | Some fields are invalid (see `errors`)                   |
| `invalid_json`                   | 400    | Body isn't valid JSON                                    |
| `payload_too_large`              | 413    | Body over 100 KB                                         |
| `route_not_found`                | 404    | No such endpoint                                         |
| `internal_error`                 | 500    | Unexpected. Report it with the `requestId`               |
| `email_already_registered`       | 409    | Sign-up: email has an account                            |
| `phone_already_registered`       | 409    | Sign-up: phone has an account                            |
| `registration_not_found`         | 404    | Sign-up: restart                                         |
| `code_invalid`                   | 400    | Sign-up: wrong/expired code (`attemptsRemaining`)        |
| `too_many_attempts`              | 429    | Sign-up: 5 wrong codes, resend needed                    |
| `registration_token_invalid`     | 401    | Sign-up: step 3 too late, restart                        |
| `resend_too_soon`                | 429    | Wait `retryAfterSeconds`                                 |
| `account_not_found`              | 404    | Log-in / link: no account (`maskedEmail`)                |
| `invalid_password`               | 401    | Wrong password (`attemptsRemaining`)                     |
| `account_locked`                 | 423    | Paused 15 min (`retryAfterSeconds`, `lockedUntil`)       |
| `password_not_set`               | 401    | Google/Apple account without a password                  |
| `account_disabled`               | 403    | Disabled by staff                                        |
| `link_invalid_or_expired`        | 400    | Sign-in link no good                                     |
| `link_invalid`                   | 400    | Reset link not valid                                     |
| `reset_link_expired`             | 410    | Reset link expired/used (`email`, `sentAt`, `expiredAt`) |
| `provider_token_invalid`         | 401    | Google/Apple token rejected                              |
| `email_not_verified_by_provider` | 409    | Google/Apple gave no verified email                      |
| `sign_in_conflict`               | 409    | Simultaneous first sign-in, retry                        |
| `provider_not_configured`        | 503    | Google/Apple not switched on                             |
| `provider_unavailable`           | 503    | Google/Apple keys unreachable                            |
| `session_expired`                | 401    | Refresh failed, log in again                             |
| `origin_not_allowed`             | 403    | Cookie call from an unknown site                         |
| `token_missing`                  | 401    | No bearer token                                          |
| `token_expired`                  | 401    | Access token expired, refresh                            |
| `token_invalid`                  | 401    | Bad token                                                |
| `gateway_required`               | 403    | Called a service's own URL instead of the gateway        |
| `forbidden`                      | 403    | Signed in but not allowed                                |

---

## Open questions for frontend

1. **Email link pages.** The emails point to `/auth/sign-in-link?token=…` and
   `/auth/reset-password?token=…` on the client app. Are those the paths you're using?
2. **Phone for Google/Apple sign-ups.** These accounts currently have no phone number. Should
   the app ask for one after sign-up?
3. **Domains.** Will the app and API share a parent domain on staging (e.g. `app.…` and
   `api.…`)? This decides the cookie's `SameSite` setting.
