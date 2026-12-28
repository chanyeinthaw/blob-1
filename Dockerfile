FROM node:26-trixie AS build
WORKDIR /src
# Blood 0.0.25 needs Clang 18 or newer.
RUN apt-get update && apt-get install -y --no-install-recommends clang lld && rm -rf /var/lib/apt/lists/*
RUN curl -fsSL https://sh.rustup.rs | sh -s -- -y --profile minimal --default-toolchain 1.98.1
ENV PATH="/root/.cargo/bin:$PATH"
RUN npm install -g pnpm@12.6.0
COPY . .
RUN pnpm install --frozen-lockfile --ignore-scripts && pnpm build

FROM node:26-trixie-slim
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
      bash ca-certificates curl file git jq openssh-client python3 ripgrep sqlite3 tzdata \
    && rm -rf /var/lib/apt/lists/*
COPY --from=ghcr.io/astral-sh/uv:latest /uv /uvx /usr/local/bin/
COPY --from=build /src/apps/server/bin/blob-1 /usr/local/bin/blob-1
ENV XDG_DATA_HOME=/data
VOLUME /data
EXPOSE 7878
ENTRYPOINT ["/usr/local/bin/blob-1"]
CMD ["serve", "--web", "0.0.0.0:7878"]
