#!/usr/bin/env bash
# Only synthetic values and a shell stub. No credentials, Terraform state or network.
set -euo pipefail
cd "$(dirname "$0")/.."
export MODE=plan GRAFANA_URL=https://example.grafana.net GRAFANA_AUTH=synthetic
export TF_STATE_BUCKET=tireshop-monitoring-123 TF_VAR_alert_email=example@example.invalid TF_VAR_datasource_uid=synthetic
export fixture
fixture=$(mktemp -d)
trap 'rm -rf "$fixture"' EXIT
terraform() {
  case "$1" in
    init|validate|test) ;;
    plan) local out="${*: -1}"; printf synthetic > "${out#-out=}" 2>/dev/null || return 1 ;;
    show) cat "$fixture/plan.json" ;;
    apply) [[ $(cat "${*: -1}") == synthetic ]] && touch "$fixture/applied" ;;
    *) return 1 ;;
  esac
}
export -f terraform
jq -n '{resource_changes: [
  "grafana_dashboard.shop",
  "google_logging_metric.login[\"failed\"]",
  "google_logging_metric.login[\"limited\"]",
  "google_logging_metric.login[\"success\"]",
  "google_monitoring_alert_policy.shop[\"failed\"]",
  "google_monitoring_alert_policy.shop[\"limited\"]",
  "google_monitoring_alert_policy.shop[\"server\"]",
  "google_monitoring_notification_channel.email"
] | map({address: ., change: {actions: ["create"]}})}' > "$fixture/plan.json"
bash release.sh
test ! -f "$fixture/applied"
export MODE=apply
bash release.sh
test -f "$fixture/applied"
rm "$fixture/applied"
cp "$fixture/plan.json" "$fixture/original.json"
for change in '.resource_changes[0].change.actions = ["delete","create"]' '.resource_changes[0].address = "google_cloud_run_v2_service.api"'; do
  jq "$change" "$fixture/original.json" > "$fixture/changed"
  mv "$fixture/changed" "$fixture/plan.json"
  if bash release.sh 2>/dev/null; then exit 1; fi
  test ! -f "$fixture/applied"
done
echo 'PASS: monitoring plan, apply and refusal of destructive or unrelated changes.'
