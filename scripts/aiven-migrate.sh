#!/usr/bin/env bash
# Only the approved Job and a trusted operator target Aiven.
set -euo pipefail
cd "$(dirname "$0")/.."
umask 077
bash .github/scripts/release-policy.sh
export MIGRATION_COMMAND=${1:-status}
export MIGRATION_SERVICE="" MIGRATION_TARGETS
MIGRATION_TARGETS=$(jq -c .migrations deploy/environments/production.json)
case "$MIGRATION_COMMAND" in
  check) [[ $# == 1 ]] || exit 1 ;;
  status|version)
    if (( $# > 1 )); then
      [[ $# == 2 && "$2" =~ ^(catalog|requests|exchange)$ ]]
      MIGRATION_SERVICE=$2
    fi
    ;;
  up-to)
    if [[ $# == 4 ]]; then
      [[ "$2" =~ ^[0-9]+$ && "$3" =~ ^[0-9]+$ && "$4" =~ ^[0-9]+$ ]]
      MIGRATION_TARGETS=$(jq -ce --arg c "$2" --arg r "$3" --arg e "$4" '
        . as $max | {catalog:($c|tonumber), requests:($r|tonumber), exchange:($e|tonumber)}
        | select(all(to_entries[]; .value <= $max[.key]))' <<< "$MIGRATION_TARGETS")
    elif [[ $# != 1 ]]; then
      echo 'Usage: aiven-migrate.sh up-to [catalog-version requests-version exchange-version]' >&2
      exit 1
    fi
    ;;
  *) echo 'Only check, status, version or up-to are supported.' >&2; exit 1 ;;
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
if ! command -v goose >/dev/null; then
  PATH="$(dirname "$(mise which goose)"):$PATH"
fi
bash deploy/migrator/locked.sh
