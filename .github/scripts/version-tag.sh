#!/usr/bin/env bash
# The public tag records the exact CI attempt. Deployment still verifies its artifact.
set -euo pipefail
repo="repos/${GITHUB_REPOSITORY:?}"
resolve_tag() {
  local tag=$1 object
  [[ "$tag" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]]
  object=$(gh api "$repo/git/ref/tags/$tag" --jq '.object | select(.type=="tag") | .sha')
  [[ "$object" =~ ^[a-f0-9]{40}$ ]]
  gh api "$repo/git/tags/$object" | jq -ec --arg tag "$tag" '
    select(.tag==$tag and .object.type=="commit") |
    .object.sha as $sha | .message | fromjson |
    select(.commit==$sha and (.commit|test("^[a-f0-9]{40}$")) and
      ("v"+.version)==$tag and (.run|test("^[1-9][0-9]*$")) and (.attempt|test("^[1-9][0-9]*$")))
  '
}

case "${1:-}" in
  resolve) resolve_tag "${2:?Tag required}"; exit ;;
  publish) ;;
  *) exit 2 ;;
esac

[[ "$GITHUB_REF" == refs/heads/main && "$GITHUB_EVENT_NAME" == workflow_run ]]
version=$(<VERSION)
tag="v$version"
notes="$RUNNER_TEMP/release-notes.md"
bash scripts/release-notes.sh > "$notes"
bash .github/scripts/cloud-run-release.sh fetch
dir="$RUNNER_TEMP/cloud-run-release"
jq -e --arg attempt "$CI_ATTEMPT" --arg version "$version" --arg sha "$GITHUB_SHA" \
  --arg tree "$(git rev-parse 'HEAD^{tree}')" --slurpfile policy deploy/environments/production.json \
  --slurpfile run "$dir/ci-run.json" '
  .tree==$tree and .migrations==$policy[0].migrations and
  (.images|keys)==["catalog","exchange","requests"] and
  .version==$version and .commit==$sha and ($run[0].run_attempt|tostring)==$attempt
' "$dir/api-release.json" >/dev/null
[[ "$(gh api "$repo/git/ref/heads/main" --jq .object.sha)" == "$GITHUB_SHA" ]]

exists=$(gh api "$repo/git/matching-refs/tags/$tag" |
  jq -r --arg ref "refs/tags/$tag" 'any(.[]; .ref==$ref)')
if [[ "$exists" == false ]]; then
  message=$(jq -cn --arg version "$version" --arg sha "$GITHUB_SHA" --arg run "$CI_RUN_ID" \
    --arg attempt "$CI_ATTEMPT" '{version:$version,commit:$sha,run:$run,attempt:$attempt}')
  object=$(gh api "$repo/git/tags" -f tag="$tag" -f message="$message" -f object="$GITHUB_SHA" -f type=commit --jq .sha)
  [[ "$(gh api "$repo/git/ref/heads/main" --jq .object.sha)" == "$GITHUB_SHA" ]]
  gh api "$repo/git/refs" -f ref="refs/tags/$tag" -f sha="$object" --silent
fi
record=$(resolve_tag "$tag")
[[ $(jq -r .commit <<< "$record") == "$GITHUB_SHA" ]] || {
  echo "$tag belongs to another commit. Choose a new version." >&2
  exit 1
}
run=$(jq -r .run <<< "$record")
attempt=$(jq -r .attempt <<< "$record")
printf '\n[CI %s · попытка %s](%s/%s/actions/runs/%s/attempts/%s) · `%s`\n' \
  "$run" "$attempt" "$GITHUB_SERVER_URL" "$GITHUB_REPOSITORY" "$run" "$attempt" "$GITHUB_SHA" >> "$notes"
if ! gh release view "$tag" --repo "$GITHUB_REPOSITORY" --json tagName >/dev/null; then
  gh release create "$tag" --repo "$GITHUB_REPOSITORY" --verify-tag --title "tireshop $tag" --notes-file "$notes"
fi
printf '[tireshop %s](%s/%s/releases/tag/%s)\n' "$tag" "$GITHUB_SERVER_URL" "$GITHUB_REPOSITORY" "$tag" >> "$GITHUB_STEP_SUMMARY"
