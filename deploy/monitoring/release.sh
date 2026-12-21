#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

: "${GRAFANA_AUTH:?Missing Grafana service account token}"
: "${TF_VAR_alert_email:?Missing MONITORING_EMAIL}"
: "${TF_VAR_datasource_uid:?Missing GRAFANA_DATASOURCE_UID}"
[[ "$MODE" == plan || "$MODE" == apply || "$MODE" == drift ]] || exit 1
[[ "$GRAFANA_URL" =~ ^https://[a-z0-9-]+\.grafana\.net$ ]] || {
  echo "Expected the Grafana Cloud stack URL without trailing slash." >&2
  exit 1
}
[[ "$TF_STATE_BUCKET" =~ ^tireshop-monitoring-[0-9]+$ ]] || {
  echo "Use the monitoring state bucket from bootstrap." >&2
  exit 1
}

umask 077
plan=$(mktemp)
trap 'rm -f "$plan"' EXIT
terraform init -input=false -lockfile=readonly -backend-config="bucket=$TF_STATE_BUCKET"
terraform validate
terraform test -no-color
if [[ "$MODE" == drift ]]; then
  bash ../drift.sh Monitoring
  exit
fi
terraform plan -input=false -lock-timeout=60s -out="$plan"
# Inspect the saved plan in memory. Never upload the plan or its JSON.
terraform show -json "$plan" | jq -e -f plan.jq >/dev/null || {
  echo "Unexpected resource, replacement or deletion. Review the plan manually." >&2
  exit 1
}
if [[ "$MODE" == apply ]]; then
  terraform apply -input=false -lock-timeout=60s "$plan"
fi
