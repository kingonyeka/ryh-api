# CI/CD

```mermaid
flowchart TB
    subgraph PR["Every pull request (.github/workflows/ci.yml)"]
        direction LR
        c1["Commit + PR title<br/>conventions"] --> c2["Format · lint ·<br/>typecheck"] --> c3["Unit + component tests<br/>80% coverage gate"] --> c4["Build"]
        c4 --> c5["Flow tests vs real<br/>Postgres, Redis, RabbitMQ"]
        c4 --> c6["Affected services:<br/>image build · Trivy · smoke test"]
        s1["pnpm audit · gitleaks ·<br/>dependency review"]
        s2["CodeQL"]
    end
    PR --> merge["Squash merge to main"]
    subgraph CD["main (.github/workflows/cd.yml)"]
        direction LR
        p1["Build once per affected service<br/>push to registry · SBOM · provenance"] --> p2["cosign sign"]
        p2 --> d1["dev: commit image tag"] --> d2["staging: commit image tag<br/>after dev smoke test"] --> gate{"production approval<br/>(2 reviewers)"} --> d3["production: commit image tag"]
    end
    merge --> CD
    d1 & d2 & d3 --> argo["Argo CD syncs the cluster"]
```

## Principles

- **Build once, promote the same artifact.** The image tagged with the git SHA in dev is the one that reaches production.
- **Only affected services build and deploy** (`tools/ci/affected-services.mjs`); a change in `packages/` rebuilds all.
- **GitOps.** CD never runs `kubectl`; it commits image tags to `infra/k8s/values/<env>/` and Argo CD reconciles.
- **Gates, not hope.** Coverage, vulnerabilities (high/critical), secrets, image scan and smoke tests all block.
- **Fast rollback.** Revert the tag commit, or `argocd app rollback <service>-<env>`; the previous image is still in the registry.
- **Infrastructure changes** go through `terraform.yml`: plan on the PR, apply on `main` behind the environment's approval.

## Repository settings to enable on GitHub

- Branch protection on `main`: PRs only, required checks (`quality`, `e2e`, `security`, `conventions`, `analyze`), CODEOWNERS review, linear history, squash merge only.
- Environments `dev`, `staging`, `production`; `production` with two required reviewers and `vars.GATEWAY_URL` per environment.
- Secrets: `DIGITALOCEAN_TOKEN`, `SPACES_ACCESS_KEY_ID`, `SPACES_SECRET_ACCESS_KEY`.
- Dependabot alerts and secret scanning on.
