#!/usr/bin/env bash
# Called by scripts/test-db.sh after provisioning a disposable database.
set -euo pipefail
[[ "$PGHOST" == postgres && "$PGPORT" == 5432 && "$PGDATABASE" =~ ^tireshop_test_[a-f0-9]{16}$ ]]
export GOOSE_DRIVER=postgres
export GOOSE_DBSTRING="host=postgres port=5432 user=tireshop dbname=$PGDATABASE sslmode=disable options='-c role=${PGDATABASE}_migrator'"
export MIGRATION_TARGETS MIGRATION_SERVICE=""
MIGRATION_TARGETS=$(jq -c .migrations deploy/environments/production.json)
run_worker() {
  MIGRATION_COMMAND=$1 bash deploy/migrator/locked.sh
}
run_worker check
[[ $(psql -XAtw -c "SELECT count(*) FROM pg_tables WHERE tablename = 'goose_db_version'") == 0 ]]
# A missing final schema must block even the first migration.
psql -Xqw -v ON_ERROR_STOP=1 -c "ALTER SCHEMA exchange RENAME TO exchange_unavailable"
if run_worker up-to; then exit 1; fi
[[ $(psql -XAtw -c "SELECT count(*) FROM pg_tables WHERE tablename = 'goose_db_version'") == 0 ]]
psql -Xqw -v ON_ERROR_STOP=1 -c "ALTER SCHEMA exchange_unavailable RENAME TO exchange"
run_worker status
run_worker up-to
run_worker up-to
run_worker version
run_worker check
# No automatic downgrade, even if Goose would return 0.
older=$(jq -c '.catalog -= 1' <<< "$MIGRATION_TARGETS")
if MIGRATION_TARGETS="$older" run_worker up-to; then exit 1; fi
run_worker up-to
# An overlapping release must fail while the first session still owns the lock.
psql -X -q -w -v ON_ERROR_STOP=1 <<'SQL'
SELECT pg_advisory_lock(681983922, 1);
\! MIGRATION_COMMAND=up-to bash deploy/migrator/locked.sh
\if :SHELL_ERROR
  \echo PASS: overlapping migration blocked
\else
  DO $$ BEGIN RAISE EXCEPTION 'Overlapping migration ran'; END $$;
\endif
SQL
