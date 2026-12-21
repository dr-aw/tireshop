#!/usr/bin/env bash
# Disposable host simulation. Real age, no Google or Docker access.
set -euo pipefail
fixture=$(mktemp -d)
trap 'rm -rf "$fixture"' EXIT
mkdir -p "$fixture"/{repo/scripts,repo/deploy,home}
cp -R deploy/backup "$fixture/repo/deploy/"
sed '/^\[\[ ! -e \/.dockerenv /d' scripts/backup.sh > "$fixture/repo/scripts/backup.sh"
export age_bin keygen_bin
age_bin=$(command mise which age)
keygen_bin=$(command mise which age-keygen)
cd "$fixture/repo"
export HOME="$fixture/home"
unset DOCKER_HOST
mise() {
  case "$*" in
    'install --locked age') ;;
    'which age') echo "$age_bin" ;;
    'which age-keygen') echo "$keygen_bin" ;;
    *) exit 1 ;;
  esac
}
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
        [[ "$(cat)" == synthetic-data && "${broken:-}" != restore ]] || exit 1
        echo 'catalog=16 requests=12 exchange=1'
      else
        [[ "$(cat)" == $'synthetic-password\nsynthetic-cert' ]] || exit 1
        echo synthetic-data
        [[ "${broken:-}" != dump ]] || exit 1
      fi ;;
    *) exit 1 ;;
  esac
}
export -f docker gcloud mise
run_backup() { bash scripts/backup.sh "$@" >>"$fixture/log" 2>&1; }
run_backup create
offline=yes run_backup verify
archives="$HOME/Backups/tireshop"
cp "$archives"/*.age "$fixture/original"
for broken in dump restore; do
  if broken="$broken" run_backup create; then exit 1; fi
done
[[ $(find "$archives" -mindepth 1 | wc -l) == 1 ]]
cmp "$fixture/original" "$archives"/*.age
if grep -q synthetic "$fixture/log" "$fixture/original"; then exit 1; fi
echo 'PASS: offline verification and preservation of previous backups on failure'
