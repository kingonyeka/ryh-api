# Kong API gateway (open source, DB-less). Build context: apps/gateway
#   docker build -t ryh-gateway apps/gateway
FROM kong:3.9

USER root
COPY kong.template.yml /kong/kong.template.yml
COPY docker-entrypoint.sh /ryh-entrypoint.sh
# Strip Windows line endings (a CRLF shebang would stop the container starting), then lock down.
RUN sed -i 's/\r$//' /ryh-entrypoint.sh \
  && chmod 755 /ryh-entrypoint.sh \
  && chown -R kong:kong /kong
USER kong

ENV KONG_DATABASE=off \
    KONG_PROXY_LISTEN="0.0.0.0:8000" \
    KONG_ADMIN_LISTEN="127.0.0.1:8001" \
    KONG_STATUS_LISTEN="0.0.0.0:8100" \
    KONG_PROXY_ACCESS_LOG=/dev/stdout \
    KONG_PROXY_ERROR_LOG=/dev/stderr \
    KONG_ADMIN_ACCESS_LOG=/dev/stdout \
    KONG_ADMIN_ERROR_LOG=/dev/stderr \
    KONG_HEADERS=off \
    KONG_NGINX_WORKER_PROCESSES=2

EXPOSE 8000

HEALTHCHECK --interval=10s --timeout=5s --retries=10 CMD ["kong", "health"]

ENTRYPOINT ["/ryh-entrypoint.sh"]
CMD ["kong", "docker-start"]