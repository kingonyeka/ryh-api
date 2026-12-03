#!/usr/bin/env bash
# Helpers for the assessment scripts (19–21). Sourced after lib.sh.

# The online answers from the designs (Tolu: moderate pattern).
GOAL='"lose_weight"'
BODY_ANSWER='{"heightCm":170,"weightKg":105,"dateOfBirth":"1984-03-14","units":"metric"}'
TRIED='["calorie_counting","keto_low_carb","gym_trainer","weight_loss_app"]'
BP='{"answer":"yes","medication":"yes_prescribed","medicationName":"Lisinopril, 10 mg once a day"}'
LATE=4
EMOTIONAL='"sometimes"'

# as_guest TOKEN: send the guest token with every request (empty = stop)
as_guest() {
  if [ -n "$1" ]; then EXTRA_HEADERS=("X-Assessment-Token: $1"); else EXTRA_HEADERS=(); fi
}

# answer ID KEY JSON_VALUE: PUT one answer
answer() { call PUT "/v1/assessments/$1/answers/$2" "{\"value\":$3}"; }

# answer_all ID: the six online answers above
answer_all() {
  answer "$1" main_goal "$GOAL"
  answer "$1" body "$BODY_ANSWER"
  answer "$1" tried_before "$TRIED"
  answer "$1" high_blood_pressure "$BP"
  answer "$1" late_eating "$LATE"
  answer "$1" emotional_eating "$EMOTIONAL"
}

# is_pdf FILE: 0 when FILE starts with %PDF-
is_pdf() { [ "$(head -c 5 "$1" 2>/dev/null)" = "%PDF-" ]; }
