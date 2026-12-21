FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends jq postgresql-client-15 \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --chmod=0555 goose /usr/local/bin/goose
COPY --chown=65532:65532 bundle ./bundle
COPY --chown=65532:65532 deploy/ ./deploy/
COPY --chown=65532:65532 scripts/ ./scripts/
COPY --chown=65532:65532 migrations/ ./migrations/
COPY --chown=65532:65532 .github/ ./.github/
USER 65532:65532
ENTRYPOINT ["/bin/bash", "-ec", "test \"$MIGRATION_BUNDLE\" = \"$(<bundle)\" && exec bash scripts/aiven-migrate.sh up-to"]
