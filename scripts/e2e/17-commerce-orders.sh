#!/usr/bin/env bash
# Commerce · "My orders": history, filters, paging, one order, cancelling, other people's orders.
source "$(dirname "$0")/lib.sh"
source "$(dirname "$0")/commerce-lib.sh"
title "17 · Commerce: order history"

load_products
ensure_member

section "An order to cancel, and one to keep"
with_key "$(new_key)" POST /v1/checkout "{\"currency\":\"USD\",\"items\":[{\"productId\":\"$VIDEO\"}]}"
check "Unpaid order" 201
UNPAID="$(json order.id)"
fake_payments_on "$(json payment.checkoutUrl)"
with_key "$(new_key)" POST /v1/checkout "{\"currency\":\"USD\",\"items\":[{\"productId\":\"$VIDEO\"}]}"
PAID="$(json order.id)"
press "$(json payment.checkoutUrl)" pay
check "Paid order" 303

section "Cancel an unpaid order"
call POST "/v1/orders/$UNPAID/cancel"
check "Cancelled" 200 status=cancelled 'cancelledAt~=^20' pendingPayment= nextInstallment=
call POST "/v1/orders/$UNPAID/cancel"
check "Cancelling twice" 409 code=order_not_cancellable
with_key "$(new_key)" POST "/v1/orders/$UNPAID/installments/1/pay"
check "A cancelled order can't be paid" 409 code=order_not_payable

section "My orders"
call GET /v1/orders
check "Newest first" 200 "orders.0.id=$PAID" "orders.1.id=$UNPAID" 'total~=^[0-9]+$'
call GET "/v1/orders?limit=1"
check "Paging: 1 per page" 200 "orders.0.id=$PAID" orders.1.id=
call GET "/v1/orders?limit=1&offset=1"
check "Paging: page 2" 200 "orders.0.id=$UNPAID"
call GET "/v1/orders?status=cancelled&limit=50"
check "Filter: cancelled" 200 orders.0.status=cancelled
call GET "/v1/orders?status=paid&limit=50"
check "Filter: paid" 200 orders.0.status=paid
call GET "/v1/orders?status=lost"
check "Unknown status" 400
call GET "/v1/orders?limit=500"
check "At most 50 a page" 400

section "One order"
call GET "/v1/orders/$PAID"
check "Lines, installments, payments" 200 "id=$PAID" lines.0.kind=video installments.0.status=paid 'payments.0.receiptNumber~=^RYH-'
PAYMENT="$(json payments.0.id)"
call GET /v1/orders/00000000-0000-4000-8000-000000000000
check "Unknown order" 404 code=order_not_found
call GET /v1/orders/not-an-id
check "Not an ID" 400

section "Nobody else's orders"
SAVED_TOKEN="$TOKEN"
if new_member orders; then
  call GET "/v1/orders/$PAID"
  check "Another member gets 404 (not 403: it doesn't reveal the order exists)" 404 code=order_not_found
  call GET "/v1/orders/$PAID/payments/$PAYMENT/receipt"
  check "…nor its receipt" 404
  call GET /v1/orders
  check "Their own list is empty" 200 total=0
else
  skip "couldn't create a throwaway member (needs the sign-up code)"
fi
TOKEN=""
call GET /v1/orders
check "Signed out" 401

finish
