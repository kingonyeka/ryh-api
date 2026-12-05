<!-- Generated from tools/generators/service/services.json — edit the manifest, then run `pnpm gen:service --docs-only`. -->
# Identity & Access service

`@ryh/identity-service` · port `3001` · Phase 0 · Foundations

Passwordless patient sign-in (magic link + SMS code, optional password), invite-only staff sign-in with email codes, sessions and refresh tokens, roles, permissions, access requests and approvals. Issues RS256 access tokens and publishes the JWKS every other service verifies against.

## Responsibilities and data

| | |
| --- | --- |
| Owns | users; credentials (hashed); sign-in tokens (hashed, single use); sessions and refresh tokens; roles and permissions; access requests |
| Database | `identity` (its own PostgreSQL database; no other service reads it) |
| Designs | LG·01–05, P2·14–16, P2·51, AD·L1–L3, AD·14–16, GA·11–20 |

## Endpoints

All public routes go through the API gateway at `/v1/auth/…`. `/internal/…` routes are reachable only inside the cluster (service token + mTLS) and are not exposed by the gateway. Webhook routes verify the provider's signature instead of a user token. Live, interactive docs: `http://localhost:3001/docs` (OpenAPI JSON at `/docs/openapi.json`).

| Method | Path | What it does | Who can call it | Idempotency-Key |
| --- | --- | --- | --- | --- |
| `GET` | `/health/live` | Liveness probe (process up) | Public | — |
| `GET` | `/health/ready` | Readiness probe (dependencies up) | Public | — |
| `GET` | `/v1/auth/meta` | Service name, title and phase | Public | — |
| `GET` | `/.well-known/jwks.json` | Public signing keys (JWKS) used by every service to verify access tokens | Public | — |
| `POST` | `/v1/auth/patients/magic-links` | Email a one-time sign-in link (15 min, single use); same response whether or not the account exists | Public | Yes |
| `POST` | `/v1/auth/patients/magic-links/verify` | Exchange a sign-in link token for a pending session and send the 6-digit SMS code | Public | — |
| `POST` | `/v1/auth/patients/sms-codes/verify` | Verify the SMS code and start the session (sets access and refresh cookies) | Public | — |
| `POST` | `/v1/auth/patients/password` | Set or change the optional password | Patient | — |
| `POST` | `/v1/auth/patients/password/sign-in` | Sign in with email and password (then SMS code) | Public | — |
| `POST` | `/v1/auth/staff/codes` | Email a 6-digit code to an invited staff member | Public | Yes |
| `POST` | `/v1/auth/staff/codes/verify` | Verify the staff code; 5 wrong attempts lock sign-in and alert the Super admin | Public | — |
| `POST` | `/v1/auth/tokens/refresh` | Rotate the refresh token and issue a new access token | Public | — |
| `POST` | `/v1/auth/sign-out` | Revoke the current session | Signed in (patient or staff) | — |
| `GET` | `/v1/auth/me` | Current principal, roles and permissions | Signed in (patient or staff) | — |
| `POST` | `/internal/v1/patients` | Find or create a patient by email at booking or checkout | Service token (internal only) | Yes |
| `GET` | `/v1/auth/staff` | List team members and their roles | Staff · `team:manage` | — |
| `POST` | `/v1/auth/staff/invitations` | Invite a staff member with a role | Staff · `team:manage` | Yes |
| `PATCH` | `/v1/auth/staff/{userId}/roles` | Change a member's roles | Staff · `team:manage` | — |
| `GET` | `/v1/auth/roles` | Roles and the permission matrix | Staff (any role) | — |
| `POST` | `/v1/auth/roles` | Create a custom role | Staff · `team:manage` | Yes |
| `POST` | `/v1/auth/access-requests` | Request a permission outside one's role | Staff (any role) | Yes |
| `POST` | `/v1/auth/access-requests/{requestId}/decision` | Approve or decline an access request | Staff · `team:manage` | — |

Errors use [RFC 9457 problem details](../../docs/api/conventions.md#errors) (`application/problem+json`) with a stable `code`. Routes marked *Idempotency-Key: Yes* require the header; see [idempotency](../../docs/architecture/idempotency.md).

## Events

**Publishes** (through its transactional outbox)

- `user.registered`
- `user.signed_in`
- `role.changed`
- `access.requested`
- `access.granted`

**Consumes** (idempotently, through its inbox)

- `order.paid`

Payload schemas live in [`@ryh/contracts`](../../packages/contracts/src). 

## Configuration

Shared settings (`DATABASE_URL`, `REDIS_URL`, `RABBITMQ_URL`, `AUTH_*`, `LOG_LEVEL`, `PORT`) are described in [`.env.example`](../../.env.example).

| Variable | Purpose |
| --- | --- |
| `JWT_PRIVATE_KEY_PEM` | Provider or service setting (required once the integration ships) |
| `JWT_KEY_ID` | Provider or service setting (required once the integration ships) |
| `MAGIC_LINK_BASE_URL` | Provider or service setting (required once the integration ships) |
| `TWILIO_VERIFY_SERVICE_SID` | Provider or service setting (required once the integration ships) |

## Run and test

```bash
pnpm infra:up                                  # Postgres, Redis, RabbitMQ, MinIO, Mailpit, Kong
pnpm --filter @ryh/identity-service dev        # http://localhost:3001
pnpm --filter @ryh/identity-service test       # unit + component tests
pnpm --filter @ryh/identity-service test:cov   # with the 80% coverage gate
```
