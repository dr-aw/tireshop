#!/usr/bin/env bash
# Owner's host only. No impersonation, Job execution, policy changes or secret reads.
set -euo pipefail
stop() { echo "UNKNOWN $*" >&2; exit 2; }
[[ $# == 0 ]] || stop 'Usage: bash deploy/migrator/audit-iam.sh'
[[ ! -e /.dockerenv && ! -e /run/.containerenv ]] || stop 'Run on the trusted host.'
command -v gcloud >/dev/null || stop 'Install the Google Cloud CLI.'
export CLOUDSDK_CORE_DISABLE_PROMPTS=true CLOUDSDK_CORE_LOG_HTTP=false
project=tireshop-513806
region=europe-west4
job=tireshop-migrator
domain="$project.iam.gserviceaccount.com"
migrator="$job@$domain"
deploy="tireshop-deploy@$domain"
flags=(--project="$project" --quiet)
number=$(gcloud projects describe "$project" "${flags[@]}" --format='value(projectNumber)') ||
  stop 'Check the active gcloud account and project access.'
[[ "$number" =~ ^[1-9][0-9]*$ ]] || stop 'Cannot identify the project.'
service=$(gcloud services list --enabled "${flags[@]}" --filter='config.name=policytroubleshooter.googleapis.com' --format='value(config.name)') ||
  stop 'Cannot check enabled APIs.'
[[ "$service" == policytroubleshooter.googleapis.com ]] || stop 'Policy Troubleshooter API is not enabled.'

runtime=$(gcloud run jobs describe "$job" --region="$region" "${flags[@]}" \
  --format='value(spec.template.spec.template.spec.serviceAccountName)') || stop 'Cannot read the Cloud Run Job.'
[[ -n "$runtime" ]] || stop 'Cannot identify the Job service account.'
roles=$(gcloud run jobs get-iam-policy "$job" --region="$region" "${flags[@]}" \
  --flatten='bindings[].members[]' --filter="bindings.members='serviceAccount:$deploy' AND NOT bindings.condition:*" \
  --format='value(bindings.role)') || stop 'Cannot read the Job policy.'

failed=0
unknown=0
checked=0
if [[ "$runtime" != "$migrator" ]]; then
  echo 'FAIL unexpected Job service account'
  failed=1
fi
for role in roles/run.invoker roles/run.viewer; do
  if ! grep -Fxq "$role" <<< "$roles"; then
    echo "FAIL deploy missing unconditional $role on the Job"
    failed=1
  fi
done
job_resource="//run.googleapis.com/projects/$project/locations/$region/jobs/$job"
identity="//iam.googleapis.com/projects/$project/serviceAccounts/$migrator"
secrets="//secretmanager.googleapis.com/projects/$number/secrets"
repo="//artifactregistry.googleapis.com/projects/$project/locations/$region/repositories/migrations"
bucket="//storage.googleapis.com/projects/_/buckets/tireshop-migrator-$number"

# Always use the overall result, including inherited and deny policies.
check() {
  local expected=$1 principal=$2 resource=$3 permission=$4 result label overall allow deny
  label="${principal%%@*} $permission ${resource##*/}"
  checked=$((checked + 1))
  if ! result=$(gcloud policy-intelligence troubleshoot-policy iam "$resource" "${flags[@]}" \
    --principal-email="$principal" --permission="$permission" \
    --format='value(overallAccessState,allowPolicyExplanation.allowAccessState,denyPolicyExplanation.denyAccessState)'); then
    echo "UNKNOWN $label (request failed)"
    unknown=1
    return
  fi
  # gcloud value() uses tabs. Keep missing columns distinct and never echo policies.
  if [[ "$result" == *$'\n'* ]]; then result=; fi
  IFS='|' read -r overall allow deny <<< "${result//$'\t'/|}"
  case "$overall" in
    CAN_ACCESS|CANNOT_ACCESS)
      if [[ "$overall" != "$expected" ]]; then
        echo "FAIL $label expected=$expected actual=$overall"
        failed=1
      fi ;;
    UNKNOWN_INFO|UNKNOWN_CONDITIONAL)
      case "$allow" in
        ALLOW_ACCESS_STATE_GRANTED|ALLOW_ACCESS_STATE_NOT_GRANTED|ALLOW_ACCESS_STATE_UNKNOWN_INFO|ALLOW_ACCESS_STATE_UNKNOWN_CONDITIONAL) ;;
        *) allow=UNAVAILABLE ;;
      esac
      case "$deny" in
        DENY_ACCESS_STATE_DENIED|DENY_ACCESS_STATE_NOT_DENIED|DENY_ACCESS_STATE_UNKNOWN_INFO|DENY_ACCESS_STATE_UNKNOWN_CONDITIONAL) ;;
        *) deny=UNAVAILABLE ;;
      esac
      echo "UNKNOWN $label $overall allow=${allow#ALLOW_ACCESS_STATE_} deny=${deny#DENY_ACCESS_STATE_}"
      unknown=1 ;;
    *) echo "UNKNOWN $label (unexpected response)"; unknown=1 ;;
  esac
}

echo 'Checking Cloud Run and service account permissions…'
for permission in run.jobs.get run.jobs.run; do
  check CAN_ACCESS "$deploy" "$job_resource" "$permission"
done
for permission in run.jobs.runWithOverrides run.jobs.update run.jobs.delete run.jobs.setIamPolicy; do
  check CANNOT_ACCESS "$deploy" "$job_resource" "$permission"
done
for permission in iam.serviceAccounts.actAs iam.serviceAccounts.getAccessToken iam.serviceAccounts.signBlob \
  iam.serviceAccounts.signJwt iam.serviceAccountKeys.create iam.serviceAccounts.setIamPolicy; do
  check CANNOT_ACCESS "$deploy" "$identity" "$permission"
done

echo 'Checking Secret Manager access without fetching values…'
password="$secrets/tireshop-migration-password"
check CAN_ACCESS "$migrator" "$password" secretmanager.versions.access
check CAN_ACCESS "$migrator" "$secrets/tireshop-ca" secretmanager.versions.access
for principal in "$deploy" "tireshop-catalog@$domain" "tireshop-requests@$domain" "tireshop-exchange@$domain"; do
  check CANNOT_ACCESS "$principal" "$password" secretmanager.versions.access
done
check CANNOT_ACCESS "$deploy" "$password" secretmanager.secrets.setIamPolicy
check CANNOT_ACCESS "$deploy" "$password" secretmanager.versions.add

echo 'Checking the migration repository and Terraform state bucket…'
for permission in artifactregistry.repositories.uploadArtifacts artifactregistry.repositories.setIamPolicy; do
  check CANNOT_ACCESS "$deploy" "$repo" "$permission"
done
for permission in storage.objects.create storage.objects.update storage.objects.delete storage.buckets.setIamPolicy; do
  check CANNOT_ACCESS "$deploy" "$bucket" "$permission"
done

if (( failed )); then echo 'FAIL migrator IAM'; exit 1; fi
if (( unknown )); then stop 'Incomplete IAM check.'; fi
echo "PASS migrator IAM ($checked effective permissions, Job identity and bindings)"
