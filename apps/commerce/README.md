# commerce service

Takes **every payment** on the platform: consultations, premium videos and the 12-week program.
Other services never touch money; they sell a commerce **product** that points at their own ID
(`kind` + `refId`) and react to commerce's events.

|               |                                                                                   |
| ------------- | --------------------------------------------------------------------------------- |
| Package       | `@ryh/commerce`                                                                   |
| Port          | **3003**                                                                          |
| Database      | `commerce` (login `commerce_svc`)                                                 |
| Events out    | `commerce.*` through the outbox → RabbitMQ (`ryh.events`)                         |
| Gateway paths | `/v1/products`, `/v1/checkout`, `/v1/orders`, `/v1/webhooks`, `/v1/dev/checkout`, |
|               | `/v1/admin/orders`, `/v1/admin/products`                                          |
| Providers     | USD → **Stripe** Checkout, NGN → **Paystack**; `fake` (test page) locally/staging |

## Run it

```powershell
pnpm infra:up
pnpm --filter @ryh/commerce db:migrate
pnpm --filter @ryh/commerce seed       # example products: consultation, video, 12-week program
pnpm --filter @ryh/commerce dev        # http://localhost:3003/health/ready
```

With `PAYMENT_PROVIDER_USD=fake` and `PAYMENT_PROVIDER_NGN=fake` (the `.env.example` default),
checkout opens `http://localhost:8000/v1/dev/checkout/PAY-…`, a page with **Pay** and **Card
declined** buttons. No keys, no real money. End to end (Git Bash): `bash scripts/e2e/run-all.sh 14 15 16 17 18`.

Tests: `pnpm --filter @ryh/commerce test`. Stop `commerce dev` first: its background jobs use the
same database and can race the job tests.

## Layout

```
src/
  payments/             one driver per provider, same interface (PaymentDriver)
    stripe.ts             Embedded Checkout (or hosted) sessions, pinned API version, signature check
    paystack.ts           transaction/initialize + verify, signature check (x-paystack-signature)
    fake.ts               the test provider (local, tests, staging before keys)
    providers.ts          country → currency → driver (PAYSTACK_COUNTRIES)
  shared/
    idempotency.ts        Idempotency-Key handling (replay, 409 in progress, 422 reused)
    money.ts              splitting into installments, minimum charges, formatting (₦, $)
    outbox.ts, events.ts  events saved in the same transaction as the change
  modules/
    products/           catalog, prices per currency, payment plans, sample products
    credits/            credits: earned, reserved at checkout, applied, released, revoked
    orders/             checkout, pay an installment, cancel, history, receipts
    payments/           webhooks, applying a payment, reconciliation, refunds
    admin/              orders (search, summary, sync, refund, cancel), products, prices, credits
    jobs/               expire checkouts, re-check stale payments, reminders, overdue, clean-up
    dev/                the fake provider's checkout page
  db/schema.ts          products, prices, orders, order_lines, installments, payments, refunds,
                        credits, credit_redemptions, idempotency_keys, webhook_events, outbox
```

## How a payment works

