#!/usr/bin/env bash
# Package only the reviewed build context. Docker and Google credentials stay on the host.
set -euo pipefail
cd "$(dirname "$0")/../.."
umask 077
mkdir -p build
work=$(mktemp -d build/.migrator-XXXXXXXX)
trap 'rm -rf "$work"' EXIT
bundle=$(bash deploy/migrator/bundle.sh "$work/context")
archive=build/migrator-linux-amd64.tar.gz
tar -C "$work/context" --sort=name --mtime=@0 --owner=0 --group=0 --numeric-owner \
  --mode='u+rwX,go+rX,go-w' -czf "$work/context.tar.gz" .
mv -fT "$work/context.tar.gz" "$archive"
printf 'Migration inputs: %s\n' "$bundle"
sha256sum "$archive"
