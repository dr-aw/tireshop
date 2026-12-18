#!/usr/bin/env bash
# Run exclusively from the default branch. All PR data stays in JSON or files.
set -euo pipefail
repo="repos/${GITHUB_REPOSITORY:?}"
event="$GITHUB_EVENT_PATH"
run=$(jq -er '.workflow_run.id | numbers' "$event")
attempt=$(jq -er '.workflow_run.run_attempt | numbers' "$event")
ci=$(gh api "$repo/actions/workflows/ci.yml" --jq .id)
gh api "$repo/actions/runs/$run" > "$RUNNER_TEMP/ci.json"
jq -e --arg repo "$GITHUB_REPOSITORY" --argjson id "$ci" --argjson attempt "$attempt" '
  .workflow_id == $id and .path == ".github/workflows/ci.yml" and
  .head_repository.full_name == $repo and .run_attempt == $attempt and
  .status == "completed" and .conclusion == "success"
' "$RUNNER_TEMP/ci.json" >/dev/null
sha=$(jq -er '.head_sha | select(test("^[0-9a-f]{40}$"))' "$RUNNER_TEMP/ci.json")
gh api "$repo/actions/runs/$run/jobs?filter=latest&per_page=100" > "$RUNNER_TEMP/jobs.json"
jq -e 'any(.jobs[]; .name=="CI result" and .conclusion=="success")' "$RUNNER_TEMP/jobs.json" >/dev/null
dev=$(gh api "$repo/git/ref/heads/dev" --jq .object.sha)
case $(jq -r .event "$RUNNER_TEMP/ci.json") in
  pull_request)
    number=$(jq -er --arg sha "$sha" --arg dev "$dev" '
      .pull_requests | select(length==1) | .[0] |
      select(.base.ref=="dev" and .base.sha==$dev and .head.sha==$sha) | .number
    ' "$RUNNER_TEMP/ci.json")
    bot="${APP_SLUG:?}[bot]"
    gh api "$repo/pulls/$number" | jq -e --arg repo "$GITHUB_REPOSITORY" \
      --arg sha "$sha" --arg dev "$dev" --arg bot "$bot" '
        .state=="open" and .draft==false and .user.login==$bot and
        .base.repo.full_name==$repo and .base.ref=="dev" and .base.sha==$dev and
        .head.repo.full_name==$repo and .head.sha==$sha and
        (.head.ref|test("^feat/agent-[0-9]+-[0-9]+$"))
      ' >/dev/null
    gh api "$repo/commits/$sha/statuses?per_page=100" | jq -e --arg bot "$bot" '
      first(.[] | select(.context=="agent/review")) | .state=="success" and .creator.login==$bot
    ' >/dev/null
    GH_TOKEN="$PUBLISH_TOKEN" gh api --method PUT "$repo/pulls/$number/merge" \
      -f sha="$sha" -f merge_method=merge | jq -e '.merged==true'
    ;;
  push)
    [[ $(jq -r .head_branch "$RUNNER_TEMP/ci.json") == dev && "$sha" == "$dev" ]]
    jq -e 'any(.jobs[]; .name=="integration" and .conclusion=="success" and
      any(.steps[]; .name=="Staging" and .conclusion=="success"))' "$RUNNER_TEMP/jobs.json" >/dev/null
    comparison="$RUNNER_TEMP/compare.json"
    gh api "$repo/compare/main...$sha" > "$comparison"
    jq -e '.ahead_by > 0 and .status!="behind"' "$comparison" >/dev/null || exit 0
    gh api "$repo/pulls?state=closed&base=dev&sort=updated&direction=desc&per_page=100" > "$RUNNER_TEMP/tasks.json"
    version=$(gh api "$repo/contents/VERSION?ref=$sha" --jq '.content' | base64 --decode)
    [[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]
    body="$RUNNER_TEMP/release.md"
    {
      printf '[Что нового в tireshop v%s](%s/%s/blob/%s/CHANGELOG.md)\n\n' \
        "$version" "$GITHUB_SERVER_URL" "$GITHUB_REPOSITORY" "$sha"
      printf 'Проверен dev `%s` · [CI и staging](%s/%s/actions/runs/%s)\n\n' \
        "$sha" "$GITHUB_SERVER_URL" "$GITHUB_REPOSITORY" "$run"
      printf 'Пройдены проверки трёх API, карточки, повторной заявки и экспорта XLSX.\n\n'
      jq -r --slurpfile comparison "$comparison" --arg bot "${APP_SLUG:?}[bot]" '
        def clean: gsub("[^[:alnum:] .,()/А-Яа-яЁё_-]";" ") | gsub(" +";" ");
        ($comparison[0].commits | map(.sha)) as $commits |
        [.[] | select(.merged_at and .user.login==$bot and
          (.merge_commit_sha as $sha | $commits | index($sha) != null))] |
        .[:10][] | "### #\(.number) \(.title | clean | .[0:120])\n\n\((.body // "") | clean | .[0:1200])\n"
      ' "$RUNNER_TEMP/tasks.json"
      jq -r '"Коммитов к выпуску — \(.ahead_by). Последние изменения\n",
        (.commits[-12:][] | "- \(.sha[0:8]) " + (.commit.message | gsub("\n+";" ") | gsub("[^[:alnum:] #.,()/А-Яа-яЁё_-]";"") | .[0:180]))' "$comparison"
      jq -r '.files[] | select(.filename | startswith("migrations/")) |
        select(.filename | test("^[a-z0-9_/.-]+$")) | "- SQL `\(.filename)`"' "$comparison"
      printf '\nСводка ограничена последними задачами. Сверьте SHA, CI result и полный diff в Files changed.\n'
    } > "$body"
    owner=${GITHUB_REPOSITORY%/*}
    pr=$(gh api "$repo/pulls?state=open&base=main&head=$owner:dev" --jq '.[0].number // empty')
    [[ $(gh api "$repo/git/ref/heads/dev" --jq .object.sha) == "$sha" ]]
    if [[ -z "$pr" ]]; then
      GH_TOKEN="$PUBLISH_TOKEN" gh api "$repo/pulls" -f base=main -f head=dev \
        -f title='Release dev → main' -F "body=@$body" --jq .html_url >> "$GITHUB_STEP_SUMMARY"
    else
      gh api "$repo/pulls/$pr" | jq -e --arg bot "${APP_SLUG:?}[bot]" \
        --arg sha "$sha" '.user.login==$bot and .head.sha==$sha' >/dev/null || exit 0
      GH_TOKEN="$PUBLISH_TOKEN" gh api --method PATCH "$repo/pulls/$pr" -F "body=@$body" --silent
    fi
    ;;
  *) exit 1 ;;
esac
