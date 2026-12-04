#!/usr/bin/env bash
# Monitoring · the trace ID on every response, one trace from Kong through consultation and
# RabbitMQ to comms, log lines carrying it, metrics (requests, events, queues, outbox), errors
# reaching Sentry, product events reaching PostHog, and the dead-letter tool.
#
# Needs the local sink standing in for Grafana, Sentry and PostHog, and the services started
# with its settings (docs/observability.md, "Try it on your machine"):
#   pnpm otel:sink        (another terminal)
# Without the sink, every check here is skipped.
source "$(dirname "$0")/lib.sh"
source "$(dirname "$0")/assessment-lib.sh"
title "30 · Monitoring"

SINK="${OTEL_SINK_URL:-http://localhost:4318}"
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"

if ! curl -sf "$SINK/health" >/dev/null 2>&1; then
  skip "the sink isn't running on $SINK (pnpm otel:sink, then restart the services with its settings)"
  finish
  exit $?
fi

# sink_eval PATH EXPRESSION: fetch a sink answer (as d) and print what the JS expression gives
sink_eval() {
  curl -sS "$SINK$1" | node -e '
    let s = ""; process.stdin.on("data", (c) => (s += c)).on("end", () => {
      const d = JSON.parse(s);
      const v = eval(process.argv[1]);
      if (v !== undefined && v !== null) process.stdout.write(typeof v === "object" ? JSON.stringify(v) : String(v));
    });' "$2"
}

# wait_sink PATH EXPRESSION [SECONDS]: until the expression is true (spans and logs are sent
# every second or so with the sink settings, metrics every 5 s). Prints true or false.
wait_sink() {
  local i
  for ((i = 0; i < ${3:-20} * 2; i++)); do
    [ "$(sink_eval "$1" "Boolean($2)")" = "true" ] && { echo true; return; }
    sleep 0.5
  done
  echo false
}

# A W3C trace ID and parent span ID of our own, as a browser with tracing would send.
new_trace() {
  TRACE_ID="$(node -e 'process.stdout.write(require("crypto").randomBytes(16).toString("hex"))')"
  PARENT_ID="$(node -e 'process.stdout.write(require("crypto").randomBytes(8).toString("hex"))')"
  EXTRA_HEADERS=("traceparent: 00-$TRACE_ID-$PARENT_ID-01")
}

if [ "$(wait_sink /metrics 'd.names.includes("http.server.request.duration")' 10)" != "true" ]; then
  warn "No metrics from the services yet: were they restarted with the sink settings?"
fi

section "Every response names its trace (X-Trace-Id)"
new_trace
call GET /v1/assessment/questions
check "A normal request" 200
assert "…continues the caller's trace" "$([ "$(header x-trace-id)" = "$TRACE_ID" ]; echo $?)" \
  "x-trace-id is '$(header x-trace-id)', expected $TRACE_ID"
call GET /v1/assessments/00000000-0000-0000-0000-000000000000
check "An error tells the caller the trace to quote to support" 404 "traceId=$TRACE_ID"
EXTRA_HEADERS=()

section "One trace: Kong → consultation → RabbitMQ → comms"
call POST /v1/assessments '{}'
ID="$(json assessment.id)"
as_guest "$(json guestToken)"
answer_all "$ID"
call POST "/v1/assessments/$ID/submit" '{}'
check "A guest assessment, submitted" 200
GUEST_HEADER=("${EXTRA_HEADERS[@]}")
new_trace
EXTRA_HEADERS+=("${GUEST_HEADER[@]}")
call POST "/v1/assessments/$ID/profile/email" "{\"email\":\"$EMAIL\",\"fullName\":\"$FIRST_NAME $LAST_NAME\"}"
check "\"Email my profile\" (consultation saves an event; comms sends the email)" 202
EMAIL_TRACE="$TRACE_ID"
EXTRA_HEADERS=()

