#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
export TF_STATE_BUCKET=synthetic TF_PRODUCTION_TFVARS='images = { catalog = "stale" }'
export fixture image
fixture=$(mktemp -d)
trap 'rm -rf "$fixture"' EXIT
image="test-docker.pkg.dev/project/repo/catalog@sha256:$(printf 'a%.0s' {1..64})"
terraform() {
  case "$1" in
    init) ;;
    output) [[ -z "${NO_IMAGES:-}" ]] || { echo "{}"; return; }; jq -n --arg image "$image" '{catalog:$image}' ;;
    plan)
      local last="${*: -1}"
      jq -e --arg image "$image" '.images.catalog == $image' "${last#-var-file=}" >/dev/null || return 1
      printf synthetic > "${4#-out=}" ;;
    show) cat "$fixture/plan.json" ;;
    apply) [[ $(cat "${*: -1}") == synthetic ]] && touch "$fixture/applied" ;;
    *) return 1 ;;
  esac
}
export -f terraform
jq -n --arg image "$image" '
  {id:"projects/tireshop-513806/locations/europe-west4/services/tireshop-catalog",
   template:[{containers:[{image:$image}]}]} as $service |
  {resource_changes:[{type:"google_cloud_run_v2_service",index:"catalog",
    address:"google_cloud_run_v2_service.api[\"catalog\"]",
    change:{actions:["update"],before:$service,after:$service}}]}' > "$fixture/base.json"
cp "$fixture/base.json" "$fixture/plan.json"
MODE=settings-plan bash settings.sh
test ! -f "$fixture/applied"
export MODE=settings-apply
bash settings.sh
test -f "$fixture/applied"
rm "$fixture/applied"
if NO_IMAGES=1 bash settings.sh 2>/dev/null; then exit 1; fi
test ! -f "$fixture/applied"
for edit in '.change.before.template[0].containers[0].image = "drift"' \
  '.change.after.template[0].containers[0].image = "rollback"' \
  '.change.actions = ["delete","create"]' '.type = "other"' '.change.after.template = null'; do
  jq ".resource_changes[0] |= ($edit)" "$fixture/base.json" > "$fixture/plan.json"
  if bash settings.sh 2>/dev/null; then exit 1; fi
  test ! -f "$fixture/applied"
done
echo 'PASS: settings plan, apply, image drift and unsafe changes.'
