#!/usr/bin/env bash
# Commerce: products, checkout (pay in full and in 3 installments), the test checkout page,
# order history, receipts, idempotency and cancelling. Uses the fake provider (no real money):
# PAYMENT_PROVIDER_USD=fake and PAYMENT_PROVIDER_NGN=fake, plus the sample products
# (pnpm --filter @ryh/commerce seed, or SEED_SAMPLE_PRODUCTS=true on staging).
source "$(dirname "$0")/lib.sh"
title "14 · Commerce"

new_key() { node -p 'crypto.randomUUID()'; }
# with_key KEY METHOD PATH [JSON]: a call with an Idempotency-Key header
with_key() {
  local key="$1"
  shift
  EXTRA_HEADERS=("Idempotency-Key: $key")
  call "$@"
  EXTRA_HEADERS=()
}
# fake_checkout CHECKOUT_URL pay|fail: presses a button on the test checkout page
fake_checkout() {
  local reference="${1##*/}"
  call POST "/v1/dev/checkout/$reference/$2"
}

section "The shop (no sign-in needed)"
call GET /v1/products
check "Products are listed" 200 'products.0.id~=^[0-9a-f-]{36}$'
call GET /v1/products/initial-consultation
check "The consultation" 200 slug=initial-consultation kind=consultation
CONSULTATION="$(json id)"
call GET /v1/products/12-week-program
check "The 12-week program, payable in 3" 200 kind=program prices.0.maxInstallments=3
PROGRAM="$(json id)"
if [ -z "$CONSULTATION" ] || [ -z "$PROGRAM" ]; then
  warn "No sample products: run 'pnpm --filter @ryh/commerce seed' (or SEED_SAMPLE_PRODUCTS=true)"
  finish
  exit 1
fi
call GET /v1/products/no-such-product
check "Unknown product" 404 code=product_not_found

section "Checkout needs a signed-in member and an Idempotency-Key"
with_key "$(new_key)" POST /v1/checkout "{\"currency\":\"USD\",\"items\":[{\"productId\":\"$CONSULTATION\"}]}"
check "Signed out" 401

ensure_member

call POST /v1/checkout "{\"currency\":\"USD\",\"items\":[{\"productId\":\"$CONSULTATION\"}]}"
check "No Idempotency-Key" 400 code=idempotency_key_required
with_key "$(new_key)" POST /v1/checkout "{\"currency\":\"USD\",\"items\":[]}"
check "No items" 400
with_key "$(new_key)" POST /v1/checkout "{\"currency\":\"USD\",\"items\":[{\"productId\":\"$CONSULTATION\"}],\"installments\":3}"
check "A consultation can't be split" 400 code=installments_not_allowed

section "Pay for a consultation in full (USD)"
KEY="$(new_key)"
BODY_JSON="{\"currency\":\"USD\",\"items\":[{\"productId\":\"$CONSULTATION\",\"metadata\":{\"bookingId\":\"e2e\"}}]}"
with_key "$KEY" POST /v1/checkout "$BODY_JSON"
check "Order created, waiting for payment" 201 order.status=pending_payment order.paymentPlan=full 'order.reference~=^ORD-' 'payment.checkoutUrl~=/v1/dev/checkout/PAY-'
ORDER="$(json order.id)"
URL="$(json payment.checkoutUrl)"
with_key "$KEY" POST /v1/checkout "$BODY_JSON"
check "The same click twice: same order back" 201 "order.id=$ORDER"
with_key "$KEY" POST /v1/checkout "{\"currency\":\"NGN\",\"items\":[{\"productId\":\"$CONSULTATION\"}]}"
check "The same key with a different body" 422 code=idempotency_key_reused

call GET "/v1/dev/checkout/${URL##*/}"
check "The test checkout page opens" 200
fake_checkout "$URL" fail
check "Card declined → back to the app" 303
call GET "/v1/orders/$ORDER"
check "Still waiting; no open checkout" 200 status=pending_payment pendingPayment=
call POST "/v1/orders/$ORDER/installments/1/pay" '{}'
check "No Idempotency-Key on retry" 400 code=idempotency_key_required
with_key "$(new_key)" POST "/v1/orders/$ORDER/installments/1/pay" '{}'
check "Try again: a new checkout" 200 'payment.checkoutUrl~=/v1/dev/checkout/PAY-'
URL="$(json payment.checkoutUrl)"
fake_checkout "$URL" pay
check "Paid → back to the app" 303
call GET "/v1/orders/$ORDER"
check "Order paid, with a receipt number" 200 status=paid amountDue=0 'payments.0.receiptNumber~=^RYH-[0-9]{4}-[0-9]{6}$'
PAYMENT="$(json payments.0.id)"
call GET "/v1/orders/$ORDER/payments/$PAYMENT/receipt"
check "The receipt" 200 "orderReference~=^ORD-" 'receiptNumber~=^RYH-'
call GET "/v1/orders/$ORDER/payments/$PAYMENT/receipt?format=html"
check "The printable receipt" 200
call POST "/v1/orders/$ORDER/cancel" '{}'
check "A paid order can't be cancelled by the member" 409 code=order_not_cancellable

section "The 12-week program in 3 installments (NGN)"
with_key "$(new_key)" POST /v1/checkout "{\"currency\":\"NGN\",\"items\":[{\"productId\":\"$PROGRAM\"}],\"installments\":3}"
check "Order with 3 installments" 201 order.paymentPlan=installments order.installmentCount=3 order.installments.2.number=3
PLAN="$(json order.id)"
fake_checkout "$(json payment.checkoutUrl)" pay
check "First installment paid" 303
call GET "/v1/orders/$PLAN"
check "Active, 2 installments to go" 200 status=active nextInstallment.number=2 installments.0.status=paid
with_key "$(new_key)" POST "/v1/orders/$PLAN/installments/3/pay" '{}'
check "Installments are paid in order" 409 code=installment_out_of_order
for n in 2 3; do
  with_key "$(new_key)" POST "/v1/orders/$PLAN/installments/$n/pay" '{}'
  check "Checkout for installment $n" 200 'payment.checkoutUrl~=/v1/dev/checkout/PAY-'
  fake_checkout "$(json payment.checkoutUrl)" pay
  check "Installment $n paid" 303
done
call GET "/v1/orders/$PLAN"
check "Paid in full" 200 status=paid amountDue=0 nextInstallment= payments.2.installmentNumber=3

section "Cancel an unpaid order"
with_key "$(new_key)" POST /v1/checkout "{\"currency\":\"USD\",\"items\":[{\"productId\":\"$CONSULTATION\"}]}"
UNPAID="$(json order.id)"
call POST "/v1/orders/$UNPAID/cancel" '{}'
check "Cancelled" 200 status=cancelled

section "Order history"
call GET "/v1/orders?limit=5"
check "My orders, newest first" 200 "orders.0.id=$UNPAID"
call GET "/v1/orders?status=paid&limit=50"
check "Filter by status" 200 'orders.0.status=paid'
call GET /v1/orders/00000000-0000-4000-8000-000000000000
check "Someone else's or unknown order" 404

section "Admin endpoints refuse members"
call GET /v1/admin/orders
check "Members can't see all orders" 403

finish
