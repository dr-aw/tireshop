#!/usr/bin/env bash
# Owner's trusted host only. Never mount the checkout, home or credentials into Docker.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
fail() { echo "$*" >&2; exit 1; }
usage='Usage: bash scripts/backup.sh create | verify [archive]'
case ${1:-} in
  create) [[ $# == 1 ]] || fail "$usage" ;;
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
image=postgres:18.6
container=(docker run --rm -i --user postgres --read-only --cap-drop ALL
  --security-opt no-new-privileges --log-driver none --entrypoint /bin/bash
  --env "SUMMARY_SQL=$SUMMARY_SQL")
verify() {
  local versions
  [[ -s "$key" && -s "$1" ]] || fail 'Missing archive or backup key.'
  echo 'Restoring into an isolated PostgreSQL instance…'
  versions=$("$age" -d -i "$key" "$1" |
    "${container[@]}" --network none --tmpfs /tmp:rw,nosuid,nodev,mode=1777,size=3g --env ROLE_PREFIX=defaultdb \
      "$image" -c "$(cat deploy/backup/{cluster,restore}.sh)" 2>/dev/null) ||
    fail 'Restore failed. Check the key, archive, Docker memory, schema and roles.'
  [[ "$versions" =~ ^catalog=[0-9]+\ requests=[0-9]+\ exchange=[0-9]+$ ]] || fail 'Missing verification result.'
  echo "PASS: restore, schema versions, grants and order totals. $versions"
}
if [[ "$1" == verify ]]; then
  archive=${2:-}
  if [[ -z "$archive" ]]; then
    for file in "$archive_dir"/tireshop-*.age; do archive=$file; done
  fi
  verify "$archive"
  exit
fi
if [[ ! -f "$key" ]]; then
  for file in "$archive_dir"/tireshop-*.age; do
    [[ ! -e "$file" ]] || fail 'Restore the original age key first.'
  done
  "$keygen" -o "$key" 2>/dev/null || fail 'Cannot create a new age key.'
  echo "Save a separate secure copy of $key before relying on backups."
fi
recipient=$("$keygen" -y "$key")
work=$(mktemp -d "$archive_dir/.pending.XXXXXXXX")
trap 'rm -rf "$work"' EXIT
trap 'exit 130' INT TERM
archive="$archive_dir/tireshop-$(date -u +%Y%m%dT%H%M%SZ)-${work##*.}.age"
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
verify "$work/backup.age"
ln "$work/backup.age" "$archive"
echo "Saved $archive"
