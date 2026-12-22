#!/usr/bin/env bash
# GitHub's Linux runner or the owner's host. Both containers have no network.
set -euo pipefail
cd "$(dirname "$0")/../.."
container=(docker run --rm -i --user postgres --read-only --cap-drop ALL
  --network none --tmpfs "/tmp:rw,nosuid,nodev,mode=1777,size=256m" --security-opt no-new-privileges
  --log-driver none --entrypoint /bin/bash --env ROLE_PREFIX=defaultdb
  --env "SUMMARY_SQL=$(<deploy/backup/summary.sql)" postgres:18.7 -c)
fixture=$(cat <<'SCRIPT'
psql -Xqw -v ON_ERROR_STOP=1 <<'SQL'
CREATE SCHEMA catalog AUTHORIZATION defaultdb_migrator;
CREATE SCHEMA requests AUTHORIZATION defaultdb_migrator;
CREATE SCHEMA exchange AUTHORIZATION defaultdb_migrator;
SET ROLE defaultdb_migrator;
CREATE TABLE catalog.goose_db_version AS SELECT 1 AS version_id, true AS is_applied;
CREATE TABLE requests.goose_db_version AS SELECT 2 AS version_id, true AS is_applied;
CREATE TABLE exchange.goose_db_version AS SELECT 3 AS version_id, true AS is_applied;
CREATE TABLE catalog.products AS SELECT 1 AS id;
-- A pre-18.7 pg_dump can emit this reserved option against newer servers.
ALTER TABLE ONLY catalog.products ALTER COLUMN id SET (pg_attver=123);
CREATE VIEW catalog.request_products_v1 AS SELECT * FROM catalog.products;
CREATE TABLE requests.requests AS SELECT 900 AS total_rub;
CREATE TABLE requests.request_items AS SELECT 900 AS total_rub;
CREATE TABLE exchange.imports AS SELECT 1 AS id;
GRANT UPDATE ON catalog.products TO defaultdb_catalog;
GRANT SELECT ON catalog.request_products_v1 TO defaultdb_requests;
GRANT INSERT ON requests.requests TO defaultdb_requests;
GRANT UPDATE ON exchange.imports TO defaultdb_exchange;
GRANT USAGE ON SCHEMA catalog, requests, exchange TO defaultdb_backup;
GRANT SELECT ON ALL TABLES IN SCHEMA catalog, requests, exchange TO defaultdb_backup;
SQL
SCRIPT
)
source_script="$(cat deploy/backup/cluster.sh)
$fixture
$(cat deploy/backup/snapshot.sh)"
result=$("${container[@]}" "$source_script" </dev/null |
  "${container[@]}" "$(cat deploy/backup/{cluster,restore}.sh)") || {
  status=$?
  echo "FAIL: isolated PostgreSQL 18 container test (exit $status)" >&2
  exit "$status"
}
[[ "$result" == 'catalog=1 requests=2 exchange=3' ]]
echo 'PASS: isolated PostgreSQL 18 container restore'
