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
touch /tmp/tireshop-bootstrap-ready
echo 'tireshop: bootstrap complete'
exec "$@"
