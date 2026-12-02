-- One database and one login per service. A service can only touch its own database,
-- which keeps the microservices independent even though they share one Postgres server.
-- These passwords are for local development only; staging and production use secrets.

CREATE ROLE identity_svc LOGIN PASSWORD 'identity_dev';
CREATE DATABASE identity OWNER identity_svc;

CREATE ROLE care_svc LOGIN PASSWORD 'care_dev';
CREATE DATABASE care OWNER care_svc;

CREATE ROLE commerce_svc LOGIN PASSWORD 'commerce_dev';
CREATE DATABASE commerce OWNER commerce_svc;

CREATE ROLE learning_svc LOGIN PASSWORD 'learning_dev';
CREATE DATABASE learning OWNER learning_svc;

CREATE ROLE comms_svc LOGIN PASSWORD 'comms_dev';
CREATE DATABASE comms OWNER comms_svc;

CREATE ROLE platform_svc LOGIN PASSWORD 'platform_dev';
CREATE DATABASE platform OWNER platform_svc;

CREATE ROLE video_svc LOGIN PASSWORD 'video_dev';
CREATE DATABASE video OWNER video_svc;

-- Nobody but the owner may connect to each database.
REVOKE CONNECT ON DATABASE identity, care, commerce, learning, comms, platform, video FROM PUBLIC;