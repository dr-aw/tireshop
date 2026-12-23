#!/usr/bin/env bash
# Use each revision's own renderer, template and origins. Never access YC in PRs.
set -euo pipefail
cd "$(dirname "$0")/../.."
[[ ${PR_BASE_SHA:-} =~ ^[0-9a-f]{40}$ ]] || exit 1
files=(deploy/environments/services.json deploy/yandex/{gateway.mjs,gateway.openapi.yaml})
existing=$(git -c safe.directory="$PWD" ls-tree --name-only "$PR_BASE_SHA" -- "${files[@]}")
if [[ -z "$existing" ]]; then
  echo '### Yandex API Gateway'
  echo 'В базовой версии ещё нет спецификации Gateway. Проверьте все маршруты в PR.'
  exit 0
fi
base=$(mktemp -d)
trap 'rm -rf "$base"' EXIT
mkdir -p "$base/deploy"/{environments,yandex}
for path in "${files[@]}"; do
  git -c safe.directory="$PWD" show "$PR_BASE_SHA:$path" > "$base/$path"
done
bun "$base/deploy/yandex/gateway.mjs" | bun deploy/yandex/gateway-check.mjs pr
