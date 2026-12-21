#!/usr/bin/env bash
# First-time setup by the owner on a trusted host, from the repository root.
set +x
set -euo pipefail
unset GH_DEBUG token
repo=github.com/dr-aw/tireshop
config=deploy/environments/cloud-run.json
if ! jq -e '.runtime != null' "$config" >/dev/null; then
  echo 'Import Cloud Run settings first. See docs/guides/gitops.md, step 2.' >&2
  exit 1
fi
(cd deploy/terraform && bash config.sh render >/dev/null)
url=$(jq -er '.runtime.requests_service_url' "$config")
[[ "$url" =~ ^https://tireshop-requests-[a-z0-9.-]+\.run\.app$ ]] ||
  { echo 'Check the requests service URL before configuring notifications.' >&2; exit 1; }
if ! jq -e '(.runtime.release_token_sha256 // "") == ""' "$config" >/dev/null; then
  echo 'Release token digest already configured. Refusing to replace it.' >&2
  exit 1
fi
names=$(gh secret list --repo "$repo" --env storefront --json name)
if ! jq -e 'all(.[]; .name != "RELEASE_TOKEN")' <<< "$names" >/dev/null; then
  echo 'storefront/RELEASE_TOKEN already exists. Refusing to overwrite it.' >&2
  exit 1
fi

candidate=$(mktemp "$config.XXXXXX")
trap 'rm -f "$candidate"' EXIT
token=$(openssl rand -hex 32)
[[ "$token" =~ ^[a-f0-9]{64}$ ]]
digest=$(printf %s "$token" | openssl dgst -sha256 | awk '{print $NF}')
[[ "$digest" =~ ^[a-f0-9]{64}$ ]]
jq --arg hash "$digest" '.runtime.release_token_sha256 = $hash' "$config" > "$candidate"
printf %s "$token" | gh secret set RELEASE_TOKEN --repo "$repo" --env storefront
unset token
mv "$candidate" "$config"
echo 'Review deploy/environments/cloud-run.json and deploy the requests settings through the release process.'
