#!/usr/bin/env bash
# Never evaluate header contents or print rows from the restored database.
set -euo pipefail
IFS= read -r expected
[[ "$expected" =~ ^tireshop-v1(\|[0-9]+){9}$ ]]
pg_restore -w --single-transaction -d "$PGDATABASE"
actual=$(psql -XqAtw -v ON_ERROR_STOP=1 -c "$SUMMARY_SQL")
[[ "$actual" == "$expected" ]]
allowed=$(psql -XqAtw -v ON_ERROR_STOP=1 -v prefix="$ROLE_PREFIX" <<'SQL'
SELECT has_table_privilege(:'prefix'||'_catalog','catalog.products','UPDATE')
   AND has_table_privilege(:'prefix'||'_requests','requests.requests','INSERT')
   AND has_table_privilege(:'prefix'||'_requests','catalog.request_products_v1','SELECT')
   AND has_table_privilege(:'prefix'||'_exchange','exchange.imports','UPDATE')
   AND NOT has_table_privilege(:'prefix'||'_catalog','requests.requests','SELECT')
   AND NOT has_table_privilege(:'prefix'||'_requests','catalog.products','UPDATE')
   AND NOT has_table_privilege(:'prefix'||'_exchange','requests.requests','SELECT');
SQL
)
[[ "$allowed" == t ]]
IFS='|' read -r _ catalog requests exchange _ <<< "$actual"
printf 'catalog=%s requests=%s exchange=%s\n' "$catalog" "$requests" "$exchange"
