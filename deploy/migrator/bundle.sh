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
  if [[ "$(uname -m)" == x86_64 ]]; then
    cp "$(mise which goose)" "$1/goose"
  else
    # Payload for the target image only. Never execute the foreign binary here.
    url=$(awk '/^\[tools\."aqua:pressly\/goose"\."platforms.linux-x64"\]$/ { getline; getline; print $3 }' mise.lock | tr -d '"')
    [[ "$url" =~ ^https://github\.com/pressly/goose/releases/download/v[0-9.]+/goose_linux_x86_64$ ]]
    curl -q -fsSL --proto "=https" --max-time 120 "$url" -o "$1/goose"
  fi
  printf '%s  %s/goose\n' "$digest" "$1" | sha256sum --check --status || {
    echo 'Expected the linux-x64 Goose binary pinned in mise.lock.' >&2
    exit 1
  }
  chmod 0555 "$1/goose"
  printf '%s\n' "$bundle" > "$1/bundle"
fi
printf '%s\n' "$bundle"
