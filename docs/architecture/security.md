# Security and health-data privacy

RYH handles consultation recordings, transcripts, assessments, reports, weight logs and lab results. Controls are layered so that a failure of one does not expose health data. Applicable rules (confirmed by Kaltech's counsel): the FTC Health Breach Notification Rule, the FTC Act (privacy claims and online tracking), the Texas Medical Records Privacy Act (HB 300), and GDPR or Nigeria's NDPA for clients outside the US.

```mermaid
flowchart LR
    u["Client"] -- "TLS 1.2+" --> cf["Cloudflare WAF, DDoS, bot rules"]
    cf --> kong["Kong: rate limits, size limits, CORS, headers"]
    kong -- "mTLS" --> svc["Service: token, kind, permission,<br/>record-level checks, DTO validation"]
    svc -- "private VPC + firewall" --> db[("Encrypted database<br/>+ app-level field encryption")]
    svc --> logs["Logs: automatic redaction"]
    svc --> audit["Audit: append-only"]
```

| Area              | Control                                                                                                                                         | Where                                 |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- |
| Patient sign-in   | Email link (15 min, single use, hashed) + 6-digit SMS code; optional Argon2id password                                                          | Identity                              |
| Staff sign-in     | Invite-only, email code, lockout after 5 wrong codes, MFA recommended                                                                           | Identity                              |
| Tokens            | RS256 access tokens (15 min), rotating refresh tokens (reuse revokes the session), HttpOnly Secure SameSite cookies, JWKS rotated every 90 days | Identity, `@ryh/auth`                 |
| Authorisation     | Deny by default; kinds and permissions per route; record-level scoping in each service                                                          | `@ryh/auth`, services                 |
| Input             | DTO validation with whitelist and forbid-unknown; parameterised queries only                                                                    | All services                          |
| Abuse             | Rate limits per IP at the gateway and per email/phone on sign-in routes; request size limits                                                    | Kong, Identity                        |
| Transport         | TLS at the edge, mutual TLS between services, HSTS                                                                                              | Cloudflare, Linkerd, Kong             |
| At rest           | Managed database and storage encryption; envelope encryption of health-data columns with keys from the key manager                              | Terraform, services                   |
| Files             | Pre-signed uploads with type and size limits, malware scan before access, 15-minute signed downloads, private buckets                           | Files                                 |
| Webhooks          | Provider signature and timestamp checked (5-minute tolerance), event ID deduplicated                                                            | Payments, Video, Media, Notifications |
| Logs              | JSON logs with redaction of credentials, contact details and health fields; bodies never logged                                                 | `@ryh/logger`                         |
| Events            | IDs only, unless the consumer is a health-data service                                                                                          | `@ryh/messaging`                      |
| Notifications     | No health detail in email, SMS or push text                                                                                                     | Notifications                         |
| Analytics and ads | Public pages only; server-side purchase events with hashed email; no pixels or session replay where health data shows                           | Analytics, frontend                   |
| Containers        | Non-root, read-only filesystem, no capabilities, seccomp, signed images, Trivy scans                                                            | Dockerfile, Helm, CI                  |
| Network           | Deny-by-default network policies; databases reachable only from the cluster                                                                     | Helm, Terraform                       |
| Secrets           | Secret manager → External Secrets; never in code, images or values; secret scanning in CI                                                       | Infra, CI                             |
| Supply chain      | Lockfile, dependency audit, Dependabot, dependency review, CodeQL, SBOM, provenance                                                             | CI                                    |
| Audit             | Append-only record of health-data access, approvals, role changes, refunds, exports; retained ≥ 6 years                                         | Audit                                 |

## Breach response

1. Contain (revoke keys or sessions, block the route at the gateway).
2. Assess what data and how many people, using the audit log.
3. Notify as the FTC rule and Texas law require (timelines in the incident runbook), coordinated by Kaltech.
4. Fix, then write a blameless post-incident review.

See [runbooks/incident.md](../runbooks/incident.md).
