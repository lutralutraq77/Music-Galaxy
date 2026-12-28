# Throwaway: does YouTube let this server play songs? run.sh builds and runs it.
FROM rust:1-slim-trixie AS build
COPY engine /engine
RUN cargo build --release --locked --manifest-path /engine/Cargo.toml --bin song-test

FROM debian:trixie-slim
COPY --from=build /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/
COPY --from=build /engine/target/release/song-test /usr/local/bin/
COPY engine/songs.txt engine/songs-known.txt /songs/
COPY spike/server-test/test.sh /test.sh
USER nobody
ENTRYPOINT ["sh", "/test.sh"]
