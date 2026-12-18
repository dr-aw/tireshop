#!/usr/bin/env bash
# Download data only from the exact push to dev. Never execute an artifact.
set -euo pipefail
repo="repos/${GITHUB_REPOSITORY:?}"
dir="$RUNNER_TEMP/cloud-run-release"
mkdir -p "$dir"
tree=$(git rev-parse "$GITHUB_SHA^{tree}")
[[ "$SOURCE" == "$(git rev-parse "$GITHUB_SHA^2")" && "$tree" == "$(git rev-parse "$SOURCE^{tree}")" ]]
run=$(jq -er '.workflow_runs[0].id | numbers' "$RUNNER_TEMP/dev-runs.json")
echo "Checking $GITHUB_SERVER_URL/$GITHUB_REPOSITORY/actions/runs/$run for dev $SOURCE"
# An open release PR and its dev push start concurrently on synchronize.
for i in {1..41}; do
  gh api "$repo/actions/runs/$run" > "$dir/run.json"
  if jq -e '.status=="completed"' "$dir/run.json" >/dev/null; then break; fi
  echo "Waiting for dev CI $run ($i/41)"
  sleep 10
done
attempt=$(jq -er --arg sha "$SOURCE" --arg repo "$GITHUB_REPOSITORY" --argjson run "$run" '
  select(.id==$run and .head_repository.full_name==$repo and .path==".github/workflows/ci.yml"
    and .event=="push" and .head_branch=="dev" and .head_sha==$sha
    and .status=="completed" and .conclusion=="success") | .run_attempt | numbers
' "$dir/run.json") || { echo 'Expected a successful push CI for this dev commit.' >&2; exit 1; }
echo "Checking CI result, Playwright, staging and images for attempt $attempt"
gh api "$repo/actions/runs/$run/attempts/$attempt/jobs?per_page=100" |
  jq -e '
    def passed($name): any(.jobs[]; .name==$name and .conclusion=="success");
    passed("CI result") and passed("images") and passed("browser") and
    any(.jobs[]; .name=="integration" and .conclusion=="success" and
      any(.steps[]; .name=="Staging" and .conclusion=="success"))
  ' >/dev/null
echo 'Checking the release artifact, tree, migrations and image references'
gh run download "$run" --repo "$GITHUB_REPOSITORY" --name "api-release-$run-$attempt" --dir "$dir"
GITHUB_SHA="$SOURCE" bash .github/scripts/cloud-run-release.sh validate
manifest="$dir/api-release.json"
jq -es --arg tree "$tree" --arg version "$(<VERSION)" --slurpfile policy deploy/environments/production.json '
  length==1 and (.[0] | .tree==$tree and .version==$version and .migrations==$policy[0].migrations and
    (.images|keys)==["catalog","exchange","requests"])
' "$manifest" >/dev/null
export DOCKER_CONFIG="$RUNNER_TEMP/registry"
mkdir -p "$DOCKER_CONFIG"
trap 'docker logout ghcr.io >/dev/null 2>&1 || true' EXIT
printf '%s' "$GH_TOKEN" | docker login ghcr.io -u "$GITHUB_ACTOR" --password-stdin
while read -r image; do
  echo "Checking $image"
  docker manifest inspect "$image" >/dev/null
  printf -- '- `%s`\n' "$image" >> "$GITHUB_STEP_SUMMARY"
done < <(jq -r '.images[]' "$manifest")
gh api "$repo/actions/runs/$run" | jq -e --argjson attempt "$attempt" '
  .run_attempt==$attempt and .status=="completed" and .conclusion=="success"' >/dev/null
jq --arg sha "$GITHUB_SHA" --argjson run "$run" --argjson attempt "$attempt" '
  {schema_version,version,commit:$sha,tree,migrations,images,
   source:{commit:.commit,run_id:$run,attempt:$attempt}}
' "$manifest" > "$RUNNER_TEMP/api-release.json"
printf '\nVerified [dev CI %s, attempt %s](%s/%s/actions/runs/%s/attempts/%s) · `%s` · tree `%s`\n' \
  "$run" "$attempt" "$GITHUB_SERVER_URL" "$GITHUB_REPOSITORY" "$run" "$attempt" "$SOURCE" "$tree" >> "$GITHUB_STEP_SUMMARY"
