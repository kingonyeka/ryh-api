# Monitoring: errors, logs, metrics, traces, uptime and product analytics

Every service sends what it is doing to three places. Each part turns on only when its settings
are present, so nothing changes until you add them. A wrong setting turns off only its own part:
monitoring never stops a service from starting.

| What                  | Where it goes    | What you get                                                               |
| --------------------- | ---------------- | -------------------------------------------------------------------------- |
| **Errors**            | Sentry           | An email for each new bug, with the stack trace, the service and the trace |
| **Logs**              | Grafana Cloud    | Every service's log lines in one place, searchable by trace or request ID  |
| **Metrics**           | Grafana Cloud    | Requests, errors, speed, events, queues, Node.js health: the dashboard     |
| **Traces**            | Grafana Cloud    | One request followed through Kong → a service → RabbitMQ → the next one    |
| **Uptime and alerts** | Grafana Cloud    | A check every few minutes from outside, and alerts by email                |
| **Queue monitoring**  | Grafana + a tool | Queue sizes and dead letters on the dashboard; `pnpm events:dead` to fix   |
| **Product analytics** | PostHog          | Sign-ups, orders, bookings, videos unlocked: funnels and trends            |

## 1. Accounts to create (3), and the keys you'll copy

All three have free plans that are enough for staging. Use the same email for all of them.

| Platform          | Sign up at                          | What you copy                                                                | Secret?                       |
| ----------------- | ----------------------------------- | ---------------------------------------------------------------------------- | ----------------------------- |
| **Grafana Cloud** | grafana.com → _Create free account_ | `OTEL_EXPORTER_OTLP_ENDPOINT` and `OTEL_EXPORTER_OTLP_HEADERS`               | The headers value, yes        |
| **Sentry**        | sentry.io → _Get started_           | The project's **DSN** → `SENTRY_DSN`                                         | Treat as secret               |
| **PostHog**       | posthog.com → _Get started_         | The **Project API key** (`phc_…`) → `POSTHOG_API_KEY`, and the region's host | No (the frontend uses it too) |

Never paste these values in chat or commit them. They go in Render's dashboard (step 3) and in
your own `.env` only if you want to send local data.

### 1a. Grafana Cloud (logs, metrics, traces, uptime, alerts)

1. Create the account. When asked for a **stack** name and region, pick a region close to the
   servers (Render runs ours in Frankfurt, so an EU region).
2. Open your stack (**Launch**), then **Connections → Add new connection**, search
   **OpenTelemetry** and open **OpenTelemetry (OTLP)**.
3. **Create a new token** (name it `ryh-render`). Grafana then shows an _Environment variables_
   block. Copy two values from it:
   - `OTEL_EXPORTER_OTLP_ENDPOINT`, like `https://otlp-gateway-prod-eu-west-2.grafana.net/otlp`
   - `OTEL_EXPORTER_OTLP_HEADERS`, like `Authorization=Basic MTIzND…` (the secret part)

   Copy the headers value exactly as shown, including `Authorization=`.

### 1b. Sentry (errors)

1. Create the account and an organization (e.g. `reclaim-your-health`).
2. **Create project** → platform **Node.js** (or Express) → name it `ryh-api`. One project for
   all services: every error is tagged with its service.
3. Copy the **DSN** it shows (later: _Settings → Projects → ryh-api → Client Keys (DSN)_).
4. Alerts: Sentry emails you about each new issue by default. Keep that.

### 1c. PostHog (product analytics)

1. Create the account and choose the **EU** cloud (it keeps data in the EU).
2. Copy the **Project API key** (`phc_…`) from _Settings → Project_.
3. The host for the EU cloud is `https://eu.i.posthog.com` (already set in `render.yaml`). If
   you chose the US cloud, use `https://us.i.posthog.com` instead.

The frontend (ryh-client) will use the same project and key for page views and clicks.

## 2. Merge this change

