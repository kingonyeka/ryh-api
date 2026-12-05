# 0002. One PostgreSQL database per service

Status: Proposed — awaiting PM confirmation

## Context

Shared databases couple services through their schemas, which defeats independent deployment.

## Decision

Each service has its own database and login on one managed PostgreSQL cluster; no service reads another's tables. Databases can move to their own servers later without code changes.

## Consequences

Strong boundaries and safe migrations. Cross-service queries become events and read models; consistency uses outbox, inbox and sagas.
