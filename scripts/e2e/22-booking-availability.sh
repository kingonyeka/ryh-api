#!/usr/bin/env bash
# Booking · picking a time: visit types, Dr. Dieter's week (New York and Lagos), closed days,
# and wrong requests. No sign-in needed.
source "$(dirname "$0")/lib.sh"
source "$(dirname "$0")/booking-lib.sh"
title "22 · Booking: pick a time"

section "What can be booked"
call GET /v1/consultations/types
check "Fit (30 min) and Strategy (75 min)" 200 types.0.key=fit types.0.minutes=30 \
  types.0.productSlug=fit-consultation types.1.key=strategy types.1.minutes=75

section "Dr. Dieter's week"
call GET "/v1/consultations/availability?visitType=fit&days=7&timeZone=America/New_York"
check "7 days, in New York time" 200 visitType.minutes=30 clinician.name="Dr. Dieter" \
  timeZone=America/New_York 'days.6.date~=^20' 'nextAvailable~=^20'
CLOSED="$(printf '%s' "$BODY" | node -e 'let s="";process.stdin.on("data",c=>s+=c).on("end",()=>{const d=JSON.parse(s).days;process.stdout.write(String(d.filter(x=>(x.weekday==="Thu"||x.weekday==="Sun")&&!x.closed).length))})')"
assert "Thursdays and Sundays are closed" "$([ "$CLOSED" = 0 ]; echo $?)"
LABELS="$(printf '%s' "$BODY" | node -e 'let s="";process.stdin.on("data",c=>s+=c).on("end",()=>{const d=JSON.parse(s).days;process.stdout.write(d.flatMap(x=>x.slots).every(x=>/^(9|10|11|1|2|3|4):(00|30) (AM|PM)$/.test(x.label))?"ok":"no")})')"
assert "Times on the half hour, 9–12 and 1–5" "$([ "$LABELS" = ok ]; echo $?)"
NY="$(free_slot fit 1 America/New_York)"
LAGOS="$(free_slot fit 1 Africa/Lagos)"
assert "The same first free time, whatever the zone" "$([ -n "$NY" ] && [ "$NY" = "$LAGOS" ]; echo $?)" "$NY vs $LAGOS"
call GET "/v1/consultations/availability?visitType=fit&days=3&timeZone=Africa/Lagos"
check "Lagos: labels in Lagos time" 200 timeZone=Africa/Lagos 'zoneLabel~=GMT\+1|WAT'
call GET "/v1/consultations/availability?visitType=strategy&days=7"
check "Strategy: 75-minute slots" 200 visitType.minutes=75

section "Wrong requests"
call GET "/v1/consultations/availability?visitType=massage"
check "Unknown visit type" 400
call GET "/v1/consultations/availability?visitType=fit&timeZone=Mars/Base"
check "Unknown time zone" 400
call GET "/v1/consultations/availability?visitType=fit&days=40"
check "At most 14 days at a time" 400

finish
