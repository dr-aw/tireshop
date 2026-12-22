#!/usr/bin/env bash
# Hold a single snapshot while a second connection dumps exactly those rows.
set -euo pipefail
psql -XqAtw -v ON_ERROR_STOP=1 -v cloud="${CLOUD_BACKUP:-off}" <<SQL
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '60s';
\if :cloud
-- Do not queue a second export or compete with an active migration.
-- Allow for pg_dump and four more connections on the 20-slot plan.
SELECT pg_try_advisory_xact_lock(681983922, 2)
   AND NOT EXISTS (SELECT FROM pg_locks WHERE locktype = 'advisory' AND granted
                   AND classid = 681983922 AND objid = 1 AND objsubid = 2
                   AND database = (SELECT oid FROM pg_database WHERE datname = current_database()))
   AND (SELECT count(*) FROM pg_stat_activity WHERE datname IS NOT NULL) <= 15 AS available \gset
\if :available
\else
  SELECT 1/0;
\endif
\endif
SELECT pg_export_snapshot() AS snapshot \gset
$SUMMARY_SQL
\gset
\setenv SNAPSHOT :snapshot
\setenv SUMMARY :summary
\! printf '%s\\n' "\$SUMMARY" && pg_dump -w --snapshot="\$SNAPSHOT" --format=custom --lock-wait-timeout=10s --strict-names -n catalog -n requests -n exchange
\if :SHELL_ERROR
  SELECT 1/0;
\endif
ROLLBACK;
SQL
