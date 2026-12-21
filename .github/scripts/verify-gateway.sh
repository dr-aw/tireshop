#!/usr/bin/env bash
set -euo pipefail

base_url=${GATEWAY_BASE_URL:-}
if [[ ! "$base_url" =~ ^https://[a-zA-Z0-9.-]+(:[0-9]+)?/?$ ]]; then
  echo 'Set GATEWAY_BASE_URL to the HTTPS origin of the Gateway.' >&2
  exit 1
fi
base_url=${base_url%/}
revision_pattern='^[a-z][a-z0-9.-]{0,62}\z'

# State may contain sensitive values. Extract only validated revision names.
if ! expected_revisions=$(terraform -chdir=deploy/terraform show -json 2>/dev/null |
  jq -er --arg pattern "$revision_pattern" '
    def revision_name: strings | split("/") | last | strings | select(test($pattern));
    def serving_revision:
      select(.reconciling == false) |
      (.latest_ready_revision | revision_name) as $ready |
      select((.latest_created_revision | revision_name) == $ready) |
      (.traffic_statuses // [] | map(select(.percent > 0))) as $traffic |
      select(($traffic | map(.percent) | add) == 100 and
        all($traffic[]; ((.revision | revision_name) // "") == $ready)) |
      $ready;

    .values.root_module.resources as $resources |
    ["catalog", "requests", "exchange"][] as $service |
    ($resources | map(select(.address == ("google_cloud_run_v2_service.api[" + ($service | tojson) + "]")))) as $matches |
    [$service, (if ($matches | length) == 1 then ($matches[0].values | serving_revision) // "" else "" end)] |
    @tsv
  ' 2>/dev/null); then
  echo 'Could not read Cloud Run revisions from the applied Terraform state.' >&2
  exit 1
fi

while IFS=$'\t' read -r service expected; do
  if [[ -z "$expected" ]]; then
    printf '%s: Terraform state must show a ready revision with 100%% of traffic.\n' "$service" >&2
    exit 1
  fi
done <<< "$expected_revisions"

status=0
while IFS=$'\t' read -r service expected; do
  if ! actual=$(curl -q --fail --silent --show-error --proto '=https' \
    --connect-timeout 5 --max-time 15 --max-filesize 4096 \
    --retry 3 --retry-delay 2 --retry-max-time 45 \
    --header 'Cache-Control: no-cache, no-store' \
    --write-out $'\n%{http_code}' -- "$base_url/api/$service/revision" |
    jq -eRrs --arg pattern "$revision_pattern" '
      split("\n") | select(last == "200") | .[:-1] | join("\n") | fromjson |
      select(keys == ["revision"]) | .revision | strings | select(test($pattern))
    ' 2>/dev/null); then
    printf '%s: Gateway did not return HTTP 200 with a valid revision.\n' "$service" >&2
    status=1
  elif [[ "$actual" != "$expected" ]]; then
    printf '%s: expected %s, Gateway served %s.\n' "$service" "$expected" "$actual" >&2
    status=1
  else
    printf '%s: Gateway served %s.\n' "$service" "$actual"
  fi
done <<< "$expected_revisions"
exit "$status"
