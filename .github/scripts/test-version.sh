#!/usr/bin/env bash
set -euo pipefail
fixture=$(mktemp -d)
trap 'rm -rf "$fixture"' EXIT
export RUNNER_TEMP="$fixture" GITHUB_STEP_SUMMARY="$fixture/summary"
check="$PWD/.github/scripts/check-version.sh"
mkdir -p "$fixture/repo/scripts"
cp scripts/release-notes.sh "$fixture/repo/scripts/"
cd "$fixture/repo"
git init -q
git config user.email ci@example.invalid
git config user.name Fixture
git commit -qm initial --allow-empty
reject() {
  if bash "$check" HEAD > "$fixture/errors" 2>&1; then
    echo "Accepted invalid version or changelog: $(cat VERSION)" >&2
    exit 1
  fi
}
section() {
  printf '## %s\n\n- %s\n' "$1" "$2"
}
section 1.0.0 'Первый выпуск' > CHANGELOG.md
for number in v1.0.0 1.00.0 1.0 1.0.0-rc 1.0.1; do
  echo "$number" > VERSION
  reject
done
echo 1.0.0 > VERSION
section 1.0.0 'English only' > CHANGELOG.md
reject
section 1.0.0 'Первый выпуск' > CHANGELOG.md
bash "$check" HEAD
git add CHANGELOG.md VERSION
git commit -qm release
reject
for number in 0.9.0 1.0.1; do
  echo "$number" > VERSION
  { section "$number" 'Поправка'; echo; git show HEAD:CHANGELOG.md; } > CHANGELOG.md
  if [[ "$number" == 0.9.0 ]]; then reject; fi
done
bash "$check" HEAD
[[ $(bash scripts/release-notes.sh) == '- Поправка' ]]
git tag v1.0.1 HEAD^
reject
git tag -d v1.0.1 >/dev/null
section 1.0.1 'Повтор' >> CHANGELOG.md
reject
sed -i '/^## 1.0.0/,$d' CHANGELOG.md
section 1.0.0 'Изменённая история' >> CHANGELOG.md
reject
echo 1.0.6 > VERSION
for i in {6..0}; do section "1.0.$i" "Изменение $i"; done > CHANGELOG.md
[[ $(bash scripts/release-notes.sh --history) == "$(head -15 CHANGELOG.md | sed '/^$/d')" ]]
[[ $(bash scripts/release-notes.sh) == '- Изменение 6' ]]
echo 'PASS: version and public release history'
