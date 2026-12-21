#!/usr/bin/env bash
# Only synthetic state metadata. Test the Mac operator's flow without cloud clients.
set -euo pipefail
fixture=$(mktemp -d)
trap 'rm -rf "$fixture"' EXIT
mkdir -p "$fixture/deploy/migrator" "$fixture/build"
cp deploy/migrator/{main.tf,cloud-build.tf,promote.mjs,.terraform.lock.hcl,production.sh} "$fixture/deploy/migrator/"
cd "$fixture"
export fake_hash
fake_hash=$(printf '%064d' 1)
printf '%s\n' "$fake_hash" > bundle
tar -czf build/migrator-linux-amd64.tar.gz ./bundle
checksum=$(sha256sum build/migrator-linux-amd64.tar.gz | cut -d' ' -f1)
gcloud() {
  case "$1 $2 $3" in
    'builds repositories describe') echo "${remote:-https://github.com/dr-aw/tireshop.git}" ;;
    'projects describe tireshop-513806') echo 123 ;;
    'storage buckets describe')
      [[ -f bucket ]] || return 1
      echo "${metadata:-123 True enforced True}" ;;
    'storage buckets create')
      [[ "$4" == gs://tireshop-migrator-123 && "$*" == *--public-access-prevention* ]]
      touch bucket ;;
    'storage buckets update') [[ "$*" == *--versioning* ]] ;;
    'secrets versions describe') echo "${version_state:-ENABLED}" ;;
    'auth configure-docker '*) ;;
    *) exit 1 ;;
  esac
}
docker() {
  case "$1" in
    buildx) cat >/dev/null; touch built ;;
    image) echo linux/amd64 ;;
    push) echo "tag: digest: sha256:$fake_hash size: 100" ;;
    *) exit 1 ;;
  esac
}
mise() {
  if [[ "$1" == install ]]; then [[ "$*" == 'install --locked terraform' ]]; return; fi
  [[ "$1 $2 $3" == 'exec -- terraform' ]]
  local root=${4#-chdir=}
  case "$5" in
    init) [[ "$*" == *'-backend-config=bucket=tireshop-migrator-123' ]] ;;
    output)
      if [[ "$7" == mode ]]; then cat last; else echo '{"image":"fixed"}'; fi ;;
    apply)
      [[ "$*" != *auto-approve* && -f "$root/main.tf" ]]
      case "$7" in
        -var=mode=check)
          grep -Fq "migrations/migrator@sha256:$fake_hash" "$root/approved.tfvars"
          grep -Fq 'password = "2", ca = "1"' "$root/approved.tfvars" ;;
        -var=mode=migrate|-var=mode=release)
          grep -Fq '"image":"fixed"' "$root/inputs.auto.tfvars.json" ;;
      esac
      echo "$*" > applied
      echo "${7#-var=mode=}" > last ;;
    *) exit 1 ;;
  esac
}
export -f gcloud docker mise
owner() { bash deploy/migrator/production.sh "$@"; }
owner prepare
[[ $(cat last) == prepare ]]
if owner migrate || owner check latest 1 "$checksum" || owner check 2 1 "$fake_hash" ||
  version_state=DISABLED owner check 2 1 "$checksum" ||
  metadata='999 True enforced True' owner check 2 1 "$checksum"; then exit 1; fi
[[ ! -e built && $(cat last) == prepare ]]
owner check 2 1 "$checksum"
[[ -e built && $(cat last) == check ]]
if owner release; then exit 1; fi
owner migrate
owner release
[[ $(cat last) == release ]]
if remote=https://github.com/example/other owner cloud-build github wrong; then exit 1; fi
owner cloud-build github dr-aw-tireshop
grep -q 'connections/github/repositories/dr-aw-tireshop -var=pause_builds=false' applied
owner pause
grep -q -- '-var=pause_builds=true' applied
echo 'PASS: owner provisioning, pinned check, migration and release without Job execution'
