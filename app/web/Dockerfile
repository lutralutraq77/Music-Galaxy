# Builds Music Galaxy as a web page. In this folder: docker compose up -d --build
FROM rust:1-alpine AS build
COPY engine /build/engine
COPY server /build/server
COPY app/core /build/app/core
COPY app/web /build/app/web
RUN cargo build --release --locked --manifest-path /build/app/web/Cargo.toml
RUN mkdir /data

# Nothing but the program, the certificates that prove a site is YouTube's, the screens and the map, and a place for its data
FROM scratch
COPY --from=build /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/
COPY --from=build /build/app/web/target/release/galaxy-web /usr/local/bin/
COPY app/ui /files/ui
COPY mockup/map /files/map
COPY --from=build --chown=10001:10001 --chmod=700 /data /data
ENV LISTEN_ALL=1
USER 10001:10001
VOLUME /data
EXPOSE 7412
HEALTHCHECK --interval=60s --timeout=5s --start-period=10s --start-interval=1s CMD ["/usr/local/bin/galaxy-web", "health"]
ENTRYPOINT ["/usr/local/bin/galaxy-web"]