After the merge, Render creates a `ryh-observability` environment group (`DEPLOY_ENV=staging`,
the protocol and PostHog's host) and adds empty settings to each service. Until you fill them
in, nothing is sent and everything works as before.

## 3. Add the keys on Render

Open each service in the Render dashboard → **Environment** → fill in the values → **Save,
rebuild and deploy**. The same value goes in every service:

| Setting                       | identity | consultation | video | coaching | commerce | comms | gateway |
| ----------------------------- | :------: | :----------: | :---: | :------: | :------: | :---: | :-----: |
| `OTEL_EXPORTER_OTLP_ENDPOINT` |    ✓     |      ✓       |   ✓   |    ✓     |    ✓     |   ✓   |    ✓    |
| `OTEL_EXPORTER_OTLP_HEADERS`  |    ✓     |      ✓       |   ✓   |    ✓     |    ✓     |   ✓   |    ✓    |
| `SENTRY_DSN`                  |    ✓     |      ✓       |   ✓   |    ✓     |    ✓     |   ✓   |         |
| `POSTHOG_API_KEY`             |    ✓     |      ✓       |   ✓   |    ✓     |    ✓     |       |         |

Each service prints one line when it starts. Check it in the service's **Logs**:

```json
{ "msg": "Monitoring", "telemetry": true, "errors": true, "analytics": true }
```

`false` means that part's setting is missing; a `Monitoring setting ignored: …` line says
which value is wrong.

Then make a few requests (open the app, sign in). Within a minute:

- **Grafana → Explore → Tempo** (traces), **Loki** (logs) and **Prometheus** (metrics, search
  `http_server_request_duration`) show data for `service_name` identity, comms, …
- **Grafana → Application Observability** lists the services with their request rate, errors
  and speed (it builds this from the traces by itself).

## 4. Import the dashboard

Grafana → **Dashboards → New → Import** → upload
[`infra/grafana/ryh-api-dashboard.json`](../infra/grafana/ryh-api-dashboard.json) → pick your
Prometheus data source (`grafanacloud-…-prom`) → **Import**. Choose the environment
(`ryh-staging`) at the top.

| Section                | What it shows                                                                   |
| ---------------------- | ------------------------------------------------------------------------------- |
| Is it up and fast?     | Requests per second, server errors (%), p95 response time, dead letters waiting |
| Slowest routes, errors | The 15 slowest routes, and the routes with the most 5xx                         |
| Events                 | Events handled (ok, retry, dead), queue sizes, outbox backlog, time per event   |
| Outside services       | Calls to Stripe, Paystack, Vimeo, Daily, Anthropic, email: speed and failures   |
| Node.js health         | Event loop delay and memory, per service                                        |

If a panel says _No data_ while others work: Explore → Prometheus → type `ryh_` or `http_` to
see the exact metric names Grafana stored, and adjust that panel's query.

## 5. Alerts (Grafana)

**Alerting → Contact points**: add your email (and later Slack). Then **Alerting → Alert
rules → New alert rule** for each row below: paste the query, set the condition and the
"pending period", and save them in a folder `RYH` with an evaluation group `every-1m`.

| Alert              | Query (Prometheus)                                                                                                                                                            | Fire when | For    |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- | ------ |
| Server errors      | `sum by (job) (rate(http_server_request_duration_seconds_count{http_response_status_code=~"5.."}[5m])) / sum by (job) (rate(http_server_request_duration_seconds_count[5m]))` | > 0.05    | 5 min  |
| Slow responses     | `histogram_quantile(0.95, sum by (job, le) (rate(http_server_request_duration_seconds_bucket[5m])))`                                                                          | > 2 (s)   | 10 min |
| Dead letters       | `max by (queue) (ryh_queue_messages{role="dead"})`                                                                                                                            | > 0       | 5 min  |
| Queue not draining | `max by (queue) (ryh_queue_messages{role="main"})`                                                                                                                            | > 100     | 10 min |
| Outbox stuck       | `max by (job) (ryh_outbox_oldest_age_seconds)`                                                                                                                                | > 300 (s) | 10 min |
| A provider failing | `sum by (server_address) (rate(http_client_request_duration_seconds_count{http_response_status_code=~"5.."}[5m]))`                                                            | > 0.1     | 10 min |

Sentry already emails each new error. In Sentry you can also add _Alerts → Create alert →
Issues_ "when an issue is seen more than 10 times in 1 hour".

## 6. Uptime checks

Grafana → **Testing & synthetics → Synthetics → Add new check → HTTP**:

- `https://ryh-gateway.onrender.com/v1/assessment/questions` (through Kong to consultation)
- `https://ryh-<service>.onrender.com/health/ready` for each service (database and RabbitMQ)

Expect status 200, every 5 minutes, from 2 locations (e.g. Frankfurt and London), and turn on
the check's alert.

> **Render's free plan:** free services sleep after 15 minutes without traffic, and the free
> hours are shared by all services. A check that wakes them every few minutes keeps them
> awake and uses up those hours, after which Render suspends them. Create the checks now but
> keep them **paused** until the services are on a paid plan (or production).

## 7. Day to day

**A user reports an error.** Every response carries `X-Trace-Id`, and error responses include
`"traceId"` in the body. With that ID: Grafana → Explore → Tempo → paste it, and see every step
the request took (Kong, the service, its database queries, the event it published, the
service that handled the event, calls to Vimeo or Stripe). In Loki, `{service_name="comms"} |
json | trace_id="<id>"` shows that request's log lines.

**Sentry emails an error.** The issue shows the service (`service` tag), the stack trace and
`trace_id`. Paste the trace ID into Tempo to see what led to it.

**Dead letters (the dashboard shows more than 0).** An event failed 5 times, 30 seconds apart.

```bash
pnpm events:dead list                       # how many, per service
pnpm events:dead list comms.events          # which events, and why they failed
# fix the cause (a bug, a missing setting, a provider outage), then:
pnpm events:dead replay comms.events        # all of them, for another 5 tries
pnpm events:dead replay comms.events <id>   # or only some
pnpm events:dead discard comms.events <id>  # only for events that can never succeed
```

These use `RABBITMQ_URL` from `.env`. For staging, put the CloudAMQP URL in front of the
command (PowerShell: `$env:RABBITMQ_URL="amqps://…"; pnpm events:dead list`; Git Bash:
`RABBITMQ_URL=amqps://… pnpm events:dead list`). CloudAMQP's own console (_RabbitMQ Manager_)
shows the same queues.

**Outbox stuck.** A service can't reach RabbitMQ: check `RABBITMQ_URL` and CloudAMQP's status.
Events wait safely in the service's database and are sent once it's back.

**Product analytics.** PostHog → _Product analytics → New insight_: e.g. a funnel
`assessment_submitted → consultation_booked → order_confirmed`. Events sent by the backend:

| Event                                            | When                                    | Properties                                                                               |
| ------------------------------------------------ | --------------------------------------- | ---------------------------------------------------------------------------------------- |
| `user_signed_up`                                 | An account is created                   | —                                                                                        |
| `guest_account_created`                          | A guest who paid gets an account        | —                                                                                        |
| `assessment_submitted`                           | The online assessment is submitted      | `assessmentId` (never answers, scores or levels)                                         |
| `assessment_completed`                           | Dr. Dieter completes the full profile   | `assessmentId`                                                                           |
| `consultation_booked`                            | A consultation is paid and confirmed    | `bookingId`, `visitType`, `minutes`, `guest`, `currency`                                 |
| `consultation_rescheduled`                       | Moved to another time                   | the same, `rescheduledBy`                                                                |
| `consultation_cancelled`                         | Cancelled                               | the same, `reason`, `cancelledBy`, `refund`                                              |
| `consultation_attended` / `_no_show` / `_missed` | After the visit                         | `bookingId`, `visitType`                                                                 |
| `report_published`                               | Dr. Dieter publishes the report         | `reportId` (never its contents)                                                          |
| `order_confirmed`                                | First payment of an order               | `orderId`, `currency`, `country`, `total`, `paymentPlan`, `installmentCount`, `products` |
| `order_paid_in_full`                             | Last payment                            | the same                                                                                 |
| `order_refunded`                                 | Refunded in full                        | the same                                                                                 |
| `payment_failed`                                 | A payment failed                        | `orderId`, `currency`, `country`, `paymentPlan`                                          |
| `video_unlocked`                                 | Access to a premium video               | `videoId`, `slug`, `source`                                                              |
| `video_completed`                                | Watched to 90%                          | `videoId`, `slug`                                                                        |
| `coaching_enrolled`                              | A place in a 12-week cohort             | `enrolmentId`, `cohortId`, `cohortName`                                                  |
| `coaching_paused` / `_resumed` / `_left`         | Instalment overdue / paid / place ended | `enrolmentId`, `cohortId` (`status` for left)                                            |
| `coaching_assignment_reviewed`                   | Dr. Dieter gave feedback                | `week`                                                                                   |

People are known by their account ID only. Guests are counted without a person profile.

## 8. What is never sent

- **Sentry**: only the error, its message, the service and IDs (request, event, trace). No
  request bodies, headers, cookies, IP addresses, local variables or user details.
- **Logs**: the same lines as Render's logs, with passwords, tokens, codes, cookies, Kong's
  `X-Gateway-Secret` and guests' `X-*-Token` headers replaced by `[redacted]`.
- **Traces**: no request bodies; the private calendar link and search terms (`q=`, `email=`,
  `token=`, `code=` …) are replaced by `[redacted]`. Database queries are recorded without
  their values.
- **PostHog**: only the properties listed above. No names, emails, phone numbers, addresses,
  assessment answers, scores or report contents.

## 9. Try it on your machine

A small stand-in for Grafana, Sentry and PostHog runs locally and keeps everything in memory:

```bash
pnpm otel:sink        # another terminal: listens on http://localhost:4318
```

Add these to `.env`, then restart the services (`pnpm dev`):

```bash
OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318
OTEL_EXPORTER_OTLP_PROTOCOL=http/json
OTEL_METRIC_EXPORT_INTERVAL=5000
OTEL_BSP_SCHEDULE_DELAY=1000
SENTRY_DSN=http://local@localhost:4318/1
POSTHOG_API_KEY=phc_local
POSTHOG_HOST=http://localhost:4318
# Kong's spans too (optional): then pnpm infra:up to rebuild Kong
KONG_OTEL_ENDPOINT=http://host.docker.internal:4318
```

Then `bash scripts/e2e/30-observability.sh` checks it end to end. You can also look yourself:
`http://localhost:4318/traces/<X-Trace-Id>`, `/logs?traceId=…`, `/metrics`, `/errors`,
`/analytics`.

To see real dashboards locally instead, Grafana's all-in-one image works with the same
settings (use `http/protobuf`): `docker run -p 3300:3000 -p 4318:4318 grafana/otel-lgtm`, then
open http://localhost:3300.

## 10. Settings

| Setting                       | Default                    | What it does                                                                                            |
| ----------------------------- | -------------------------- | ------------------------------------------------------------------------------------------------------- |
| `DEPLOY_ENV`                  | `local`                    | `local`, `staging` or `production`: on every error, trace, log and metric (`job="ryh-<env>/<service>"`) |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | (off)                      | Where traces, metrics and logs go                                                                       |
| `OTEL_EXPORTER_OTLP_HEADERS`  | —                          | Its authorization (secret)                                                                              |
| `OTEL_EXPORTER_OTLP_PROTOCOL` | `http/protobuf`            | `http/json` for the local sink                                                                          |
| `OTEL_TRACES_SAMPLE_RATE`     | `1`                        | Share of requests traced (0–1). Lower it if traffic grows past the free plan                            |
| `OTEL_METRIC_EXPORT_INTERVAL` | `60000`                    | How often metrics are sent (ms)                                                                         |
| `OTEL_LOGS_ENABLED`           | `true`                     | `false` keeps logs out of Grafana (they stay on Render)                                                 |
| `SENTRY_DSN`                  | (off)                      | Where errors go                                                                                         |
| `POSTHOG_API_KEY`             | (off)                      | Product analytics project                                                                               |
| `POSTHOG_HOST`                | `https://eu.i.posthog.com` | The project's region                                                                                    |

## How it is built

- `packages/observability` starts everything. Each service's `src/instrument.ts` calls it, and
  `main.ts` imports that file first, so Express, Postgres (pg), fetch and pino are instrumented
  as they load.
- **Traces** use OpenTelemetry. Kong starts the trace (its `opentelemetry` plugin, added by
  `apps/gateway/docker-entrypoint.sh` when `OTEL_EXPORTER_OTLP_ENDPOINT` is set) and passes it
  on as a W3C `traceparent` header. An event saved in the outbox keeps the request's trace; the
  relay publishes it with a `publish <type>` span and the consumer handles it in a
  `process <type>` span, so the trace continues in the next service (`packages/events`).
- **Errors**: every `logger.error(...)` also goes to Sentry (`@ryh/logger` hands it to the
  reporter `@ryh/observability` installs).
- **Metrics**: requests (`http.server.request.duration`), calls out
  (`http.client.request.duration`), events (`ryh.events.published`, `ryh.events.processed`,
  `ryh.events.processing.duration`), queues (`ryh.queue.messages`), outbox
  (`ryh.outbox.pending`, `ryh.outbox.oldest_age`) and Node.js (`nodejs.eventloop.*`, `v8js.*`).
- **Product events** come from the events services already publish: the outbox relay hands
  each published event to PostHog through a list of allowed events and properties
  (`packages/observability/src/analytics.ts`).
