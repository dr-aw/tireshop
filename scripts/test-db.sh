#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
# Always create a NEW database; never reset a caller-supplied database.
PGDATABASE="tireshop_test_$(od -An -N8 -tx1 /dev/urandom | tr -d ' \n')"
export PGDATABASE
source scripts/local-db-env.sh
created=false
cleanup() {
  local test_exit=$?
  trap - EXIT
  if [[ "$created" == true ]]; then
    if ! dropdb --if-exists "$PGDATABASE"; then
      echo 'Temporary database cleanup failed; do not drop another database.' >&2
      exit 1
    fi
    if ! psql -X -d postgres -v ON_ERROR_STOP=1 -v database="$PGDATABASE" <<'SQL'
SELECT format('DROP ROLE IF EXISTS %I', :'database' || suffix)
FROM (VALUES ('_requests'), ('_exchange'), ('_catalog'), ('_migrator'),
             ('_backup_login'), ('_backup')) AS roles(suffix)
WHERE EXISTS (SELECT FROM pg_roles WHERE rolname = :'database' || suffix)
\gexec
SQL
    then
      echo 'Temporary role cleanup failed.' >&2
      exit 1
    fi
  fi
  exit "$test_exit"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
createdb "$PGDATABASE"
created=true
bash scripts/db-bootstrap.sh
if [[ "${1:-}" == backup ]]; then
  bash deploy/backup/test-local.sh
  exit
fi
if [[ "${1:-}" == migrator ]]; then
  bash deploy/migrator/tests/local.sh
  exit
fi
bash scripts/test-catalog-migration.sh
bash scripts/test-diameter-migration.sh
bash scripts/db-migrate.sh
# Run up again to check repeatability, without dropping data.
bash scripts/db-migrate.sh
export TIRESHOP_TEST_DB="$PGDATABASE"
packages=(./internal/requests/postgres ./internal/httpapi)
if [[ "${1:-}" == browser-only ]]; then
  export TIRESHOP_BROWSER_TEST=1
  packages=(-run "^TestBrowserE2E$" ./internal/httpapi)
fi
echo "Starting Go integration tests with race detector (including compilation)"
(unset TIRESHOP_SELECTION_BENCH; mise exec -- go test -json -race -count=1 -p 1 -tags=integration "${packages[@]}") |
  jq --unbuffered -jr 'if .Action=="start" then "Starting \(.Package)\n"
    elif .Action=="output" or .Action=="build-output" then .Output else empty end'
if [[ "${TIRESHOP_SELECTION_BENCH:-}" == 1 ]]; then
  mise exec -- go test -count=1 -v -tags=integration ./internal/httpapi -run '^TestSelectionPerformance$'
fi
# Confirm that up also preserves fixtures and requests written by the tests.
before_count=$(psql -X -At -v ON_ERROR_STOP=1 -c 'SELECT count(*) FROM requests.requests')
bash scripts/db-migrate.sh
after_count=$(psql -X -At -v ON_ERROR_STOP=1 -c 'SELECT count(*) FROM requests.requests')
test "$before_count" = "$after_count"
echo 'PASS: migrations preserve existing test requests.'
