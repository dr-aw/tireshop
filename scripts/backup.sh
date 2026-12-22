#!/usr/bin/env bash
# Owner's trusted host only. Never mount the checkout, home or credentials into Docker.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
fail() { echo "$*" >&2; exit 1; }
usage='Usage: bash scripts/backup.sh create | retry | verify [archive]'
case ${1:-} in
  create|retry) [[ $# == 1 ]] || fail "$usage" ;;
  verify) [[ $# -le 2 ]] || fail "$usage" ;;
  *) fail "$usage" ;;
esac
[[ ! -e /.dockerenv && ! -e /run/.containerenv ]] || fail 'Run on the trusted host outside the dev container.'
[[ -z "${DOCKER_HOST:-}" || "$DOCKER_HOST" == unix://* ]] || fail 'Use a local Docker engine.'
endpoint=$(docker context inspect --format '{{.Endpoints.docker.Host}}')
[[ "$endpoint" == unix://* ]] || fail 'Use a local Docker engine.'
docker info >/dev/null || fail 'Start Docker first.'
archive_dir="$HOME/Backups/tireshop"
key_dir="$HOME/.config/tireshop"
for dir in "$archive_dir" "$key_dir"; do
  mkdir -p "$dir"
  actual=$(cd "$dir" && pwd -P)
  [[ "$actual/" != "$(pwd -P)/"* ]] || fail 'Keep backups and keys outside the project.'
  chmod 700 "$dir"
done
key="$key_dir/backup.agekey"
printf 'Archive directory: %s\nLocal key: %s\n' "$archive_dir" "$key"
if [[ -f "$key" && ! -L "$key" ]]; then chmod 600 "$key"; fi
[[ ! -L "$key" ]] || fail 'Refusing a symlink as the backup key.'
# A bare "age" may resolve to a global range whose lockfile is unrelated.
version=$(mise config get --file "$PWD/mise.toml" tools.age)
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail 'Expected an exact age version in mise.toml.'
tool="age@$version"
if ! age=$(mise which --tool "$tool" age 2>/dev/null); then
  mise install --locked "$tool" ||
    fail 'Check that mise config ls includes the project mise.toml. See docs/guides/backups.md.'
  age=$(mise which --tool "$tool" age)
fi
keygen=$(mise which --tool "$tool" age-keygen)
SUMMARY_SQL=$(<deploy/backup/summary.sql)
known_tables=$(awk 'toupper($1)=="CREATE" && toupper($2)=="TABLE" && $3 ~ /^(catalog|requests|exchange)\.[a-z_0-9]+$/ { print $3 }' migrations/*/*.sql)
image=postgres:18.7
container=(docker run --rm -i --user postgres --read-only --cap-drop ALL
  --security-opt no-new-privileges --log-driver none --entrypoint /bin/bash
  --env "SUMMARY_SQL=$SUMMARY_SQL" --env "KNOWN_TABLES=$known_tables")
restore_error() {
  local reason pattern detail=""
  pattern='^phase=[a-z]+ reason=[a-z-]+( table=(catalog|requests|exchange)\.[a-z_0-9]+)?( SQLSTATE=[A-Z0-9]{5}( source=[a-zA-Z0-9_]+\.c:[0-9]+)?)?$'
  if [[ "$2" =~ $pattern ]]; then detail=" ($2)"; fi
  case "$1" in
    41) reason='initdb could not initialize the temporary cluster' ;;
    42) reason='pg_ctl could not start the temporary server' ;;
    43) reason='createdb could not create the temporary database' ;;
    44) reason='could not create the temporary roles' ;;
    45) reason='no decrypted header, check the key and archive' ;;
    46) reason='invalid snapshot header, check the archive format' ;;
    47) reason='pg_restore could not load the archive' ;;
    48) reason='pg_restore needs a role missing from the temporary cluster' ;;
    49) reason='PostgreSQL ran out of space or memory' ;;
    50) reason='restored data violates a database constraint' ;;
    51) reason='could not read the restored data for comparison' ;;
    52) reason='restored counts, totals or schema versions differ from the snapshot' ;;
    53) reason='could not query the restored grants' ;;
    54) reason='restored grants differ from the required permissions' ;;
    125|126|127) reason='Docker could not launch the restore container' ;;
    137) reason='restore container was killed, check Docker memory' ;;
    *) reason='check age decryption and run bash deploy/backup/test-docker.sh' ;;
  esac
  fail "Restore failed ($1): $reason$detail."
}
verify() {
  local versions
  [[ -s "$key" && -s "$1" ]] || fail 'Missing archive or backup key.'
  echo "Restoring into an isolated PostgreSQL instance: $1"
  versions=$("$age" -d -i "$key" "$1" |
    "${container[@]}" --network none --tmpfs /tmp:rw,nosuid,nodev,mode=1777,size=3g --env ROLE_PREFIX=defaultdb \
      "$image" -c "$(cat deploy/backup/{cluster,restore}.sh)" 2>/dev/null) ||
    restore_error "$?" "$versions"
  [[ "$versions" =~ ^catalog=[0-9]+\ requests=[0-9]+\ exchange=[0-9]+$ ]] || fail 'Missing verification result.'
  echo "PASS: restore, schema versions, grants and order totals. $versions"
}
publish() {
  local archive="$archive_dir/tireshop-${1##*/unverified-}"
  [[ -f "$1" && ! -L "$1" ]] || fail 'No unverified archive to retry.'
  verify "$1"
  ln "$1" "$archive"
  rm "$1"
  echo "Saved $archive"
}
if [[ "$1" == retry ]]; then
  for file in "$archive_dir"/unverified-*.age; do pending=$file; done
  publish "$pending"
  exit
fi
if [[ "$1" == verify ]]; then
  archive=${2:-}
  if [[ -z "$archive" ]]; then
    for file in "$archive_dir"/tireshop-*.age; do archive=$file; done
  fi
  verify "$archive"
  exit
fi
if [[ ! -f "$key" ]]; then
  for file in "$archive_dir"/{tireshop,unverified}-*.age; do
    [[ ! -e "$file" ]] || fail 'Restore the original age key first.'
  done
  "$keygen" -o "$key" 2>/dev/null || fail 'Cannot create a new age key.'
  echo "Save a separate secure copy of $key before relying on backups."
fi
recipient=$("$keygen" -y "$key")
work=$(mktemp -d "$archive_dir/.pending.XXXXXXXX")
trap 'rm -rf "$work"' EXIT
trap 'exit 130' INT TERM
pending="$archive_dir/unverified-$(date -u +%Y%m%dT%H%M%SZ)-${work##*.}.age"
credentials() {
  export CLOUDSDK_CORE_LOG_HTTP=false CLOUDSDK_CORE_DISABLE_FILE_LOGGING=true
  gcloud secrets versions access latest --secret=tireshop-migration-password --project=tireshop-513806 --quiet || return 1
  printf '\n'
  gcloud secrets versions access latest --secret=tireshop-ca --project=tireshop-513806 --quiet
}
echo 'Reading a consistent Aiven snapshot…'
credentials | "${container[@]}" --tmpfs /tmp:rw,nosuid,nodev,mode=1777,size=8m \
  "$image" -c "$(cat deploy/backup/{dump,snapshot}.sh)" 2>/dev/null |
  "$age" -r "$recipient" -o "$work/backup.age" ||
  fail 'Backup failed. Check gcloud access, Docker, Aiven connectivity and migration login.'
# Retain only complete encrypted streams for a networkless retry.
ln "$work/backup.age" "$pending"
echo 'If verification fails, retry locally with: bash scripts/backup.sh retry'
publish "$pending"
