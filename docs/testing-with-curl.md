# Testing the API with curl

Everything here runs in a terminal with **curl**, so there's no Postman to set up. Every flow that
exists today is covered: sign-up, log-in, passwordless links, forgot password, sessions,
profile, photo, email and phone changes, password changes, notification preferences, the
notification bell and the video catalog.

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

The catalog is empty until videos are added (staff upload comes later).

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

Every error has a `code`. The full list is in [`api-reference.md`](api-reference.md#error-codes).
