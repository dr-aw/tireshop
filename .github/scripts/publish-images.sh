#!/usr/bin/env bash
# Package only when an input to this service's runtime image changes.
set -euo pipefail
repository=${1:?GHCR repository required}
build_dir=${2:?Verified executables required}
manifest=${3:?Manifest path required}
dockerfile=deploy/api.Dockerfile
base_tag=$(sed -n 's/^ARG RUNTIME_BASE=//p' "$dockerfile")
docker pull --platform linux/amd64 "$base_tag"
base=$(docker inspect --format '{{index .RepoDigests 0}}' "$base_tag")
images='{}'
for binary in "$build_dir"/*; do
  service=${binary##*/}
  [[ -f "$binary" && "$service" =~ ^[a-z][a-z0-9-]*$ ]]
  key=$( { sha256sum "$binary" "$dockerfile" | cut -d' ' -f1
           printf '%s\n' "$base" "$service" linux/amd64 "$GITHUB_REPOSITORY"
         } | sha256sum | cut -d' ' -f1)
  image="$repository/$service"
  cached="$image:inputs-$key"
  if ! docker pull --platform linux/amd64 "$cached"; then
    docker build --platform linux/amd64 --build-arg SERVICE="$service" --build-arg RUNTIME_BASE="$base" \
      --label "org.opencontainers.image.source=https://github.com/$GITHUB_REPOSITORY" \
      --label "org.opencontainers.image.revision=$GITHUB_SHA" -f "$dockerfile" -t "$cached" "$build_dir"
    docker push "$cached"
  fi
  docker tag "$cached" "$image:$GITHUB_SHA"
  docker push "$image:$GITHUB_SHA"
  digest=$(docker inspect --format '{{json .RepoDigests}}' "$cached" |
    jq -er --arg repo "$image" 'map(select(startswith($repo+"@"))) | unique | select(length == 1) | .[0] | select(test("@sha256:[a-f0-9]{64}$"))')
  images=$(jq -c --arg service "$service" --arg digest "$digest" '.[$service] = $digest' <<< "$images")
  printf '%s: `%s`\n\n' "$service" "$digest" >> "$GITHUB_STEP_SUMMARY"
done
jq --arg commit "$GITHUB_SHA" '{schema_version: 2, commit: $commit, images: .}' <<< "$images" > "$manifest"
