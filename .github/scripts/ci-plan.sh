#!/usr/bin/env bash
# Only a push of the tested merge can reuse the feature checks.
set -euo pipefail
repo="repos/${GITHUB_REPOSITORY:?}"
tree=$(git rev-parse "$GITHUB_SHA^{tree}")
read -r first second extra <<< "$(git show -s --format=%P "$GITHUB_SHA")"
mode=full
base=''
source=''
feature_passed() {
  local runs="$repo/actions/workflows/ci.yml/runs" proof
  # A failed or cancelled previous push may contain unchecked changes.
  gh api "$runs?event=push&branch=dev&head_sha=$first&per_page=1" |
    jq -e --arg repo "$GITHUB_REPOSITORY" --arg base "$first" '
      .workflow_runs[0] | .head_repository.full_name==$repo and .head_sha==$base and
      .head_branch=="dev" and .event=="push" and .conclusion=="success"
    ' >/dev/null || return 1
  proof=$(gh api "$runs?event=pull_request&head_sha=$second&per_page=1" |
    jq -er --arg repo "$GITHUB_REPOSITORY" --arg head "$second" '
      .workflow_runs[0] | select(.path==".github/workflows/ci.yml" and
        .head_repository.full_name==$repo and .head_sha==$head and
        .event=="pull_request" and .status=="completed" and .conclusion=="success") |
      "\(.id|numbers)/attempts/\(.run_attempt|numbers)"') || return 1
  gh api "$repo/actions/runs/$proof/jobs?per_page=100" |
    jq -e --arg marker "Checked dev base $first tree $tree" '
      any(.jobs[]; .name=="CI result" and .conclusion=="success" and
        any(.steps[]; .name==$marker and .conclusion=="success"))' >/dev/null
}
case "$GITHUB_EVENT_NAME:${GITHUB_BASE_REF:-}:$GITHUB_REF" in
  pull_request:dev:*)
    mode=feature
    base=${PR_BASE_SHA:?} ;;
  push::refs/heads/dev)
    if [[ -n "$second" && -z "$extra" ]] && feature_passed; then
      mode=integrate
      base=$first
    fi ;;
  pull_request:main:*|push::refs/heads/main)
    if [[ -n "$second" && -z "$extra" && "$(git rev-parse "$second^{tree}")" == "$tree" ]] &&
       { [[ "$GITHUB_EVENT_NAME" == push ]] ||
         [[ "$GITHUB_HEAD_REF" == dev && "$PR_HEAD_REPO" == "$GITHUB_REPOSITORY" && "$PR_HEAD_SHA" == "$second" ]]; }; then
      source=$second
    fi ;;
esac
# An unrelated merge, manual run or missing dev history gets fresh checks.
if [[ -n "$source" ]]; then
  runs="$repo/actions/workflows/ci.yml/runs?event=push&branch=dev&head_sha=$source&per_page=1"
  if gh api "$runs" > "$RUNNER_TEMP/dev-runs.json" &&
     jq -e '.workflow_runs | length > 0' "$RUNNER_TEMP/dev-runs.json" >/dev/null; then
    mode=verify
  fi
fi
bash .github/scripts/changes.sh "$base" "$GITHUB_SHA" > "$RUNNER_TEMP/changes"
# changes.sh emits only these four boolean flags.
source "$RUNNER_TEMP/changes"
staging=true
case "$mode" in
  feature) staging=false ;;
  integrate) backend=false infra=false markdown=false ;;
  verify) backend=false frontend=false infra=false markdown=false staging=false ;;
esac
for name in mode tree source backend frontend infra markdown staging; do
  printf '%s=%s\n' "$name" "${!name}"
done
