#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
bash config.sh check >/dev/null
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir -p "$work"/{environments,terraform}
cp config.sh config.jq "$work/terraform"
cd "$work/terraform"
config=../environments/cloud-run.json
urls=../environments/services.json
cat > "$urls" <<'JSON'
{"catalog":"https://tireshop-catalog-test.run.app","requests":"https://tireshop-requests-test.run.app",
 "exchange":"https://tireshop-exchange-test.run.app","gateway":"https://gateway.example.org",
 "gateway_default":"https://gateway.example.invalid","storefront_www":"https://www.example.org"}
JSON
cat > "$config" <<'JSON'
{"project_id":"tireshop-513806","region":"asia-southeast1","cloud_run_region":"europe-west4",
 "deploy_services":true,"prepare_exchange":true,"runtime":null}
JSON
export TF_PRODUCTION_TFVARS='synthetic = true'
for mode in check render path; do
  if bash config.sh "$mode" "$work" 2>/dev/null; then exit 1; fi
done
jq '{variables:(del(.runtime) + {
  images:{catalog:"stale"},public_without_invoker_iam:["catalog"],enable_public_media:false,
  catalog_service_url:"https://tireshop-catalog-test.run.app",requests_service_url:"https://tireshop-requests-test.run.app",
  secret_versions:{catalog:"1",requests:"2",ca:"1"},exchange_secret_versions:{password:"1",token:"2"},
  storefront_dispatch_secret:"dispatch",photo_uploads:null} | map_values({value:.}))}' "$config" > "$work/plan"
bash config.sh export < "$work/plan" > "$config"
file=$(bash config.sh path "$work")
jq -e '.runtime | has("catalog_service_url")==false and has("requests_service_url")==false' "$config" >/dev/null
jq -e --slurpfile urls "$urls" 'has("images")==false and has("synthetic")==false and .secret_versions.requests=="2"
  and .catalog_service_url==$urls[0].catalog and .requests_service_url==$urls[0].requests
  and (has("exchange") or has("gateway") | not)' "$file" >/dev/null
cp "$urls" "$work/good"
for edit in 'del(.exchange)' '.requests=.catalog' '.exchange+="?token=test"' '.extra=true' '.gateway="http://example.org"'; do
  jq "$edit" "$work/good" > "$urls"
  if bash config.sh render >/dev/null 2>&1; then exit 1; fi
done
jq '.requests="https://tireshop-requests-new.run.app"' "$work/good" > "$urls"
if bash config.sh export < "$work/plan" >/dev/null 2>&1; then exit 1; fi
bash config.sh render | jq -e '.requests_service_url=="https://tireshop-requests-new.run.app"' >/dev/null
cp "$config" "$work/original"
for edit in '.password="secret"' '.photo_uploads={"access_key":"fixture"}' '.secret_versions.extra="1"' \
  '.catalog_service_url="http://example.invalid"' '.exchange_secret_versions.token="latest"'; do
  jq ".runtime |= ($edit)" "$work/original" > "$config"
  if bash config.sh render >/dev/null 2>&1; then exit 1; fi
done
echo 'PASS: explicit Cloud Run import, ignored stale settings, unexpected fields rejected'
