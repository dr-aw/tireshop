#!/usr/bin/env bash
# Run from deploy/terraform. Manual deployments retain the old variable during import.
set -euo pipefail
config=../environments/cloud-run.json
case "${1:?}" in
  check|render) jq -es 'if length==1 then .[0] else error("Expected one configuration") end' "$config" |
    jq -e --arg mode "$1" -f config.jq ;;
  export) jq -e --arg mode export -f config.jq ;;
  path)
    if bash config.sh check | jq -e '.runtime==null' >/dev/null; then
      [[ "${GITOPS_RELEASE:-false}" == false ]] || { echo 'Import Cloud Run settings into Git before activation.' >&2; exit 1; }
      : "${TF_PRODUCTION_TFVARS:?Missing legacy production settings during import}"
      printf '%s\n' "$TF_PRODUCTION_TFVARS" > "$2/production.tfvars"
      echo "$2/production.tfvars"
    else
      bash config.sh render > "$2/production.tfvars.json"
      echo "$2/production.tfvars.json"
    fi ;;
  *) exit 2 ;;
esac
