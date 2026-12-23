#!/usr/bin/env bash
# Disposable synthetic repository: no network, runtime services or secrets.
set -euo pipefail
classifier=$(cd "$(dirname "$0")" && pwd)/changes.sh
fixture=$(mktemp -d)
trap 'rm -rf "$fixture"' EXIT
cd "$fixture"
git init -q
git config user.email ci@example.invalid
git config user.name 'CI filter test'
git commit -qm initial --allow-empty
initial=$(git rev-parse HEAD)
count=0
check() {
  local label=$1 base=$2 expected=$3 actual
  actual=$(bash "$classifier" "$base" HEAD)
  if [[ "$actual" != "$expected" ]]; then
    printf 'FAIL %s\nExpected:\n%s\nActual:\n%s\n' "$label" "$expected" "$actual" >&2
    exit 1
  fi
  count=$((count + 1))
}
none=$'backend=false\nfrontend=false\ninfra=false\nmarkdown=false'
front=$'backend=false\nfrontend=true\ninfra=false\nmarkdown=false'
back=$'backend=true\nfrontend=false\ninfra=false\nmarkdown=false'
app=$'backend=true\nfrontend=true\ninfra=false\nmarkdown=false'
all=$'backend=true\nfrontend=true\ninfra=true\nmarkdown=true'
check unchanged "$initial" "$none"
for file in VERSION CHANGELOG.md; do
  echo fixture > "$file"
  git add "$file"
  git commit -qm version
  check "$file" HEAD^ $'backend=false\nfrontend=true\ninfra=false\nmarkdown=true'
done
check manual '' "$all"
check missing-base 0000000000000000000000000000000000000000 "$all"
paths=(frontend/src/style.css frontend/bun.lock frontend/e2e/test.cjs
  scripts/render-static-build.sh scripts/catalog-media.mjs internal/httpapi/api.go
  go.mod migrations/catalog/001.sql deploy/aiven/bootstrap.sql scripts/test-db.sh
  deploy/api.Dockerfile .devcontainer/Dockerfile compose.yaml compose.agent.yaml
  .dockerignore mise.lock mise.agent.toml .github/workflows/ci.yml unknown/new.txt
  scripts/timeweb-static-build.sh scripts/storefront-preflight.sh scripts/storefront-upload.sh)
expected=("$front" "$front" "$front" "$front" "$front" "$back" "$back" "$back"
  "$back" "$app" "$all" "$all" "$all" "$all" "$all" "$all" "$all" "$all" "$all"
  "$front" "$front" "$front")
for i in "${!paths[@]}"; do
  path=${paths[$i]}
  mkdir -p "$(dirname "$path")"
  printf 'synthetic\n' > "$path"
  git add -- "$path"
  git commit -qm fixture
  check "$path" HEAD^ "${expected[$i]}"
done
mkdir -p docs deploy/terraform
printf 'doc\n' > docs/guide.md
git add .
git commit -qm docs
check docs HEAD^ $'backend=false\nfrontend=false\ninfra=false\nmarkdown=true'
printf 'infra\n' > deploy/terraform/main.tf
git add .
git commit -qm infra
check infra HEAD^ $'backend=false\nfrontend=false\ninfra=true\nmarkdown=false'
mkdir -p deploy/monitoring
printf "alerts\n" > deploy/monitoring/alerts.tf
git add .
git commit -qm monitoring
check monitoring HEAD^ $'backend=false\nfrontend=false\ninfra=true\nmarkdown=false'
# Changes from multiple pushes since the last success must all be covered.
check multiple-commits HEAD~3 $'backend=false\nfrontend=false\ninfra=true\nmarkdown=true'
for path in deploy/migrator/main.tf deploy/yandex/main.tf deploy/environments/cloud-run.json deploy/environments/services.json deploy/drift.sh; do
  mkdir -p "$(dirname "$path")"
  echo fixture > "$path"
  git add "$path"
  git commit -qm infra
  check "$path" HEAD^ $'backend=false\nfrontend=false\ninfra=true\nmarkdown=false'
done
git mv frontend/src/style.css docs/removed-css.md
git commit -qm rename
check rename HEAD^ $'backend=false\nfrontend=true\ninfra=false\nmarkdown=true'
git rm -q frontend/bun.lock
git commit -qm delete
check deletion HEAD^ $'backend=false\nfrontend=true\ninfra=false\nmarkdown=true'
for path in .vale.ini .vale/styles/Tireshop/Condition.yml scripts/check-docs.mjs scripts/check-docs.test.mjs; do
  mkdir -p "$(dirname "$path")"
  echo fixture > "$path"
  git add "$path"
  git commit -qm docs
  check "$path" HEAD^ $'backend=false\nfrontend=false\ninfra=false\nmarkdown=true'
done
printf 'newline filename\n' > $'frontend/src/a\nb.css'
git add .
git commit -qm newline
check newline HEAD^ "$front"
# GitHub checks out the test merge for a PR. Target-only files must not
# affect the job selection for that PR.
git checkout -qb feature-pr
printf 'feature\n' >> frontend/src/style.css
git add frontend/src/style.css
git commit -qm feature
git checkout -qb target HEAD^
printf 'target\n' >> deploy/terraform/main.tf
git add deploy/terraform/main.tf
git commit -qm target
target_sha=$(git rev-parse HEAD)
git merge -q --no-ff feature-pr -m 'Test PR merge'
check pr-merge "$target_sha" "$front"
git checkout -q --orphan unrelated
git commit -qm unrelated --allow-empty
check non-ancestor "$initial" "$all"
printf 'PASS: %s CI change-filter scenarios\n' "$count"
