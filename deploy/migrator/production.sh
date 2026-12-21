#!/usr/bin/env bash
# Owner's host only. No execution of Jobs or access to secret payloads.
set -euo pipefail
umask 077
cd "$(dirname "$0")/../.."
fail() { echo "$*" >&2; exit 1; }
mode=${1:-}
case "$mode" in
  cloud-build)
    [[ $# == 3 && $2 =~ ^[a-zA-Z0-9_-]+$ && $3 =~ ^[a-zA-Z0-9_.-]+$ ]] ||
      fail 'Usage: production.sh cloud-build CONNECTION REPOSITORY' ;;
  prepare|migrate|release|pause) [[ $# == 1 ]] || fail "Unexpected arguments for $mode." ;;
  check)
    [[ $# == 4 && $2 =~ ^[1-9][0-9]*$ && $3 =~ ^[1-9][0-9]*$ && $4 =~ ^[a-f0-9]{64}$ ]] ||
      fail 'Usage: production.sh check PASSWORD_VERSION CA_VERSION ARCHIVE_SHA256' ;;
  *) fail 'Usage: production.sh prepare | check PASSWORD_VERSION CA_VERSION ARCHIVE_SHA256 | migrate | release | cloud-build CONNECTION REPOSITORY | pause' ;;
esac

project=tireshop-513806
region=europe-west4
work=$(mktemp -d)
cleanup() {
  if [[ -f "$work/errored.tfstate" ]]; then
    echo "Terraform could not save state. Recover it from $work/errored.tfstate before retrying." >&2
  else
    rm -rf "$work"
  fi
}
trap cleanup EXIT
# Keep the backend configuration and any state recovery files off the shared checkout.
unset TF_DATA_DIR TF_CLI_ARGS TF_CLI_ARGS_apply TF_CLI_ARGS_init TF_CLI_ARGS_output
export TF_WORKSPACE=default MISE_EXEC_AUTO_INSTALL=false
cp deploy/migrator/{main.tf,cloud-build.tf,promote.mjs,.terraform.lock.hcl} "$work/"
mise install --locked terraform
tf() { mise exec -- terraform -chdir="$work" "$@"; }
number=$(gcloud projects describe "$project" --format='value(projectNumber)')
[[ "$number" =~ ^[1-9][0-9]*$ ]] || fail 'Cannot identify the project.'
bucket="gs://tireshop-migrator-$number"
echo "Project: $project, state: $bucket, mode: $mode"
describe_bucket() {
  gcloud storage buckets describe "$bucket" --project="$project" --raw \
    --format='value(projectNumber,iamConfiguration.uniformBucketLevelAccess.enabled,iamConfiguration.publicAccessPrevention,versioning.enabled)'
}
if ! metadata=$(describe_bucket 2>/dev/null); then
  [[ "$mode" == prepare ]] || fail 'Missing migrator state bucket or insufficient access.'
  gcloud storage buckets create "$bucket" --project="$project" --location="$region" \
    --uniform-bucket-level-access --public-access-prevention
  gcloud storage buckets update "$bucket" --project="$project" --versioning
  metadata=$(describe_bucket)
fi
read -r owner uniform prevention versioned <<< "$metadata"
[[ "$owner" == "$number" && "$uniform" =~ ^[Tt]rue$ && "$prevention" == enforced && "$versioned" =~ ^[Tt]rue$ ]] ||
  fail 'Check bucket ownership, uniform access, public access prevention and versioning.'
tf init -input=false -lockfile=readonly -backend-config="bucket=${bucket#gs://}"

enabled() {
  local state
  state=$(gcloud secrets versions describe "$2" --secret="$1" --project="$project" --format='value(state)')
  [[ "$state" == ENABLED ]] || fail "Version $2 of $1 is not enabled."
}
extra=()
case "$mode" in
  check)
    # Keep the existing triggers, disabled, across manual rotations.
    if [[ $(tf output -raw mode) != prepare ]]; then
      tf output -json inputs > "$work/inputs.auto.tfvars.json"
    fi
    extra=(-var-file=approved.tfvars -var=pause_builds=true)
    enabled tireshop-migration-password "$2"
    enabled tireshop-ca "$3"
    cp build/migrator-linux-amd64.tar.gz "$work/context.tar.gz"
    archive="$work/context.tar.gz"
    if command -v sha256sum >/dev/null; then
      actual=$(sha256sum "$archive")
    else
      actual=$(shasum -a 256 "$archive")
    fi
    [[ "${actual%% *}" == "$4" ]] || fail 'Unexpected archive. Verify the reviewed migrator:prepare output.'
    bundle=$(tar -xOzf "$archive" ./bundle)
    [[ "$bundle" =~ ^[a-f0-9]{64}$ ]] || fail 'Invalid bundle.'
    registry="$region-docker.pkg.dev"
    repo="$registry/$project/migrations/migrator"
    gcloud auth configure-docker "$registry" --quiet
    docker buildx build --pull --load --platform linux/amd64 -t "$repo:$bundle" \
      -f deploy/migrator/Dockerfile - < "$archive"
    [[ $(docker image inspect --format '{{.Os}}/{{.Architecture}}' "$repo:$bundle") == linux/amd64 ]] ||
      fail 'Expected linux/amd64.'
    docker push "$repo:$bundle" 2>&1 | tee "$work/push.log"
    digest=$(awk '$2 == "digest:" {print $3}' "$work/push.log")
    [[ "$digest" =~ ^sha256:[a-f0-9]{64}$ ]] || fail 'Missing push digest.'
    cat > "$work/approved.tfvars" <<VARS
image = "$repo@$digest"
bundle = "$bundle"
versions = { password = "$2", ca = "$3" }
VARS
    ;;
  cloud-build|pause)
    [[ $(tf output -raw mode) == release ]] || fail 'Complete the owner release before managing Cloud Build.'
    tf output -json inputs > "$work/inputs.auto.tfvars.json"
    if [[ "$mode" == cloud-build ]]; then
      uri=$(gcloud builds repositories describe "$3" --connection="$2" --region="$region" \
        --project="$project" --format='value(remoteUri)')
      [[ "${uri%.git}" == https://github.com/dr-aw/tireshop ]] || fail 'Unexpected GitHub repository.'
      repo="projects/$project/locations/$region/connections/$2/repositories/$3"
      extra=("-var=cloud_build_repository=$repo" -var=pause_builds=false)
    else
      extra=(-var=pause_builds=true)
    fi
    mode=release
    ;;
  migrate|release)
    previous=$(tf output -raw mode)
    case "$previous:$mode" in
      check:migrate|migrate:migrate|migrate:release|release:release) ;;
      *) fail "Cannot transition from $previous to $mode." ;;
    esac
    tf output -json inputs > "$work/inputs.auto.tfvars.json"
    ;;
esac

# Terraform shows its plan and asks the owner before applying it.
tf apply -lock-timeout=60s -var="mode=$mode" ${extra[@]+"${extra[@]}"}
echo "Terraform completed ($mode). No Cloud Run execution was requested."
