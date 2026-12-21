#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."

fixture=$(mktemp -d)
trap 'rm -rf "$fixture"' EXIT
export GATEWAY_TEST_DIR="$fixture"
export GATEWAY_BASE_URL=https://gateway.invalid/
mkdir "$fixture/bin"

cat > "$fixture/bin/terraform" <<'SH'
#!/usr/bin/env bash
set -euo pipefail
[[ "$*" == '-chdir=deploy/terraform show -json' ]]
cat "$GATEWAY_TEST_DIR/state"
SH
cat > "$fixture/bin/curl" <<'SH'
#!/usr/bin/env bash
set -euo pipefail
[[ "$1" == -q && " $* " == *' --header Cache-Control: no-cache, no-store '* ]]
[[ " $* " != *' --location '* ]]
url=${!#}
case "$url" in
  https://gateway.invalid/api/catalog/revision|https://gateway.invalid/api/requests/revision|https://gateway.invalid/api/exchange/revision) ;;
  *) exit 2 ;;
esac
printf '%s\n' "$url" >> "$GATEWAY_TEST_DIR/calls"
service=${url%/revision}
service=${service##*/}
cat "$GATEWAY_TEST_DIR/$service"
case "${MODE:-}:$service" in
  redirect:exchange) printf '\n302' ;;
  failure:exchange) exit 7 ;;
  *) printf '\n200' ;;
esac
SH
chmod +x "$fixture/bin/terraform" "$fixture/bin/curl"
export PATH="$fixture/bin:$PATH"

jq -n '{
  values: {root_module: {resources: [
    ["catalog", "requests", "exchange"][] as $service |
    ("tireshop-" + $service + "-00042-xyz") as $revision |
    (if $service == "catalog"
      then "projects/demo/locations/demo/services/tireshop-catalog/revisions/" + $revision
      else $revision end) as $ready |
    {
      address: ("google_cloud_run_v2_service.api[" + ($service | tojson) + "]"),
      values: {
        latest_ready_revision: $ready,
        latest_created_revision: $ready,
        reconciling: false,
        traffic_statuses: [{revision: $revision, percent: 100}, {revision: "tagged-old", percent: 0}],
        env: "state-fixture-marker"
      }
    }
  ]}}
}' > "$fixture/ready"
cp "$fixture/ready" "$fixture/state"
for service in catalog requests exchange; do
  printf '{"revision":"tireshop-%s-00042-xyz"}\n' "$service" > "$fixture/$service"
done

verify() {
  : > "$fixture/calls"
  bash .github/scripts/verify-gateway.sh > "$fixture/log" 2>&1
}

expect_failure() {
  local message=$1
  if verify; then
    echo "Expected verification to fail ($message)." >&2
    exit 1
  fi
  if grep -Fq 'fixture-marker' "$fixture/log"; then
    echo 'Verification logged untrusted input.' >&2
    exit 1
  fi
  if ! grep -Fq "$message" "$fixture/log"; then
    printf 'Expected diagnostic: %s\n' "$message" >&2
    cat "$fixture/log" >&2
    exit 1
  fi
}

verify
diff -u <(printf 'https://gateway.invalid/api/%s/revision\n' catalog requests exchange) "$fixture/calls"
GATEWAY_BASE_URL='' expect_failure 'Set GATEWAY_BASE_URL'
[[ ! -s "$fixture/calls" ]]

MODE=redirect expect_failure 'exchange: Gateway did not return HTTP 200'
MODE=failure expect_failure 'exchange: Gateway did not return HTTP 200'
cp "$fixture/exchange" "$fixture/exchange-good"
printf '{"revision":"tireshop-exchange-00041-old"}' > "$fixture/exchange"
expect_failure 'exchange: expected tireshop-exchange-00042-xyz, Gateway served tireshop-exchange-00041-old.'
printf '{"revision":"tireshop-requests-00042-xyz"}' > "$fixture/exchange"
expect_failure 'exchange: expected tireshop-exchange-00042-xyz, Gateway served tireshop-requests-00042-xyz.'
for response in '<html>response-fixture-marker</html>' '{"revision":null}' \
  '{"revision":"tireshop-exchange-00042-xyz\n"}' '{"revision":"tireshop-exchange-00042-xyz"}{}'; do
  printf '%s' "$response" > "$fixture/exchange"
  expect_failure 'exchange: Gateway did not return HTTP 200'
done
cp "$fixture/exchange-good" "$fixture/exchange"

for filter in 'del(.[2])' '.[2].values.latest_ready_revision = ""' \
  '.[2].values.latest_created_revision = "tireshop-exchange-pending"' \
  '.[2].values.reconciling = true' \
  '.[2].values.traffic_statuses[0].revision = null' \
  '.[2].values.traffic_statuses[0].revision = "tireshop-exchange-old"' \
  '.[2].values.traffic_statuses[0].percent = 90 | .[2].values.traffic_statuses[1].percent = 10'; do
  jq ".values.root_module.resources |= ($filter)" "$fixture/ready" > "$fixture/state"
  expect_failure 'exchange: Terraform state must show a ready revision'
  [[ ! -s "$fixture/calls" ]]
done
printf 'invalid state-fixture-marker' > "$fixture/state"
expect_failure 'Could not read Cloud Run revisions'
[[ ! -s "$fixture/calls" ]]

echo 'PASS: Gateway revision matching, stale responses, invalid responses and incomplete Cloud Run state'
