#!/usr/bin/env bash
# Offline GitHub fixtures. Exercise the same publication policy used by Actions.
set -euo pipefail
fixture=$(mktemp -d)
trap 'rm -rf "$fixture"' EXIT
export RUNNER_TEMP="$fixture" GITHUB_ENV="$fixture/env" GITHUB_STEP_SUMMARY="$fixture/summary"
export GITHUB_REPOSITORY=fixture/shop GITHUB_SERVER_URL=https://github.invalid APP_SLUG=fixture
export GITHUB_SHA=$(printf '%040d' 1) GITHUB_REF=refs/heads/main GITHUB_EVENT_NAME=workflow_run
export GITHUB_EVENT_PATH="$fixture/event" PUBLISH_TOKEN=fixture TAG_TOKEN=fixture
export VERSION_TAG="v$(<VERSION)" TAG_OBJECT
TAG_OBJECT=$(printf '%040d' 4)
export DEV=$(printf '%040d' 2)
cat > "$fixture/gh" <<'SH'
#!/usr/bin/env bash
set -eu
case "$*" in
  'api repos/fixture/shop/actions/workflows/ci.yml --jq .id') echo 4 ;;
  'api repos/fixture/shop/actions/runs/9')
    jq --argjson attempt "${ATTEMPT:-1}" '.workflow_run | .run_attempt=$attempt' "$GITHUB_EVENT_PATH" ;;
  'api repos/fixture/shop/actions/runs/9/attempts/1') jq '.workflow_run' "$GITHUB_EVENT_PATH" ;;
  'api repos/fixture/shop/actions/runs/9/jobs?'*) cat "$RUNNER_TEMP/jobs" ;;
  'api repos/fixture/shop/git/ref/heads/dev --jq .object.sha') echo "$DEV" ;;
  'api repos/fixture/shop/git/ref/heads/main --jq .object.sha') echo "${CURRENT_MAIN:-$GITHUB_SHA}" ;;
  'api repos/fixture/shop/pulls/5') cat "$RUNNER_TEMP/pr" ;;
  'api repos/fixture/shop/git/ref/heads/feat/agent-1-1 --jq .object.sha') echo "$REMOTE_HEAD" ;;
  'api repos/fixture/shop/statuses/'*' -f state=success -f context=agent/review '*) touch "$RUNNER_TEMP/status" ;;
  'api repos/fixture/shop/statuses/'*' -f context=production/cloud-run '*)
    jq -n --arg state "${4#state=}" '[{context:"production/cloud-run",state:$state,creator:{login:"github-actions[bot]"}}]' > "$RUNNER_TEMP/reviews" ;;
  'api repos/fixture/shop/issues/5/comments '*) touch "$RUNNER_TEMP/comment" ;;
  'api repos/fixture/shop/commits/'*'/statuses?'*) cat "$RUNNER_TEMP/reviews" ;;
  'api --method PUT repos/fixture/shop/pulls/5/merge -f sha='"$GITHUB_SHA"' -f merge_method=merge')
    touch "$RUNNER_TEMP/merged"
    echo '{"merged":true}' ;;
  "api repos/fixture/shop/contents/VERSION?ref=$DEV "*) base64 VERSION ;;
  'api repos/fixture/shop/compare/main...'*) echo '{"ahead_by":1,"commits":[{"sha":"abc","commit":{"message":"Merge"}}],"files":[]}' ;;
  'api repos/fixture/shop/pulls?state=closed&base=dev&'*)
    echo '[{"number":5,"merged_at":"today","user":{"login":"fixture[bot]"},"merge_commit_sha":"abc","title":"Задача","body":"Тесты @fixture"}]' ;;
  'api repos/fixture/shop/pulls?state=open&base=main&head=fixture:dev'*) ;;
  'api repos/fixture/shop/pulls -f base=main -f head=dev '*) touch "$RUNNER_TEMP/opened" ;;
  'run download 9 --repo fixture/shop --name api-release-9-'[12]' --dir '*)
    [[ -z "${MISSING:-}" ]]
    echo "$7" > "$RUNNER_TEMP/download"
    cp "$RUNNER_TEMP/api.json" "${!#}/api-release.json" ;;
  'api repos/fixture/shop/git/matching-refs/tags/v'*)
    if [[ -f "$RUNNER_TEMP/ref" ]]; then
      jq -n --arg tag "$VERSION_TAG" '[{ref:("refs/tags/"+$tag)}]'
    else echo '[]'; fi ;;
  'api repos/fixture/shop/git/tags -f tag=v'*)
    echo "${6#message=}" > "$RUNNER_TEMP/tag-message"
    echo "$TAG_OBJECT" ;;
  'api repos/fixture/shop/git/refs -f ref=refs/tags/v'*)
    echo "$4" >> "$RUNNER_TEMP/ref" ;;
  "api repos/fixture/shop/git/ref/tags/$VERSION_TAG "*)
    test -s "$RUNNER_TEMP/ref"
    echo "$TAG_OBJECT" ;;
  "api repos/fixture/shop/git/tags/$TAG_OBJECT")
    jq -n --arg tag "$VERSION_TAG" --arg sha "${TAG_TARGET:-$GITHUB_SHA}" --rawfile message "$RUNNER_TEMP/tag-message" \
      '{tag:$tag,object:{type:"commit",sha:$sha},message:$message}' ;;
  "release view $VERSION_TAG "*) test -s "$RUNNER_TEMP/published" ;;
  "release create $VERSION_TAG --repo fixture/shop --verify-tag "*)
    cat "${!#}" >> "$RUNNER_TEMP/published" ;;
  'api repos/fixture/shop/git/matching-refs/tags/'*) if [[ -f "$RUNNER_TEMP/saved" ]]; then echo 1; else echo 0; fi ;;
  'api repos/fixture/shop/git/tags -f tag=production/'*)
    cp "$RUNNER_TEMP/cloud-run-release/tag.json" "$RUNNER_TEMP/saved"
    echo "$DEV" ;;
  'api repos/fixture/shop/git/refs -f ref=refs/tags/production/'*) touch "$RUNNER_TEMP/tagged" ;;
  'api repos/fixture/shop/git/ref/tags/production/'*) echo "$DEV" ;;
  "api repos/fixture/shop/git/tags/$DEV")
    jq -n --arg sha "$GITHUB_SHA" --rawfile message "$RUNNER_TEMP/saved" \
      '{tag:("production/"+$sha),object:{type:"commit",sha:$sha},message:$message}' ;;
  *) echo "Unexpected GitHub operation" >&2; exit 1 ;;
