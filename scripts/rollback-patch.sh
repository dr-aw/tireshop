#!/usr/bin/env bash
# Produce a reviewable patch for a new release. Never move a tag or change the checkout.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
tag=${1:?Expected a version tag such as v1.1.0}
[[ "$tag" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]]
ref="refs/tags/$tag"
[[ $(git cat-file -t "$ref") == tag ]]
target=$(git rev-parse --verify "$ref^{commit}")
git merge-base --is-ancestor "$target" HEAD
[[ "v$(git show "$target:VERSION")" == "$tag" ]]
git for-each-ref --format='%(contents)' "$ref" |
  jq -es --arg target "$target" --arg version "${tag#v}" '
    length==1 and .[0].commit==$target and .[0].version==$version and
    (.[0].run|test("^[1-9][0-9]*$")) and (.[0].attempt|test("^[1-9][0-9]*$"))
  ' >/dev/null
if ! git diff --quiet "$target" HEAD -- migrations deploy/environments/production.json; then
  echo "Migration history differs. Review compatibility and prepare a forward fix." >&2
  exit 1
fi
for service in catalog exchange requests; do
  if ! git grep -q -F "/api/$service/revision" "$target" -- 'internal/**/*.go' ':!*_test.go'; then
    echo "$tag lacks the $service revision route. Preserve the Gateway contract in a forward fix." >&2
    exit 1
  fi
done
paths=(cmd internal frontend go.mod go.sum)
if git diff --quiet HEAD "$target" -- "${paths[@]}"; then
  echo 'No application changes to roll back.' >&2
  exit 1
fi
git diff --no-ext-diff --no-textconv --binary HEAD "$target" -- "${paths[@]}"
