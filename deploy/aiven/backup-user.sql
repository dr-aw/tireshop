-- Run through scripts/aiven-backup-user.sh in one transaction, before setting
-- a password. CREATE ROLE deliberately fails on either name collision.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
SET LOCAL password_encryption = 'scram-sha-256';
SELECT current_database() AS db, current_database() || '_backup' AS reader,
       current_database() || '_migrator' AS migrator \gset

CREATE ROLE :"reader" NOLOGIN NOINHERIT;
CREATE ROLE :"backup_login" LOGIN NOINHERIT CONNECTION LIMIT 2;
ALTER ROLE :"backup_login" SET default_transaction_read_only = on;
GRANT :"reader" TO :"backup_login" WITH ADMIN FALSE, INHERIT TRUE, SET FALSE;
GRANT CONNECT ON DATABASE :"db" TO :"reader";

SET LOCAL ROLE :"migrator";
GRANT USAGE ON SCHEMA catalog, requests, exchange TO :"reader";
GRANT SELECT ON ALL TABLES IN SCHEMA catalog, requests, exchange TO :"reader";
GRANT SELECT ON ALL SEQUENCES IN SCHEMA catalog, requests, exchange TO :"reader";
ALTER DEFAULT PRIVILEGES IN SCHEMA catalog, requests, exchange
  GRANT SELECT ON TABLES TO :"reader";
ALTER DEFAULT PRIVILEGES IN SCHEMA catalog, requests, exchange
  GRANT SELECT ON SEQUENCES TO :"reader";
RESET ROLE;
