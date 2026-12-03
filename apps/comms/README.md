# comms service

Sends **every notification** on the platform: email, SMS and the in-app bell, for every
service. Other services never send messages themselves; they publish an event, and comms
decides who gets what, on which channel, and when.

|               |                                                                    |
| ------------- | ------------------------------------------------------------------ |
| Package       | `@ryh/comms`                                                       |
| Port          | **3005**                                                           |
| Database      | `comms` (login `comms_svc`)                                        |
| Queue         | `comms.events` (+ `.retry`, `.dead`) on the `ryh.events` exchange  |
| Gateway paths | `/v1/notifications/*` (the bell)                                   |
| Providers     | Email: Mailpit locally, Resend on staging, SendGrid in production. |
|               | SMS: logs locally and on staging, Twilio in production.            |

## Run it

```powershell
pnpm infra:up                         # Postgres, RabbitMQ, Mailpit, Kong
pnpm --filter @ryh/comms db:migrate
pnpm --filter @ryh/comms dev          # http://localhost:3005/health/ready
pnpm --filter @ryh/identity dev       # with RABBITMQ_URL set, identity publishes its events
```

Sign up in the app: the code email appears in Mailpit (<http://localhost:8025>) and the SMS in
the comms terminal.

## Layout

```
src/
  catalog/              what each notification says, and who gets it
    types.ts              NotificationDefinition
    identity.ts           sign-up code, welcome, links, password and contact changes
    staff.ts              admin-app emails: staff invite, reset link, password changed, 2FA reset
    commerce.ts           receipt, payment failed, installment due / overdue, refund issued
    templates/layout.ts   the email layout (HTML + plain text)
    index.ts              the catalog, and the event types comms listens to
  channels/             SMTP (Mailpit), Resend, SendGrid, Twilio, log
  modules/
    intake/             event → settings, quiet hours → deliveries + inbox (idempotent)
    dispatch/           sends deliveries, retries 30 s / 1 / 2 / 4 min, then failed
    inbox/              GET /v1/notifications, mark read, mark all read
  db/schema.ts          contacts, notification_settings, processed_events, deliveries, notifications
```

## Adding notifications for a new service

1. The service publishes an event through its outbox, with a `userId`.
2. Add a file in `src/catalog/` (e.g. `consultation.ts`) with one `defineNotification` per event:
   category (a row of the Notifications tab, or `null` for account/security messages),
   recipient, and the email / SMS / in-app text.
3. Add the list to `buildCatalog` in `src/catalog/index.ts`.

Scheduled messages (e.g. "Starts in 1 hour") are deliveries with a future `sendAfter`.
