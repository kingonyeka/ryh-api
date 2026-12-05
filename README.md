# Reclaim Your Health — Backend (`ryh-api`)

Backend for **Reclaim Your Health**, Kaltech's physician-led metabolic health platform: a free assessment, paid video consultations with AI-drafted and physician-approved reports, a 12-week coaching program, self-paced courses, weight tracking and care-team messaging.

The backend is **19 separate microservices** behind one API gateway. Each one owns its data, builds into its own image, and deploys and scales on its own. They talk over HTTP when they need an answer now, and over events for everything else.

[![CI](https://github.com/kaltech/ryh-api/actions/workflows/ci.yml/badge.svg)](https://github.com/kaltech/ryh-api/actions/workflows/ci.yml)
[![CodeQL](https://github.com/kaltech/ryh-api/actions/workflows/codeql.yml/badge.svg)](https://github.com/kaltech/ryh-api/actions/workflows/codeql.yml)

---

## Contents

- [Architecture at a glance](#architecture-at-a-glance)
- [Repository layout](#repository-layout)
- [Getting started](#getting-started)
- [Everyday commands](#everyday-commands)
- [Services](#services)
- [Engineering rules](#engineering-rules)
- [Testing](#testing)
- [CI/CD and environments](#cicd-and-environments)
- [Documentation map](#documentation-map)
- [Contributing](#contributing)

## Architecture at a glance

```mermaid
flowchart TB
    subgraph Clients
        web["Client web app<br/>(landing, assessment, portals)"]
        admin["Admin console"]
    end
    edge["Cloudflare<br/>DNS · CDN · WAF"]
    gw["Kong API gateway<br/>routing · rate limits · request IDs"]
    subgraph Services["19 microservices (NestJS, one database each)"]
        direction LR
        access["Identity & Access<br/>Client Profile · Audit"]
        clinical["Assessment · Scheduling<br/>Consultation · Video · AI<br/>Health Tracking"]
        commerce["Catalogue · Orders<br/>Payments"]
        learning["Learning · Media<br/>Reviews"]
        comms["Messaging · Notifications<br/>Files · Analytics"]
    end
    bus[("RabbitMQ<br/>events via outbox")]
    data[("PostgreSQL per service<br/>Redis · object storage")]
    ext["Stripe · PayPal · Paystack · Daily · AssemblyAI<br/>OpenAI · Mux · Resend · Twilio"]

    web --> edge
    admin --> edge
    edge --> gw
    gw --> Services
    Services <--> bus
    Services --> data
    Services <--> ext
```

More: [architecture overview](docs/architecture/overview.md) · [how services communicate](docs/architecture/communication.md) · [event map](docs/architecture/events.md) · [flows with sequence diagrams](docs/flows/README.md).

## Repository layout

```
ryh-api/
├── apps/                        19 microservices, one folder each (<name>-service)
│   └── identity-service/
│       ├── src/                 main.ts · app.module.ts · bootstrap.ts · config.ts · feature modules
│       ├── test/                component tests (boot the real app with test tokens)
│       └── README.md            endpoints, events, config (generated from the manifest)
├── packages/                    shared libraries (@ryh/*)
│   ├── auth/                    JWT verification, deny-by-default guard, permissions
│   ├── config/                  validated environment config (fail fast on boot)
│   ├── contracts/               event catalogue and payload schemas
│   ├── errors/                  domain errors, RFC 9457 problem details
│   ├── health/                  /health/live and /health/ready
│   ├── idempotency/             Idempotency-Key interceptor (Redis store)
│   ├── logger/                  JSON logs, correlation IDs, health-data redaction
│   ├── messaging/               event envelope, outbox relay, idempotent consumer
│   └── testing/                 test app factory, signed test tokens
├── tests/e2e/                   flow tests for every user journey + platform contract
├── infra/
│   ├── docker/                  service Dockerfile, local compose stack, Postgres init
│   ├── gateway/                 Kong declarative config (generated)
│   ├── k8s/                     Helm chart + values per environment (generated)
│   └── terraform/               DigitalOcean: VPC, Kubernetes, Postgres, cache, storage
├── tools/
│   ├── generators/service/      services.json (source of truth) + generator
│   ├── generators/flows/        flow definitions → docs + test suites
│   └── ci/                      affected-services detection for CI matrices
├── docs/                        architecture, flows, API conventions, ADRs, runbooks
└── .github/                     CI, CD, CodeQL, Terraform, Dependabot, templates
```

## Getting started

**Prerequisites:** Node 22 (`nvm use`), pnpm 10 (`corepack enable`), Docker.

```bash
git clone git@github.com:kaltech/ryh-api.git && cd ryh-api
corepack enable
pnpm install                 # also installs git hooks (lint, commit message, pre-push tests)
cp .env.example .env
pnpm infra:up                # Postgres, Redis, RabbitMQ, MinIO, Mailpit, Kong
pnpm build
pnpm --filter @ryh/identity-service dev
```

| Local tool                         | URL                                                         |
| ---------------------------------- | ----------------------------------------------------------- |
| API gateway                        | http://localhost:8000                                       |
| A service's interactive API docs   | http://localhost:&lt;port&gt;/docs (e.g. 3001 for Identity) |
| RabbitMQ management                | http://localhost:15672 (ryh / ryh_local_only)               |
| MinIO console                      | http://localhost:9001                                       |
| Mailpit (every email sent locally) | http://localhost:8025                                       |

Run every service in containers instead:

```bash
docker compose -f infra/docker/docker-compose.yml -f infra/docker/docker-compose.apps.yml up --build
```

## Everyday commands

| Command                                       | What it does                                                       |
| --------------------------------------------- | ------------------------------------------------------------------ |
| `pnpm build`                                  | Build everything (Turborepo, cached)                               |
| `pnpm lint` / `pnpm typecheck`                | ESLint (type-aware) and TypeScript across the repo                 |
| `pnpm test` / `pnpm test:cov`                 | Unit and component tests, with the 80% coverage gate               |
| `pnpm test:e2e`                               | Flow tests and the platform contract for all services              |
| `pnpm format`                                 | Prettier                                                           |
| `pnpm --filter @ryh/<name>-service dev`       | Run one service with reload                                        |
| `pnpm gen:service --docs-only`                | Regenerate service READMEs, gateway config, Helm values, event map |
| `python3 tools/generators/flows/flows.py`     | Regenerate flow docs and test suites                               |
| `pnpm infra:up` / `infra:down` / `infra:logs` | Local dependencies                                                 |

## Services

| Service                                                   | Port | Gateway prefix      | Phase | Health data |
| --------------------------------------------------------- | ---- | ------------------- | ----- | ----------- |
| [Identity & Access](apps/identity-service/README.md)      | 3001 | `/v1/auth`          | 0     | —           |
| [Client Profile](apps/client-profile-service/README.md)   | 3002 | `/v1/profiles`      | 1     | Yes         |
| [Assessment](apps/assessment-service/README.md)           | 3003 | `/v1/assessments`   | 1     | Yes         |
| [Catalogue & Pricing](apps/catalogue-service/README.md)   | 3004 | `/v1/catalogue`     | 1     | —           |
| [Orders & Checkout](apps/orders-service/README.md)        | 3005 | `/v1/orders`        | 1     | —           |
| [Payments](apps/payments-service/README.md)               | 3006 | `/v1/payments`      | 1     | —           |
| [Scheduling & Booking](apps/scheduling-service/README.md) | 3007 | `/v1/scheduling`    | 1     | —           |
| [Consultation](apps/consultation-service/README.md)       | 3008 | `/v1/consultations` | 1     | Yes         |
| [Real-time Video](apps/video-service/README.md)           | 3009 | `/v1/video`         | 1     | Yes         |
| [Media & Streaming](apps/media-service/README.md)         | 3010 | `/v1/media`         | 2     | —           |
| [Learning](apps/learning-service/README.md)               | 3011 | `/v1/learning`      | 2     | —           |
| [Health Tracking](apps/health-tracking-service/README.md) | 3012 | `/v1/tracking`      | 3     | Yes         |
| [AI](apps/ai-service/README.md)                           | 3013 | internal only       | 1     | Yes         |
| [Messaging](apps/messaging-service/README.md)             | 3014 | `/v1/messages`      | 2     | Yes         |
| [Notifications](apps/notifications-service/README.md)     | 3015 | `/v1/notifications` | 0     | —           |
| [Files & Documents](apps/files-service/README.md)         | 3016 | `/v1/files`         | 0     | —           |
| [Reviews & Feedback](apps/reviews-service/README.md)      | 3017 | `/v1/reviews`       | 2     | —           |
| [Reports & Analytics](apps/analytics-service/README.md)   | 3018 | `/v1/analytics`     | 3     | —           |
| [Audit](apps/audit-service/README.md)                     | 3019 | `/v1/audit`         | 0     | Yes         |

Every service README lists its endpoints (method, path, purpose, who may call it, whether it needs an `Idempotency-Key`), the events it publishes and consumes, and its configuration. The full catalogue: [docs/services](docs/services/README.md).

## Engineering rules

These are requirements, checked in review and, where possible, by CI.

1. **One service, one capability, one database.** No service reads another's tables. Data crosses boundaries through the owner's API or its events.
2. **Events through the outbox, consumed through the inbox.** State change and event commit together; redelivered events have no effect.
3. **Idempotent by default.** Every retried write and every webhook is safe to run twice ([register](docs/architecture/idempotency.md)).
4. **Deny by default.** Every route needs a valid token unless it is explicitly `@Public()`; permissions are checked in the service, not only at the gateway.
5. **Health data never leaves its service by accident.** Not in logs (redaction is automatic), events (IDs only), URLs, emails, SMS, push, analytics or error trackers.
6. **Contracts first.** Endpoints and events are defined in `services.json` and `@ryh/contracts` before they are built; breaking changes get a new version.
7. **Fail fast, degrade gracefully.** Invalid config stops the boot; provider outages never stop booking or payments; every outbound call has a timeout, retry policy and circuit breaker.
8. **Twelve-factor.** Config from the environment, logs to stdout, stateless processes, one image for every environment.
9. **Everything as code.** Infrastructure (Terraform), cluster state (Helm, Argo CD) and pipelines live here and change only by pull request.

## Testing

| Level             | Where                                                                                                    | Runs                                                |
| ----------------- | -------------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| Unit              | `src/**/*.spec.ts`                                                                                       | Every commit (pre-push) and PR                      |
| Component         | `apps/*/test/*.spec.ts` — boots the real app with production middleware and real RS256 tokens            | Every PR                                            |
| Flow (end to end) | `tests/e2e/src/flows/*` — one suite per user journey, [documented here](docs/flows/README.md)            | Every PR, against real Postgres, Redis and RabbitMQ |
| Platform contract | `tests/e2e/src/platform.e2e-spec.ts` — every service boots, probes, denies by default, publishes OpenAPI | Every PR                                            |
| Image             | Trivy scan and container smoke test per affected service                                                 | Every PR                                            |

Flow scenarios not yet built are `it.todo`, so the report always shows what is covered and what is left. Coverage gate: 80% lines, branches, functions and statements per package.

## CI/CD and environments

```mermaid
flowchart LR
    pr["Pull request"] --> ci["CI: conventions · format · lint · typecheck<br/>tests + coverage · build · flow tests<br/>audit · secret scan · CodeQL<br/>image build + Trivy + smoke test"]
    ci --> merge["Squash merge to main"]
    merge --> publish["Build once per affected service<br/>push · SBOM · sign"]
    publish --> dev["dev<br/>auto"]
    dev --> staging["staging<br/>auto after smoke test"]
    staging --> approval{"2 approvals"}
    approval --> prod["production"]
```

The same signed image (tagged with the git SHA) moves through every environment. CD changes only image tags in `infra/k8s/values/<env>/`; Argo CD syncs the cluster. **Rollback** is reverting that commit. Details: [CI/CD](docs/devops/ci-cd.md).

## Documentation map

| Topic                            | Document                                                                 |
| -------------------------------- | ------------------------------------------------------------------------ |
| System overview and deployment   | [docs/architecture/overview.md](docs/architecture/overview.md)           |
| Sync calls, events, sagas        | [docs/architecture/communication.md](docs/architecture/communication.md) |
| Event map and catalogue          | [docs/architecture/events.md](docs/architecture/events.md)               |
| Idempotency                      | [docs/architecture/idempotency.md](docs/architecture/idempotency.md)     |
| Roles and permissions            | [docs/architecture/permissions.md](docs/architecture/permissions.md)     |
| Security and health-data privacy | [docs/architecture/security.md](docs/architecture/security.md)           |
| API conventions and errors       | [docs/api/conventions.md](docs/api/conventions.md)                       |
| Every service and endpoint       | [docs/services/README.md](docs/services/README.md)                       |
| Every user journey               | [docs/flows/README.md](docs/flows/README.md)                             |
| Decisions (ADRs)                 | [docs/adr/](docs/adr/README.md)                                          |
| CI/CD                            | [docs/devops/ci-cd.md](docs/devops/ci-cd.md)                             |
| Runbooks                         | [docs/runbooks/](docs/runbooks/README.md)                                |

## Contributing

Read [CONTRIBUTING.md](CONTRIBUTING.md): branch naming, Conventional Commits, the pull request checklist and the definition of done. Security issues: [SECURITY.md](SECURITY.md).
