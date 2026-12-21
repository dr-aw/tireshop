#!/usr/bin/env bash
# Run both Cloud Build cache paths on synthetic input. No registry or docker socket.
set -euo pipefail
fixture=$(mktemp -d)
trap 'rm -rf "$fixture"' EXIT
mkdir -p "$fixture"/{deploy/migrator,deploy/environments,scripts,.github/scripts,output}
cp -R migrations mise.lock "$fixture/"
cp deploy/migrator/{Dockerfile,bundle.sh,goose.sh,locked.sh,cloud-build.sh} "$fixture/deploy/migrator/"
cp deploy/environments/production.json "$fixture/deploy/environments/"
cp scripts/aiven-migrate.sh "$fixture/scripts/"
cp .github/scripts/release-policy.sh "$fixture/.github/scripts/"
cd "$fixture"
export BUILDER_OUTPUT="$fixture/output" REVISION
REVISION=$(printf '%040d' 1)
printf 'synthetic Goose' > goose
checksum=$(sha256sum goose | cut -d' ' -f1)
sed -i '/^\[tools\."aqua:pressly\/goose"\."platforms.linux-x64"\]$/{n;s/sha256:[a-f0-9]*/sha256:'"$checksum"'/;}' mise.lock
curl() {
  [[ "$*" == *goose_linux_x86_64* ]]
  cp goose "${!#}"
  echo fetch >> events
}
docker() {
  local ctx=${!#}
  case "$1" in
    pull) grep -Fxq "$2" cache 2>/dev/null ;;
    push) echo "$2" >> cache ;;
    build)
      if [[ "$*" == *"--target runtime"* ]]; then
        [[ -x "$ctx/goose" ]] && cmp "$ctx/goose" goose
        echo base >> events
      else
        grep -q '^FROM europe-west4-docker.pkg.dev/tireshop-513806/migration-base/runtime@sha256:' "$ctx/Dockerfile"
        grep -q '^COPY .*migrations/' "$ctx/Dockerfile"
        [[ "$3" == *"/migrations/migrator:$REVISION" ]]
        echo "$ctx" > context
      fi ;;
    image) printf '%s@sha256:%064d\n' "${ctx%:*}" 1 ;;
    run)
      [[ "$*" == *"--network none"* && "$*" == *"--entrypoint /bin/bash"* ]]
      (cd "$(cat context)" && EXPECTED=$(<bundle) bash -ec "$ctx") ;;
    *) exit 1 ;;
  esac
}
export -f docker curl
build() {
  bash deploy/migrator/cloud-build.sh
  [[ $(cat output/output) == "$(bash deploy/migrator/bundle.sh)" ]]
}
build
first=$(cat output/output)
last=$(jq '.migrations.catalog + 1' deploy/environments/production.json)
printf '%s\n' '-- +goose Up' 'SELECT 1;' > "migrations/catalog/$(printf '%05d' "$last")_example.sql"
jq '.migrations.catalog += 1' deploy/environments/production.json > targets
mv targets deploy/environments/production.json
build
[[ $(cat output/output) != "$first" && $(wc -l < events) == 2 ]]
echo '# runtime change' >> deploy/migrator/goose.sh
build
[[ $(wc -l < events) == 4 && $(wc -l < cache) == 2 ]]
touch migrations/requests/invalid.sql
if bash deploy/migrator/cloud-build.sh; then exit 1; fi
echo 'PASS: SQL-only layer reuses base, runtime changes rebuild it, invalid SQL names fail'
