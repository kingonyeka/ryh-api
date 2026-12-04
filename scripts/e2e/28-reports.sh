#!/usr/bin/env bash
# Reports (local only): a member with an assessment books and pays; the visit is moved to "now"
# (straight in the local database); they check in (agreeing to the transcript), Dr. Dieter admits
# them, both join, the call ends. Then: transcript → AI draft (fake locally, Claude when
# AI_PROVIDER=anthropic) → Dr. Dieter confirms the call answers (12 of 12) → edits → publishes →
# "Your report is ready" email → the member reads it and downloads the PDF.
source "$(dirname "$0")/lib.sh"
source "$(dirname "$0")/commerce-lib.sh"
source "$(dirname "$0")/assessment-lib.sh"
source "$(dirname "$0")/booking-lib.sh"
title "28 · Reports: after the call"

if ! staff_sign_in || ! local_sql "SELECT 1 AS ok" >/dev/null; then
  skip "Needs localhost, a local super admin (pnpm staff:create) and the local database"
  finish
  exit 0
fi
DR_TOKEN="$STAFF_TOKEN"
# Earlier runs' visits that were moved to "now": out of the way.
local_sql "UPDATE bookings SET status = 'cancelled' WHERE full_name = 'E2E Reports' AND status = 'confirmed'" >/dev/null

new_member reports || { _record 0 "A new member" "status $STATUS"; finish; exit 1; }
MEMBER_TOKEN="$TOKEN"

section "Assessment, booking, payment"
call POST /v1/assessments '{}'
A_ID="$(json assessment.id)"
answer_all "$A_ID"
call POST "/v1/assessments/$A_ID/submit"
check "Assessment submitted (6 of 12)" 200 answered=6
SLOT="$(free_slot_after 3 fit 1)"
call POST /v1/bookings "{\"visitType\":\"fit\",\"startsAt\":\"$SLOT\",\"timeZone\":\"America/Chicago\",\"assessmentId\":\"$A_ID\"}" >/dev/null
BOOKING="$(json booking.id)"
call PUT "/v1/bookings/$BOOKING/details" "{\"fullName\":\"E2E Reports\",\"email\":\"$M_EMAIL\",\"phone\":\"$M_PHONE\"}" >/dev/null
METADATA="$(json checkout.metadata)"
with_key "$(new_key)" POST /v1/checkout "{\"currency\":\"USD\",\"items\":[{\"productId\":\"$(product_id fit-consultation)\",\"metadata\":$METADATA}]}" >/dev/null
URL="$(json payment.checkoutUrl)"
fake_payments_on "$URL"
press "$URL" pay >/dev/null
wait_for_status "/v1/bookings/$BOOKING" status confirmed
check "Booked and paid" 200 status=confirmed visit.state=scheduled

section "The call (moved to now)"
local_sql "UPDATE bookings SET starts_at = date_trunc('minute', now()) + interval '5 minutes', ends_at = date_trunc('minute', now()) + interval '35 minutes' WHERE id = '$BOOKING'" >/dev/null
call POST "/v1/bookings/$BOOKING/visit/check-in" '{"transcriptConsent":true}'
check "Checked in, transcript OK'd" 200 state=waiting canCheckIn=true
TOKEN="$DR_TOKEN"
call POST "/v1/admin/visits/$BOOKING/join"
check "Dr. Dieter joins (owner): the member agreed to the transcript" 200 transcriptConsent=true 'token~=.'
call POST "/v1/admin/visits/$BOOKING/admit"
check "Admitted" 200 visit.state=admitted
TOKEN="$MEMBER_TOKEN"
call GET "/v1/bookings/$BOOKING/visit"
check "Waiting room: \"Dr. Dieter is ready\"" 200 admitted=true clinician.inRoom=true
call POST "/v1/bookings/$BOOKING/visit/join"
check "The member joins" 200 'roomUrl~=.' 'token~=.'
TOKEN="$DR_TOKEN"
call GET "/v1/admin/visits/$BOOKING/report"
check "No report while the call is on" 200 status=awaiting_transcript
call POST "/v1/admin/visits/$BOOKING/complete"
check "End visit" 200 visit.state=completed

