#!/bin/sh
# Fills in kong.template.yml from environment variables, then starts Kong as usual.
set -eu

: "${IDENTITY_URL:?IDENTITY_URL is required, e.g. http://host.docker.internal:3001}"
: "${CORS_ORIGINS:?CORS_ORIGINS is required, e.g. http://localhost:3000}"
: "${GATEWAY_SECRET:?GATEWAY_SECRET is required (the shared secret Kong sends to services)}"
# Services that aren't deployed everywhere yet get an address that never answers, so Kong still
# starts; their routes reply 502/503 until the real URL is set.
: "${VIDEO_URL:=http://video.invalid}"
: "${COACHING_URL:=http://coaching.invalid}"
: "${COMMS_URL:=http://comms.invalid}"
: "${COMMERCE_URL:=http://commerce.invalid}"
: "${CONSULTATION_URL:=http://consultation.invalid}"

# The secret is placed inside the config as-is, so only allow safe characters (base64/base64url).
case "$GATEWAY_SECRET" in
  *[!A-Za-z0-9+/=_-]*) echo "GATEWAY_SECRET may only contain letters, digits and + / = _ -" >&2; exit 1 ;;
esac
if [ "${#GATEWAY_SECRET}" -lt 32 ]; then
  echo "GATEWAY_SECRET must be at least 32 characters" >&2; exit 1
fi

# "https://a.com, https://b.com" -> https://a.com', 'https://b.com (the template adds the outer quotes)
origins=$(printf '%s' "$CORS_ORIGINS" | tr -d " '" | sed "s/,/', '/g")

sed -e "s|\${IDENTITY_URL}|${IDENTITY_URL}|g" \
  -e "s|\${VIDEO_URL}|${VIDEO_URL}|g" \
  -e "s|\${COACHING_URL}|${COACHING_URL}|g" \
  -e "s|\${COMMS_URL}|${COMMS_URL}|g" \
  -e "s|\${COMMERCE_URL}|${COMMERCE_URL}|g" \
  -e "s|\${CONSULTATION_URL}|${CONSULTATION_URL}|g" \
  -e "s|\${CORS_ORIGINS}|${origins}|g" \
  -e "s|\${GATEWAY_SECRET}|${GATEWAY_SECRET}|g" \
  /kong/kong.template.yml > /tmp/kong.yml

# Tracing (optional). With OTEL_EXPORTER_OTLP_ENDPOINT set (Grafana Cloud, the same value as the
# services), Kong starts each request's trace and passes it on (W3C traceparent), so one trace
# shows Kong → service → RabbitMQ → the next service. Unset: nothing changes.
if [ -n "${OTEL_EXPORTER_OTLP_ENDPOINT:-}" ]; then
  endpoint="${OTEL_EXPORTER_OTLP_ENDPOINT%/}"
  case "$endpoint" in
    http://*|https://*) ;;
    *) echo "OTEL_EXPORTER_OTLP_ENDPOINT must start with http:// or https://" >&2; exit 1 ;;
  esac
  case "$endpoint" in
    *[!A-Za-z0-9:/._-]*) echo "OTEL_EXPORTER_OTLP_ENDPOINT has unexpected characters" >&2; exit 1 ;;
  esac
  environment="${DEPLOY_ENV:-local}"
  case "$environment" in
    *[!a-z0-9-]*) echo "DEPLOY_ENV may only contain a-z, 0-9 and -" >&2; exit 1 ;;
  esac
  sample_rate="${OTEL_TRACES_SAMPLE_RATE:-1}"
  case "$sample_rate" in
    *[!0-9.]*|'') echo "OTEL_TRACES_SAMPLE_RATE must be a number from 0 to 1" >&2; exit 1 ;;
  esac

  # "Authorization=Basic%20abc,X-Other=1" (Grafana's format) -> one YAML line per header.
  headers=""
  old_ifs=$IFS
  IFS=','
  for pair in ${OTEL_EXPORTER_OTLP_HEADERS:-}; do
    key="${pair%%=*}"
    value=$(printf '%s' "${pair#*=}" | sed -e 's/%20/ /g' -e 's/%3[Dd]/=/g' -e 's/%2[Bb]/+/g' -e 's|%2[Ff]|/|g')
    case "$key" in ''|*[!A-Za-z0-9-]*) echo "OTEL_EXPORTER_OTLP_HEADERS: bad header name" >&2; exit 1 ;; esac
    case "$value" in *[!A-Za-z0-9\ +/=._:-]*) echo "OTEL_EXPORTER_OTLP_HEADERS: bad header value" >&2; exit 1 ;; esac
    headers="${headers}
        ${key}: '${value}'"
  done
  IFS=$old_ifs

  # Appended to the global plugins (the last section of kong.template.yml).
  {
    printf '%s\n' \
      '  - name: opentelemetry' \
      '    config:' \
      "      traces_endpoint: ${endpoint}/v1/traces" \
      "      sampling_rate: ${sample_rate}" \
      '      resource_attributes:' \
      '        service.name: gateway' \
      "        service.namespace: ryh-${environment}" \
      "        deployment.environment.name: ${environment}" \
      '      propagation:' \
      '        default_format: w3c' \
      '        extract: [w3c]' \
      '        inject: [w3c]'
    if [ -n "$headers" ]; then
      printf '      headers:%s\n' "$headers"
    fi
  } >> /tmp/kong.yml

  # Kong only makes spans when tracing is switched on (one span per request is enough).
  export KONG_TRACING_INSTRUMENTATIONS="${KONG_TRACING_INSTRUMENTATIONS:-request}"
  export KONG_TRACING_SAMPLING_RATE="${KONG_TRACING_SAMPLING_RATE:-1.0}"
fi

export KONG_DECLARATIVE_CONFIG=/tmp/kong.yml
exec /docker-entrypoint.sh "$@"