esac
SH
chmod +x "$fixture/gh"
export PATH="$fixture:$PATH"
event() {
  jq -n --arg sha "$1" --arg event "$2" --arg branch "$3" --arg dev "$DEV" '
    {workflow_run:{id:9,workflow_id:4,run_attempt:1,path:".github/workflows/ci.yml",
     head_repository:{full_name:"fixture/shop"},head_sha:$sha,head_branch:$branch,
     event:$event,status:"completed",conclusion:"success",
     pull_requests:[{number:5,base:{ref:"dev",sha:$dev},head:{sha:$sha}}]}}' > "$GITHUB_EVENT_PATH"
}
scripts="$PWD/.github/scripts"
reject() {
  if bash "$scripts/$1.sh" "${2:-}"; then
    echo "Unexpected success in $1" >&2
    exit 1
  fi
}
echo '{"jobs":[{"name":"CI result","conclusion":"success"}]}' > "$fixture/jobs"
event "$GITHUB_SHA" pull_request feat/agent-1-1
jq -n --arg sha "$GITHUB_SHA" --arg dev "$DEV" '
  {user:{login:"fixture[bot]"},state:"open",draft:false,
   head:{ref:"feat/agent-1-1",repo:{full_name:"fixture/shop"},sha:$sha},
   base:{ref:"dev",repo:{full_name:"fixture/shop"},sha:$dev}}' > "$fixture/pr"
