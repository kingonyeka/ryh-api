#!/usr/bin/env bash
# Assessment · Dr. Dieter's side (local only): the 12 questions, a member's answers, recording
# the 6 call answers, completing the full profile, and locking it for the member.
source "$(dirname "$0")/lib.sh"
source "$(dirname "$0")/assessment-lib.sh"
title "21 · Assessment: Dr. Dieter's side"

if ! staff_sign_in; then
  skip "Needs a local super admin (pnpm staff:create): run against localhost with identity's database migrated"
  finish
  exit 0
fi
ensure_member
MEMBER_TOKEN="$TOKEN"

section "Setup: $FIRST_NAME submits the online half"
call POST /v1/assessments '{"restart":true}'
ID="$(json assessment.id)"
answer_all "$ID"
call POST "/v1/assessments/$ID/submit"
check "Preliminary profile" 200 stage=preliminary answered=6
TOKEN="$STAFF_TOKEN"

section "Before the call"
call GET /v1/admin/assessment/questions
check "All 12 questions, 6 for the call" 200 questions.11.key=readiness questions.6.source=call
call GET "/v1/admin/assessments?status=submitted&limit=5"
check "Submitted assessments" 200 'total~=^[1-9]'
call GET "/v1/admin/assessments/$ID"
check "The member's answers and what's left to ask" 200 status=submitted callQuestionsOpen.0=measurements \
  callQuestionsOpen.5=readiness profile.stage=preliminary

section "During the call: Dr. Dieter's questions, answered out loud"
put() { call PUT "/v1/admin/assessments/$ID/answers/$1" "{\"value\":$2}"; }
put measurements '{"waistCm":108,"goalWeightKg":85,"bloodPressure":"142/90"}'
check "Measurements (waist ÷ height worked out)" 200 derived.waistToHeight=0.64
put energy_crashes 4
check "Energy crashes" 200
put lifestyle '{"activity":"low","sleepHours":6,"stress":"high"}'
check "Activity, sleep, stress" 200
put life_stage '"perimenopause"'
check "Life stage" 200
put blood_sugar_history '"borderline"'
check "Blood sugar history" 200
put readiness 9
check "Readiness is 1–5" 400
put readiness 4
check "Readiness" 200

section "After the call: the full profile"
call POST "/v1/admin/assessments/$ID/complete"
check "Completed: 12 of 12, readiness, every driver" 200 stage=complete answered=12 readiness.score=4 \
  'drivers.4.score~=^[0-9]' level.key=high recommendation.primary.slug=strategy-consultation
download "/v1/admin/assessments/$ID/profile/pdf" "$WORK/full.pdf"
assert "Staff can download it" "$([ "$STATUS" = 200 ] && is_pdf "$WORK/full.pdf"; echo $?)" "status $STATUS"

section "The member sees it, and can't change it now"
TOKEN="$MEMBER_TOKEN"
call GET "/v1/assessments/$ID/profile"
check "Full profile" 200 stage=complete answered=12 measurements.goalWeightKg=85
call PUT "/v1/assessments/$ID/answers/late_eating" '{"value":2}'
check "Locked after Dr. Dieter completed it" 409 code=assessment_completed

finish
