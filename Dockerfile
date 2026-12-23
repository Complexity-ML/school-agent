# syntax=docker/dockerfile:1
# Image unique : le serveur Rust sert l'API, la synchro Yjs et le front compilé.

# ---- Front (TypeScript / React)
FROM node:22-slim AS web
WORKDIR /app/web
COPY web/package.json web/package-lock.json ./
RUN npm ci
COPY web/ ./
RUN npm run build

# ---- Serveur (Rust / Axum)
FROM rust:1-slim-bookworm AS server
# protoc : nécessaire au SDK Temporal (protos gRPC compilés à la construction).
RUN apt-get update && apt-get install -y --no-install-recommends protobuf-compiler libprotobuf-dev && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY Cargo.toml Cargo.lock ./
COPY .cargo .cargo
COPY crates crates
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,target=/app/target \
    cargo build --release -p school-agent-server && cp target/release/school-agent-server /usr/local/bin/

# ---- OpenTofu (infra cloud) : binaire officiel
FROM ghcr.io/opentofu/opentofu:1.13.11-minimal AS tofu

# ---- Exécution
FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl && rm -rf /var/lib/apt/lists/*
COPY --from=server /usr/local/bin/school-agent-server /usr/local/bin/school-agent-server
COPY --from=tofu /usr/local/bin/tofu /usr/local/bin/tofu
COPY --from=web /app/web/dist /srv/web
ENV SCHOOL_AGENT_ADDR=0.0.0.0:8080 \
    SCHOOL_AGENT_WEB_DIR=/srv/web \
    RUST_LOG=school_agent_server=info,tower_http=info
EXPOSE 8080
HEALTHCHECK --interval=10s --timeout=3s --retries=5 CMD curl -fs http://localhost:8080/api/health || exit 1
CMD ["school-agent-server"]
