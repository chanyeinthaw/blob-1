# syntax=docker/dockerfile:1

FROM node:26-bookworm AS node
FROM ghcr.io/astral-sh/uv:0.13.6 AS uv
FROM oven/bun:1.4.2 AS bun

FROM node:26-bookworm AS build
WORKDIR /src
COPY --from=bun /usr/local/bin/bun /usr/local/bin/bun
RUN npm install -g pnpm@12.6.0

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json tsconfig.effect.json vite.config.ts ./
COPY apps/core/package.json apps/core/
COPY apps/web/package.json apps/web/
COPY packages/contracts/package.json packages/contracts/
COPY packages/plugin-template/package.json packages/plugin-template/
COPY packages/plugin-protocol/package.json packages/plugin-protocol/
COPY plugins/backups/package.json plugins/backups/
COPY plugins/callbacks/package.json plugins/callbacks/
COPY plugins/discord/package.json plugins/discord/
COPY plugins/share/package.json plugins/share/
COPY plugins/webhooks/package.json plugins/webhooks/
RUN pnpm install --frozen-lockfile --ignore-scripts

COPY tools tools
COPY scripts scripts
COPY apps/core apps/core
COPY apps/web apps/web
COPY packages/contracts packages/contracts
COPY packages/plugin-template packages/plugin-template
COPY packages/plugin-protocol packages/plugin-protocol
COPY plugins plugins
RUN bun run build

FROM oven/bun:1.4.2 AS runtime
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
      bash \
      ca-certificates \
      curl \
      file \
      git \
      gzip \
      jq \
      libatomic1 \
      python3 \
      ripgrep \
      tar \
      tini \
    && rm -rf /var/lib/apt/lists/*

COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/npm
RUN ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm \
    && ln -s ../lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx
COPY --from=uv /uv /uvx /usr/local/bin/

RUN useradd --create-home --shell /bin/bash blob \
    && mkdir -p /data \
    && chown blob:blob /data

COPY --from=build /src/dist/blob-1 /usr/local/bin/blob-1
COPY docker/agent-entrypoint.sh /usr/local/bin/blob-1-agent
RUN chmod 755 /usr/local/bin/blob-1 /usr/local/bin/blob-1-agent

ENV HOME=/home/blob
USER blob
VOLUME /data
EXPOSE 7878
ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/blob-1-agent"]
CMD ["serve"]
