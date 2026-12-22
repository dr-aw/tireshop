#!/usr/bin/env bash
# Run from deploy/terraform. All deployment modes use the reviewed Git configuration.
set -euo pipefail
config=../environments/cloud-run.json
case "${1:?}" in
  check|render) jq -es 'if length==1 then .[0] else error("Expected one configuration") end' "$config" |
    jq -e --slurpfile services ../environments/services.json --arg mode "$1" -f config.jq ;;
  export) jq -e --slurpfile services ../environments/services.json --arg mode export -f config.jq ;;
  path)
    bash config.sh render > "$2/production.tfvars.json"
    echo "$2/production.tfvars.json" ;;
  *) exit 2 ;;
esac
