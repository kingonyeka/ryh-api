# Security policy

## Reporting a vulnerability

Email **security@reclaimyourhealth.com** with a description, steps to reproduce and the impact you expect. Do not open a public issue, and do not include real client data. We acknowledge reports within 2 business days and agree a fix timeline with you.

## What we protect

The platform holds consultation recordings, transcripts, assessments, reports, weight logs and lab results. The controls are described in [docs/architecture/security.md](docs/architecture/security.md); the essentials:

- Deny-by-default authentication on every route; permissions checked inside each service.
- RS256 access tokens (15 minutes), rotating refresh tokens, passwordless patient sign-in, invite-only staff sign-in with lockout.
- TLS everywhere, mutual TLS between services, encryption at rest, application-level encryption for health-data fields.
- Health data never in logs (automatic redaction), events, URLs, notifications, analytics or error trackers.
- Append-only audit log of every access to health data and every privileged action.
- Dependency audit, secret scanning, CodeQL, container and infrastructure scanning on every pull request.

## Supported versions

Only the version running in production (the head of `main`) receives security fixes.
