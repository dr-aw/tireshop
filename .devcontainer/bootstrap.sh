#!/usr/bin/env bash
set -euo pipefail

cd /workspace
rm -f /tmp/tireshop-bootstrap-ready
test -f mise.toml
test -f mise.lock
test -f mise.agent.lock
export MISE_ENV=agent

# This entrypoint is for this trusted project. It never regenerates the lockfile.
mise trust /workspace/mise.toml
mise trust /workspace/mise.agent.toml
mise install --locked
mise reshim
git config --local core.hooksPath .githooks
mise exec -- codex --version

mise exec -- bun run --bun gemini --version
mise exec -- claude --version
chmod 700 /home/vscode/.codex /home/vscode/.t3 /home/vscode/.gemini /home/vscode/.claude

proxy_key_file=/run/secrets/MY_CLI_LLM_PROXY_API_KEY
proxy_url_file=/run/secrets/MY_CLI_LLM_PROXY_URL
proxy_codex_dir=/home/vscode/.codex_proxy
chmod 700 "$proxy_codex_dir"
proxy_config_tmp=$(mktemp "$proxy_codex_dir/.config.toml.XXXXXX")
trap 'rm -f -- "$proxy_config_tmp"' EXIT

# Strip the file's trailing newline and quote both values for TOML.
if ! jq -nr --rawfile url "$proxy_url_file" --rawfile key "$proxy_key_file" '
  ($url | sub("[\r\n]+$"; "")) as $base_url
  | ($key | sub("[\r\n]+$"; "")) as $api_key
  | if ($base_url | test("^https?://[^[:space:][:cntrl:]]+$") | not) then
      error("proxy_url must contain an HTTP(S) base URL")
    elif ($api_key == "" or ($api_key | test("[[:space:][:cntrl:]]"))) then
      error("proxy_api_key must contain a non-empty key without whitespace")
    else
      "model_provider = \"proxy\"",
      "",
      "[model_providers.proxy]",
      "name = \"Codex Proxy\"",
      "wire_api = \"responses\"",
      "base_url = \($base_url | @json)",
      "experimental_bearer_token = \($api_key | @json)"
    end
' >"$proxy_config_tmp"; then
  echo 'tireshop: could not generate Codex proxy config from Compose secrets' >&2
  exit 1
fi
mv -fT -- "$proxy_config_tmp" "$proxy_codex_dir/config.toml"
trap - EXIT

touch /tmp/tireshop-bootstrap-ready
echo 'tireshop: bootstrap complete'
exec "$@"