1. `POST /v1/checkout` (with an `Idempotency-Key`) creates, in **one transaction**: the order,
   its lines (price copied, so later price changes don't affect it), its installments and a
   `pending` payment. Then it asks the provider for a checkout: Stripe returns a client secret
   for **Embedded Checkout** (the form inside our page); Paystack a page URL (and access code).
2. The member pays and lands on `APP_URL/checkout/complete?order=…`. That page calls
   `POST /v1/orders/:id/sync`.
3. The provider sends a signed webhook to `/v1/webhooks/stripe` or `/v1/webhooks/paystack`.
4. Either way, commerce **re-fetches the payment from the provider**, checks the amount and
   currency, then applies it under a row lock (`SELECT … FOR UPDATE`): the payment gets a
   receipt number, the installment is paid, the order moves on, and events go to the outbox.
   Whatever arrives second finds it already applied and does nothing.

### The rules that keep money right

| Risk                                    | What prevents it                                                            |
| --------------------------------------- | --------------------------------------------------------------------------- |
| Double click / retry creates two orders | `Idempotency-Key`: same key + body → the first answer again (24 h)          |
| Same key reused for a different request | `422 idempotency_key_reused`                                                |
| Two requests with one key at once       | `409 request_in_progress`                                                   |
| Webhook delivered twice                 | `webhook_events` (provider + event ID) is unique                            |
| Forged webhook                          | HMAC signature over the raw body; Stripe's older than 5 minutes refused     |
| Webhook and return page race            | Row lock on the order; a payment is applied once                            |
| Webhook never arrives                   | A job re-checks pending payments older than 2 minutes; `sync` endpoint      |
| Paid less than asked / wrong currency   | Payment marked failed ("Amount mismatch"), order unchanged, logged          |
| Paid after the order was cancelled      | The provider wins: the order is reinstated (`commerce.order.reinstated.v1`) |
| Refund retried                          | Refunds also need an `Idempotency-Key`; Paystack refuses a repeat           |
| Rounding in installments                | Integer minor units; the remainder goes on the first installment            |

### Order statuses

```
pending_payment ──first payment──▶ active ──last installment──▶ paid
      │                              │  ▲                          │
      │ cancel / checkout expired    │  │ paid                     │ full refund
      ▼                              ▼  │                          ▼
  cancelled                         overdue                     refunded
```

Paying in full skips `active`: one payment takes the order straight to `paid`.

### Installments

- Allowed per price (`maxInstallments`; the 12-week program: 3). `installments: 3` at checkout.
- Installment 1 is paid at checkout. The next ones are due every `INSTALLMENT_INTERVAL_DAYS`
  (30) **from the first payment**.
- `INSTALLMENT_REMINDER_DAYS` (3) before: `commerce.installment.due.v1` (email with "Pay now").
- `INSTALLMENT_GRACE_DAYS` (3) after: the order becomes `overdue`
  (`commerce.installment.overdue.v1`). Paying catches it up.
- Members pay with `POST /v1/orders/:id/installments/:n/pay`, in order. Cards aren't charged
  automatically yet (that needs saved cards: a later step).

### Where people pay, and in what

`country` at checkout (or the quote) picks the currency: a country in `PAYSTACK_COUNTRIES`
(default `NG:NGN`; add `GH:GHS,KE:KES,ZA:ZAR` once those products have prices) pays in its own
currency through Paystack; everyone else in USD through Stripe. A product with no local price is
sold in USD. `currency` still forces one.

### Payment plans

A price can offer installments two ways: split evenly (`maxInstallments: 3`), or a fixed amount
per payment (`installmentAmount: 54900` → "3 payments of $549", $1,647 in all, as in the designs;
then only 1 or 3 payments). `GET /v1/products/:slug` lists both as `plans`.

### Credits

- A product with `creditFor: ['12-week-reset']` (the Fit Consultation) gives its buyer a credit
  of what they paid when the order is confirmed (guests: when their account is linked). Valid
  `CREDIT_VALID_DAYS` (90). Staff can also give one (goodwill) or take one back.
- At checkout, usable credits (same currency, for one of the products, not expired) are
  **reserved** under a row lock and taken off the **first payment**, never below the provider's
  minimum charge. `useCredit: false` keeps them.
- Paid → `applied`. Order cancelled or expired → released. Order fully refunded → released, and
  credits _it_ earned are revoked. A job marks old credits `expired`.

## Events

All carry the order: `orderId`, `reference`, `userId`, `email`, `status`, `currency`, `total`,
`amountPaid`, `paymentPlan`, `installmentCount` and `lines: [{ productId, kind, refId, name,
metadata }]`. Payment, installment and refund events add their own fields.

| Event                             | When                                        |
| --------------------------------- | ------------------------------------------- |
| `commerce.order.confirmed.v1`     | First payment in: **grant access here**     |
| `commerce.order.paid.v1`          | Paid in full                                |
| `commerce.order.cancelled.v1`     | Cancelled (member, expired checkout, staff) |
| `commerce.order.reinstated.v1`    | A late payment revived a cancelled order    |
| `commerce.order.refunded.v1`      | Fully refunded: **revoke access here**      |
| `commerce.payment.succeeded.v1`   | Any payment (comms sends the receipt)       |
| `commerce.payment.failed.v1`      | Declined                                    |
| `commerce.installment.due.v1`     | Reminder before an installment              |
| `commerce.installment.overdue.v1` | Installment late                            |
| `commerce.refund.succeeded.v1`    | A refund went through                       |

## Events commerce listens to (queue `commerce.events`)

- `identity.guest.provisioned.v1`: a guest's order moves to their new account (and earns credits).
- `consultation.booking.cancelled.v1` with `refund: true`: every payment on the order is refunded
  in full (recorded as by the system). The provider is asked first and the event is marked done
  only after, so an outage means a retry.

## Selling something from another service

1. Create a product (admin app, or `POST /v1/admin/products`) with `kind` (`consultation`,
   `video`, `program`, `other`) and `refId` = your ID (e.g. the video's ID).
2. The frontend finds it with `GET /v1/products?kind=video&refId=…` and checks out. Per-order
   details (e.g. `{ "bookingId": "…" }`) go in the item's `metadata`.
3. Your service consumes `commerce.order.confirmed.v1` / `refunded.v1` / `cancelled.v1` and
   reads its lines (`kind` + `refId` + `metadata`). Handle each event ID once.

## Settings

| Variable                                             | Default                 |                                                |
| ---------------------------------------------------- | ----------------------- | ---------------------------------------------- |
| `PAYMENT_PROVIDER_USD`                               | `stripe`                | `stripe`, `fake` or `off`                      |
| `PAYMENT_PROVIDER_NGN`                               | `paystack`              | `paystack`, `fake` or `off`                    |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`         | —                       | required when USD uses Stripe                  |
| `PAYSTACK_SECRET_KEY`                                | —                       | required when NGN uses Paystack                |
| `STRIPE_PUBLISHABLE_KEY`                             | —                       | `pk_…`, required for the embedded form         |
| `STRIPE_CHECKOUT_UI`                                 | `embedded_page`         | or `hosted_page` (Stripe's own page)           |
| `PAYSTACK_COUNTRIES`                                 | `NG:NGN`                | African countries paying with Paystack         |
| `CREDIT_VALID_DAYS`                                  | `90`                    | how long a credit lasts                        |
| `ALLOW_FAKE_PAYMENTS`                                | `false`                 | `fake` is refused in production unless `true`  |
| `APP_URL`                                            | —                       | where members come back after paying           |
| `PUBLIC_API_URL`                                     | `http://localhost:8000` | the gateway (links on the fake checkout page)  |
| `CHECKOUT_EXPIRY_MINUTES`                            | `30`                    | an unpaid checkout link stops working          |
| `INSTALLMENT_INTERVAL_DAYS` / `REMINDER_` / `GRACE_` | `30` / `3` / `3`        |                                                |
| `SEED_SAMPLE_PRODUCTS`                               | `false`                 | add the example products at start-up (staging) |
| `JOBS_INTERVAL_MS`                                   | `60000`                 | how often the background jobs run              |

Webhook URLs to give the providers: `https://<gateway>/v1/webhooks/stripe` and
`https://<gateway>/v1/webhooks/paystack`. Endpoints: [API reference → Payments](../../docs/api-reference.md#payments-commerce).
