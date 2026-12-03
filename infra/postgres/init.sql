-- One database and one login per service. A service can only touch its own database,
-- which keeps the microservices independent even though they share one Postgres server.
-- These passwords are for local development only; staging and production use secrets.
--
-- Safe to run again: it only creates what's missing. Postgres runs it on its first start, and
-- `pnpm infra:up` runs it after every start, so services added later get their database on
-- machines that were set up before them.

SELECT format('CREATE ROLE %I LOGIN PASSWORD %L', svc || '_svc', svc || '_dev')
FROM unnest(ARRAY['identity', 'consultation', 'commerce', 'learning', 'comms', 'platform', 'video']) AS svc
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = svc || '_svc')
\gexec

SELECT format('CREATE DATABASE %I OWNER %I', svc, svc || '_svc')
FROM unnest(ARRAY['identity', 'consultation', 'commerce', 'learning', 'comms', 'platform', 'video']) AS svc
WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = svc)
\gexec

-- Nobody but the owner may connect to each database.
REVOKE CONNECT ON DATABASE identity, consultation, commerce, learning, comms, platform, video FROM PUBLIC;
