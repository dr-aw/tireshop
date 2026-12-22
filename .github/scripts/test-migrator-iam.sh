#!/usr/bin/env bash
# Synthetic Policy Troubleshooter responses only, including on CI.
set -euo pipefail
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
sed '/^\[\[ ! -e \/.dockerenv /d' deploy/migrator/audit-iam.sh > "$work/audit.sh"
gcloud() {
  local principal="" permission="" flag
  : "${scenario:?}"
  case "$1 $2 $3" in
    'projects describe tireshop-513806') echo 123 ;;
    'services list --enabled')
      if [[ "$scenario" != disabled ]]; then echo policytroubleshooter.googleapis.com; fi ;;
    'run jobs describe')
      if [[ "$scenario" == wrong ]]; then echo unexpected; else echo tireshop-migrator@tireshop-513806.iam.gserviceaccount.com; fi ;;
    'run jobs get-iam-policy')
      echo roles/run.invoker
      if [[ "$scenario" != missing ]]; then echo roles/run.viewer; fi ;;
    'policy-intelligence troubleshoot-policy iam')
      for flag in "$@"; do
        case "$flag" in
          --principal-email=*) principal=${flag#*=} ;;
          --permission=*) permission=${flag#*=} ;;
        esac
      done
      [[ "$*" == *'--format=value(overallAccessState,allowPolicyExplanation.allowAccessState,denyPolicyExplanation.denyAccessState)'* &&
        -n "$principal" && -n "$permission" ]] || return 1
      case "$scenario:$permission" in
        inherited:run.jobs.runWithOverrides|state:storage.objects.create) echo CAN_ACCESS; return ;;
        conditional:run.jobs.update) echo UNKNOWN_CONDITIONAL; return ;;
        partial:iam.serviceAccounts.actAs) echo UNKNOWN_INFO; return ;;
        hidden:run.jobs.run|hidden:run.jobs.get|hidden:secretmanager.versions.access)
          if [[ "$principal" == tireshop-migrator@* || "$permission" == run.jobs.* ]]; then
            printf 'UNKNOWN_INFO\tALLOW_ACCESS_STATE_GRANTED\tDENY_ACCESS_STATE_UNKNOWN_INFO\n'
            return
          fi ;;
        absent:run.jobs.get) printf 'UNKNOWN_INFO\t\tDENY_ACCESS_STATE_NOT_DENIED\n'; return ;;
        unexpected:run.jobs.run) printf 'UNKNOWN_INFO\tprivate-policy\tprivate-policy\n'; return ;;
        error:run.jobs.get) return 1 ;;
        empty:run.jobs.run) return 0 ;;
        denied:secretmanager.versions.access) echo CANNOT_ACCESS; return ;;
      esac
      case "${principal%%@*}:$4:$permission" in
        tireshop-deploy://run.googleapis.com/projects/tireshop-513806/locations/europe-west4/jobs/tireshop-migrator:run.jobs.get|\
        tireshop-deploy://run.googleapis.com/projects/tireshop-513806/locations/europe-west4/jobs/tireshop-migrator:run.jobs.run|\
        tireshop-migrator://secretmanager.googleapis.com/projects/123/secrets/tireshop-migration-password:secretmanager.versions.access|\
        tireshop-migrator://secretmanager.googleapis.com/projects/123/secrets/tireshop-ca:secretmanager.versions.access)
          printf 'CAN_ACCESS\tALLOW_ACCESS_STATE_GRANTED\tDENY_ACCESS_STATE_NOT_DENIED\n' ;;
        *) printf 'CANNOT_ACCESS\tALLOW_ACCESS_STATE_NOT_GRANTED\tDENY_ACCESS_STATE_NOT_DENIED\n' ;;
      esac ;;
    *) echo 'Unexpected gcloud operation' >&2; return 1 ;;
  esac
}
export -f gcloud
expect() {
  local status=0
  scenario="$1" bash "$work/audit.sh" >"$work/output" 2>&1 || status=$?
  if [[ "$status" != "$2" ]] || ! grep -Fq "$3" "$work/output" || grep -q 'Unexpected gcloud operation' "$work/output"; then
    cat "$work/output"
    exit 1
  fi
}
expect ok 0 'PASS migrator IAM (26 effective permissions'
expect wrong 1 'FAIL unexpected Job service account'
expect missing 1 'FAIL deploy missing unconditional roles/run.viewer'
expect inherited 1 'FAIL tireshop-deploy run.jobs.runWithOverrides'
expect denied 1 'FAIL tireshop-migrator secretmanager.versions.access'
expect state 1 'FAIL tireshop-deploy storage.objects.create tireshop-migrator-123'
expect disabled 2 'UNKNOWN Policy Troubleshooter API'
expect partial 2 'UNKNOWN_INFO'
expect hidden 2 'UNKNOWN_INFO allow=GRANTED deny=UNKNOWN_INFO'
[[ $(grep -c 'allow=GRANTED deny=UNKNOWN_INFO' "$work/output") == 4 ]]
expect absent 2 'allow=UNAVAILABLE deny=NOT_DENIED'
expect unexpected 2 'allow=UNAVAILABLE deny=UNAVAILABLE'
if grep -q private-policy "$work/output"; then exit 1; fi
expect conditional 2 'UNKNOWN_CONDITIONAL'
expect error 2 'request failed'
expect empty 2 'unexpected response'
echo 'PASS: migrator IAM audit rejects missing, excessive and indeterminate permissions'
