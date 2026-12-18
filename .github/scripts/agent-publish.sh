#!/usr/bin/env bash
set -euo pipefail
proposal="${RUNNER_TEMP:?}/proposal"
branch="feat/agent-$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT"
cd candidate
case "${1:?check or publish}" in
  check)
    git apply --index "$proposal/changes.patch"
    git diff --cached --check
    git diff --cached --name-only --no-renames -z > "$RUNNER_TEMP/paths"
    test -s "$RUNNER_TEMP/paths"
    while IFS= read -r -d '' path; do
      case "$path" in
        migrations/catalog/*.sql|migrations/requests/*.sql|migrations/exchange/*.sql)
          [[ "$path" =~ ^migrations/[a-z]+/[0-9]{5}_[a-z0-9_]+\.sql$ ]]
          if git cat-file -e "HEAD:$path" 2>/dev/null; then
            echo 'Add a new migration instead of changing an existing one.' >&2
            exit 1
          fi ;;
        cmd/*.go|internal/*.go|frontend/src/*|frontend/e2e/*|frontend/ssg-tests/*|deploy/environments/production.json|docs/*.md|README.md|PLANS.md|VERSION|CHANGELOG.md) ;;
        *) echo 'Change outside the agent publishing policy.' >&2; exit 1 ;;
      esac
      if [[ -e "$path" || -L "$path" ]]; then
        [[ -f "$path" && ! -L "$path" ]]
      fi
    done < "$RUNNER_TEMP/paths"
    [[ -s "$proposal/summary.md" && $(wc -c < "$proposal/summary.md") -le 16000 ]]
    gitleaks protect --redact --staged
    gitleaks dir --redact "$proposal"
    message="feat(agent): implement reviewed task $GITHUB_RUN_ID"
    if [[ "$GITHUB_EVENT_NAME" == workflow_run ]]; then message="fix(agent): repair failed CI run $GITHUB_RUN_ID"; fi
    git -c user.name='Tireshop Agent' -c user.email='agent@users.noreply.github.com' commit -qm "$message"
    ;;
  publish)
    repo="repos/$GITHUB_REPOSITORY"
    expected=$(git rev-parse HEAD^)
    if [[ "$GITHUB_EVENT_NAME" == workflow_run ]]; then
      branch=$(jq -er '.workflow_run.head_branch | select(test("^feat/agent-[0-9]+-[0-9]+$"))' "$GITHUB_EVENT_PATH")
      number=$(jq -er '.workflow_run.pull_requests[0].number | numbers' "$GITHUB_EVENT_PATH")
      gh api "$repo/pulls/$number" | jq -e --arg bot "${APP_SLUG:?}[bot]" --arg sha "$expected" \
        --arg branch "$branch" --arg repo "$GITHUB_REPOSITORY" '
        .user.login==$bot and .state=="open" and .draft==false and .head.repo.full_name==$repo and
        .head.sha==$sha and .head.ref==$branch and .base.ref=="dev"' >/dev/null
      [[ $(gh api "$repo/git/ref/heads/$branch" --jq .object.sha) == "$expected" ]]
      expected=$(jq -er '.workflow_run.pull_requests[0].base.sha' "$GITHUB_EVENT_PATH")
    fi
    [[ "$expected" == "$(gh api "$repo/git/ref/heads/dev" --jq .object.sha)" ]] || {
      echo 'dev advanced during the task. Rerun against its new revision.' >&2
      exit 1
    }
    sha=$(git rev-parse HEAD)
    title=$(jq -Rr 'gsub("[#@[:cntrl:]]"; "") | .[0:110]' < <(head -n1 "$proposal/summary.md"))
    git -c 'credential.helper=!gh auth git-credential' push origin "HEAD:refs/heads/$branch"
    gh api "$repo/statuses/$sha" -f state=success -f context=agent/review \
      -f target_url="$GITHUB_SERVER_URL/$GITHUB_REPOSITORY/actions/runs/$GITHUB_RUN_ID" --silent
    if [[ "$GITHUB_EVENT_NAME" == workflow_run ]]; then
      gh api "$repo/issues/$number/comments" -F "body=@$proposal/summary.md" --silent
      exit 0
    fi
    gh api "$repo/pulls" -f head="$branch" -f base=dev -f "title=Agent $GITHUB_RUN_ID · $title" \
      -F "body=@$proposal/summary.md" --jq .html_url >> "$GITHUB_STEP_SUMMARY"
    ;;
  *) exit 2 ;;
esac
