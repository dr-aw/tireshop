#!/usr/bin/env bash
set -euo pipefail
source scripts/storefront-objects.sh
: "${BUCKET:?}"
dist=frontend/dist
marker="$dist/publication.json"
prefix="s3://$BUCKET"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
# An interrupted upload forces a complete repair on the next run.
printf '{"pending":true}\n' | aws s3 cp - "$prefix/publication.json" --content-type application/json --cache-control no-store
if jq -e '.incremental' "$marker" >/dev/null; then
  stale="$work/obsolete.txt"
  jq -nr --slurpfile before "$SSG_PREVIOUS_PUBLICATION" --slurpfile after "$marker" \
    '($before[0].fingerprints|keys) - ($after[0].fingerprints|keys) | .[]' > "$stale"
  aws s3 cp "$dist/" "$prefix/" --recursive --exclude publication.json --exclude sitemap.xml --only-show-errors
  while IFS= read -r key; do
    [[ "$key" =~ ^(products/[a-f0-9-]+\.html|(blog|catalog)/[a-zA-Z0-9/-]+/index\.html)$ ]]
    aws s3 rm "$prefix/$key" --only-show-errors
  done < "$stale"
  if [[ -f "$dist/sitemap.xml" ]]; then aws s3 cp "$dist/sitemap.xml" "$prefix/sitemap.xml" --only-show-errors; fi
else
  # A size-and-mtime sync can skip a modified object of the same size.
  aws s3 cp "$dist/" "$prefix/" --recursive --exclude '*.html' --exclude publication.json --only-show-errors
  aws s3 cp "$dist/" "$prefix/" --recursive --exclude '*' --include '*.html' --only-show-errors
  for dir in blog catalog products; do
    mkdir -p "$dist/$dir"
    aws s3 sync "$dist/$dir/" "$prefix/$dir/" --size-only --delete --exclude '*' --include '*.html' --only-show-errors
  done
fi

objects="$work/objects.json"
storefront_objects > "$objects"
files="$work/files.json"
find -L "$dist" -type f -printf '%P\0%s\0' |
  jq -Rs '
    split("\u0000") as $fields |
    [range(0; ($fields | length) - 1; 2) as $i |
      {key: $fields[$i], value: ($fields[$i + 1] | tonumber)} |
      select(.key != "publication.json")] | from_entries
  ' > "$files"
# An incremental publication keeps the recorded ETags of untouched files.
# Objects outside this build (for example, old hashed assets) are ignored.
previous="$work/previous-objects.json"
if jq -e '.incremental' "$marker" >/dev/null; then
  jq --rawfile stale "$stale" '.objects | delpaths($stale | split("\n") | map([.]))' \
    "$SSG_PREVIOUS_PUBLICATION" > "$previous"
else
  echo '{}' > "$previous"
fi
published="$work/publication.json"
jq --slurpfile actual "$objects" --slurpfile files "$files" --slurpfile previous "$previous" '
  ($files[0] | to_entries | map(
    $actual[0][.key] as $object |
    if $object.size == .value then {key, value: $object}
    else error("Uploaded object missing or has the wrong size: " + .key) end
  ) | from_entries) as $written |
  .objects = ($previous[0] + $written) |
  if .objects["index.html"] and (. as $publication |
    all(.fingerprints | keys[]; $publication.objects[.] != null))
  then . else error("Storefront object inventory is incomplete") end
' "$marker" > "$published"
aws s3 cp "$published" "$prefix/publication.json" --content-type application/json --cache-control no-store --only-show-errors
