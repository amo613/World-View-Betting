# The web (Next.js, workspace @gev/web). Build from the repo root:
# `docker build -f apps/web/Dockerfile .` It needs the npm workspace (packages/*,
# transpiled from TS source) and runs `next start` from apps/web, because the API
# reads public/map/countries.geojson through process.cwd().
FROM node:24-bookworm AS build
WORKDIR /app
# No git hooks in the image (the root `prepare` script runs husky).
ENV HUSKY=0 NEXT_TELEMETRY_DISABLED=1
COPY package.json package-lock.json ./
COPY apps/web/package.json apps/web/package.json
COPY packages/db/package.json packages/db/package.json
COPY packages/domain/package.json packages/domain/package.json
RUN npm ci
COPY tsconfig.base.json ./
COPY packages packages
COPY apps/web apps/web
# NEXT_PUBLIC_* are inlined into the bundle at build time; Railway passes service
# variables to the build only when they are declared here.
ARG NEXT_PUBLIC_PRIVY_APP_ID
ARG NEXT_PUBLIC_PRIVY_CLIENT_ID
ARG NEXT_PUBLIC_REALTIME_WS_URL
ARG NEXT_PUBLIC_SOLANA_DEVNET_RPC_URL
ARG NEXT_PUBLIC_SOLANA_DEVNET_WS_URL
ENV NEXT_PUBLIC_PRIVY_APP_ID=$NEXT_PUBLIC_PRIVY_APP_ID \
    NEXT_PUBLIC_PRIVY_CLIENT_ID=$NEXT_PUBLIC_PRIVY_CLIENT_ID \
    NEXT_PUBLIC_REALTIME_WS_URL=$NEXT_PUBLIC_REALTIME_WS_URL \
    NEXT_PUBLIC_SOLANA_DEVNET_RPC_URL=$NEXT_PUBLIC_SOLANA_DEVNET_RPC_URL \
    NEXT_PUBLIC_SOLANA_DEVNET_WS_URL=$NEXT_PUBLIC_SOLANA_DEVNET_WS_URL
RUN npm run -w @gev/web build && rm -rf apps/web/.next/cache

FROM node:24-bookworm-slim
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1
COPY --from=build --chown=node:node /app /app
USER node
WORKDIR /app/apps/web
# `next start` listens on $PORT (Railway injects it; 3000 without it), on IPv4 and
# IPv6 (`::`), so the NGINX edge reaches it over Railway's private network (spec 0020).
EXPOSE 3000
CMD ["/app/node_modules/.bin/next", "start", "-H", "::"]
