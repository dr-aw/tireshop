#!/usr/bin/env bash
# Standalone binaries, generated storefront and a fresh database per run.
set -euo pipefail
cd "$(dirname "$0")/.."
umask 077
export PGDATABASE="tireshop_test_$(od -An -N8 -tx1 /dev/urandom | tr -d ' \n')"
source scripts/local-db-env.sh
stage=$(mktemp -d)
created=false
pids=()
cleanup() {
  local status=$?
  trap - EXIT
  for pid in "${pids[@]}"; do kill "$pid" 2>/dev/null || true; done
  for pid in "${pids[@]}"; do wait "$pid" || true; done
  rm -rf "$stage"
  if [[ "$created" == true ]]; then
    dropdb "$PGDATABASE"
    psql -X -q -d postgres -v ON_ERROR_STOP=1 -v db="$PGDATABASE" <<'SQL'
SELECT format('DROP ROLE IF EXISTS %I', :'db' || suffix)
FROM (VALUES ('_catalog_login'),('_requests_login'),('_exchange_login'),
             ('_catalog'),('_requests'),('_exchange'),('_migrator')) AS roles(suffix)
\gexec
SQL
  fi
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

createdb "$PGDATABASE"
created=true
bash scripts/db-bootstrap.sh
bash scripts/db-migrate.sh
bash scripts/create-runtime-secrets.sh "$stage"
STAGING_SECRETS="$stage" bash scripts/db-runtime.sh
openssl rand -hex 24 > "$stage/admin"
bash scripts/admin-user.sh smoke "$stage/admin"
psql -X -q -v ON_ERROR_STOP=1 -v role="${PGDATABASE}_catalog" <<'SQL'
SET ROLE :"role";
WITH fixture AS (
  INSERT INTO catalog.products(product_id,sku,name,kind,unit_price_rub,stock)
  VALUES ('11111111-1111-4111-8111-111111111111','STAGE-1','Staging tyre','tyre',18000,8)
  RETURNING product_id
)
INSERT INTO catalog.tyre_specs(product_id,size,tread_percent)
SELECT product_id,'315/70R22.5',80 FROM fixture;
SQL

port=$((18000 + RANDOM % 12000))
origin="http://127.0.0.1:$port"
# Keep the administrative database password out of all serving processes.
runtime=(env -i "PATH=$PATH" "HOME=$HOME" "PGDATABASE=$PGDATABASE"
  "APP_ORIGINS=$origin" ADMIN_LOCAL_HTTP=1 "EXCHANGE_TOKEN_FILE=$stage/exchange_token"
  "ADMIN_SESSION_URL=http://127.0.0.1:$((port+2))/api/admin/session"
  "EXCHANGE_CATALOG_URL=http://127.0.0.1:$((port+1))")
services=(catalog requests exchange)
for index in "${!services[@]}"; do
  service=${services[$index]}
  address="127.0.0.1:$((port+index+1))"
  "${runtime[@]}" "HTTP_ADDR=$address" "K_REVISION=tireshop-$service-stage" "${service^^}_PASSWORD_FILE=$stage/${service}_password" \
    "${STAGING_BIN_DIR:-build}/$service" &
  pids+=("$!")
  curl -fs --retry 10 --retry-connrefused --retry-delay 1 --max-time 3 "http://$address/ready" |
    jq -e '.status=="ready"' >/dev/null
  kill -0 "$!"
done
(
  unset PGPASSWORD PGPASSWORD_FILE SSG_SNAPSHOT_FILE SSG_PREVIOUS_PUBLICATION
  export SITE_ORIGIN="$origin" SSG_BUILD_ROOT="$stage/site"
  export SSG_CATALOG_URL="http://127.0.0.1:$((port+1))/api/products/snapshot"
  bun frontend/scripts/build.tsx
)
env -i "PATH=$PATH" "HOME=$HOME" "SSG_BUILD_ROOT=$stage/site" "PORT=$port" \
  "STAGING_PORT_BASE=$port" bun frontend/scripts/preview.ts &
pids+=("$!")
curl -fs --retry 10 --retry-connrefused --retry-delay 1 --max-time 3 "$origin/" > "$stage/index"
kill -0 "$!"
grep -q 'Staging tyre' "$stage/index"
for service in "${services[@]}"; do
  curl -fsS --max-time 5 "$origin/api/$service/revision" |
    jq -e --arg revision "tireshop-$service-stage" '.revision == $revision' >/dev/null
done
env -i "PATH=$PATH" "HOME=$HOME" bun frontend/scripts/staging-smoke.mjs "$origin" "$stage/admin"
[[ $(psql -XAt -v ON_ERROR_STOP=1 -c 'SELECT count(*) FROM requests.requests') == 1 ]]
echo 'PASS: staging APIs, storefront, idempotent checkout and XLSX export'
