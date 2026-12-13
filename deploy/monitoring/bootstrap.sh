#!/usr/bin/env bash
# Run once in the owner's Cloud Shell. This script never creates or exports keys.
set -euo pipefail
project=tireshop-513806
repo=dr-aw/tireshop
repo_id=${1:-}
owner_id=${2:-}
[[ "$repo_id" =~ ^[1-9][0-9]*$ && "$owner_id" =~ ^[1-9][0-9]*$ ]] || {
  echo 'Usage: bash bootstrap.sh REPOSITORY_ID OWNER_ID' >&2
  exit 1
}
number=$(gcloud projects describe "$project" --format='value(projectNumber)')
[[ "$number" =~ ^[0-9]+$ ]] || exit 1
pool=tireshop-monitoring
provider=github
bucket="tireshop-monitoring-$number"
deploy="tireshop-monitoring@$project.iam.gserviceaccount.com"
viewer="tireshop-grafana@$project.iam.gserviceaccount.com"
role=tireshopMonitoringPublisher
gcloud services enable iam.googleapis.com iamcredentials.googleapis.com sts.googleapis.com \
  logging.googleapis.com monitoring.googleapis.com storage.googleapis.com --project="$project"

for account in tireshop-monitoring tireshop-grafana; do
  if ! gcloud iam service-accounts describe "$account@$project.iam.gserviceaccount.com" --project="$project" >/dev/null 2>&1; then
    gcloud iam service-accounts create "$account" --project="$project"
  fi
done

if ! gcloud storage buckets describe "gs://$bucket" --project="$project" >/dev/null 2>&1; then
  gcloud storage buckets create "gs://$bucket" --project="$project" --location=europe-west4 \
    --uniform-bucket-level-access --public-access-prevention
fi
# Never grant the monitoring deployer access to the Cloud Run state bucket.
gcloud storage buckets add-iam-policy-binding "gs://$bucket" --project="$project" \
  --member="serviceAccount:$deploy" --role=roles/storage.objectAdmin

permissions=(
  resourcemanager.projects.get serviceusage.services.use
  logging.logMetrics.{create,get,list,update}
  monitoring.alertPolicies.{create,get,list,update}
  monitoring.notificationChannels.{create,get,list,update}
  monitoring.metricDescriptors.{get,list}
  monitoring.monitoredResourceDescriptors.{get,list}
)
if ! gcloud iam roles describe "$role" --project="$project" >/dev/null 2>&1; then
  gcloud iam roles create "$role" --project="$project" --title="Tireshop monitoring publisher" \
    --permissions="$(IFS=,; echo "${permissions[*]}")" --stage=GA
fi
gcloud projects add-iam-policy-binding "$project" --member="serviceAccount:$deploy" \
  --role="projects/$project/roles/$role" --condition=None >/dev/null
gcloud projects add-iam-policy-binding "$project" --member="serviceAccount:$viewer" \
  --role=roles/monitoring.viewer --condition=None >/dev/null

if ! gcloud iam workload-identity-pools describe "$pool" --location=global --project="$project" >/dev/null 2>&1; then
  gcloud iam workload-identity-pools create "$pool" --location=global --project="$project"
fi
provider_args=(--location=global --project="$project" --workload-identity-pool="$pool")
condition="assertion.repository_id=='$repo_id' && assertion.repository_owner_id=='$owner_id' && assertion.ref=='refs/heads/main' && assertion.workflow_ref=='$repo/.github/workflows/deploy-monitoring.yml@refs/heads/main' && assertion.environment=='monitoring'"
if ! gcloud iam workload-identity-pools providers describe "$provider" "${provider_args[@]}" >/dev/null 2>&1; then
  gcloud iam workload-identity-pools providers create-oidc "$provider" "${provider_args[@]}" \
    --issuer-uri=https://token.actions.githubusercontent.com \
    --attribute-mapping='google.subject=assertion.sub,attribute.repository_id=assertion.repository_id' \
    --attribute-condition="$condition"
fi
actual=$(gcloud iam workload-identity-pools providers describe "$provider" "${provider_args[@]}" --format='value(attributeCondition)')
[[ "$actual" == "$condition" ]] || {
  echo "Unexpected identity provider condition. Review it before granting access." >&2
  exit 1
}
gcloud iam service-accounts add-iam-policy-binding "$deploy" --project="$project" \
  --role=roles/iam.workloadIdentityUser \
  --member="principalSet://iam.googleapis.com/projects/$number/locations/global/workloadIdentityPools/$pool/attribute.repository_id/$repo_id" >/dev/null

printf '\nMONITORING_WIF_PROVIDER=projects/%s/locations/global/workloadIdentityPools/%s/providers/%s\n' "$number" "$pool" "$provider"
printf 'MONITORING_STATE_BUCKET=%s\nGrafana reader: %s\n' "$bucket" "$viewer"
