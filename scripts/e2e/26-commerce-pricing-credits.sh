#!/usr/bin/env bash
# Commerce · prices by country (Paystack for Nigeria, USD/Stripe for everyone else), "3 payments
# of $549", and credits: the Fit Consultation's fee taken off the 12-week Reset.
source "$(dirname "$0")/lib.sh"
source "$(dirname "$0")/commerce-lib.sh"
title "26 · Commerce: prices by country, installments, credits"

load_products

section "Before paying: the app's settings"
call GET /v1/checkout/config
check "Currencies on offer (and Stripe's key when the embedded form is on)" 200 'currencies~=USD' 'currencies~=NGN'

section "The price depends on where you are"
call GET "/v1/checkout/quote?productId=$PROGRAM&country=NG"
check "Nigeria: naira, through Paystack" 200 currency=NGN country=NG installments=1
call GET "/v1/checkout/quote?productId=$PROGRAM&country=US"
check "United States: USD" 200 currency=USD total=149700 dueToday=149700
call GET "/v1/checkout/quote?productId=$PROGRAM&country=KE"
check "Kenya (not a Paystack country yet): USD" 200 currency=USD
call GET "/v1/checkout/quote?productId=$PROGRAM&country=Nigeria"
check "Countries are two letters" 400

section "Pay in full, or 3 payments of \$549"
call GET "/v1/checkout/quote?productId=$PROGRAM&country=US&installments=3"
check "3 × \$549 = \$1,647" 200 subtotal=164700 total=164700 dueToday=54900 \
  schedule.0.amount=54900 schedule.2.amount=54900
call GET "/v1/checkout/quote?productId=$PROGRAM&installments=2"
check "Only 1 or 3 payments" 400 code=installments_not_allowed
call GET "/v1/products/12-week-reset"
check "The product page shows both plans" 200 prices.0.plans.0.total=149700 \
  prices.0.plans.1.installments=3 prices.0.plans.1.amount=54900

new_member credits || { _record 0 "A new member for credits" "status $STATUS"; finish; exit 1; }

section "A Fit Consultation's fee becomes a credit"
call GET /v1/credits
check "No credits yet" 200 credits=[]
with_key "$(new_key)" POST /v1/checkout "{\"country\":\"US\",\"items\":[{\"productId\":\"$CONSULTATION\"}]}"
check "Fit Consultation, \$149" 201 order.total=14900 order.country=US
URL="$(json payment.checkoutUrl)"
fake_payments_on "$URL"
press "$URL" pay
check "Paid" 303
call GET /v1/credits
check "\$149 toward the 12-Week Metabolic Reset, for 90 days" 200 credits.0.amount=14900 \
  credits.0.remaining=14900 credits.0.appliesTo.0.slug=12-week-reset 'credits.0.expiresAt~=^20'

section "…taken off the program's first payment"
call GET "/v1/checkout/quote?productId=$PROGRAM&country=US&installments=3"
check "3 payments: \$400 today, then \$549, \$549" 200 credit.available=14900 credit.applied=14900 \
  dueToday=40000 schedule.1.amount=54900 total=149800
call GET "/v1/checkout/quote?productId=$PROGRAM&country=US&useCredit=false"
check "…or keep it for later" 200 credit.applied=0 dueToday=149700
call GET "/v1/checkout/quote?productId=$VIDEO&country=US"
check "Not for other products" 200 credit.available=0
with_key "$(new_key)" POST /v1/checkout "{\"country\":\"US\",\"installments\":3,\"items\":[{\"productId\":\"$PROGRAM\"}]}"
check "Order: credit reserved" 201 order.subtotal=164700 order.creditApplied=14900 \
  order.installments.0.amount=40000 order.installments.1.amount=54900 credit.applied=14900
ORDER="$(json order.id)"
call GET /v1/credits
check "While it's reserved, it's not shown" 200 credits=[]
call POST "/v1/orders/$ORDER/cancel"
check "Cancel" 200 status=cancelled
call GET /v1/credits
check "The credit comes back" 200 credits.0.remaining=14900

section "Pay in full with the credit"
with_key "$(new_key)" POST /v1/checkout "{\"country\":\"US\",\"items\":[{\"productId\":\"$PROGRAM\"}]}"
check "\$1,497 − \$149 = \$1,348" 201 order.total=134800 order.creditApplied=14900 payment.amount=134800 payment.mode=redirect
ORDER="$(json order.id)"
press "$(json payment.checkoutUrl)" pay
check "Paid" 303
call GET "/v1/orders/$ORDER"
check "Paid, credit used" 200 status=paid amountPaid=134800 creditApplied=14900 subtotal=149700
PAYMENT="$(json payments.0.id)"
call GET "/v1/orders/$ORDER/payments/$PAYMENT/receipt"
check "Receipt shows the credit" 200 creditApplied=14900 'creditAppliedFormatted=$149.00'
call GET /v1/credits
check "The credit is used up" 200 credits=[]

section "Staff: goodwill credits (local only)"
MEMBER_ID="$(printf '%s' "$TOKEN" | cut -d. -f2 | node -e 'let s="";process.stdin.on("data",c=>s+=c).on("end",()=>process.stdout.write(JSON.parse(Buffer.from(s,"base64url")).sub))')"
MEMBER_TOKEN="$TOKEN"
if staff_sign_in; then
  TOKEN="$STAFF_TOKEN"
  call POST /v1/admin/credits "{\"userId\":\"$MEMBER_ID\",\"amount\":5000,\"appliesTo\":[\"12-week-reset\"],\"reason\":\"E2E goodwill\"}"
  check "Give \$50" 201 credit.amount=5000 credit.status=active
  CREDIT="$(json credit.id)"
  call GET "/v1/admin/credits?userId=$MEMBER_ID"
  check "All their credits (used ones too)" 200 'credits.1.id~=.'
  call DELETE "/v1/admin/credits/$CREDIT"
  check "Take it back" 200 credit.status=revoked credit.remaining=0
  TOKEN="$MEMBER_TOKEN"
  call GET /v1/credits
  check "Gone from the member's list" 200 credits=[]
else
  skip "Needs a local super admin (pnpm staff:create)"
fi

finish
