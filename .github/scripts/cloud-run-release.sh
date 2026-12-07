#!/usr/bin/env bash
set -euo pipefail
umask 077

release_dir="${RUNNER_TEMP:?Actions temporary directory required}/cloud-run-release"
manifest="$release_dir/api-release.json"
approved_plan="$release_dir/release.tfplan"

fetch_release() {
  [[ "${CI_RUN_ID:?Set the source CI run ID}" =~ ^[1-9][0-9]*$ ]]
  mkdir -p "$release_dir"
  gh api "repos/$GITHUB_REPOSITORY/actions/runs/$CI_RUN_ID" > "$release_dir/ci-run.json"
  if ! jq -e --arg repo "$GITHUB_REPOSITORY" '
    .path == ".github/workflows/ci.yml" and .head_branch == "main" and
    .head_repository.full_name == $repo and .status == "completed" and
    .conclusion == "success" and (.event == "push" or .event == "workflow_dispatch")
  ' "$release_dir/ci-run.json" >/dev/null; then
    echo 'Select a successful CI run from main in this repository.' >&2
    return 1
  fi

  local attempt commit
  attempt=$(jq -er '.run_attempt | numbers' "$release_dir/ci-run.json")
  commit=$(jq -er '.head_sha | select(test("^[a-f0-9]{40}$"))' "$release_dir/ci-run.json")
  if ! gh run download "$CI_RUN_ID" --repo "$GITHUB_REPOSITORY" \
    --name "api-release-$CI_RUN_ID-$attempt" --dir "$release_dir"; then
    echo 'This CI attempt has no release artifact. Run CI on main to publish fresh images.' >&2
    return 1
  fi

  jq -e --arg commit "$commit" --arg repo "ghcr.io/${GITHUB_REPOSITORY,,}" '
    .schema_version == 1 and .commit == $commit and
    (.images | keys == ["catalog", "requests"]) and
    all((.images + (if has("exchange_image") then {exchange: .exchange_image} else {} end)) | to_entries[]; (.value | type == "string") and
      (.key as $name | .value | startswith($repo + "/" + $name + "@sha256:")) and
      (.value | split("@") | length == 2 and (.[1] | test("^sha256:[a-f0-9]{64}$"))))
  ' "$manifest" >/dev/null
}

