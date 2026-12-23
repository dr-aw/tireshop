#!/usr/bin/env bash
# No network, real CLI profile or tokens.
set -euo pipefail
root=$(cd "$(dirname "$0")/../../../.." && pwd)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
mkdir -p "$tmp"/{bin,home,deploy/yandex/access,deploy/environments}
cp "$root/deploy/yandex/access/cloud-shell.sh" "$tmp/deploy/yandex/access"
cd "$tmp"
touch mise.toml mise.lock
echo '{"gateway_default":"https://gggggggggggggggggggg.example.apigw.yandexcloud.net"}' > deploy/environments/services.json
cat > bin/mise <<'SH'
#!/usr/bin/env bash
case "$*" in
  'trust '*|'install --locked terraform') ;;
  'which terraform') echo "$bin/terraform" ;;
  *) exit 1 ;;
esac
SH
cat > bin/yc <<'SH'
#!/usr/bin/env bash
case "$*" in
  'serverless api-gateway get --id gggggggggggggggggggg --format json') echo '{"folder_id":"abcdefghijklmnopqrst"}' ;;
  'iam create-token') echo synthetic-only ;;
  'iam service-account get --id aaaaaaaaaaaaaaaaaaaa --format json') echo '{"name":"tireshop-gateway-checker","folder_id":"abcdefghijklmnopqrst"}' ;;
  'iam service-account get --id ssssssssssssssssssss --format json') echo '{"name":"tireshop-gateway-reader","folder_id":"abcdefghijklmnopqrst"}' ;;
  *) exit 1 ;;
esac
SH
cat > bin/terraform <<'SH'
#!/usr/bin/env bash
set -eu
echo "$*" >> "$log"
[[ $TF_VAR_gateway_folder_id == abcdefghijklmnopqrst ]]
[[ $TF_VAR_github_subject == repo:dr-aw/tireshop:ref:refs/heads/main ]]
[[ $TF_VAR_gateway_origin == https://gggggggggggggggggggg.example.apigw.yandexcloud.net ]]
if [[ $1 == init ]]; then
  [[ $* == "init -input=false -lockfile=readonly -backend-config=path=$HOME/tireshop-yandex-access/terraform.tfstate" ]]
  exit
fi
[[ $YC_TOKEN == synthetic-only ]]
case "$*" in
  apply|'apply -refresh-only'|'import -input=false '*) ;;
  'state list') echo yandex_iam_service_account.checker ;;
  'plan -input=false -detailed-exitcode') exit "${plan_status:-0}" ;;
  'output -raw checker_id') echo aaaaaaaaaaaaaaaaaaaa ;;
  *) exit 1 ;;
esac
SH
chmod +x bin/*
export bin="$tmp/bin" log="$tmp/calls" HOME="$tmp/home" PATH="$tmp/bin:$PATH"
run_setup() {
  : > "$log"
  bash deploy/yandex/access/cloud-shell.sh 'repo:dr-aw/tireshop:ref:refs/heads/main' "$@" > "$tmp/output"
}
run_setup
grep -Fxq apply "$log"
grep -Fxq 'YC_GATEWAY_CHECKER_ID=aaaaaaaaaaaaaaaaaaaa' "$tmp/output"
if grep -q synthetic-only "$tmp/output" "$log"; then exit 1; fi
if plan_status=2 run_setup; then exit 1; fi
if grep -q YC_GATEWAY_CHECKER_ID "$tmp/output"; then exit 1; fi
run_setup aaaaaaaaaaaaaaaaaaaa ffffffffffffffffffff cccccccccccccccccccc
[[ $(grep -c '^import ' "$log") == 3 ]]
grep -Fxq 'import -input=false yandex_api_gateway_iam_member.checker gggggggggggggggggggg,api-gateway.viewer,serviceAccount:aaaaaaaaaaaaaaaaaaaa' "$log"
grep -Fxq 'apply -refresh-only' "$log"
if grep -Fxq apply "$log"; then exit 1; fi
if run_setup ssssssssssssssssssss ffffffffffffffffffff cccccccccccccccccccc; then exit 1; fi
if grep -Eq '^(apply|import)' "$log"; then exit 1; fi
echo 'PASS: separate Gateway access state, synthetic setup, drift and read-only recovery'
