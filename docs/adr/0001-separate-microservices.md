# 0001. Separate microservices behind an API gateway

Status: Accepted (27 Nov 2026)

## Context

The platform spans consultations, payments, learning, video and tracking, built by several people and scaled unevenly (video and payments peak at different times). Management approved a microservice build.

## Decision

Build 19 separate microservices, each owning one capability, deployed and scaled on its own, reached only through a Kong API gateway.

## Consequences

Independent releases, scaling and failure isolation; clearer ownership. In exchange: more moving parts, eventual consistency, and the need for strong shared tooling (one generator, one chart, shared libraries) to keep services uniform.
