#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
: "${TF_STATE_BUCKET:?Missing production state bucket}"
[[ "$MODE" == settings-plan || "$MODE" == settings-apply || "$MODE" == drift ]] || exit 1

umask 077
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
production_vars=$(bash config.sh path "$work")
terraform init -input=false -lockfile=readonly -backend-config="bucket=$TF_STATE_BUCKET"
terraform output -json service_images |
  jq -e 'select(type == "object" and length > 0) | {images: .}' > "$work/current.tfvars.json" || {
    echo 'Missing service_images. Check the production state before continuing.' >&2
    exit 1
  }
if [[ "$MODE" == drift ]]; then
  bash ../drift.sh "Cloud Run" -var-file="$production_vars" -var-file="$work/current.tfvars.json"
  exit
fi
terraform plan -input=false -lock-timeout=60s -out="$work/settings.tfplan" \
  -var-file="$production_vars" -var-file="$work/current.tfvars.json"
terraform show -json "$work/settings.tfplan" |
  jq -e --slurpfile current "$work/current.tfvars.json" -f settings.jq >/dev/null || {
    echo 'Expected only in-place Cloud Run settings updates with unchanged images. Check state, live templates and the plan.' >&2
    exit 1
  }
if [[ "$MODE" == settings-apply ]]; then
  terraform apply -input=false -lock-timeout=60s "$work/settings.tfplan"
fi
