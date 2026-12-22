#!/usr/bin/env bash
# Owner's Mac only. The Job receives only the public age recipient.
set +x
set -euo pipefail
umask 077
cd "$(dirname "$0")/../.."
fail() { echo "$*" >&2; exit 1; }
mode=${1:-}
case "$mode" in
  trial) [[ $# == 2 && $2 =~ ^[0-9a-f]{64}$ ]] || fail 'Usage: production.sh trial ARCHIVE_SHA256' ;;
  verify) [[ $# == 2 && $2 =~ ^tireshop-backup-[a-z0-9-]{1,48}$ ]] || fail 'Usage: production.sh verify EXECUTION' ;;
  schedule) [[ $# == 1 || ( $# == 2 && $2 == --change-email ) ]] || fail 'Usage: production.sh schedule [--change-email]' ;;
  prepare|run|pause) [[ $# == 1 ]] || fail 'Unexpected arguments.' ;;
  *) fail 'Usage: production.sh prepare | trial ARCHIVE_SHA256 | run | verify EXECUTION | schedule [--change-email] | pause' ;;
esac
[[ ! -e /.dockerenv && ! -e /run/.containerenv && -t 0 && -t 1 ]] ||
  fail 'Run interactively on your trusted host outside the dev container.'

project=tireshop-513806
# Keep backend metadata, locks and any recovery state outside the shared checkout.
work=$(mktemp -d)
cleanup() {
  if [[ -f "$work/errored.tfstate" ]]; then
    echo "Recover Terraform state from $work/errored.tfstate before retrying." >&2
  else
    rm -rf "$work"
  fi
}
trap cleanup EXIT
verify_archive() {
  local execution=$1
  [[ "$execution" =~ ^tireshop-backup-[a-z0-9-]{1,48}$ ]] || fail 'Check the execution name in Cloud Run.'
  echo "Checking the archive for $execution"
  gcloud storage cp "gs://tireshop-513806-aiven-backups/postgres/$execution.age" "$work/archive.age" --project="$project"
  bash scripts/backup.sh verify "$work/archive.age"
  echo "PASS: GCS restore $execution"
}
if [[ "$mode" == verify ]]; then
  verify_archive "$2"
  exit
fi

number=$(gcloud projects describe "$project" --format='value(projectNumber)')
[[ "$number" =~ ^[1-9][0-9]*$ ]] || fail 'Cannot identify the project.'
# Reuse only the owner-controlled backend, under an independent prefix.
state="tireshop-migrator-$number"
metadata=$(gcloud storage buckets describe "gs://$state" --project="$project" --raw \
  --format='value(projectNumber,iamConfiguration.uniformBucketLevelAccess.enabled,iamConfiguration.publicAccessPrevention,versioning.enabled)')
read -r owner uniform prevention versioned <<< "$metadata"
[[ "$owner" == "$number" && "$uniform" =~ ^[Tt]rue$ && "$prevention" == enforced && "$versioned" =~ ^[Tt]rue$ ]] ||
  fail 'Check state bucket ownership, uniform access, public access prevention and versioning.'

source deploy/backup/mise.sh
version=$(mise config get --file "$PWD/mise.toml" tools.terraform)
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail 'Expected an exact Terraform version.'
install_backup_tool "terraform@$version" ''
terraform=$(mise which --tool "terraform@$version" terraform)

unset TF_DATA_DIR TF_CLI_ARGS TF_CLI_ARGS_apply TF_CLI_ARGS_init TF_CLI_ARGS_output TF_VAR_job TF_VAR_stage
unset TF_VAR_backup_alert_email TF_LOG TF_LOG_CORE TF_LOG_PROVIDER TF_LOG_PATH
export TF_WORKSPACE=default
cp deploy/backup/{main.tf,job.tf,.terraform.lock.hcl} "$work/"
tf() { "$terraform" -chdir="$work" "$@"; }
apply_stage() {
  local next=$1 email
  local address='^[^@,;<>[:space:]]+@[^@,;<>[:space:]]+\.[^@,;<>[:space:]]+$'
  if [[ "$next" == schedule || "$next" == pause ]]; then
    if [[ "$next" == schedule && ( "$stage" == trial || ${2:-} == --change-email ) ]]; then
      printf 'Email for backup incidents (hidden): ' >&2
      IFS= read -rs email || fail 'An email address is required.'
      printf '\n' >&2
    else
      email=$(tf output -raw backup_alert_email)
    fi
    [[ "$email" =~ $address ]] ||
      fail 'Enter a single email address for backup incidents.'
    TF_VAR_backup_alert_email="$email" tf apply -lock-timeout=60s -var="stage=$next"
  else
    tf apply -lock-timeout=60s -var="stage=$next"
  fi
}
echo "Project: $project. State: gs://$state/tireshop/backup"
tf init -input=false -lockfile=readonly -backend-config="bucket=$state"
if [[ "$mode" == prepare ]]; then
  echo 'First plan: create only the empty backup secret and the private archive bucket.'
  tf apply -lock-timeout=60s -var=stage=prepare
  exit
fi

secret_version() {
  local line id status
  line=$(gcloud secrets versions describe latest --secret="$1" --project="$project" \
    --format='value(name.basename(),state)') || return 1
  read -r id status <<< "$line"
  [[ "$id" =~ ^[1-9][0-9]*$ && "$status" == ENABLED ]] || fail "Check the latest version of $1."
  printf '%s' "$id"
}
region=europe-west4
key_dir="$HOME/.config/tireshop"
receipt="$key_dir/backup-cloud-verified"
if [[ "$mode" == trial || "$mode" == run ]]; then
  [[ -z "${DOCKER_HOST:-}" || "$DOCKER_HOST" == unix://* ]] || fail 'Use a local Docker engine.'
  endpoint=$(docker context inspect --format '{{.Endpoints.docker.Host}}')
  [[ "$endpoint" == unix://* ]] || fail 'Use a local Docker engine.'
  docker info >/dev/null
fi
if [[ "$mode" == trial ]]; then
  cp build/backup-linux-amd64.tar.gz "$work/context.tar.gz"
  actual=$(shasum -a 256 "$work/context.tar.gz")
  [[ "${actual%% *}" == "$2" ]] || fail 'Unexpected context. Check the SHA-256 from mise run backup:prepare.'
  key="$key_dir/backup.agekey"
  [[ -s "$key" && ! -L "$key" ]] || fail 'Restore your original local age key.'
  age_version=$(mise config get --file "$PWD/mise.toml" tools.age)
  keygen=$(mise which --tool "age@$age_version" age-keygen)
  recipient=$("$keygen" -y "$key")
  [[ "$recipient" =~ ^age1[0-9a-z]+$ && ( ${#recipient} == 62 || ( "$recipient" == age1pq1* && ${#recipient} == 1959 ) ) ]] ||
    fail 'Expected a single public age recipient.'
  password_version=$(secret_version tireshop-backup-password)
  ca_version=$(secret_version tireshop-ca)
  resources=$(tf state list)
  if ! grep -Fxq google_storage_bucket.archives <<< "$resources" ||
     ! grep -Fxq google_secret_manager_secret.password <<< "$resources"; then
    fail 'Run prepare first.'
  fi
  if ! grep -Fq 'google_artifact_registry_repository.backup[0]' <<< "$resources"; then
    echo 'First trial plan: create only the backups image repository.'
    tf apply -lock-timeout=60s -var=stage=registry
  fi
  stage=trial
  case $(tf output -raw stage) in
    registry|trial) ;;
    pause) stage=pause ;;
    *) fail 'Pause an active schedule before replacing the Job.' ;;
  esac
  registry="$region-docker.pkg.dev"
  repo="$registry/$project/backups/backup"
  tag="$repo:$2"
  gcloud auth configure-docker "$registry" --quiet
  docker buildx build --pull --load --platform linux/amd64 -t "$tag" - < "$work/context.tar.gz"
  [[ $(docker image inspect --format '{{.Os}}/{{.Architecture}}' "$tag") == linux/amd64 ]] ||
    fail 'Expected linux/amd64.'
  docker push "$tag" 2>&1 | tee "$work/push.log"
  digest=$(awk '$2 == "digest:" {print $3}' "$work/push.log")
  [[ "$digest" =~ ^sha256:[a-f0-9]{64}$ ]] || fail 'Missing push digest.'
  cat > "$work/job.auto.tfvars" <<VARS
job = {
  image = "$repo@$digest"
  recipient = "$recipient"
  password = "$password_version"
  ca = "$ca_version"
}
VARS
  echo 'Review the Job, writer, two secret grants, object creation and success metric. No schedule will be enabled.'
  apply_stage "$stage"
fi

stage=$(tf output -raw stage)
case "$mode:$stage" in
  pause:schedule|pause:pause|schedule:trial|schedule:pause|schedule:schedule|trial:trial|trial:pause|run:trial|run:pause|run:schedule) ;;
  *) fail "Cannot run $mode from stage $stage." ;;
esac
job=$(tf output -json job)
fingerprint=$(printf '%s' "$job" | shasum -a 256)
if [[ "$mode" == schedule || "$mode" == pause ]]; then
  if [[ "$mode" == schedule ]]; then
    [[ -f "$receipt" && ! -L "$receipt" && $(<"$receipt") == "$fingerprint" ]] ||
      fail 'Run a successful trial or run with the current configuration before scheduling.'
  fi
  printf '{"job":%s}\n' "$job" > "$work/job.auto.tfvars.json"
  apply_stage "$mode" "${2:-}"
  echo "PASS: backup schedule stage $mode"
  exit
fi
echo 'Running one backup. Only encrypted data will be sent to Cloud Storage.'
execution=$(gcloud run jobs execute tireshop-backup --project="$project" --region="$region" \
  --wait --format='value(metadata.name)')
verify_archive "$execution"
mark=$(mktemp "$key_dir/.verified.XXXXXXXX")
printf '%s\n' "$fingerprint" > "$mark"
mv -f "$mark" "$receipt"
