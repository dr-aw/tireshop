#!/usr/bin/env bash
# An annotated tag pins the first successful CI manifest for this main commit.
set -euo pipefail
repo="repos/${GITHUB_REPOSITORY:?}"
sha="${GITHUB_SHA:?}"
[[ "$sha" =~ ^[0-9a-f]{40}$ && "$GITHUB_REF" == refs/heads/main ]]
tag="production/$sha"
release_dir="${RUNNER_TEMP:?}/cloud-run-release"
manifest="$release_dir/api-release.json"
policy=deploy/environments/production.json
mkdir -p "$release_dir"
verify_head() {
  [[ $(gh api "$repo/git/ref/heads/main" --jq .object.sha) == "$sha" ]] || {
    echo 'A newer main revision superseded this release.' >&2
    exit 1
  }
}
verify_head
case "${1:?record, resolve, migrate, check, pending, ready, failed or storefront}" in
  record)
    [[ "$GITHUB_EVENT_NAME" == workflow_run ]]
    jq -e --arg repo "$GITHUB_REPOSITORY" --arg sha "$sha" '
      .workflow_run | .head_repository.full_name==$repo and .head_branch=="main" and
      .path==".github/workflows/ci.yml" and .head_sha==$sha and .conclusion=="success" and
      (.event=="push" or .event=="workflow_dispatch")
    ' "$GITHUB_EVENT_PATH" >/dev/null
    CI_RUN_ID=$(jq -er '.workflow_run.id|numbers' "$GITHUB_EVENT_PATH")
    export CI_RUN_ID
    bash .github/scripts/cloud-run-release.sh fetch
    bash .github/scripts/cloud-run-release.sh validate
    jq -e --slurpfile ci "$release_dir/ci-run.json" '
      .workflow_run.run_attempt==$ci[0].run_attempt
    ' "$GITHUB_EVENT_PATH" >/dev/null
    gh api "$repo/actions/runs/$CI_RUN_ID/jobs?filter=latest&per_page=100" > "$release_dir/jobs.json"
    bash .github/scripts/release-policy.sh
    jq -ec --arg run "$CI_RUN_ID" --arg version "$(<VERSION)" --slurpfile policy "$policy" \
      --arg tree "$(git rev-parse 'HEAD^{tree}')" --slurpfile jobs "$release_dir/jobs.json" '
      def passed($job; $step): any($jobs[0].jobs[];
        .name==$job and .conclusion=="success" and
        any(.steps[]; .name==$step and .conclusion=="success"));
      select(.tree==$tree and .version==$version and .migrations==$policy[0].migrations and
        (.images|keys)==["catalog","exchange","requests"]) |
      if .source then
        select(passed("repository"; "Verify dev release") and
          (.source.commit | test("^[a-f0-9]{40}$")) and
          (.source.run_id | type=="number") and (.source.attempt | type=="number"))
      else
        select(passed("integration"; "Staging"))
      end |
      {schema_version,version,commit,tree,source,images,ci_run_id:$run,migrations}
    ' "$manifest" > "$release_dir/tag.json"
    existing=$(gh api "$repo/git/matching-refs/tags/$tag" --jq 'length')
    if [[ "$existing" == 0 ]]; then
      object=$(GH_TOKEN="${TAG_TOKEN:?}" gh api "$repo/git/tags" -f tag="$tag" -F "message=@$release_dir/tag.json" \
        -f object="$sha" -f type=commit --jq .sha)
      verify_head
      GH_TOKEN="$TAG_TOKEN" gh api "$repo/git/refs" -f ref="refs/tags/$tag" -f sha="$object" --silent
    fi
    ;;
  resolve)
    object=$(gh api "$repo/git/ref/tags/$tag" --jq '.object | select(.type=="tag") | .sha')
    [[ "$object" =~ ^[0-9a-f]{40}$ ]]
    gh api "$repo/git/tags/$object" | jq -e --arg tag "$tag" --arg sha "$sha" \
      --arg tree "$(git rev-parse 'HEAD^{tree}')" --arg version "$(<VERSION)" --slurpfile policy "$policy" '
      select(.tag==$tag and .object.type=="commit" and .object.sha==$sha) |
      .message | fromjson | select(.tree==$tree and .version==$version and .migrations==$policy[0].migrations and
        (.ci_run_id | test("^[0-9]+$")) and (.images|keys)==["catalog","exchange","requests"])
    ' > "$manifest"
    bash .github/scripts/cloud-run-release.sh validate
    echo "CI_RUN_ID=$(jq -r .ci_run_id "$manifest")" >> "$GITHUB_ENV"
    ;;
  migrate)
    umask 077
    private=$(mktemp -d)
    trap 'rm -rf "$private"' EXIT
    export PGSSLROOTCERT="$private/ca.pem" MIGRATION_PASSWORD_FILE="$private/password"
    printf '%s\n' "${AIVEN_CA:?Missing Aiven CA}" > "$PGSSLROOTCERT"
    printf '%s' "${AIVEN_MIGRATION_PASSWORD:?Missing migration login}" > "$MIGRATION_PASSWORD_FILE"
    unset AIVEN_CA AIVEN_MIGRATION_PASSWORD
    bash .github/scripts/release-policy.sh
    read -r catalog requests exchange < <(jq -r '.migrations | [.catalog,.requests,.exchange] | @tsv' "$policy")
    TMPDIR="$private" bash scripts/aiven-migrate.sh up-to "$catalog" "$requests" "$exchange"
    ;;
  check) ;;
  pending|ready|failed|storefront)
    current=$(gh api "$repo/commits/$sha/statuses?per_page=100" | jq -r '
      first(.[] | select(.context=="production/cloud-run")) |
      select(.creator.login=="github-actions[bot]") | .state')
    if [[ "$1" == storefront ]]; then
      [[ "$current" == success ]] || { echo 'Waiting for Cloud Run readiness on this revision.' >&2; exit 1; }
      exit 0
    fi
    state=success
    if [[ "$1" == pending ]]; then
      # Avoid creating two commit statuses every six hours on an unchanged release.
      if [[ "$current" == success && "$GITHUB_EVENT_NAME" == schedule ]] &&
        jq -es 'length==2 and .[0].images==.[1].images' "$release_dir"/{current,release}.tfvars.json >/dev/null; then
        exit 0
      fi
      state=pending
    fi
    if [[ "$1" == failed ]]; then state=failure; fi
    if [[ "$current" == "$state" ]]; then exit 0; fi
    gh api "$repo/statuses/$sha" -f state="$state" -f context=production/cloud-run \
      -f target_url="$GITHUB_SERVER_URL/$GITHUB_REPOSITORY/actions/runs/$GITHUB_RUN_ID" --silent
    ;;
  *) exit 2 ;;
esac
