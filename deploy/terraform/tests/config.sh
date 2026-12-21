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
cat > "$config" <<'JSON'
{"project_id":"tireshop-513806","region":"asia-southeast1","cloud_run_region":"europe-west4",
 "deploy_services":true,"prepare_exchange":true,"runtime":null}
JSON
export TF_PRODUCTION_TFVARS='synthetic = true'
[[ $(bash config.sh path "$work") == "$work/production.tfvars" ]]
if GITOPS_RELEASE=true bash config.sh path "$work" 2>/dev/null; then exit 1; fi
jq '{variables:(del(.runtime) + {
  images:{catalog:"stale"},public_without_invoker_iam:["catalog"],enable_public_media:false,
  catalog_service_url:"https://catalog.run.app",requests_service_url:"https://requests.run.app",
  secret_versions:{catalog:"1",requests:"2",ca:"1"},exchange_secret_versions:{password:"1",token:"2"},
  storefront_dispatch_secret:"dispatch",photo_uploads:null} | map_values({value:.}))}' "$config" > "$work/plan"
bash config.sh export < "$work/plan" > "$config"
file=$(GITOPS_RELEASE=true bash config.sh path "$work")
jq -e 'has("images")==false and has("synthetic")==false and .secret_versions.requests=="2"' "$file" >/dev/null
for edit in '.password="secret"' '.photo_uploads={"access_key":"fixture"}' '.secret_versions.extra="1"' \
  '.release_token_sha256="invalid"' '.release_token_sha256=false' '.catalog_service_url="http://example.invalid"' '.exchange_secret_versions.token="latest"'; do
  jq ".runtime |= ($edit)" "$config" > "$work/bad"
  if jq -e --arg mode render -f config.jq "$work/bad" >/dev/null 2>&1; then exit 1; fi
done
echo 'PASS: explicit Cloud Run import, ignored stale settings, unexpected fields rejected'
