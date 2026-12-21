#!/usr/bin/env bash
set -euo pipefail
script="$PWD/.github/scripts/notify-release.sh"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cd "$work"
export RUNNER_TEMP="$work" GITHUB_SHA STOREFRONT_CODE RELEASE_TOKEN
GITHUB_SHA=$(printf '%040d' 1)
STOREFRONT_CODE=$GITHUB_SHA
RELEASE_TOKEN=$(printf '%064d' 2)
mkdir -p deploy/environments
check_setting() {
  RELEASE_NOTIFICATIONS_ENABLED=$1 GITHUB_OUTPUT="$work/setting" bash "$script" check
  [[ $(<setting) == "enabled=$2" ]]
  rm setting
}
echo '{"runtime":null}' > deploy/environments/cloud-run.json
check_setting true false
read -r digest _ < <(printf %s "$RELEASE_TOKEN" | sha256sum)
jq -n --arg digest "$digest" '{runtime:{release_token_sha256:$digest,
  requests_service_url:"https://tireshop-requests-123.europe-west4.run.app"}}' > deploy/environments/cloud-run.json
check_setting false false
check_setting true true
echo 1.2.0 > VERSION
jq -n --arg sha "$GITHUB_SHA" '{schema_version:2,code:$sha,release:"1.2.0",objects:{"index.html":{}}}' > marker
curl() {
  [[ "$*" != *"$RELEASE_TOKEN"* && "$(cat)" == "Authorization: Bearer $RELEASE_TOKEN" ]]
  [[ "${!#}" == https://tireshop-requests-123.europe-west4.run.app/internal/notifications/release ]]
  [[ "$*" == *'"version":"1.2.0"'* && "$*" == *"$GITHUB_SHA"* ]]
  touch called
  echo '{"ok":true}'
}
export -f curl
for edit in '.release="old"' '.code="other"' '{pending:true}' 'del(.objects)'; do
  jq "$edit" marker > confirmed.json
  if bash "$script"; then exit 1; fi
  test ! -f called
done
cp marker confirmed.json
if RELEASE_TOKEN='' bash "$script"; then exit 1; fi
if RELEASE_TOKEN=$(printf '%064d' 3) bash "$script"; then exit 1; fi
test ! -f called
bash "$script"
test -f called
echo 'PASS: callback requires confirmed version, revision and credential'
