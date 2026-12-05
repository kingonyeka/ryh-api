# 0003. TypeScript on Node.js 22 with NestJS

Status: Proposed

## Context

The team works in TypeScript and Node; the DevOps board names Express.

## Decision

NestJS 11 on its Express adapter, strict TypeScript, class-validator DTOs, Swagger.

## Consequences

Express compatibility with structure: modules, DI, guards, interceptors. Decorator metadata requires TypeScript emit (no esbuild-only tooling).
