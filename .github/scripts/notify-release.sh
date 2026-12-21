#!/usr/bin/env bash
# Safe to replay on scheduled checks, even when no files changed.
set -euo pipefail
config=deploy/environments/cloud-run.json
if [[ "${1:-}" == check ]]; then
  enabled=false
  if [[ "${RELEASE_NOTIFICATIONS_ENABLED:?}" == true ]]; then
    digest=$(jq -r '.runtime.release_token_sha256 // ""' "$config")
    if [[ "$digest" =~ ^[0-9a-f]{64}$ ]]; then
      enabled=true
    else
      echo '::warning::Staff notifications skipped. Configure the release token digest in Cloud Run settings.'
    fi
  fi
  echo "enabled=$enabled" >> "${GITHUB_OUTPUT:?}"
  exit 0
fi
[[ "${GITHUB_SHA:?}" == "${STOREFRONT_CODE:?}" && "$GITHUB_SHA" =~ ^[a-f0-9]{40}$ ]]
payload=$(jq -ce --arg sha "$GITHUB_SHA" --arg version "$(<VERSION)" '
  select(.schema_version==2 and .code==$sha and .release==$version and .objects["index.html"]) |
  {version:.release,revision:.code}
' "${RUNNER_TEMP:?}/confirmed.json") || { echo 'Publication does not match this release.' >&2; exit 1; }
url=$(jq -er '.runtime.requests_service_url' "$config")
[[ "$url" =~ ^https://tireshop-requests-[a-z0-9.-]+\.run\.app$ ]]
[[ "${RELEASE_TOKEN:-}" =~ ^[a-f0-9]{64}$ ]] || { echo 'Missing or invalid release token.' >&2; exit 1; }
read -r digest _ < <(printf %s "$RELEASE_TOKEN" | sha256sum)
[[ "$digest" == "$(jq -er '.runtime.release_token_sha256' "$config")" ]] ||
  { echo 'Release token does not match the configured digest.' >&2; exit 1; }
# Send the credential on stdin. Do not follow redirects or print the response.
response=$(printf 'Authorization: Bearer %s\n' "$RELEASE_TOKEN" |
  curl --disable --silent --show-error --fail --max-time 15 --retry 2 \
    --header @- --header 'Content-Type: application/json' --data "$payload" \
    "$url/internal/notifications/release")
jq -e '.ok==true' <<< "$response" >/dev/null
