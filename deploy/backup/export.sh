#!/usr/bin/env bash
# Cloud Run only. The Go parent consumes stdout and discards DB diagnostics.
set -euo pipefail
umask 077
trap 'rm -f /tmp/pgpass /tmp/ca.pem' EXIT
export SUMMARY_SQL CLOUD_BACKUP=on
SUMMARY_SQL=$(<summary.sql)
{
  cat /etc/password/value
  printf '\n'
  cat /etc/ca/value
} | {
  source ./dump.sh
  source ./snapshot.sh
}
