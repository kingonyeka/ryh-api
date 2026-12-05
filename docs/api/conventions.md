# API conventions

Every service follows these rules so clients see one consistent API through the gateway.

## URLs and versions

- Public routes: `/v1/<service-prefix>/<resource>` (plural nouns, kebab-case): `/v1/scheduling/holds`.
- Actions that are not CRUD are sub-resources with a verb: `POST /v1/consultations/reports/{id}/approve`.
- Internal routes (service to service): `/internal/v1/…` — never exposed by the gateway.
- Webhooks: `/webhooks/<provider>`.
- Breaking changes create `/v2/…`; `/v1` stays for a published deprecation window (`Deprecation` and `Sunset` headers).

## Requests and responses

- JSON, `camelCase` fields, UTF-8.
- Times are ISO 8601 in UTC (`2026-11-26T15:30:00Z`); time zones as IANA names (`America/Chicago`).
- Money is integer minor units plus currency: `{ "amount": 103900, "currency": "USD" }`.
- IDs are opaque strings with a type prefix: `usr_…`, `bkg_…`, `ord_…`.
- Unknown request fields are rejected (`400`).

## Headers

| Header                          | Direction | Meaning                                                          |
| ------------------------------- | --------- | ---------------------------------------------------------------- |
| `Authorization: Bearer <token>` | request   | Access token (web apps use the HttpOnly cookie instead)          |
| `Idempotency-Key`               | request   | Required on routes marked idempotent; a UUID per user action     |
| `x-request-id`                  | both      | Correlation ID; set by the gateway, echoed in responses and logs |
| `Idempotent-Replayed: true`     | response  | This response was replayed for a retried request                 |
| `Retry-After`                   | response  | Seconds to wait (429, 409 in progress, 503)                      |

## Pagination

Cursor-based: `GET /v1/payments/transactions?limit=50&cursor=<opaque>` returns

```json
{ "data": [ … ], "nextCursor": "eyJpZCI6…", "hasMore": true }
```

`limit` defaults to 20, maximum 100. Filters are query parameters; sorting is `sort=-createdAt`.

## Errors

All errors are [RFC 9457](https://www.rfc-editor.org/rfc/rfc9457) problem details with `Content-Type: application/problem+json` and a stable `code` clients switch on:

```json
{
  "type": "https://docs.reclaimyourhealth.dev/errors/slot_taken",
  "title": "Conflict",
  "status": 409,
  "code": "slot_taken",
  "detail": "That time was just booked",
  "instance": "/v1/scheduling/holds",
  "correlationId": "req-2f9a…"
}
```

| Status | `code`                                                              | When                                                            |
| ------ | ------------------------------------------------------------------- | --------------------------------------------------------------- |
| 400    | `validation_failed`                                                 | Invalid input; `errors` lists the fields                        |
| 401    | `unauthenticated`                                                   | Missing, invalid or expired token                               |
| 403    | `forbidden`                                                         | Signed in but not allowed; `errors.missing` lists permissions   |
| 404    | `not_found`                                                         | Resource does not exist or is not visible to the caller         |
| 409    | `conflict`, `slot_taken`, `request_in_progress`, `version_mismatch` | State conflict                                                  |
| 422    | `idempotency_key_reused`                                            | Same key, different request                                     |
| 429    | `rate_limited`                                                      | Too many requests                                               |
| 500    | `internal_error`                                                    | Unexpected; no internals exposed, quote the correlation ID      |
| 503    | `upstream_unavailable`                                              | A provider is down; safe to retry with the same Idempotency-Key |

## Documentation

Each service serves interactive docs at `/docs` and the OpenAPI document at `/docs/openapi.json` outside production. Endpoint lists live in each service README, generated from `tools/generators/service/services.json`.
