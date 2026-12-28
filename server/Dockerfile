# Builds the engine server. In this folder: docker compose up -d --build
FROM rust:1-alpine AS build
COPY engine /build/engine
COPY server /build/server
RUN cargo build --release --locked --manifest-path /build/server/Cargo.toml
RUN mkdir /data

# Nothing but the program, the certificates that prove a site is YouTube's, and a place for its data
FROM scratch
COPY --from=build /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/
COPY --from=build /build/server/target/release/engine-server /usr/local/bin/
COPY --from=build --chown=10001:10001 --chmod=700 /data /data
USER 10001:10001
VOLUME /data
EXPOSE 7411
HEALTHCHECK --interval=60s --timeout=5s --start-period=10s --start-interval=1s CMD ["/usr/local/bin/engine-server", "health"]
ENTRYPOINT ["/usr/local/bin/engine-server"]
