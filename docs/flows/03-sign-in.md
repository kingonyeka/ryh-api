<!-- Generated from tools/generators/flows/flows.py — edit there, then run it. -->

# Flow 3: Sign in

Phase 0 · Foundations · Screens P2·15–16, P2·51, LG·01–05, AD·L1–L3 · Services: Identity & Access, Notifications

Patients sign in without a password: a one-time email link, then a 6-digit SMS code. Staff sign in by invitation with an email code and lock out after 5 wrong codes.

```mermaid
sequenceDiagram
    autonumber
    actor P as Patient
    participant ID as Identity
    participant NO as Notifications
    participant TW as Twilio Verify
    P->>ID: POST /v1/auth/patients/magic-links {email}
    ID->>ID: same response whether or not the account exists
    ID->>NO: send link (15 min, single use, device shown)
    NO-->>P: email
    P->>ID: POST /magic-links/verify {token}
    ID->>ID: hash lookup, mark used, pending session
    ID->>TW: send 6-digit code
    TW-->>P: SMS
    P->>ID: POST /sms-codes/verify {code}
    ID-->>P: 200 + access cookie (15 min) + refresh cookie (rotating)
    Note over P,ID: staff: email code, 5 wrong codes lock sign-in and alert the Super admin
```

## Steps

1. Patient enters email; Identity emails a single-use link valid 15 minutes (24 hours for the booking email), showing the requesting device.
2. Opening the link creates a pending session and sends a 6-digit SMS code.
3. A correct code starts the session: short-lived access token and a rotating refresh token, both in HttpOnly cookies.
4. Staff: invite-only; work email, then a 6-digit email code; 5 wrong codes lock sign-in and alert the Super admin.

## Failure paths

- Used or expired link: "link expired" with a new-link button or a code instead (P2·51).
- Unknown email: "no account found" only on the sign-in screen, never in an email.
- Too many requests per email, phone or IP: 429 with Retry-After (stops SMS pumping).

## Automated tests

[`tests/e2e/src/flows/03-sign-in.e2e-spec.ts`](../../tests/e2e/src/flows/03-sign-in.e2e-spec.ts) — each scenario below is one test. Scenarios are `it.todo` until the flow's services are built, then become real tests in the same pull request.

- [ ] returns the same 202 response for known and unknown emails
- [ ] emails a single-use link that expires after 15 minutes
- [ ] rejects a link used a second time with link_expired
- [ ] rejects an expired link with link_expired
- [ ] sends an SMS code after a valid link and starts the session after a valid code
- [ ] rejects a wrong SMS code and locks after 5 attempts
- [ ] rate-limits link and code requests per email, phone and IP
- [ ] rotates the refresh token on every use and rejects a reused refresh token (revokes the session)
- [ ] signs out and revokes the session
- [ ] publishes the JWKS and issues RS256 tokens other services accept
- [ ] lets an invited staff member sign in with an email code
- [ ] locks staff sign-in after 5 wrong codes and alerts the Super admin
- [ ] refuses staff sign-in for an email that was never invited
- [ ] never logs tokens, codes or email addresses
