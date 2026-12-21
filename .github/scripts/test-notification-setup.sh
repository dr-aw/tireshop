#!/usr/bin/env bash
# Fake GitHub CLI. Exercise the owner command without credentials or network.
set -euo pipefail
script="$PWD/scripts/setup-release-notifications.sh"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/deploy/"{terraform,environments} "$work/bin"
cp deploy/terraform/config.{sh,jq} "$work/deploy/terraform/"
cp deploy/environments/cloud-run.json "$work/base"
cd "$work"
export PATH="$work/bin:$PATH"
cat > bin/gh <<'SH'
#!/usr/bin/env bash
set -euo pipefail
case "$*" in
  'secret list --repo github.com/dr-aw/tireshop --env storefront --json name')
    echo "${EXISTING:-[]}" ;;
  'secret set RELEASE_TOKEN --repo github.com/dr-aw/tireshop --env storefront')
    value=$(cat)
    [[ "$value" =~ ^[a-f0-9]{64}$ && -z "${DENY:-}" ]]
    printf %s "$value" | sha256sum | cut -d' ' -f1 > received ;;
  *) exit 1 ;;
esac
SH
chmod +x bin/gh
config=deploy/environments/cloud-run.json
jq '.runtime=null' base > "$config"
if bash "$script"; then exit 1; fi
jq '.runtime={catalog_service_url:"https://catalog.run.app",requests_service_url:"https://tireshop-requests-123.run.app",
  enable_public_media:false,photo_uploads:null,public_without_invoker_iam:[],storefront_dispatch_secret:"",
  secret_versions:{catalog:"1",requests:"1",ca:"1"},exchange_secret_versions:{password:"1",token:"1"}}' base > "$config"
cp "$config" before
if EXISTING='[{"name":"RELEASE_TOKEN"}]' bash "$script"; then exit 1; fi
if DENY=1 bash "$script"; then exit 1; fi
cmp before "$config"
test ! -e received
bash "$script"
[[ $(jq -er .runtime.release_token_sha256 "$config") == "$(cat received)" ]]
jq 'del(.runtime.release_token_sha256)' "$config" | cmp before -
if bash "$script"; then exit 1; fi
echo 'PASS: first-time setup, digest, failed upload, existing credential and missing runtime'
