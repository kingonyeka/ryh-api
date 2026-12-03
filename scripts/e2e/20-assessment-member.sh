#!/usr/bin/env bash
# Assessment · a signed-in member: resume an unfinished one, submit, the dashboard's latest
# profile, Reports, email to the account address, start again, and claim a guest assessment.
source "$(dirname "$0")/lib.sh"
source "$(dirname "$0")/assessment-lib.sh"
title "20 · Assessment: a member"

ensure_member

section "Start, leave, come back"
call POST /v1/assessments '{"restart":true}'
check "Started (no guest token for members)" 201 guestToken= assessment.claimed=true
ID="$(json assessment.id)"
answer "$ID" main_goal "$GOAL"
answer "$ID" body "$BODY_ANSWER"
call POST /v1/assessments '{}'
check "Coming back resumes the same one" 200 "assessment.id=$ID" assessment.progress.answered=2 \
  assessment.progress.nextQuestion=tried_before

section "Finish and submit"
answer "$ID" tried_before "$TRIED"
answer "$ID" high_blood_pressure "$BP"
answer "$ID" late_eating "$LATE"
answer "$ID" emotional_eating "$EMOTIONAL"
call POST "/v1/assessments/$ID/submit"
check "Profile" 200 stage=preliminary level.key=moderate
call GET /v1/assessments/latest
check "Dashboard: \"Your assessment profile\"" 200 "assessment.id=$ID" profile.level.key=moderate
call GET /v1/assessments
check "Reports: my assessments, newest first" 200 "assessments.0.id=$ID" assessments.0.status=submitted

section "Email my profile (to the account address)"
before="$(mail_latest_id "$EMAIL")"
call POST "/v1/assessments/$ID/profile/email" '{"email":"someone@else.example"}'
check "Sent to the account email, not another address" 202 "sentTo=$EMAIL"
expect_mail_matching "Profile email with the PDF (comms)" "$EMAIL" "$before" \
  "^Your Metabolic-Weight Profile$" "Hi $FIRST_NAME" "application/pdf"

section "A guest assessment becomes mine after signing up"
SAVED_TOKEN="$TOKEN"
TOKEN=""
call POST /v1/assessments '{}'
GUEST_ID="$(json assessment.id)"
GUEST="$(json guestToken)"
as_guest "$GUEST"
answer "$GUEST_ID" main_goal '"more_energy"'
as_guest ""
TOKEN="$SAVED_TOKEN"
call POST "/v1/assessments/$GUEST_ID/claim"
check "Needs the guest token" 400 code=guest_token_required
as_guest "$GUEST"
call POST "/v1/assessments/$GUEST_ID/claim"
check "Claimed" 200 claimed=true progress.answered=1
TOKEN=""
call GET "/v1/assessments/$GUEST_ID"
check "The guest token stops working" 404
as_guest ""
TOKEN="$SAVED_TOKEN"
call GET "/v1/assessments/$GUEST_ID"
check "…and it's mine now" 200 answers.0.value=more_energy

section "Members' rules"
call PUT "/v1/assessments/$ID/answers/readiness" '{"value":4}'
check "Dr. Dieter's questions stay for the call" 403 code=question_for_call
call GET /v1/admin/assessments
check "Members can't use the admin side" 403

finish
