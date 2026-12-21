#!/usr/bin/env bash
set -euo pipefail
umask 077

release_dir="${RUNNER_TEMP:?Actions temporary directory required}/cloud-run-release"
manifest="$release_dir/api-release.json"
approved_plan="$release_dir/release.tfplan"

select_release() {
  local record='' attempt=''
  if [[ "${CI_RUN_ID:-}" == v* ]]; then
    record=$(bash .github/scripts/version-tag.sh resolve "$CI_RUN_ID")
    CI_RUN_ID=$(jq -er .run <<< "$record")
    attempt=$(jq -er .attempt <<< "$record")
  fi
  fetch_release "$attempt"
  if [[ -n "$record" ]]; then
    jq -es --argjson tag "$record" '
      length==1 and .[0].commit==$tag.commit and .[0].version==$tag.version
    ' "$manifest" >/dev/null || {
      echo 'The CI artifact does not match the selected release tag.' >&2
      return 1
    }
  fi
  printf 'CI %s · попытка %s · `%s`\n\n' "$CI_RUN_ID" \
    "$(jq -r .run_attempt "$release_dir/ci-run.json")" "$(jq -r .commit "$manifest")" >> "$GITHUB_STEP_SUMMARY"
  echo "CI_RUN_ID=$CI_RUN_ID" >> "$GITHUB_ENV"
}

fetch_release() {
  [[ "${CI_RUN_ID:?Set the source CI run ID}" =~ ^[1-9][0-9]*$ ]]
  local pinned=${1:-}
  local endpoint="repos/$GITHUB_REPOSITORY/actions/runs/$CI_RUN_ID"
  if [[ -n "$pinned" ]]; then
    [[ "$pinned" =~ ^[1-9][0-9]*$ ]]
    endpoint+="/attempts/$pinned"
  fi
  mkdir -p "$release_dir"
  gh api "$endpoint" > "$release_dir/ci-run.json"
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
  [[ -z "$pinned" || "$attempt" == "$pinned" ]]
  commit=$(jq -er '.head_sha | select(test("^[a-f0-9]{40}$"))' "$release_dir/ci-run.json")
  if ! gh run download "$CI_RUN_ID" --repo "$GITHUB_REPOSITORY" \
    --name "api-release-$CI_RUN_ID-$attempt" --dir "$release_dir"; then
    echo 'Release artifact unavailable or expired. Check the selected CI attempt. Tags are never moved.' >&2
    return 1
  fi

  # Accept retained release manifests from before the unified images map.
  jq 'if .schema_version == 1 then
        (if has("exchange_image") then .images.exchange = .exchange_image else . end)
        | del(.exchange_image) | .schema_version = 2
      else . end' "$manifest" > "$manifest.normalized"
  mv "$manifest.normalized" "$manifest"
  validate_release "$commit"
}

validate_release() {
  local commit=$1
  jq -es --arg commit "$commit" --arg repo "ghcr.io/${GITHUB_REPOSITORY,,}" '
    select(length==1) | .[0] |
    ((has("version") | not) or (.version | test("^[0-9]+[.][0-9]+[.][0-9]+$"))) and
    .schema_version == 2 and .commit == $commit and
    (.images | type == "object" and length > 0) and
    all(.images | to_entries[]; (.key | test("^[a-z][a-z0-9-]*$")) and (.value | type == "string") and
      (.key as $name | .value | startswith($repo + "/" + $name + "@sha256:")) and
      (.value | split("@") | length == 2 and (.[1] | test("^sha256:[a-f0-9]{64}$"))))
  ' "$manifest" >/dev/null
}

