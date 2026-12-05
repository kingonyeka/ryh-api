# 0006. Monorepo with a manifest that generates code skeletons and docs

Status: Accepted

## Context

19 services must stay uniform, and documentation drifts when it is written by hand.

## Decision

One pnpm/Turborepo monorepo. `tools/generators/service/services.json` describes every service; the generator creates skeletons once and always regenerates READMEs, gateway config, compose and Helm values. Flows are generated from `tools/generators/flows/flows.py` into docs and test suites.

## Consequences

Shared code changes in one PR; docs match the manifest. Each service still builds its own image and deploys alone.