TYPE=consultation.profile.email_requested.v1
consumer="d.spans.find((s) => s.service === \"comms\" && s.name === \"process $TYPE\")"
ok="$(wait_sink "/traces/$EMAIL_TRACE" "$consumer" 30)"
assert "comms handled the event inside the same trace" "$([ "$ok" = true ]; echo $?)" \
  "no comms span in trace $EMAIL_TRACE: $(sink_eval "/traces/$EMAIL_TRACE" 'd.spans.map((s) => s.service + " " + s.name).join(", ")')"
server_route="$(sink_eval "/traces/$EMAIL_TRACE" 'd.spans.find((s) => s.service === "consultation" && s.kind === "server")?.attributes["http.route"]')"
assert "consultation's request span is named by its route" \
  "$([ "$server_route" = "/v1/assessments/:id/profile/email" ]; echo $?)" "route: '$server_route'"
linked="$(sink_eval "/traces/$EMAIL_TRACE" "(() => {
  const producer = d.spans.find((s) => s.service === \"consultation\" && s.name === \"publish $TYPE\");
  const consumer = $consumer;
  return Boolean(producer && consumer && consumer.parentSpanId === producer.spanId && producer.kind === \"producer\");
})()")"
assert "publish (consultation) → process (comms): the consumer is the publisher's child" \
  "$([ "$linked" = true ]; echo $?)" "spans: $(sink_eval "/traces/$EMAIL_TRACE" 'd.spans.map((s) => `${s.service}:${s.kind}:${s.name}`).join(", ")')"
db="$(sink_eval "/traces/$EMAIL_TRACE" 'd.spans.some((s) => s.service === "comms" && s.attributes["db.system.name"] === "postgresql" || s.attributes["db.system"] === "postgresql")')"
assert "Database queries made while handling it are in the trace" "$([ "$db" = true ]; echo $?)"
parent="$(sink_eval "/traces/$EMAIL_TRACE" 'd.spans.find((s) => s.service === "consultation" && s.kind === "server")?.parentSpanId')"
if [ "$(sink_eval /health 'd.protobuf.traces > 0')" = "true" ]; then
  assert "Kong added its own span in between (KONG_OTEL_ENDPOINT is set)" \
    "$([ -n "$parent" ] && [ "$parent" != "$PARENT_ID" ]; echo $?)" "consultation's parent: $parent"
else
  skip "Kong's own span (set KONG_OTEL_ENDPOINT=http://host.docker.internal:4318 and run pnpm infra:up)"
fi

section "Log lines carry the trace"
ok="$(wait_sink "/logs?traceId=$EMAIL_TRACE" 'd.logs.some((l) => l.service === "comms")' 15)"
assert "comms' log lines for this event are found by its trace ID" "$([ "$ok" = true ]; echo $?)"
SECRET="$(grep -m1 '^GATEWAY_SECRET=' "$ROOT/.env" 2>/dev/null | cut -d= -f2-)"
if [ -n "$SECRET" ]; then
  assert "No log line anywhere holds Kong's secret" "$(! curl -sS "$SINK/logs" | grep -qF -- "$SECRET"; echo $?)"
fi

section "Metrics (sent every 5 s with the sink settings)"
for check_metric in \
  'http.server.request.duration|d.points.some((p) => p.name === "http.server.request.duration" && p.job === "ryh-local/consultation" && p.attributes["http.route"])|Requests: count, speed and status, per route' \
  'ryh.events.published|d.points.some((p) => p.name === "ryh.events.published" && p.service === "consultation")|Events published' \
  'ryh.events.processed|d.points.some((p) => p.name === "ryh.events.processed" && p.attributes.queue === "comms.events" && p.attributes.outcome === "ok")|Events handled, by outcome' \
  'ryh.queue.messages|d.points.some((p) => p.name === "ryh.queue.messages" && p.attributes.queue === "comms.events.dead")|Queue sizes, dead-letter queues included' \
  'ryh.outbox.pending|d.points.some((p) => p.name === "ryh.outbox.pending" && p.service === "consultation")|Outbox backlog' \
  'nodejs.eventloop.delay.p99|d.points.some((p) => p.name === "nodejs.eventloop.delay.p99")|Node.js health (event loop, memory)'; do
  IFS='|' read -r name expression what <<<"$check_metric"
  ok="$(wait_sink /metrics "$expression" 15)"
  assert "$what ($name)" "$([ "$ok" = true ]; echo $?)"
done

section "Product events (PostHog), without health data"
ok="$(wait_sink /analytics "d.events.some((e) => e.event === \"assessment_submitted\" && e.properties.assessmentId === \"$ID\")" 20)"
assert "assessment_submitted reached PostHog" "$([ "$ok" = true ]; echo $?)"
props="$(sink_eval /analytics "JSON.stringify(d.events.find((e) => e.properties.assessmentId === \"$ID\"))")"
assert "…as a guest (no person profile), with no score, level or recommendation" \
  "$([[ "$props" == *"guest:$ID"* ]] && [[ "$props" != *score* ]] && [[ "$props" != *level* ]] && [[ "$props" != *recommendation* ]]; echo $?)" "$props"

section "Errors reach Sentry; dead letters can be listed, replayed and discarded"
rabbit() { # rabbit QUEUE BODY [MESSAGE_ID]: puts a message straight on a queue
  (cd "$ROOT/packages/events" && node --env-file-if-exists="$ROOT/.env" -e '
    const { connect } = require("amqplib");
    (async () => {
      const connection = await connect(process.env.RABBITMQ_URL);
      const channel = await connection.createConfirmChannel();
      channel.sendToQueue(process.argv[1], Buffer.from(process.argv[2]), { messageId: process.argv[3], persistent: true });
      await channel.waitForConfirms();
      await connection.close();
    })().catch((err) => { console.error(String(err)); process.exit(1); });' "$@")
}
dead() { (cd "$ROOT" && pnpm -s events:dead "$@" 2>&1); }

BAD_ID="e2e-unreadable-$(date +%s)"
rabbit comms.events "this is not an event" "$BAD_ID"
ok="$(wait_sink /errors 'd.errors.some((e) => e.tags.service === "comms" && e.tags.queue === "comms.events" && e.extra.message === "Unreadable message moved to the dead-letter queue")' 20)"
assert "A broken message on comms' queue is reported to Sentry (with its service and queue)" "$([ "$ok" = true ]; echo $?)"
listed="$(dead list comms.events)"
printf '%s\n' "$listed" | sed 's/^/     /' | head -6
assert "pnpm events:dead list comms.events shows it, with why it failed" \
  "$([[ "$listed" == *"$BAD_ID"*"(not an event)"*"SyntaxError"* ]]; echo $?)"
assert "pnpm events:dead list counts every service's dead letters" "$([[ "$(dead list)" == *"comms.events.dead"* ]]; echo $?)"
discarded="$(dead discard comms.events "$BAD_ID")"
assert "Discard it" "$([[ "$discarded" == "Discarded 1 event(s)"* ]]; echo $?)" "$discarded"
assert "…and it's gone" "$([[ "$(dead list comms.events)" != *"$BAD_ID"* ]]; echo $?)"

REPLAY_ID="$(node -e 'process.stdout.write(require("crypto").randomUUID())')"
REPLAY_TYPE="e2e.observability.replayed.v1"
rabbit comms.events.dead "{\"id\":\"$REPLAY_ID\",\"type\":\"$REPLAY_TYPE\",\"source\":\"e2e\",\"occurredAt\":\"$(date -u +%Y-%m-%dT%H:%M:%SZ)\",\"payload\":{}}" "$REPLAY_ID"
replayed="$(dead replay comms.events "$REPLAY_ID")"
assert "Replay a dead event (after fixing what made it fail)" "$([[ "$replayed" == "Replayed 1 event(s)"* ]]; echo $?)" "$replayed"
ok="$(wait_sink "/spans?name=process%20$REPLAY_TYPE" 'd.spans.some((s) => s.service === "comms" && s.attributes["messaging.message.id"] === "'"$REPLAY_ID"'")' 20)"
assert "comms handled the replayed event" "$([ "$ok" = true ]; echo $?)"

finish
