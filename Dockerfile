# syntax=docker/dockerfile:1
#
# Three stages: bundle the web client with Bun, build the Rust relay, then a
# slim runtime with the binary and the static bundle. Released with `ino`
# (see the labels below), deployed as a Once-compatible app: port 80, `GET /up`,
# durable data in /storage.

# ---- web client -------------------------------------------------------------
FROM oven/bun:1.4.4 AS client
WORKDIR /client
COPY client/package.json client/bun.lock ./
RUN bun install --frozen-lockfile
COPY client/build.ts client/index.html client/tsconfig.json ./
COPY client/src ./src
RUN bun run typecheck && bun run build

# ---- relay server -----------------------------------------------------------
FROM rust:1.94-slim-bookworm AS server
WORKDIR /app
ENV CARGO_TERM_COLOR=always CARGO_NET_RETRY=10
COPY Cargo.toml Cargo.lock ./
COPY src ./src
COPY crates ./crates
# The registry and target/ live in BuildKit cache mounts, so rebuilds only
# recompile changed crates. The binary is copied out before the mount goes away.
RUN --mount=type=cache,target=/usr/local/cargo/registry,sharing=locked \
    --mount=type=cache,target=/app/target,sharing=locked \
    cargo build --release --locked --bin partie \
    && cp target/release/partie /usr/local/bin/partie

# ---- runtime ----------------------------------------------------------------
FROM debian:bookworm-slim

LABEL remote="silenloc/partie" \
      ino.deploy.server="https://ino.silenlocatelli.ch" \
      ino.deploy.host="partie.silenlocatelli.ch"

RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates libcap2-bin \
 && rm -rf /var/lib/apt/lists/*

COPY --from=server /usr/local/bin/partie /usr/local/bin/partie
COPY --from=client /client/dist /app/public

# Listen on port 80 without root. The SQLite event history lives in /storage.
RUN setcap 'cap_net_bind_service=+ep' /usr/local/bin/partie \
 && useradd --system --home-dir /storage --shell /usr/sbin/nologin partie \
 && mkdir -p /storage \
 && chown partie:partie /storage

USER partie
# ENTRY_CODE must be provided at runtime; the server refuses to start without it.
ENV PORT=80 \
    BIND=0.0.0.0 \
    STORAGE_DIR=/storage \
    STATIC_DIR=/app/public \
    RUST_LOG=info
VOLUME ["/storage"]
EXPOSE 80

CMD ["partie"]
