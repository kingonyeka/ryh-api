# Contributing

## Workflow

1. **Branch from `main`**: `<type>/<scope>-<short-description>`, e.g. `feat/identity-magic-link`, `fix/payments-duplicate-webhook`.
2. **Commit in small, reviewable steps** using [Conventional Commits](https://www.conventionalcommits.org). The `commit-msg` hook rejects anything else.
3. **Open a pull request early** (draft is fine). Fill in every section of the template.
4. **CI must be green** and the CODEOWNERS for touched paths must approve.
5. **Squash-merge**. The PR title becomes the commit on `main`, so it follows the same convention.

`main` is protected: no direct pushes, linear history, required reviews and status checks.

## Commit messages

```
<type>(<scope>): <imperative summary, lower case, no full stop>

<body: what and why, wrapped at 100 characters>

<footer: BREAKING CHANGE: …, Closes #123>
```

| Type       | Use for                                                 |
| ---------- | ------------------------------------------------------- |
| `feat`     | New behaviour                                           |
| `fix`      | Bug fix                                                 |
| `security` | Security fix or hardening                               |
| `perf`     | Faster, same behaviour                                  |
| `refactor` | Code change, same behaviour                             |
| `test`     | Tests only                                              |
| `docs`     | Documentation only                                      |
| `build`    | Build system, dependencies, Docker, infrastructure code |
| `ci`       | Pipelines                                               |
| `chore`    | Anything else that does not touch runtime code          |
| `revert`   | Reverting a commit                                      |

**Scopes** are a service (`identity`, `payments`, `scheduling` …), a package (`auth`, `logger`, `idempotency` …) or a platform area (`repo`, `infra`, `gateway`, `ci`, `cd`, `docs`, `e2e`, `deps`). The full list is in `commitlint.config.mjs`.

Good:

```
feat(scheduling): hold slots for 10 minutes with redis locks

A hold stops two clients paying for the same time (P2·49). The lock key is the
slot ID; the hold row records the expiry the countdown on P2·12 reads.

Closes #42
```

```
fix(payments): process duplicated stripe webhooks once

Stripe retries webhooks it thinks failed. The event ID now has a unique index
in the webhook log, so a replay is acknowledged with 200 and skipped.
```

Not good: `update stuff`, `fix bug`, `WIP`, `Added payments`.

## Definition of done (backend story)

- [ ] Endpoints and events added to `tools/generators/service/services.json` and `@ryh/contracts`; docs regenerated (`pnpm gen:service --docs-only`)
- [ ] DTOs validate every input; responses documented with Swagger decorators
- [ ] Authorisation is explicit (`@Public()`, `@AllowKinds()`, `@RequirePermissions()`)
- [ ] Retried writes and webhooks are idempotent; the [register](docs/architecture/idempotency.md) is updated
- [ ] Unit and component tests; coverage gate passes
- [ ] Matching flow scenarios in `tests/e2e/src/flows` turned from `it.todo` into real tests
- [ ] No health data or contact details in logs, events, URLs, notifications or analytics
- [ ] Database migrations are backward compatible (expand, then contract)
- [ ] New config in `.env.example`, the service's config schema and Helm values
- [ ] Diagrams and ADRs updated if the design changed
- [ ] Reviewed and approved by at least one other engineer

## Adding a service

1. Add it to `tools/generators/service/services.json` (name, port, prefix, phase, data, endpoints, events, env).
2. `pnpm gen:service <name>` creates the skeleton, README, gateway route, compose entry and Helm values.
3. Add its database to `infra/docker/postgres/init.sql` and `infra/terraform/modules/platform/variables.tf`.
4. Add its scope to `commitlint.config.mjs`.
5. Write an ADR explaining why it is a separate service.

## Code style

- TypeScript strict; no `any` without a comment explaining why.
- Inside a service: controllers → application services → domain → repositories. No business logic in controllers, no HTTP types in the domain.
- Name things after the business: `holdSlot`, `issueCredit`, not `processData`.
- Errors: throw `@ryh/errors` domain errors with a stable `code`; never return ad-hoc error shapes.
- Logging: use the injected logger, never `console`. Log IDs, not people.