plan_release() {
  : "${TF_STATE_BUCKET:?Set GCP_TF_STATE_BUCKET in the production environment}"
  : "${TF_PRODUCTION_TFVARS:?Set GCP_TF_PRODUCTION_TFVARS in the production environment}"
  local production_vars="$release_dir/production.tfvars"
  local current_images="$release_dir/current.tfvars.json"
  local release_images="$release_dir/release.tfvars.json"
  local candidate_plan="$release_dir/candidate.tfplan"
  local registry_host="${ARTIFACT_REGISTRY%%/*}"
  local service source destination tag digest
  local -a services=(catalog requests)
  local -A published

  printf '%s\n' "$TF_PRODUCTION_TFVARS" > "$production_vars"
  terraform init -input=false -lockfile=readonly -backend-config="bucket=$TF_STATE_BUCKET"
  terraform output -json service_images | jq -e '{images: .}' > "$current_images"

  # The release should start from a configuration that matches production.
  if ! terraform plan -input=false -lock-timeout=60s -detailed-exitcode \
    -var-file="$production_vars" -var-file="$current_images"; then
    echo 'The Terraform baseline is not clean. Review the plan above with the current images.' >&2
    return 1
  fi

  if jq -e '.images | has("exchange")' "$current_images" >/dev/null; then
    if ! jq -e '.exchange_image' "$manifest" >/dev/null; then
      echo 'This release has no exchange image. Select a CI run with all three images.' >&2
      return 1
    fi
    services+=(exchange)
  fi

  export DOCKER_CONFIG="$release_dir/docker"
  mkdir -p "$DOCKER_CONFIG"
  printf '%s' "$GHCR_TOKEN" | docker login ghcr.io -u "$GITHUB_ACTOR" --password-stdin
  printf '%s' "$ARTIFACT_REGISTRY_TOKEN" |
    docker login "$registry_host" -u oauth2accesstoken --password-stdin
  for service in "${services[@]}"; do
    source=$(jq -er --arg service "$service" 'if $service == "exchange" then .exchange_image else .images[$service] end' "$manifest")
    destination="$ARTIFACT_REGISTRY/$service"
    tag="$destination:release-$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT"
    docker pull --platform linux/amd64 "$source"
    docker tag "$source" "$tag"
    docker push "$tag"
    digest=$(docker image inspect --format '{{json .RepoDigests}}' "$tag" |
      jq -er --arg repository "$destination" '
        map(select(startswith($repository + "@sha256:"))) | unique |
        select(length == 1) | .[0] | select(test("@sha256:[a-f0-9]{64}$"))
      ')
    published[$service]=$digest
  done
  docker logout ghcr.io
  docker logout "$registry_host"

  jq -n --arg catalog "${published[catalog]}" --arg requests "${published[requests]}" \
    --arg exchange "${published[exchange]:-}" \
    '{images: ({catalog: $catalog, requests: $requests} + if $exchange == "" then {} else {exchange: $exchange} end)}' > "$release_images"
  terraform plan -input=false -lock-timeout=60s -out="$candidate_plan" \
    -var-file="$production_vars" -var-file="$release_images"
  if ! terraform show -json "$candidate_plan" |
    jq -e --slurpfile release "$release_images" --arg project "$GCP_PROJECT" \
      --arg region "$CLOUD_RUN_REGION" '
        all(.resource_changes[];
          .change.actions == ["no-op"] or (
            .change.actions == ["update"] and .mode == "managed" and
            .address == ("google_cloud_run_v2_service.api[" + (.index | tojson) + "]") and
            (.index as $name | $release[0].images | has($name)) and
            .change.before.id == ("projects/" + $project + "/locations/" + $region + "/services/tireshop-" + .index) and
            .change.after.template[0].containers[0].image == $release[0].images[.index] and
            .change.before.template[0].containers[0].image != $release[0].images[.index]
          ))
      ' >/dev/null; then
    echo 'The release plan includes actions outside the expected Cloud Run image updates.' >&2
    return 1
  fi
  mv "$candidate_plan" "$approved_plan"

  {
    printf '### Cloud Run release plan\n\n'
    printf 'CI run %s, commit `%s`\n\n' "$CI_RUN_ID" "$(jq -r '.commit' "$manifest")"
    jq -nr --slurpfile current "$current_images" --slurpfile release "$release_images" '
      $release[0].images | to_entries[] |
      "- **" + .key + "**\n  - Previous: `" + $current[0].images[.key] +
      "`\n  - Planned: `" + .value + "`"
    '
  } >> "$GITHUB_STEP_SUMMARY"
}

apply_release() {
  terraform apply -input=false -lock-timeout=60s "$approved_plan"
  printf '\nTerraform apply completed.\n' >> "$GITHUB_STEP_SUMMARY"

  local service service_url
  terraform output -json service_urls > "$release_dir/service-urls.json"
  local -a services=(catalog requests)
  if jq -e 'has("exchange")' "$release_dir/service-urls.json" >/dev/null; then
    services+=(exchange)
  fi
  for service in "${services[@]}"; do
    service_url=$(jq -er --arg service "$service" '.[$service]' "$release_dir/service-urls.json")
    curl --fail --silent --show-error --output /dev/null \
      --retry 6 --retry-delay 3 --retry-max-time 80 --max-time 10 "$service_url/ready"
    printf -- '- %s: `/ready` passed\n' "$service" >> "$GITHUB_STEP_SUMMARY"
  done
}

case "${1:-}" in
  fetch) fetch_release ;;
  plan|apply)
    cd deploy/terraform
    if [[ "$1" == plan ]]; then
      plan_release
    else
      apply_release
    fi
    ;;
  *) echo 'Usage: cloud-run-release.sh fetch|plan|apply' >&2; exit 2 ;;
esac
