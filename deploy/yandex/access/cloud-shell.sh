#!/usr/bin/env bash
# Owner only. Run in Yandex Cloud Shell from the exact commit selected by setup.
set +x
set -euo pipefail
umask 077
cd "$(dirname "$0")/../../.."
[[ $# == 1 || $# == 4 ]] || { echo "Expected subject [account_id federation_id credential_id]" >&2; exit 1; }
export TF_VAR_github_subject=$1
shift
for id in "$@"; do [[ $id =~ ^[a-z0-9]{20}$ ]] || exit 1; done
for tool in yc curl jq sha256sum; do command -v "$tool" >/dev/null || { echo "Missing $tool" >&2; exit 1; }; done

# Keep the local state outside the disposable source and plugin directories.
state_dir="$HOME/tireshop-yandex-access"
mkdir -p "$state_dir"
chmod 700 "$state_dir"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
unset TF_LOG TF_LOG_PATH TF_CLI_ARGS TF_CLI_ARGS_apply TF_CLI_ARGS_plan TF_WORKSPACE
unset TF_LOG_CORE TF_LOG_PROVIDER
export TF_DATA_DIR="$work/data" TF_CLI_CONFIG_FILE="$work/terraform.rc"
cat > "$TF_CLI_CONFIG_FILE" <<'HCL'
provider_installation {
  network_mirror {
    url = "https://terraform-mirror.yandexcloud.net/"
    include = ["registry.terraform.io/yandex-cloud/yandex"]
  }
}
HCL

if ! command -v mise >/dev/null; then
  version=$(sed -n 's/^ARG MISE_VERSION=//p' .devcontainer/Dockerfile)
  [[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]
  case $(uname -m) in
    x86_64) arch=x64 ;;
    aarch64) arch=arm64 ;;
    *) echo "Unsupported Cloud Shell architecture" >&2; exit 1 ;;
  esac
  asset="mise-v$version-linux-$arch"
  digest=$(curl -qfsSL "https://api.github.com/repos/jdx/mise/releases/tags/v$version" |
    jq -er --arg name "$asset" '.assets[] | select(.name == $name) | .digest')
  [[ $digest =~ ^sha256:[0-9a-f]{64}$ ]]
  curl -qfsSL "https://github.com/jdx/mise/releases/download/v$version/$asset" -o "$work/mise"
  printf '%s  %s\n' "${digest#sha256:}" "$work/mise" | sha256sum -c -
  chmod 700 "$work/mise"
  export PATH="$work:$PATH"
fi

# Use the Yandex mirror with the original checksums. Never modify the checkout.
cp mise.toml "$work/mise.toml"
sed 's|https://releases.hashicorp.com/terraform/|https://hashicorp-releases.yandexcloud.net/terraform/|g' mise.lock > "$work/mise.lock"
(
  cd "$work"
  mise trust "$work/mise.toml"
  mise install --locked terraform
)
tf=$(cd "$work" && mise which terraform)
origin=$(jq -er '.gateway_default' deploy/environments/services.json)
[[ $origin =~ ^https://([a-z0-9]{20})[.][a-z0-9-]+[.]apigw[.]yandexcloud[.]net$ ]]
gateway=${BASH_REMATCH[1]}
folder=$(yc serverless api-gateway get --id "$gateway" --format json | jq -er '.folder_id')
[[ $folder =~ ^[a-z0-9]{20}$ ]]
export TF_VAR_gateway_folder_id="$folder" TF_VAR_gateway_origin="$origin"
cd deploy/yandex/access
"$tf" init -input=false -lockfile=readonly -backend-config="path=$state_dir/terraform.tfstate"
YC_TOKEN=$(yc iam create-token)
[[ -n $YC_TOKEN ]]
export YC_TOKEN
if [[ $# == 3 ]]; then
  # Recovery is read-only in Yandex. Only refresh outputs in the local state.
  yc iam service-account get --id "$1" --format json |
    jq -e --arg folder "$folder" '.name == "tireshop-gateway-checker" and .folder_id == $folder' >/dev/null
  existing=$("$tf" state list 2>/dev/null || true)
  import_missing() {
    if ! grep -Fxq "$1" <<<"$existing"; then
      "$tf" import -input=false "$1" "$2"
    fi
  }
  import_missing yandex_iam_service_account.checker "$1"
  import_missing yandex_iam_workload_identity_oidc_federation.github "$2"
  import_missing yandex_iam_workload_identity_federated_credential.main "$3"
  import_missing yandex_api_gateway_iam_member.checker "$gateway,api-gateway.viewer,serviceAccount:$1"
  "$tf" apply -refresh-only
else
  echo "First run: expect 4 additions, no changes or removals. Review before typing yes."
  "$tf" apply
fi
"$tf" plan -input=false -detailed-exitcode
printf 'YC_GATEWAY_CHECKER_ID=%s\n' "$("$tf" output -raw checker_id)"
