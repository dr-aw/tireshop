#!/usr/bin/env bash
set -euo pipefail
policy=deploy/environments/production.json
jq -e '.schema_version==1 and (.migrations|keys)==["catalog","exchange","requests"]' "$policy" >/dev/null
for service in catalog requests exchange; do
  files=(migrations/"$service"/*.sql)
  for index in "${!files[@]}"; do
    name=${files[$index]##*/}
    if [[ ! "$name" =~ ^([0-9]{5})_[a-z0-9_]+\.sql$ ]] || (( 10#${BASH_REMATCH[1]} != index + 1 )); then
      echo "Expected consecutive migration numbers from 00001 in migrations/$service." >&2
      exit 1
    fi
  done
  latest=${files[-1]##*/}
  if ! jq -e --arg service "$service" --argjson version "${#files[@]}" \
      '.migrations[$service]==$version' "$policy" >/dev/null; then
    echo "Update $service migration target in $policy to match $latest." >&2
    exit 1
  fi
done
