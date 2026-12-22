#!/usr/bin/env bash
# Trusted owner's host only. psql prompts for all passwords on the terminal.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
fail() { echo "$*" >&2; exit 1; }
[[ $# == 1 && ( $1 == create || $1 == check || $1 == client ) ]] || fail 'Usage: bash scripts/aiven-backup-user.sh create|check|client'
[[ $1 == client || ( ! -e /.dockerenv && ! -e /run/.containerenv && -t 0 && -t 1 ) ]] ||
  fail 'Run interactively on your trusted host outside the dev container.'
unset PGHOSTADDR PGSERVICE PGSERVICEFILE PGOPTIONS PGPASSFILE PGPASSWORD PGCLIENTENCODING

# psql ships with mise's postgres tool. Resolve the executable before setting
# connection details, so mise never needs to launch the database session.
client=psql
if command -v mise >/dev/null; then
  version=$(mise config get --file "$PWD/mise.backup.toml" tools.postgres)
  [[ "$version" =~ ^[0-9]+\.[0-9]+$ ]] || fail 'Expected an exact postgres version in mise.backup.toml.'
  tool="postgres@$version"
  if ! client=$(mise -E backup which --tool "$tool" psql 2>/dev/null); then
    source deploy/backup/mise.sh
    install_backup_tool "$tool" backup
    client=$(mise -E backup which --tool "$tool" psql)
  fi
elif ! psql --version >/dev/null 2>&1 && command -v brew >/dev/null; then
  PATH="$(brew --prefix)/opt/postgresql@18/bin:$(brew --prefix)/opt/libpq/bin:$PATH"
fi
if [[ $1 == client ]]; then exec "$client" --version; fi
"$client" --version >/dev/null 2>&1 || fail 'Install mise or provide a working psql client.'

export PGHOST=pg-2f7b3aad-snorchello-5783.g.aivencloud.com PGPORT=22201 PGDATABASE=defaultdb
export PGSSLMODE=verify-full PGGSSENCMODE=disable PGCONNECT_TIMEOUT=10
if [[ -z ${PGSSLROOTCERT:-} ]]; then
  work=$(mktemp -d)
  trap 'rm -f "$work/ca.pem"; rmdir "$work"' EXIT
  export PGSSLROOTCERT="$work/ca.pem"
  CLOUDSDK_CORE_LOG_HTTP=false CLOUDSDK_CORE_DISABLE_FILE_LOGGING=true \
    gcloud secrets versions access latest --secret=tireshop-ca --project=tireshop-513806 --quiet > "$PGSSLROOTCERT"
fi
[[ "$PGSSLROOTCERT" == /* && -s "$PGSSLROOTCERT" ]] || fail 'Expected an absolute path to the Aiven CA certificate.'

options=(-X -q -W --single-transaction -v ON_ERROR_STOP=1 -v backup_login=backup)
if [[ $1 == create ]]; then
  echo 'Enter the avnadmin password, then the NEW backup password twice.'
  "$client" "${options[@]}" -U avnadmin -f deploy/aiven/backup-user.sql \
    -f deploy/aiven/check-backup-user.sql -c '\password backup'
  echo 'Created backup. If the login check fails, retry with check only.'
fi
echo 'Enter the backup password to verify a fresh connection.'
"$client" "${options[@]}" -U backup -f deploy/aiven/check-backup-user.sql
echo 'PASS: backup login, read-only grants on 3 schemas, connection limit 2'
