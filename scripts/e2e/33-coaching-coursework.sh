#!/usr/bin/env bash
# Coaching · assignments and quizzes: staff set week 1's assignment (with a template) and quiz;
# after the class the member saves a draft, attaches a file, submits; Dr. Dieter reviews it
# ("You have feedback" email); the 5-question quiz: fail, retake, pass (80%).
source "$(dirname "$0")/lib.sh"
source "$(dirname "$0")/commerce-lib.sh"
source "$(dirname "$0")/booking-lib.sh"
source "$(dirname "$0")/coaching-lib.sh"
title "33 · Coaching: assignments and quizzes"

coaching_staff
TOKEN="$STAFF"
section "Staff: week 1's assignment and quiz"
call PUT /v1/admin/coaching/program/weeks/1/assignment '{"title":"Where does your weight sit?","instructions":"Measure your waist and hips.","questions":[{"prompt":"What did you measure?"},{"prompt":"What surprised you?"}],"lookFor":["Waist-to-hip ratio"],"minutes":15}'
check "Assignment" 200 week=1
make_pdf "$WORK/template.pdf"
upload_file POST /v1/admin/coaching/program/weeks/1/assignment/template "$WORK/template.pdf" application/pdf
check "Its template" 201 'url~=.'
QUIZ='{"title":"Week 1 check-in","passPercent":80,"questions":['
for i in 1 2 3 4 5; do
  QUIZ+="{\"prompt\":\"Question $i\",\"options\":[{\"text\":\"Right\"},{\"text\":\"Wrong\"}],\"answer\":0,\"explanation\":\"Because $i\"}"
  [ "$i" -lt 5 ] && QUIZ+=','
done
QUIZ+=']}'
call PUT /v1/admin/coaching/program/weeks/1/quiz "$QUIZ"
check "Quiz: 5 questions" 200 week=1

new_cohort
new_member coaching-work || { _record 0 "A new member" "status $STATUS"; finish; exit 1; }
MEMBER="$TOKEN"
M="$M_EMAIL"
join_cohort 1
A="/v1/coaching/enrolments/$ENROLMENT/assignments/1"
call PUT "$A" '{"answers":{"q1":"x"}}'
check "Opens after the class" 409 code=assignment_not_open

section "Week 1's class happens"
TOKEN="$STAFF"
call PATCH "/v1/admin/coaching/sessions/$WEEK1" "{\"startsAt\":\"$(iso_in -5)\"}"
call POST "/v1/admin/coaching/sessions/$WEEK1/end"
check "Class ended" 200

section "The assignment"
TOKEN="$MEMBER"
call GET "$A"
check "Instructions, template, due date" 200 state=open 'template.url~=.' 'dueAt~=.'
call PUT "$A" '{"answers":{"q1":"Waist 34in, hips 40in"}}'
check "Save draft" 200 state=draft
make_photo "$WORK/log.png"
upload_file POST "$A/files" "$WORK/log.png" image/png
check "Attach a photo of the log" 201 'url~=.'
printf 'MZ not a pdf' >"$WORK/evil.pdf"
upload_file POST "$A/files" "$WORK/evil.pdf" application/pdf
check "Only real PDF, PNG or JPG files" 415 code=file_type_not_allowed
call POST "$A/submit"
check "Every question first" 400 code=answers_missing
call PUT "$A" '{"answers":{"q2":"The ratio"}}'
call POST "$A/submit"
check "Submitted" 200 state=submitted

section "Dr. Dieter reviews it"
TOKEN="$STAFF"
call GET "/v1/admin/coaching/submissions?cohortId=$COHORT"
check "His queue" 200 'submissions.0.id~=.'
SUB="$(json submissions.0.id)"
before="$(mail_latest_id "$M")"
call POST "/v1/admin/coaching/submissions/$SUB/review" '{"feedback":"Great start.","focusNext":"Protein at breakfast"}'
check "Feedback" 200 status=reviewed
expect_mail_matching "\"You have feedback\" email" "$M" "$before" "reviewed your Week 1 assignment"
TOKEN="$MEMBER"
call GET "$A"
check "The member sees it" 200 state=reviewed submission.feedback="Great start."

section "The quiz"
call POST "/v1/coaching/enrolments/$ENROLMENT/quizzes/1/attempts"
check "Start" 201 total=5 passPercent=80
ATTEMPT="$(json attemptId)"
for q in 1 2 3; do call PUT "/v1/coaching/quiz-attempts/$ATTEMPT/answers" "{\"questionKey\":\"q$q\",\"option\":\"a\"}"; done
for q in 4 5; do call PUT "/v1/coaching/quiz-attempts/$ATTEMPT/answers" "{\"questionKey\":\"q$q\",\"option\":\"b\"}"; done
call POST "/v1/coaching/quiz-attempts/$ATTEMPT/submit"
check "3/5: not passed, with explanations" 200 result.scorePercent=60 result.passed=false 'result.review.3.explanation=Because 4'
call POST "/v1/coaching/enrolments/$ENROLMENT/quizzes/1/attempts"
check "Retake" 201
ATTEMPT="$(json attemptId)"
for q in 1 2 3 4 5; do call PUT "/v1/coaching/quiz-attempts/$ATTEMPT/answers" "{\"questionKey\":\"q$q\",\"option\":\"a\"}"; done
call POST "/v1/coaching/quiz-attempts/$ATTEMPT/submit"
check "5/5: passed" 200 result.scorePercent=100 result.passed=true
call GET "/v1/coaching/enrolments/$ENROLMENT/quizzes"
check "Best score counts; 1 retake" 200 stats.passed=1 stats.retakesUsed=1
TOKEN="$STAFF"
call GET "/v1/admin/coaching/cohorts/$COHORT/quiz-results"
check "Dr. Dieter sees the results" 200 members.0.weeks.0.scorePercent=100
finish
