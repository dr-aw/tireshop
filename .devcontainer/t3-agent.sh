#!/usr/bin/env bash
set -eu

# Only recycle the managed relay if the local server works and the external
# probe explicitly reports a broken tunnel twice for the same process.
failed_relay() {
  local pid
  pid=$(pgrep -x cloudflared) || return 1
  [[ $pid =~ ^[0-9]+$ && -f $HOME/.t3/userdata/relay-clients/$pid.json ]] || return 1
  curl -fsS --max-time 3 -o /dev/null http://127.0.0.1:3773/ 2>/dev/null || return 1
  timeout 20 bun run --bun t3 connect status --json 2>/dev/null |
    jq -e '.authenticated and .linked and (.revoked == false) and
      .reachability.status == "unreachable" and
      (.reachability.cause == "no_connector" or .reachability.cause == "origin_unreachable")' \
      >/dev/null 2>&1 || return 1
  printf '%s\n' "$pid"
}

watch_relay() {
  local previous='' pid
  while sleep 60; do
    pid=$(failed_relay) || pid=''
    if [[ -n $pid && $pid == "$previous" && $(pgrep -x cloudflared) == "$pid" ]]; then
      if kill -TERM "$pid" 2>/dev/null; then
        echo 'tireshop: T3 Connect unreachable twice, restarting managed relay' >&2
        sleep 180
      fi
      pid=''
    fi
    previous=$pid
  done
}

watch_relay &
# Foreground serve prints pairing credentials to stdout.
exec bun run --bun t3 serve --host 0.0.0.0 --port 3773 >/dev/null
