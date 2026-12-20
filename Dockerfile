FROM node:26-bookworm AS build
WORKDIR /src
COPY --from=oven/bun:1.4.2 /usr/local/bin/bun /usr/local/bin/bun
RUN npm install -g pnpm@12.6.0
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json tsconfig.backend.json ./
COPY apps/desktop/package.json apps/desktop/
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY packages packages
COPY extensions extensions
RUN pnpm install --frozen-lockfile --ignore-scripts
COPY apps apps
COPY docs/extension-protocol.md docs/extension-protocol.md
COPY scripts/install.sh scripts/install.sh
COPY vite.config.ts ./
COPY tools/oxlint tools/oxlint
RUN pnpm build && BUN_BE_BUN=1 apps/server/dist/blob-1 --version

FROM rust:1-bookworm AS browser-build
RUN apt-get update \
    && apt-get install -y --no-install-recommends cmake ninja-build pkg-config clang g++ \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /src/companions/browser
COPY companions/browser ./
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,target=/src/companions/browser/target \
    --mount=type=cache,target=/cef-cache \
    CEF_PATH=/cef-cache crates/browser/scripts/dist.sh --release /opt/browser-dist

FROM node:26-bookworm-slim
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
      bash ca-certificates curl file git jq python3 ripgrep sqlite3 util-linux \
      fontconfig fonts-liberation fonts-noto-color-emoji fonts-noto-core \
      libasound2 libatk-bridge2.0-0 libatk1.0-0 libatspi2.0-0 libcairo2 libcups2 \
      libdbus-1-3 libdrm2 libexpat1 libgbm1 libglib2.0-0 libnspr4 libnss3 \
      libpango-1.0-0 libx11-6 libxcb1 libxcomposite1 libxdamage1 libxext6 \
      libxfixes3 libxkbcommon0 libxrandr2 libxshmfence1 \
    && rm -rf /var/lib/apt/lists/*
COPY --from=ghcr.io/astral-sh/uv:latest /uv /uvx /usr/local/bin/
WORKDIR /opt/blob-1
COPY --from=build /src/apps/server/dist/blob-1 /usr/local/bin/blob-1
COPY --from=browser-build /opt/browser-dist /opt/blob-1/browser
RUN ! ldd /opt/blob-1/browser/blob-1-browser /opt/blob-1/browser/libcef.so | grep -q 'not found'
ENV XDG_DATA_HOME=/data
ENV BLOB_1_BROWSER=/opt/blob-1/browser/blob-1-browser
VOLUME /data
EXPOSE 7878
ENTRYPOINT ["/usr/local/bin/blob-1"]
CMD ["serve", "--web", "0.0.0.0:7878"]
