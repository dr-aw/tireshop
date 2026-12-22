#!/usr/bin/env bash
# Never evaluate header contents or print rows from the restored database.
set -euo pipefail
IFS= read -r expected || exit 45
[[ "$expected" =~ ^tireshop-v1(\|[0-9]+){9}$ ]] || exit 46
# pg_restore can include row contents in errors. Only return a category.
LC_ALL=C pg_restore -w --single-transaction -d "$PGDATABASE" 2>&1 | awk '
  /role ".*" does not exist/ { code=48 }
  /No space left on device|out of memory|out of shared memory/ { code=49 }
  /violates .* constraint|duplicate key value/ { code=50 }
  END { exit code+0 }
' || {
  code=$?
  case "$code" in
    48|49|50) exit "$code" ;;
    *) exit 47 ;;
  esac
}
actual=$(psql -XqAtw -v ON_ERROR_STOP=1 -c "$SUMMARY_SQL") || exit 51
[[ "$actual" == "$expected" ]] || exit 52
allowed=$(psql -XqAtw -v ON_ERROR_STOP=1 -v prefix="$ROLE_PREFIX" <<'SQL'
SELECT has_table_privilege(:'prefix'||'_catalog','catalog.products','UPDATE')
   AND has_table_privilege(:'prefix'||'_requests','requests.requests','INSERT')
   AND has_table_privilege(:'prefix'||'_requests','catalog.request_products_v1','SELECT')
   AND has_table_privilege(:'prefix'||'_exchange','exchange.imports','UPDATE')
   AND NOT has_table_privilege(:'prefix'||'_catalog','requests.requests','SELECT')
   AND NOT has_table_privilege(:'prefix'||'_requests','catalog.products','UPDATE')
   AND NOT has_table_privilege(:'prefix'||'_exchange','requests.requests','SELECT');
SQL
) || exit 53
[[ "$allowed" == t ]] || exit 54
IFS='|' read -r _ catalog requests exchange _ <<< "$actual"
printf 'catalog=%s requests=%s exchange=%s\n' "$catalog" "$requests" "$exchange"
