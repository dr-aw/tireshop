#!/usr/bin/env bash
# Only the owner can provision/change this Job. Invoke without argument or env overrides.
set -euo pipefail
: "${CLOUD_RUN_TOKEN:?Missing short-lived WIF token}"
bundle=$(bash deploy/migrator/bundle.sh)
job="projects/${GCP_PROJECT:?}/locations/${CLOUD_RUN_REGION:?}/jobs/tireshop-migrator"
api() {
  local path=$1
  shift
  printf 'Authorization: Bearer %s\n' "$CLOUD_RUN_TOKEN" |
    curl -q -fsS --max-time 20 -H @- "https://run.googleapis.com/v2/$path" "$@"
}
spec=$(api "$job")
etag=$(jq -er --arg bundle "$bundle" '
  select(.reconciling != true and .terminalCondition.state=="CONDITION_SUCCEEDED") |
  select(.template.taskCount==1 and (.template.template.containers|length)==1) |
  .template.template.containers[0] as $container |
  select((($container.command // []) | length)==0 and (($container.args // []) | length)==0) |
  select($container.image | test("^europe-west4-docker[.]pkg[.]dev/tireshop-513806/migrations/migrator@sha256:[0-9a-f]{64}$")) |
  select([$container.env[] | select(.name=="MIGRATION_BUNDLE").value]==[$bundle]) |
  .etag | strings | select(length>0)' <<< "$spec") || {
    echo 'Job not ready or migration inputs differ. Check the approved image and bundle.' >&2
    exit 1
  }
# Never retry an ambiguous POST. Track only its Operation, not the latest execution.
result=$(api "$job:run" --json "$(jq -cn --arg etag "$etag" '{etag:$etag}')")
operation=$(jq -er '.name | strings' <<< "$result")
[[ "$operation" =~ ^projects/[a-zA-Z0-9-]+/locations/[a-z0-9-]+/operations/[a-zA-Z0-9_-]+$ ]]
deadline=$((SECONDS+420))
until jq -e '.done==true' <<< "$result" >/dev/null; do
  if (( SECONDS >= deadline )); then
    echo "Timed out waiting for $operation. Inspect Cloud Run before retrying." >&2
    exit 1
  fi
  sleep 5
  result=$(api "$operation")
done
execution=$(jq -er --arg operation "$operation" '
  select(.name==$operation and .error==null) | .response |
  select(.taskCount==1 and .succeededCount==1 and (.failedCount//0)==0 and .completionTime!=null) |
  .name | strings | select(test("/jobs/tireshop-migrator/executions/[a-z0-9-]+$"))' <<< "$result") || {
    echo "Migration did not succeed. Inspect $operation in Google Cloud." >&2
    exit 1
  }
printf 'Migration succeeded: %s (bundle %s)\n' "$execution" "$bundle" >> "$GITHUB_STEP_SUMMARY"
