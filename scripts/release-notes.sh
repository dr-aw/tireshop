#!/usr/bin/env bash
# CI publishes the current list. Vite also requests the previous four sections.
set -euo pipefail
version=$(<VERSION)
number='(0|[1-9][0-9]*)'
if [[ ! "$version" =~ ^$number\.$number\.$number$ ]]; then
  echo 'VERSION must contain MAJOR.MINOR.PATCH without a v prefix.' >&2
  exit 1
fi
export LC_ALL=C.UTF-8
limit=1
if [[ "${1:-}" == --history ]]; then limit=5; fi
sections=0
bullets=0
changes=()
while IFS= read -r line || [[ -n "$line" ]]; do
  if [[ "$line" == '## '* ]]; then
    if (( sections == limit )); then break; fi
    if [[ ! "$line" =~ ^'## '$number\.$number\.$number$ ]] ||
      [[ "$sections" == 0 && "$line" != "## $version" ]] ||
      (( sections > 0 && bullets == 0 )); then
      echo 'Expected a numbered section with release notes.' >&2
      exit 1
    fi
    sections=$((sections+1))
    bullets=0
    if (( limit > 1 )); then changes+=("$line"); fi
  elif (( sections > 0 )) && [[ -n "$line" ]]; then
    if [[ "$line" != '- '* || ! "$line" =~ [АБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯабвгдеёжзийклмнопрстуфхцчшщъыьэюя] ]]; then
      echo 'Use a Russian bullet per line for the public release notes.' >&2
      exit 1
    fi
    bullets=$((bullets+1))
    changes+=("$line")
  fi
done < CHANGELOG.md
if (( bullets == 0 )) || [[ $(grep -Fxc "## $version" CHANGELOG.md) != 1 ]]; then
  echo "Start CHANGELOG.md with one nonempty ## $version section." >&2
  exit 1
fi
printf '%s\n' "${changes[@]}"
