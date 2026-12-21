#!/usr/bin/env bash
# Only the unprivileged build trigger executes code from the Git checkout.
set -euo pipefail
cd "$(dirname "$0")/../.."
[[ "${REVISION:?}" =~ ^[a-f0-9]{40}$ ]]
registry=europe-west4-docker.pkg.dev/tireshop-513806
base="$registry/migration-base/runtime:$(bash deploy/migrator/bundle.sh --runtime)"
image="$registry/migrations/migrator:$REVISION"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
ctx="$work/context"
if docker pull "$base"; then
  bundle=$(bash deploy/migrator/bundle.sh --cached "$ctx")
else
  bundle=$(bash deploy/migrator/bundle.sh --cloud "$ctx")
  docker build --pull --target runtime -t "$base" -f "$ctx/deploy/migrator/Dockerfile" "$ctx"
  # Immutable tags: a concurrent build may have published the same key.
  docker push "$base" || docker pull "$base"
fi
# Resolve the immutable base tag to a digest. Use the same final stage as the Mac.
ref=$(docker image inspect --format '{{index .RepoDigests 0}}' "$base")
[[ "${ref%@*}" == "${base%:*}" && "${ref##*@}" =~ ^sha256:[0-9a-f]{64}$ ]]
sed -n '/^FROM runtime$/,$p' "$ctx/deploy/migrator/Dockerfile" |
  sed "1s|^FROM runtime$|FROM $ref|" > "$ctx/Dockerfile"
docker build -t "$image" "$ctx"
docker run --rm --network none --entrypoint /bin/bash -e "EXPECTED=$bundle" "$image" -ec '
  test "$(<bundle)" = "$EXPECTED"
  bash .github/scripts/release-policy.sh
  for schema in catalog requests exchange; do
    goose -env none -dir "migrations/$schema" validate
  done'
# Cloud Build pushes "images" only after validation. Its result binds both values.
printf '%s' "$bundle" > "${BUILDER_OUTPUT:?}/output"
echo "Validated $image (bundle $bundle)"
