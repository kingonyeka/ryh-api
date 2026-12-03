#!/usr/bin/env bash
# Commerce · the admin app: search orders, dashboard totals, refunds (with emails), staff
# cancelling, products and prices. Local only: it makes a throwaway super admin with staff:create.
source "$(dirname "$0")/lib.sh"
source "$(dirname "$0")/commerce-lib.sh"
title "18 · Commerce: admin (orders, refunds, products)"

if ! staff_sign_in; then
  skip "Needs a local super admin (pnpm staff:create): run against localhost with identity's database migrated"
  finish
  exit 0
fi
load_products
ensure_member
MEMBER_TOKEN="$TOKEN"

section "Setup: a paid order and an unpaid one (as $EMAIL)"
with_key "$(new_key)" POST /v1/checkout "{\"currency\":\"USD\",\"items\":[{\"productId\":\"$VIDEO\"}]}"
ORDER="$(json order.id)"
REF="$(json order.reference)"
TOTAL="$(json order.total)"
fake_payments_on "$(json payment.checkoutUrl)"
press "$(json payment.checkoutUrl)" pay
check "Paid order $REF" 303
with_key "$(new_key)" POST /v1/checkout "{\"currency\":\"USD\",\"items\":[{\"productId\":\"$CONSULTATION\"}]}"
UNPAID="$(json order.id)"
check "Unpaid order" 201
TOKEN="$STAFF_TOKEN"

section "Orders"
call GET "/v1/admin/orders?q=$REF"
check "Search by order reference" 200 "orders.0.id=$ORDER" total=1
call GET "/v1/admin/orders?q=$(node -p 'encodeURIComponent(process.argv[1])' "$EMAIL")&status=paid&limit=5"
check "Search by email + status" 200 orders.0.status=paid "orders.0.email=$EMAIL"
call GET /v1/admin/orders/summary
check "Dashboard totals by currency and status" 200 'byCurrencyAndStatus.0.currency~=^(USD|NGN)$'
call GET "/v1/admin/orders/$ORDER"
check "Order detail (provider, refundable)" 200 payments.0.provider=fake "payments.0.refundable=$TOTAL" 'userId~=.'
PAYMENT="$(json payments.0.id)"
call POST "/v1/admin/orders/$ORDER/sync"
check "Re-check with the provider" 200 status=paid

section "Refunds"
call POST "/v1/admin/orders/$ORDER/refunds" "{\"paymentId\":\"$PAYMENT\",\"reason\":\"E2E test\"}"
check "Needs an Idempotency-Key" 400 code=idempotency_key_required
with_key "$(new_key)" POST "/v1/admin/orders/$ORDER/refunds" "{\"paymentId\":\"$PAYMENT\",\"reason\":\"ok\"}"
check "Needs a reason" 400
with_key "$(new_key)" POST "/v1/admin/orders/$ORDER/refunds" "{\"paymentId\":\"$PAYMENT\",\"amount\":$((TOTAL + 1)),\"reason\":\"Too much\"}"
check "More than was paid" 400 code=refund_too_large "refundable=$TOTAL"
HALF=$((TOTAL / 2))
KEY="$(new_key)"
before="$(mail_latest_id "$EMAIL")"
with_key "$KEY" POST "/v1/admin/orders/$ORDER/refunds" "{\"paymentId\":\"$PAYMENT\",\"amount\":$HALF,\"reason\":\"Partial refund (E2E)\"}"
check "Partial refund" 201 status=paid "amountRefunded=$HALF" refunds.0.status=succeeded "payments.0.refundable=$((TOTAL - HALF))"
expect_payment_mail "Refund email (comms)" "$before" "^Refund of \\\$" "refunded"
with_key "$KEY" POST "/v1/admin/orders/$ORDER/refunds" "{\"paymentId\":\"$PAYMENT\",\"amount\":$HALF,\"reason\":\"Partial refund (E2E)\"}"
check "Same click again: no second refund" 201 "amountRefunded=$HALF" refunds.1.id=
before="$(mail_latest_id "$EMAIL")"
with_key "$(new_key)" POST "/v1/admin/orders/$ORDER/refunds" "{\"paymentId\":\"$PAYMENT\",\"reason\":\"The rest (E2E)\"}"
check "Refund the rest: order refunded" 201 status=refunded "amountRefunded=$TOTAL" payments.0.refundable=0
expect_payment_mail "Second refund email (comms)" "$before" "^Refund of \\\$"
with_key "$(new_key)" POST "/v1/admin/orders/$ORDER/refunds" "{\"paymentId\":\"$PAYMENT\",\"reason\":\"Again\"}"
check "Nothing left to refund" 400 code=refund_too_large refundable=0
TOKEN="$MEMBER_TOKEN"
call GET "/v1/orders/$ORDER"
check "The member sees it refunded" 200 status=refunded "refunds.1.amount=$((TOTAL - HALF))"
call GET "/v1/orders/$ORDER/payments/$PAYMENT/receipt"
check "…and the refund on the receipt" 200 "refunded=$TOTAL"
TOKEN="$STAFF_TOKEN"

section "Cancel an unpaid order"
call POST "/v1/admin/orders/$UNPAID/cancel" '{"reason":"x"}'
check "Needs a reason" 400
call POST "/v1/admin/orders/$UNPAID/cancel" '{"reason":"Booking slot no longer available"}'
check "Cancelled by staff" 200 status=cancelled 'cancelReason~=slot no longer'
call POST "/v1/admin/orders/$ORDER/cancel" '{"reason":"Too late"}'
check "A refunded order can't be cancelled" 409 code=order_not_cancellable

section "Products and prices"
SLUG="e2e-product-$RANDOM$RANDOM"
call POST /v1/admin/products "{\"slug\":\"$SLUG\",\"kind\":\"other\",\"name\":\"E2E product\",\"prices\":[{\"currency\":\"USD\",\"unitAmount\":1500}]}"
check "Create a product" 201 "slug=$SLUG" prices.0.unitAmount=1500
PRODUCT="$(json id)"
call POST /v1/admin/products "{\"slug\":\"$SLUG\",\"kind\":\"other\",\"name\":\"Duplicate\"}"
check "Slugs are unique" 409 code=slug_taken
call PUT "/v1/admin/products/$PRODUCT/prices/NGN" '{"unitAmount":1000000}'
check "Add a naira price" 200 'prices~=NGN'
call PUT "/v1/admin/products/$PRODUCT/prices/USD" '{"unitAmount":2000,"maxInstallments":2}'
check "Change the dollar price" 200
call GET "/v1/products/$SLUG"
check "The shop shows the new price" 200 'prices~="unitAmount":2000'
call DELETE "/v1/admin/products/$PRODUCT/prices/NGN"
check "Stop selling in naira" 200
call PATCH "/v1/admin/products/$PRODUCT" '{"active":false}'
check "Switch the product off" 200 active=false
call GET "/v1/products/$SLUG"
check "Gone from the shop" 404
call GET /v1/admin/products
check "Still listed for staff" 200 'products~='"$SLUG"

finish
