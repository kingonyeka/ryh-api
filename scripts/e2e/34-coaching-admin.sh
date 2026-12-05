#!/usr/bin/env bash
# Coaching · staff: the program editor (weeks, lessons, resources), a cohort whose sign-ups open
# later (with a welcome call), enrolling by hand, pausing and cancelling, permissions.
source "$(dirname "$0")/lib.sh"
source "$(dirname "$0")/commerce-lib.sh"
source "$(dirname "$0")/booking-lib.sh"
source "$(dirname "$0")/coaching-lib.sh"
title "34 · Coaching: staff screens"

coaching_staff
TOKEN="$STAFF"
section "The program editor"
call GET /v1/admin/coaching/program
check "12 weeks" 200 'weeks.11.week=12'
call PATCH /v1/admin/coaching/program/weeks/2 '{"summary":"Why blood sugar swings drive cravings.","lessons":[{"title":"Blood sugar 101","minutes":8}]}'
check "Week 2: summary and a lesson" 200 week=2 lessons.0.minutes=8
make_pdf "$WORK/guide.pdf"
upload_file POST /v1/admin/coaching/program/weeks/2/resources "$WORK/guide.pdf" application/pdf
check "A resource" 201 'id~=.'
call DELETE "/v1/admin/coaching/program/weeks/2/resources/$(json id)"
check "Removed" 204

section "A cohort whose sign-ups open later"
call POST /v1/admin/coaching/cohorts "{\"startsOn\":\"$(date_in 60)\",\"firstClassAt\":\"$(iso_in $((61 * 1440)))\",\"welcomeCallAt\":\"$(iso_in $((59 * 1440)))\",\"signupsOpenAt\":\"$(iso_in $((30 * 1440)))\",\"status\":\"open\"}"
check "12 classes and a welcome call" 201 classCount=12 'welcomeCallAt~=.' signupsOpen=false
LATER="$(json id)"
call PATCH "/v1/admin/coaching/cohorts/$LATER" '{"capacity":12}'
check "Capacity" 200 capacity=12
new_member coaching-later || { _record 0 "A new member" "status $STATUS"; finish; exit 1; }
MEMBER="$TOKEN"
USER_ID="$(node -p 'JSON.parse(Buffer.from(process.argv[1].split(".")[1],"base64url")).sub' "$TOKEN")"
call POST "/v1/coaching/cohorts/$LATER/holds"
check "Not open yet" 409 code=signups_not_open
call GET /v1/coaching/program
check "\"Sign-ups open soon\" on the landing page" 200 'nextSignupsOpenAt~=.'

section "Enrol by hand, pause, cancel"
TOKEN="$STAFF"
call POST "/v1/admin/coaching/cohorts/$LATER/enrolments" "{\"userId\":\"$USER_ID\",\"displayName\":\"Guest of Dr. Dieter\"}"
check "Enrolled by hand" 201 status=active
E="$(json id)"
call PATCH "/v1/admin/coaching/enrolments/$E" '{"status":"paused"}'
check "Paused" 200 status=paused
TOKEN="$MEMBER"
call GET "/v1/coaching/enrolments/$E/assignments/1"
check "Paused: the course is locked" 403 code=enrolment_paused
TOKEN="$STAFF"
call PATCH "/v1/admin/coaching/enrolments/$E" '{"status":"cancelled"}'
check "Cancelled" 200 status=cancelled
call PATCH "/v1/admin/coaching/cohorts/$LATER" '{"status":"cancelled"}'
check "Cohort cancelled" 200 status=cancelled

section "Permissions"
call GET /v1/admin/coaching/waitlist
check "The waitlist (staff)" 200
TOKEN="$MEMBER"
call GET /v1/admin/coaching/cohorts
check "Members can't open staff screens" 403
TOKEN=""
call GET /v1/admin/coaching/cohorts
check "Signed out: no" 401
finish
