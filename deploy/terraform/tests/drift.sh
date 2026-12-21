#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
export GITHUB_STEP_SUMMARY="$work/summary"
terraform() {
  case "$1" in
    plan) [[ "$*" == *-detailed-exitcode* ]] || return 10; echo hidden; return "${STATUS:?}" ;;
    show) echo '{"resource_changes":[{"address":"shop.api","change":{"actions":["update"],"before":"hidden"}}],"output_changes":{"url":{"actions":["create"]}}}' ;;
    *) exit 9 ;;
  esac
}
export -f terraform
for status in 0 1 2; do
  actual=0
  STATUS=$status bash drift.sh Fixture > "$work/log" || actual=$?
  [[ "$actual" == "$status" ]]
  if [[ "$status" == 0 ]]; then
    grep -Fxq 'Fixture — изменений нет' "$work/log"
    grep -Fxq 'Fixture — изменений нет' "$GITHUB_STEP_SUMMARY"
  fi
  if grep -q hidden "$work/log" "$GITHUB_STEP_SUMMARY"; then exit 1; fi
done
grep -Fq shop.api "$GITHUB_STEP_SUMMARY"
grep -Fq output.url "$GITHUB_STEP_SUMMARY"
echo 'PASS: clean plan, evaluation failure, redacted drift summary'
