# Kubernetes

Every microservice is deployed with the same chart, [`charts/ryh-service`](charts/ryh-service), one Helm release per service per environment. Argo CD watches `infra/k8s/values/<environment>/` and syncs; CD only changes the image tag.

| Environment | Namespace    | Sync                                                | Data             |
| ----------- | ------------ | --------------------------------------------------- | ---------------- |
| dev         | `dev`        | Automatic on merge to `main`                        | Fake data        |
| staging     | `staging`    | Automatic after dev smoke tests pass                | Fake data only   |
| production  | `production` | Manual approval (GitHub environment, two reviewers) | Real client data |

What the chart enforces for every service:

- **Zero-downtime rollouts**: `maxUnavailable: 0`, readiness gates traffic, `preStop` drains connections.
- **Probes**: startup and liveness on `/health/live`, readiness on `/health/ready`.
- **Hardening**: non-root, read-only root filesystem, all capabilities dropped, seccomp `RuntimeDefault`, no service-account token.
- **Resilience**: HPA (2–8 replicas on CPU), PodDisruptionBudget, spread across zones.
- **Zero trust**: NetworkPolicy denies ingress except from the gateway, listed services and monitoring.
- **Secrets**: pulled from the cloud secret manager by External Secrets Operator; never in values files or images.

Render a service locally:

```bash
helm template identity infra/k8s/charts/ryh-service \
  --set service.name=identity --set service.port=3001 --set image.tag=$(git rev-parse --short HEAD)
```

Roll back: `argocd app rollback <service>-<environment>` or revert the image-tag commit; both restore the previous immutable image within minutes.
