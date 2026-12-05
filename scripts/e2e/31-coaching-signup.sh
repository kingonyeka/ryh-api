#!/usr/bin/env bash
# Coaching · sign-up: the landing page, "Pick your start date", hold a place (15 min), pay in
# full through commerce, "You're in" (email), the dashboard; a second member on 3 instalments;
# a full cohort; the waitlist.
source "$(dirname "$0")/lib.sh"
source "$(dirname "$0")/commerce-lib.sh"
source "$(dirname "$0")/booking-lib.sh"
source "$(dirname "$0")/coaching-lib.sh"
title "31 · Coaching: sign-up and payment"

coaching_staff

section "Anyone: the landing page"
TOKEN=""
call GET /v1/coaching/program
check "The program, its 12 weeks, Dr. Dieter" 200 program.slug=12-week-reset program.maxPeople=15 \
  'weeks.11.title~=.' program.coach.name="Dr. Dieter"

new_cohort 2
TOKEN=""
call GET /v1/coaching/cohorts
check "\"Pick your start date\": the new cohort, 2 places" 200 'cohorts.0.id~=.'

section "A member holds a place and pays in full"
new_member coaching-a || { _record 0 "A new member" "status $STATUS"; finish; exit 1; }
A_TOKEN="$TOKEN"
A_EMAIL="$M_EMAIL"
call POST "/v1/coaching/cohorts/$COHORT/holds"
check "Hold" 201 'holdId~=.'
call DELETE "/v1/coaching/holds/$(json holdId)"
check "\"Back\": the place is let go" 204
before="$(mail_latest_id "$A_EMAIL")"
join_cohort 1
expect_mail_matching "\"You're in\" email" "$A_EMAIL" "$before" "You're in"
call GET "/v1/coaching/enrolments/$ENROLMENT"
check "The dashboard" 200 status=active progress.of=12 cohort.capacity=2 'weeks.0.title~=.'
call POST "/v1/coaching/cohorts/$COHORT/holds"
check "Already in: no second place" 409 code=already_enrolled

section "Another member pays in 3 instalments"
new_member coaching-b || { _record 0 "A new member" "status $STATUS"; finish; exit 1; }
join_cohort 3
call GET "/v1/orders/$ORDER"
check "3 instalments of \$549" 200 paymentPlan=installments installmentCount=3 installments.0.amount=54900

section "The cohort is full: the waitlist"
new_member coaching-c || { _record 0 "A new member" "status $STATUS"; finish; exit 1; }
call POST "/v1/coaching/cohorts/$COHORT/holds"
check "Full" 409 code=cohort_full
call POST /v1/coaching/waitlist '{}'
check "On the waitlist" 201 onWaitlist=true 'position~=^[0-9]+$'
call GET /v1/coaching/me
check "Shown on the dashboard" 200 onWaitlist=true
call DELETE /v1/coaching/waitlist
check "Leave the waitlist" 204

TOKEN="$STAFF"
call GET "/v1/admin/coaching/cohorts/$COHORT"
check "Staff see both members" 200 members=2 placesLeft=0
finish
