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

mise exec -- gemini --version
mise exec -- claude --version
chmod 700 /home/vscode/.codex /home/vscode/.t3 /home/vscode/.gemini /home/vscode/.claude

proxy_key_file=/run/secrets/MY_CLI_LLM_PROXY_API_KEY
if [[ -e "$proxy_key_file" ]]; then
  MY_CLI_LLM_PROXY_API_KEY=$(<"$proxy_key_file")
  if [[ -z "$MY_CLI_LLM_PROXY_API_KEY" ]]; then
    echo 'tireshop: MY_CLI_LLM_PROXY_API_KEY secret is empty' >&2
    exit 1
  fi
  export MY_CLI_LLM_PROXY_API_KEY
fi

touch /tmp/tireshop-bootstrap-ready
echo 'tireshop: bootstrap complete'
exec "$@"
