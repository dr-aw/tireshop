#!/usr/bin/env bash
# Never evaluate header contents or print rows from the restored database.
set -euo pipefail
IFS= read -r expected || exit 45
[[ "$expected" =~ ^tireshop-v1(\|[0-9]+){9}$ ]] || exit 46
# Use a seekable file in the restore container tmpfs.
umask 077
archive=$(mktemp)
trap 'rm -f "$archive"' EXIT
cat > "$archive" || exit 49
# Never forward PostgreSQL messages, SQL or COPY input. Emit only fixed labels.
export LC_ALL=C
diagnostic=$(pg_restore -vw --single-transaction --no-tablespaces -d "$PGDATABASE" "$archive" 2>&1 | awk '
  BEGIN { phase="archive"; reason="unknown"; code=47; split(ENVIRON["KNOWN_TABLES"], names, "\n") }
  /^pg_restore: connecting/ { phase="connect" }
  /^pg_restore: executing/ { phase="settings" }
  /^pg_restore: creating/ { phase="schema" }
  /^pg_restore: creating TABLE "/ {
    name=$4
    gsub(/"/, "", name)
    table=""
    for (i in names) if (name == names[i]) table=" table=" names[i]
  }
  /^pg_restore: processing data/ { phase="data" }
  /^pg_restore: setting owner/ { phase="owner" }
  /^pg_restore: from TOC entry / {
    if (/ TABLE DATA /) phase="data"
    else if (/ ACL /) phase="grants"
    else if (/ CONSTRAINT /) phase="constraint"
    else if (/ INDEX /) phase="index"
    else if (/ FUNCTION /) phase="function"
    else if (/ SEQUENCE /) phase="sequence"
    else if (/ TABLE /) phase="table"
    else if (/ VIEW /) phase="view"
  }
  /^pg_restore: error:/ && !seen {
    seen=1
    if (/role ".*" does not exist/) { reason="missing-role"; code=48 }
    else if (/No space left on device|out of memory|out of shared memory/) { reason="storage"; code=49 }
    else if (/violates .* constraint|duplicate key value/) { reason="constraint"; code=50 }
    else if (/already exists/) reason="already-exists"
    else if (/collation/) reason="collation"
    else if (/permission denied|must be owner|must be superuser/) reason="permission"
    else if (/does not exist|not found/) reason="missing-object"
    else if (/unrecognized parameter "pg_attver"/) reason="legacy-pg-attver"
    else if (/unrecognized parameter/) reason="unknown-option"
    else if (/unrecognized configuration parameter/) reason="unknown-setting"
    else if (/invalid byte sequence|character.*encoding/) reason="encoding"
    else if (/invalid input syntax|invalid value/) reason="invalid-value"
    else if (/could not read|end of file|unexpected EOF/) reason="short-read"
    else if (/compress|inflate/) reason="compression"
    else if (/unsupported version|valid archive|file header|magic string/) reason="format"
    else if (/connection|server closed/) reason="connection"
    else if (/COPY/) reason="copy"
    else if (/could not execute query/) reason="sql"
    print "phase=" phase " reason=" reason (phase=="table" ? table : "")
  }
  END { if (seen) exit code }
') || {
  code=$?
  if [[ "$diagnostic" == "phase=table "* ]]; then
    # pg_restore omits SQLSTATE. Replay only the DDL in a rolled-back
    # transaction and extract the PostgreSQL code and source file, never SQL.
    location=$(pg_restore --section=pre-data --no-tablespaces -f - "$archive" 2>/dev/null |
      psql -Xqw -v ON_ERROR_STOP=1 -v VERBOSITY=verbose -v SHOW_CONTEXT=never \
        -c BEGIN -f - -c ROLLBACK 2>&1 >/dev/null | awk '
        /^psql:<stdin>:[0-9]+: ERROR:  [A-Z0-9]+:/ && length($3)==6 && !state {
          state=substr($3,1,5); printf " SQLSTATE=%s", state
        }
        /^LOCATION: / && state && !source && $NF ~ /^[a-zA-Z0-9_]+\.c:[0-9]+$/ {
          source=$NF; printf " source=%s", source
        }
      ' || true)
    diagnostic+="$location"
  fi
  printf '%s\n' "$diagnostic"
  case "$code" in
    48|49|50) exit "$code" ;;
    *) exit 47 ;;
  esac
}
rm -f "$archive"
trap - EXIT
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
