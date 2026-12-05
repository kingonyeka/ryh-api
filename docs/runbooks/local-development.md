# Local development

```bash
corepack enable && pnpm install
pnpm setup:env                              # .env + apps/<service>/.env (never overwrites)
pnpm infra:up                               # dependencies in Docker
pnpm build
pnpm --filter @ryh/identity-service dev     # one service with reload
```

Each service's `dev` script loads env files with Node's `--env-file-if-exists`: first the root `.env`, then
`apps/<service>/.env`, which overrides it. Use the per-service file for that service's own `DATABASE_URL`
(`postgres://<db>:<db>_local_only@localhost:5432/<db>`, matching `infra/docker/postgres/init.sql`).
Variables already set in your shell win over both files. Both files are git-ignored.

| Problem                                    | Fix                                                                                                     |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------- |
| Service exits with `Invalid configuration` | The message lists every missing or invalid key; set them in `.env`                                      |
| `/health/ready` is 503                     | The body names the failing dependency; check `pnpm infra:logs`                                          |
| `401 unauthenticated` everywhere           | Get a token from Identity (or use `@ryh/testing` tokens in tests)                                       |
| Port in use                                | Each service has a fixed port (see README); stop the other process                                      |
| Emails not arriving                        | They go to Mailpit: http://localhost:8025                                                               |
| Commit rejected                            | Follow `<type>(<scope>): <subject>`; see CONTRIBUTING                                                   |
| Reset local data                           | `pnpm infra:down && docker volume rm ryh_postgres-data ryh_redis-data ryh_rabbitmq-data ryh_minio-data` |

Trace a request: copy `x-request-id` from the response and search the logs for it; every service logs it as `correlationId`.
