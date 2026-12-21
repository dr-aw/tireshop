FROM debian:bookworm-slim@sha256:8fc23199a66929a35c183c2592c022cd5a99f07fd512fc0e1b9cee4b7329fe2c AS runtime
RUN apt-get update && apt-get install -y --no-install-recommends jq postgresql-client-15 \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY goose /usr/local/bin/goose
COPY --chown=65532:65532 deploy/migrator/ ./deploy/migrator/
COPY --chown=65532:65532 scripts/ ./scripts/
COPY --chown=65532:65532 .github/ ./.github/
USER 65532:65532
ENTRYPOINT ["/bin/bash", "-ec", "test \"$MIGRATION_BUNDLE\" = \"$(<bundle)\" && exec bash scripts/aiven-migrate.sh up-to"]

FROM runtime
COPY --chown=65532:65532 bundle ./bundle
COPY --chown=65532:65532 deploy/environments/ ./deploy/environments/
COPY --chown=65532:65532 migrations/ ./migrations/
