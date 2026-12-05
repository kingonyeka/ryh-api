# 0007. DigitalOcean for launch, portable to AWS

Status: Proposed

## Context

AWS was ruled out on price for now; the team is small.

## Decision

DigitalOcean (DOKS, managed PostgreSQL and Valkey, Spaces) via Terraform; everything containerised and Helm-deployed.

## Consequences

Low, predictable cost and little operations work. Fewer managed services (we run RabbitMQ ourselves). Moving cloud means a new Terraform module, not code changes.
