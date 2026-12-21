#!/usr/bin/env bash
set -euo pipefail
script="$PWD/scripts/rollback-patch.sh"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cd "$work"
git init -q
git config user.email ci@example.invalid
git config user.name Fixture
mkdir -p internal/api migrations/catalog
echo 1.0.0 > VERSION
echo 'old' > internal/api/shop.go
git add .
git commit -qm initial
tag() {
  local sha
  sha=$(git rev-parse HEAD)
  git tag -a "$1" -m "{\"version\":\"${1#v}\",\"commit\":\"$sha\",\"run\":\"1\",\"attempt\":\"1\"}"
}
reject() {
  if bash "$script" "$1" > "$work/output" 2>/dev/null || [[ -s "$work/output" ]]; then exit 1; fi
}
tag v1.0.0
echo 1.1.0 > VERSION
printf '/api/%s/revision\n' catalog exchange requests > internal/api/revision.go
git add .
git commit -qm routes
tag v1.1.0
reject v1.1.0
echo 'bad' > internal/api/shop.go
echo 1.2.0 > VERSION
git commit -qam update
reject v1.0.0
reject main
bash "$script" v1.1.0 > "$work/patch"
git diff --exit-code
git apply "$work/patch"
[[ $(<VERSION) == 1.2.0 && $(<internal/api/shop.go) == old ]]
echo 'new schema' > migrations/catalog/00001.sql
git add migrations
git commit -qm migration
reject v1.1.0
echo 'PASS: rollback patch preserves version and refuses incompatible migrations or Gateway'
