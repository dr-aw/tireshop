#!/usr/bin/env bash
# Same inputs on the trusted builder and the release runner. No working-tree COPY.
set -euo pipefail
cd "$(dirname "$0")/../.."
export LC_ALL=C
bash .github/scripts/release-policy.sh
files=(deploy/migrator/{Dockerfile,locked.sh,goose.sh} scripts/aiven-migrate.sh
       .github/scripts/release-policy.sh deploy/environments/production.json
       migrations/{catalog,requests,exchange}/*.sql)
checksum=$(awk '/^\[tools\."aqua:pressly\/goose"\."platforms.linux-x64"\]$/ { getline; print $3 }' mise.lock)
[[ "$checksum" =~ ^\"sha256:([0-9a-f]{64})\"$ ]]
digest=${BASH_REMATCH[1]}
bundle=$( { sha256sum "${files[@]}"; printf '%s  goose\n' "$digest"; } | sha256sum | cut -d' ' -f1)
[[ $# -le 1 ]]
if [[ $# == 1 ]]; then
  mkdir -m 700 -- "$1"
  cp --parents "${files[@]}" "$1/"
  cp "$(mise which goose)" "$1/goose"
  printf '%s  %s/goose\n' "$digest" "$1" | sha256sum --check --status || {
    echo 'Expected the linux-x64 Goose binary pinned in mise.lock.' >&2
    exit 1
  }
  printf '%s\n' "$bundle" > "$1/bundle"
fi
printf '%s\n' "$bundle"
