#!/usr/bin/env bash
# Coaching · live classes: the lobby, joining (10 min before), Dr. Dieter's host link, ending the
# class, the rating, the recording → video service (Vimeo) → "Watch replay", the transcript,
# moving and cancelling a class, the calendar feed.
# CLASSES_PROVIDER=fake: a test room page; every class "is recorded".
source "$(dirname "$0")/lib.sh"
source "$(dirname "$0")/commerce-lib.sh"
source "$(dirname "$0")/booking-lib.sh"
source "$(dirname "$0")/coaching-lib.sh"
title "32 · Coaching: live classes and replays"

coaching_staff
new_cohort
new_member coaching-class || { _record 0 "A new member" "status $STATUS"; finish; exit 1; }
MEMBER="$TOKEN"
join_cohort 1

section "Before the class"
call GET "/v1/coaching/sessions/$WEEK1"
check "The lobby" 200 week=1 state=upcoming coach.name="Dr. Dieter" recorded=true
call POST "/v1/coaching/sessions/$WEEK1/join"
check "Too early to join" 409 code=class_not_open
call POST /v1/coaching/calendar
check "A calendar link (Google, Apple, Outlook)" 200 'url~=\.ics$' 'googleUrl~=google' 'webcalUrl~=^webcal:'
FEED="$(json url)"
call GET "${FEED#"$API"}"
check "The calendar feed (no sign-in: the link is the key)" 200

section "Staff move week 1 to now: the class is live"
TOKEN="$STAFF"
call PATCH "/v1/admin/coaching/sessions/$WEEK1" "{\"startsAt\":\"$(iso_in -5)\"}"
check "Moved (members are told)" 200
call POST "/v1/admin/coaching/sessions/$WEEK1/join"
check "Dr. Dieter opens the class (host: recording starts)" 200 'roomUrl~=.' 'token~=.'

TOKEN="$MEMBER"
call GET "/v1/coaching/sessions/$WEEK1"
check "Live" 200 state=live
call POST "/v1/coaching/sessions/$WEEK1/join" '{"name":"Test M."}'
check "Join class" 200 'roomUrl~=/dev-room/' 'token~=.'
call PUT "/v1/coaching/sessions/$WEEK1/rating" '{"rating":5}'
check "\"How useful was tonight's class?\"" 200 rating=5

section "Dr. Dieter ends the class"
TOKEN="$STAFF"
call POST "/v1/admin/coaching/sessions/$WEEK1/end"
check "Ended" 200 'endedAt~=.'
call GET "/v1/admin/coaching/sessions/$WEEK1/attendance"
check "Attendance and ratings" 200 attended=1 averageRating=5
make_pdf "$WORK/slides.pdf"
upload_file POST "/v1/admin/coaching/sessions/$WEEK1/slides" "$WORK/slides.pdf" application/pdf
check "Slides added" 201 'url~=.'
call POST "/v1/admin/coaching/sessions/$WEEK1/replay/check"
check "The recording goes to the video service" 200 'replay.status~=processing|ready'

section "Replay (coaching → video → Vimeo → coaching)"
TOKEN="$MEMBER"
call POST "/v1/coaching/sessions/$WEEK1/join"
check "Can't join an ended class" 409 code=class_over
info "waiting for the video service to import it (its job runs every JOBS_INTERVAL_MS)"
ready=0
for _ in $(seq 1 45); do
  call GET "/v1/coaching/enrolments/$ENROLMENT/replays"
  if node -e 'const b=JSON.parse(process.argv[1]);process.exit(b.replays.some(r=>r.week===1&&r.replay.ready)?0:1)' "$BODY"; then ready=1; break; fi
  sleep 4
done
assert "Replay ready (needs RabbitMQ and the video service)" "$((1 - ready))"
if [ "$ready" = 1 ]; then
  call POST "/v1/coaching/sessions/$WEEK1/replay"
  check "Watch replay: the private player, the slides" 200 'playerUrl~=.' 'slides.url~=.' positionSeconds=0
  call PUT "/v1/coaching/sessions/$WEEK1/replay/progress" '{"positionSeconds":120}'
  check "Where they stopped" 200 positionSeconds=120
  call GET "/v1/coaching/sessions/$WEEK1/transcript"
  check "The transcript" 200 'text~=Dr. Dieter'
fi

section "Staff cancel week 2"
TOKEN="$STAFF"
call GET "/v1/admin/coaching/cohorts/$COHORT"
WEEK2="$(node -p 'JSON.parse(process.argv[1]).sessions.find(s=>s.week===2).id' "$BODY")"
call POST "/v1/admin/coaching/sessions/$WEEK2/cancel" '{"reason":"Dr. Dieter is travelling"}'
check "Cancelled (members are told)" 200 'cancelledAt~=.'
TOKEN="$MEMBER"
call GET "/v1/coaching/enrolments/$ENROLMENT/schedule"
check "The schedule shows it" 200 schedule~=. 'sessions.1.cancelled=true'
finish
