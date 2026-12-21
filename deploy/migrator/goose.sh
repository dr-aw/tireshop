#!/usr/bin/env bash
# Internal worker called with a held advisory lock. Never print provider errors.
set -euo pipefail
umask 077
services=(catalog requests exchange)
if [[ -n "${MIGRATION_SERVICE:-}" ]]; then services=("$MIGRATION_SERVICE"); fi
log=$(mktemp)
trap 'rm -f "$log"' EXIT
# Goose status/version can initialize version tables. Read existing history
# directly, under the same owner role and lock, before any schema is changed.
if [[ "$MIGRATION_COMMAND" == check || "$MIGRATION_COMMAND" == up-to ]]; then
  for service in "${services[@]}"; do
    target=$(jq -er --arg key "$service" '.[$key] | numbers' <<< "$MIGRATION_TARGETS")
    if ! current=$(PGOPTIONS="-c role=${PGDATABASE}_migrator -c default_transaction_read_only=on" \
      psql -X -qAtw -v ON_ERROR_STOP=1 -v schema="$service" 2>"$log" <<'SQL'
BEGIN READ ONLY;
SELECT has_schema_privilege(:'schema', 'USAGE') AND has_schema_privilege(:'schema', 'CREATE') AS allowed \gset
\if :allowed
  SELECT to_regclass(:'schema' || '.goose_db_version') IS NOT NULL AS initialized \gset
  \if :initialized
    SELECT COALESCE(max(version_id), 0) FROM :"schema".goose_db_version WHERE is_applied;
  \else
    SELECT 0;
  \endif
\endif
ROLLBACK;
SQL
    ); then
      echo "Cannot inspect $service with the migration role." >&2
      exit 1
    fi
    [[ "$current" =~ ^[0-9]+$ ]] || { echo "Check permissions for $service." >&2; exit 1; }
    echo "$service: current=$current target=$target"
    (( current <= target )) || { echo "Database ahead of release: $service" >&2; exit 1; }
  done
  if [[ "$MIGRATION_COMMAND" == check ]]; then
    echo 'PASS: read-only migration check'
    exit 0
  fi
fi
run_goose() {
  if ! goose -env none -dir "migrations/$service" -table "$service.goose_db_version" "$@" >"$log" 2>&1; then
    echo "Goose failed for $service"
    exit 1
  fi
}
for service in "${services[@]}"; do
  echo "Running $service $MIGRATION_COMMAND"
  case "$MIGRATION_COMMAND" in
    up-to)
      target=$(jq -er --arg key "$service" '.[$key] | numbers' <<< "$MIGRATION_TARGETS")
      run_goose up-to "$target"
      # Goose can report success when the schema is already ahead of the target.
      run_goose version
      grep -Eq "goose: version $target$" "$log" || { echo "Expected $service version $target"; exit 1; }
      echo "PASS: $service version $target"
      ;;
    version)
      run_goose version
      grep -Eo 'version [0-9]+$' "$log"
      ;;
    status)
      run_goose status
      grep -Eo '(Pending|[A-Za-z]{3} [A-Za-z]{3} [ 0-9][0-9] [0-9:]+ [0-9]{4}) +-- [0-9]{5}_[a-z0-9_]+\.sql$' "$log"
      ;;
    *) exit 1 ;;
  esac
done
