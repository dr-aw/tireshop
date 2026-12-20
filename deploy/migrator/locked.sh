#!/usr/bin/env bash
# A session lock covers all three Goose invocations, even across concurrent Jobs.
set -euo pipefail
umask 077
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
export MIGRATION_SUCCESS="$work/success"
# The external command inherits the environment. psql alone can exit 0 when it fails.
if ! psql -X -q -w -v ON_ERROR_STOP=1 2>"$work/private.log" <<'SQL'
SELECT pg_try_advisory_lock(681983922, 1) AS acquired \gset
\if :acquired
  \! bash deploy/migrator/goose.sh && touch "$MIGRATION_SUCCESS"
\else
  \echo Migration lock busy
\endif
SQL
then
  echo "Migration connection or lock query failed." >&2
  exit 1
fi
if [[ ! -f "$MIGRATION_SUCCESS" ]]; then
  echo 'Migration failed. Check lock and schema versions before retrying.' >&2
  exit 1
fi
