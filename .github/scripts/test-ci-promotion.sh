#!/usr/bin/env bash
# Exercise all four events on real merge trees, with offline Actions and GHCR.
set -euo pipefail
fixture=$(mktemp -d)
trap 'rm -rf "$fixture"' EXIT
export RUNNER_TEMP="$fixture" GITHUB_REPOSITORY=fixture/shop GITHUB_ACTOR=fixture
export GITHUB_STEP_SUMMARY="$fixture/summary" GITHUB_SERVER_URL=https://github.invalid GH_TOKEN=fixture
mkdir -p "$fixture/repo/deploy" "$fixture/repo/.github" "$fixture/bin"
cp -r .github/scripts .github/api-services.txt "$fixture/repo/.github/"
cp -r deploy/environments deploy/api.Dockerfile "$fixture/repo/deploy/"
cp VERSION "$fixture/repo/"
cd "$fixture/repo"
git init -q -b main
git config user.email ci@example.invalid
git config user.name Fixture
git add .
git commit -qm base
export BASE=$(git rev-parse HEAD)
git switch -qc feature
mkdir frontend
echo fixture > frontend/index.html
git add .
git commit -qm feature
export HEAD_SHA=$(git rev-parse HEAD)
git switch -qc dev "$BASE"
git merge -q --no-ff feature -m dev
export DEV=$(git rev-parse HEAD)
export TREE=$(git rev-parse 'HEAD^{tree}')
export PATH="$fixture:$PATH"
cat > "$fixture/gh" <<'SH'
#!/usr/bin/env bash
set -eu
case "$*" in
  "api repos/fixture/shop/actions/workflows/ci.yml/runs?event=push&branch=dev&head_sha=$BASE&per_page=1")
    jq -n --arg sha "$BASE" --arg result "${PREVIOUS:-success}" '
      {workflow_runs:[{head_sha:$sha,head_branch:"dev",event:"push",conclusion:$result,head_repository:{full_name:"fixture/shop"}}]}' ;;
  "api repos/fixture/shop/actions/workflows/ci.yml/runs?event=pull_request&head_sha=$HEAD_SHA&per_page=1")
    jq -n --arg sha "$HEAD_SHA" '
      {workflow_runs:[{id:4,run_attempt:2,path:".github/workflows/ci.yml",head_sha:$sha,
        head_repository:{full_name:"fixture/shop"},event:"pull_request",status:"completed",conclusion:"success"}]}' ;;
  "api repos/fixture/shop/actions/runs/4/attempts/2/jobs?per_page=100")
    jq -n --arg name "Checked dev base $BASE tree ${CHECKED_TREE:-$TREE}" '
      {jobs:[{name:"CI result",conclusion:"success",steps:[{name:$name,conclusion:"success"}]}]}' ;;
  "api repos/fixture/shop/actions/workflows/ci.yml/runs?event=push&branch=dev&head_sha=$DEV&per_page=1")
    echo '{"workflow_runs":[{"id":5}]}' ;;
  "api repos/fixture/shop/actions/runs/5")
    jq -n --arg sha "$DEV" --arg repo "${REPO:-fixture/shop}" --arg status "${RESULT:-success}" '
      {id:5,run_attempt:3,path:".github/workflows/ci.yml",head_repository:{full_name:$repo},
       head_branch:"dev",head_sha:$sha,event:"push",status:"completed",conclusion:$status}' ;;
  "api repos/fixture/shop/actions/runs/5/attempts/3/jobs?per_page=100")
    jq -n --arg stage "${STAGE:-success}" '
      {jobs:[{name:"CI result",conclusion:"success"},{name:"images",conclusion:"success"},
        {name:"browser",conclusion:"success"},{name:"integration",conclusion:"success",
        steps:[{name:"Staging",conclusion:$stage}]}]}' ;;
  "run download 5 --repo fixture/shop --name api-release-5-3 --dir "*)
    jq "${FILTER:-.}" "$RUNNER_TEMP/dev.json" > "${!#}/api-release.json" ;;
  *) exit 1 ;;
