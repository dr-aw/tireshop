#!/usr/bin/env bash
# Disposable host simulation. Real mise and age, no Google or Docker access.
set -euo pipefail
fixture=$(mktemp -d)
trap 'rm -rf "$fixture"' EXIT
mkdir -p "$fixture"/{repo/scripts,repo/deploy,home}
cp -R deploy/backup "$fixture/repo/deploy/"
cp -R migrations "$fixture/repo/"
cp mise.toml mise.lock "$fixture/repo/"
sed '/^\[\[ ! -e \/.dockerenv /d' scripts/backup.sh > "$fixture/repo/scripts/backup.sh"
version=$(mise config get --file mise.toml tools.age)
installed=$(mise where "age@$version")
cd "$fixture/repo"
export HOME="$fixture/home"
export MISE_CONFIG_DIR="$HOME/config" MISE_STATE_DIR="$HOME/state" MISE_DATA_DIR="$HOME/data"
export MISE_ENV='' MISE_OFFLINE=1
unset DOCKER_HOST
mkdir -p "$MISE_CONFIG_DIR"
printf '[tools]\nage = "1.4"\n' > "$MISE_CONFIG_DIR/config.toml"
mise trust --ignore ./mise.toml
gcloud() {
  [[ "${offline:-}" != yes ]] || exit 1
  case "$*" in
    *--secret=tireshop-migration-password*) printf 'synthetic-password' ;;
    *--secret=tireshop-ca*) printf 'synthetic-cert' ;;
    *) exit 1 ;;
  esac
}
docker() {
  case "$1" in
    context) echo 'unix:///test' ;;
    info) ;;
    run)
      [[ "$*" != *synthetic* && "$*" == *'--log-driver none'* && "$*" != *'--mount'* ]] || exit 1
      if [[ "$*" == *'--network none'* ]]; then
        [[ "$(cat)" == synthetic-data ]] || exit 1
        if [[ "${broken:-}" == restore ]]; then
          echo 'synthetic private detail' >&2
          echo 'phase=grants reason=missing-role'
          exit 48
        fi
        if [[ "${broken:-}" == unexpected ]]; then
          echo 'synthetic private detail'
          exit 47
        fi
        if [[ "${broken:-}" == table ]]; then
          echo 'phase=table reason=sql table=catalog.products SQLSTATE=42P07 source=heap.c:1194'
          exit 47
        fi
        echo 'catalog=16 requests=12 exchange=1'
      else
        [[ "$(cat)" == $'synthetic-password\nsynthetic-cert' ]] || exit 1
        echo synthetic-data
        [[ "${broken:-}" != dump ]] || exit 1
      fi ;;
    *) exit 1 ;;
  esac
}
export -f docker gcloud
run_backup() { bash scripts/backup.sh "$@" >>"$fixture/log" 2>&1; }
# Missing version and ignored project must fail before fetching any credentials.
if run_backup create; then exit 1; fi
grep -q 'mise config ls' "$fixture/log"
[[ ! -e "$HOME/.config/tireshop/backup.agekey" ]]
mkdir -p "$MISE_DATA_DIR/installs/age"
cp -R "$installed" "$MISE_DATA_DIR/installs/age/$version"
run_backup create
offline=yes run_backup verify
mise trust ./mise.toml
offline=yes run_backup verify
echo 'PASS: project age version with a global range and an ignored or active project'
archives="$HOME/Backups/tireshop"
cp "$archives"/*.age "$fixture/original"
if broken=dump run_backup create; then exit 1; fi
[[ $(find "$archives" -mindepth 1 | wc -l) == 1 ]]
if broken=restore run_backup create; then exit 1; fi
grep -q 'Restore failed (48): pg_restore needs a role' "$fixture/log"
grep -q '(phase=grants reason=missing-role)' "$fixture/log"
pending=("$archives"/unverified-*.age)
[[ -s "${pending[0]}" ]]
cmp "$fixture/original" "$archives"/tireshop-*.age
if offline=yes broken=restore run_backup retry; then exit 1; fi
if offline=yes broken=unexpected run_backup retry; then exit 1; fi
if offline=yes broken=table run_backup retry; then exit 1; fi
grep -Fq 'table=catalog.products SQLSTATE=42P07 source=heap.c:1194' "$fixture/log"
offline=yes run_backup verify
if grep -q synthetic "$fixture/log" "$fixture/original" "${pending[0]}"; then exit 1; fi
offline=yes run_backup retry
[[ ! -e "${pending[0]}" && -s "${pending[0]/unverified-/tireshop-}" ]]
if offline=yes run_backup retry; then exit 1; fi
echo 'PASS: restore failure is redacted, encrypted snapshot can be retried offline'
echo 'PASS: offline verification and preservation of previous backups on failure'
