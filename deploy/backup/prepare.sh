#!/usr/bin/env bash
# Cross-compile in the Linux dev container. Send only runtime files to Docker.
set -euo pipefail
cd "$(dirname "$0")/../.."
umask 077
mkdir -p build
work=$(mktemp -d build/.backup-XXXXXXXX)
trap 'rm -rf "$work"' EXIT
mkdir "$work/context"
CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -mod=readonly -trimpath -buildvcs=false -ldflags='-s -w' -o "$work/context/backup" ./cmd/backup
cp deploy/backup/{Dockerfile,export.sh,dump.sh,snapshot.sh,summary.sql} "$work/context/"
tar -C "$work/context" --sort=name --mtime=@0 --owner=0 --group=0 --numeric-owner \
  --mode='u+rwX,go+rX,go-w' -czf "$work/context.tar.gz" .
mv -fT "$work/context.tar.gz" build/backup-linux-amd64.tar.gz
sha256sum build/backup-linux-amd64.tar.gz
