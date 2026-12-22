#!/usr/bin/env bash
# Called by scripts/test-db.sh against its fresh synthetic database.
set -euo pipefail
umask 077
source scripts/local-db-env.sh
[[ "$PGDATABASE" == tireshop_test_* ]]
work=$(mktemp -d)
target="tireshop_test_$(od -An -N8 -tx1 /dev/urandom | tr -d ' \n')"
created=false
cleanup() {
  rm -rf "$work"
  if [[ "$created" == true ]]; then dropdb "$target"; fi
}
trap cleanup EXIT
bash scripts/db-migrate.sh
psql -Xqw -v ON_ERROR_STOP=1 <<'SQL'
WITH order_row AS (
  INSERT INTO requests.requests (customer_name,phone,total_rub)
  VALUES ('synthetic','+79990000000',900) RETURNING request_id
)
INSERT INTO requests.request_items (request_id,product_id,name,quantity,unit_price_rub,total_rub)
SELECT request_id,gen_random_uuid(),'synthetic',3,300,900 FROM order_row;
INSERT INTO exchange.imports (actor, workbook)
SELECT 'synthetic', decode(string_agg(md5(i::text), '' ORDER BY i), 'hex')
FROM generate_series(1,65536) AS i;
SQL
export ROLE_PREFIX="$PGDATABASE" SUMMARY_SQL
SUMMARY_SQL=$(<deploy/backup/summary.sql)
age-keygen -o "$work/key" 2>/dev/null
recipient=$(age-keygen -y "$work/key")
bash deploy/backup/snapshot.sh | age -r "$recipient" -o "$work/dump.age"
createdb "$target"
created=true
age -d -i "$work/key" "$work/dump.age" | PGDATABASE="$target" bash deploy/backup/restore.sh
[[ $(psql -XAtw -d "$target" -c 'SELECT count(*) FROM requests.requests WHERE total_rub=900') == 1 ]]
[[ $(psql -XAtw -d "$target" -c 'SELECT octet_length(workbook) FROM exchange.imports') == 1048576 ]]
echo 'PASS: synthetic PostgreSQL backup and restore'

# A second restore into an occupied database must not expose the failing SQL.
code=0
age -d -i "$work/key" "$work/dump.age" |
  PGDATABASE="$target" bash deploy/backup/restore.sh >"$work/output" 2>&1 || code=$?
[[ $code == 47 && $(<"$work/output") == "phase=schema reason=already-exists" ]]
code=0
{ printf 'tireshop-v1|1|2|3|4|5|6|7|8|9\n'; pg_dump -w -Fc -t catalog.products; } |
  PGDATABASE="$target" KNOWN_TABLES=catalog.products bash deploy/backup/restore.sh >"$work/output" 2>&1 || code=$?
pattern='^phase=table reason=already-exists table=catalog\.products SQLSTATE=42P07 source=[a-z_]+\.c:[0-9]+$'
[[ $code == 47 && $(<"$work/output") =~ $pattern ]]
echo 'PASS: table error reports only a known object, SQLSTATE and PostgreSQL source location'
code=0
printf 'tireshop-v1|1|2|3|4|5|6|7|8|9\nPGDMP' |
  PGDATABASE="$target" bash deploy/backup/restore.sh >"$work/output" 2>&1 || code=$?
[[ $code == 47 && $(<"$work/output") == "phase=archive reason=short-read" ]]
code=0
bash deploy/backup/restore.sh <<< 'invalid' || code=$?
[[ $code == 46 ]]
echo 'PASS: invalid header and pg_restore errors have distinct codes and do not print data'

# Check failure propagation through both the encryption stream and psql's shell.
age-keygen -o "$work/wrong" 2>/dev/null
if age -d -i "$work/wrong" "$work/dump.age" >/dev/null 2>&1; then exit 1; fi
head -c 500 "$work/dump.age" > "$work/broken.age"
if age -d -i "$work/key" "$work/broken.age" >/dev/null 2>&1; then exit 1; fi
sed 's/pg_dump -w/pg_dump --synthetic-failure/' deploy/backup/snapshot.sh > "$work/fail.sh"
if bash "$work/fail.sh" >/dev/null 2>"$work/error"; then exit 1; fi
grep -q synthetic-failure "$work/error"
echo 'PASS: wrong key, broken archive and interrupted pg_dump rejected'