esac
SH
cat > "$fixture/docker" <<'SH'
#!/usr/bin/env bash
set -eu
case "$1" in
  login) cat >/dev/null ;;
  manifest) [[ "$2" == inspect && "$3" == ghcr.io/fixture/shop/*@sha256:* && -z "${MISSING:-}" ]] ;;
  inspect)
    if [[ "$3" == *json* ]]; then
      printf '["%s@sha256:%064d"]\n' "${4%:*}" 1
    else
      echo base
    fi ;;
  create) service=${2##*/}; echo "${service%:*}" ;;
  cp) tar -C "$RUNNER_TEMP/bin" -cf - "${OTHER_BINARY:-${2%:*}}" ;;
  logout|tag|pull|push|rm) ;;
  *) exit 1 ;;
esac
SH
chmod +x "$fixture/gh" "$fixture/docker"
plan() {
  bash .github/scripts/ci-plan.sh > "$fixture/plan"
  grep -Fxq "mode=$1" "$fixture/plan" || { cat "$fixture/plan"; exit 1; }
  grep -Fxq "staging=$2" "$fixture/plan"
}
export GITHUB_SHA="$DEV" GITHUB_REF=refs/heads/dev GITHUB_EVENT_NAME=push GITHUB_BASE_REF=''
GITHUB_EVENT_NAME=pull_request GITHUB_BASE_REF=dev PR_BASE_SHA="$BASE" GITHUB_REF=refs/pull/1/merge plan feature false
grep -Fxq 'frontend=true' "$fixture/plan"
plan integrate true
grep -Fxq 'backend=false' "$fixture/plan"
CHECKED_TREE=stale plan full true
PREVIOUS=cancelled plan full true
GITHUB_EVENT_NAME=workflow_dispatch plan full true
while read -r service; do echo "$service" > "$fixture/bin/$service"; done < .github/api-services.txt
if OTHER_BINARY=exchange bash .github/scripts/publish-images.sh ghcr.io/fixture/shop "$fixture/bin" "$fixture/bad.json" >/dev/null; then
  echo 'Accepted a cached image containing another executable' >&2
  exit 1
fi
bash .github/scripts/publish-images.sh ghcr.io/fixture/shop "$fixture/bin" "$fixture/dev.json"
git switch -q main
git merge -q --no-ff dev -m release
export GITHUB_SHA=$(git rev-parse HEAD)
export GITHUB_REF=refs/heads/main GITHUB_HEAD_REF=dev PR_HEAD_REPO=fixture/shop PR_HEAD_SHA="$DEV"
GITHUB_EVENT_NAME=pull_request GITHUB_BASE_REF=main GITHUB_REF=refs/pull/2/merge plan verify false
GITHUB_EVENT_NAME=pull_request GITHUB_BASE_REF=main PR_HEAD_REPO=fork/shop plan full true
plan verify false
export SOURCE=$(sed -n 's/^source=//p' "$fixture/plan")
bash .github/scripts/verify-dev.sh
jq -e --arg sha "$GITHUB_SHA" --arg version "$(<VERSION)" --slurpfile dev "$fixture/dev.json" '
  .version==$version and .commit==$sha and .source.commit==$dev[0].commit and .source.attempt==3 and
  .images==$dev[0].images' "$fixture/api-release.json" >/dev/null
reject() {
  if bash .github/scripts/verify-dev.sh > "$fixture/rejection.log" 2>&1; then
    echo 'Accepted invalid release' >&2
    exit 1
  fi
}
RESULT=failure reject
STAGE=skipped reject
REPO=fork/shop reject
MISSING=1 reject
for filter in '.version="other"' '.commit="other"' '.tree="other"' '.migrations.requests=0' 'del(.images.catalog)' \
  '.images.exchange=.images.requests' '.images.catalog="untrusted:tag"'; do
  FILTER="$filter" reject
done
echo changed >> frontend/index.html
git commit -qam release --amend
GITHUB_SHA=$(git rev-parse HEAD)
plan full true
reject
echo 'PASS: feature, dev, release PR, main and rejection of unverified releases'
