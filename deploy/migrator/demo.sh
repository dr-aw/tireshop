#!/usr/bin/env bash
# Run on the owner's host. Never pass the production entrypoint or any DB credentials.
set -euo pipefail
cd "$(dirname "$0")/../.."

fail() { echo "$*" >&2; exit 1; }
command -v docker >/dev/null || fail 'Run this on the host with Docker.'
command -v gcloud >/dev/null || fail 'Install Google Cloud CLI on the host and run gcloud auth login.'
archive=build/migrator-linux-amd64.tar.gz
bundle=$(tar -xOzf "$archive" ./bundle)
[[ "$bundle" =~ ^[a-f0-9]{64}$ ]] || fail 'Invalid migration bundle.'
image="migrator:$bundle"
platform=$(docker image inspect --format '{{.Os}}/{{.Architecture}}' "$image")
[[ "$platform" == linux/amd64 ]] || fail "Expected linux/amd64, found $platform."

# Execute the same checks locally and in Cloud Run. No database connection.
# shellcheck disable=SC2016 # Variables expand inside the container.
check='
  test "$MIGRATION_BUNDLE" = "$(<bundle)"
  bash .github/scripts/release-policy.sh
  psql --version
  for schema in catalog requests exchange; do
    goose -env none -dir "migrations/$schema" validate
    echo "PASS: $schema SQL"
  done'
docker run --rm --network none --platform linux/amd64 --entrypoint /bin/bash \
  --env "MIGRATION_BUNDLE=$bundle" "$image" -ec "$check"

account=$(gcloud auth list --filter=status:ACTIVE --format='value(account)')
[[ -n "$account" ]] || fail 'Run gcloud auth login first.'
echo "Active gcloud account: $account"
echo 'This enables APIs, publishes the image and runs migration-demo in europe-west4. Charges may apply.'
read -r -p 'Google Cloud test project ID: ' project
[[ "$project" =~ ^[a-z][a-z0-9-]{4,28}[a-z0-9]$ ]] || fail 'Expected a project ID.'
region=europe-west4
name=migration-demo
sa="$name@$project.iam.gserviceaccount.com"
registry="$region-docker.pkg.dev"
repo="$registry/$project/$name/migrator"
location=("--project=$project" "--region=$region")

gcloud services enable run.googleapis.com artifactregistry.googleapis.com iam.googleapis.com --project="$project"
if gcloud run jobs describe "$name" "${location[@]}" >/dev/null 2>&1; then
  fail "Job $name already exists. Inspect it in Cloud Run before executing it again."
fi
marker="Tireshop migration demo (no database)"
if description=$(gcloud artifacts repositories describe "$name" --project="$project" --location="$region" --format="value(description)" 2>/dev/null); then
  [[ "$description" == "$marker" ]] || fail "Repository $name is already in use."
else
  gcloud artifacts repositories create "$name" --repository-format=docker --description="$marker" --project="$project" --location="$region"
fi
if description=$(gcloud iam service-accounts describe "$sa" --project="$project" --format="value(description)" 2>/dev/null); then
  [[ "$description" == "$marker" ]] || fail "Service account $sa is already in use."
else
  gcloud iam service-accounts create "$name" --description="$marker" --project="$project"
fi

gcloud auth configure-docker "$registry" --quiet
docker tag "$image" "$repo:$bundle"
# Use the digest returned by this push, even if the tag subsequently moves.
log=$(mktemp)
trap 'rm -f "$log"' EXIT
docker push "$repo:$bundle" 2>&1 | tee "$log"
digest=$(awk '$2 == "digest:" {print $3}' "$log")
[[ "$digest" =~ ^sha256:[a-f0-9]{64}$ ]] || fail 'Could not verify the pushed image digest.'

echo "https://console.cloud.google.com/run/jobs/details/$region/$name/executions?project=$project"
gcloud run jobs create "$name" "${location[@]}" --service-account="$sa" \
  --image="$repo@$digest" --command=/bin/bash --args="^@^-ec@${check}" \
  --set-env-vars="MIGRATION_BUNDLE=$bundle" --tasks=1 --max-retries=0 --task-timeout=60s \
  --execute-now --wait
echo "PASS: $name completed without connecting to a database."
