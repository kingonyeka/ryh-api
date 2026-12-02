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

| Where          | Emails (codes, links)                   | Texts (SMS codes)  |
| -------------- | --------------------------------------- | ------------------ |
| Your laptop    | Mailpit: <http://localhost:8025>        | the comms terminal |
| Your laptop    | also the identity terminal (`DEV ONLY`) |                    |
| Render staging | identity's logs in the Render dashboard | identity's logs    |

Locally every email goes to Mailpit, **including emails to real addresses**. Nothing reaches a
real inbox.

---

## 1. The end-to-end script

```bash
bash scripts/e2e.sh
```

It signs up **Lee Owonikoko, techillionaire@gmail.com**, then goes through every flow. It reads
each code and link from Mailpit by itself. When it can't (for example on staging), it asks you to
paste them. Every request is printed as a curl command you can rerun on its own.

Change who it signs up, or where it points, with variables in front:

```bash
EMAIL=someone@example.com PHONE=+2348011111111 PASSWORD=Secret2026 bash scripts/e2e.sh

# Against staging: codes come from identity's Render logs, and you paste them
API_URL=https://ryh-gateway.onrender.com MAILPIT_URL= bash scripts/e2e.sh
```

| Variable                   | Default                                          |
| -------------------------- | ------------------------------------------------ |
| `API_URL`                  | `http://localhost:8000` (Kong)                   |
| `MAILPIT_URL`              | `http://localhost:8025` (empty = ask for codes)  |
| `FIRST_NAME` / `LAST_NAME` | `Lee` / `Owonikoko`                              |
| `EMAIL`                    | `techillionaire@gmail.com`                       |
| `PHONE`                    | `+2349031106037`                                 |
| `PASSWORD`                 | `Reclaim2026` (restored at the end of every run) |

It is safe to run again: if the account already exists, it skips sign-up and logs in. The
password is changed during the run and set back at the end.

What it checks, in order:

| #   | Flow                                                                             |
| --- | -------------------------------------------------------------------------------- |
| 0   | Kong is up; identity answers through Kong                                        |
| 1   | Sign-up: details → wrong code refused → right code → password → signed in        |
| 2   | Log-in: wrong password refused → right password → `GET /v1/account/me`           |
| 3   | Refresh (cookie) → log out → refresh refused                                     |
| 4   | Passwordless: sign-in link → signed in → the same link can't be reused           |
| 5   | Forgot password → reset link → new password → the old one stops working          |
| 6   | Profile: name, time zone, address, emergency contact; photo upload, remove, undo |
| 7   | Notification preferences: defaults, save, a "Required" row is enforced, reset    |
| 8   | Change email (code to the new address) and back                                  |
| 9   | Change phone (optional: you paste the SMS code)                                  |
| 10  | Change password: a wrong current password is refused; change; still signed in    |
| 11  | The bell: list, mark one read, mark all read                                     |
| 12  | Video catalog                                                                    |
| 13  | Log out                                                                          |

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
