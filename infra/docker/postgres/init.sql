-- Local development only. One database and one login per microservice (database per service).
-- In the cloud the same layout is created by Terraform (infra/terraform/modules/database).
DO $$
DECLARE
  svc text;
BEGIN
  FOREACH svc IN ARRAY ARRAY[
    'identity', 'client_profile', 'assessment', 'catalogue', 'orders', 'payments', 'scheduling',
    'consultation', 'video', 'media', 'learning', 'health_tracking', 'ai', 'messaging',
    'notifications', 'files', 'reviews', 'analytics', 'audit'
  ]
  LOOP
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = svc) THEN
      EXECUTE format('CREATE ROLE %I LOGIN PASSWORD %L', svc, svc || '_local_only');
    END IF;
  END LOOP;
END
$$;

SELECT format('CREATE DATABASE %I OWNER %I', svc, svc)
FROM unnest(ARRAY[
  'identity', 'client_profile', 'assessment', 'catalogue', 'orders', 'payments', 'scheduling',
  'consultation', 'video', 'media', 'learning', 'health_tracking', 'ai', 'messaging',
  'notifications', 'files', 'reviews', 'analytics', 'audit'
]) AS svc
WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = svc)
\gexec

-- No service may connect to another service's database.
SELECT format('REVOKE CONNECT ON DATABASE %I FROM PUBLIC', datname)
FROM pg_database WHERE datname NOT IN ('postgres', 'template0', 'template1', 'ryh')
\gexec
