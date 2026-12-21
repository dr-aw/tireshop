#!/usr/bin/env bash
# Run in an initialized root. Report resource addresses only, never the plan.
set -euo pipefail
umask 077
stack=${1:?}
shift
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
status=0
terraform plan -input=false -lock-timeout=60s -detailed-exitcode -out="$work/check.tfplan" "$@" \
  >"$work/plan.log" 2>&1 || status=$?
case "$status" in
  0) echo "$stack — изменений нет" | tee -a "${GITHUB_STEP_SUMMARY:?}" ;;
  2)
    echo "::error::$stack — обнаружены расхождения. Проверьте план перед применением."
    terraform show -json "$work/check.tfplan" |
      jq -r '[(.resource_changes // [])[], (.output_changes // {} | to_entries[] |
        {address:("output." + .key), change:.value})] | .[] |
        select(.change.actions != ["no-op"]) |
        [.address, (.change.actions | join("/"))] | @tsv' > "$work/changes"
    {
      echo "### $stack"
      sed 's/^/    /' "$work/changes"
    } >> "${GITHUB_STEP_SUMMARY:?}"
    exit 2 ;;
  *) echo "::error::$stack — Terraform не смог построить план. Проверьте доступ и запустите ручной plan."; exit 1 ;;
esac
