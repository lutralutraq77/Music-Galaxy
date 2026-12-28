# Builds Music Galaxy as a web page. In this folder: docker compose up -d --build
FROM rust:1-alpine AS build
COPY engine /build/engine
COPY server /build/server
COPY app/core /build/app/core
COPY app/web /build/app/web
RUN cargo build --release --locked --manifest-path /build/app/web/Cargo.toml
RUN mkdir /data /claude

# Claude Code as Anthropic gives it out, which is a program of its own. Raise the number to update it
FROM node:22-alpine AS claude-code
RUN npm install --global --omit=dev @anthropic-ai/claude-code@2.1.358 && cp -L "$(command -v claude)" /claude

# Starts Claude Code for the app. Only built with --profile claude
FROM alpine:3.22 AS claude
RUN adduser -D -u 10001 claude
COPY --from=claude-code /usr/lib/libgcc_s.so.1 /usr/lib/libstdc++.so.6 /usr/lib/
COPY --from=build /build/app/web/target/release/galaxy-web /usr/local/bin/
COPY --from=claude-code /claude /usr/local/bin/claude
USER claude
WORKDIR /home/claude
ENTRYPOINT ["/usr/local/bin/galaxy-web", "claude"]

# Nothing but the program, the certificates that prove a site is YouTube's, the screens and the map, and a place for its data
FROM scratch
COPY --from=build /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/
COPY --from=build /build/app/web/target/release/galaxy-web /usr/local/bin/
COPY app/ui /files/ui
COPY mockup/map /files/map
COPY --from=build --chown=10001:10001 --chmod=700 /data /data
COPY --from=build --chown=10001:10001 --chmod=700 /claude /claude
ENV LISTEN_ALL=1
USER 10001:10001
VOLUME /data
EXPOSE 7412
HEALTHCHECK --interval=60s --timeout=5s --start-period=10s --start-interval=1s CMD ["/usr/local/bin/galaxy-web", "health"]
ENTRYPOINT ["/usr/local/bin/galaxy-web"]
