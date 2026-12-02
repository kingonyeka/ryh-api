#!/usr/bin/env bash
# Profile & settings → Notifications tab. Resets to the defaults at the end.
source "$(dirname "$0")/lib.sh"
ensure_member
P=/v1/account/notification-preferences

section "Defaults"
call DELETE $P
call GET $P
check "Defaults from the design" 200 isDefault=true channels.visitReminders.sms=true channels.newsAndOffers.email=false quietHours.start=21:00 quietHours.end=07:00
check "Visit reminders and payments are required" 200 'required~=visitReminders.*paymentsAndReceipts'

section "Changes"
call PUT $P '{"channels":{"newsAndOffers":{"email":true,"sms":false,"inApp":true}}}'
check "One row changed; the others kept" 200 isDefault=false channels.newsAndOffers.email=true channels.visitReminders.sms=true
call PUT $P '{"quietHours":{"enabled":true,"start":"22:30","end":"06:00"}}'
check "Quiet hours changed; channels kept" 200 quietHours.start=22:30 quietHours.end=06:00 channels.newsAndOffers.email=true
call GET $P
check "Saved for next time" 200 quietHours.start=22:30 channels.newsAndOffers.email=true

section "Rules"
call PUT $P '{"channels":{"paymentsAndReceipts":{"email":false,"sms":true,"inApp":true}}}'
check "Email can't be switched off for a required row" 400 code=validation_failed errors.0.field=channels.paymentsAndReceipts.email
call PUT $P '{"channels":{"visitReminders":{"email":true,"sms":false,"inApp":false}}}'
check "…but SMS and in-app can" 200 channels.visitReminders.sms=false
call PUT $P '{"channels":{"pizzaDeals":{"email":true,"sms":true,"inApp":true}}}'
check "Unknown rows are refused" 400 code=validation_failed
call PUT $P '{"quietHours":{"enabled":true,"start":"9pm"}}'
check "Times must be HH:MM" 400 code=validation_failed

section "Reset to default"
call DELETE $P
check "Back to the defaults" 200 isDefault=true channels.newsAndOffers.email=false quietHours.start=21:00

finish
