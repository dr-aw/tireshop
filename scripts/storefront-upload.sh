#!/usr/bin/env bash
set -euo pipefail
: "${BUCKET:?}"
dist=frontend/dist
marker="$dist/publication.json"
prefix="s3://$BUCKET"
# An interrupted upload forces a complete repair on the next run.
printf '{"pending":true}\n' | aws s3 cp - "$prefix/publication.json" --content-type application/json --cache-control no-store
if jq -e '.incremental' "$marker" >/dev/null; then
  stale="$RUNNER_TEMP/obsolete.txt"
  jq -nr --slurpfile before "$SSG_PREVIOUS_PUBLICATION" --slurpfile after "$marker" \
    '($before[0].fingerprints|keys) - ($after[0].fingerprints|keys) | .[]' > "$stale"
  aws s3 cp "$dist/" "$prefix/" --recursive --exclude publication.json --exclude sitemap.xml --only-show-errors
  while IFS= read -r key; do
    [[ "$key" =~ ^(products/[a-f0-9-]+\.html|(blog|catalog)/[a-zA-Z0-9/-]+/index\.html)$ ]]
    aws s3 rm "$prefix/$key" --only-show-errors
  done < "$stale"
  if [[ -f "$dist/sitemap.xml" ]]; then aws s3 cp "$dist/sitemap.xml" "$prefix/sitemap.xml" --only-show-errors; fi
else
  aws s3 sync "$dist/" "$prefix/" --exclude '*.html' --exclude publication.json --only-show-errors
  aws s3 sync "$dist/" "$prefix/" --exclude '*' --include '*.html' --only-show-errors
  for dir in blog catalog products; do
    mkdir -p "$dist/$dir"
    aws s3 sync "$dist/$dir/" "$prefix/$dir/" --delete --exclude '*' --include '*.html' --only-show-errors
  done
fi
aws s3 cp "$marker" "$prefix/publication.json" --cache-control no-store --only-show-errors
