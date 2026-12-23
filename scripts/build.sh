#!/bin/sh
# Builds the one blob-1 binary: the web app, the Rust library that embeds it, then the server. BLOB_1_VERSION sets its version.
set -eu
cd "$(dirname "$0")/.."
version="${BLOB_1_VERSION:-0.0.0}"
pnpm --filter @blob-1/web build
scripts/setup.sh
scripts/blood.sh pkg fetch
scripts/native.sh
source=packages/shared/src/shared.blood
cp "$source" "$source.saved"
trap 'mv "$source.saved" "$source"' EXIT
sed "s/^pub const VERSION: str = .*/pub const VERSION: str = \"$version\"/" "$source.saved" > "$source"
mkdir -p apps/server/bin
scripts/blood.sh build --release server.main -o apps/server/bin/blob-1
apps/server/bin/blob-1 --version
