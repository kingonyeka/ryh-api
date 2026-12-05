# 0004. Events via transactional outbox on RabbitMQ

Status: Proposed

## Context

Services must react to each other's changes without losing or duplicating work.

## Decision

Publish through a transactional outbox to RabbitMQ (quorum queues); consume through an inbox with unique event IDs; dead-letter after 5 attempts.

## Consequences

No lost events and exactly-once effects. Kafka or NATS JetStream remain options if replay or volume needs grow.
