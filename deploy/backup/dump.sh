#!/usr/bin/env bash
# In the client container, stdout goes directly to the host's age process.
set -euo pipefail
umask 077
export PGHOST=pg-2f7b3aad-snorchello-5783.g.aivencloud.com PGPORT=22201
export PGDATABASE=defaultdb PGUSER=defaultdb_migration_login PGCONNECT_TIMEOUT=10
export PGSSLMODE=verify-full PGSSLROOTCERT=/tmp/ca.pem PGPASSFILE=/tmp/pgpass
export PGOPTIONS='-c default_transaction_read_only=on'
IFS= read -r password
[[ -n "$password" ]]
password=${password//\\/\\\\}
printf '%s:%s:%s:%s:%s\n' "$PGHOST" "$PGPORT" "$PGDATABASE" "$PGUSER" "${password//:/\\:}" > "$PGPASSFILE"
unset password
cat > "$PGSSLROOTCERT"
[[ -s "$PGSSLROOTCERT" ]]
