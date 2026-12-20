#!/usr/bin/env bash
# Internal worker called with a held advisory lock. Never print provider errors.
set -euo pipefail
umask 077
services=(catalog requests exchange)
if [[ -n "${MIGRATION_SERVICE:-}" ]]; then services=("$MIGRATION_SERVICE"); fi
log=$(mktemp)
trap 'rm -f "$log"' EXIT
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
