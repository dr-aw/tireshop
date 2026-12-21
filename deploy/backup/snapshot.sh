#!/usr/bin/env bash
# Hold a single snapshot while a second connection dumps exactly those rows.
set -euo pipefail
export owner="${PGDATABASE}_migrator"
psql -XqAtw -v ON_ERROR_STOP=1 -v owner="$owner" <<SQL
SET ROLE :"owner";
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SELECT pg_export_snapshot() AS snapshot \gset
$SUMMARY_SQL
\gset
\setenv SNAPSHOT :snapshot
\setenv SUMMARY :summary
\! printf '%s\\n' "\$SUMMARY" && pg_dump -w --role="\$owner" --snapshot="\$SNAPSHOT" --format=custom --lock-wait-timeout=10s --strict-names -n catalog -n requests -n exchange
\if :SHELL_ERROR
  SELECT 1/0;
\endif
ROLLBACK;
SQL