echo '[]' > "$fixture/reviews"
reject promote
echo '[{"context":"agent/review","state":"success","creator":{"login":"fixture[bot]"}}]' > "$fixture/reviews"
DEV=stale reject promote
test ! -e "$fixture/merged"
bash .github/scripts/promote.sh
test -e "$fixture/merged"
event "$DEV" push dev
reject promote
test ! -e "$fixture/opened"
echo '{"jobs":[{"name":"CI result","conclusion":"success"},{"name":"integration","conclusion":"success","steps":[{"name":"Staging","conclusion":"success"}]}]}' > "$fixture/jobs"
bash .github/scripts/promote.sh
test -e "$fixture/opened"
grep -Fq "Что нового в tireshop $VERSION_TAG" "$fixture/release.md"
grep -Fq '#5 Задача' "$fixture/release.md"
if grep -Fq '@fixture' "$fixture/release.md"; then exit 1; fi
event "$GITHUB_SHA" push main
jq -n --arg commit "$GITHUB_SHA" --arg version "$(<VERSION)" --arg tree "$(git rev-parse 'HEAD^{tree}')" \
  --slurpfile policy deploy/environments/production.json --arg digest "$(printf '%064d' 3)" '
  {schema_version:2,version:$version,commit:$commit,tree:$tree,migrations:$policy[0].migrations,images:(["catalog","exchange","requests"] |
   map({key:.,value:("ghcr.io/fixture/shop/"+.+"@sha256:"+$digest)}) | from_entries)}' > "$fixture/api.json"
(
  export CI_RUN_ID=9 CI_ATTEMPT=1
  CURRENT_MAIN=stale reject version-tag publish
  CI_ATTEMPT=2 reject version-tag publish
  test ! -e "$fixture/ref"
  bash .github/scripts/version-tag.sh publish
  cp "$fixture/tag-message" "$fixture/first-message"
  ATTEMPT=2 CI_ATTEMPT=2 bash .github/scripts/version-tag.sh publish
  cmp "$fixture/first-message" "$fixture/tag-message"
  [[ $(wc -l < "$fixture/ref") == 1 ]]
  [[ $(grep -Fc 'CI 9 · попытка 1' "$fixture/published") == 1 ]]
  bash scripts/release-notes.sh > "$fixture/expected"
  head -n "$(wc -l < "$fixture/expected")" "$fixture/published" | diff "$fixture/expected" -
  TAG_TARGET="$DEV" reject version-tag publish
  export ATTEMPT=2
  bash .github/scripts/cloud-run-release.sh select
  [[ $(<"$fixture/download") == api-release-9-2 ]]
  export CI_RUN_ID="$VERSION_TAG"
  bash .github/scripts/cloud-run-release.sh select
  [[ $(<"$fixture/download") == api-release-9-1 ]]
  grep -Fq 'CI 9 · попытка 1' "$GITHUB_STEP_SUMMARY"
  grep -Fxq CI_RUN_ID=9 "$GITHUB_ENV"
  MISSING=1 reject cloud-run-release select
  TAG_TARGET="$DEV" reject cloud-run-release select
)
cp "$fixture/api.json" "$fixture/valid"
jq '.version="0.0.0"' "$fixture/valid" > "$fixture/api.json"
CI_RUN_ID="$VERSION_TAG" reject cloud-run-release select
CI_RUN_ID=9 CI_ATTEMPT=1 reject version-tag publish
reject gitops-release record
mv "$fixture/valid" "$fixture/api.json"
CURRENT_MAIN=stale reject gitops-release record
test ! -e "$fixture/tagged"
cp "$fixture/api.json" "$fixture/direct"
jq --arg dev "$DEV" '.source={commit:$dev,run_id:7,attempt:1}' "$fixture/direct" > "$fixture/api.json"
reject gitops-release record
cp "$fixture/jobs" "$fixture/full-jobs"
echo '{"jobs":[{"name":"repository","conclusion":"success","steps":[{"name":"Verify dev release","conclusion":"success"}]}]}' > "$fixture/jobs"
bash .github/scripts/gitops-release.sh record
jq -e '.source.run_id==7' "$fixture/saved" >/dev/null
mv "$fixture/saved" "$fixture/promoted"
mv "$fixture/direct" "$fixture/api.json"
mv "$fixture/full-jobs" "$fixture/jobs"
bash .github/scripts/gitops-release.sh record
test -e "$fixture/tagged"
bash .github/scripts/gitops-release.sh resolve
grep -Fxq 'CI_RUN_ID=9' "$GITHUB_ENV"
cp "$fixture/saved" "$fixture/correct"
jq '.tree="unexpected"' "$fixture/correct" > "$fixture/saved"
reject gitops-release resolve
mv "$fixture/correct" "$fixture/saved"
jq '.commit="wrong"' "$fixture/api.json" > "$fixture/invalid"
jq -s '.[0].commit=.[1].commit | .[0]' "$fixture/saved" "$fixture/invalid" > "$fixture/changed"
mv "$fixture/changed" "$fixture/saved"
reject gitops-release resolve
export GITHUB_RUN_ID=23
cp "$fixture/reviews" "$fixture/agent-reviews"
reject gitops-release storefront
bash .github/scripts/gitops-release.sh ready
bash .github/scripts/gitops-release.sh storefront
echo '{"images":{"catalog":"same"}}' > "$fixture/cloud-run-release/current.tfvars.json"
cp "$fixture/cloud-run-release/"{current,release}.tfvars.json
GITHUB_EVENT_NAME=schedule bash .github/scripts/gitops-release.sh pending
bash .github/scripts/gitops-release.sh storefront
bash .github/scripts/gitops-release.sh pending
reject gitops-release storefront
bash .github/scripts/gitops-release.sh failed
reject gitops-release storefront
mv "$fixture/agent-reviews" "$fixture/reviews"

