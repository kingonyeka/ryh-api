<!-- Generated from tools/generators/service/services.json — edit the manifest, then run `pnpm gen:service --docs-only`. -->
# Learning service

`@ryh/learning-service` · port `3011` · Phase 2 · Coaching program

Programs and courses, modules and lessons, free previews, enrolments and lifetime access, Monday unlocks, progress, quizzes, points, streaks, badges, habits, daily cards, private notes, Q&A, announcements, assignments, certificates, curriculum builder and clinical review before publishing.

## Responsibilities and data

| | |
| --- | --- |
| Owns | courses; modules; lessons; enrolments; progress; quiz results; notes; Q&A; assignments; certificates |
| Database | `learning` (its own PostgreSQL database; no other service reads it) |
| Designs | Learning Module page, L·A1–A8, L·B1–B4, PC·01–03, PC·09–11, AD·08–13, GA·07–10, GA·14 |

## Endpoints

All public routes go through the API gateway at `/v1/learning/…`. `/internal/…` routes are reachable only inside the cluster (service token + mTLS) and are not exposed by the gateway. Webhook routes verify the provider's signature instead of a user token. Live, interactive docs: `http://localhost:3011/docs` (OpenAPI JSON at `/docs/openapi.json`).

| Method | Path | What it does | Who can call it | Idempotency-Key |
| --- | --- | --- | --- | --- |
| `GET` | `/health/live` | Liveness probe (process up) | Public | — |
| `GET` | `/health/ready` | Readiness probe (dependencies up) | Public | — |
| `GET` | `/v1/learning/meta` | Service name, title and phase | Public | — |
| `GET` | `/v1/learning/courses` | Courses with my access state | Public | — |
| `GET` | `/v1/learning/courses/{courseId}` | Course page, modules and free previews | Public | — |
| `GET` | `/v1/learning/me` | My learning: enrolments, progress, streaks | Patient | — |
| `PUT` | `/v1/learning/lessons/{lessonId}/progress` | Report watch progress (highest value wins) | Patient | — |
| `POST` | `/v1/learning/quizzes/{quizId}/answers` | Answer a quiz question | Patient | Yes |
| `POST` | `/v1/learning/habits/{habitId}/logs` | Log today's habit | Patient | Yes |
| `POST` | `/v1/learning/lessons/{lessonId}/notes` | Add a private time-stamped note | Patient | Yes |
| `POST` | `/v1/learning/lessons/{lessonId}/questions` | Ask a question on a lesson | Patient | Yes |
| `POST` | `/v1/learning/assignments/{assignmentId}/submissions` | Submit an assignment | Patient | Yes |
| `GET` | `/v1/learning/certificates/{enrolmentId}` | Certificate PDF | Patient | — |
| `PUT` | `/v1/learning/me/schedule` | Learning days, reminder time and channel | Patient | — |
| `POST` | `/v1/learning/admin/courses` | Create a course (draft) | Staff · `courses:edit` | Yes |
| `PUT` | `/v1/learning/admin/courses/{courseId}/curriculum` | Save the curriculum (modules and lesson order) | Staff · `courses:edit` | — |
| `POST` | `/v1/learning/admin/content/{contentId}/submit` | Submit for clinical review and approval | Staff · `courses:edit` | Yes |
| `POST` | `/v1/learning/admin/content/{contentId}/publish` | Publish approved content | Staff · `courses:publish` | Yes |
| `GET` | `/v1/learning/admin/submissions` | Assignment review queue | Staff · `assignments:review` | — |

Errors use [RFC 9457 problem details](../../docs/api/conventions.md#errors) (`application/problem+json`) with a stable `code`. Routes marked *Idempotency-Key: Yes* require the header; see [idempotency](../../docs/architecture/idempotency.md).

## Events

**Publishes** (through its transactional outbox)

- `enrolment.activated`
- `week.unlocked`
- `lesson.completed`
- `course.completed`
- `content.submitted`
- `content.published`

**Consumes** (idempotently, through its inbox)

- `order.paid`
- `refund.succeeded`
- `media.ready`

Payload schemas live in [`@ryh/contracts`](../../packages/contracts/src). 

## Configuration

Shared settings (`DATABASE_URL`, `REDIS_URL`, `RABBITMQ_URL`, `AUTH_*`, `LOG_LEVEL`, `PORT`) are described in [`.env.example`](../../.env.example).

| Variable | Purpose |
| --- | --- |
| — | No service-specific settings yet |

## Run and test

```bash
pnpm infra:up                                  # Postgres, Redis, RabbitMQ, MinIO, Mailpit, Kong
pnpm --filter @ryh/learning-service dev        # http://localhost:3011
pnpm --filter @ryh/learning-service test       # unit + component tests
pnpm --filter @ryh/learning-service test:cov   # with the 80% coverage gate
```
