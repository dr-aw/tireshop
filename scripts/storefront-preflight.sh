#!/usr/bin/env bash
# Read the published marker and freeze a single public snapshot for this build.
set -euo pipefail
: "${BUCKET:?}" "${SITE_ORIGIN:?}"
[[ "$SITE_ORIGIN" == https://* ]]
prefix="s3://$BUCKET"
key=$(aws s3api list-objects-v2 --bucket "$BUCKET" --prefix publication.json --query "Contents[?Key=='publication.json'].Key | [0]" --output text)
previous="$RUNNER_TEMP/previous.json"
if [[ "$key" == publication.json ]]; then
  aws s3 cp "$prefix/publication.json" "$previous" --only-show-errors
else
  echo '{}' > "$previous"
fi
snapshot="$RUNNER_TEMP/snapshot.json"
curl --fail --silent --show-error --max-time 60 --max-filesize 33554432 "${SITE_ORIGIN%/}/api/products/snapshot" -o "$snapshot"
jq -e '.materials | type == "array"' "$snapshot" >/dev/null || { echo "Public snapshot must include materials" >&2; exit 1; }
version=$(jq -er '.version | select(test("^[a-f0-9]{64}$"))' "$snapshot")
if [[ "${FORCE_BUILD:-false}" != true ]] && jq -e --arg version "$version" --arg code "$STOREFRONT_CODE" --arg origin "$SITE_ORIGIN" --arg media "${VITE_MEDIA_BASE_URL:-}" \
  '.snapshot==$version and .code==$code and .origin==$origin and .media==$media and (.fingerprints|type=="object")' "$previous" >/dev/null; then
  echo 'build=false' >> "$GITHUB_OUTPUT"
else
  echo 'build=true' >> "$GITHUB_OUTPUT"
  echo "SSG_SNAPSHOT_FILE=$snapshot" >> "$GITHUB_ENV"
  if [[ "${FORCE_BUILD:-false}" != true ]]; then echo "SSG_PREVIOUS_PUBLICATION=$previous" >> "$GITHUB_ENV"; fi
fi