# Exercise the repair publisher with a real local commit and no remote.
cp -r migrations deploy/environments "$fixture/"
cd "$fixture"
mkdir deploy
mv environments deploy/
bash "$scripts/release-policy.sh"
touch migrations/catalog/00013_duplicate.sql
reject release-policy
rm migrations/catalog/00013_duplicate.sql
touch migrations/requests/8_unpadded.sql
reject release-policy
git init -q candidate
git -C candidate config user.name Fixture
git -C candidate config user.email ci@example.invalid
git -C candidate commit -qm 'feat(agent): implement reviewed task 222' --allow-empty
export GITHUB_RUN_ID=23 GITHUB_RUN_ATTEMPT=1
failed_run() {
  REMOTE_HEAD=$(git -C candidate rev-parse HEAD)
  export REMOTE_HEAD
  event "$REMOTE_HEAD" pull_request feat/agent-1-1
  jq '.workflow_run.conclusion="failure"' event > failed
  mv failed event
  jq --arg sha "$REMOTE_HEAD" '.head.sha=$sha | .body="Task summary"' pr > updated
  mv updated pr
}
failed_run
echo '{"jobs":[{"name":"backend","conclusion":"failure","steps":[{"name":"Unit tests","conclusion":"failure"}]}]}' > jobs
ATTEMPT=2 reject agent-repair
sed -i 's/agent-1-1/agent-2-1/' event
reject agent-repair
failed_run
bash "$scripts/agent-repair.sh"
grep -Fxq 'backend / Unit tests' repair.txt
mkdir proposal
echo 'Repair proposal' > proposal/summary.md
cat > proposal/changes.patch <<'PATCH'
diff --git a/README.md b/README.md
new file mode 100644
--- /dev/null
+++ b/README.md
@@ -0,0 +1 @@
+Synthetic change
PATCH
sed 's/README.md/.github\/workflows\/ci.yml/g' proposal/changes.patch > forbidden
mv proposal/changes.patch valid
mv forbidden proposal/changes.patch
reject agent-publish check
git -C candidate restore --staged --worktree .
mv valid proposal/changes.patch
bash "$scripts/agent-publish.sh" check
export REAL_GIT
REAL_GIT=$(command -v git)
cat > git <<'SH'
#!/usr/bin/env bash
if [[ "$1" == -c && "$3" == push ]]; then
  [[ "$4" == origin && "$5" == HEAD:refs/heads/feat/agent-1-1 ]] || exit 1
  touch "$RUNNER_TEMP/pushed"
  exit 0
fi
exec "$REAL_GIT" "$@"
SH
chmod +x git
REMOTE_HEAD=stale reject agent-publish publish
test ! -e pushed
bash "$scripts/agent-publish.sh" publish
test -e pushed
test -e status
test -e comment
failed_run
reject agent-repair
echo 'PASS: reviewed merge, staging gate, release PR, Git tag, migrations and bounded CI repair'
