#!/usr/bin/env bash
# Exercise the host command without a Docker daemon, Google credentials or a DB.
set -euo pipefail
fixture=$(mktemp -d)
trap 'rm -rf "$fixture"' EXIT
mkdir -p "$fixture"/{deploy/migrator,build}
cp deploy/migrator/demo.sh "$fixture/deploy/migrator/"
export MIGRATION_BUNDLE
MIGRATION_BUNDLE=$(bash deploy/migrator/bundle.sh)
printf '%s\n' "$MIGRATION_BUNDLE" > "$fixture/bundle"
tar -czf "$fixture/build/migrator-linux-amd64.tar.gz" -C "$fixture" ./bundle
cp -R migrations "$fixture/"
mkdir -p "$fixture"/{.github/scripts,deploy/environments}
cp .github/scripts/release-policy.sh "$fixture/.github/scripts/"
cp deploy/environments/production.json "$fixture/deploy/environments/"
cd "$fixture"
docker() {
  case "$1" in
    image) echo "${platform:-linux/amd64}" ;;
    run)
      [[ "$*" == *'--network none'* && "$*" == *'--entrypoint /bin/bash'* ]]
      printf '%s' "${!#}" > check
      bash -ec "${!#}" ;;
    tag) [[ "$2" == "migrator:$MIGRATION_BUNDLE" ]] ;;
    push)
      echo "$MIGRATION_BUNDLE: digest: sha256:${digest:-$MIGRATION_BUNDLE} size: 100"
      [[ "${publish:-ok}" == ok ]] ;;
    *) exit 1 ;;
  esac
}
gcloud() {
  echo "$1 $2 $3" >> calls
  case "$1 $2 $3" in
    'auth list '*) echo owner@example.invalid ;;
    'run jobs describe') [[ "${existing:-no}" == yes ]] || return 1 ;;
    *' describe') return 1 ;;
    'services enable '*|'auth configure-docker '*|*' create') ;;
    *) exit 1 ;;
  esac
  if [[ "$1 $2 $3" == 'run jobs create' ]]; then
    [[ "$4" == migration-demo && "$*" == *"--project=test-shop"* ]]
    [[ "$*" == *"--image=europe-west4-docker.pkg.dev/test-shop/migration-demo/migrator@sha256:$MIGRATION_BUNDLE"* ]]
    [[ "$*" == *"--command=/bin/bash --args=^@^-ec@$(cat check)"* ]]
    [[ "$*" == *"--execute-now --wait"* && "$*" != *secrets* ]]
    [[ "${execution:-success}" == success ]]
  fi
}
export -f docker gcloud
demo() { bash deploy/migrator/demo.sh <<< test-shop; }
demo
grep -q 'run jobs create' calls
: > calls
if platform=linux/arm64 demo; then exit 1; fi
[[ ! -s calls ]]
if existing=yes demo || digest=bad demo || publish=failed demo; then exit 1; fi
if grep -q 'run jobs create' calls; then exit 1; fi
if execution=failed demo; then exit 1; fi
grep -q 'run jobs create' calls
echo 'PASS: demo checks, immutable image, existing Job and execution failure'
