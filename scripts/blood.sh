#!/bin/sh
# Runs the pinned compiler from the repo root, e.g. `scripts/blood.sh check`.
set -eu
cd "$(dirname "$0")/.."
exec .toolchain/0.0.22/blood "$@"
