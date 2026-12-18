#!/usr/bin/env bash
set -euo pipefail
notes=$(bash scripts/release-notes.sh)
version=$(<VERSION)
if [[ -n "${1:-}" && ! "$1" =~ ^0{40}$ ]]; then
  base=$(git rev-parse --verify "$1^{commit}")
  : > "$RUNNER_TEMP/previous-notes"
  if git cat-file -e "$base:VERSION" 2>/dev/null; then
    previous=$(git show "$base:VERSION")
    if [[ "$version" == "$previous" ]] || ! printf '%s\n' "$previous" "$version" | sort -V -C; then
      echo "Choose a release version greater than $previous before merging into main." >&2
      exit 1
    fi
    # Previously published entries are an append-only history.
    git show "$base:CHANGELOG.md" | sed -n '/^## /,$p' > "$RUNNER_TEMP/previous-notes"
  fi
  awk '/^## / {sections++} sections >= 2' CHANGELOG.md | diff -u "$RUNNER_TEMP/previous-notes" -
  if git show-ref --verify --quiet "refs/tags/v$version" &&
     [[ $(git rev-parse "refs/tags/v$version^{commit}") != "$(git rev-parse HEAD)" ]]; then
    echo "Tag v$version is already in use." >&2
    exit 1
  fi
fi
printf '## tireshop v%s\n\n%s\n' "$version" "$notes" >> "$GITHUB_STEP_SUMMARY"