section "Transcript → AI draft"
call POST "/v1/admin/visits/$BOOKING/report/draft"
check "Nothing to draft yet" 409 code=nothing_to_draft
call PUT "/v1/admin/visits/$BOOKING/report/notes" '{"clinicianNotes":"Agreed: protein at breakfast, 20-minute walk after dinner. Recommend the 12-week Reset."}'
check "Dr. Dieter's notes" 200
VTT='WEBVTT\n\n00:00:01.000 --> 00:00:04.000\n<v Dr. Dieter>How often do you crash after lunch?</v>\n\n00:00:04.500 --> 00:00:09.000\n<v Member>Most days, about four times a week. My waist is 98 cm and I sleep about six hours.</v>\n\n00:00:09.500 --> 00:00:12.000\n<v Member>I am ready, maybe a four out of five.</v>'
call PUT "/v1/admin/visits/$BOOKING/transcript" "{\"text\":\"$VTT\"}"
check "Transcript pasted (WebVTT → text)" 200 transcript.available=true transcript.source=manual 'transcript.text~=^Dr\. Dieter: How often'
for _ in $(seq 1 60); do
  call GET "/v1/admin/visits/$BOOKING/report" >/dev/null
  [ "$(json status)" = drafting ] || break
  sleep 1
done
check "Draft ready (AI_PROVIDER=fake: a test draft; anthropic: Claude)" 200 status=draft_ready 'content.summary~=.' 'draft.model~=.'
info "draft model: $(json draft.model) · suggested call answers: $(json draft.callAnswers | head -c 200)"

section "Dr. Dieter confirms the call answers: 12 of 12"
call POST "/v1/admin/visits/$BOOKING/report/answers" '{"answers":[{"questionKey":"measurements","value":{"waistCm":98}},{"questionKey":"energy_crashes","value":4},{"questionKey":"lifestyle","value":{"activity":"low","sleepHours":6,"stress":"high"}},{"questionKey":"life_stage","value":"none"},{"questionKey":"blood_sugar_history","value":"not_checked"},{"questionKey":"readiness","value":4}]}'
check "Assessment complete" 200 profile.answered=12 profile.total=12 profile.stage=complete

section "Edit and publish"
CONTENT='{"summary":"Thanks for a great call. Small, steady changes first.","whatWeFound":[{"title":"Energy dips after lunch","detail":"About four days a week."}],"plan":[{"area":"nutrition","title":"Protein at breakfast","detail":"Every day."},{"area":"activity","title":"Walk after dinner","detail":"20 minutes."}],"nextSteps":["Start on Monday."],"recommendation":{"offerSlug":"12-week-reset","reason":"We agreed the Reset fits you."},"followUp":"Check in after 4 weeks."}'
call PUT "/v1/admin/visits/$BOOKING/report" "{\"content\":$CONTENT}"
check "Edited" 200 content.recommendation.offerSlug=12-week-reset
TOKEN="$MEMBER_TOKEN"
call GET /v1/reports
check "The member sees nothing before it's published" 200 reports=[]
TOKEN="$DR_TOKEN"
before="$(mail_latest_id "$M_EMAIL")"
call POST "/v1/admin/visits/$BOOKING/report/publish"
check "Published" 200 status=published 'publishedAt~=^20'
REPORT="$(json id)"
expect_mail_matching "\"Your report is ready\" email, without the report in it (comms)" "$M_EMAIL" "$before" \
  "^Your consultation report is ready$" "/reports/$REPORT"
if printf '%s' "$MAIL_TEXT" | grep -q "Protein at breakfast"; then _record 0 "The email carries no health details" "found plan text"; else _record 1 "The email carries no health details"; fi

section "The member reads it"
TOKEN="$MEMBER_TOKEN"
call GET /v1/reports
check "\"Reports\"" 200 "reports.0.id=$REPORT" 'reports.0.summary~=Small, steady'
call GET "/v1/reports/$REPORT"
check "The report (no private notes)" 200 content.followUp="Check in after 4 weeks." privateNotes=
download "/v1/reports/$REPORT/pdf" "$WORK/report.pdf"
assert "\"Share\" downloads the PDF" "$([ "$STATUS" = 200 ] && is_pdf "$WORK/report.pdf"; echo $?)" "status $STATUS"
TOKEN=""
call GET "/v1/reports/$REPORT"
check "Signed out: no" 401

finish
