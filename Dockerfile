FROM node:26-bookworm AS build
WORKDIR /src
COPY --from=oven/bun:1.4.2 /usr/local/bin/bun /usr/local/bin/bun
RUN npm install -g pnpm@12.6.0
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY apps/core/package.json apps/core/
COPY apps/web/package.json apps/web/
COPY packages/client/package.json packages/client/
COPY packages/contracts/package.json packages/contracts/
RUN pnpm install --frozen-lockfile --ignore-scripts
COPY apps apps
COPY docs/extension-protocol.md docs/extension-protocol.md
COPY packages packages
COPY vite.config.ts ./
COPY tools/oxlint tools/oxlint
RUN pnpm build && BUN_BE_BUN=1 apps/core/dist/blob-1 --version

FROM node:26-bookworm-slim
RUN apt-get update \
    && apt-get install -y --no-install-recommends bash ca-certificates curl file git jq python3 ripgrep sqlite3 util-linux \
    && rm -rf /var/lib/apt/lists/*
COPY --from=ghcr.io/astral-sh/uv:latest /uv /uvx /usr/local/bin/
WORKDIR /opt/blob-1
COPY --from=build /src/apps/core/dist/blob-1 /usr/local/bin/blob-1
ENV XDG_DATA_HOME=/data
VOLUME /data
EXPOSE 7878
ENTRYPOINT ["/usr/local/bin/blob-1"]
CMD ["serve", "--web", "0.0.0.0:7878"]
