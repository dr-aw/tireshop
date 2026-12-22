# Only the allowlisted linux/amd64 context from prepare.sh reaches Docker.
FROM gcr.io/distroless/static-debian12:nonroot@sha256:afa5c872c891853ca7fcf1f12c3edb23f7eeef36189728842dd51042ff57f7ab AS trust
FROM postgres:18.7-bookworm@sha256:d010eedf02d9fddccef1645e12d6ea4154b2b412606e130bc2149740613fcbc0
WORKDIR /app
# Keep the HTTPS trust store for GCS separate from the mounted Aiven CA.
COPY --from=trust /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
COPY --chmod=0555 backup /app/backup
COPY --chmod=0444 dump.sh snapshot.sh summary.sql export.sh /app/
USER postgres
ENTRYPOINT ["/app/backup"]