plan_release() {
  : "${TF_STATE_BUCKET:?Set GCP_TF_STATE_BUCKET in the production environment}"
  local production_vars
  local current_images="$release_dir/current.tfvars.json"
  local release_images="$release_dir/release.tfvars.json"
  local candidate_plan="$release_dir/candidate.tfplan"
  local registry_host="${ARTIFACT_REGISTRY%%/*}"
  local service source destination tag digest
  local -a services
  local images='{}'

  production_vars=$(bash config.sh path "$release_dir")
  terraform init -input=false -lockfile=readonly -backend-config="bucket=$TF_STATE_BUCKET"
  terraform output -json service_images | jq -e '{images: .}' > "$current_images"
  if [[ "${GITOPS_RELEASE:-false}" == true ]]; then
    jq -e --slurpfile release "$manifest" '(.images | keys) == ($release[0].images | keys)' "$current_images" >/dev/null || {
      echo 'Provision the full set of Cloud Run services before enabling GitOps.' >&2
      return 1
    }
  fi

  # The release should start from a configuration that matches production.
  if [[ "${GITOPS_RELEASE:-false}" == true ]]; then
    bash ../drift.sh "Cloud Run" -var-file="$production_vars" -var-file="$current_images"
  else
    local baseline_status=0
    terraform plan -input=false -lock-timeout=60s -detailed-exitcode \
      -var-file="$production_vars" -var-file="$current_images" || baseline_status=$?
    case "$baseline_status" in
      0) ;;
      2)
        echo 'The Terraform baseline has pending changes. Review the plan above with the current images.' >&2
        return 1
        ;;
      *)
        echo 'Terraform could not evaluate the baseline. See the error above and docs/guides/gcp.md.' >&2
        return 1
        ;;
    esac
  fi

  jq -e --slurpfile current "$current_images" '($current[0].images | keys) - (.images | keys) == []' "$manifest" >/dev/null || {
    echo 'The release is missing an enabled service.' >&2
    return 1
  }
  mapfile -t services < <(jq -r '.images | keys[]' "$current_images")

  export DOCKER_CONFIG="$release_dir/docker"
  mkdir -p "$DOCKER_CONFIG"
  printf '%s' "$GHCR_TOKEN" | docker login ghcr.io -u "$GITHUB_ACTOR" --password-stdin
  printf '%s' "$ARTIFACT_REGISTRY_TOKEN" |
    docker login "$registry_host" -u oauth2accesstoken --password-stdin
  for service in "${services[@]}"; do
    source=$(jq -er --arg service "$service" '.images[$service]' "$manifest")
    destination="$ARTIFACT_REGISTRY/$service"
    digest="$destination@${source##*@}"
    if ! docker manifest inspect "$digest" >/dev/null 2>&1; then
      tag="$destination:release-$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT"
      docker pull --platform linux/amd64 "$source"
      docker tag "$source" "$tag"
      docker push "$tag"
      digest=$(docker image inspect --format '{{json .RepoDigests}}' "$tag" |
        jq -er --arg repository "$destination" '
          map(select(startswith($repository + "@sha256:"))) | unique |
          select(length == 1) | .[0] | select(test("@sha256:[a-f0-9]{64}$"))
        ')
    fi
    images=$(jq -c --arg service "$service" --arg digest "$digest" '.[$service] = $digest' <<< "$images")
  done
  docker logout ghcr.io
  docker logout "$registry_host"

  jq '{images: .}' <<< "$images" > "$release_images"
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
    printf '### Cloud Run · %s\n\n' "$(jq -r 'if .version then "tireshop v"+.version else "legacy release" end' "$manifest")"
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
  local -a services
  mapfile -t services < <(jq -r 'keys[]' "$release_dir/service-urls.json")
  for service in "${services[@]}"; do
    service_url=$(jq -er --arg service "$service" '.[$service]' "$release_dir/service-urls.json")
    curl --fail --silent --show-error --output /dev/null \
      --retry 6 --retry-delay 3 --retry-max-time 80 --max-time 10 "$service_url/ready"
    printf -- '- %s: `/ready` passed\n' "$service" >> "$GITHUB_STEP_SUMMARY"
  done
}

case "${1:-}" in
  select) select_release ;;
  fetch) fetch_release ;;
  validate) validate_release "${GITHUB_SHA:?}" ;;
  plan|apply)
    cd deploy/terraform
    if [[ "$1" == plan ]]; then
      plan_release
    else
      apply_release
    fi
    ;;
  *) echo 'Usage: cloud-run-release.sh select|fetch|validate|plan|apply' >&2; exit 2 ;;
esac
