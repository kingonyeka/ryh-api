## What and why

<!-- One paragraph: what changes, and the problem it solves. Link the issue or design screen (e.g. P2·13, AD·06). -->

Closes #

## How

<!-- The approach, and anything a reviewer would not guess from the diff. Mention alternatives you rejected and why. -->

## Type

- [ ] `feat` new behaviour
- [ ] `fix` bug fix
- [ ] `refactor` / `perf` no behaviour change
- [ ] `docs` / `test` / `build` / `ci` / `chore`
- [ ] Breaking change (API, event schema or database) — migration plan below

## Checklist

**Design**

- [ ] Stays inside the owning service; no reads of another service's tables
- [ ] Cross-service changes go through events (outbox) or the owning service's API
- [ ] New retried writes and webhooks are idempotent ([register](../docs/architecture/idempotency.md) updated)
- [ ] API and event contracts updated (`services.json`, `@ryh/contracts`) and backward compatible

**Security and privacy**

- [ ] New routes are authenticated by default; `@Public()` and permissions are deliberate
- [ ] No health data or contact details in logs, events, URLs, emails, SMS or analytics
- [ ] Inputs validated with DTOs; no secrets in code, config or test fixtures

**Quality**

- [ ] Unit and component tests added or updated; coverage gate passes
- [ ] Flow tests in `tests/e2e/flows` updated if a user journey changed
- [ ] Docs updated (service README via `pnpm gen:service --docs-only`, diagrams, ADR if a decision was made)

**Operations**

- [ ] Database migration is backward compatible (expand, then contract)
- [ ] New config keys added to `.env.example`, the service config schema and Helm values
- [ ] Logs, metrics and alerts considered for the new path

## Testing

<!-- What you ran and what you saw. Commands, screenshots of API responses, test output. -->

## Rollout and rollback

<!-- Feature flag? Order of deploys? How to roll back if it goes wrong. -->
