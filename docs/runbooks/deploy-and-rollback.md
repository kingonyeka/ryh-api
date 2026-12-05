# Deploy and rollback

## Deploy

1. Merge the PR (CI green, approvals in).
2. CD builds, signs and pushes images for affected services, then promotes to **dev** automatically.
3. After dev smoke tests pass, it promotes to **staging**.
4. A release owner checks staging and approves the **production** environment in GitHub (two reviewers).
5. Watch the Grafana service dashboard (error rate, p95 latency) for 15 minutes.

Database migrations run as a job before the new version starts and must be backward compatible (expand, then contract), so the old and new versions can run side by side.

## Rollback

```bash
# Option 1 — preferred: revert the promotion commit; Argo CD redeploys the previous image
git revert <sha-of-"ci(cd): promote … to production"> && git push

# Option 2 — immediate: Argo CD history
argocd app history <service>-production
argocd app rollback <service>-production <revision>
```

Rollback is safe because images are immutable and migrations are backward compatible. If a migration must be undone, ship a new forward migration; never edit applied ones.

## Feature flags

Prefer turning a feature off over rolling back when the problem is isolated to new behaviour.
