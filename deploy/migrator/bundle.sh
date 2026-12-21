#!/usr/bin/env bash
# Keep the Cloud Build runtime key independent of SQL and release targets.
set -euo pipefail
cd "$(dirname "$0")/../.."
export LC_ALL=C
runtime=(deploy/migrator/{Dockerfile,locked.sh,goose.sh} scripts/aiven-migrate.sh
         .github/scripts/release-policy.sh)
files=("${runtime[@]}" deploy/environments/production.json migrations/{catalog,requests,exchange}/*.sql)
for file in "${files[@]}"; do [[ -f "$file" && ! -L "$file" ]]; done
checksum=$(awk '/^\[tools\."aqua:pressly\/goose"\."platforms.linux-x64"\]$/ { getline; print $3 }' mise.lock)
[[ "$checksum" =~ ^\"sha256:([0-9a-f]{64})\"$ ]]
digest=${BASH_REMATCH[1]}
hash_inputs() {
  { sha256sum "$@"; printf '%s  goose\n' "$digest"; } | sha256sum | cut -d' ' -f1
}
case "${1:-}" in
  --runtime) hash_inputs "${runtime[@]}"; exit ;;
  --cloud|--cached) [[ $# == 2 ]] ;; # release-policy.sh runs inside the assembled image
  *) [[ $# -le 1 ]]; bash .github/scripts/release-policy.sh ;;
esac
bundle=$(hash_inputs "${files[@]}")
if (( $# )); then
  dir=${!#}
  mkdir -m 700 -- "$dir"
  cp --parents "${files[@]}" "$dir/"
  printf '%s\n' "$bundle" > "$dir/bundle"
  if [[ "$1" == --cached ]]; then echo "$bundle"; exit; fi
  if [[ "$1" != --cloud && "$(uname -m)" == x86_64 ]]; then
    cp "$(mise which goose)" "$dir/goose"
  else
    url=$(awk '/^\[tools\."aqua:pressly\/goose"\."platforms.linux-x64"\]$/ { getline; getline; print $3 }' mise.lock | tr -d '"')
    [[ "$url" =~ ^https://github\.com/pressly/goose/releases/download/v[0-9.]+/goose_linux_x86_64$ ]]
    curl -q -fsSL --proto "=https" --max-time 120 "$url" -o "$dir/goose"
  fi
  printf '%s  %s/goose\n' "$digest" "$dir" | sha256sum --check --status || {
    echo 'Expected the linux-x64 Goose binary pinned in mise.lock.' >&2
    exit 1
  }
  chmod 0555 "$dir/goose"
fi
printf '%s\n' "$bundle"
