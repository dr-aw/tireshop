#!/usr/bin/env bash
# Run the APIs and frontend for local development. Each API
# still has its own entry point, port, restricted DB login and lifecycle.
set -euo pipefail
cd "$(dirname "$0")/.."
# This task serves local HTTP only. Independently started APIs default to Secure.
export ADMIN_LOCAL_HTTP=1
export EXCHANGE_TOKEN_FILE=${EXCHANGE_TOKEN_FILE:-/run/secrets/exchange_token}
secret_files=(
  "${CATALOG_PASSWORD_FILE:-/run/secrets/catalog_password}"
  "${REQUESTS_PASSWORD_FILE:-/run/secrets/requests_password}"
  "${EXCHANGE_PASSWORD_FILE:-/run/secrets/exchange_password}"
  "$EXCHANGE_TOKEN_FILE"
)
missing=false
for file in "${secret_files[@]}"; do
  if [[ ! -f "$file" || ! -r "$file" || ! -s "$file" ]]; then
    printf 'Недоступен secret-файл: %s\n' "$file" >&2
    missing=true
  fi
done
if [[ "$missing" == true ]]; then
  echo 'На хосте из корня проекта: bash scripts/create-runtime-secrets.sh' >&2
  echo 'В VS Code: Dev Containers: Rebuild Container. Затем в контейнере:' >&2
  echo 'mise run db:bootstrap && mise run db:migrate && mise run db:runtime && mise run dev' >&2
  exit 1
fi
mkdir -p build
mise exec -- go build -o build/catalog ./cmd/catalog
mise exec -- go build -o build/requests ./cmd/requests
mise exec -- go build -o build/exchange ./cmd/exchange
pids=()
cleanup() {
  trap - EXIT
  if ((${#pids[@]})); then
    kill "${pids[@]}" 2>/dev/null || true
    wait "${pids[@]}" 2>/dev/null || true
  fi
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
./build/catalog &
pids+=("$!")
./build/requests &
pids+=("$!")
./build/exchange &
pids+=("$!")
# Fail before opening the UI if any service cannot start with its own login.
ready=false
services=(catalog requests exchange)
for attempt in {1..50}; do
  for index in "${!pids[@]}"; do
    if ! kill -0 "${pids[index]}" 2>/dev/null; then
      echo "Сервис ${services[index]} завершился при запуске. Проверьте сообщение выше." >&2
      exit 1
    fi
  done
  if curl -fsS http://127.0.0.1:8081/readyz >/dev/null 2>&1 && curl -fsS http://127.0.0.1:8082/readyz >/dev/null 2>&1 && curl -fsS http://127.0.0.1:8083/readyz >/dev/null 2>&1; then
    ready=true
    break
  fi
  sleep 0.2
done
if [[ "$ready" != true ]]; then echo 'API readiness timed out.' >&2; exit 1; fi
vite_dir=$(mise where npm:vite)
bun "$vite_dir/node_modules/vite/bin/vite.js" frontend --host 0.0.0.0 --port 5173 --strictPort &
pids+=("$!")
wait -n "${pids[@]}"
