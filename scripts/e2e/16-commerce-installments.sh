#!/usr/bin/env bash
# Commerce · the 12-week program in 3 installments (NGN): order, pay in order, a receipt each.
source "$(dirname "$0")/lib.sh"
source "$(dirname "$0")/commerce-lib.sh"
title "16 · Commerce: 3 installments (NGN)"

load_products
ensure_member

section "Checkout: pay in 3"
with_key "$(new_key)" POST /v1/checkout "{\"currency\":\"NGN\",\"items\":[{\"productId\":\"$PROGRAM\"}],\"installments\":4}"
check "More installments than allowed" 400 code=installments_not_allowed maxInstallments=3
with_key "$(new_key)" POST /v1/checkout "{\"currency\":\"NGN\",\"items\":[{\"productId\":\"$PROGRAM\"},{\"productId\":\"$VIDEO\"}],\"installments\":3}"
check "Installments are for one item at a time" 400 code=installments_not_allowed
with_key "$(new_key)" POST /v1/checkout "{\"currency\":\"NGN\",\"items\":[{\"productId\":\"$PROGRAM\"}],\"installments\":3}"
check "Order with 3 installments" 201 order.paymentPlan=installments order.installmentCount=3 \
  order.installments.0.number=1 order.installments.2.number=3 order.currency=NGN
ORDER="$(json order.id)"
TOTAL="$(json order.total)"
A1="$(json order.installments.0.amount)"
A2="$(json order.installments.1.amount)"
A3="$(json order.installments.2.amount)"
assert "The 3 parts add up to the total" "$([ $((A1 + A2 + A3)) = "$TOTAL" ]; echo $?)" "$A1 + $A2 + $A3 ≠ $TOTAL"
URL="$(json payment.checkoutUrl)"
fake_payments_on "$URL"

section "Installment 1 (at checkout)"
before="$(mail_latest_id "$EMAIL")"
press "$URL" pay
check "Paid" 303
expect_payment_mail "Receipt email: installment 1 of 3 (comms)" "$before" "^Receipt RYH-.* · ₦" "installment 1 of 3"
call GET "/v1/orders/$ORDER"
check "Active: installment 2 is next, due in 30 days" 200 status=active installments.0.status=paid \
  nextInstallment.number=2 'nextInstallment.dueAt~=^20' "amountPaid=$A1"

section "Installments 2 and 3 (\"Pay now\")"
with_key "$(new_key)" POST "/v1/orders/$ORDER/installments/3/pay"
check "Not out of order" 409 code=installment_out_of_order
with_key "$(new_key)" POST "/v1/orders/$ORDER/installments/1/pay"
check "Not twice" 409 code=installment_paid
with_key "$(new_key)" POST "/v1/orders/$ORDER/installments/9/pay"
check "No installment 9" 404 code=installment_not_found
for n in 2 3; do
  with_key "$(new_key)" POST "/v1/orders/$ORDER/installments/$n/pay"
  check "Checkout for installment $n" 200 'payment.checkoutUrl~=PAY-'
  before="$(mail_latest_id "$EMAIL")"
  press "$(json payment.checkoutUrl)" pay
  check "Installment $n paid" 303
  expect_payment_mail "Receipt email: installment $n of 3 (comms)" "$before" "^Receipt RYH-" "installment $n of 3"
done
call GET "/v1/orders/$ORDER"
check "Paid in full: 3 receipts" 200 status=paid amountDue=0 "amountPaid=$TOTAL" nextInstallment= \
  payments.2.installmentNumber=3 'payments.2.receiptNumber~=^RYH-'
call GET "/v1/orders/$ORDER/payments/$(json payments.1.id)/receipt"
check "The receipt says which installment" 200 installment.number=2 installment.count=3 'amountFormatted~=^₦'

info "Reminders (3 days before) and overdue notices (3 days late) are sent by the background"
info "jobs on their dates; the commerce tests cover them (src/modules/jobs/jobs.test.ts)."

finish
