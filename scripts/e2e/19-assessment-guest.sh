#!/usr/bin/env bash
# Assessment · a guest (no account): the questions, every answer saved, review, submit, the
# Metabolic-Weight Profile, "Download PDF" and "Email my profile" (with the PDF attached).
source "$(dirname "$0")/lib.sh"
source "$(dirname "$0")/assessment-lib.sh"
title "19 · Assessment: a guest"

section "The questions (public)"
call GET /v1/assessment/questions
check "6 questions in 3 sections, about 2 minutes" 200 total=6 sections.2.key=eating_habits \
  questions.0.key=main_goal questions.5.allowPreferNotToSay=true estimatedSeconds=120 scale.maxScore=32

section "Start without an account"
call POST /v1/assessments '{}'
check "Started, with a guest token to come back with" 201 assessment.status=draft \
  'guestToken~=^[A-Za-z0-9_-]{43}$' assessment.progress.total=6 'assessment.reference~=^RYH-A-'
ID="$(json assessment.id)"
GUEST="$(json guestToken)"
call GET "/v1/assessments/$ID"
check "Without the token: not found" 404 code=assessment_not_found
as_guest "$GUEST"

section "Question by question (each answer is saved: \"Saved\")"
answer "$ID" main_goal '"get_rich"'
check "Only the listed options" 400
answer "$ID" main_goal "$GOAL"
check "1 · Main goal saved" 200 skipped=false progress.answered=1 progress.nextQuestion=body
answer "$ID" body '{"heightCm":170,"weightKg":105,"dateOfBirth":"2014-01-01"}'
check "2 · Under 18 is refused" 400 errors.0.field=dateOfBirth
answer "$ID" body "$BODY_ANSWER"
check "2 · Height and weight saved: BMI worked out" 200 derived.bmi=36.3 'derived.age~=^4[0-9]$'
answer "$ID" tried_before '["nothing_yet","keto_low_carb"]'
check "3 · \"Nothing yet\" can't be combined" 400
answer "$ID" tried_before "$TRIED"
check "3 · What they've tried saved" 200 progress.answered=3
answer "$ID" high_blood_pressure "$BP"
check "4 · Blood pressure + medication saved" 200 value.medication=yes_prescribed
answer "$ID" late_eating 6
check "5 · Scale is 1–5" 400
answer "$ID" late_eating "$LATE"
check "5 · Late-night eating saved" 200
answer "$ID" emotional_eating null
check "6 · \"Prefer not to say\" (skipped)" 200 skipped=true progress.skipped=1
answer "$ID" emotional_eating "$EMOTIONAL"
check "6 · Changed my mind: answered" 200 progress.answered=6 progress.skipped=0 progress.nextQuestion=
answer "$ID" readiness 4
check "Dr. Dieter's questions are for the call" 403 code=question_for_call

section "Review and submit"
call GET "/v1/assessments/$ID"
check "Review: 6 of 6 answered, in order" 200 progress.answered=6 answers.0.questionKey=main_goal \
  answers.5.questionKey=emotional_eating hasProfile=false
call GET "/v1/assessments/$ID/profile"
check "No profile before submitting" 409 code=assessment_not_submitted
call POST "/v1/assessments/$ID/submit"
check "Submitted: a preliminary moderate profile" 200 stage=preliminary level.key=moderate \
  'score~=^1[3-9]$' maxScore=32 answered=6 total=12 recommendation.primary.slug=fit-consultation \
  banners.0.key=keep_taking_medication primaryGoal.key=lose_weight readiness=
SCORE="$(json score)"
call GET "/v1/assessments/$ID/profile"
check "The profile page" 200 "score=$SCORE" drivers.0.key=belly_waist 'standsOut.headline~=^Your weight is driven by' \
  summary.0.title="Goals & body" recommendation.alternatives.0.slug=strategy-consultation
answer "$ID" late_eating 1
check "Edit an answer after submitting (Edit on the review page)" 200
call GET "/v1/assessments/$ID/profile"
check "…the profile follows" 200 "score=$((SCORE - 3))"
answer "$ID" late_eating "$LATE"

section "Download PDF and Email my profile"
download "/v1/assessments/$ID/profile/pdf" "$WORK/profile.pdf"
assert "Download PDF (200)" "$([ "$STATUS" = 200 ]; echo $?)" "status $STATUS"
assert "…is a real PDF" "$(is_pdf "$WORK/profile.pdf"; echo $?)"
assert "…named reclaim-assessment-RYH-A-….pdf" \
  "$([[ "$(header content-disposition)" =~ filename=\"reclaim-assessment-RYH-A-[0-9A-F]{6}\.pdf\" ]]; echo $?)" \
  "content-disposition: $(header content-disposition)"
call POST "/v1/assessments/$ID/profile/email" '{}'
check "A guest must say where to send it" 400
before="$(mail_latest_id "$EMAIL")"
call POST "/v1/assessments/$ID/profile/email" "{\"email\":\"$EMAIL\",\"fullName\":\"$FIRST_NAME $LAST_NAME\"}"
check "Email my profile" 202 "sentTo=$EMAIL"
expect_mail_matching "Profile email with the PDF attached (comms)" "$EMAIL" "$before" \
  "^Your Metabolic-Weight Profile$" "not been reviewed by a doctor" "reclaim-assessment-RYH-A-.*application/pdf"
call POST "/v1/assessments/$ID/profile/email" '{}'
call POST "/v1/assessments/$ID/profile/email" '{}'
call POST "/v1/assessments/$ID/profile/email" '{}'
check "At most 3 an hour" 429 code=too_many_emails retryAfterSeconds=3600

section "Nobody else can see it"
as_guest "not-the-token"
call GET "/v1/assessments/$ID"
check "A wrong token: not found" 404
as_guest ""
call GET /v1/assessments/not-an-id
check "Not an ID" 400

finish
