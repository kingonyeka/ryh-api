# Architecture decision records

Short records of decisions that are expensive to change. Add one when you make such a decision; never edit an accepted one, supersede it.

| #                                            | Decision                                                        | Status   |
| -------------------------------------------- | --------------------------------------------------------------- | -------- |
| [0001](0001-separate-microservices.md)       | Separate microservices behind an API gateway                    | Accepted |
| [0002](0002-database-per-service.md)         | One PostgreSQL database per service                             | Proposed |
| [0003](0003-nestjs-typescript.md)            | TypeScript on Node.js 22 with NestJS                            | Proposed |
| [0004](0004-events-outbox-rabbitmq.md)       | Events via transactional outbox on RabbitMQ                     | Proposed |
| [0005](0005-passwordless-patient-sign-in.md) | Passwordless patient sign-in                                    | Accepted |
| [0006](0006-monorepo-generated-docs.md)      | Monorepo with a manifest that generates code skeletons and docs | Accepted |
| [0007](0007-digitalocean-hosting.md)         | DigitalOcean for launch, portable to AWS                        | Proposed |

Template: copy `0000-template.md`.
