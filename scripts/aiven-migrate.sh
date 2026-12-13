#!/usr/bin/env bash
# Trusted release runner or operator only. Uses the dedicated Aiven migration login.
set -euo pipefail
cd "$(dirname "$0")/.."
command=${1:-status}
services=(catalog requests)
case "$command" in
  status|version)
    if [[ $# -eq 2 && "$2" == exchange ]]; then
      services=(exchange)
    else
      [[ $# -le 1 ]]
    fi
    ;;
  up-to)
    [[ ( $# -eq 3 || $# -eq 4 ) && "$2" =~ ^[0-9]+$ && "$3" =~ ^[0-9]+$ && "${4:-0}" =~ ^[0-9]+$ ]] || {
      echo 'Usage: aiven-migrate.sh up-to <catalog-version> <requests-version> [exchange-version]' >&2; exit 1;
    }
    if [[ $# -eq 4 ]]; then services+=(exchange); fi
    ;;
  *) echo 'Only status, version or up-to are supported; automatic down is prohibited.' >&2; exit 1 ;;
esac
# Fixed target prevents a local script or inherited PG environment choosing a DB.
export PGHOST=pg-2f7b3aad-snorchello-5783.g.aivencloud.com PGPORT=22201 PGDATABASE=defaultdb
export PGUSER=defaultdb_migration_login PGSSLMODE=verify-full PGCONNECT_TIMEOUT=10
unset PGHOSTADDR PGSERVICE PGSERVICEFILE PGOPTIONS PGPASSFILE PGPASSWORD DATABASE_URL GOOSE_DBSTRING GOOSE_DRIVER
: "${PGSSLROOTCERT:?Set the absolute path to the downloaded Aiven CA}"
: "${MIGRATION_PASSWORD_FILE:?Set the absolute path to the migration login password file}"
[[ "$PGSSLROOTCERT" == /* && -s "$PGSSLROOTCERT" && "$MIGRATION_PASSWORD_FILE" == /* && -s "$MIGRATION_PASSWORD_FILE" ]]
# libpq does not understand *_PASSWORD_FILE. Only this process and its children
# receive the file's value, never the shell history, DSN, argv or build environment.
export PGPASSWORD
PGPASSWORD=$(< "$MIGRATION_PASSWORD_FILE")
[[ -n "$PGPASSWORD" ]]
trap 'unset PGPASSWORD' EXIT
# URI carries only non-secret SSL options; DB host/user are explicit and fixed.
# Escape the local CA path for the libpq conninfo quoted string.
ca_path=${PGSSLROOTCERT//\\/\\\\}
ca_path=${ca_path//\'/\\\'}
export GOOSE_DRIVER=postgres
export GOOSE_DBSTRING="host=$PGHOST port=$PGPORT dbname=$PGDATABASE user=$PGUSER sslmode=verify-full sslrootcert='$ca_path' options='-c role=defaultdb_migrator' connect_timeout=10"
for service in "${services[@]}"; do
  args=("$command")
  if [[ "$command" == up-to ]]; then
    case "$service" in
      catalog) args+=("$2") ;;
      requests) args+=("$3") ;;
      exchange) args+=("$4") ;;
    esac
  fi
  # Diagnostic output never includes connection strings. Capture provider errors:
  # they can contain server-provided text, so don't print them automatically.
  migration_log=$(mktemp)
  if ! mise exec -- goose -env none -dir "migrations/$service" -table "$service.goose_db_version" "${args[@]}" >"$migration_log" 2>&1; then
    echo "Migration $command failed for $service. Private diagnostic file: $migration_log" >&2
    exit 1
  fi
  echo "PASS: $service $command. Private diagnostic file: $migration_log"
done
