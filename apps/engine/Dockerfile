# The engine (Axum: oracle, keeper, agent, scheduler, WebSocket fan out). Build from
# the repo root: `docker build -f apps/engine/Dockerfile .` The Cargo workspace spans
# apps/engine, crates/* and programs/market, and the binary compiles in the map
# files it shares with the web (include_str! of apps/web/public/map/*.geojson,
# apps/web/features/map/cameras.data.json and the rate limit script
# packages/domain/src/protection/sliding-window.lua).
FROM rust:1.93-slim-bookworm AS build
WORKDIR /src
COPY Cargo.toml Cargo.lock ./
COPY crates crates
COPY programs programs
COPY apps/engine apps/engine
COPY apps/web/public/map apps/web/public/map
COPY apps/web/features/map/cameras.data.json apps/web/features/map/cameras.data.json
COPY packages/domain/src/protection/sliding-window.lua packages/domain/src/protection/sliding-window.lua
RUN cargo build --release --locked -p engine

FROM debian:bookworm-slim
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --system --uid 10001 --no-create-home engine
COPY --from=build /src/target/release/engine /usr/local/bin/engine
USER engine
WORKDIR /app
# Binds ENGINE_HTTP_ADDR, else 0.0.0.0:$PORT (Railway injects PORT), else 0.0.0.0:8080.
EXPOSE 8080
CMD ["engine"]
