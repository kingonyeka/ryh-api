#!/usr/bin/env bash
# Commerce · pay in full: checkout, Idempotency-Key, declined card, retry, receipt and emails.
source "$(dirname "$0")/lib.sh"
source "$(dirname "$0")/commerce-lib.sh"
title "15 · Commerce: checkout (pay in full, USD)"

load_products
CHECKOUT="{\"currency\":\"USD\",\"items\":[{\"productId\":\"$CONSULTATION\",\"metadata\":{\"bookingId\":\"e2e\"}}]}"

section "Checkout needs a member (or guest details) and an Idempotency-Key"
with_key "$(new_key)" POST /v1/checkout "$CHECKOUT"
check "Signed out, no guest details" 400 code=guest_details_required
ensure_member
call POST /v1/checkout "$CHECKOUT"
check "No Idempotency-Key" 400 code=idempotency_key_required
with_key "$(new_key)" POST /v1/checkout '{"currency":"USD","items":[]}'
check "No items" 400
with_key "$(new_key)" POST /v1/checkout '{"currency":"EUR","items":[]}'
check "Unknown currency" 400
with_key "$(new_key)" POST /v1/checkout "{\"currency\":\"USD\",\"items\":[{\"productId\":\"$CONSULTATION\"}],\"installments\":3}"
check "A consultation can't be split" 400 code=installments_not_allowed
with_key "$(new_key)" POST /v1/checkout '{"currency":"USD","items":[{"productId":"00000000-0000-4000-8000-000000000000"}]}'
check "Unknown product" 400 code=product_unavailable

section "Create the order"
KEY="$(new_key)"
with_key "$KEY" POST /v1/checkout "$CHECKOUT"
check "Order created, waiting for payment" 201 order.status=pending_payment order.paymentPlan=full \
  'order.reference~=^ORD-[A-Z2-9]{8}$' order.lines.0.metadata.bookingId=e2e 'payment.checkoutUrl~=PAY-'
ORDER="$(json order.id)"
TOTAL="$(json order.total)"
URL="$(json payment.checkoutUrl)"
fake_payments_on "$URL"
with_key "$KEY" POST /v1/checkout "$CHECKOUT"
check "Double click (same key): the same order, nothing new" 201 "order.id=$ORDER" "payment.checkoutUrl=$URL"
with_key "$KEY" POST /v1/checkout "{\"currency\":\"NGN\",\"items\":[{\"productId\":\"$CONSULTATION\"}]}"
check "Same key, different request" 422 code=idempotency_key_reused
call GET "/v1/orders/$ORDER"
check "The open checkout is on the order (resume after a lost connection)" 200 "pendingPayment.checkoutUrl=$URL"

section "Card declined"
call GET "/v1/dev/checkout/${URL##*/}"
check "The test checkout page opens" 200
before="$(mail_latest_id "$EMAIL")"
press "$URL" fail
check "Declined → back to the app" 303
assert "…to /checkout/cancelled?order=…" "$([[ "$(header location)" == *"/checkout/cancelled?order=$ORDER" ]]; echo $?)" "location: $(header location)"
expect_payment_mail "\"Payment didn't go through\" email (comms)" "$before" "didn't go through" "nothing was charged"
call GET "/v1/orders/$ORDER"
check "Still unpaid, no open checkout" 200 status=pending_payment pendingPayment= amountPaid=0

section "Try again and pay"
call POST "/v1/orders/$ORDER/installments/1/pay"
check "No Idempotency-Key" 400 code=idempotency_key_required
with_key "$(new_key)" POST "/v1/orders/$ORDER/installments/1/pay"
check "A new checkout" 200 'payment.checkoutUrl~=PAY-'
URL="$(json payment.checkoutUrl)"
with_key "$(new_key)" POST "/v1/orders/$ORDER/installments/1/pay"
check "Asking again reuses it (no second checkout)" 200 "payment.checkoutUrl=$URL"
before="$(mail_latest_id "$EMAIL")"
press "$URL" pay
check "Paid → back to the app" 303
assert "…to /checkout/complete?order=…" "$([[ "$(header location)" == *"/checkout/complete?order=$ORDER" ]]; echo $?)" "location: $(header location)"
call POST "/v1/orders/$ORDER/sync"
check "The \"complete\" page: paid" 200 status=paid amountDue=0 "amountPaid=$TOTAL" 'confirmedAt~=^20' 'paidAt~=^20'
RECEIPT="$(json payments.0.receiptNumber)"
PAYMENT="$(json payments.0.id)"
assert "A receipt number like RYH-2026-000001" "$([[ "$RECEIPT" =~ ^RYH-[0-9]{4}-[0-9]{6}$ ]]; echo $?)" "got '$RECEIPT'"
expect_payment_mail "Receipt email (comms)" "$before" "^Receipt $RECEIPT · \\\$" "$RECEIPT"
press "$URL" pay
check "Pressing Pay again changes nothing" 303
call GET "/v1/orders/$ORDER"
check "Still paid once" 200 "amountPaid=$TOTAL" payments.1.id=

section "The receipt"
call GET "/v1/orders/$ORDER/payments/$PAYMENT/receipt"
check "Receipt (JSON)" 200 "receiptNumber=$RECEIPT" "billedTo=$EMAIL" "amount=$TOTAL" 'amountFormatted~=^\$' installment= 'paymentMethod~=.'
call GET "/v1/orders/$ORDER/payments/$PAYMENT/receipt?format=html"
check "Printable receipt (HTML)" 200
assert "…shows the receipt number" "$([[ "$BODY" == *"$RECEIPT"* ]]; echo $?)"
assert "…is a web page" "$([[ "$(header content-type)" == text/html* ]]; echo $?)" "content-type: $(header content-type)"
call POST "/v1/orders/$ORDER/cancel"
check "A paid order can't be cancelled by the member" 409 code=order_not_cancellable

finish
