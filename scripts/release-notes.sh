#!/usr/bin/env bash
# Emit only the current release's public bullet list, shared by Vite and CI.
set -euo pipefail
version=$(<VERSION)
number='(0|[1-9][0-9]*)'
if [[ ! "$version" =~ ^$number\.$number\.$number$ ]]; then
  echo 'VERSION must contain MAJOR.MINOR.PATCH without a v prefix.' >&2
  exit 1
fi
export LC_ALL=C.UTF-8
current=false
changes=()
while IFS= read -r line || [[ -n "$line" ]]; do
  if [[ "$line" == '## '* ]]; then
    if [[ "$current" == true || "$line" != "## $version" ]]; then break; fi
    current=true
  elif [[ "$current" == true && -n "$line" ]]; then
    if [[ "$line" != '- '* || ! "$line" =~ [АБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯабвгдеёжзийклмнопрстуфхцчшщъыьэюя] ]]; then
      echo 'Use a Russian bullet per line for the public release notes.' >&2
      exit 1
    fi
    changes+=("$line")
  fi
done < CHANGELOG.md
if (( ${#changes[@]} == 0 )) || [[ $(grep -Fxc "## $version" CHANGELOG.md) != 1 ]]; then
  echo "Start CHANGELOG.md with one nonempty ## $version section." >&2
  exit 1
fi
printf '%s\n' "${changes[@]}"
