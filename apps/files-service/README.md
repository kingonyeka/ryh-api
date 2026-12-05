<!-- Generated from tools/generators/service/services.json — edit the manifest, then run `pnpm gen:service --docs-only`. -->
# Files & Documents service

`@ryh/files-service` · port `3016` · Phase 0 · Foundations

Uploads with pre-signed URLs, malware scanning before anyone can open a file, PDF generation (reports, receipts, certificates, notes) and short-lived signed download links.

## Responsibilities and data

| | |
| --- | --- |
| Owns | file metadata (files live in object storage) |
| Database | `files` (its own PostgreSQL database; no other service reads it) |
| Designs | AD·12–13, F11·B, PC·12 |

## Endpoints

All public routes go through the API gateway at `/v1/files/…`. `/internal/…` routes are reachable only inside the cluster (service token + mTLS) and are not exposed by the gateway. Webhook routes verify the provider's signature instead of a user token. Live, interactive docs: `http://localhost:3016/docs` (OpenAPI JSON at `/docs/openapi.json`).

| Method | Path | What it does | Who can call it | Idempotency-Key |
| --- | --- | --- | --- | --- |
| `GET` | `/health/live` | Liveness probe (process up) | Public | — |
| `GET` | `/health/ready` | Readiness probe (dependencies up) | Public | — |
| `GET` | `/v1/files/meta` | Service name, title and phase | Public | — |
| `POST` | `/v1/files/uploads` | Get a pre-signed upload URL (type and size limits enforced) | Signed in (patient or staff) | Yes |
| `POST` | `/v1/files/{fileId}/complete` | Confirm the upload and queue the malware scan | Signed in (patient or staff) | Yes |
| `GET` | `/v1/files/{fileId}/download-url` | Signed download link (15 min); refused until the scan is clean | Signed in (patient or staff) | — |
| `POST` | `/internal/v1/files/pdfs` | Render a PDF from a template (receipt, report, certificate) | Service token (internal only) | Yes |

Errors use [RFC 9457 problem details](../../docs/api/conventions.md#errors) (`application/problem+json`) with a stable `code`. Routes marked *Idempotency-Key: Yes* require the header; see [idempotency](../../docs/architecture/idempotency.md).

## Events

**Publishes** (through its transactional outbox)

- `file.uploaded`
- `file.scanned`

**Consumes** (idempotently, through its inbox)

- None

Payload schemas live in [`@ryh/contracts`](../../packages/contracts/src). 

## Configuration

Shared settings (`DATABASE_URL`, `REDIS_URL`, `RABBITMQ_URL`, `AUTH_*`, `LOG_LEVEL`, `PORT`) are described in [`.env.example`](../../.env.example).

| Variable | Purpose |
| --- | --- |
| `S3_ENDPOINT` | Provider or service setting (required once the integration ships) |
| `S3_REGION` | Provider or service setting (required once the integration ships) |
| `S3_BUCKET` | Provider or service setting (required once the integration ships) |
| `S3_ACCESS_KEY_ID` | Provider or service setting (required once the integration ships) |
| `S3_SECRET_ACCESS_KEY` | Provider or service setting (required once the integration ships) |
| `CLAMAV_HOST` | Provider or service setting (required once the integration ships) |
| `PDF_RENDERER_URL` | Provider or service setting (required once the integration ships) |

## Run and test

```bash
pnpm infra:up                                  # Postgres, Redis, RabbitMQ, MinIO, Mailpit, Kong
pnpm --filter @ryh/files-service dev        # http://localhost:3016
pnpm --filter @ryh/files-service test       # unit + component tests
pnpm --filter @ryh/files-service test:cov   # with the 80% coverage gate
```
