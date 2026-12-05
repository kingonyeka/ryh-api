# Incident

## Severity

| Level | Example                                                    | Response                                              |
| ----- | ---------------------------------------------------------- | ----------------------------------------------------- |
| S1    | Payments or bookings failing, health data possibly exposed | Page on-call now; incident lead; updates every 30 min |
| S2    | One flow broken (reports not generating)                   | On-call within 30 min                                 |
| S3    | Degraded, workaround exists                                | Next business day                                     |

## Steps

1. **Declare**: open an incident channel, name an incident lead, note the start time.
2. **Stabilise**: roll back (see deploy-and-rollback), switch off a feature flag, or block a route at the gateway.
3. **Diagnose**: dashboards → logs by `correlationId` → traces. Check dead-letter queues and provider status pages (Stripe, Daily, Twilio, Resend).
4. **If health data may be exposed**: revoke affected keys and sessions, preserve logs and the audit trail, inform Kaltech's privacy lead at once. Notification duties under the FTC Health Breach Notification Rule and Texas law are time-limited; Kaltech's counsel decides and sends them.
5. **Recover**: replay dead-lettered events after the fix (consumers are idempotent).
6. **Review**: blameless post-incident review within 5 business days, with actions tracked as issues.
