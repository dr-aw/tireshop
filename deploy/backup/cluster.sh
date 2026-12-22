#!/usr/bin/env bash
# This code runs only in an ephemeral, networkless container without host mounts.
set -euo pipefail
export PGHOST=/tmp PGDATA=/tmp/data PGUSER=postgres PGDATABASE=defaultdb
# The host maps these exit codes to safe diagnostics without logging SQL.
initdb -D "$PGDATA" --no-sync --auth-local=trust --auth-host=reject --encoding=UTF8 --locale=C >/dev/null </dev/null || exit 41
pg_ctl -D "$PGDATA" -o "-k /tmp -c listen_addresses='' -c max_locks_per_transaction=256" -l /dev/null -w start >/dev/null </dev/null || exit 42
createdb -w defaultdb </dev/null || exit 43
psql -Xqw -v ON_ERROR_STOP=1 <<'SQL' || exit 44
CREATE ROLE defaultdb_migrator NOLOGIN;
CREATE ROLE defaultdb_requests NOLOGIN;
CREATE ROLE defaultdb_catalog NOLOGIN;
CREATE ROLE defaultdb_exchange NOLOGIN;
-- New archives contain grants to this group. No login or password is restored.
CREATE ROLE defaultdb_backup NOLOGIN;
SQL
